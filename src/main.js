import * as THREE from 'three';
import { ROUTES, TIMES, WEATHER } from './routes.js';
import { Track } from './track.js';
import { TRAINS, Consist, setTrainTextures } from './trains.js';
import { TrainPhysics, BCMAX } from './physics.js';
import { World } from './world.js';
import { Signalling, ASPECT_NAMES } from './signals.js';
import { Cab } from './cab.js';
import { TrainAudio } from './audio.js';
import { clamp, lerp, fmtClock, fmtDelay, yieldUI, rng } from './util.js';
import { loadSky, Post, patchShadowFilter, patchFog, pbr, shared } from './gfx.js';
import { ORDER, REQ, CITY, missionsFor, UPGRADES, upgradeCost, loadCareer, saveCareer, isUnlocked, level, ups, applyUpgrades, settleRun, settleQuick, refreshCareer } from './career.js';
import { PAINTS, HORNS, DECOR, paintById, hornById, touchStreak, dailySpec, settleDaily, medalsFor, submitScore, fetchBoard, encodeGhost, decodeGhost, ghostAt, makeCard, shareOrSave, ClipRecorder } from './meta.js';
import { Events } from './events.js';
import { Arcade, Comfort, rateStop, starText } from './play.js';
import { TouchUI, isTouchDevice } from './touch.js';
import { portal } from './portal.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
await portal.init();                                   // CrazyGames build only; returns at once everywhere else
/** The menu page. Keeps any query parameters a game portal put on the URL and drops the game's own. */
const menuUrl = (tab) => {
  const u = new URL(location.href);
  for (const k of ['route', 'time', 'weather', 'q', 'tab', 'ghost', 'autostart', 'intro']) u.searchParams.delete(k);
  if (tab) u.searchParams.set('tab', tab);
  return (u.pathname + u.search).replace(/"/g, '%22');
};
/** localStorage can throw (blocked site data, some embeds): the game must still run, just without saving settings. */
const ls = {
  get: (k) => { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { window.localStorage.setItem(k, v); } catch (e) { /* not saved */ } },
  del: (k) => { try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ } },
};

/* =====================================================================
 * Menu: career map, garage & shop, free drive, settings
 * ===================================================================== */
