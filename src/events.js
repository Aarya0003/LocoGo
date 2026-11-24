import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, clamp, lerp, smoothstep, makeCanvas, texFrom } from './util.js';
import { newFrame } from './track.js';

/**
 * Things that happen on the line: animals on the track, a car stuck on a level crossing,
 * a signal thrown back to danger, track workers, a storm, an express that has to overtake.
 * One event at a time; every one can be handled with the horn, the brake or by slowing down,
 * and none of them can leave the player stuck.
 */
const _f = newFrame(), _m = new THREE.Matrix4(), _b = new THREE.Vector3(), _r = new THREE.Vector3(), _c = new THREE.Color();

function paint(g, hex) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const box = (w, h, d, x, y, z, hex) => paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);

let ANIMAL = null, CAR = null, WORKER = null;
/** Low-poly cow / deer facing +z. White base so the instance colour sets the coat. */
function animalGeo() {
  if (ANIMAL) return ANIMAL;
  const p = [box(0.62, 0.66, 1.5, 0, 1.02, 0, 0xffffff), box(0.34, 0.36, 0.5, 0, 1.28, 0.95, 0xffffff), box(0.26, 0.2, 0.2, 0, 1.2, 1.26, 0xd8b0a0),
    box(0.64, 0.4, 0.5, 0, 1.12, -0.3, 0x3a3a3a), box(0.635, 0.3, 0.36, 0, 0.95, 0.42, 0x3a3a3a),
    box(0.06, 0.5, 0.06, 0, 0.9, -0.78, 0x4a4038), box(0.05, 0.16, 0.05, -0.2, 1.52, 0.9, 0xd8d0c0), box(0.05, 0.16, 0.05, 0.2, 1.52, 0.9, 0xd8d0c0)];
  for (const [x, z] of [[-0.22, -0.58], [0.22, -0.58], [-0.22, 0.58], [0.22, 0.58]]) p.push(box(0.15, 0.72, 0.15, x, 0.36, z, 0xe8e2d8));
  return (ANIMAL = mergeGeometries(p));
}
/** Hatchback sitting across the track; nose towards +z. */
function carGeo() {
  if (CAR) return CAR;
  const p = [box(1.78, 0.6, 4.2, 0, 0.62, 0, 0xffffff), box(1.6, 0.52, 2.2, 0, 1.16, -0.25, 0x14171a), box(1.5, 0.12, 0.06, 0, 0.74, 2.11, 0xfff6d8), box(1.5, 0.1, 0.06, 0, 0.76, -2.11, 0xb01008)];
  for (const [x, z] of [[-0.85, -1.3], [0.85, -1.3], [-0.85, 1.3], [0.85, 1.3]]) p.push(paint(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10).rotateZ(Math.PI / 2).translate(x, 0.33, z), 0x0d0d0d));
  return (CAR = mergeGeometries(p));
}
function workerGeo() {
  if (WORKER) return WORKER;
  const p = [box(0.34, 0.8, 0.22, 0, 0.42, 0, 0x2a3140), box(0.42, 0.6, 0.26, 0, 1.12, 0, 0xff7a14), box(0.43, 0.08, 0.27, 0, 1.1, 0, 0xe8e8e0),
    box(0.2, 0.22, 0.2, 0, 1.54, 0, 0x9a6a48), box(0.26, 0.1, 0.28, 0, 1.68, 0, 0xf2d21c)];
  return (WORKER = mergeGeometries(p));
}
function boardTex(text, bg, fg) {
  const [cv, x] = makeCanvas(128, 128);
  x.fillStyle = '#111'; x.fillRect(0, 0, 128, 128);
  x.fillStyle = bg; x.fillRect(6, 6, 116, 116);
  x.fillStyle = fg; x.font = `bold ${text.length > 2 ? 54 : 70}px Arial`; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, 64, 68);
  return texFrom(cv);
}

