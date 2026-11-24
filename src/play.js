import { clamp } from './util.js';

/** Passenger comfort: hard braking, snatched power and jolts wear it down; smooth running restores it. */
export class Comfort {
  constructor() { this.reset(); }
  reset() { this.v = 100; this.aPrev = 0; this.jerk = 0; this.low = 100; }
  update(dt, a) {
    if (dt <= 0) return;
    const j = Math.abs(a - this.aPrev) / Math.max(dt, 0.016);
    this.aPrev = a;
    this.jerk += (Math.min(j, 6) - this.jerk) * Math.min(1, dt * 3);
    const hard = Math.max(0, Math.abs(a) - 0.9) * 22 + Math.max(0, this.jerk - 1.6) * 5;
    if (hard > 0) this.v -= hard * dt; else if (Math.abs(a) < 0.7) this.v += 1.3 * dt;
    this.v = clamp(this.v, 0, 100);
    this.low = Math.min(this.low, this.v);
  }
  hit(n) { this.v = clamp(this.v - n, 0, 100); this.low = Math.min(this.low, this.v); }
  /** Start of a new leg: people settle down again. */
  settle() { this.v = Math.min(100, this.v + 30); this.low = this.v; }
  get face() { return this.v >= 85 ? '😊' : this.v >= 60 ? '🙂' : this.v >= 35 ? '😐' : '😠'; }
  get colour() { return this.v >= 70 ? '#47d77c' : this.v >= 40 ? '#ffcc33' : '#ff5a4a'; }
}

const QUOTES = {
  top: ['Smooth as silk!', 'Right on the mark.', 'Best driver on the line.', 'Did not spill a drop of chai.'],
  acc: ['We had to walk along the platform to our door.', 'Missed the marker a bit.', 'Almost at the right spot.'],
  com: ['Hold on tight next time…', 'That braking threw everyone forward.', 'My tea is on the floor.'],
  pun: ['Late again…', 'I will miss my connection.', 'We are behind time.'],
  ok: ['Decent ride.', 'Not bad at all.', 'Good enough, thanks.'],
};
/** Star rating for one station stop. err in metres, delay in seconds (ignored when untimed), comfort = lowest on the leg. */
export function rateStop({ err, delay, comfort, timed, pay }) {
  const ae = Math.abs(err);
  const acc = ae <= 1 ? 5 : ae <= 3 ? 4 : ae <= 6 ? 3 : ae <= 10 ? 2 : 1;
  const com = comfort >= 88 ? 5 : comfort >= 72 ? 4 : comfort >= 55 ? 3 : comfort >= 35 ? 2 : 1;
  const pun = !timed ? null : delay <= 30 ? 5 : delay <= 75 ? 4 : delay <= 150 ? 3 : 2;
  const parts = [acc, com, pun].filter((x) => x !== null);
  const stars = clamp(Math.round(parts.reduce((a, b) => a + b, 0) / parts.length), 1, 5);
  const low = Math.min(...parts);
  const key = stars >= 5 ? 'top' : low === com && com < 4 ? 'com' : low === acc && acc < 4 ? 'acc' : pun !== null && low === pun && pun < 4 ? 'pun' : stars >= 4 ? 'top' : 'ok';
  const list = QUOTES[key];
  const quote = list[Math.floor((ae * 7.3 + comfort) % list.length)];
  const tip = stars >= 3 ? Math.round(((stars - 2) * pay * 0.03) / 5) * 5 : 0;
  return { stars, acc, com, pun, quote, tip };
}
export const starText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

/**
 * Quick Play scoring. Points flow in while the train runs near the line speed; a combo multiplier
 * builds from sustained running, good station stops and cleared events, and breaks on overspeed,
 * safety brakes and collisions. Good stops and cleared events also add time to the clock.
 */
export class Arcade {
  constructor(game, { time = 150, s0 = 0 } = {}) {
    this.g = game;
    this.score = 0; this.mult = 1; this.chain = 0; this.bestMult = 1;
    this.time = time; this.t = 0; this.overT = 0;
    this.samples = [Math.round(s0)];
    this.stats = { perfect: 0, stops: 0, events: 0, flow: 0, dropped: 0 };
  }
  update(dt, { kmh, lim, lineMax = lim, exempt, s }) {
    this.t += dt; this.time -= dt;
    while (this.samples.length <= this.t) this.samples.push(Math.round(s));
    const over = kmh > lim + 3;
    const frac = clamp(kmh / Math.max(lim, 1), 0, 1);
    // crawling through a slow zone at its limit is worth less than running at line speed
    const pace = 0.45 + 0.55 * clamp(lim / (0.6 * lineMax), 0, 1);
    if (!over) this.score += dt * 10 * frac * pace * this.mult;
    if (frac >= 0.8 && !over) { this.chain += (dt * pace) / (5 + 2 * this.mult); this.stats.flow += dt; this.overT = Math.max(0, this.overT - dt); }
    else if (over) {
      this.chain = Math.max(0, this.chain - dt / 1.5); this.overT += dt;
      if (this.overT > 2.5) { this.overT = 0; this.drop('Overspeed'); }
    } else if (!exempt) this.chain = Math.max(0, this.chain - dt / 14);
    if (this.chain >= 1) { this.chain = 0; this.up(1); }
  }
  up(n) { this.mult = Math.min(9, this.mult + n); this.bestMult = Math.max(this.bestMult, this.mult); }
  drop(why) {
    // one mistake costs the combo once: a SPAD also triggers a penalty brake and a failed event in the same frame
    if (this._dropF === this.g.frameN) return;
    this._dropF = this.g.frameN;
    this.chain = 0;
    if (this.mult > 1) { this.mult = Math.max(1, Math.floor(this.mult / 2)); this.stats.dropped++; this.g.pop(`COMBO LOST`, 'bad', why); }
    else this.g.msg(why, 'bad', 3);
  }
  add(points, label, { mult = 0, time = 0 } = {}) {
    const pts = Math.round(points * this.mult);
    this.score += pts;
    if (mult) this.up(mult);
    if (time) this.time = Math.min(this.time + time, 240);
    this.g.pop(`+${pts.toLocaleString('en-US')}`, 'good', `${label}${time ? ` · +${time} s` : ''}${mult ? ` · ×${this.mult}` : ''}`);
  }
}