const career = loadCareer();
const routeById = (id) => ROUTES.find((r) => r.id === id);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const sel = { route: params.get('route') || 'mumbai', time: params.get('time') || '', weather: params.get('weather') || '', q: params.get('q') || ls.get('rs_q2') || 'auto', garage: 'mumbai', tab: params.get('tab') || 'play', quick: ls.get('rs_qcity') || 'mumbai' };
const esc = (t) => String(t).replace(/[<>&"']/g, '');
const streakNews = touchStreak(career);
saveCareer(career);
const ghostParam = params.get('ghost') || portal.inviteParam('ghost');
const challenge = ghostParam ? decodeGhost(ghostParam) : null;
const trainStats = (id) => { const t = TRAINS[id]; return { kw: t.Pmax, kmh: t.maxKmh, te: t.TEmax }; };

function refreshWallet() {
  $('money').textContent = fmt(career.money);
  const lv = level(career);
  $('lvl').textContent = lv;
  const cur = 120 * (lv - 1) ** 2, nxt = 120 * lv ** 2;
  $('xpfill').style.width = `${clamp(((career.xp - cur) / (nxt - cur)) * 100, 0, 100)}%`;
}
function showTab(tab) {
  sel.tab = tab;
  refreshWallet();
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const t of ['play', 'career', 'garage', 'free', 'settings']) $(`tab-${t}`).hidden = t !== tab;
  ({ play: renderPlay, career: renderCareer, garage: renderGarage, free: renderFree, settings: renderSettings })[tab]();
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => showTab(b.dataset.tab);

/* ---------- Play tab: Quick Play, daily challenge, streak, leaderboard, friend challenges */
function startQuick(routeId, opt = {}) {
  const r = routeById(routeId);
  const fair = !!(opt.daily || opt.ghost);
  game.start(r, opt.time || r.defaults.time, opt.weather || r.defaults.weather, sel.q, {
    mode: 'quick', cityId: r.id, trainId: opt.trainId || (fair ? r.train : career.active[r.id] || r.train),
    seed: opt.seed ?? ((Math.random() * 2147483647) | 0), fixedSeed: opt.seed !== undefined, daily: opt.daily || null, ghost: opt.ghost || null, fair,
  });
}
function raceGhost(code) {
  const gh = typeof code === 'string' ? decodeGhost(code.trim().replace(/^.*ghost=/, '')) : code;
  if (!gh) { alert('That challenge code could not be read.'); return; }
  startQuick(gh.r, { seed: gh.sd, time: gh.t, weather: gh.w, trainId: Object.hasOwn(TRAINS, gh.tr || '') ? gh.tr : undefined, ghost: gh });
}
async function fillBoard(el, id, withRace = true) {
  el.innerHTML = '<div class="dim">Loading…</div>';
  const { rows, online } = await fetchBoard(id);
  if (!el.isConnected) return;
  el.innerHTML = rows.length ? rows.map((e, i) => `<div class="lbrow ${e.n === career.name ? 'me' : ''}"><i>${i + 1}</i><b>${esc(e.n)}</b><span>${fmt(e.s)}</span>${withRace && e.g ? `<button class="chip race" data-g="${esc(e.g)}">Race</button>` : ''}</div>`).join('') + `<div class="dim" style="margin-top:6px">${online ? 'Shared board — everyone playing on this server' : 'Scores on this device'}</div>`
    : '<div class="dim">No scores yet — set the first one.</div>';
  for (const b of el.querySelectorAll('.race')) b.onclick = () => raceGhost(b.dataset.g);
}
function renderPlay() {
  refreshWallet();
  const box = $('tab-play');
  if (!isUnlocked(career, sel.quick)) sel.quick = 'mumbai';
  const r = routeById(sel.quick), best = career.best['quick:' + r.id];
  const d = dailySpec(), dr = routeById(d.routeId), dm = career.daily.day === d.day ? career.daily : { best: 0, medal: 0 };
  const st = career.streak;
  box.innerHTML = `
    ${challenge ? `<div class="pcard chal"><div><div class="rc">Challenge from ${esc(challenge.n)}</div><div class="rn">Beat ${fmt(challenge.sc)} in ${routeById(challenge.r).city}</div><div class="rb">Same train, same weather, same surprises. Their ghost runs beside you.</div></div><button class="play xl" id="chalGo">ACCEPT</button></div>` : ''}
    ${streakNews ? `<div class="pcard streakNews">🔥 Day ${streakNews.n} streak — <b>+${fmt(streakNews.reward)} credits</b> added. Come back tomorrow for +${fmt(streakNews.next)}.</div>` : ''}
    <div class="playgrid">
      <div class="pcard hero">
        <div class="rc">Quick Play</div>
        <div class="rn">Already rolling. 2½ minutes.</div>
        <div class="rb">You start at line speed. Hold the speed for points, stop on the marker for a multiplier and extra time, and deal with whatever turns up on the line.</div>
        <div class="chips">${ORDER.map((id) => `<button class="chip ${id === r.id ? 'on' : ''}" data-c="${id}" ${isUnlocked(career, id) ? '' : 'disabled'}>${isUnlocked(career, id) ? '' : '🔒 '}${routeById(id).city}</button>`).join('')}</div>
        <div class="herorow"><button class="play xl" id="quickGo">PLAY NOW</button>
          <div class="dim">${TRAINS[career.active[r.id] || r.train].name}<br>${best ? `Your best: <b class="acc">${fmt(best.score)}</b>` : 'No score yet on this line'}</div>
          ${best ? '<button class="chip" id="bestGo">Race my best</button>' : ''}</div>
      </div>
      <div class="pcard">
        <div class="rc">Daily challenge · ${d.day}</div>
        <div class="rn">${dr.city}</div>
        <div class="rb">${dr.name} · ${TIMES[d.time].label} · ${WEATHER[d.weather].label}. The same run for every driver today${isUnlocked(career, dr.id) ? '' : ' — this city is still locked in your career, so today is a free taste'}.</div>
        <div class="medals">${medalsFor(d.routeId).map((m, i) => `<div class="${dm.medal > i ? 'got' : ''}"><big>${['🥉', '🥈', '🥇'][i]}</big>${fmt(m.score)}<small>+${fmt(m.pay)}</small></div>`).join('')}</div>
        <div class="herorow"><button class="play xl" id="dailyGo">PLAY</button><div class="dim">${dm.best ? `Today's best: <b class="acc">${fmt(dm.best)}</b>` : 'Not played today'}</div></div>
      </div>
      <div class="pcard">
        <div class="rc">Login streak</div>
        <div class="rn">🔥 ${st.n} day${st.n === 1 ? '' : 's'}</div>
        <div class="week">${[1, 2, 3, 4, 5, 6, 7].map((i) => `<div class="${i <= Math.min(st.n, 7) ? 'on' : ''}">${i}<small>+${150 * i}</small></div>`).join('')}</div>
        <div class="rb">Play on consecutive days: the reward grows to +1,050 credits a day.</div>
      </div>
      <div class="pcard">
        <div class="rc">Leaderboard · ${r.city}</div>
        <div id="lb"></div>
        <div class="rc" style="margin-top:14px">Today's challenge</div>
        <div id="lbDaily"></div>
      </div>
      <div class="pcard">
        <div class="rc">Race a friend</div>
        <div class="rb">Finish a Quick Play run and press “Copy challenge link”. Paste a link or code you were sent here to race their ghost.</div>
        <div class="herorow"><input id="ghostIn" placeholder="Paste challenge link or code"><button class="play" id="ghostGo">RACE</button></div>
        <label class="nm">Your name on leaderboards<input id="nameIn" maxlength="16" value="${esc(career.name)}"></label>
      </div>
    </div>`;
  for (const b of box.querySelectorAll('.hero .chip[data-c]')) b.onclick = () => { sel.quick = b.dataset.c; ls.set('rs_qcity', sel.quick); renderPlay(); };
  $('quickGo').onclick = () => startQuick(r.id);
  if (best) $('bestGo').onclick = () => raceGhost(best.code);
  $('dailyGo').onclick = () => startQuick(d.routeId, { seed: d.seed, time: d.time, weather: d.weather, trainId: d.trainId, daily: d });
  if (challenge) $('chalGo').onclick = () => raceGhost(challenge);
  $('ghostGo').onclick = () => raceGhost($('ghostIn').value);
  $('nameIn').onchange = () => { career.name = esc($('nameIn').value).trim().slice(0, 16) || career.name; saveCareer(career); };
  fillBoard($('lb'), 'quick:' + r.id);
  fillBoard($('lbDaily'), d.board, false);
}

function renderCareer() {
  refreshWallet();
  const box = $('tab-career');
  box.innerHTML = `<div class="cities">${ORDER.map((id, i) => {
    const r = routeById(id), un = isUnlocked(career, id), ms = missionsFor(id);
    const prev = REQ[id] ? routeById(REQ[id]) : null;
    const done = career.done[id].filter(Boolean).length;
    return `<div class="city ${un ? '' : 'locked'}">
      <div class="num">${i + 1}</div>
      <div class="rc">${r.country}${done ? ` · ${'★'.repeat(done)}${'☆'.repeat(3 - done)}` : ''}</div>
      <div class="rn">${r.city}</div><div class="rl">${r.name}</div>
      <div class="rb">${r.blurb}</div>
      <div class="rt">Your train: ${TRAINS[career.active[id] || r.train].name}</div>
      ${ms.map((m) => `<div class="mission">
        <div class="st ${career.done[id][m.id] ? 'ok' : ''}">${career.done[id][m.id] ? '✓' : m.id + 1}</div>
        <div class="tx"><b>${m.title}</b><span>${m.desc}${m.time ? ` · ${TIMES[m.time].label}` : ''}${m.weather ? ` · ${WEATHER[m.weather].label}` : ''}</span></div>
        <div class="rw">+${fmt(m.reward)}<br>+${m.xp} XP</div>
        <button class="play" data-city="${id}" data-m="${m.id}" ${un ? '' : 'disabled'}>PLAY</button></div>`).join('')}
      <div class="lock"><big>🔒</big>Complete “First Shift” in ${prev ? prev.city : ''} to unlock</div>
    </div>`;
  }).join('')}</div>`;
  for (const b of box.querySelectorAll('.play')) b.onclick = () => startCareer(b.dataset.city, +b.dataset.m);
}
function startCareer(cityId, mid) {
  const r = routeById(cityId), m = missionsFor(cityId)[mid];
  const trainId = career.active[cityId] || r.train;
  game.start(r, m.time || r.defaults.time, m.weather || r.defaults.weather, sel.q, { mode: 'career', cityId, missionId: mid, trainId });
}

function renderGarage() {
  refreshWallet();
  const box = $('tab-garage');
  const city = isUnlocked(career, sel.garage) ? sel.garage : 'mumbai';
  const trains = CITY[city].trains;
  const active = career.active[city];
  box.innerHTML = `<div class="chips">${ORDER.map((id) => `<button class="chip ${id === city ? 'on' : ''}" data-c="${id}" ${isUnlocked(career, id) ? '' : 'disabled'}>${isUnlocked(career, id) ? '' : '🔒 '}${routeById(id).city}</button>`).join('')}</div>
  <div class="garage">${Object.entries(trains).map(([tid, price]) => {
    const st = trainStats(tid), own = !!career.owned[tid], isAct = tid === active, u = ups(career, tid);
    return `<div class="tcard ${isAct ? 'active' : ''}">
      <div class="rc">${isAct ? 'IN SERVICE' : own ? 'OWNED' : 'FOR SALE'}</div><div class="rl" style="font-size:17px">${TRAINS[tid].name}</div>
      <div class="stats"><div><small>POWER</small><b>${fmt(st.kw * (1 + 0.1 * u.traction))} kW</b></div><div><small>TOP SPEED</small><b>${fmt(st.kmh * (1 + 0.06 * u.speed))} km/h</b></div><div><small>TRACTIVE EFFORT</small><b>${fmt(st.te * (1 + 0.1 * u.traction))} kN</b></div></div>
      ${own ? (isAct ? '' : `<button class="play" data-act="use" data-t="${tid}">PUT IN SERVICE</button>`) : `<button class="play" data-act="buy" data-t="${tid}" data-p="${price}" ${career.money >= price ? '' : 'disabled'}>BUY · ${fmt(price)}</button>`}
      ${own ? Object.entries(UPGRADES).map(([k, U]) => {
        const lv = u[k], cost = lv < 3 ? upgradeCost(city, k, lv) : 0;
        return `<div class="upg"><div class="tx"><b>${U.name}</b><span>${U.desc}</span></div><div class="pips">${[0, 1, 2].map((i) => `<i class="${i < lv ? 'on' : ''}"></i>`).join('')}</div>
          ${lv < 3 ? `<button class="play" data-act="up" data-t="${tid}" data-k="${k}" data-p="${cost}" ${career.money >= cost ? '' : 'disabled'}>${fmt(cost)}</button>` : '<b class="good">MAX</b>'}</div>`;
      }).join('') : ''}
    </div>`;
  }).join('')}</div>
  <h3 class="sec">Paint shop <small>for ${TRAINS[active].name}</small></h3>
  <div class="swatches">${PAINTS.map((p) => { const own = career.cos.paints.includes(p.id), on = (career.cos.paint[active] || 'stock') === p.id; return `<button class="sw ${on ? 'on' : ''}" data-cos="paint" data-id="${p.id}" data-p="${p.price}" ${own || career.money >= p.price ? '' : 'disabled'}><i style="background:${p.body ? `linear-gradient(135deg, ${p.body} 0 46%, ${p.accent} 46% 78%, ${p.accent2} 78%)` : 'repeating-linear-gradient(45deg,#555 0 6px,#777 6px 12px)'}"></i><b>${p.name}</b><span>${on ? 'Applied' : own ? 'Apply' : fmt(p.price)}</span></button>`; }).join('')}</div>
  <h3 class="sec">Horns <small>used on every train</small></h3>
  <div class="swatches">${HORNS.map((p) => { const own = career.cos.horns.includes(p.id), on = career.cos.horn === p.id; return `<button class="sw ${on ? 'on' : ''}" data-cos="horn" data-id="${p.id}" data-p="${p.price}" ${own || career.money >= p.price ? '' : 'disabled'}><b>📯 ${p.name}</b><em>${p.desc}</em><span>${on ? 'Fitted' : own ? 'Fit' : fmt(p.price)}</span></button>`; }).join('')}</div>
  <h3 class="sec">Cab decorations <small>up to three at a time</small></h3>
  <div class="swatches">${DECOR.map((p) => { const own = career.cos.decor.includes(p.id), on = career.cos.decorOn.includes(p.id); return `<button class="sw ${on ? 'on' : ''}" data-cos="decor" data-id="${p.id}" data-p="${p.price}" ${own || career.money >= p.price ? '' : 'disabled'}><b>${p.name}</b><em>${p.desc}</em><span>${on ? 'In the cab ✓' : own ? 'Put in cab' : fmt(p.price)}</span></button>`; }).join('')}</div>`;
  for (const b of box.querySelectorAll('[data-cos]')) b.onclick = () => {
    refreshCareer(career);
    const kind = b.dataset.cos, id = b.dataset.id, price = +b.dataset.p, cos = career.cos;
    const ownedList = { paint: cos.paints, horn: cos.horns, decor: cos.decor }[kind];
    if (!ownedList.includes(id)) { if (career.money < price) return; career.money -= price; ownedList.push(id); }
    if (kind === 'paint') cos.paint[active] = id;
    if (kind === 'horn') { cos.horn = id; previewHorn(hornById(id)); }
    if (kind === 'decor') { const i = cos.decorOn.indexOf(id); if (i >= 0) cos.decorOn.splice(i, 1); else { cos.decorOn.push(id); if (cos.decorOn.length > 3) cos.decorOn.shift(); } }
    saveCareer(career); renderGarage();
  };
  for (const b of box.querySelectorAll('.chip')) b.onclick = () => { sel.garage = b.dataset.c; renderGarage(); };
  for (const b of box.querySelectorAll('[data-act]')) b.onclick = () => {
    refreshCareer(career);
    const t = b.dataset.t, p = +b.dataset.p || 0;
    if (b.dataset.act === 'buy' && career.money >= p) { career.money -= p; career.owned[t] = true; career.active[city] = t; }
    if (b.dataset.act === 'use') career.active[city] = t;
    if (b.dataset.act === 'up' && career.money >= p) { career.money -= p; ups(career, t)[b.dataset.k]++; }
    saveCareer(career); renderGarage();
  };
}

let _hornCtx = null;
function previewHorn(h) {
  try {
    const c = (_hornCtx = _hornCtx || new AudioContext()), t = c.currentTime;
    const notes = h.melody || h.notes || [311, 370];
    notes.forEach((f, i) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = h.wave || 'sawtooth'; o.frequency.value = f;
      const t0 = h.melody ? t + i * 0.16 : t, t1 = h.melody ? t0 + 0.15 : t + 0.9;
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.07, t0 + 0.03); g.gain.setValueAtTime(0.07, t1 - 0.05); g.gain.linearRampToValueAtTime(0, t1);
      o.connect(g).connect(c.destination); o.start(t0); o.stop(t1 + 0.02);
    });
  } catch (e) { /* no audio */ }
}

function renderFree() {
  refreshWallet();
  const box = $('routes');
  if (!isUnlocked(career, sel.route)) sel.route = 'mumbai';
  box.innerHTML = '';
  for (const id of ORDER) {
    const r = routeById(id), un = isUnlocked(career, id);
    const d = document.createElement('button');
    d.className = 'route' + (id === sel.route ? ' on' : '');
    d.disabled = !un; if (!un) d.style.opacity = 0.35;
    d.innerHTML = `<div class="rc">${un ? '' : '🔒 '}${r.country}</div><div class="rn">${r.city}</div><div class="rl">${r.name}</div><div class="rb">${r.blurb}</div>`;
    d.onclick = () => { sel.route = id; sel.time = ''; sel.weather = ''; renderFree(); };
    box.appendChild(d);
  }
  const r = routeById(sel.route);
  const ot = $('optTime'), ow = $('optWeather'), otr = $('optTrain');
  ot.innerHTML = Object.entries(TIMES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  ow.innerHTML = Object.entries(WEATHER).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  otr.innerHTML = Object.keys(CITY[sel.route].trains).filter((t) => career.owned[t]).map((t) => `<option value="${t}" ${t === career.active[sel.route] ? 'selected' : ''}>${TRAINS[t].name}</option>`).join('');
  ot.value = sel.time || r.defaults.time; ow.value = sel.weather || r.defaults.weather;
  ot.onchange = () => (sel.time = ot.value); ow.onchange = () => (sel.weather = ow.value);
}
$('startBtn').onclick = () => {
  const r = routeById(sel.route);
  game.start(r, $('optTime').value, $('optWeather').value, sel.q, { mode: 'free', cityId: r.id, trainId: $('optTrain').value || r.train });
};
function renderSettings() {
  const oq = $('optQuality');
  oq.value = sel.q;
  oq.onchange = () => { sel.q = oq.value; ls.set('rs_q2', sel.q); };
  const oa = $('optAssist');
  oa.value = ls.get('rs_assist') === '0' ? '0' : '1';
  oa.onchange = () => ls.set('rs_assist', oa.value);
  const bind = (id, key, def) => { const o = $(id); o.value = ls.get(key) ?? def; o.onchange = () => ls.set(key, o.value); };
  bind('optCtrl', 'rs_ctrl', 'auto'); bind('optEvents', 'rs_events', '1'); bind('optTouch', 'rs_touch', 'auto');
  $('resetBtn').onclick = () => { if (confirm('Reset all career progress, credits and trains?')) { ls.del('railsim_career_v1'); location.reload(); } };
}
showTab(sel.tab);
// another tab spent or earned credits: show the saved state, not this tab's stale copy
addEventListener('storage', (e) => { if (e.key === 'railsim_career_v1' && !game.running) { refreshCareer(career); showTab(sel.tab); } });

/* =====================================================================
 * Game
 * ===================================================================== */
class Game {
  constructor() {
    this.canvas = $('c');
    this.keys = {};
    this.running = false;
    portal.onMute(() => this.audio?.setMuted(this.muted || portal.muted));   // the portal's mute wins over the game's own
  }

  /** Starts a run; if anything fails while loading, say so instead of leaving the loading screen up for ever. */
  async start(...args) {
    try { await this._start(...args); }
    catch (e) {
      console.error(e);
      this.running = false;
      $('loading').hidden = false;
      $('loadText').innerHTML = `This run could not be loaded (${esc(e?.message || e)}). <a href="${menuUrl()}" style="color:var(--acc)">Back to the menu</a>`;
    }
  }
  async _start(route, timeKey, weatherKey, quality, session = { mode: 'free', cityId: route.id, trainId: route.train }) {
    this.session = session;
    this.quick = session.mode === 'quick';
    this.touch = isTouchDevice();
    const ctrlPref = ls.get('rs_ctrl') || 'auto';
    this.simple = this.quick || ctrlPref === 'simple' || (ctrlPref === 'auto' && this.touch);
    this.eventsOn = !!session.fair || ls.get('rs_events') !== '0';      // a daily or a ghost race has the same surprises for everyone
    this._portrait = matchMedia('(orientation: portrait) and (pointer: coarse)');
    if (this.touch && !portal.ownsFullscreen) TouchUI.goFullscreen();
    portal.loadingStart();
    $('menu').hidden = true;
    document.body.classList.add('ingame');
    $('loading').hidden = false;
    const prog = (t, f) => { $('loadText').textContent = t; $('loadBar').style.width = `${Math.round(f * 100)}%`; };
    prog('Initialising renderer', 0);
    await tick();
    quality = resolveQuality(quality);
    this.assist = this.quick || ls.get('rs_assist') !== '0';
    this.route = route; this.q = quality;
    const tier = (this.tier = TIERS[quality]);
    this.timeCfg = TIMES[timeKey]; this.wx = WEATHER[weatherKey]; this.timeKey = timeKey; this.weatherKey = weatherKey;
    this.imperial = route.units === 'imperial';
    this.mph = this.imperial || route.speedUnit === 'mph';
    const trainId = session.trainId && TRAINS[session.trainId] ? session.trainId : route.train;
    const spec = (this.spec = applyUpgrades(trainId, session.ghost ? session.ghost.u || undefined : session.fair ? undefined : career.upgrades[trainId]));
    // audio context must be created inside the click gesture
    try { this.audio = new TrainAudio(spec, route, { horn: hornById(career.cos.horn) }); } catch (e) { this.audio = null; }
    if (portal.muted) this.audio?.setMuted(true);

    const renderer = (this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, powerPreference: 'high-performance', stencil: false }));
    // dynamic resolution: the internal render scale adapts to hold the frame rate
    const maxScale = Math.min(tier.maxScale, Math.max(1, devicePixelRatio));
    this.drs = { scale: Math.min(1, maxScale), min: 0.55, max: maxScale, acc: 0, n: 0, cool: 2, bad: 9, badUntil: 0, auto: !params.get('scale') };
    if (params.get('scale')) this.drs.scale = +params.get('scale');
    renderer.setPixelRatio(this.drs.scale);
    shared.maxAniso = Math.min(tier.aniso, renderer.capabilities.getMaxAnisotropy());
    patchShadowFilter(tier.shadowTaps);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.62;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const scene = (this.scene = new THREE.Scene());
    const camera = (this.camera = new THREE.PerspectiveCamera(62, 1, 0.08, 9000));
    this._resize();
    addEventListener('resize', () => this._resize());

    prog('Surveying alignment', 0.02); await tick();
    const track = (this.track = new Track(route));
    const [rust, metal] = await Promise.all([pbr('rust'), pbr('metal')]);
    setTrainTextures({ rust, metal });
    const consist = (this.consist = new Consist(spec, route, { dest: route.stations[route.stations.length - 1].name.toUpperCase().slice(0, 10) + '  S', paint: paintById(career.cos.paint[trainId]) }));
    scene.add(consist.group);
    const world = (this.world = new World({ scene, track, route, quality, trainLen: consist.length, progress: (t, f) => prog(t, 0.05 + f * 0.85) }));
    await world.build();
    prog('Wiring signals', 0.92); await tick();
    this.sig = new Signalling(route, track, world, consist.length);
    this.sig.holdFn = (sg) => this._holdSignal(sg);
    world.finalizeScenery(this.wx.fogFar * 1.3);

    // physics
    const phys = (this.phys = new TrainPhysics(spec, consist, track.length));
    const st0 = route.stations[0];
    phys.s = Math.max(st0.s, consist.length + 12);
    if (spec.controller === 'combined') phys.setMaster(-spec.brakeNotches);
    phys.doorsOpen = !!route.platformLen;

    // cab
    this.cab = new Cab(spec, consist.cars[0], route, { rain: !!this.wx.rain, decor: career.cos.decorOn });
    consist.cars[0].obj.add(this.cab.group);
    consist.cars[0].obj.add(camera);
    camera.position.copy(this.cab.eye);
    this.look = { yaw: 0, pitch: -0.13, fov: 62 };
    this.camMode = 'cab';
    this.orbit = { yaw: Math.PI - 0.45, pitch: 0.16, dist: 34, car: 0 };

    // headlight
    const spot = (this.spot = new THREE.SpotLight(0xfff1dc, 0, 700, 0.3, 0.95, 1.5));
    spot.position.set(0, 2.2, -consist.cars[0].len / 2 - 0.3);
    spot.target.position.set(0, 0.5, -consist.cars[0].len / 2 - 120);
    consist.cars[0].obj.add(spot, spot.target);
    this.headlights = 2;

    // AI opposing train
    if (route.aiTrack !== undefined) {
      const ai = new Consist(route.train, route, { isAI: true, dest: route.stations[0].name.toUpperCase().slice(0, 10) });
      scene.add(ai.group);
      this.ai = { c: ai, s: track.length + 1500, wait: 25 + Math.random() * 30, v: 0 };
      ai.group.visible = false;
    }

    prog('Lighting the sky', 0.95); await tick();
    await this._setupSky();
    this._buildTimetable();
    this.events = new Events(this);
    this.comfort = new Comfort();
    this._initState();
    this._bindInput();
    this._buildHelp();
    if (this.touch) this.touchUI = new TouchUI(this);

    $('loading').hidden = true;
    $('hud').hidden = false;
    portal.loadingStop();
    this.running = true;
    this.last = performance.now();
    this._hudT = 0; this._cabT = 0; this._fps = { n: 0, t: 0 };
    if (!this.quick) {
      this.msg(`${route.name}: ${route.stations[0].name} → ${route.stations[route.stations.length - 1].name}`, 'info', 8);
      if (!this.touch) this.msg('Press H for the full control reference.', 'info', 10);
      if (!params.get('autostart') || params.get('intro')) this._startIntro();
    }
    requestAnimationFrame(() => this._loop());
  }
  _startIntro() {
    this.intro = { t: 0, dur: 7 };
    $('hud').classList.add('cine');
    $('introTitle').innerHTML = `<small>${this.route.country.toUpperCase()}</small><b>${this.route.city}</b><span>${this.route.name}</span><i>${this.touch ? 'Tap the screen' : 'Press any key'} to take the controls</i>`;
    this.camMode = 'chase';
    this.scene.add(this.camera);
    this.audio?.setCab(false);
  }
  _endIntro() {
    if (!this.intro) return;
    this.intro = null;
    $('hud').classList.remove('cine');
    this.orbit = { yaw: Math.PI - 0.45, pitch: 0.16, dist: 34, car: 0 };
    this.camMode = 'cab';
    this.consist.cars[0].obj.add(this.camera);
    this.camera.position.copy(this.cab.eye);
    this.audio?.setCab(true);
  }

  /** Benchmark: average ms per fully rendered frame (GPU work forced to finish), plus draw statistics. */
  bench(frames = 30) {
    const gl = this.renderer.getContext(), px = new Uint8Array(4);
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this.renderer.info.autoReset = false;
    for (let i = 0; i < 3; i++) this._frame(1 / 60, true);
    sync();
    const t0 = performance.now();
    let calls = 0, tris = 0;
    for (let i = 0; i < frames; i++) { this.renderer.info.reset(); this._frame(1 / 60, true); calls = this.renderer.info.render.calls; tris = this.renderer.info.render.triangles; sync(); }
    const ms = (performance.now() - t0) / frames;
    this.renderer.info.autoReset = true;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return { ms: +ms.toFixed(2), fps: Math.round(1000 / ms), calls, tris, res: `${size.x}x${size.y}` };
  }
  _fx() {
    const cam = this.camera, kmh = Math.abs(this.phys.v) * 3.6;
    cam.getWorldPosition(_fa); cam.getWorldDirection(_fb);
    let blur = 0, cx = 0.5, cy = 0.5, rays = 0, sx = 0.5, sy = 0.5;
    if (this.camMode === 'cab' && kmh > 25) {
      // vanishing point = where the train is heading, projected to the screen
      _fc.set(0, 0, -1).transformDirection(this.consist.cars[0].obj.matrixWorld);
      if (_fc.dot(_fb) > 0.15) {
        _fc.multiplyScalar(600).add(_fa).project(cam);
        cx = _fc.x * 0.5 + 0.5; cy = _fc.y * 0.5 + 0.5;
        blur = Math.pow(clamp((kmh - 25) / 260, 0, 1), 0.75) * 0.13;
      }
    }
    const facing = _fb.dot(this.sunDir);
    if (this.raysBase && facing > 0.2) {
      _fc.copy(this.sunDir).multiplyScalar(1000).add(_fa).project(cam);
      sx = _fc.x * 0.5 + 0.5; sy = _fc.y * 0.5 + 0.5;
      rays = this.raysBase * clamp((facing - 0.2) / 0.6, 0, 1);
    }
    this.post.setFx(blur, cx, cy, rays, sx, sy, cam.near);
  }
  _render(dt) {
    shared.uTime.value += dt;
    if (this.post) this._fx();
    if (this.post && (this._flash > 0 || this._flashed)) {
      // lightning: a short over-exposed frame or two
      this._flash = Math.max(0, (this._flash || 0) - dt);
      this.post.comp.uniforms.uExposure.value = this.exposure * (1 + 2.6 * Math.pow(this._flash / 0.24, 2) * (Math.sin(this._flash * 90) > -0.3 ? 1 : 0.2));
      this._flashed = this._flash > 0;
    }
    if (this.post) this.post.render(this.scene, this.camera); else this.renderer.render(this.scene, this.camera);
    if (this.clip?.active) this.clip.frame();
  }
  /** Change the internal render scale (1 = one render pixel per CSS pixel). */
  setScale(sc, force = false) {
    this.drs.scale = clamp(Math.round(sc * 20) / 20, this.drs.min, force ? 2 : this.drs.max);
    this.renderer.setPixelRatio(this.drs.scale);
    this._resize();
    if (this.post?.fx) this.post.fx.uniforms.uSharp.value = this.drs.scale < 0.95 ? 0.6 : 0.35;
  }
  _drs(ms) {
    const d = this.drs;
    if (!d.auto || document.hidden || ms > 150) return;   // ignore stalls and throttled background tabs
    d.acc += ms; d.n++;
    if (d.acc < 1000) return;
    const avg = d.acc / d.n, now = performance.now(); d.acc = 0; d.n = 0;
    if (avg > 21.5 && d.scale > d.min) { d.bad = d.scale; d.badUntil = now + 25000; d.cool = 3; this.setScale(d.scale - (avg > 30 ? 0.2 : 0.1)); }
    else if (avg < 17.6 && d.scale < d.max && --d.cool <= 0 && !(d.scale + 0.1 >= d.bad && now < d.badUntil)) { d.cool = 4; this.setScale(d.scale + 0.1); }
  }
  _resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    if (this.post) { const sz = this.renderer.getDrawingBufferSize(_v2); this.post.setSize(sz.x, sz.y); }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /* ------------------------------------------------------------------ sky / light (photographed HDRI) */
  async _setupSky() {
    const { scene, renderer } = this;
    const wx = this.wx, tk = this.timeKey, wk = this.weatherKey;
    let name = tk;
    if (wk === 'overcast' || wk === 'rain') name = tk === 'night' ? 'night' : 'overcast';
    if (wk === 'fog') name = tk === 'night' ? 'night' : 'mist';
    const sky = (this.skyData = await loadSky(renderer, name));
    scene.background = sky.tex;
    scene.environment = sky.env;
    const isNight = name === 'night';
    const night = (this.night = isNight ? 1 : tk === 'dawn' ? 0.25 : clamp((0.06 - sky.sunDir.y) / 0.12, 0, 1));
    const ratio = { noon: 3.4, morning: 2.6, evening: 1.9, dawn: 0.8, overcast: 0.12, mist: 0.15, night: 0.0 }[name];
    const skyE = Math.max(1e-4, sky.skyIrr);
    const sunDir = sky.sunDir.clone();
    if (sunDir.y < 0.04) sunDir.y = 0.04;
    sunDir.normalize();
    this.sunDir = sunDir;
    // directional sun = measured disc irradiance from the photograph (bounded for safety)
    const sunI = isNight ? 0 : clamp(sky.sunIrr || skyE * ratio, skyE * ratio * 0.4, skyE * 6);
    const fill = isNight ? 1 : wx.sky ? 1.35 : 1.1;
    const Etot = skyE * fill + sunI * Math.max(0.05, sunDir.y);
    let exposure = 2.2 / Etot;
    if (isNight) exposure = Math.min(exposure, 0.22 / Etot);
    this.exposure = exposure;
    renderer.toneMappingExposure = exposure;
    scene.backgroundIntensity = 1;
    scene.environmentIntensity = fill;
    this.lampGain = (isNight ? 0.25 : 1.6) / exposure;
    this.world.setNight(night, this.lampGain);
    this.sig.gain = this.lampGain;
    this.consist.lampGain = this.lampGain;
    if (this.ai) this.ai.c.lampGain = this.lampGain;
    this.cab.dash.material.color.setScalar((isNight ? 0.35 : 0.9) / exposure);
    // the headlight only exists as a real light when it is dark enough to matter (saves per-pixel work by day)
    this.spot.visible = night > 0.2;
    const lowSun = clamp(sunDir.y / 0.4, 0, 1);
    const sunCol = new THREE.Color().setRGB(1, 0.66 + 0.32 * lowSun, 0.42 + 0.52 * lowSun);
    const sun = (this.sun = new THREE.DirectionalLight(sunCol, isNight ? skyE * 0.6 : sunI));
    if (isNight) sun.color.setRGB(0.6, 0.7, 1.0);
    sun.castShadow = renderer.shadowMap.enabled && !isNight && ratio > 0.5;
    const sm = this.tier.shadowMap;
    sun.shadow.mapSize.set(sm, sm);
    sun.shadow.radius = 1.6;
    const sc = sun.shadow.camera;
    sc.left = -95; sc.right = 95; sc.top = 95; sc.bottom = -95; sc.near = 1; sc.far = 1000;
    sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.05;
    scene.add(sun, sun.target);
    const fogColor = sky.horizon.clone();
    if (wx.haze) fogColor.lerp(new THREE.Color(0.62, 0.52, 0.42).multiplyScalar((fogColor.r + fogColor.g + fogColor.b) / 1.6), 0.35);
    let fogFar = wx.fogFar;
    if (this.q === 'low') fogFar = Math.min(fogFar, 3000);
    scene.fog = new THREE.Fog(fogColor, wx.haze ? 20 : 60, fogFar);
    if (wk === 'fog' || wk === 'rain') scene.background = fogColor;
    this.camera.far = Math.min(12000, fogFar + 2000);
    this.camera.updateProjectionMatrix();
    // aerial perspective: distance haze that thins with height and glows toward the sun
    const hl = 0.2126 * sky.horizon.r + 0.7152 * sky.horizon.g + 0.0722 * sky.horizon.b;
    const glowK = isNight || !wx.sky ? 0 : lerp(1.5, 0.45, lowSun);
    this.cab.setAmbient(hl * 0.6);
    patchFog({ sunDir, sunGlow: sunCol.clone().multiplyScalar(hl * glowK), scaleHeight: wk === 'fog' ? 140 : wx.haze ? 420 : 700 });
    this.post = new Post(renderer, { bloom: this.tier.bloom, fxaa: this.tier.fxaa, msaa: this.tier.msaa, speedFx: this.tier.speedFx !== false });
    this.post.setLook({ exposure, bloomThreshold: 1.15 / exposure, bloomStrength: isNight ? 0.6 : 0.26, warm: name === 'evening' || name === 'dawn' ? 0.8 : 0, sat: wk === 'overcast' || wk === 'rain' ? 1.06 : 1.17 });
    this.post.comp.uniforms.uContrast.value = wk === 'fog' ? 1.04 : 1.1;
    // sun shafts are strongest with a low sun and haze
    this.raysBase = isNight || !wx.sky ? 0 : lerp(0.03, 0.008, lowSun) * (wx.haze ? 1.4 : 1);
    this._resize();
    if (wx.rain) this._rain();
    this._wxBase = { far: fogFar, near: scene.fog.near, color: fogColor.clone(), sun: sun.intensity, envI: fill };
    this._storm = 0; this.adhK = 1;
  }
  _rain() {
    const N = this.q === 'low' ? 1500 : 4000;
    const pos = new Float32Array(N * 6);
    this.rainV = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const x = (Math.random() - 0.5) * 70, y = Math.random() * 35, z = (Math.random() - 0.5) * 70;
      pos.set([x, y, z, x + 0.03, y + 0.55, z + 0.02], i * 6);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9aa4ae, transparent: true, opacity: 0.45, fog: false }));
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);
  }

  /* ------------------------------------------------------------------ timetable */
  _buildTimetable() {
    const r = this.route, sp = this.spec, t = this.track, m = this.consist.mass;
    const acc = r.env === 'arizona' ? 0.12 : Math.min(0.85, ((sp.TEmax * 1000) / (m * 1000)) * 0.8);
    const dec = r.env === 'arizona' ? 0.18 : sp.brakeSystem === 'ep' ? 0.62 : 0.5;
    const run = (a, b) => {
      let s = a, v = 0, time = 0;
      const dt = 0.5;
      while (s < b - 0.5 && time < 9000) {
        let vt = (t.limitAt(s) / 3.6) * 0.95;
        const nl = t.nextLimit(s, 4000);
        if (nl && nl.v / 3.6 < vt) vt = Math.min(vt, Math.sqrt(Math.pow((nl.v / 3.6) * 0.95, 2) + 2 * dec * (nl.s - s)));
        vt = Math.min(vt, (t.limitForTrain(s, s - this.consist.length) / 3.6) * 0.95, Math.sqrt(2 * dec * Math.max(0, b - s)) + 0.3);
        const ap = Math.min(acc, (sp.Pmax * 1000 * 0.85) / (m * 1000 * Math.max(v, 1)));
        v += clamp(vt - v, -dec * dt, ap * dt);
        s += v * dt; time += dt;
      }
      return time;
    };
    const clock0 = this.timeCfg.clock;
    const stns = r.stations;
    const tt = [];
    const round = (x) => Math.ceil(x / 15) * 15;
    let dep = round(clock0 + 40);
    const startS = Math.max(stns[0].s, this.consist.length + 12);
    tt.push({ arr: null, dep });
    for (let i = 1; i < stns.length; i++) {
      const rt = run(i === 1 ? startS : stns[i - 1].s, stns[i].s) * (r.env === 'arizona' ? 1.12 : 1.07);
      const arr = round(dep + rt);
      const d = i < stns.length - 1 ? round(arr + r.dwell) : null;
      tt.push({ arr, dep: d });
      if (d) dep = d;
    }
    this.tt = tt;
  }

  _initState() {
    const p = this.phys, r = this.route, sp = this.spec;
    this.runId = (this.runId || 0) + 1;
    p.reset();
    p.s = Math.max(r.stations[0].s, this.consist.length + 12);
    if (sp.controller === 'combined') p.setMaster(-sp.brakeNotches);
    p.doorsOpen = !!r.platformLen;
    this.clock = this.timeCfg.clock;
    this.warp = 1;
    this.paused = false;
    this.stIdx = 0;
    this.state = 'station';
    this.dwellT = r.platformLen ? 0 : 999;
    this.dwellNeed = this.quick ? 3.5 : r.dwell * 0.6;
    this.score = 1000;
    this.log = [];
    this.stats = { spads: 0, penalties: 0, overspeedT: 0, maxKmh: 0, stops: [], startClock: this.clock, events: 0, collisions: 0 };
    this.tips = 0; this.starSum = 0; this.starN = 0;
    this.prevFront = p.s;
    this.vig = { t: 0, warn: false, beepT: 0 };
    this.aws = null;
    this.pzb = { m1000: false, ackDeadline: 0, monUntil: 0, mon: false, monS: 0, m500: false };
    this.atc = { v: 0, braking: false };
    this.ptc = { warnT: 0 };
    this.overT = 0; this.overMsg = false;
    this.announced = {};
    this.finished = false;
    this.doorsClosedAt = -1;
    this.cruise = 0; this._stopT = 0; this.msgs = []; this._whoosh = 0;
    if (this.audio) { this.audio.lastS = null; this.audio.jointAcc = 0; this.audio.chuffAcc = 0; }
    this.vm = -3;
    if (this.simple && sp.controller !== 'combined') this._setVM(-3);
    this.track.setTSR(null);
    this.sig.reset(!this.quick);
    this.comfort.reset();
    this.arc = null; this.ghostRun = null;
    if (this.ghostObj) this.ghostObj.visible = false;
    const seed = this.session.fixedSeed ? this.session.seed : (Math.random() * 2147483647) | 0;
    this.runSeed = seed;
    // opposing traffic is timed from the run seed too, so fixed-seed runs (daily, ghost race) match
    this.aiR = rng((seed ^ 0x5bd1e995) >>> 0);
    if (this.ai) { const a = this.ai; a.s = this.track.length + 1500; a.wait = 25 + this.aiR() * 30; a.v = 0; a.busy = false; a.c.group.visible = false; }
    this.events.reset(seed, this.eventsOn);
    this.setStorm(0);
    this.world.boardReset();
    if (this.quick) this._quickInit(seed);
    else if (r.platformLen) this.world.boardStart(0, p.s, this.consist, r.stations[0].side);
  }

  /** Quick Play: the run begins already moving at line speed, part-way along the route. */
  _quickInit(seed) {
    const r = this.route, t = this.track, p = this.phys, st = r.stations, len = this.consist.length, sp = this.spec;
    const rr = rng(seed);
    const dec = (sp.epDecel || sp.serviceDecel || 0.6) * 0.55;
    const vAt = (x) => Math.min(t.limitForTrain(x, x - len) / 3.6, sp.maxKmh / 3.6) * 0.85;
    // legs that leave enough line for a full run after the first stop; without platforms, the run is to the terminus
    let legs = [];
    if (r.platformLen) { for (let i = 0; i < st.length - 1; i++) if (t.length - st[i].s > Math.min(6000, t.length * 0.55)) legs.push(i); }
    else legs = [st.length - 2];
    if (!legs.length) legs = [0];
    const leg = legs[Math.floor(rr() * legs.length)];
    const a = Math.max(st[leg].s + 60, len + 40), b = st[leg + 1].s;
    // start so the first stop (it pays a multiplier and extra time) is comfortably inside the 150 s clock: about a
    // minute away on short legs, up to two minutes on long ones so the run still has some line speed in it
    const full = this._estRun(a, b, vAt(a));
    const target = full > 200 ? 95 + rr() * 25 : 55 + rr() * 25;
    let lo = a, hi = Math.max(a, b - 300);
    for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (this._estRun(mid, b, vAt(mid)) > target) lo = mid; else hi = mid; }
    let s0 = lo;
    // "already rolling at line speed": the whole train must be clear of the station throat before the run starts
    while (s0 < b - 400 && t.limitForTrain(s0, s0 - len) < 0.6 * t.limitAt(s0 + 300)) s0 += 10;
    // racing a ghost: start exactly where it started, even if it was recorded before the start positions changed
    const gh = this.session.ghost;
    let b1 = b;
    if (gh && Number.isFinite(gh.s0) && gh.s0 > 0) { s0 = clamp(gh.s0, len + 40, t.length - 400); b1 = (st.find((x) => x.s > s0 + 60) || st[st.length - 1]).s; }
    const v0 = Math.min(vAt(s0), Math.sqrt(2 * dec * Math.max(40, b1 - s0 - 200)));
    p.rolling(s0, v0);
    this.vm = 0;
    this.state = 'running';
    this.stIdx = st.findIndex((x) => x.s > s0 + 60);
    if (this.stIdx < 0) this.stIdx = st.length - 1;
    this.prevFront = s0;
    this.score = 0;
    this.arc = new Arcade(this, { time: 150, s0 });
    this._lastBeep = 0;
    if (gh && gh.samples?.length > 2) this._ghostInit(gh);
    this.pop('GO!', 'go', `${r.city} · ${Math.round(this.arc.time / 60 * 10) / 10} minutes on the clock`);
  }
  /** Ideal running time from a to b (timetable model: 95 % of the limits, braking for every restriction). */
  _estRun(a, b, v0 = 0) {
    const r = this.route, sp = this.spec, t = this.track, m = this.consist.mass;
    const acc = r.env === 'arizona' ? 0.12 : Math.min(0.85, ((sp.TEmax * 1000) / (m * 1000)) * 0.8);
    const dec = r.env === 'arizona' ? 0.18 : sp.brakeSystem === 'ep' ? 0.62 : 0.5;
    let s = a, v = v0, time = 0;
    const dt = 0.5;
    while (s < b - 0.5 && time < 9000) {
      let vt = (t.limitAt(s) / 3.6) * 0.95;
      const nl = t.nextLimit(s, 4000);
      if (nl && nl.v / 3.6 < vt) vt = Math.min(vt, Math.sqrt(Math.pow((nl.v / 3.6) * 0.95, 2) + 2 * dec * (nl.s - s)));
      vt = Math.min(vt, (t.limitForTrain(s, s - this.consist.length) / 3.6) * 0.95, Math.sqrt(2 * dec * Math.max(0, b - s)) + 0.3);
      const ap = Math.min(acc, (sp.Pmax * 1000 * 0.85) / (m * 1000 * Math.max(v, 1)));
      v += clamp(vt - v, -dec * dt, ap * dt);
      s += v * dt; time += dt;
    }
    return time;
  }
  _ghostInit(gh) {
    if (!this.ghostObj) {
      const g = (this.ghostObj = new THREE.Group());
      const m = new THREE.MeshBasicMaterial({ color: 0x35d0ff, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 16, 14, 1, true).translate(0, 8, 0), m));
      g.add(new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.09, 8, 28).rotateX(Math.PI / 2).translate(0, 0.25, 0), m));
      const d = new THREE.Mesh(new THREE.OctahedronGeometry(0.9), new THREE.MeshBasicMaterial({ color: 0x8be8ff, transparent: true, opacity: 0.85, fog: false }));
      d.position.y = 17; g.add(d); g.userData.gem = d;
      this.scene.add(g);
    }
    this.ghostObj.visible = true;
    this.ghostRun = { samples: gh.samples, name: gh.n || 'Ghost', score: gh.sc, gap: 0 };
  }
  /** One-lever driving for trains with separate throttle and brake handles. */
  _setVM(v) {
    const sp = this.spec, c = this.phys.ctrl;
    const m = (this.vm = clamp(v, -7, sp.powerNotches));
    if (m >= 0) { c.power = m; c.dyn = 0; c.auto = 0; c.ind = 0; return; }
    const l = -m;
    c.power = 0;
    c.dyn = sp.dynNotches ? Math.round((l / 7) * sp.dynNotches) : 0;
    c.auto = sp.brakeSystem === 'aar' ? Math.min(l, 7) : Math.min(l + 1, 8);
    c.ind = l >= 3 ? 0.5 : 0;
  }
  /** Floating score / rating pop-up in the middle of the screen. */
  pop(text, cls = 'good', sub = '') {
    const box = $('pops'), d = document.createElement('div');
    d.className = 'pop ' + cls;
    d.innerHTML = `<b>${text}</b>${sub ? `<span>${sub}</span>` : ''}`;
    box.appendChild(d);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => d.remove(), 2700);
  }
  /** Called by the event system when an event is dealt with (or not). */
  eventResult(ok, label) {
    if (ok) this.stats.events++;
    if (this.arc) { if (ok) { this.arc.stats.events++; this.arc.add(300, label, { mult: 1, time: 8 }); } else this.arc.drop(label); return; }
    if (ok) { this.score += 30; this.pop('+30', 'good', label); } else this._penalise(40, label);
  }
  collision(what) {
    const p = this.phys, c = p.ctrl, sp = this.spec;
    this.stats.collisions++;
    this.cruise = 0;
    c.emergency = true;
    if (sp.controller === 'combined') p.setMaster(-(sp.brakeNotches + 1)); else { c.auto = 9; c.power = 0; this.vm = -7; }
    this.comfort.hit(45);
    this._whoosh = 2.4;
    this.audio?.beep(70, 0.5, 0.45, 'sawtooth');
    this.msg(`Collision with ${what} — emergency stop.`, 'bad', 6);
  }
  /** k = 0 clear … 1 full storm: darker, closer fog, rain, slippery rails. */
  setStorm(k) {
    const b = this._wxBase;
    if (!b || k === this._storm) return;
    this._storm = k;
    const fog = this.scene.fog;
    fog.far = lerp(b.far, Math.min(b.far, 700), k); fog.near = lerp(b.near, 15, k);
    fog.color.copy(b.color).multiplyScalar(lerp(1, 0.5, k));
    this.sun.intensity = b.sun * lerp(1, 0.2, k);
    if (!this._envMats) {
      const ms = new Set();
      this.scene.traverse((o) => { for (const m of [].concat(o.material || [])) if (m && m.envMapIntensity !== undefined) ms.add(m); });
      this._envMats = [...ms];
      for (const m of this._envMats) m.userData.envI0 = m.envMapIntensity;
    }
    const ef = lerp(1, 0.55, k);
    for (const m of this._envMats) m.envMapIntensity = m.userData.envI0 * ef;
    this.scene.backgroundIntensity = lerp(1, 0.32, k);
    this.adhK = lerp(1, 0.62, k);
    if (k > 0.25 && !this.rain) this._rain();
    if (this.rain && !this.wx.rain) { this.rain.visible = k > 0.25; this.rain.material.opacity = 0.45 * clamp((k - 0.25) / 0.4, 0, 1); }
  }
  lightning() { this._flash = 0.24; setTimeout(() => this.audio?.thunder?.(), 350 + Math.random() * 900); }

  _holdSignal(sg) {
    if (this.quick || sg.kind !== 'starter') return false;
    if (sg.station !== this.stIdx || this.state !== 'station') return false;
    const dep = this.tt[this.stIdx]?.dep;
    const ready = !this.phys.doorsOpen && this.clock >= (dep ?? 0) - 12;
    return !ready;
  }

  /* ------------------------------------------------------------------ input */
  _bindInput() {
    const sp = this.spec, p = this.phys, c = p.ctrl;
    const touch = () => { this.vig.t = 0; if (this.vig.warn) { this.vig.warn = false; } };
    const manual = () => { if (this.cruise) { this.cruise = 0; if (this.simple && sp.controller !== 'combined') this.vm = c.power; this.msg('Cruise control off', 'info', 2); } };
    const oneLever = this.simple && sp.controller !== 'combined';
    addEventListener('keydown', (e) => {
      if (!this.running) return;
      const k = e.key.toLowerCase();
      if (this.finished) { if ((k === 'r' || k === 'enter') && !e.repeat && performance.now() - (this._finAt || 0) > 900) { e.preventDefault(); this.retry(); } return; }
      if (this.intro) this._endIntro();
      if (['arrowup', 'arrowdown', ' ', 'tab', 'backspace'].includes(k)) e.preventDefault();
      if (e.repeat && !['w', 's', 'e', 'q', 'a', 'd', 'arrowup', 'arrowdown'].includes(k)) return;
      this.audio?.resume();
      const inc = (cond, fn) => { if (cond) { fn(); this.audio?.click(0.25, 1400); } };
      switch (k) {
        case 'w': case 'arrowup':
          manual();
          if (sp.controller === 'combined') inc(true, () => p.setMaster(p.master + 1));
          else if (this.simple) inc(true, () => this._setVM(this.vm + 1));
          else inc(c.dyn === 0, () => (c.power = Math.min(sp.powerNotches, c.power + 1)));
          if (!this.simple && sp.controller !== 'combined' && c.dyn > 0) this.msg('Dynamic brake applied — return it to OFF [A] before taking power', 'warn');
          touch(); break;
        case 's': case 'arrowdown':
          manual();
          if (sp.controller === 'combined') inc(true, () => p.setMaster(p.master - 1));
          else if (this.simple) inc(true, () => this._setVM(this.vm - 1));
          else inc(true, () => (c.power = Math.max(0, c.power - 1)));
          touch(); break;
        case 'd': if (oneLever) break; if (sp.dynNotches) { if (c.power > 0) this.msg('Throttle must be at idle before dynamic brake', 'warn'); else inc(true, () => (c.dyn = Math.min(sp.dynNotches, c.dyn + 1))); } touch(); break;
        case 'a': if (oneLever) break; if (sp.dynNotches) inc(true, () => (c.dyn = Math.max(0, c.dyn - 1))); touch(); break;
        case 'e': manual(); if (sp.controller === 'combined') inc(true, () => p.setMaster(p.master - 1)); else if (this.simple) inc(true, () => this._setVM(Math.min(this.vm, 0) - 1)); else inc(true, () => (c.auto = Math.min(9, c.auto + 1))); touch(); break;
        case 'q': manual(); if (sp.controller === 'combined') inc(true, () => p.setMaster(Math.min(0, p.master + 1))); else if (this.simple) inc(true, () => this._setVM(Math.min(0, this.vm + 1))); else inc(true, () => (c.auto = Math.max(0, c.auto - 1))); touch(); break;
        case ']': if (oneLever) break; inc(sp.brakeSystem !== 'ep', () => (c.ind = Math.min(1, c.ind + 0.25))); touch(); break;
        case '[': if (oneLever) break; inc(sp.brakeSystem !== 'ep', () => (c.ind = Math.max(0, c.ind - 0.25))); touch(); break;
        case 'r': case 'f': {
          const dir = k === 'r' ? 1 : -1;
          if (Math.abs(p.v) > 0.2 || c.power > 0) { this.msg('Reverser can only be moved at standstill with power off', 'warn'); break; }
          c.reverser = this.simple ? dir : clamp(c.reverser + dir, -1, 1);
          this.audio?.click(0.5, 500);
          touch(); break;
        }
        case 'backspace':
          manual();
          c.emergency = true; if (sp.controller === 'combined') p.setMaster(-(sp.brakeNotches + 1)); else { c.auto = 9; c.power = 0; this.vm = -7; }
          this.comfort.hit(25);
          this.msg('EMERGENCY BRAKE', 'bad'); this._penalise(10, 'Emergency brake used'); touch(); break;
        case 'z':
          if (Math.abs(p.v) < 0.1) {
            if (p.penalty || c.emergency) { this._resetBrakes(); this.msg('Brake system reset. Release the brake and take power.', 'info'); }
          } else this.msg('Reset only possible at standstill', 'warn');
          break;
        case ' ': this.audio?.hornOn(true); this.horn = true; touch(); break;
        case 'x': this._ack(); touch(); break;
        case 'g': c.sand = true; break;
        case 'enter': this._doors(); break;
        case 'l': this.headlights = (this.headlights + 1) % 3; this.msg(`Headlights: ${['OFF', 'DIM', 'BRIGHT'][this.headlights]}`, 'info', 2); break;
        case 'c': this._setCam({ cab: 'chase', chase: 'trackside', trackside: 'cab' }[this.camMode]); break;
        case '1': this._setCam('cab'); break;
        case '2': this._setCam('chase'); break;
        case '3': this._setCam('trackside'); break;
        case 'o': this.recordClip(12); break;
        case 't': if (this.quick) break; this.warp = this.warp === 1 ? 2 : this.warp === 2 ? 4 : 1; this.msg(`Time ×${this.warp}`, 'info', 2); break;
        case 'p': case 'escape': this.paused = !this.paused; $('pause').hidden = !this.paused; break;
        case 'h': $('help').hidden = !$('help').hidden; break;
        case 'm': this.muted = !this.muted; this.audio?.setMuted(this.muted || portal.muted); break;
        case 'u': $('hud').classList.toggle('min'); break;
        case 'v': this.look.yaw = 0; this.look.pitch = -0.13; this.look.fov = 62; break;
        case 'k':
          if ((sp.tech || 0) < 2) { this.msg('Cruise control requires Cab technology level 2 (Garage)', 'warn', 3); break; }
          this.cruise = this.cruise ? 0 : Math.max(Math.abs(p.v), 5);
          this.msg(this.cruise ? `Cruise control set: ${this._spd(this.cruise * 3.6)}` : 'Cruise control off', 'info', 2); break;
      }
    });
    addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (k === ' ') { this.audio?.hornOn(false); this.horn = false; }
      if (k === 'g') c.sand = false;
    });
    // a key released in another window never sends keyup: let go of the horn and sand when focus leaves,
    // and silence the train while the tab is hidden
    const release = () => { this.audio?.hornOn(false); this.horn = false; c.sand = false; };
    addEventListener('blur', release);
    // iPhones only let sound start from a finished touch (touchend), not from pointerdown
    addEventListener('touchend', () => { if (this.running && !document.hidden) this.audio?.resume(); }, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { release(); this.audio?.ctx?.suspend?.(); }
      else if (this.running) this.audio?.resume();
    });
    // ---- mouse: grab cab levers (drag up/down through the notches) or look / orbit
    let drag = null;
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    const leverAt = (e) => {
      if (this.camMode !== 'cab') return null;
      const c = this.cab, L = { master: c.master, rev: c.revLever, throttle: c.throttle, auto: c.autoLever, ind: c.indLever, dyn: c.dynLever };
      const rect = this.canvas.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      let best = null;
      for (const [k, o] of Object.entries(L)) { if (!o) continue; const h = ray.intersectObject(o, true)[0]; if (h && (!best || h.distance < best.d)) best = { k, d: h.distance }; }
      return best && best.k;
    };
    const keyFor = { master: ['w', 's'], throttle: ['w', 's'], auto: ['q', 'e'], ind: ['[', ']'], dyn: ['a', 'd'], rev: ['r', 'f'] };
    const press = (key) => dispatchEvent(new KeyboardEvent('keydown', { key }));
    this.canvas.addEventListener('pointerdown', (e) => {
      this.audio?.resume();
      if (this.intro) this._endIntro();
      const lv = leverAt(e);
      drag = { x: e.clientX, y: e.clientY, lever: lv, acc: 0 };
      this.canvas.setPointerCapture(e.pointerId);
      if (lv) this.canvas.style.cursor = 'grabbing';
    });
    this.canvas.addEventListener('pointerup', () => { drag = null; this.canvas.style.cursor = ''; });
    for (const ev of ['pointercancel', 'lostpointercapture']) this.canvas.addEventListener(ev, () => { drag = null; this.canvas.style.cursor = ''; });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!drag) { this.canvas.style.cursor = leverAt(e) ? 'grab' : ''; return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.lever) {
        drag.acc -= dy;
        const [up, down] = keyFor[drag.lever];
        while (drag.acc > 26) { drag.acc -= 26; press(up); }
        while (drag.acc < -26) { drag.acc += 26; press(down); }
        return;
      }
      if (this.camMode === 'cab') { this.look.yaw = clamp(this.look.yaw - dx * 0.004, -2.2, 2.2); this.look.pitch = clamp(this.look.pitch - dy * 0.004, -1.0, 0.8); }
      else { this.orbit.yaw -= dx * 0.006; this.orbit.pitch = clamp(this.orbit.pitch + dy * 0.004, 0.02, 1.3); }
    });
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (this.camMode === 'cab') this.look.fov = clamp(this.look.fov + Math.sign(e.deltaY) * 4, 22, 80);
      else if (this.camMode === 'chase') this.orbit.dist = clamp(this.orbit.dist * (e.deltaY > 0 ? 1.12 : 0.89), 8, 400);
    }, { passive: false });
    $('hud').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'menu') { portal.playing(false); location.href = menuUrl(this.session.mode === 'career' ? 'career' : this.session.mode === 'quick' ? 'play' : 'free'); }
      if (act === 'restart') this.retry();
      if (act === 'shot') this.shareShot();
      if (act === 'clip') this.recordClip(8, b);
      if (act === 'shareclip' && this._clipBlob) { const { blob, name } = this._clipBlob; this._clipBlob = null; b.textContent = 'Record clip'; b.dataset.act = 'clip'; shareOrSave(blob, name, 'My RailSim run'); }
      if (act === 'link') this.copyChallenge(b);
    });
  }

  _setCam(mode, quiet = false) {
    const cam = this.camera, lead = this.consist.cars[0].obj;
    this.camMode = mode;
    if (mode === 'cab') { lead.add(cam); cam.position.copy(this.cab.eye); this.audio?.setCab(true); }
    else { this.scene.attach(cam); this.audio?.setCab(false); this.trackside = null; }
    if (!quiet) this.msg(`Camera: ${{ cab: 'Driver cab', chase: 'Exterior (drag to orbit, wheel to zoom)', trackside: 'Trackside' }[mode]}`, 'info', 2.5);
  }

  /* ------------------------------------------------------------------ stations & doors */
  _stopWindow() {
    return { mumbai: [-12, 8], tokyo: [-8, 6], rhine: [-30, 6], arizona: [-120, 6], delhi: [-8, 6], london: [-15, 8], swiss: [-30, 6], paris: [-15, 6], konkan: [-20, 8], himalaya: [-9, 6] }[this.route.env] || [-15, 8];
  }
  _doors() {
    const p = this.phys, r = this.route;
    if (!r.platformLen) return;
    if (p.doorsOpen) {
      if (this.state === 'station' && this.dwellT < this.dwellNeed && this.stIdx < r.stations.length - 1) { this.msg('Passengers are still boarding…', 'warn', 3); return; }
      p.doorsOpen = false;
      this.world.boardFinish();
      this.audio?.doorSound(false);
      this.audio?.departureCue();
      this.doorsClosedAt = this.clock;
      this.msg('Doors closed and locked.', 'info', 3);
      return;
    }
    if (Math.abs(p.v) > 0.05) { this.msg('Door interlock: train is moving', 'warn', 2); return; }
    const st = r.stations[this.stIdx];
    if (!st) return;
    const err = p.s - st.s;
    const [lo, hi] = this._stopWindow();
    if (this.state === 'station') { p.doorsOpen = true; this.audio?.doorSound(true); return; }
    if (err < lo || err > hi) {
      if (err > hi) this.msg(`Overran the stop marker by ${err.toFixed(1)} m — set the reverser back [${this.touch ? 'REV ▼' : 'F'}] and set back carefully.`, 'warn', 5);
      else this.msg(`Not at the platform stop marker yet (${(-err).toFixed(0)} m to go).`, 'warn', 3);
      return;
    }
    p.doorsOpen = true;
    if (this.simple) p.ctrl.reverser = 1;            // after a set-back the one-lever train is ready to go forward again
    this.audio?.doorSound(true);
    this._arrive(err);
  }
  _arrive(err) {
    const r = this.route, st = r.stations[this.stIdx], tt = this.tt[this.stIdx];
    const delay = this.clock - tt.arr;
    const ae = Math.abs(err);
    let rate = null;
    if (r.platformLen) {
      rate = rateStop({ err, delay, comfort: this.comfort.low, timed: !this.quick, pay: CITY[this.session.cityId]?.pay || 900 });
      this.tips += rate.tip; this.starSum += rate.stars; this.starN++;
      this.pop(starText(rate.stars), 'stars', `“${rate.quote}”${rate.tip ? ` · tip +${rate.tip}` : ''}`);
      this.comfort.settle();
      this.world.boardStart(this.stIdx, this.phys.s, this.consist, st.side, this.quick ? this.dwellNeed : 0);
    }
    if (this.arc) {
      const a = this.arc; a.stats.stops++;
      if (ae <= 1.5) { a.stats.perfect++; a.add(500, 'PERFECT STOP', { mult: 2, time: 25 }); }
      else if (ae <= 5) a.add(250, 'Good stop', { mult: 1, time: 18 });
      else a.add(100, 'Stop made', { time: 12 });
      this.stats.stops.push({ name: st.name, err, delay: 0, stars: rate?.stars });
    } else {
      const bonus = ae <= 1 ? 50 : ae <= 3 ? 30 : ae <= 8 ? 10 : 0;
      const pb = Math.abs(delay) <= 30 ? 25 : delay > 0 ? -Math.round(delay / 60) * 10 : 0;
      this.score += bonus + pb;
      this.stats.stops.push({ name: st.name, err, delay, stars: rate?.stars });
      this.msg(`${st.name}: stopped ${err >= 0 ? '+' : ''}${err.toFixed(1)} m from the marker, ${fmtDelay(delay)} ${bonus ? `(+${bonus} accuracy)` : ''}`, ae <= 3 ? 'good' : 'info', 6);
    }
    this.state = 'station';
    this.dwellT = 0;
    this._speak({ rhine: `${st.name}.`, swiss: `${st.name}.`, tokyo: `${st.local}です。`, delhi: `${st.local} स्टेशन है।`, paris: `${st.name}. Terminus.`, london: `This is ${st.name}.` }[r.env] || `This is ${st.name}.`);
    const id = this.runId;
    if (this.stIdx === r.stations.length - 1) setTimeout(() => { if (id === this.runId) this._finish(); }, 2500);
  }
  _speak(text) {
    try {
      if (!window.speechSynthesis || this.muted || portal.muted) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = { mumbai: 'en-IN', konkan: 'en-IN', himalaya: 'en-IN', delhi: 'hi-IN', london: 'en-GB', tokyo: 'ja-JP', rhine: 'de-DE', swiss: 'de-CH', paris: 'fr-FR', arizona: 'en-US' }[this.route.env];
      u.rate = 0.95; u.volume = 0.8;
      speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }
  _stationLogic(dt) {
    const p = this.phys, r = this.route, st = r.stations;
    if (this.state === 'station') {
      if (p.doorsOpen) this.dwellT += dt;
      const here = st[this.stIdx];
      if (this.quick && p.doorsOpen && this.dwellT > this.dwellNeed && this.stIdx < st.length - 1) this._doors();
      if (p.s > here.s + 25) {
        // departed
        const dep = this.tt[this.stIdx].dep;
        if (!this.quick && dep && this.clock < dep - 15) { this._penalise(30, 'Departed early'); }
        this.state = 'running';
        this.stIdx++;
        this.msg(`Departed ${here.name}${dep && !this.quick ? ` (${fmtDelay(this.clock - dep)})` : ''}. Next: ${st[this.stIdx]?.name ?? '—'}`, 'info', 5);
      }
      return;
    }
    const next = st[this.stIdx];
    if (!next) return;
    const d = next.s - p.s;
    if (d < 1500 && !this.announced[this.stIdx] && r.platformLen) {
      this.announced[this.stIdx] = true;
      this._speak({ rhine: `Nächster Halt: ${next.name}.`, swiss: `Nächster Halt: ${next.name}.`, tokyo: `まもなく、${next.local}です。`, delhi: `अगला स्टेशन ${next.local} है।`, paris: `Prochain arrêt : ${next.name}.`, london: `The next station is ${next.name}.` }[r.env] || `Next station: ${next.name}.`);
    }
    if (!r.platformLen && Math.abs(p.v) < 0.05) {
      const [lo, hi] = this._stopWindow();
      if (d <= -lo && d >= -hi && this.stIdx === st.length - 1) { this._arrive(-d); }
    }
    const [lo, hi] = this._stopWindow();
    if (this.quick && r.platformLen && Math.abs(p.v) < 0.05 && !p.doorsOpen && d <= -lo && d >= -hi) { this._doors(); return; }
    // a stop missed by more than this ends the stop (a long freight gets room to set back to the board)
    if (-d > hi + (r.platformLen ? 40 : 250) && (r.platformLen || this.stIdx === st.length - 1)) {
      this._penalise(150, `Missed station stop: ${next.name}`);
      this.stats.stops.push({ name: next.name, err: NaN, delay: NaN });
      this.stIdx++;
      if (this.stIdx >= st.length) this._finish();
    }
  }

  /* ------------------------------------------------------------------ safety systems */
  _ack() {
    if (this.aws) { this.aws = null; this.msg('AWS acknowledged', 'info', 2); }
    if (this.pzb.m1000 && this.clock <= this.pzb.ackDeadline) { this.pzb.m1000 = false; this.pzb.mon = true; this.pzb.monUntil = this.clock + 23; this.pzb.monS = this.phys.s + 700; this.msg('PZB 1000 Hz acknowledged — reduce to 85 km/h within 23 s', 'warn', 5); }
    if (this.ptc.warnT > 0) this.ptc.ack = true;
  }
  _penalise(pts, why) {
    if (this.arc) { this.log.push(why); if (pts >= 30) this.arc.drop(why); return; }
    this.score -= pts;
    this.log.push(`−${pts}  ${why}`);
    if (pts >= 30) this.msg(`${why} (−${pts})`, 'bad', 5);
  }
  _penaltyBrake(why) {
    if (this.phys.penalty) return;
    this.phys.penalty = true;
    this.cruise = 0;
    this.stats.penalties++;
    this._penalise(100, `Penalty brake: ${why}`);
    this.msg(this.assist ? `Safety brake: ${why}. The train will stop, then the brakes release by themselves.` : `PENALTY BRAKE — ${why}. Stop, then press Z to reset.`, 'bad', 8);
    this.audio?.beep(600, 1.2, 0.3, 'sawtooth');
  }
  /** Clear an emergency / penalty brake (only meaningful at standstill). */
  _resetBrakes() {
    const p = this.phys, c = p.ctrl, sp = this.spec;
    p.penalty = false; c.emergency = false;
    // the train stays braked and without power after a reset, whatever the handles were left at
    if (sp.controller === 'combined') p.setMaster(-sp.brakeNotches); else if (this.simple) this._setVM(-6); else { c.auto = 7; c.power = 0; c.dyn = 0; }
  }
  _safety(dt) {
    const r = this.route, p = this.phys, sf = r.safety, kmh = Math.abs(p.v) * 3.6;
    if (this.assist) {
      // assisted: vigilance and supervision confirm themselves; a safety stop releases on its own
      this.vig.t = 0; this.pzb.mon = false;
      if ((p.penalty || p.ctrl.emergency) && Math.abs(p.v) < 0.05) {
        this._stopT = (this._stopT || 0) + dt;
        if (this._stopT > 2.5) { this._stopT = 0; this._resetBrakes(); this.msg('Brakes reset. You can drive on.', 'good', 4); }
      } else this._stopT = 0;
    }
    const front = p.s, prev = this.prevFront;
    // passing signals
    for (const sg of this.sig.sigs) {
      if (prev < sg.s && front >= sg.s) {
        const asp = sg.prev ?? sg.aspect;
        if (asp === 0) {
          this.stats.spads++;
          this._penalise(300, `SPAD — passed signal ${sg.label} at danger`);
          this._penaltyBrake('Signal passed at danger');
        } else if (sf.aws) {
          if (asp === 1 || asp === 2) { this.audio?.beep(420, 0.5, 0.25, 'sawtooth'); if (this.assist) this.msg('Caution signal passed — the next signal may be red. Be ready to brake.', 'warn', 4); else { this.aws = { deadline: this.clock + 4 }; this.msg('AWS: caution aspect — acknowledge [X]', 'warn', 3); } }
          else this.audio?.chime([1320], 0.2, 0.12);
        }
        if (sf.pzb && asp === 1 && this.assist) this.msg('Caution signal passed — expect a red signal ahead.', 'warn', 4);
        else if (sf.pzb && asp === 1) { this.pzb.m1000 = true; this.pzb.ackDeadline = this.clock + 4; this.audio?.beep(1000, 0.4, 0.2, 'sine'); this.msg('PZB 1000 Hz influence — Wachsam [X]!', 'warn', 3); }
      }
      if (sf.pzb && sg.aspect === 0 && prev < sg.s - 250 && front >= sg.s - 250) {
        if (kmh > 65 && !this.assist) this._penaltyBrake('PZB 500 Hz overspeed'); else this.pzb.m500 = true;
      }
    }
    if (this.aws && this.clock > this.aws.deadline) { this.aws = null; this._penaltyBrake('AWS not acknowledged'); }
    if (this.pzb.m1000 && this.clock > this.pzb.ackDeadline) { this.pzb.m1000 = false; this._penaltyBrake('PZB not acknowledged'); }
    if (this.pzb.mon) {
      if (this.clock > this.pzb.monUntil && kmh > 85.5) { this.pzb.mon = false; this._penaltyBrake('PZB 1000 Hz speed supervision'); }
      if (p.s > this.pzb.monS && this.clock > this.pzb.monUntil) this.pzb.mon = false;
    }
    // vigilance / SIFA / alerter
    const vc = sf.vigilance || sf.sifa;
    if (vc) {
      if (Math.abs(p.v) > 1) this.vig.t += dt; else this.vig.t = 0;
      if (this.vig.t > vc.interval) {
        if (!this.vig.warn) { this.vig.warn = true; this.msg(`${sf.sifa ? 'SIFA' : vc.name}: press X to confirm vigilance`, 'warn', 3); }
        this.vig.beepT -= dt;
        if (this.vig.beepT <= 0 && this.vig.t > vc.interval + vc.warn * 0.4) { this.vig.beepT = 0.6; this.audio?.beep(sf.sifa ? 1000 : 760, 0.3, 0.22); }
        if (this.vig.t > vc.interval + vc.warn) { this.vig.t = 0; this.vig.warn = false; this._penaltyBrake(`${sf.sifa ? 'SIFA' : vc.name} not acknowledged`); }
      }
    }
    // ATC (cab signalling)
    if (sf.atc) {
      const steps = this.route.signalling.steps || [0, 30, 70, 110, 160, 170, 210, 230, 255, 270, 285, 300];
      const t = this.track;
      let allow = t.limitForTrain(front, front - this.consist.length);
      const nl = t.nextLimit(front, 8000);
      const b = 0.55;
      if (nl && nl.v < allow) allow = Math.min(allow, Math.sqrt(Math.pow(nl.v / 3.6, 2) + 2 * b * Math.max(0, nl.s - front - 250)) * 3.6);
      const gap = this.sig.ghostGap(front);
      allow = Math.min(allow, Math.sqrt(2 * b * Math.max(0, gap - 450)) * 3.6);
      let atc = 0;
      for (const s of steps) if (s <= allow + 0.5) atc = s;
      if (this.state === 'station' && this._holdSignal({ kind: 'starter', station: this.stIdx })) atc = 0;
      if (atc < this.atc.v && this.atc.v > 0) this.audio?.chime([1568, 1175], 0.12, 0.1);
      this.atc.v = atc;
      if (kmh > atc + 1 && kmh > 1) this.atc.braking = true;
      if (kmh < atc - 2 || kmh < 0.5) this.atc.braking = false;
    }
    // PTC
    if (sf.ptc || sf.tpws) {
      const lim = this.track.limitForTrain(front, front - this.consist.length);
      const ns = this.sig.nextSignal(front, 4000);
      let warn = kmh > lim + 3.2;
      let enforce = false;
      if (ns && ns.sig.aspect === 0 && Math.abs(p.v) > 0.5) {
        // like the real systems: compare the distance a full service brake needs with the room left before the red.
        // Warn once braking harder than 70 % of what the train can do (on these rails) would be needed, and
        // intervene only when even a full service application could no longer stop it in time.
        const mu = (0.161 + 7.5 / (kmh + 44)) * this.wx.adh * (this.adhK ?? 1);         // the same grip limit the physics uses
        const cap = Math.min(this.spec.epDecel || this.spec.serviceDecel || 0.6, mu * 9.81 * 0.82);
        const stop = (p.v * p.v) / (2 * cap), room = ns.dist - 8;
        if (stop > room * 0.7) warn = true;
        if (stop > room) enforce = true;
      }
      const sys = sf.tpws ? 'TPWS' : 'PTC';
      if (warn) { this.ptc.warnT += dt; if (this.ptc.warnT > 0.3 && !this.ptc.beeped) { this.ptc.beeped = true; this.msg(`${sys} warning: braking required`, 'warn', 3); this.audio?.beep(880, 0.4, 0.2); } }
      else { this.ptc.warnT = 0; this.ptc.beeped = false; }
      // overspeed: intervene after 8 s of warning; a red signal that cannot be stopped for: at once
      if (enforce || (kmh > lim + 8 && this.ptc.warnT > 8)) this._penaltyBrake(`${sys} enforcement`);
    }
    // overspeed scoring
    const lim = this.track.limitForTrain(front, front - this.consist.length);
    if (kmh > lim + 3) {
      this.overT += dt;
      this.stats.overspeedT += dt;
      if (!this.arc) this.score -= dt * (kmh > lim + 10 ? 6 : 2);
      if (this.overT > 1.5 && !this.overMsg) { this.overMsg = true; this.msg(`OVERSPEED — limit ${this._spd(lim)}`, 'bad', 3); this.audio?.beep(1400, 0.15, 0.15); }
    } else { this.overT = 0; this.overMsg = false; }
    this.stats.maxKmh = Math.max(this.stats.maxKmh, kmh);
  }

  /* ------------------------------------------------------------------ AI traffic */
  _ai(dt, sCam) {
    const a = this.ai;
    if (!a || a.busy) return;                       // the overtaking express is using it
    const t = this.track;
    if (a.wait > 0) { a.wait -= dt; a.c.group.visible = false; return; }
    const vt = (t.limitAt(clamp(a.s, 0, t.length)) / 3.6) * 0.85;
    a.v += clamp(vt - a.v, -0.6 * dt, 0.5 * dt);
    if (a.v < 1) a.v = vt;
    a.s -= a.v * dt;
    if (a.s + a.c.length < -600) { a.s = t.length + 1500; a.wait = 40 + (this.aiR ? this.aiR() : Math.random()) * 70; a.v = 0; return; }
    const near = Math.abs(a.s - sCam) < 3500 || Math.abs(a.s + a.c.length - sCam) < 3500;
    a.c.group.visible = near;
    if (near) { a.c.update(t, a.s, -1, this.route.aiTrack, a.v, dt); a.c.setLamps(2, this.night); }
    // passing: the cab shakes while the other train is alongside
    if (sCam > a.s - 5 && sCam < a.s + a.c.length + 5) this._whoosh = Math.min(2.2, (this._whoosh || 0) + dt * 6 * clamp((a.v + Math.abs(this.phys.v)) / 40, 0.3, 1.5));
  }

  /* ------------------------------------------------------------------ main loop */
  _loop() {
    requestAnimationFrame(() => this._loop());
    const now = performance.now();
    const ms = now - this.last;
    const dt = Math.min(0.05, ms / 1000);
    this.last = now;
    this._frame(dt, true);
    if (!this.paused) this._drs(ms);
    portal.playing(this.running && !this.intro && !this.paused && !this.finished);   // the portal hears starts and breaks
  }
  /** Headless stepping for automated tests: simulate `sec` seconds at 20 Hz. */
  simulate(sec, render = false) {
    for (let t = 0; t < sec; t += 0.05) this._frame(0.05, render && t + 0.05 >= sec);
    return { s: this.phys.s, kmh: this.phys.v * 3.6, clock: this.clock };
  }
  _frame(dt, render) {
    this.frameN = (this.frameN || 0) + 1;
    this._fps.n++; this._fps.t += dt;
    if (this._fps.t > 1) { $('fps').textContent = `${Math.round(this._fps.n / this._fps.t)} fps`; this._fps.n = 0; this._fps.t = 0; }
    this._gamepad();                                // read the pad while paused and on the results screen too
    if (this.touch && this._portrait?.matches && !this.paused && !this.finished) { this.paused = true; $('pause').hidden = false; }
    if (this.paused || this.finished) {
      // let the running sounds die away instead of freezing at full speed
      this.audio?.update(dt, { v: 0, s: this.phys.s, curv: 0, te: 0, db: 0, bc: 0, bpRate: 0, compressor: false, powerKW: 0, rpm: 318, release: false });
      if (this.finished && !this.paused) {
        // results screen: slow orbit around the train
        this.orbit.yaw += dt * 0.22;
        const cp = this._camera(dt);
        this.camera.getWorldDirection(_cd);
        this.world.update(this.phys.s, dt, cp, _cd);
        this._sunFollow(cp);
        if (this.rain) this._rainUpdate(cp, dt);
        this.consist.setLamps(this.headlights, this.night, true, false);
      }
      if (render) this._render(dt);
      return;
    }
    const p = this.phys, sp = this.spec, t = this.track, r = this.route;
    const sdt = dt * this.warp;
    if (this.cruise && !p.penalty && !p.ctrl.emergency && !(sp.controller !== 'combined' && p.ctrl.auto > 0)) {
      const lim = this.track.limitForTrain(p.s, p.s - this.consist.length) / 3.6;
      const vt = Math.min(this.cruise, lim - 0.5), dv = vt - p.v;
      if (sp.controller === 'combined') p.setMaster(dv > 1 ? sp.powerNotches : dv > 0.2 ? 1 : dv < -1 ? -3 : dv < -0.3 ? -1 : 0);
      else { p.ctrl.power = dv > 1 ? sp.powerNotches : dv > 0.2 ? 2 : 0; p.ctrl.dyn = dv < -0.3 ? Math.min(sp.dynNotches || 0, dv < -1 ? 6 : 2) : 0; }
    }
    // ATC brake intervention
    if (sp.controller === 'combined') {
      const base = p.master;
      if (this.atc.braking) { p.ctrl.power = 0; p.ctrl.brake = Math.max(Math.min(-base, sp.brakeNotches), 5); }
      else p.setMaster(base);
    }
    const n = Math.max(1, Math.ceil(sdt / 0.01));
    const h = sdt / n;
    const bp0 = p.bp;
    for (let i = 0; i < n; i++) {
      const rear = p.s - this.consist.length;
      const grade = (t.heightAt(p.s) - t.heightAt(rear)) / this.consist.length;
      p.step(h, { grade, curvature: t.curvAt(clamp(p.s - this.consist.length / 2, 0, t.length)), adh: this.wx.adh * (this.adhK ?? 1), lineVolt: r.lineVolt });
    }
    this.bpRate = (p.bp - bp0) / Math.max(sdt, 1e-4);
    if (p.ctrl.emergency && sp.controller === 'combined' && p.master > -(sp.brakeNotches + 1) && Math.abs(p.v) < 0.1) { /* stays latched until Z */ }
    this.clock += sdt;
    this.sig.update(sdt, p.s, p.s - this.consist.length, this.camera.getWorldPosition(_cp), this.night);
    this._safety(sdt);
    this._stationLogic(sdt);
    this.prevFront = p.s;
    if (this.finished) { if (render) this._render(dt); return; }
    this.events.update(sdt);
    this.comfort.update(sdt, p.a);
    if (this.arc) this._quickTick(sdt);
    if (this.simple && p.ctrl.reverser === 0 && Math.abs(p.v) < 0.3) p.ctrl.reverser = 1;
    if (r.platformLen === 0 && this.state === 'station') this.dwellT += sdt;

    this.consist.update(t, p.s, 1, 0, p.v, sdt);
    this.consist.setLamps(this.headlights, this.night, true, this.camMode === 'cab');
    if (this.spot.visible) this.spot.intensity = this.headlights ? (this.headlights === 2 ? 5000 : 1200) * Math.pow(this.night, 1.5) : 0;

    if (this.intro) {
      const it = this.intro; it.t += dt;
      const k = clamp(it.t / it.dur, 0, 1), e = k * k * (3 - 2 * k);
      // sweep from the side to the front, staying inside the track corridor so the camera never enters a building
      const ang = lerp(0.2, 0.42, e);
      this.orbit.yaw = Math.PI - ang; this.orbit.dist = Math.min(lerp(85, 15, e), 14 / Math.max(0.1, Math.sin(ang))); this.orbit.pitch = lerp(0.13, 0.05, e); this.orbit.car = 0;
      if (k >= 1) this._endIntro();
    }
    // camera
    const camPos = this._camera(dt);
    const sCam = this.camMode === 'cab' ? p.s : this.world.index.nearest(camPos.x, camPos.z).s;
    this._ai(sdt, sCam);
    this.camera.getWorldDirection(_cd);
    this.world.update(sCam, dt, camPos, _cd);
    if (this.rain) this._rainUpdate(camPos, dt);
    // sun shadow follows the camera (in the cab the shadowed area is pushed ahead of the train, where the driver is looking)
    this._sunFollow(this.camMode === 'cab' ? _tp.copy(camPos).addScaledVector(_cd, 62) : camPos);

    // audio
    this.audio?.update(dt, { v: p.v, s: p.s, curv: t.curvAt(clamp(p.s, 0, t.length)), te: p.te, db: p.db, bc: p.bc, bpRate: this.bpRate, compressor: p.compressor, powerKW: p.powerKW, rpm: p.rpm, release: false });

    this.cab.tick(dt, clamp(Math.abs(p.v) / 30, 0, 1) + (this._whoosh || 0) * 0.4);
    this._hudT += dt; this._cabT += dt;
    if (this._cabT > 0.1) { this._cabT = 0; this.cab.update(this._stateObj()); }
    if (this._hudT > 0.12) { this._hudT = 0; this._hud(); }
    if (render) this._render(dt);
  }

  _sunFollow(tgt) {
    const snap = 190 / (this.sun.shadow.mapSize.x || 2048);
    _tp2.set(Math.round(tgt.x / snap) * snap, Math.round(tgt.y / snap) * snap, Math.round(tgt.z / snap) * snap);
    this.sun.target.position.copy(_tp2);
    this.sun.position.copy(_tp2).addScaledVector(this.sunDir, 400);
  }
  _quickTick(dt) {
    const p = this.phys, a = this.arc, r = this.route, kmh = Math.abs(p.v) * 3.6;
    let lim = this.track.limitForTrain(p.s, p.s - this.consist.length);
    if (r.safety.atc && this.atc.v > 0 && !this.atc.braking) lim = Math.min(lim, this.atc.v);
    const next = r.stations[this.stIdx];
    const nearStn = this.state === 'station' || (r.platformLen && next && next.s - p.s < 900 && next.s - p.s > -60);
    const ev = this.events.cur && !this.events.cur.done && this.events.cur.type !== 'storm';
    const ns = r.signalling.type === 'atc' ? null : this.sig.nextSignal(p.s, 900);
    a.update(dt, { kmh, lim, lineMax: Math.min(r.lineMax, this.spec.maxKmh), exempt: nearStn || ev || (ns && ns.sig.aspect === 0) || p.penalty || p.ctrl.emergency || this.atc.braking, s: p.s });
    if (this.comfort.v < 40) a.chain = Math.max(0, a.chain - dt / 3);
    this.score = a.score;
    if (this.ghostRun) {
      const gs = ghostAt(this.ghostRun.samples, a.t);
      this.track.posAt(clamp(gs, 0, this.track.length), this.ghostObj.position);
      this.ghostObj.userData.gem.rotation.y += dt * 2;
      this.ghostRun.gap = gs - p.s;
    }
    if (a.time <= 0) { this._finishQuick('Time is up'); return; }
    if (a.time < 10 && Math.ceil(a.time) !== this._lastBeep) { this._lastBeep = Math.ceil(a.time); this.audio?.beep(1200, 0.08, 0.14); }
  }

  /** Xbox / PlayStation controller support (standard mapping) — mapped onto the keyboard controls. */
  _gamepad() {
    const gp = navigator.getGamepads?.()?.find((g) => g && g.connected);
    if (!gp) return;
    if (!this._gp) { this._gp = { prev: [], rep: {} }; this.msg('Controller connected: ' + gp.id.slice(0, 40), 'info', 4); }
    const st = this._gp, now = performance.now();
    const key = (k, type = 'keydown') => dispatchEvent(new KeyboardEvent(type, { key: k }));
    const btn = (i) => !!gp.buttons[i]?.pressed;
    const edge = (i, k, release) => { const b = btn(i); if (b && !st.prev[i]) key(k); if (!b && st.prev[i] && release) key(k, 'keyup'); st.prev[i] = b; };
    const repeat = (name, active, k, ms = 320) => { if (!active) { st.rep[name] = 0; return; } if (now - (st.rep[name] || 0) > ms) { st.rep[name] = now; key(k); } };
    const ax = (i) => (Math.abs(gp.axes[i] || 0) > 0.25 ? gp.axes[i] : 0);
    const comb = this.spec.controller === 'combined';
    repeat('pw', ax(1) < -0.5 || (gp.buttons[7]?.value || 0) > 0.4, 'w');
    repeat('pb', ax(1) > 0.5, 's');
    repeat('br', (gp.buttons[6]?.value || 0) > 0.4 || ax(3) > 0.5, comb ? 's' : 'e');
    repeat('rl', ax(3) < -0.5, comb ? 'q' : 'q');
    edge(0, 'Enter'); edge(1, ' ', true); edge(2, 'x'); edge(3, 'c'); edge(4, 'f'); edge(5, 'r'); edge(8, this.assist ? 'h' : 'z'); edge(9, 'p'); edge(10, 'g', true); edge(11, 'k');
    if (!(this.simple && this.spec.controller !== 'combined')) { edge(12, '['); edge(13, ']'); edge(14, 'a'); edge(15, 'd'); }
    if (this.camMode === 'cab') { this.look.yaw = clamp(this.look.yaw - ax(2) * 0.03, -2.2, 2.2); }
    else this.orbit.yaw -= ax(2) * 0.03;
  }
  _camera(dt) {
    const cam = this.camera, p = this.phys;
    if (this.camMode === 'cab') {
      // head motion from lateral & longitudinal acceleration
      const kk = this.track.curvAt(clamp(p.s, 0, this.track.length));
      const lat = clamp(p.v * p.v * kk * 0.012, -0.05, 0.05);
      this.sway = lerp(this.sway || 0, lat, Math.min(1, dt * 2));
      this.surge = lerp(this.surge || 0, clamp(-p.a * 0.02, -0.04, 0.04), Math.min(1, dt * 3));
      const tt = performance.now() * 0.001, amp = clamp(Math.abs(p.v) / 45, 0, 1.5) + (this._whoosh || 0);
      const bump = (Math.sin(tt * 23.0) * 0.6 + Math.sin(tt * 37.7 + 1.3) * 0.4) * 0.0024 * amp;
      const shx = Math.sin(tt * 17.3 + 0.7) * 0.0013 * amp;
      this._whoosh = Math.max(0, (this._whoosh || 0) - dt * 1.5);
      cam.position.set(this.cab.eye.x - this.sway + shx, this.cab.eye.y + bump, this.cab.eye.z + this.surge);
      cam.rotation.set(this.look.pitch + bump * 0.6, this.look.yaw, -this.sway * 0.3 + shx * 0.8, 'YXZ');
      const fovT = this.look.fov + clamp((Math.abs(p.v) * 3.6) / 300, 0, 1) * 9;
      this._fov = lerp(this._fov || fovT, fovT, Math.min(1, dt * 1.5));
      if (Math.abs(cam.fov - this._fov) > 0.03) { cam.fov = this._fov; cam.updateProjectionMatrix(); }
      cam.near = 0.08;
      return cam.getWorldPosition(_cp);
    }
    if (cam.fov !== 55) { cam.fov = 55; cam.updateProjectionMatrix(); }
    const car = this.consist.cars[Math.min(this.orbit.car, this.consist.cars.length - 1)].obj;
    car.updateMatrixWorld();
    const c = _tp.setFromMatrixPosition(car.matrixWorld);
    c.y += 2.4;
    if (this.camMode === 'chase') {
      const h = -this.track.headingAt(clamp(p.s, 0, this.track.length));
      const yaw = h + this.orbit.yaw, d = this.orbit.dist;
      _cp.set(c.x + Math.sin(yaw) * Math.cos(this.orbit.pitch) * d, c.y + Math.sin(this.orbit.pitch) * d, c.z + Math.cos(yaw) * Math.cos(this.orbit.pitch) * d);
    } else {
      if (!this.trackside || p.s > this.trackside.s + 160 || p.s < this.trackside.s - 1200) {
        const s = p.s + 380 + Math.abs(p.v) * 6;
        const f = { pos: new THREE.Vector3(), dir: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3() };
        this.track.frame(Math.min(s, this.track.length + 200), f, false, (this.route.driveOn === 'left' ? -1 : 1) * (this.route.env === 'mumbai' ? -9 : 11));
        const g = this.world.groundAt(f.pos.x, f.pos.z);
        this.trackside = { s, pos: f.pos.clone().setY(Math.max(g + 1.7, f.pos.y + (this.route.env === 'tokyo' ? -8 : 1.2))) };
      }
      _cp.copy(this.trackside.pos);
      // aim at the front of the train
      this.track.posAt(p.s - 20, c); c.y += 2.5;
    }
    const gy = this.world.groundAt(_cp.x, _cp.z);
    if (_cp.y < gy + 1.2) _cp.y = gy + 1.2;
    cam.position.copy(_cp);
    cam.lookAt(c);
    return _cp;
  }

  _rainUpdate(camPos, dt) {
    const P = this.rain.geometry.attributes.position, a = P.array;
    for (let i = 0; i < a.length; i += 6) {
      let y = a[i + 1] - dt * 11;
      let x = a[i], z = a[i + 2];
      if (y < -5) { y += 40; x = (Math.random() - 0.5) * 70; z = (Math.random() - 0.5) * 70; }
      x -= dt * 1.5;
      a[i] = x; a[i + 1] = y; a[i + 2] = z; a[i + 3] = x + 0.08; a[i + 4] = y + 0.6; a[i + 5] = z;
    }
    P.needsUpdate = true;
    this.rain.position.set(camPos.x, camPos.y - 10, camPos.z);
  }

  /* ------------------------------------------------------------------ HUD */
  _spd(kmh) { return this.mph ? `${Math.round(kmh / 1.609344)} mph` : `${Math.round(kmh)} km/h`; }
  _dist(m) {
    if (this.mph) return m < 1609 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : `${(m / 1609.344).toFixed(2)} mi`;
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
  }
  _ctrlLabel() {
    const p = this.phys, c = p.ctrl, sp = this.spec;
    if (sp.controller === 'combined') return p.combinedLabel;
    let s = c.power > 0 ? (sp.traction === 'diesel' ? `N${c.power}` : `${c.power * 10}%`) : c.dyn > 0 ? `DB${c.dyn}` : 'IDLE';
    return s;
  }
  _stateObj() {
    const p = this.phys, c = p.ctrl;
    return {
      kmh: Math.abs(p.v) * 3.6, limit: this.track.limitForTrain(p.s, p.s - this.consist.length), master: p.master, reverser: c.reverser,
      power: c.power, auto: c.auto, ind: c.ind, dyn: c.dyn, mr: p.mr, er: p.er, bp: p.bp, bc: p.bc, te: p.te, db: p.db, amps: p.amps, rpm: p.rpm,
      doorsOpen: p.doorsOpen, wheelslip: p.wheelslip, wsp: p.wsp, sand: c.sand, penalty: p.penalty || c.emergency,
      vigWarn: this.vig.warn, vigName: this.route.safety.sifa ? 'SIFA' : this.route.safety.vigilance?.name,
      pzb: this.route.safety.pzb ? { m1000: this.pzb.m1000, mon: this.pzb.mon, flash: true } : null,
      atc: this.route.safety.atc ? this.atc.v : undefined, ctrlLabel: this._ctrlLabel(),
    };
  }
  /** One line telling the driver what to do next. Empty when everything is in hand. */
  _coach() {
    const p = this.phys, c = p.ctrl, sp = this.spec, r = this.route, st = r.stations;
    const K = (k) => `<kbd>${k}</kbd>`;
    const T = this.touch;
    const comb = sp.controller === 'combined', one = comb || this.simple;
    // the brake is S / ▼ on one-lever trains, but the train-brake handle (E / BRAKE +) with real separate levers
    const UP = T ? K('▲') : K('W'), DN = one ? (T ? K('▼') : K('S')) : T ? K('BRAKE +') : K('E');
    const DOORS = T ? K('DOORS') : K('Enter'), KR = T ? K('REV ▲') : K('R'), KF = T ? K('REV ▼') : K('F');
    const v = Math.abs(p.v), kmh = v * 3.6;
    if (this.finished) return '';
    if (p.penalty || c.emergency) {
      if (v > 0.1) return 'Emergency brake applied — the train is stopping.';
      return this.assist ? 'Stopped by the safety system — brakes are resetting…' : `Stopped by the safety system. Press ${T ? K('RESET') : K('Z')} to reset the brakes.`;
    }
    const ev = this.events.coach(K);
    const evType = this.events.cur?.type;
    if (ev && (evType === 'cattle' || evType === 'crossing')) return ev;          // obstacles first
    const braked = comb ? p.master < 0 : this.simple ? this.vm < 0 : c.auto > 0 || c.ind > 0.05;
    const go = one ? `Hold ${UP} to release the brakes and apply power`
      : `Release the train brake with ${T ? K('BRAKE −') : K('Q')} (to REL)${sp.brakeSystem !== 'ep' ? ` and the loco brake with ${T ? K('LOCO −') : K('[')}` : ''}, then ${UP} for power`;
    const lim = this.track.limitForTrain(p.s, p.s - this.consist.length);
    const ns = r.signalling.type === 'atc' ? null : this.sig.nextSignal(p.s, 900);
    const red = ns && ns.sig.aspect === 0;
    if (this.state === 'station') {
      const last = this.stIdx >= st.length - 1;
      if (last) return '';
      if (p.doorsOpen) return this.dwellT < this.dwellNeed ? 'Passengers are boarding — wait a moment.' : this.quick ? 'Doors closing…' : `Boarding complete. Press ${DOORS} to close the doors.`;
      if (c.reverser !== 1) return `Set the reverser to FORWARD with ${KR}.`;
      if (this._holdSignal({ kind: 'starter', station: this.stIdx })) { const dep = this.tt[this.stIdx]?.dep; return `Wait for the departure time${dep ? ` (${Math.max(0, Math.ceil(dep - 12 - this.clock))} s)` : ''} — the signal will clear.${T ? '' : ` ${K('T')} speeds up time.`}`; }
      if (red && ns.dist < 120) return 'Wait for the signal to clear.';
      if (braked || c.power === 0) return go + '.';
      return '';
    }
    if (this.aws || this.vig.warn || this.pzb.m1000) return `Warning sounding — press ${T ? K('ACK') : K('X')} to acknowledge.`;
    if (red && ns.dist < 600) return v < 0.3 ? 'Red signal — wait here until it clears.' : `Red signal in ${this._dist(ns.dist)} — brake with ${DN} and stop before it.`;
    if (kmh > lim + 3) return `Too fast for this section (limit ${this._spd(lim)}) — brake with ${DN}.`;
    const next = st[this.stIdx];
    // a freight has no platforms, but it still has to stop at the end of the line
    if (next && (r.platformLen || this.stIdx === st.length - 1)) {
      const d = next.s - p.s, [lo, hi] = this._stopWindow();
      if (v < 0.05 && d <= -lo && d >= -hi) return this.quick || !r.platformLen ? '' : `You are at the platform. Press ${DOORS} to open the doors.`;
      if (c.reverser < 0) {
        if (d < -hi) return v < 0.05 ? `Roll back gently to the marker (${this._dist(-d)} behind you): ${UP} for power, ${DN} to brake.` : `Rolling back — brake with ${DN} at the marker (${this._dist(-d)} to go).`;
        if (v < 0.05 && d > -lo) return `Set the reverser to FORWARD with ${KR}, then ease forward to the marker.`;
      }
      if (v < 0.05 && d < -hi) return this.quick && r.platformLen ? 'You passed the marker — carry on to the next stop.' : `You passed the stop marker. Set the reverser back with ${KF} and roll back gently.`;
      if (v < 0.05 && d > -lo && d < 80) return `Not at the marker yet — ease forward another ${this._dist(d)}.`;
      if (d > 0 && d < (r.platformLen ? 700 : 2500) && v > 1) return `${next.name} ahead — brake with ${DN} and stop at the ${r.platformLen ? 'yellow marker' : 'stop board'} (${this._dist(d)})${this.quick ? ' for a multiplier and extra time' : ''}.`;
    }
    if (ev) return ev;                                  // "hold this speed" never hides the instruction to brake for a stop
    if (c.reverser !== 1 && v < 0.1) return `Set the reverser to FORWARD with ${KR}.`;
    if (v < 0.3 && (braked || c.power === 0)) return go + '.';
    if (this.quick && kmh < lim * 0.6 && c.power === 0) return `Speed up with ${UP} — points flow fastest near the limit (${this._spd(lim)}).`;
    return '';
  }
  _hud() {
    const p = this.phys, r = this.route, sp = this.spec, c = p.ctrl, t = this.track;
    // the HUD is rebuilt several times a second: tie blinking to the clock so the animation is not restarted each time
    const ph = ` style="animation-delay:-${Math.round(performance.now() % 500)}ms"`;
    const kmh = Math.abs(p.v) * 3.6;
    const lim = t.limitForTrain(p.s, p.s - this.consist.length);
    const st = r.stations;
    const next = st[this.stIdx];
    const tt = this.tt[this.stIdx];
    let status = '';
    if (this.state === 'station') {
      const dep = tt?.dep;
      if (p.doorsOpen && this.stIdx < st.length - 1) status = this.dwellT < r.dwell * 0.6 ? `Boarding… ${Math.max(0, Math.ceil(r.dwell * 0.6 - this.dwellT))} s` : `Boarding complete — close doors [${this.touch ? 'DOORS' : 'Enter'}]`;
      else if (dep && this.clock < dep - 12) status = `Ready. Departure ${fmtClock(dep)} (in ${Math.ceil(dep - this.clock)} s)`;
      else status = r.signalling.type === 'atc' ? 'Departure authorised — ATC cleared' : 'Departure authorised — check signal';
    } else status = next ? `Running to ${next.name}` : 'Run complete';
    const nextDist = next ? next.s - p.s : 0;
    const delay = tt ? this.clock - (this.state === 'station' ? (tt.dep ?? tt.arr) : tt.arr) : 0;
    const gap = this.ghostRun?.gap || 0;
    const ghostRow = this.ghostRun ? `<div class="row blue">👻 ${esc(this.ghostRun.name)} · ${Math.abs(gap) < 10 ? 'level with you' : gap > 0 ? `${this._dist(gap)} ahead` : `${this._dist(-gap)} behind`}</div>` : '';
    if (this.arc) status = this.state === 'station' ? (p.doorsOpen ? 'Passengers boarding…' : 'Doors closed — go!') : next ? `Running to ${next.name}` : 'Run to the end of the line';
    if (this.arc) $('hudTL').innerHTML = `
      <div class="t1">QUICK PLAY${this.session.daily ? ' · DAILY CHALLENGE' : this.ghostRun ? ' · GHOST RACE' : ''}</div><div class="t2">${r.city}, ${r.country} · ${sp.name}</div>
      ${next ? `<div class="row">Next stop <b>${next.name}</b> · ${this.state === 'station' ? 'here' : this._dist(Math.max(0, nextDist))}</div>` : ''}
      ${ghostRow}<div class="row status">${status}</div>`;
    else $('hudTL').innerHTML = `
      <div class="t1">${r.name}</div><div class="t2">${r.city}, ${r.country} · ${sp.name}</div>
      <div class="row big"><span>${fmtClock(this.clock)}</span>${this.warp > 1 ? `<span class="warp">×${this.warp}</span>` : ''}</div>
      ${next ? `<div class="row">Next <b>${next.name}</b>${next.local !== next.name ? ` <span class="loc">${next.local}</span>` : ''}</div>
      <div class="row dim">${this.state === 'station' ? 'Dep' : 'Arr'} ${fmtClock(this.state === 'station' ? (tt.dep ?? tt.arr) : tt.arr)} · <span class="${delay > 30 ? 'bad' : delay < -30 ? 'warn' : 'good'}">${fmtDelay(delay)}</span> · ${this.state === 'station' ? 'here' : this._dist(nextDist)}</div>` : ''}
      <div class="row status">${status}</div>`;
    // signal / ATC
    let sigHtml = '';
    if (r.signalling.type === 'atc') {
      sigHtml = `<div class="atc"><span class="lbl">${r.signalling.name || 'ATC'}</span><span class="atcv ${this.atc.v === 0 ? 'stop' : ''}">${this.atc.v === 0 ? '×' : this.atc.v}</span>${this.atc.braking ? '<span class="bad">BRAKING</span>' : ''}</div>`;
    } else {
      const ns = this.sig.nextSignal(p.s, 3000);
      if (ns) {
        const cols = { in4: [['#ff2a1a'], ['#ffb000'], ['#ffb000', '#ffb000'], ['#22ff66']], ks: [['#ff2a1a'], ['#ffb000'], [], ['#22ff66']], us: [['#ff2a1a'], ['#ffb000'], [], ['#22ff66']] }[r.signalling.type][ns.sig.aspect];
        sigHtml = `<div class="sig"><span class="lamps">${cols.map((cc) => `<i style="background:${cc};box-shadow:0 0 10px ${cc}"></i>`).join('')}</span><span>${ASPECT_NAMES[r.signalling.type][ns.sig.aspect]}</span><span class="dim">${ns.sig.label} · ${this._dist(ns.dist)}</span></div>`;
      } else sigHtml = '<div class="sig dim">No signal within 3 km</div>';
    }
    const nl = t.nextLimit(p.s, 3000);
    const stopD = p.stoppingDistance();
    const tech = sp.tech || 0;
    let assist = '';
    if (tech >= 3 && next && this.state !== 'station' && nextDist < 2500 && Math.abs(p.v) > 1) {
      const dSvc = (p.v * p.v) / (2 * 0.55 * (sp.epDecel || sp.serviceDecel || 0.6));
      assist = dSvc > nextDist - 15 ? `<b class="bad blink"${ph}>BRAKE NOW</b>` : dSvc > nextDist - 120 ? '<b class="warn">PREPARE TO BRAKE</b>' : '';
    }
    const near = next && this.state !== 'station' && nextDist < 1500 ? `<div class="stopbar"><span>Stop marker</span><b>${nextDist > 0 ? this._dist(nextDist) : `overrun ${this._dist(-nextDist)}`}</b>${tech >= 1 ? `<span class="dim">braking dist ≈ ${this._dist(stopD)}</span>` : ''}${assist}</div>` : '';
    const cruise = this.cruise ? `<div class="row"><b class="blue">CRUISE ${this._spd(this.cruise * 3.6)}</b></div>` : '';
    const grade = t.gradeAt(clamp(p.s - this.consist.length / 2, 0, t.length));
    const spdV = this.mph ? kmh / 1.609344 : kmh;
    $('hudBC').innerHTML = `
      <div class="spd ${kmh > lim + 3 ? 'over' : ''}"><b>${Math.round(spdV)}</b><span>${this.mph ? 'mph' : 'km/h'}</span></div>
      <div class="lim"><div class="lb">LIMIT</div><div class="lv">${Math.round(this.mph ? lim / 1.609344 : lim)}</div></div>
      <div class="info">
        ${sigHtml}
        <div class="row">${nl ? `Next limit <b>${this._spd(nl.v)}</b> in ${this._dist(nl.s - p.s)}` : 'No limit change ahead'}</div>
        <div class="row dim">Gradient ${this.imperial ? (grade * 100).toFixed(2) + ' %' : (grade * 1000).toFixed(1) + ' ‰'} ${grade > 0.0005 ? '▲' : grade < -0.0005 ? '▼' : ''} · accel ${p.a.toFixed(2)} m/s²</div>
        ${near}${cruise}
      </div>`;
    const P = (v) => (this.imperial ? `${(v * 14.5038).toFixed(0)} psi` : `${v.toFixed(2)} bar`);
    const bars = (v, max, col) => `<span class="mbar"><i style="width:${max > 0 ? clamp((v / max) * 100, 0, 100) : 0}%;background:${col}"></i></span>`;
    const ctrlRows = sp.controller === 'combined'
      ? `<div class="kv"><span>Master controller</span><b class="ctl">${p.combinedLabel}</b></div>`
      : `${this.simple ? `<div class="kv"><span>One-lever control</span><b class="ctl">${this.vm > 0 ? 'P' + this.vm : this.vm < 0 ? 'B' + -this.vm : 'N'}</b></div>` : ''}<div class="kv"><span>${sp.traction === 'diesel' ? 'Throttle' : sp.traction === 'steam' ? 'Regulator' : 'Traction'}</span><b class="ctl">${c.power > 0 ? (sp.traction === 'diesel' ? 'Notch ' + c.power : c.power * 10 + ' %') : 'Idle'}</b></div>
         ${sp.dynNotches ? `<div class="kv"><span>${sp.traction === 'diesel' ? 'Dynamic brake' : 'Electric brake'}</span><b>${c.dyn ? (sp.traction === 'diesel' ? 'DB ' + c.dyn : c.dyn * 10 + ' %') : 'Off'}</b></div>` : ''}
         <div class="kv"><span>Train brake</span><b>${p.autoPositions[c.auto]}</b></div>
         <div class="kv"><span>Independent</span><b>${Math.round(c.ind * 100)} %</b></div>`;
    $('hudBL').innerHTML = `
      ${ctrlRows}
      <div class="kv"><span>Reverser</span><b class="${c.reverser === 0 ? 'warn' : ''}">${c.reverser > 0 ? 'FORWARD' : c.reverser < 0 ? 'REVERSE' : 'NEUTRAL'}</b></div>
      <div class="kv"><span>Main res.</span><b>${P(p.mr)}</b></div>
      <div class="kv"><span>Brake pipe</span><b>${P(p.bp)}</b>${bars(p.bp, 5.2, '#ddd')}</div>
      <div class="kv"><span>Brake cyl.</span><b>${P(sp.brakeSystem === 'ep' ? p.bc : Math.max(p.bc, 0))}</b>${bars(p.bc, BCMAX * 1.15, '#ff6a3a')}</div>
      ${sp.brakeSystem !== 'ep' ? `<div class="kv"><span>Loco brake cyl.</span><b>${P(p.lbc)}</b></div>` : ''}
      ${sp.brakeSystem === 'aar' ? `<div class="kv"><span>Aux. reservoir</span><b>${P(p.ar)}</b></div>` : ''}
      <div class="kv"><span>Tractive effort</span><b>${Math.round(p.te / 1000)} kN</b>${bars(p.te / 1000, sp.TEmax, '#3ad16a')}</div>
      ${sp.regenMax > 0 ? `<div class="kv"><span>${sp.traction === 'diesel' ? 'Dynamic brake' : 'Regen brake'}</span><b>${Math.round(p.db / 1000)} kN</b>${bars(p.db / 1000, sp.regenMax, '#e8b030')}</div>` : ''}
      ${sp.traction === 'steam' ? '' : `<div class="kv"><span>${sp.traction === 'diesel' ? 'Engine' : 'Line'}</span><b>${sp.traction === 'diesel' ? Math.round(p.rpm) + ' rpm' : Math.round(p.powerKW) + ' kW'}</b></div>`}
      <div class="kv"><span>Doors</span><b class="${p.doorsOpen ? 'bad' : 'good'}">${r.platformLen ? (p.doorsOpen ? 'OPEN' : 'Closed & locked') : '—'}</b></div>
      <div class="flags">${p.wheelslip ? '<i class="warn">WHEELSLIP</i>' : ''}${p.wsp ? '<i class="warn">WSP</i>' : ''}${c.sand ? '<i>SAND</i>' : ''}${p.penalty ? '<i class="bad">PENALTY</i>' : ''}${c.emergency ? '<i class="bad">EMERGENCY</i>' : ''}${p.compressor ? '<i>COMP</i>' : ''}</div>`;
    const sf = r.safety;
    const vc = sf.vigilance || sf.sifa;
    const safety = [];
    if (vc) safety.push(`<i${ph} class="${this.vig.warn ? 'bad blink' : ''}">${sf.sifa ? 'SIFA' : vc.name} ${Math.max(0, Math.ceil(vc.interval - this.vig.t))}s</i>`);
    if (sf.aws) safety.push(`<i${ph} class="${this.aws ? 'bad blink' : ''}">AWS</i>`);
    if (sf.pzb) safety.push(`<i${ph} class="${this.pzb.m1000 ? 'warn blink' : this.pzb.mon ? 'blue' : ''}">PZB ${this.pzb.mon ? '85' : ''}</i>`);
    if (sf.atc) safety.push(`<i${ph} class="${this.atc.braking ? 'bad' : ''}">ATC ${this.atc.v}</i>`);
    if (sf.ptc || sf.tpws) safety.push(`<i${ph} class="${this.ptc.warnT > 0 ? 'warn blink' : ''}">${sf.tpws ? 'TPWS' : 'PTC'}</i>`);
    const cf = this.comfort;
    const comfortHtml = r.platformLen ? `<div class="comfort"><span>${cf.face}</span><span class="mbar"><i style="width:${cf.v}%;background:${cf.colour}"></i></span><small>comfort</small></div>` : '';
    if (this.arc) {
      const a = this.arc, tm = Math.max(0, a.time);
      $('hudTR').innerHTML = `<div class="timer ${tm < 15 ? 'bad blink' : ''}"${ph}>${Math.floor(tm / 60)}:${String(Math.floor(tm % 60)).padStart(2, '0')}</div>
        <div class="score">${fmt(a.score)}</div>
        <div class="mult"><b class="${a.mult >= 5 ? 'hot' : ''}">×${a.mult}</b><span class="mbar"><i style="width:${a.chain * 100}%;background:var(--acc)"></i></span></div>${comfortHtml}`;
    } else $('hudTR').innerHTML = `<div class="score">${Math.round(this.score)}</div><div class="dim">score</div>${comfortHtml}<div class="safety">${safety.join('')}</div>`;
    if (this.touchUI) { const lab = sp.controller === 'combined' ? p.combinedLabel : this.simple ? (this.vm > 0 ? 'P' + this.vm : this.vm < 0 ? 'B' + -this.vm : 'N') : this._ctrlLabel(); this.touchUI.update(lab, lab[0] === 'B' || lab === 'EB'); }
    // messages
    const now = performance.now();
    this.msgs = (this.msgs || []).filter((m) => m.until > now);
    const tip = this._coach();
    const coach = $('coach');
    if (coach.dataset.t !== tip) { coach.dataset.t = tip; coach.innerHTML = tip; coach.hidden = !tip; }
    $('msgs').innerHTML = this.msgs.map((m) => `<div class="m ${m.type}">${m.text}</div>`).join('');
  }
  msg(text, type = 'info', sec = 4) {
    this.msgs = (this.msgs || []).filter((m) => m.text !== text);
    this.msgs.push({ text, type, until: performance.now() + sec * 1000 });
    if (this.msgs.length > 5) this.msgs.shift();
  }
  _buildHelp() {
    const sp = this.spec;
    const rows = sp.controller === 'combined'
      ? [['W / ↑', 'Master controller toward power (EB → B7…B1 → N → P1…)'], ['S / ↓', 'Master controller toward brake'], ['E / Q', 'Brake step / release step']]
      : this.simple
        ? [['W / S', 'One lever: power up / down, then on through every brake step'], ['E / Q', 'Brake step / release step']]
        : [['W / S', sp.traction === 'diesel' ? 'Throttle notch up / down (1–8)' : sp.traction === 'steam' ? 'Regulator open / close' : 'Traction up / down (10 % steps)'],
          ...(sp.dynNotches ? [['D / A', sp.traction === 'diesel' ? 'Dynamic brake up / down (throttle idle)' : 'Electric brake up / down']] : []),
          ['E / Q', 'Automatic train brake: apply / release one position'], ['] / [', 'Independent (loco) brake apply / release']];
    const sf = this.route.safety;
    const all = [...rows,
      ['R / F', 'Reverser forward / back (standstill only)'], ['Enter', 'Open / close doors'], ['Space', 'Horn (hold)'],
      ['X', `Acknowledge ${[sf.vigilance ? sf.vigilance.name : '', sf.sifa ? 'SIFA' : '', sf.aws ? 'AWS' : '', sf.pzb ? 'PZB (Wachsam)' : ''].filter(Boolean).join(' / ') || 'warnings'}`],
      ['Backspace', 'Emergency brake'], ['Z', 'Reset emergency / penalty brake (standstill)'], ['G', 'Sand (hold)'], ['L', 'Headlights off / dim / bright'],
      ['C, 1, 2, 3', 'Camera: cab, exterior, trackside'], ['Mouse drag / wheel', 'Look around / zoom'], ['T', 'Time acceleration ×1 / ×2 / ×4'], ['U', 'Minimal HUD'], ['M', 'Mute'], ['P / Esc', 'Pause'], ['H', 'Toggle this help']];
    const tips = {
      mumbai: 'Mumbai locals stop for ~20 s. Stop with the cab at the "12" car-stop board. 4-aspect signals: double yellow = next signal yellow. VCD requires a control action or X every 60 s.',
      tokyo: 'No lineside signals: obey the in-cab ATC speed (yellow dot on the speedometer). Overspeed triggers automatic braking. Stop at the "16" board with ±1 m precision for a bonus.',
      rhine: 'Ks signals: yellow = expect stop. Passing one triggers a PZB 1000 Hz influence — press X (Wachsam) within 4 s, then be below 85 km/h within 23 s. SIFA needs X every 30 s. UIC air brake: graduated release.',
      arizona: 'US AAR brake has DIRECT release: once you release, cars release fully and reservoirs recharge slowly — do not release and re-apply in quick succession. Control speed down the 1.5 % grade with dynamic brake. Speed in mph, pressures in psi.',
      konkan: 'Semi-high-speed running on the Konkan coast: up to 130 km/h between long curves. Brake early for the stations — the train is heavy and fast. Cattle and level crossings are common on this line: use the horn.',
      himalaya: 'The hill railway climbs on a 610 mm gauge track beside the road. Speeds are low and the curves are tight; keep the power on for the climb and brake gently on the way into stations.',
    }[this.route.env] || 'Watch the orange line at the top of the screen: it always says what to do next.';
    const extra = `<p class="tip">Things happen on the line: animals, a car stuck on a crossing, a signal going back to red, track workers, storms, an express that has to overtake. The orange line tells you what to do — usually the horn (Space) and the brake.${this.simple && sp.controller !== 'combined' ? ' You are using one-lever control: W and S work every brake and the throttle for you (change this in Settings).' : ''} O records a 12-second video clip.</p>`;
    $('help').innerHTML = `<h3>Driving controls</h3><table>${all.map(([k, v]) => `<tr><td><kbd>${k}</kbd></td><td>${v}</td></tr>`).join('')}</table><p class="tip">${tips}</p>${extra}<p class="dim">Press H to close</p>`;
  }
  _finish() {
    if (this.finished) return;
    if (this.arc) return this._finishQuick('End of the line');
    this.finished = true; this._finAt = performance.now();
    const s = this.stats;
    const rows = s.stops.map((x) => `<tr><td>${x.name}</td><td>${isNaN(x.err) ? 'MISSED' : (x.err >= 0 ? '+' : '') + x.err.toFixed(1) + ' m'}</td><td>${isNaN(x.delay) ? '—' : fmtDelay(x.delay)}</td><td class="acc">${x.stars ? starText(x.stars) : ''}</td></tr>`).join('');
    const grade = this.score >= 1150 ? 'S' : this.score >= 1000 ? 'A' : this.score >= 850 ? 'B' : this.score >= 650 ? 'C' : 'D';
    // career settlement: credits, XP, mission check, city unlock
    refreshCareer(career);
    const res = settleRun(career, this.session.cityId, this.session.mode === 'career' ? this.session.missionId : 0, { finished: true, stops: s.stops, spads: s.spads, penalties: s.penalties, score: this.score, tips: this.tips });
    const career_ = this.session.mode === 'career';
    const missionHtml = career_ ? `<div class="chk"><b>${res.mission.title}: ${res.ok ? '<span class="good">MISSION COMPLETE</span>' : '<span class="bad">not completed</span>'}</b>${res.checks.map(([t, ok]) => `<div>${ok ? '✅' : '❌'} ${t}</div>`).join('')}</div>` : '';
    const avg = this.starN ? this.starSum / this.starN : 0;
    $('summary').hidden = false;
    $('summary').innerHTML = `<h2>Run complete — ${this.route.stations[this.route.stations.length - 1].name}</h2>
      <div class="grade">${grade}</div><div class="score">${Math.round(this.score)} pts</div>
      ${avg ? `<div class="acc" style="font-size:22px">${starText(Math.round(avg))} <span class="dim" style="font-size:13px">passenger rating ${avg.toFixed(1)}</span></div>` : ''}
      ${missionHtml}
      <div class="earn"><div><small>DRIVER PAY</small><b>+${res.pay.toLocaleString()}</b></div>${res.tips ? `<div><small>TIPS</small><b>+${res.tips.toLocaleString()}</b></div>` : ''}${res.bonus ? `<div><small>MISSION BONUS</small><b>+${res.bonus.toLocaleString()}</b></div>` : ''}<div><small>CREDITS</small><b>${Math.round(career.money).toLocaleString()}</b></div></div>
      ${(res.newCities || []).map((id) => `<p class="good" style="font-size:17px">🔓 New city unlocked: <b>${ROUTES.find((r) => r.id === id).city}</b></p>`).join('')}
      <table class="st"><tr><th>Station</th><th>Stop error</th><th>Punctuality</th><th>Rating</th></tr>${rows}</table>
      <p>Distance ${this._dist(this.phys.odometer)} · top speed ${this._spd(s.maxKmh)} · overspeed ${s.overspeedT.toFixed(0)} s · SPADs ${s.spads} · penalty brakes ${s.penalties} · events handled ${s.events}</p>
      <div class="log">${this.log.slice(-6).map((l) => `<div>${l}</div>`).join('')}</div>
      <button data-act="restart">Drive again</button> <button data-act="shot" class="alt">Save picture</button> <button data-act="clip" class="alt">Record clip</button> <button data-act="menu" class="alt">Back to ${career_ ? 'career' : 'menu'}</button>`;
    this._showcase();
  }
  /** Results screen: the camera leaves the cab and circles the train. */
  _showcase() {
    this._setCam('chase', true);
    this.orbit = { yaw: Math.PI - 0.7, pitch: 0.13, dist: 30, car: 0 };
    $('coach').hidden = true; $('coach').dataset.t = '';
    $('msgs').innerHTML = ''; this.msgs = [];
    this.paused = false; $('pause').hidden = true; $('help').hidden = true;
    this.audio?.hornOn(false); this.horn = false;
    this.events.reset(1, false);
  }
  _finishQuick(reason) {
    if (this.finished) return;
    this.finished = true; this._finAt = performance.now();
    const a = this.arc, ss = this.session, r = this.route;
    let endBonus = 0;
    if (reason === 'End of the line' && a.time > 0) { endBonus = Math.round(a.time) * 20; a.score += endBonus; }
    const score = Math.round(a.score);
    const board = ss.daily ? ss.daily.board : 'quick:' + r.id;
    const code = (this.lastCode = encodeGhost({ r: r.id, t: this.timeKey, w: this.weatherKey, sd: this.runSeed, sc: score, n: career.name, tr: this.spec.id, u: ss.ghost ? ss.ghost.u : ss.fair ? null : { ...ups(career, this.spec.id) } }, a.samples));
    refreshCareer(career);
    const prev = ss.daily ? (career.daily.day === ss.daily.day ? career.daily.best : 0) : career.best[board]?.score || 0, isBest = score > prev;
    if (isBest && !ss.daily) career.best[board] = { score, code };      // quick boards only: dailies keep their best in career.daily
    career.money += this.tips;
    const daily = ss.daily ? settleDaily(career, ss.daily.day, score, r.id) : null;
    const { pay } = settleQuick(career, ss.cityId, score);
    submitScore(board, { n: career.name, s: score, t: Date.now(), g: code }).then(() => { const el = $('sumBoard'); if (el) fillBoard(el, board, false); });
    const gh = this.ghostRun, beat = gh && score > gh.score;
    if ((isBest && prev) || beat || (daily && daily.pay)) portal.happy();
    $('summary').hidden = false;
    $('summary').innerHTML = `<h2>${reason}${ss.daily ? ' — daily challenge' : ''}</h2>
      <div class="grade">${fmt(score)}</div>
      <div class="${isBest ? 'good' : 'dim'}" style="font-size:16px">${isBest ? (prev ? `New best! (was ${fmt(prev)})` : 'First score on this line!') : `Your best: ${fmt(prev)}`}</div>
      ${gh ? `<p class="${beat ? 'good' : 'bad'}" style="font-size:16px">${beat ? `You beat ${esc(gh.name)} (${fmt(gh.score)})` : `${esc(gh.name)} still leads with ${fmt(gh.score)}`}</p>` : ''}
      ${daily ? `<div class="medals">${medalsFor(r.id).map((m, i) => `<div class="${career.daily.medal > i ? 'got' : ''}"><big>${['🥉', '🥈', '🥇'][i]}</big>${fmt(m.score)}</div>`).join('')}</div>${daily.pay ? `<p class="good">Medal bonus +${fmt(daily.pay)} credits</p>` : ''}` : ''}
      <div class="earn"><div><small>CREDITS</small><b>+${fmt(pay + this.tips)}</b></div><div><small>BEST COMBO</small><b>×${a.bestMult}</b></div><div><small>PERFECT STOPS</small><b>${a.stats.perfect}/${a.stats.stops}</b></div><div><small>EVENTS</small><b>${a.stats.events}</b></div></div>
      <p class="dim">Top speed ${this._spd(this.stats.maxKmh)} · ${Math.round(a.stats.flow)} s at line speed${endBonus ? ` · end-of-line bonus +${fmt(endBonus)}` : ''}${this.starN ? ` · passengers ${starText(Math.round(this.starSum / this.starN))}` : ''}</p>
      <div id="sumBoard" class="board"></div>
      <button data-act="restart">▶ Retry <kbd>R</kbd></button> <button data-act="shot" class="alt">Save picture</button> <button data-act="clip" class="alt">Record clip</button> <button data-act="link" class="alt">Copy challenge link</button> <button data-act="menu" class="alt">Menu</button>`;
    this._showcase();
  }
  /** Start the same session again without reloading anything. */
  retry() {
    if (this.clip?.active) this.clip.stop();
    this._clipBlob = null;
    document.activeElement?.blur?.();                // Enter must not also press a results button
    $('summary').hidden = true; $('pops').innerHTML = ''; $('pause').hidden = true;
    this._setCam('cab', true);
    this.orbit = { yaw: Math.PI - 0.45, pitch: 0.16, dist: 34, car: 0 };
    this.look.yaw = 0; this.look.pitch = -0.13;
    this._initState();
    this.last = performance.now();
  }
  _shareInfo() {
    const r = this.route;
    return this.arc
      ? { kicker: `Quick Play · ${r.city}, ${r.country}`, big: `${fmt(Math.round(this.arc.score))} pts`, line: `Best combo ×${this.arc.bestMult} · ${this.arc.stats.perfect} perfect stops · can you beat it?` }
      : { kicker: `${r.city}, ${r.country}`, big: r.name.split('—')[0].trim(), line: `Score ${Math.round(this.score)} · ${this.spec.name}` };
  }
  async shareShot() {
    this._render(0);
    const card = makeCard(this.canvas, this._shareInfo());
    const blob = await new Promise((res) => card.toBlob(res, 'image/jpeg', 0.92));
    if (!blob) return;
    const how = await shareOrSave(blob, `railsim-${this.route.id}.jpg`, 'My RailSim run');
    if (how === 'saved') this.pop('Picture saved', 'good', 'Look in your downloads folder');
  }
  async recordClip(sec = 8, btn) {
    if (this.clip?.active) { this.clip.stop(); return; }
    if (!ClipRecorder.supported()) { this.pop('Not supported', 'bad', 'This browser cannot record clips'); return; }
    this.clip = new ClipRecorder(this.canvas, this._shareInfo());
    if (btn) btn.textContent = `Recording ${sec} s…`; else this.msg(`Recording a ${sec}-second clip — press O to stop early.`, 'info', 3);
    const blob = await this.clip.start(sec);
    if (btn) btn.textContent = 'Record clip';
    if (!blob.size) return;
    const name = `railsim-${this.route.id}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
    // a phone only opens the share sheet straight after a tap, and recording took several seconds: wait for a second tap
    let canShare = false;
    try { canShare = !!navigator.canShare?.({ files: [new File([blob], name, { type: blob.type })] }); } catch (e) { canShare = false; }
    if (canShare && btn && this.touch) { this._clipBlob = { blob, name }; btn.textContent = 'Share clip'; btn.dataset.act = 'shareclip'; return; }
    const how = await shareOrSave(blob, name, 'My RailSim run');
    if (how === 'saved') this.pop('Clip saved', 'good', 'Look in your downloads folder');
  }
  async copyChallenge(btn) {
    // on a portal the link must open the portal's game page, not the raw game files
    const url = portal.name ? await portal.inviteLink({ ghost: this.lastCode }) : `${location.origin}${location.pathname}?ghost=${this.lastCode}`;
    if (!url) { btn.textContent = 'Links not available here'; return; }
    if (this.touch && navigator.share) { try { await navigator.share({ url, text: 'Can you beat my RailSim run?' }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(url); btn.textContent = 'Link copied ✓'; } catch (e) {
      if (portal.name) this.pop('Challenge link', 'info', url);       // no pop-up dialogs inside a portal's frame
      else prompt('Copy this challenge link and send it to a friend:', url);
    }
  }
}
const _cp = new THREE.Vector3(), _tp = new THREE.Vector3(), _tp2 = new THREE.Vector3(), _cd = new THREE.Vector3(), _v2 = new THREE.Vector2();
const _fa = new THREE.Vector3(), _fb = new THREE.Vector3(), _fc = new THREE.Vector3();

/* Quality tiers. "auto" picks one from the GPU model; the render resolution then adapts on its own. */
const TIERS = {
  low: { maxScale: 0.85, shadowMap: 1024, shadowTaps: 5, bloom: false, fxaa: false, msaa: 0, aniso: 2, speedFx: false },
  medium: { maxScale: 1.25, shadowMap: 2048, shadowTaps: 5, bloom: true, fxaa: true, msaa: 0, aniso: 4 },
  high: { maxScale: 1.5, shadowMap: 3072, shadowTaps: 9, bloom: true, fxaa: true, msaa: 0, aniso: 8 },
  ultra: { maxScale: 2.0, shadowMap: 4096, shadowTaps: 9, bloom: true, fxaa: true, msaa: 4, aniso: 16 },
};
function gpuName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '';
  } catch (e) { return ''; }
}
function resolveQuality(q) {
  if (TIERS[q]) return q;
  const g = gpuName();
  if (/RTX|GTX 1[06-9]|GTX 9[78]|Radeon RX|Radeon Pro|Arc\(TM\) A|Apple M/i.test(g)) return 'high';
  if (/SwiftShader|llvmpipe|Basic Render/i.test(g)) return 'low';
  return 'medium';
}
const tick = () => yieldUI();

const game = new Game();
window.game = game;
if (params.get('autostart')) {
  const r = ROUTES.find((x) => x.id === sel.route) || ROUTES[0];
  game.start(r, sel.time || r.defaults.time, sel.weather || r.defaults.weather, sel.q, { mode: params.get('mission') ? 'career' : 'free', cityId: r.id, missionId: +(params.get('mission') || 0), trainId: params.get('train') || career.active[r.id] || r.train });
}