const NAMES = { cattle: 'Cattle', deer: 'Deer' };

export class Events {
  constructor(game) {
    this.g = game;
    this.grp = new THREE.Group();
    game.scene.add(this.grp);
    this.cur = null;
    this.reset(1, false);
  }
  reset(seed, enabled = true) {
    this._end(true);
    this.r = rng(seed || 1);
    this.rv = rng(((seed || 1) ^ 0x2545f491) >>> 0);
    this.enabled = enabled;
    this.count = 0; this.cleared = 0; this.last = ''; this.stormed = false;
    this.plan = this._plan(); this.pi = 0; this.tries = 0; this.dead = new Set();
    this.wait = this.g.quick ? 8 + this.r() * 5 : 24 + this.r() * 18;
  }
  /** Event types this line can have at all, in a seeded order without back-to-back repeats; storm at most once. */
  _plan() {
    const g = this.g, r = g.route, via = g.world.env.viaduct;
    const pool = [];
    if ((!via || via.until) && r.lineMax <= 200) pool.push('cattle', 'cattle', 'crossing');
    if (r.signalling.type !== 'atc') pool.push('red');
    pool.push('tsr');
    if (r.aiTrack !== undefined && g.ai) pool.push('express');
    const storm = !g.wx.rain && g.weatherKey !== 'fog';
    const plan = [];
    for (let i = 0; i < 60; i++) {
      let opts = pool.filter((x) => x !== plan[plan.length - 1]);
      if (storm && !plan.includes('storm') && i >= 1) opts = [...opts, 'storm'];
      if (!opts.length) opts = pool;
      plan.push(opts[Math.floor(this.r() * opts.length)]);
    }
    return plan;
  }

  _exitSide() {
    const ex = this.g.route.extraTracks;
    return ex && ex.length ? -Math.sign(ex[0]) : this.r() < 0.5 ? -1 : 1;
  }
  /** Height of the formation / ground at a lateral offset from our track. */
  _y(tor, lat, x, z) {
    const a = Math.abs(lat);
    if (a < 1.9) return tor - 0.3;
    const gy = this.g.world.groundAt(x, z);
    if (a < 4) return lerp(tor - 0.3, Math.max(gy, tor - 1.05), (a - 1.9) / 2.1);
    return gy;
  }
  update(dt) {
    const g = this.g, p = g.phys;
    if (g.finished) return;
    if (this.cur) { this.cur.t += dt; this['_run_' + this.cur.type](this.cur, dt); return; }
    if (!this.enabled || g.state !== 'running') return;
    if (Math.abs(p.v) < Math.min(8, (g.route.lineMax / 3.6) * 0.3)) return;
    this.wait -= dt;
    if (this.wait > 0 || this.pi >= this.plan.length) return;
    const type = this.plan[this.pi];
    if (this.dead.has(type)) { this.pi++; return; }      // this line cannot host it: do not stall on it again
    if (this['_spawn_' + type]()) { this.last = type; this.count++; if (type === 'storm') this.stormed = true; this.pi++; this.tries = 0; }
    else {
      // not possible here (a station or the end of the line is too close, no level ground...): try the same type
      // again shortly, and give it up after half a minute so the order stays the same for every player
      this.wait = 3;
      if (++this.tries >= 10) { this.pi++; this.tries = 0; this.dead.add(type); }
    }
  }
  /** Distance ahead at which an obstacle is fair: the train can comfortably stop before it. */
  /** Animals and level crossings need level ground: not on a viaduct. */
  _onGround(s) {
    const via = this.g.world.env.viaduct;
    return !via || (via.until !== undefined && s > via.until + 250);
  }
  _ahead(strict = true) {
    const g = this.g, p = g.phys, sp = g.spec, v = Math.abs(p.v);
    const dec = (sp.epDecel || sp.serviceDecel || 0.6) * 0.6;
    const D = clamp((v * v) / (2 * dec) * 1.25 + v * 5 + 110, 200, 3200);
    if (!strict) return p.s + D > g.track.length - 400 ? 0 : D;
    const next = g.route.stations[g.stIdx];
    if (next && next.s > p.s && next.s - p.s < D + 200) return 0;
    if (p.s + D > g.track.length - 700) return 0;
    for (const st of g.route.stations) if (Math.abs(p.s + D - st.s + (g.route.platformLen || 0) / 2) < (g.route.platformLen || 0) / 2 + 120) return 0;
    return D;
  }
  _done(e, ok, label) {
    if (e.done) return;
    e.done = true;
    if (ok) this.cleared++;
    this.g.eventResult(ok, label);
  }
  _end(silent) {
    const e = this.cur;
    if (e) {
      if (e.type === 'tsr') this.g.track.setTSR(null);
      if (e.type === 'red') this.g.sig.forced = null;
      if (e.type === 'storm') this.g.setStorm(0);
      if (e.type === 'express' && this.g.ai) { const a = this.g.ai; a.s = this.g.track.length + 1500; a.v = 0; a.wait = 25 + this.rv() * 40; a.c.group.visible = false; a.busy = false; }
    }
    for (const o of [...this.grp.children]) { this.grp.remove(o); o.geometry && o.userData.own && o.geometry.dispose(); }
    this.cur = null;
    if (!silent) this.wait = this.g.quick ? 11 + this.r() * 9 : 30 + this.r() * 30;
  }
  _strike(e, what) {
    this._done(e, false, `Collision with ${what}`);
    this.g.collision(what);
  }

