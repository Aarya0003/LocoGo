// Everything around the driving itself: cosmetics shop, daily challenge, login streak,
// leaderboards, ghost runs and sharing. No rendering code lives here.
import { ROUTES, TIMES, WEATHER } from './routes.js';

/* ------------------------------------------------------------------ cosmetics catalogue */
export const PAINTS = [
  { id: 'stock', name: 'Factory livery', price: 0 },
  { id: 'saffron', name: 'Saffron Express', price: 6000, body: '#f4f1ea', accent: '#e8731a', accent2: '#3a3d42' },
  { id: 'ocean', name: 'Ocean Blue', price: 6000, body: '#eef2f5', accent: '#1565c0', accent2: '#0d2c54' },
  { id: 'forest', name: 'Forest Green', price: 6000, body: '#efe9d8', accent: '#1f6b3a', accent2: '#c9a227' },
  { id: 'crimson', name: 'Crimson Mail', price: 8000, body: '#f2ead8', accent: '#9e1b1b', accent2: '#1a1a1a' },
  { id: 'festival', name: 'Festival', price: 12000, body: '#fff3d6', accent: '#d81b60', accent2: '#00897b' },
  { id: 'midnight', name: 'Midnight Gold', price: 12000, body: '#1c1f26', accent: '#d4af37', accent2: '#3c4250' },
  { id: 'steel', name: 'Brushed Steel', price: 15000, body: '#b8bec4', accent: '#37474f', accent2: '#ff6f00' },
];
export const HORNS = [
  { id: 'stock', name: 'Standard horn', price: 0, desc: 'The horn the train was built with.' },
  { id: 'twotone', name: 'Two-tone express', price: 2500, desc: 'Classic high–low pair.', notes: [370, 466] },
  { id: 'chime5', name: 'Five-chime', price: 4000, desc: 'Big American chord.', notes: [277.2, 329.6, 392, 440, 554.4] },
  { id: 'deep', name: 'Ship horn', price: 4000, desc: 'Very low and very loud.', notes: [110, 138.6, 165] },
  { id: 'whistle', name: 'Steam whistle', price: 5000, desc: 'Bright three-note whistle.', notes: [880, 1108, 1320], wave: 'triangle' },
  { id: 'melody', name: 'Musical horn', price: 9000, desc: 'Plays a tune while you hold it.', melody: [523, 659, 784, 1047, 784, 659, 784, 1047] },
];
export const DECOR = [
  { id: 'chai', name: 'Cutting chai', price: 800, desc: 'A glass of tea on the desk.' },
  { id: 'nimbu', name: 'Lemon-chilli charm', price: 1000, desc: 'Hangs in the windscreen for luck.' },
  { id: 'plant', name: 'Desk plant', price: 1200, desc: 'A small potted plant.' },
  { id: 'garland', name: 'Marigold garland', price: 1500, desc: 'Strung across the top of the windscreen.' },
  { id: 'bunting', name: 'Festival bunting', price: 1800, desc: 'Coloured flags along the cab roof.' },
  { id: 'bobble', name: 'Bobble-head dog', price: 2000, desc: 'Nods along with the track.' },
];
export const paintById = (id) => PAINTS.find((p) => p.id === id) || PAINTS[0];
export const hornById = (id) => HORNS.find((p) => p.id === id) || HORNS[0];

/** Make sure the save has every field the cosmetics / retention features need. */
export function migrateMeta(s) {
  s.cos = s.cos || {};
  s.cos.paints = s.cos.paints || ['stock'];
  s.cos.horns = s.cos.horns || ['stock'];
  s.cos.decor = s.cos.decor || [];
  s.cos.paint = s.cos.paint || {};       // trainId -> paint id
  s.cos.horn = s.cos.horn || 'stock';
  s.cos.decorOn = s.cos.decorOn || [];   // equipped decorations
  s.streak = s.streak || { day: '', n: 0 };
  s.daily = s.daily || { day: '', best: 0, medal: 0 };
  s.best = s.best || {};                 // quick board id -> { score, code }
  for (const k of Object.keys(s.best)) if (k.startsWith('daily:')) delete s.best[k];   // old saves kept one per day
  s.name = s.name || `Driver${100 + Math.floor(Math.random() * 900)}`;
  s.stars = s.stars || 0;
  return s;
}

/* ------------------------------------------------------------------ dates, seeds */
export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Login streak: call once when the menu opens. Returns a reward to announce, or null. */
export function touchStreak(s) {
  const today = dayKey();
  if (s.streak.day === today) return null;
  if (s.streak.day && today < s.streak.day && Date.parse(s.streak.day) - Date.parse(today) <= 864e5) return null;    // the clock or time zone moved backwards: not a new day
  const y = new Date(); y.setDate(y.getDate() - 1);
  s.streak.n = s.streak.day === dayKey(y) ? s.streak.n + 1 : 1;
  s.streak.day = today;
  const reward = 150 * Math.min(s.streak.n, 7);
  s.money += reward;
  return { n: s.streak.n, reward, next: 150 * Math.min(s.streak.n + 1, 7) };
}

