import * as THREE from 'three';
import { clamp, lerp, G } from './util.js';

/**
 * Track alignment built from real-railway style elements:
 * straights and circular curves joined by linear-curvature transition spirals,
 * a smoothed gradient profile (vertical curves) and superelevation (cant).
 * Coordinates: heading 0 = -Z ("north"), heading increases turning right.
 * Sample y is top-of-rail height at the track centreline.
 */
export class Track {
  constructor(def) {
    this.def = def;
    const ds = (this.ds = 2);
    const L = (this.length = def.alignment.reduce((a, e) => a + e[0], 0));
    const n = (this.n = Math.ceil(L / ds) + 2);
    this.gaugeEff = def.gauge + 0.07;
    const k = (this.k = new Float64Array(n));

    // ---- curvature with transition spirals
    let s0 = 0;
    this.elements = [];
    for (const [len, r] of def.alignment) {
      const kk = r ? 1 / r : 0;
      const lt = r ? Math.min(len * 0.3, clamp(18000 / Math.abs(r), 40, 140)) : 0;
      const i0 = Math.floor(s0 / ds), i1 = Math.min(n - 1, Math.ceil((s0 + len) / ds));
      for (let i = i0; i <= i1; i++) {
        const t = i * ds - s0;
        if (t < 0 || t > len) continue;
        let f = 1;
        if (lt > 0) { if (t < lt) f = t / lt; else if (t > len - lt) f = (len - t) / lt; }
        k[i] = kk * f;
      }
      this.elements.push({ s0, s1: s0 + len, r });
      s0 += len;
    }

    // ---- planimetry
    const x = (this.x = new Float64Array(n)), z = (this.z = new Float64Array(n)), h = (this.h = new Float64Array(n));
    h[0] = def.heading0 || 0;
    for (let i = 1; i < n; i++) {
      const km = 0.5 * (k[i - 1] + k[i]);
      const hm = h[i - 1] + km * ds * 0.5;
      x[i] = x[i - 1] + Math.sin(hm) * ds;
      z[i] = z[i - 1] - Math.cos(hm) * ds;
      h[i] = h[i - 1] + km * ds;
    }

    // ---- gradient profile (per-mille breakpoints), smoothed into vertical curves
    const graw = new Float64Array(n);
    const prof = def.profile || [[0, 0]];
    let pi = 0;
    for (let i = 0; i < n; i++) {
      const s = i * ds;
      while (pi + 1 < prof.length && prof[pi + 1][0] <= s) pi++;
      graw[i] = prof[pi][1] / 1000;
    }
    const win = Math.round(240 / ds);
    const grade = (this.grade = new Float64Array(n));
    let acc = 0;
    const pref = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) { acc += graw[i]; pref[i + 1] = acc; }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - win), b = Math.min(n, i + win + 1);
      grade[i] = (pref[b] - pref[a]) / (b - a);
    }
    const y = (this.y = new Float64Array(n));
    y[0] = def.elev0 || 0;
    for (let i = 1; i < n; i++) y[i] = y[i - 1] + 0.5 * (grade[i - 1] + grade[i]) * ds;

    // ---- cant (superelevation) from design speed
    const vd = (def.cantSpeed || 100) / 3.6;
    const maxCant = def.maxCant || 0.15;
    const roll = (this.roll = new Float64Array(n));
    for (let i = 0; i < n; i++) {
      const hc = Math.min(maxCant, (this.gaugeEff * vd * vd * Math.abs(k[i])) / G);
      roll[i] = Math.sign(k[i]) * Math.asin(hc / this.gaugeEff);
    }

    this._buildLimits();
  }

  // ------------------------------------------------------------------ speed limits
  _buildLimits() {
    const def = this.def;
    const vd = (def.cantSpeed || 100) / 3.6;
    const maxCant = def.maxCant || 0.15;
    const hd = def.cantDeficiency || 0.1;
    const imperial = def.units === 'imperial' || def.speedUnit === 'mph';
    const floorStep = (kmh) => imperial ? Math.floor(kmh / 1.609344 / 5) * 5 * 1.609344 : Math.floor(kmh / 5) * 5;
    // Build an array of limit per 10 m bucket
    const B = 10, nb = Math.ceil(this.length / B) + 1;
    const lim = new Float64Array(nb).fill(def.lineMax);
    for (const e of this.elements) {
      if (!e.r) continue;
      const R = Math.abs(e.r);
      const hc = Math.min(maxCant, (this.gaugeEff * vd * vd) / (G * R));
      const v = Math.sqrt(((hc + hd) * G * R) / this.gaugeEff) * 3.6;
      const vl = Math.min(def.lineMax, floorStep(v));
      for (let b = Math.floor(e.s0 / B); b <= Math.ceil(e.s1 / B) && b < nb; b++) lim[b] = Math.min(lim[b], vl);
    }
    for (const [a, b2, v] of def.limits || []) {
      for (let b = Math.floor(a / B); b <= Math.ceil(b2 / B) && b < nb; b++) lim[b] = Math.min(lim[b], v);
    }
    this._limBase = lim;
    this._secs(lim);
  }
  /** Temporary speed restriction between s0 and s1 (pass null to lift it). */
  setTSR(tsr) {
    const B = 10, lim = Float64Array.from(this._limBase);
    if (tsr) for (let b = Math.max(0, Math.floor(tsr.s0 / B)); b <= Math.ceil(tsr.s1 / B) && b < lim.length; b++) lim[b] = Math.min(lim[b], tsr.v);
    this._secs(lim);
  }
  _secs(lim) {
    const B = 10, nb = lim.length;
    const secs = [];
    let cur = { s0: 0, s1: B, v: lim[0] };
    for (let b = 1; b < nb; b++) {
      if (Math.abs(lim[b] - cur.v) < 0.01) cur.s1 = (b + 1) * B;
      else { secs.push(cur); cur = { s0: b * B, s1: (b + 1) * B, v: lim[b] }; }
    }
    secs.push(cur);
    secs[secs.length - 1].s1 = this.length + 5000;
    this.limitSecs = secs;
  }

  limitAt(s) {
    const a = this.limitSecs;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (a[m].s0 <= s) lo = m; else hi = m - 1;
    }
    return a[lo].v;
  }

  /** Permitted speed for a train occupying [rear, front]: lowest limit under the whole train. */
  limitForTrain(front, rear) {
    let v = Infinity;
    for (const sec of this.limitSecs) {
      if (sec.s1 < rear) continue;
      if (sec.s0 > front) break;
      v = Math.min(v, sec.v);
    }
    return v;
  }

  /** Next limit change ahead of the front: {s, v}. */
  nextLimit(front, look = 4000) {
    const cur = this.limitAt(front);
    for (const sec of this.limitSecs) {
      if (sec.s0 > front && sec.s0 < front + look && sec.v !== cur) return { s: sec.s0, v: sec.v };
    }
    return null;
  }

  // ------------------------------------------------------------------ sampling
  _idx(s) {
    const f = clamp(s, 0, this.length + this.ds) / this.ds;
    let i = Math.floor(f);
    if (i >= this.n - 1) i = this.n - 2;
    return [i, f - i];
  }
  posAt(s, out = new THREE.Vector3()) {
    if (s < 0) { // extrapolate straight behind start
      const hh = this.h[0];
      return out.set(this.x[0] + Math.sin(hh) * s, this.y[0], this.z[0] - Math.cos(hh) * s);
    }
    if (s > this.length) {
      const e = this.n - 2, hh = this.h[e], d = s - e * this.ds;
      return out.set(this.x[e] + Math.sin(hh) * d, this.y[e] + this.grade[e] * d, this.z[e] - Math.cos(hh) * d);
    }
    const [i, t] = this._idx(s);
    return out.set(lerp(this.x[i], this.x[i + 1], t), lerp(this.y[i], this.y[i + 1], t), lerp(this.z[i], this.z[i + 1], t));
  }
  headingAt(s) { const [i, t] = this._idx(s); return lerp(this.h[i], this.h[i + 1], t); }
  rollAt(s) { if (s < 0 || s > this.length) return 0; const [i, t] = this._idx(s); return lerp(this.roll[i], this.roll[i + 1], t); }
  gradeAt(s) { const [i, t] = this._idx(s); return lerp(this.grade[i], this.grade[i + 1], t); }
  curvAt(s) { const [i, t] = this._idx(s); return lerp(this.k[i], this.k[i + 1], t); }
  heightAt(s) { return this.posAt(s, _v).y; }

  /**
   * Orthonormal frame at s. right/up include cant roll when bank=true.
   * Optional lateral offset moves pos along the (unbanked) right vector.
   */
  frame(s, o, bank = true, offset = 0) {
    this.posAt(s, o.pos);
    const hh = s < 0 ? this.h[0] : this.headingAt(Math.min(s, this.length));
    const gr = this.gradeAt(clamp(s, 0, this.length));
    const sh = Math.sin(hh), ch = Math.cos(hh);
    o.dir.set(sh, gr, -ch).normalize();
    o.right.set(ch, 0, sh);
    if (offset) o.pos.addScaledVector(o.right, offset);
    o.up.crossVectors(o.right, o.dir).normalize();
    const r = bank ? this.rollAt(s) : 0;
    if (r) {
      const c = Math.cos(r), sn = Math.sin(r);
      _t1.copy(o.right).multiplyScalar(c).addScaledVector(o.up, -sn);
      _t2.copy(o.up).multiplyScalar(c).addScaledVector(o.right, sn);
      o.right.copy(_t1); o.up.copy(_t2);
    }
    o.roll = r;
    return o;
  }
}

export function newFrame() {
  return { pos: new THREE.Vector3(), dir: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3(), roll: 0 };
}

const _v = new THREE.Vector3(), _t1 = new THREE.Vector3(), _t2 = new THREE.Vector3();