  /* ------------------------------------------------------------------ animals */
  _spawn_cattle() {
    const g = this.g, D = this._ahead();
    if (!D || !this._onGround(g.phys.s + D)) return false;
    const deer = ['rhine', 'paris', 'london'].includes(g.route.env);
    const n = 4 + Math.floor(this.r() * 3), side = this._exitSide();
    const coats = deer ? [0xb08a5a, 0xa07a4a, 0xc09a6a] : [0xffffff, 0x8a5a3a, 0xf0e6d6, 0x4a3a30, 0xd8c8b0];
    const im = new THREE.InstancedMesh(animalGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), n);
    im.frustumCulled = false; im.castShadow = true;
    const animals = [];
    for (let i = 0; i < n; i++) {
      animals.push({ ds: (this.r() - 0.5) * 16, lat: (this.r() - 0.5) * 3.4, tgt: side * (6.5 + this.r() * 5), yaw: this.r() * 6.28, delay: 0.3 + this.r() * 1.4, sp: 2.4 + this.r() * 1.6, state: 'idle', k: deer ? 0.72 : 0.9 + this.r() * 0.2 });
      im.setColorAt(i, _c.setHex(coats[Math.floor(this.r() * coats.length)]));
    }
    this.grp.add(im);
    this.cur = { type: 'cattle', t: 0, s: g.phys.s + D, im, animals, side, name: deer ? 'deer' : 'cattle', horned: false };
    g.msg(`${deer ? 'Deer' : 'Cattle'} on the line ahead! Sound the horn and be ready to brake.`, 'warn', 6);
    g.audio?.beep(880, 0.18, 0.2);
    return true;
  }
  _run_cattle(e, dt) {
    const g = this.g, p = g.phys, t = g.track, d = e.s - p.s;
    if (g.horn && d < 750 && d > -5 && !e.horned) { e.horned = true; g.msg('They heard the horn — the line is clearing.', 'good', 4); g.audio?.animal?.(); }
    const crawl = d < 70 && Math.abs(p.v) < 4;
    let blocked = false;
    e.animals.forEach((a, i) => {
      if ((e.horned || crawl) && a.state === 'idle') { a.delay -= dt; if (a.delay <= 0) a.state = 'run'; }
      if (a.state === 'run') {
        const dir = Math.sign(a.tgt - a.lat);
        a.lat += dir * a.sp * (e.horned ? 1 : 0.6) * dt;
        a.yawT = dir;
        if ((a.tgt - a.lat) * dir <= 0) a.state = 'safe';
      }
      if (Math.abs(a.lat) < 2.1) blocked = true;
      t.frame(e.s + a.ds, _f, false, a.lat);
      const y = this._y(_f.pos.y, a.lat, _f.pos.x, _f.pos.z) + (a.state === 'run' ? Math.abs(Math.sin(e.t * 9 + i)) * 0.12 : 0);
      // facing: grazing animals stand at random, running ones face the way they go
      const yaw = a.state === 'idle' ? a.yaw : null;
      if (yaw === null) { _b.copy(_f.right).multiplyScalar(a.yawT || 1); _r.crossVectors(_f.up, _b); }
      else { _b.copy(_f.dir).multiplyScalar(Math.cos(yaw)).addScaledVector(_f.right, Math.sin(yaw)); _r.crossVectors(_f.up, _b); }
      _m.makeBasis(_r, _f.up, _b).scale(_r.set(a.k, a.k, a.k)).setPosition(_f.pos.x, y, _f.pos.z);
      e.im.setMatrixAt(i, _m);
    });
    e.im.instanceMatrix.needsUpdate = true;
    e.blocked = blocked;
    if (!e.done && d <= 4) {
      if (blocked && Math.abs(p.v) > 2.5) { for (const a of e.animals) { a.state = 'run'; a.sp = 7; } this._strike(e, e.name); }
      else this._done(e, true, e.horned ? 'Line cleared with the horn' : 'Herd passed safely');
    }
    if (d < -(g.consist.length + 150)) this._end();
  }

  /* ------------------------------------------------------------------ level crossing with a stalled car */
  _spawn_crossing() {
    const g = this.g, t = g.track, D = this._ahead();
    if (!D || !this._onGround(g.phys.s + D)) return false;
    const s = g.phys.s + D;
    const ex = [0, ...(g.route.extraTracks || [])], lo = Math.min(...ex) - 3.8, hi = Math.max(...ex) + 3.8;
    // how far a road can run on each side before the ground leaves the level of the formation (river banks,
    // cuttings, embankments): the crossing only goes where there is room, and the car leaves that way
    const reach = (sg) => {
      let n = 0;
      for (let k = 1; k <= 20; k++) {
        t.frame(s, _f, false, (sg > 0 ? hi : lo) + sg * k);
        const gy = g.world.groundAt(_f.pos.x, _f.pos.z);
        const w = g.world.env.waterOff;
        const lat = (sg > 0 ? hi : lo) + sg * k;
        if (Math.abs(gy - (_f.pos.y - 0.9)) > 2.5 || (w && lat > w[0] - 2 && lat < w[1] + 2)) break;
        n = k;
      }
      return n;
    };
    const eL = reach(-1), eR = reach(1);
    if (Math.max(eL, eR) < 8) return false;
    const side = eR >= eL ? 1 : -1;
    // road deck: level with the rail heads across the tracks, then down to the ground
    const pos = [], idx = [];
    const lats = []; for (let l = lo - eL; l <= hi + eR + 0.01; l += 1) lats.push(l);
    lats.forEach((l, i) => {
      for (const ds of [-3.3, 3.3]) {
        t.frame(s + ds, _f, false, l);
        const out = l < lo ? lo - l : l > hi ? l - hi : 0;
        const y = out === 0 ? _f.pos.y + 0.03 : lerp(_f.pos.y + 0.03, g.world.groundAt(_f.pos.x, _f.pos.z) + 0.1, smoothstep(0, 4, out));
        pos.push(_f.pos.x, y, _f.pos.z);
      }
      if (i) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    });
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); dg.setIndex(idx); dg.computeVertexNormals();
    const deck = new THREE.Mesh(dg, new THREE.MeshStandardMaterial({ color: 0x3b3c3e, roughness: 0.95, side: THREE.DoubleSide }));
    deck.receiveShadow = true; deck.userData.own = true;
    this.grp.add(deck);
    // warning posts with twin flashing lamps
    const lampM = new THREE.MeshBasicMaterial({ color: 0xff2010 });
    const postM = new THREE.MeshStandardMaterial({ color: 0xe8e8e4, roughness: 0.6 });
    for (const [l, ds] of [[lo - 0.8, -4.5], [hi + 0.8, 4.5]]) {
      t.frame(s + ds, _f, false, l);
      const y = _f.pos.y - 0.4;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 8).translate(0, 1.7, 0), postM);
      post.position.set(_f.pos.x, y, _f.pos.z); post.userData.own = true; post.castShadow = true;
      const cross = new THREE.Mesh(mergeGeometries([new THREE.BoxGeometry(1.5, 0.16, 0.04).rotateZ(0.6), new THREE.BoxGeometry(1.5, 0.16, 0.04).rotateZ(-0.6)]), new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.5, side: THREE.DoubleSide }));
      cross.position.set(_f.pos.x, y + 3.2, _f.pos.z); cross.userData.own = true;
      cross.rotation.y = Math.atan2(_f.dir.x, _f.dir.z);
      this.grp.add(post, cross);
      for (const dx of [-0.32, 0.32]) {
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), lampM);
        lamp.position.set(_f.pos.x + _f.right.x * dx, y + 2.45, _f.pos.z + _f.right.z * dx); lamp.userData.own = true;
        this.grp.add(lamp);
      }
    }
    const car = new THREE.Mesh(carGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.35, color: [0xd8d2c0, 0x8a1c1c, 0x1f3f7a, 0xf2f2f0, 0x2e5a3a][Math.floor(this.r() * 5)] }));
    car.castShadow = true; car.matrixAutoUpdate = false;
    this.grp.add(car);
    this.cur = { type: 'crossing', t: 0, s, car, lat: (this.r() - 0.5) * 0.8, side, state: 'stuck', delay: 2.4 + this.r() * 2, lampM, horned: false, endLat: side > 0 ? hi + eR - 2 : -(lo - eL) - 2, lo, hi };
    g.msg('A car is stuck on the level crossing ahead! Sound the horn and brake.', 'warn', 6);
    g.audio?.beep(880, 0.18, 0.2);
    return true;
  }
  _run_crossing(e, dt) {
    const g = this.g, p = g.phys, t = g.track, d = e.s - p.s;
    e.lampM.color.setHex(Math.sin(e.t * 7) > 0 ? 0xff2010 : 0x300604).multiplyScalar(Math.sin(e.t * 7) > 0 ? g.lampGain || 1 : 1);
    if (g.horn && d < 800 && d > 0 && !e.horned) { e.horned = true; g.msg('The driver has seen you and is restarting the engine…', 'info', 4); }
    if (e.state === 'stuck' && (e.horned || (d < 90 && Math.abs(p.v) < 3))) { e.delay -= dt; if (e.delay <= 0) { e.state = 'leaving'; g.audio?.beep(520, 0.12, 0.12, 'triangle'); } }
    if (e.state === 'leaving') { e.lat += e.side * Math.min(7, 1.5 + (e.tl = (e.tl || 0) + dt) * 4) * dt; if (Math.abs(e.lat) > e.endLat) { e.state = 'gone'; e.car.visible = false; } }
    t.frame(e.s, _f, false, e.lat);
    _b.copy(_f.right).multiplyScalar(e.side); _r.crossVectors(_f.up, _b);
    const out = Math.max(0, e.lat - (e.hi ?? 99), (e.lo ?? -99) - e.lat);
    const y = lerp(_f.pos.y + 0.04, g.world.groundAt(_f.pos.x, _f.pos.z) + 0.1, smoothstep(0, 4, out));
    e.car.matrix.makeBasis(_r, _f.up, _b).setPosition(_f.pos.x, y, _f.pos.z);
    e.car.matrixWorldNeedsUpdate = true;
    e.blocked = Math.abs(e.lat) < 2.7;
    if (!e.done && d <= 3) {
      if (e.blocked && Math.abs(p.v) > 2) { e.state = 'leaving'; e.tl = 2; this._strike(e, 'a car on the crossing'); }
      else this._done(e, true, 'Level crossing cleared');
    }
    if (d < -(g.consist.length + 150)) this._end();
  }

  /* ------------------------------------------------------------------ signal thrown back to danger */
  _spawn_red() {
    const g = this.g, p = g.phys, sp = g.spec, r = g.route, v = Math.abs(p.v);
    // far enough to stop comfortably, but before the next platform so a station stop never sits in between
    const dec = (sp.epDecel || sp.serviceDecel || 0.6) * 0.6;
    const D = clamp((v * v) / (2 * dec) + v * 4 + 80, 200, 3200);
    const next = r.stations[g.stIdx], pl = r.platformLen || 0;
    const until = Math.min(next && pl ? next.s - pl - 20 : Infinity, g.track.length - 300, p.s + D + Math.max(700, v * 45));
    const sg = g.sig.sigs.find((x) => x.s - p.s > D * 0.9 && x.s < until && x.aspect !== 0 && x.kind !== 'starter');
    if (!sg) return false;
    g.sig.forced = sg;
    this.cur = { type: 'red', t: 0, sg, hold: g.quick ? 3 : 6, stopped: 0 };
    g.msg('Control: obstruction reported — the signal ahead has gone back to DANGER. Stop before it.', 'warn', 7);
    g.audio?.beep(600, 0.4, 0.2, 'sawtooth');
    return true;
  }
  _run_red(e, dt) {
    const g = this.g, p = g.phys, d = e.sg.s - p.s;
    if (Math.abs(p.v) < 0.3 && d > 0 && d < 900) e.stopped += dt;
    if (d <= 0) { this._done(e, false, 'Signal passed at danger'); return this._end(); }
    if (e.stopped > e.hold || e.t > 300) {
      if (e.stopped > e.hold) this._done(e, true, 'Stopped at the red signal');
      g.msg('Line clear — the signal is green again.', 'good', 4);
      this._end();
    }
  }

  /* ------------------------------------------------------------------ temporary speed restriction (track workers) */
  _spawn_tsr() {
    const g = this.g, t = g.track, p = g.phys, D = this._ahead(false);
    if (!D) return false;
    const s0 = p.s + D + 150, len = g.quick ? 180 : 400, pl = g.route.platformLen || 0;
    if (g.route.stations.some((st) => s0 < st.s + 60 && s0 + len > st.s - pl - 60)) return false;
    const lastSt = g.route.stations[g.route.stations.length - 1];
    if (s0 + len > lastSt.s - pl - 60) return false;                // the train must be able to run through it before the terminus
    const lim = t.limitAt(s0), mph = g.mph, unit = mph ? 1.609344 : 1;
    let v = Math.max(mph ? 15 : 20, Math.round((lim * 0.6) / unit / 10) * 10) * unit;
    if (g.route.safety.atc) {
      // cab-signalled lines can only show their fixed speed codes
      const steps = g.route.signalling.steps || [0, 30, 70, 110, 160, 170, 210, 230, 255, 270, 285, 300];
      v = Math.max(30, ...steps.filter((x) => x <= lim * 0.7));
    }
    if (v >= lim - 5 || lim < g.route.lineMax * 0.45) return false;
    t.setTSR({ s0, s1: s0 + len, v });
    const side = g.route.driveOn === 'left' ? -1 : 1;
    const mk = (s, text, bg) => {
      t.frame(s, _f, false, side * 3.1);
      const b = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), new THREE.MeshBasicMaterial({ map: boardTex(text, bg, '#111'), side: THREE.DoubleSide }));
      _b.copy(_f.dir).negate();
      b.matrixAutoUpdate = false; b.matrix.makeBasis(_f.right, _f.up, _b).setPosition(_f.pos.x, _f.pos.y + 2.0, _f.pos.z); b.userData.own = true;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6), new THREE.MeshStandardMaterial({ color: 0x55585c }));
      post.position.set(_f.pos.x, _f.pos.y + 0.6, _f.pos.z); post.userData.own = true;
      this.grp.add(b, post);
    };
    mk(s0, String(Math.round(v / unit)), '#f2c80f'); mk(s0 + len, 'T', '#f2f2f2');
    const ws = this._exitSide();
    const env = g.world.env, onGround = !env.viaduct || (env.viaduct.until && s0 > env.viaduct.until + 100);
    const im = new THREE.InstancedMesh(workerGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), 5);
    for (let i = 0; i < 5; i++) {
      const lat = onGround ? ws * (4.6 + this.r() * 2.5) : ws * 2.4;
      t.frame(s0 + 60 + this.r() * (len - 120), _f, false, lat);
      _b.copy(_f.right).multiplyScalar(-ws); _r.crossVectors(_f.up, _b);
      im.setMatrixAt(i, _m.makeBasis(_r, _f.up, _b).setPosition(_f.pos.x, onGround ? this._y(_f.pos.y, lat, _f.pos.x, _f.pos.z) : _f.pos.y - 0.5, _f.pos.z));
    }
    im.frustumCulled = false; im.castShadow = true;
    this.grp.add(im);
    this.cur = { type: 'tsr', t: 0, s0, s1: s0 + len, v, over: 0 };
    g.msg(`Track workers ahead: temporary limit ${g._spd(v)} for ${g._dist(len)}.`, 'warn', 7);
    g.audio?.beep(880, 0.18, 0.2);
    return true;
  }
  _run_tsr(e, dt) {
    const g = this.g, p = g.phys;
    if (p.s > e.s0 + 15 && p.s < e.s1 && Math.abs(p.v) * 3.6 > e.v + 4) e.over += dt;
    if (!e.done && p.s >= e.s1) this._done(e, e.over < 1.5, e.over < 1.5 ? 'Passed the track workers at a safe speed' : 'Too fast past the track workers');
    if (p.s - g.consist.length > e.s1 + 20) this._end();
  }

  /* ------------------------------------------------------------------ storm */
  _spawn_storm() {
    const g = this.g;
    this.cur = { type: 'storm', t: 0, dur: g.quick ? 22 : 36, flash: 2.5, pen0: g.stats.penalties, over0: g.stats.overspeedT };
    g.msg('A storm is rolling in — the rails are slippery, so brake earlier.', 'warn', 6);
    return true;
  }
  _run_storm(e, dt) {
    const g = this.g;
    const k = smoothstep(0, 6, e.t) * (1 - smoothstep(e.dur, e.dur + 8, e.t));
    g.setStorm(k);
    e.flash -= dt;
    if (e.flash <= 0 && k > 0.6) { e.flash = 3 + this.rv() * 6; g.lightning(); }
    if (e.t > e.dur + 8) {
      const ok = g.stats.penalties === e.pen0 && g.stats.overspeedT - e.over0 < 3;
      this._done(e, ok, ok ? 'Storm weathered' : 'Too fast, or a safety brake, in the storm');
      this._end();
    }
  }

  /* ------------------------------------------------------------------ late-running express overtakes on the next track */
  _spawn_express() {
    const g = this.g, p = g.phys, t = g.track, a = g.ai;
    if (!a || a.busy) return false;
    if (a.wait <= 0 && Math.abs(a.s - p.s) < 4500) return false;   // the opposing train is close: wait until it has gone
    const lim = t.limitAt(p.s), unit = g.mph ? 1.609344 : 1;
    const next = g.route.stations[g.stIdx];
    if (next && next.s - p.s < 600) return false;
    const x = Math.max(g.mph ? 20 : 30, Math.round((lim * 0.6) / unit / 10) * 10) * unit;
    a.busy = true; a.wait = 1e9;
    // time allowed to get down to the holding speed before it counts against the driver
    const grace = 4 + Math.max(0, Math.abs(p.v) - x / 3.6) / 0.45;
    const gap = g.consist.length + 120 + Math.abs(p.v) * grace * 0.35;
    const rel = Math.max(2, (1.22 * lim) / 3.6 - x / 3.6);
    const deadline = grace * 1.5 + (gap + a.c.length + 25) / rel + 25;
    this.cur = { type: 'express', t: 0, x, s: p.s - gap, v: Math.abs(p.v) + 4, over: 0, passed: false, grace, deadline };
    g.msg(`Control: a late express is overtaking you on the next track. Hold ${g._spd(x)} or less until it has passed.`, 'warn', 8);
    g.audio?.chime?.([1175, 1568], 0.14, 0.12);
    return true;
  }
  _run_express(e, dt) {
    const g = this.g, p = g.phys, t = g.track, a = g.ai;
    const vt = (t.limitAt(clamp(e.s, 0, t.length)) / 3.6) * 1.22;
    e.v += clamp(vt - e.v, -0.5 * dt, 1.2 * dt);
    e.s += Math.max(e.v, Math.abs(p.v) + 1.5) * dt;
    a.c.group.visible = true;
    a.c.update(t, e.s, 1, g.route.aiTrack, e.v, dt);
    a.c.setLamps(2, g.night);
    const len = a.c.length;
    if (p.s > e.s - len - 5 && p.s < e.s + 5) g._whoosh = Math.min(1.6, (g._whoosh || 0) + dt * 4);
    if (!e.passed) {
      if (e.t > e.grace && Math.abs(p.v) * 3.6 > e.x + 4) e.over += dt;
      if (e.s - len > p.s + 25) { e.passed = true; e.passT = e.t; this._done(e, e.over < 2.5, e.over < 2.5 ? 'Express let through' : 'You held up the express'); }
      else if (e.t > e.deadline) { e.passed = true; e.passT = e.t; this._done(e, false, 'You held up the express'); }
    }
    if (e.passed && (e.s - len > p.s + 1500 || e.s > t.length + 600 || e.t > e.passT + 45)) this._end();
  }

  /** One line for the coach bar while an event needs the driver to do something. */
  coach(K) {
    const e = this.cur, g = this.g;
    if (!e || e.done) return '';
    const p = g.phys, kmh = Math.abs(p.v) * 3.6;
    const horn = g.touch ? 'the HORN button' : K('Space');
    if (e.type === 'cattle' || e.type === 'crossing') {
      const d = e.s - p.s, what = e.type === 'cattle' ? NAMES[e.name] + ' on the line' : 'Car stuck on the crossing';
      if (d < 0) return '';
      if (!e.horned) return `${what} in ${g._dist(d)} — hold ${horn} to sound the horn, and brake.`;
      return e.blocked ? `${e.type === 'cattle' ? 'They are moving off' : 'The car is pulling away'} — keep braking until the line is clear (${g._dist(d)}).` : 'Line clear — carry on.';
    }
    if (e.type === 'tsr') {
      if (p.s < e.s0) return kmh > e.v + 4 ? `Track workers in ${g._dist(e.s0 - p.s)} — slow to ${g._spd(e.v)} before the yellow board.` : '';
      if (p.s < e.s1) return kmh > e.v + 4 ? `Too fast — the temporary limit is ${g._spd(e.v)}.` : 'Passing the track workers — hold this speed.';
    }
    if (e.type === 'express' && !e.passed) return kmh > e.x + 4 ? `Slow to ${g._spd(e.x)} so the express can overtake.` : 'Hold this speed — the express is coming past.';
    return '';
  }
}
