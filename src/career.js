import { TRAINS } from './trains.js';
import { migrateMeta } from './meta.js';

/** Career progression: cities unlock in order, missions pay credits + XP, credits buy trains and upgrades. */
export const ORDER = ['mumbai', 'konkan', 'delhi', 'darjeeling', 'london', 'rhine', 'swiss', 'tokyo', 'paris', 'arizona'];
/** Which city's "First Shift" unlocks each city (the two Indian specials branch off the main chain). */
export const REQ = { konkan: 'mumbai', delhi: 'mumbai', darjeeling: 'delhi', london: 'delhi', rhine: 'london', swiss: 'rhine', tokyo: 'swiss', paris: 'tokyo', arizona: 'paris' };
const TIER = { mumbai: 0, konkan: 1, delhi: 1, darjeeling: 2, london: 2, rhine: 3, swiss: 4, tokyo: 5, paris: 6, arizona: 7 };

export const CITY = {
  mumbai: { pay: 900, trains: { in_emu: 0, in_emu_ac: 16000 }, night: 'night', bad: 'rain' },
  konkan: { pay: 1000, trains: { in_vb: 0, in_vb_new: 24000 }, night: 'evening', bad: 'rain' },
  darjeeling: { pay: 1200, trains: { in_toy: 0, in_toy_steam: 20000 }, night: 'dawn', bad: 'fog' },
  delhi: { pay: 1100, trains: { dl_metro: 0, dl_metro_new: 22000 }, night: 'night', bad: 'fog' },
  london: { pay: 1400, trains: { gb_emu: 0, gb_emu_new: 30000 }, night: 'evening', bad: 'rain' },
  rhine: { pay: 1700, trains: { de_re: 0, de_re_new: 38000 }, night: 'night', bad: 'fog' },
  swiss: { pay: 2100, trains: { ch_ic: 0, ch_ic_new: 48000 }, night: 'evening', bad: 'overcast' },
  tokyo: { pay: 2600, trains: { jp_hsr: 0, jp_hsr_new: 65000 }, night: 'night', bad: 'rain' },
  paris: { pay: 3200, trains: { fr_tgv: 0, fr_tgv_new: 80000 }, night: 'night', bad: 'rain' },
  arizona: { pay: 4000, trains: { us_freight: 0, us_freight_3: 95000 }, night: 'night', bad: 'fog' },
};

export function missionsFor(cityId) {
  const c = CITY[cityId];
  return [
    { id: 0, title: 'First Shift', desc: 'Complete the whole route.', time: null, weather: null, reward: c.pay * 2, xp: 100 },
    { id: 1, title: 'Rush Hour', desc: 'Every stop within ±60 s of the timetable, no signal passed at danger.', time: c.night, weather: null, reward: c.pay * 3, xp: 200 },
    { id: 2, title: 'Master Driver', desc: 'Grade A or better, every stop within 3 m of the marker, no penalty brakes.', time: null, weather: c.bad, reward: c.pay * 5, xp: 400 },
  ];
}

export const UPGRADES = {
  traction: { name: 'Traction motors', desc: '+10% tractive effort and power per level', cost: [4000, 9000, 18000] },
  brakes: { name: 'Brake system', desc: '+8% braking performance per level', cost: [3500, 8000, 16000] },
  speed: { name: 'Top speed', desc: '+6% maximum speed per level (line limits still apply)', cost: [5000, 11000, 22000] },
  tech: { name: 'Cab technology', desc: 'L1 braking predictor · L2 cruise control [K] · L3 precision-stop assist', cost: [3000, 7000, 14000] },
};
const tierK = (cityId) => 1 + (TIER[cityId] || 0) * 0.35;
export function upgradeCost(cityId, kind, level) { return Math.round(UPGRADES[kind].cost[level] * tierK(cityId) / 100) * 100; }

const KEY = 'railsim_career_v1';
export function loadCareer() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { s = null; }
  if (!s) s = { money: 2500, xp: 0, done: {}, owned: {}, active: {}, upgrades: {} };
  migrateMeta(s);
  for (const id of ORDER) {
    s.done[id] = s.done[id] || [false, false, false];
    const base = Object.keys(CITY[id].trains)[0];
    if (isUnlocked(s, id)) { s.owned[base] = true; s.active[id] = s.active[id] || base; }
  }
  return s;
}
export function saveCareer(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* storage unavailable */ } }
export function isUnlocked(s, cityId) {
  const need = REQ[cityId];
  return !need || !!s.done[need]?.[0];
}
export function level(s) { return 1 + Math.floor(Math.sqrt(s.xp / 120)); }
export function ups(s, trainId) { return (s.upgrades[trainId] = s.upgrades[trainId] || { traction: 0, brakes: 0, speed: 0, tech: 0 }); }