/** Today's challenge: the same route, light, weather and event order for everybody. */
/** Quick Play scores differ a lot by line (a metro stops every kilometre, a heavy freight is slow), so the daily
    medals are set per line. Gold is about what a careful, steady driver scores; measured with tools/selftest.js. */
export const PAR = { mumbai: 7000, konkan: 7500, delhi: 14000, darjeeling: 15000, london: 6000, rhine: 3500, swiss: 5500, tokyo: 8000, paris: 6500, arizona: 3000 };
export function medalsFor(routeId) {
  const par = PAR[routeId] || 8000;
  return [['Bronze', 0.3, 300], ['Silver', 0.6, 700], ['Gold', 1, 1500]].map(([name, k, pay]) => ({ name, score: Math.round((par * k) / 100) * 100, pay }));
}
export function dailySpec(day = dayKey()) {
  const h = hashStr('railsim-daily-' + day);
  const route = ROUTES[h % ROUTES.length];
  const time = ['morning', 'noon', 'evening', 'evening', 'dawn', 'night'][(h >>> 5) % 6];
  const weather = ['clear', 'clear', 'haze', 'overcast', 'rain'][(h >>> 9) % 5];
  return { day, seed: h, routeId: route.id, time, weather, trainId: route.train, board: 'daily:' + day };
}
/** Records a daily result; returns credits earned by newly reached medals. */
export function settleDaily(s, day, score, routeId) {
  const MEDALS = medalsFor(routeId);
  if (s.daily.day !== day) s.daily = { day, best: 0, medal: 0 };
  let medal = 0;
  MEDALS.forEach((m, i) => { if (score >= m.score) medal = i + 1; });
  let pay = 0;
  for (let i = s.daily.medal; i < medal; i++) pay += MEDALS[i].pay;
  s.daily.best = Math.max(s.daily.best, Math.round(score));
  s.daily.medal = Math.max(s.daily.medal, medal);
  s.money += pay;
  return { medal, pay };
}

/* ------------------------------------------------------------------ leaderboards (this device + the game server when there is one) */
const BKEY = 'railsim_boards_v1';
const readBoards = () => { try { return JSON.parse(localStorage.getItem(BKEY) || '{}'); } catch (e) { return {}; } };
export function localBoard(id) { return readBoards()[id] || []; }
const sortBoard = (rows) => rows.sort((a, b) => b.s - a.s).slice(0, 20);
// The packaged builds (tools/package.js sets RAILSIM_STATIC) and any other static host have no leaderboard
// server: after one 404 stop asking for it, so the console stays clean and nothing waits on a dead request.
let noServer = !!globalThis.RAILSIM_STATIC;
const gone = (r) => { if (r.status === 404 || r.status === 405 || r.status === 501) noServer = true; };
export async function submitScore(id, entry) {
  const all = readBoards();
  const prev = all[id] || [];
  delete all[id];                                     // re-insert at the end: the order of keys is the order of last use
  all[id] = sortBoard([...prev, entry]);
  // keep storage small: only the newest 40 boards
  // keep storage small: drop the oldest daily boards first, then the least recently played lines
  const keys = Object.keys(all), extra = keys.length - 40;
  if (extra > 0) {
    const daily = keys.filter((k) => k.startsWith('daily:')).sort();
    const order = [...daily, ...keys.filter((k) => !k.startsWith('daily:'))];
    for (const k of order.slice(0, extra)) delete all[k];
  }
  try { localStorage.setItem(BKEY, JSON.stringify(all)); } catch (e) { /* storage full */ }
  if (noServer) return;
  try {
    gone(await fetch('api/board?id=' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry), signal: AbortSignal.timeout(2500) }));
  } catch (e) { /* no server (static hosting): the local board still works */ }
}
export async function fetchBoard(id) {
  let remote = [], online = false;
  if (!noServer) try {
    const r = await fetch('api/board?id=' + encodeURIComponent(id), { signal: AbortSignal.timeout(2000) });
    if (r.ok && (r.headers.get('content-type') || '').includes('json')) { remote = await r.json(); online = true; } else gone(r);
  } catch (e) { /* offline */ }
  const seen = new Set(), rows = [];
  for (const e of [...remote, ...localBoard(id)]) {
    const k = `${e.n}|${e.s}`;
    if (seen.has(k) || typeof e.s !== 'number') continue;
    seen.add(k); rows.push(e);
  }
  return { rows: sortBoard(rows).slice(0, 10), online };
}

/* ------------------------------------------------------------------ ghost runs */
const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (str) => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
/** samples: distance along the line once per second. */
export function encodeGhost(hdr, samples) {
  const d = new Uint8Array(Math.max(0, samples.length - 1));
  for (let i = 1; i < samples.length; i++) d[i - 1] = Math.max(0, Math.min(255, Math.round(samples[i] - samples[i - 1])));
  const json = JSON.stringify({ ...hdr, s0: Math.round(samples[0] || 0), g: b64(d) });
  return b64(new TextEncoder().encode(json));
}
export function decodeGhost(code) {
  try {
    const o = JSON.parse(new TextDecoder().decode(unb64(code)));
    if (!o || typeof o !== 'object' || !ROUTES.some((r) => r.id === o.r) || !Number.isFinite(o.sc)) return null;
    // everything that is passed to Game.start must be a known key, or the run would fail to load
    if ((o.t !== undefined && !Object.hasOwn(TIMES, o.t)) || (o.w !== undefined && !Object.hasOwn(WEATHER, o.w))) return null;
    if ((o.sd !== undefined && !Number.isFinite(o.sd)) || (o.s0 !== undefined && !Number.isFinite(o.s0))) return null;
    if (o.tr !== undefined && typeof o.tr !== 'string') return null;
    if (o.u) o.u = Object.fromEntries(['traction', 'brakes', 'speed', 'tech'].map((k) => [k, Math.max(0, Math.min(3, Math.round(Number(o.u[k]) || 0)))]));
    else o.u = null;
    const d = unb64(o.g || '');
    const samples = [o.s0 || 0];
    for (const x of d) samples.push(samples[samples.length - 1] + x);
    o.n = String(o.n || 'Driver').replace(/[<>&"']/g, '').slice(0, 16);
    return { ...o, samples };
  } catch (e) { return null; }
}
export function ghostAt(samples, t) {
  if (!samples || !samples.length) return 0;
  const i = Math.floor(t);
  if (i >= samples.length - 1) return samples[samples.length - 1];
  if (i < 0) return samples[0];
  return samples[i] + (samples[i + 1] - samples[i]) * (t - i);
}

/* ------------------------------------------------------------------ sharing: result card image and short video clip */
function coverDraw(ctx, src, W, H) {
  const k = Math.max(W / src.width, H / src.height), w = src.width * k, h = src.height * k;
  ctx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h);
}
export function drawCard(ctx, src, W, H, info) {
  coverDraw(ctx, src, W, H);
  const g = ctx.createLinearGradient(0, H * 0.45, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.82)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const u = H / 720;
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  ctx.fillStyle = '#ffb21a'; ctx.font = `700 ${22 * u}px "Segoe UI", Arial`;
  ctx.fillText((info.kicker || '').toUpperCase(), 48 * u, H - 150 * u);
  ctx.fillStyle = '#fff'; ctx.font = `800 ${76 * u}px "Segoe UI", Arial`;
  ctx.fillText(info.big || '', 48 * u, H - 78 * u);
  ctx.font = `600 ${26 * u}px "Segoe UI", Arial`; ctx.fillStyle = '#e9edf1';
  ctx.fillText(info.line || '', 48 * u, H - 38 * u);
  ctx.textAlign = 'right'; ctx.font = `800 ${30 * u}px "Segoe UI", Arial`; ctx.fillStyle = '#fff';
  ctx.fillText('RAILSIM', W - 48 * u, H - 62 * u);
  ctx.font = `400 ${18 * u}px "Segoe UI", Arial`; ctx.fillStyle = '#ffb21a';
  ctx.fillText('World Lines', W - 48 * u, H - 38 * u);
}
export function makeCard(src, info, W = 1280, H = 720) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  drawCard(c.getContext('2d'), src, W, H, info);
  return c;
}
export function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
/** Hand a file to the phone's share sheet when there is one, otherwise download it. */
export async function shareOrSave(blob, name, text) {
  try {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], text }); return 'shared'; }
  } catch (e) { if (e?.name === 'AbortError') return 'cancelled'; }
  saveBlob(blob, name);
  return 'saved';
}
/** Records the game canvas with a caption burned in. Call frame() after every rendered frame. */
export class ClipRecorder {
  constructor(src, info, W = 960, H = 540) {
    this.src = src; this.info = info;
    this.c = document.createElement('canvas'); this.c.width = W; this.c.height = H;
    this.ctx = this.c.getContext('2d');
    this.active = false;
  }
  static supported() { return !!(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream); }
  start(seconds = 8) {
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    this.frame();
    const stream = this.c.captureStream(30);
    const rec = (this.rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 5e6 }));
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    this.active = true; this.t0 = performance.now(); this.dur = seconds * 1000;
    return new Promise((res) => {
      rec.onstop = () => { this.active = false; stream.getTracks().forEach((t) => t.stop()); res(new Blob(chunks, { type: (type || 'video/webm').split(';')[0] })); };
      rec.start(250);
      this._timer = setTimeout(() => this.stop(), this.dur + 150);
    });
  }
  get progress() { return this.active ? Math.min(1, (performance.now() - this.t0) / this.dur) : 0; }
  frame() { drawCard(this.ctx, this.src, this.c.width, this.c.height, this.info); }
  stop() { clearTimeout(this._timer); if (this.rec && this.rec.state !== 'inactive') this.rec.stop(); }
}