/** Returns a spec object with the player's upgrades applied. */
export function applyUpgrades(trainId, u = { traction: 0, brakes: 0, speed: 0, tech: 0 }) {
  const b = TRAINS[trainId];
  const k = 1 + 0.1 * u.traction, bk = 1 + 0.08 * u.brakes, sk = 1 + 0.06 * u.speed;
  const spec = { ...b, consist: b.consist, TEmax: b.TEmax * k, Pmax: b.Pmax * k, regenMax: b.regenMax * bk, regenPower: b.regenPower * bk, maxKmh: b.maxKmh * sk, tech: u.tech, id: trainId };
  for (const f of ['epDecel', 'ebDecel', 'serviceDecel', 'emgDecel', 'indDecel']) if (b[f]) spec[f] = b[f] * bk;
  return spec;
}

/** Evaluate a finished run against the mission, award credits/XP, unlock the next city. */
export function settleRun(s, cityId, missionId, run) {
  const ms = missionsFor(cityId);
  const m = ms[missionId];
  const freight = cityId === 'arizona';
  const extra = run.tips || 0;
  const stops = run.stops.filter((x) => !isNaN(x.err));
  const allStops = run.stops.length > 0 && stops.length === run.stops.length;
  let ok = run.finished;
  const checks = [];
  if (missionId >= 1) {
    const punctual = allStops && stops.every((x) => Math.abs(x.delay) <= 60);
    checks.push(['All stops within ±60 s', punctual], ['No SPAD', run.spads === 0]);
    ok = ok && punctual && run.spads === 0;
  }
  if (missionId === 2) {
    const tol = freight ? 10 : 3;
    const acc = allStops && stops.every((x) => Math.abs(x.err) <= tol);
    const grade = run.score >= 1000;
    checks.length = 0;
    checks.push([`Grade A or better (score ≥ 1000)`, grade], [`Every stop within ${tol} m`, acc], ['No penalty brakes', run.penalties === 0]);
    ok = run.finished && grade && acc && run.penalties === 0;
  }
  if (missionId === 0) checks.push(['Route completed', run.finished]);
  const pay = run.finished ? Math.round(CITY[cityId].pay * Math.max(0.3, Math.min(1.6, run.score / 1000))) : 0;
  const first = ok && !s.done[cityId][missionId];
  const before = ORDER.filter((id) => isUnlocked(s, id)).length;
  if (ok) s.done[cityId][missionId] = true;
  const bonus = first ? m.reward : 0;
  s.money += pay + bonus + extra;
  s.xp += (run.finished ? 40 : 10) + (first ? m.xp : 0);
  const after = ORDER.filter((id) => isUnlocked(s, id));
  const fresh = after.filter((id) => !s.active[id]);
  for (const id of fresh) { const base = Object.keys(CITY[id].trains)[0]; s.owned[base] = true; s.active[id] = base; }
  const newCity = after.length > before ? fresh[0] || after[after.length - 1] : null;
  const newCities = after.length > before ? fresh : [];
  saveCareer(s);
  return { ok, first, pay, bonus, checks, newCity, newCities, mission: m, tips: extra };
}

/** Quick Play payout: credits scale with the score and with how far along the career the city is. */
export function settleQuick(s, cityId, score) {
  // daily challenges and friends' links can be played on a locked line: pay the best rate already unlocked
  const payCity = isUnlocked(s, cityId) ? cityId : ORDER.filter((id) => isUnlocked(s, id)).reduce((a, b) => (CITY[b].pay > CITY[a].pay ? b : a), ORDER[0]);
  const pay = Math.round((Math.max(0, score) * CITY[payCity].pay) / 12000 / 10) * 10;
  s.money += pay;
  s.xp += 15 + Math.round(Math.max(0, score) / 400);
  saveCareer(s);
  return { pay };
}

/** Re-read the save before changing it, so a second open tab cannot overwrite credits earned in another. */
export function refreshCareer(s) {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch (e) { return s; }      // storage blocked: keep what is in memory
  return raw ? Object.assign(s, loadCareer()) : s;
}
