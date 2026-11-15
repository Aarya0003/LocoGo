import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Noise, rng, clamp, lerp, smoothstep, makeCanvas, texFrom, pixelCanvas, tileNoise, yieldUI } from './util.js';
import { newFrame } from './track.js';
import { pbr, pbrRepeat, terrainMaterial, loadImpostor, impostorMesh, shared } from './gfx.js';
import { cityMaterials, makeArchetypes, buildCity } from './buildings.js';
import { Scenery } from './scenery.js';

/* =====================================================================
 * Spatial index over the track centreline: nearest (s, signed offset)
 * ===================================================================== */
export class TrackIndex {
  constructor(track) {
    this.t = track;
    this.cell = 60;
    this.map = new Map();
    this.step = 5;
    this.coarse = [];
    const p = new THREE.Vector3();
    for (let s = -300; s <= track.length + 300; s += this.step) {
      track.posAt(s, p);
      const k = this._key(Math.floor(p.x / this.cell), Math.floor(p.z / this.cell));
      if (!this.map.has(k)) this.map.set(k, []);
      this.map.get(k).push(s, p.x, p.z);
    }
    for (let s = -300; s <= track.length + 300; s += 80) { track.posAt(s, p); this.coarse.push(s, p.x, p.z); }
    this._p = new THREE.Vector3();
    this.out = { s: 0, off: 0, d: 0, tor: 0 };
  }
  _key(i, j) { return i * 100003 + j; }
  nearest(x, z) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let best = Infinity, bs = 0;
    for (let r = 0; r <= 3; r++) {
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        const a = this.map.get(this._key(cx + i, cz + j));
        if (!a) continue;
        for (let q = 0; q < a.length; q += 3) {
          const dx = a[q + 1] - x, dz = a[q + 2] - z, d = dx * dx + dz * dz;
          if (d < best) { best = d; bs = a[q]; }
        }
      }
      if (best < Infinity && Math.sqrt(best) < r * this.cell) break;
    }
    if (best === Infinity) {
      const a = this.coarse;
      for (let q = 0; q < a.length; q += 3) {
        const dx = a[q + 1] - x, dz = a[q + 2] - z, d = dx * dx + dz * dz;
        if (d < best) { best = d; bs = a[q]; }
      }
      let b2 = Infinity, s2 = bs;
      for (let s = bs - 80; s <= bs + 80; s += 5) {
        this.t.posAt(s, this._p);
        const dx = this._p.x - x, dz = this._p.z - z, d = dx * dx + dz * dz;
        if (d < b2) { b2 = d; s2 = s; }
      }
      bs = s2;
    }
    const t = this.t, P = t.posAt(bs, this._p);
    const h = t.headingAt(clamp(bs, 0, t.length));
    const dx = x - P.x, dz = z - P.z;
    const along = dx * Math.sin(h) - dz * Math.cos(h);
    const s = bs + clamp(along, -this.step, this.step);
    t.posAt(s, this._p);
    const h2 = t.headingAt(clamp(s, 0, t.length));
    const ex = x - this._p.x, ez = z - this._p.z;
    this.out.s = s; this.out.off = ex * Math.cos(h2) + ez * Math.sin(h2); this.out.d = Math.sqrt(ex * ex + ez * ez); this.out.tor = this._p.y;
    return this.out;
  }
}

/* =====================================================================
 * Environments. layers = 4 photo-texture sets blended per vertex;
 * splat() returns [w0,w1,w2,w3, tintR,tintG,tintB].
 * ===================================================================== */
function makeEnv(route, noise, track) {
  const st = route.stations;
  const townF = (s) => { let f = 0; for (const x of st) f = Math.max(f, 1 - smoothstep(250, 700, Math.abs(s - x.s + 100))); return f; };
  const W = (a, b, c, d, t = [1, 1, 1]) => [a, b, c, d, t[0], t[1], t[2]];
  const n2 = (x, z, k) => noise.fbm(x / k, z / k, 3);
  const viaGround = (h) => ({ via: h });
  switch (route.env) {
    case 'mumbai': return {
      tints: [[1, 0.95, 0.88], [0.8, 0.95, 0.6], [1, 1, 1], [1, 1, 1]], layers: ['dirt', 'grass', 'platform', 'beach'], scales: [14, 18, 6, 9],
      band: [-10.5, 17], margin: 1500,
      h(s, off, x, z, tor) {
        let y = tor - 0.95;
        if (off < -10.5 || off > 17) y += 0.35 * n2(x, z, 70) * smoothstep(10, 40, Math.abs(off));
        if (s < 3600 && off < -300) y = lerp(y, -3.5, smoothstep(-300, -380, off) * (1 - smoothstep(3000, 3600, s)));
        return y;
      },
      splat(s, off, x, z, y, tor) {
        const n = n2(x, z, 40);
        if (y < 1.2) return W(0, 0, 0, 1);
        const near = Math.abs(off) < 22 ? 1 : 0;
        return W(0.6 + near, clamp(n * 2, 0, 1) * (1 - near), 0.5 + near * 0.6, 0, near ? [0.62, 0.6, 0.58] : [1, 0.97, 0.92]);
      },
      trees: [['island_tree_01', 1500, 1.5, 2.3], ['jacaranda_tree', 380, 0.42, 0.62]], palms: 1200,
    };
    case 'delhi': return {
      tints: [[1.05, 0.95, 0.85], [0.8, 0.92, 0.6], [1, 1, 1], [1, 1, 1]], layers: ['dirt', 'grass', 'sand', 'platform'], scales: [14, 18, 10, 6],
      band: [-6, 10], margin: 1500, viaduct: { xl: -3.4, xr: 7.9, depth: 2.2, height: 11, pier: 32, mat: 'concrete', barrier: 1.3 },
      h(s, off, x, z, tor) { return tor - 11 + 0.3 * n2(x, z, 80); },
      splat(s, off, x, z) { const n = n2(x, z, 45); return W(1, clamp(n * 2.5, 0, 1), clamp(-n * 2, 0, 1) * 0.8, 0.3, [1.02, 0.95, 0.86]); },
      trees: [['jacaranda_tree', 650, 0.4, 0.6, [0.75, 0.95, 0.65]], ['island_tree_01', 1200, 1.3, 2.0], ['tree_small_02', 500, 1.8, 2.4]],
    };
    case 'london': return {
      tints: [[0.68, 0.92, 0.5], [1, 1, 1], [1, 1, 1], [1, 1, 1]], layers: ['grass', 'forest', 'dirt', 'platform'], scales: [16, 10, 14, 6],
      band: [-9, 9], margin: 1500,
      viaduct: { xl: -6.2, xr: 6.2, depth: 0, height: 6.5, pier: 0, mat: 'brick', barrier: 1.1, until: 2400 },
      h(s, off, x, z, tor) {
        const v = 1 - smoothstep(2300, 2700, s);
        return tor - 0.9 - 6.5 * v + 0.3 * n2(x, z, 70) * smoothstep(9, 30, Math.abs(off));
      },
      splat(s, off, x, z) {
        const n = n2(x, z, 30);
        const near = Math.abs(off) < 14;
        return W(near ? 0.3 : 1, clamp(n * 2, 0, 1) * 0.6, near ? 1 : 0.2, near ? 0.6 : 0.15, near ? [0.7, 0.68, 0.65] : [0.92, 1, 0.9]);
      },
      trees: [['tree_small_02', 2400, 2.6, 3.6], ['jacaranda_tree', 300, 0.5, 0.7, [0.7, 1, 0.7]]],
    };
    case 'tokyo': return {
      tints: [[0.68, 0.92, 0.5], [1, 1, 1], [1, 1, 1], [1, 1, 1]], layers: ['grass', 'dirt', 'platform', 'forest'], scales: [18, 14, 6, 10],
      band: [-4, 8.2], margin: 1700, viaduct: { xl: -3.7, xr: 8.0, depth: 1.85, height: 9.5, pier: 30, mat: 'concrete', barrier: 2.1 },
      h(s, off, x, z, tor) {
        let y = tor - 9.5 + 0.2 * n2(x, z, 90);
        y -= 6 * (1 - smoothstep(90, 150, Math.abs(s - 15000)));
        return y;
      },
      splat(s, off, x, z) { const n = n2(x, z, 50); const river = Math.abs(s - 15000) < 160; return W(river ? 1 : clamp(n * 2, 0, 1), 0.3, river ? 0 : 1, 0.1); },
      river: { s: 15000 },
      trees: [['tree_small_02', 900, 1.6, 2.6], ['jacaranda_tree', 200, 0.35, 0.5, [0.8, 1, 0.7]]],
    };
    case 'rhine': return {
      tints: [[0.68, 0.92, 0.5], [1, 1, 1], [1, 1, 1], [1, 1, 1]], layers: ['grass', 'forest', 'rock', 'dirt'], scales: [16, 10, 20, 12],
      band: [-7.8, 3.9], margin: 1700, waterOff: [28, 460],
      h(s, off, x, z, tor) {
        const base = tor - 0.85, wy = tor - 5.0;
        if (off >= -7.8 && off <= 3.9) return base;
        if (off > 3.9) {
          if (off < 10) return lerp(base, tor - 1.6, smoothstep(3.9, 10, off));
          if (off < 20) return tor - 1.6;
          if (off < 40) return lerp(tor - 1.6, wy - 1.0, smoothstep(20, 40, off));
          if (off < 440) return wy - 4 + 1.5 * noise.n2(x / 60, z / 60);
          const d = off - 440;
          return wy - 4 + Math.min(smoothstep(0, 40, d) * 5 + Math.max(0, d - 40) * 0.42, 210) + 22 * noise.fbm(x / 400, z / 400, 4) * smoothstep(40, 300, d);
        }
        const tf = townF(s), d = -off - 7.8, flat = 10 + 95 * tf;
        let y = base + 0.3 * smoothstep(0, 5, d);
        if (d > flat) { const dd = d - flat; y += Math.min(dd * 0.56, 230) + 25 * noise.fbm(x / 350, z / 350, 4) * smoothstep(0, 150, dd); }
        return y + 0.5 * noise.n2(x / 20, z / 20) * smoothstep(5, 20, d);
      },
      splat(s, off, x, z, y, tor, slope) {
        const rel = y - tor, n = n2(x, z, 40);
        if (off > 20 && off < 445 && rel < -3) return W(0, 0, 1, 0.4);
        if (slope < 0.72) return W(0.1, 0.1, 1, 0.2);
        if (rel > 8 && rel < 110 && off < 0) return W(0.7, 0.55, 0.12, 0.18 + clamp(n, 0, 0.3));
        if (rel > 100 || (off > 470 && rel > 10)) return W(0.2, 1, 0.15, 0);
        return W(1, clamp(n, 0, 0.5), 0, clamp(-n, 0, 0.5));
      },
      vineyards: true,
      trees: [['fir_tree_01', 7000, 0.55, 1.05], ['tree_small_02', 6000, 2.2, 3.6], ['shrub_02', 1200, 0.5, 0.9]],
      forest: { off: [-1300, -25], far: [460, 1600], bareBand: [8, 105] },
    };
    case 'swiss': return {
      tints: [[0.68, 0.92, 0.5], [1, 1, 1], [1, 1, 1], [1, 1, 1]], layers: ['grass', 'rock', 'snow', 'forest'], scales: [16, 22, 18, 10],
      band: [-7.8, 4.2], margin: 2600, waterOff: [12, 40],
      h(s, off, x, z, tor) {
        const base = tor - 0.85;
        if (off >= -7.8 && off <= 4.2) return base;
        if (off > 4.2 && off < 45) { // river Reuss
          if (off < 12) return lerp(base, tor - 6, smoothstep(4.2, 12, off));
          if (off < 40) return tor - 9;
          return lerp(tor - 9, tor - 3, smoothstep(40, 45, off));
        }
        const d = off > 0 ? off - 45 : -off - 7.8;
        const ridge = 1 + 0.5 * noise.fbm(x / 1500, z / 1500, 2);
        let y = base + (off > 0 ? 6 : 0) + Math.min(Math.pow(Math.max(0, d), 1.18) * 0.62 * ridge, 1700);
        y += 60 * noise.fbm(x / 600, z / 600, 5) * smoothstep(20, 400, d) + 4 * noise.n2(x / 30, z / 30) * smoothstep(10, 60, d);
        return y;
      },
      splat(s, off, x, z, y, tor, slope) {
        const rel = y - tor, n = n2(x, z, 60);
        const snow = smoothstep(780 + n * 220, 900 + n * 220, rel);
        if (snow > 0.05) return W(0, slope < 0.6 ? 1 - snow : 0.2, snow, 0);
        if (slope < 0.62) return W(0.05, 1, 0, 0.1);
        if (rel > 70 && rel < 650) return W(0.25, 0.1, 0, 1);
        return W(1, clamp(-n, 0, 0.4), 0, clamp(n, 0, 0.6));
      },
      trees: [['fir_tree_01', 14000, 0.5, 1.1]],
      forest: { off: [-1500, -18], far: [50, 1500], relBand: [40, 700] },
    };
    case 'paris': return {
      tints: [[0.68, 0.92, 0.5], [1, 1, 1], [1, 1, 1], [1, 1, 1]], layers: ['grass', 'dirt', 'forest', 'rock'], scales: [16, 12, 10, 20],
      band: [-7.8, 7.8], margin: 2000,
      h(s, off, x, z, tor) {
        const base = tor - 0.9;
        const nat = tor - 1 + 18 * noise.fbm(x / 1400, z / 1400, 4) + 3 * noise.fbm(x / 200, z / 200, 3);
        const b = smoothstep(11, 60, Math.abs(off)) * smoothstep(1500, 3500, s);
        return lerp(base + 0.25 * noise.fbm(x / 70, z / 70, 2) * smoothstep(9, 30, Math.abs(off)), nat, b);
      },
      splat(s, off, x, z, y, tor, slope) {
        const n = n2(x, z, 160), city = 1 - smoothstep(2500, 3500, s);
        if (slope < 0.75) return W(0.2, 0.2, 0, 1);
        // field patchwork: wheat (dirt tinted gold), pasture, ploughed
        const f = noise.n2(Math.floor(x / 180) * 7.3, Math.floor(z / 140) * 3.1);
        if (city > 0.5) return W(0.6, 0.6, 0, 0, [0.8, 0.8, 0.78]);
        if (f > 0.25) return W(1, 0.15, 0, 0, [1.7, 1.18, 0.72]);   // ripe wheat
        if (f < -0.25) return W(0, 1, 0, 0, [0.82, 0.74, 0.66]);
        return W(1, clamp(n, 0, 0.4), clamp(-n, 0, 0.6), 0);
      },
      trees: [['tree_small_02', 5000, 2.4, 3.8], ['fir_tree_01', 900, 0.5, 0.9], ['shrub_02', 1500, 0.6, 1.0]],
      forest: { off: [-1800, -40], far: [40, 1800], patches: true },
    };
    case 'konkan': return {
      tints: [[0.72, 0.95, 0.5], [1, 1, 1], [1.15, 0.8, 0.6], [1, 1, 1]], layers: ['grass', 'forest', 'dirt', 'beach'], scales: [16, 10, 14, 9],
      band: [-7.8, 8.6], margin: 2200, sea: true, palms: true,
      h(s, off, x, z, tor) {
        const base = tor - 0.9;
        if (off >= -7.8 && off <= 8.6) return base;
        if (off > 8.6) { // seaward side: down to the beach, then under the water
          const d = off - 8.6;
          const shore = lerp(base, 1.7, smoothstep(10, 150, d)) + 1.2 * noise.fbm(x / 90, z / 90, 3) * smoothstep(5, 60, d) * (1 - smoothstep(120, 220, d));
          return lerp(shore, -4, smoothstep(170, 330, d));
        }
        const d = -off - 7.8, flat = 19 + 80 * townF(s);   // the coast road runs on the flat strip
        let y = base + 0.3 * smoothstep(0, 5, d);
        if (d > flat) { const dd = d - flat; y += Math.min(dd * 0.33, 160) * (0.6 + 0.4 * noise.fbm(x / 500, z / 500, 2)) + 18 * noise.fbm(x / 300, z / 300, 4) * smoothstep(0, 150, dd); }
        return y + 0.4 * noise.n2(x / 20, z / 20) * smoothstep(19, 32, d);
      },
      splat(s, off, x, z, y, tor, slope) {
        const n = n2(x, z, 40);
        if (y < 2.6) return W(0, 0, 0, 1);
        if (slope < 0.75) return W(0.1, 0.2, 1, 0, [0.95, 0.6, 0.45]);   // red laterite cuttings
        if (y - tor > 12) return W(0.5, 1, 0.1, 0);
        return W(1, clamp(n, 0, 0.5), clamp(-n, 0, 0.45), 0);
      },
      trees: [['island_tree_01', 5200, 1.5, 2.4], ['jacaranda_tree', 700, 0.42, 0.62, [0.7, 1, 0.6]], ['tree_small_02', 2600, 2.0, 3.2, [0.8, 1, 0.75]]],
      forest: { off: [-1500, -22], far: [20, 160] },
    };
    case 'himalaya': {
      // A valley side: uphill to the left of the line, downhill to the right. The line winds so tightly that
      // "left of the nearest track point" means nothing a hundred metres out (the nearest point jumps from bend
      // to bend), so the far slope is measured from a smoothed centre line instead: the zigzag averaged over
      // +-400 m, which bends gently enough to have a well-defined side everywhere on the map. Its signed distance
      // is precomputed on a 40 m grid and read back bilinearly, so the far ground is a continuous function of
      // world position. The near-track shaping (cutting, embankment, station towns) fades into it by 130 m,
      // inside the range where the nearest track point is found exactly.
      const L = track.length, V = new THREE.Vector3(), margin = 2600;
      const n = Math.round((L + 600) / 10) + 1, px = new Float64Array(n), pz = new Float64Array(n);
      for (let i = 0; i < n; i++) { track.posAt(-300 + i * 10, V); px[i] = V.x; pz[i] = V.z; }
      const sx = new Float64Array(n + 1), sz = new Float64Array(n + 1);
      for (let i = 0; i < n; i++) { sx[i + 1] = sx[i] + px[i]; sz[i + 1] = sz[i] + pz[i]; }
      const pts = [];
      for (let i = 0; i < n; i += 4) { const a = Math.max(0, i - 40), b = Math.min(n, i + 41); pts.push([(sx[b] - sx[a]) / (b - a), (sz[b] - sz[a]) / (b - a)]); }
      const ext = (p, q) => { const dx = p[0] - q[0], dz = p[1] - q[1], l = Math.hypot(dx, dz) || 1; return [p[0] + (dx / l) * 6000, p[1] + (dz / l) * 6000]; };
      pts.unshift(ext(pts[0], pts[Math.min(6, pts.length - 1)]));
      pts.push(ext(pts[pts.length - 1], pts[Math.max(0, pts.length - 7)]));
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < n; i += 5) { x0 = Math.min(x0, px[i]); x1 = Math.max(x1, px[i]); z0 = Math.min(z0, pz[i]); z1 = Math.max(z1, pz[i]); }
      const G = 40, gx0 = x0 - margin - 400, gz0 = z0 - margin - 400;
      const gnx = Math.ceil((x1 - x0 + 2 * margin + 800) / G) + 1, gnz = Math.ceil((z1 - z0 + 2 * margin + 800) / G) + 1;
      const field = new Float32Array(gnx * gnz);
      for (let i = 0; i < gnx; i++) for (let j = 0; j < gnz; j++) {
        const x = gx0 + i * G, z = gz0 + j * G;
        let best = Infinity, side = 0;
        for (let k = 0; k < pts.length - 1; k++) {
          const ax = pts[k][0], az = pts[k][1], bx = pts[k + 1][0] - ax, bz = pts[k + 1][1] - az, ll = bx * bx + bz * bz || 1;
          const u = clamp(((x - ax) * bx + (z - az) * bz) / ll, 0, 1), ex = x - ax - bx * u, ez = z - az - bz * u, d2 = ex * ex + ez * ez;
          if (d2 < best) { best = d2; side = ex * -bz + ez * bx; }                 // right-hand side of the direction of travel is +
        }
        field[i * gnz + j] = (side < 0 ? -1 : 1) * Math.sqrt(best);
      }
      const sideAt = (x, z) => {
        const fx = clamp((x - gx0) / G, 0, gnx - 1.001), fz = clamp((z - gz0) / G, 0, gnz - 1.001);
        const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = i * gnz + j;
        return (field[k] * (1 - u) + field[k + gnz] * u) * (1 - v) + (field[k + 1] * (1 - u) + field[k + gnz + 1] * u) * v;
      };
      const P0 = track.posAt(0, new THREE.Vector3()), P1 = track.posAt(L, new THREE.Vector3());
      const cl = Math.hypot(P1.x - P0.x, P1.z - P0.z) || 1, cx = (P1.x - P0.x) / cl, cz = (P1.z - P0.z) / cl;
      const chordBase = (x, z) => track.heightAt(clamp(((x - P0.x) * cx + (z - P0.z) * cz) / cl, 0, 1) * L) - 0.55;
      const up = (d, x, z) => Math.min(Math.pow(Math.max(0, d), 1.08) * 0.55 * (1 + 0.4 * noise.fbm(x / 900, z / 900, 2)), 900);
      const down = (d, x, z) => Math.min(Math.pow(Math.max(0, d), 1.05) * 0.5 * (1 + 0.4 * noise.fbm(x / 1100 + 7, z / 1100, 2)), 700);
      return {
      tints: [[0.6, 0.9, 0.45], [1, 1, 1], [1, 1, 1], [1, 0.95, 0.9]], layers: ['grass', 'rock', 'forest', 'dirt'], scales: [16, 22, 10, 12],
      band: [-8, 16], margin, bed: 0.55, tea: true, peaks: true, sideG: { cx, cz },
      h(s, off, x, z, tor) {
        const base = tor - 0.55, tf = townF(s), left = -8 - 10 * tf, right = 16 + 30 * tf;
        if (off >= left && off <= right) return base;
        const ad = Math.abs(off), w = smoothstep(50, 140, ad);
        let near = 0, far = 0;
        if (w < 1) {
          const k = 1 - 0.6 * tf * (1 - smoothstep(30, 90, ad));
          if (off < left) { const d = left - off; near = base + Math.min(1.6, d * 0.9) + up(d - 2, x, z) * k + 2 * noise.n2(x / 25, z / 25) * smoothstep(8, 40, d); }
          else { const d = off - right; near = base - down(d, x, z) * k + 1.5 * noise.n2(x / 25, z / 25) * smoothstep(8, 40, d); }
        }
        if (w > 0) { const g = sideAt(x, z); far = chordBase(x, z) + (g < 0 ? up(-g, x, z) : -down(g, x, z)); }
        return lerp(near, far, w) + 30 * noise.fbm(x / 450, z / 450, 4) * smoothstep(50, 140, ad);
      },
      splat(s, off, x, z, y, tor, slope) {
        const rel = y - tor, n = n2(x, z, 50);
        if (slope < 0.6) return W(0.1, 1, 0, 0.1);
        if (off > -3.2 && off < 9.4) return W(0.3, 0, 0, 1, [0.8, 0.75, 0.7]);
        if (Math.abs(rel) > 25) return W(0.45, 0.05, 1, 0);
        return W(1, 0, clamp(n, 0, 0.6), clamp(-n, 0, 0.4));
      },
      trees: [['fir_tree_01', 12000, 0.5, 1.0], ['tree_small_02', 2500, 1.6, 2.6, [0.75, 1, 0.7]], ['shrub_02', 1500, 0.5, 0.9]],
      forest: { off: [-1400, -14], far: [16, 1500] },
      };
    }
    case 'arizona': default: return {
      layers: ['sand', 'dirt', 'rock', 'grass'], scales: [12, 14, 20, 16], tints: [[1.05, 0.92, 0.82], [1.1, 0.9, 0.75], [1.05, 0.85, 0.75], [0.95, 0.9, 0.62]],
      band: [-7.4, 4.0], margin: 3800,
      h(s, off, x, z, tor) {
        const base = tor - 0.9;
        const nat = tor - 1 + 30 * noise.fbm(x / 1100, z / 1100, 4) + 8 * noise.fbm(x / 160, z / 160, 3) + 2 * noise.n2(x / 25, z / 25);
        const lo = off < 0 ? 7.4 : 4.0;
        return lerp(base, nat, smoothstep(lo + 3, lo + 45, Math.abs(off)));
      },
      splat(s, off, x, z, y, tor, slope) {
        const n = n2(x, z, 60), m = n2(x + 900, z, 400);
        if (slope < 0.8) return W(0.1, 0.1, 1, 0);
        if (Math.abs(off) < 9) return W(0.3, 1, 0.2, 0, [0.85, 0.8, 0.75]);
        return W(1, clamp(m * 2, 0, 1), 0, clamp(n * 2.2, 0, 1));
      },
      trees: [['shrub_02', 6000, 0.45, 0.9, [0.55, 0.65, 0.5]], ['fir_tree_01', 1800, 0.45, 0.8], ['shrub_01', 2000, 1.0, 1.6, [0.8, 0.8, 0.6]]],
      desertTrees: true,
    };
  }
}

/* =====================================================================
 * Procedural textures that have no photo source
 * ===================================================================== */
function railTexture() {
  const [c, x] = makeCanvas(64, 4);
  x.fillStyle = '#5a4436'; x.fillRect(0, 0, 64, 4);
  x.fillStyle = '#7d756c'; x.fillRect(26, 0, 12, 4);
  x.fillStyle = '#d4d2cd'; x.fillRect(29, 0, 6, 4);
  return texFrom(c, { repeat: true });
}
function snowSet(noise) {
  const map = texFrom(pixelCanvas(256, 256, (x, y) => { const v = 238 + tileNoise(noise, x, y, 256, 256, 0.05, 4) * 22; return [v - 4, v, v + 6]; }), { repeat: true });
  return { map, normalMap: null };
}
function facadeTextures(env, seed) {
  const W = 1024, H = 1024; // 4 bays x 4 floors
  const [c, x] = makeCanvas(W, H);
  const [ec, ex] = makeCanvas(W, H);
  const [rc, rx] = makeCanvas(W, H);
  const r = rng(seed);
  ex.fillStyle = '#000'; ex.fillRect(0, 0, W, H);
  rx.fillStyle = '#e6e6e6'; rx.fillRect(0, 0, W, H);
  const bw = W / 4, fh = H / 4;
  const glass = (X, Y, w, h, lit, frame = '#3a3c3e') => {
    const g = x.createLinearGradient(X, Y, X + w, Y + h);
    g.addColorStop(0, '#5d6a77'); g.addColorStop(0.5, '#28313b'); g.addColorStop(1, '#3d4752');
    x.fillStyle = g; x.fillRect(X, Y, w, h);
    x.strokeStyle = frame; x.lineWidth = 4; x.strokeRect(X, Y, w, h);
    rx.fillStyle = '#141414'; rx.fillRect(X, Y, w, h);
    if (lit) { ex.fillStyle = r() < 0.7 ? '#ffcf8a' : '#d8ecff'; ex.fillRect(X + 3, Y + 3, w - 6, h - 6); }
  };
  if (env === 'mumbai' || env === 'delhi') {
    x.fillStyle = env === 'delhi' ? '#d9c6a4' : '#d9d4c8'; x.fillRect(0, 0, W, H);
    for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) {
      const X = bx * bw, Y = by * fh;
      x.fillStyle = 'rgba(0,0,0,0.08)'; x.fillRect(X, Y + fh - 30, bw, 22);
      const ww = bw * 0.52, wh = fh * 0.42;
      glass(X + (bw - ww) / 2, Y + fh * 0.22, ww, wh, r() < 0.45);
      x.fillStyle = '#7d827d'; for (let i = 1; i < 5; i++) x.fillRect(X + (bw - ww) / 2, Y + fh * 0.22 + (wh * i) / 5, ww, 3);
      if (r() < 0.35) { x.fillStyle = ['#d6a640', '#4a7fb5', '#b33a3a', '#e0e0e0', '#3a8a4a'][Math.floor(r() * 5)]; x.fillRect(X + bw * 0.15, Y + fh - 46, bw * 0.7, 18); }
      if (r() < 0.3) { x.fillStyle = '#8a8f93'; x.fillRect(X + bw * 0.78, Y + fh * 0.3, bw * 0.16, fh * 0.16); }
      if (r() < 0.25) { x.fillStyle = '#5b5a52'; x.fillRect(X + bw * 0.86, Y + 6, 8, fh - 10); }
    }
    for (let i = 0; i < 160; i++) { x.fillStyle = `rgba(45,40,35,${0.05 + r() * 0.14})`; x.fillRect(r() * W, r() * H, 3 + r() * 14, 40 + r() * 260); }
  } else if (env === 'tokyo') {
    x.fillStyle = '#e1e0dc'; x.fillRect(0, 0, W, H);
    for (let by = 0; by < 4; by++) {
      const Y = by * fh;
      for (let bx = 0; bx < 8; bx++) glass(bx * (W / 8) + 6, Y + fh * 0.2, W / 8 - 12, fh * 0.52, r() < 0.5, '#9aa0a6');
      x.fillStyle = '#cfcdc8'; x.fillRect(0, Y + fh - 10, W, 10);
    }
  } else if (env === 'london') {
    x.fillStyle = '#8a4b38'; x.fillRect(0, 0, W, H);
    for (let yy = 0; yy < H; yy += 9) for (let xx = (yy / 9) % 2 ? 0 : 14; xx < W; xx += 28) { x.fillStyle = `rgba(${120 + r() * 50},${55 + r() * 25},${40 + r() * 15},0.55)`; x.fillRect(xx, yy, 26, 7); }
    for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) {
      const X = bx * bw, Y = by * fh, ww = bw * 0.38, wh = fh * 0.55;
      x.fillStyle = '#efeae0'; x.fillRect(X + (bw - ww) / 2 - 8, Y + fh * 0.18 - 8, ww + 16, wh + 16);
      glass(X + (bw - ww) / 2, Y + fh * 0.18, ww, wh, r() < 0.4, '#f2f0ea');
      x.fillStyle = '#f2f0ea'; x.fillRect(X + (bw - ww) / 2, Y + fh * 0.18 + wh / 2, ww, 6);
    }
  } else if (env === 'rhine' || env === 'swiss' || env === 'paris') {
    x.fillStyle = env === 'paris' ? '#e2d6bd' : env === 'swiss' ? '#efe8da' : '#ebe4d6'; x.fillRect(0, 0, W, H);
    if (env === 'paris') for (let yy = 0; yy < H; yy += 64) { x.fillStyle = 'rgba(120,100,70,0.18)'; x.fillRect(0, yy, W, 3); }
    for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) {
      const X = bx * bw, Y = by * fh, ww = bw * 0.36, wh = fh * (env === 'paris' ? 0.62 : 0.5);
      if (env !== 'paris') { x.fillStyle = env === 'swiss' ? '#7a4b2a' : '#5b3b2a'; x.fillRect(X + (bw - ww) / 2 - 24, Y + fh * 0.22, 20, wh); x.fillRect(X + (bw + ww) / 2 + 4, Y + fh * 0.22, 20, wh); }
      else { x.fillStyle = '#2b2b2b'; x.fillRect(X + (bw - ww) / 2 - 4, Y + fh * 0.22 + wh * 0.75, ww + 8, 6); }
      x.fillStyle = '#f7f7f5'; x.fillRect(X + (bw - ww) / 2 - 6, Y + fh * 0.22 - 6, ww + 12, wh + 12);
      glass(X + (bw - ww) / 2, Y + fh * 0.22, ww, wh, r() < 0.3, '#f7f7f5');
      x.fillStyle = '#f7f7f5'; x.fillRect(X + bw / 2 - 3, Y + fh * 0.22, 6, wh);
    }
  } else {
    x.fillStyle = '#9ea2a4'; x.fillRect(0, 0, W, H);
    for (let i = 0; i < W; i += 20) { x.fillStyle = 'rgba(0,0,0,0.14)'; x.fillRect(i, 0, 8, H); }
    x.fillStyle = 'rgba(110,60,30,0.25)'; x.fillRect(0, H * 0.85, W, H * 0.15);
    rx.fillStyle = '#7a7a7a'; rx.fillRect(0, 0, W, H);
  }
  const roof = { tokyo: '#8a8c8e', mumbai: '#6d6760', delhi: '#8c7d68', london: '#4a4d52' }[env] || '#55595c';
  for (const [X, Y] of [[0, 0], [0, H - 24]]) { x.fillStyle = roof; x.fillRect(X, Y, 24, 24); ex.fillStyle = '#000'; ex.fillRect(X, Y, 24, 24); rx.fillStyle = '#e0e0e0'; rx.fillRect(X, Y, 24, 24); }
  return { map: texFrom(c, { repeat: true }), emissiveMap: texFrom(ec, { repeat: true }), roughnessMap: texFrom(rc, { srgb: false, repeat: true }) };
}
function vineyardTexture() {
  const [c, x] = makeCanvas(256, 256);
  x.fillStyle = '#6b5a3c'; x.fillRect(0, 0, 256, 256);
  const r = rng(3);
  for (let i = 0; i < 256; i += 32) for (let j = 0; j < 256; j += 4) { x.fillStyle = `rgb(${50 + r() * 20},${78 + r() * 30},${30 + r() * 10})`; x.fillRect(i + 3 + r() * 3, j, 14 + r() * 6, 4); }
  return texFrom(c, { repeat: true });
}
function tuftTexture() {
  const [c, x] = makeCanvas(256, 256), r = rng(19);
  x.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) {
    const x0 = 128 + (r() - 0.5) * 170, h = 70 + r() * 175, lean = (r() - 0.5) * 110, w = 2.2 + r() * 2.6;
    const g = x.createLinearGradient(0, 256, 0, 256 - h);
    const dry = r() < 0.25;
    g.addColorStop(0, dry ? '#8f8c50' : '#6f8444'); g.addColorStop(0.6, dry ? '#b4ac70' : '#93a85a'); g.addColorStop(1, dry ? '#d6cc92' : '#b9c878');
    x.fillStyle = g;
    x.beginPath();
    x.moveTo(x0 - w, 256); x.quadraticCurveTo(x0 + lean * 0.25, 256 - h * 0.6, x0 + lean, 256 - h);
    x.quadraticCurveTo(x0 + lean * 0.25 + w, 256 - h * 0.55, x0 + w, 256);
    x.closePath(); x.fill();
    if (r() < 0.12) { x.fillStyle = '#d8c98a'; x.beginPath(); x.ellipse(x0 + lean, 256 - h, 3, 8, lean / 150, 0, 7); x.fill(); }
  }
  const t = texFrom(c, { aniso: 2 });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}
function waterNormal(noise) {
  const N = 256;
  const hgt = (x, y) => tileNoise(noise, x, y, N, N, 0.08, 3) + 0.5 * tileNoise(noise, x * 2, y * 2, N, N, 0.08, 2);
  const c = pixelCanvas(N, N, (x, y) => {
    const dx = hgt((x + 1) % N, y) - hgt((x + N - 1) % N, y), dy = hgt(x, (y + 1) % N) - hgt(x, (y + N - 1) % N);
    const nx = -dx * 2.5, ny = -dy * 2.5, l = Math.hypot(nx, ny, 1);
    return [((nx / l) * 0.5 + 0.5) * 255, ((ny / l) * 0.5 + 0.5) * 255, ((1 / l) * 0.5 + 0.5) * 255];
  });
  return texFrom(c, { srgb: false, repeat: true });
}

/* =====================================================================
 * Building material: per-instance UV scaling so windows keep real size,
 * glossy glass from roughness map, plaster/brick micro-normals.
 * ===================================================================== */
function buildingMaterial(tex, detail, tileW = 12, tileH = 12.8) {
  const m = new THREE.MeshStandardMaterial({ map: tex.map, emissiveMap: tex.emissiveMap, roughnessMap: tex.roughnessMap, normalMap: detail?.normalMap || null, normalScale: new THREE.Vector2(0.8, 0.8), emissive: 0xffffff, emissiveIntensity: 0, roughness: 1, metalness: 0.0, envMapIntensity: 1.0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
      #ifdef USE_INSTANCING
        vec3 isc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
      #else
        vec3 isc = vec3(1.0);
      #endif
      vec3 an = abs(normal);
      vec2 wuv = an.x > 0.5 ? vec2(uv.x * isc.z, uv.y * isc.y) : vec2(uv.x * isc.x, uv.y * isc.y);
      vec2 tuv = wuv / vec2(${tileW.toFixed(2)}, ${tileH.toFixed(2)});
      if (an.y > 0.5) tuv = vec2(0.01, 0.01);
      #ifdef USE_MAP
        vMapUv = tuv;
      #endif
      #ifdef USE_EMISSIVEMAP
        vEmissiveMapUv = tuv;
      #endif
      #ifdef USE_ROUGHNESSMAP
        vRoughnessMapUv = tuv;
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv = (an.y > 0.5 ? (instanceMatrix * vec4(position,1.0)).xz : wuv) / 3.0;
      #endif
    `);
  };
  return m;
}

/* =====================================================================
 * Ribbon extrusion along the track
 * ===================================================================== */
function ribbon(track, s0, s1, step, shape, o = {}) {
  const f = newFrame();
  const pos = [], uv = [], idx = [];
  const M = shape.length;
  const lens = [0];
  for (let i = 1; i < M; i++) lens.push(lens[i - 1] + Math.hypot(shape[i][0] - shape[i - 1][0], shape[i][1] - shape[i - 1][1]));
  const tot = lens[M - 1] || 1;
  const N = Math.max(1, Math.ceil((s1 - s0) / step));
  for (let j = 0; j <= N; j++) {
    const s = s0 + ((s1 - s0) * j) / N;
    track.frame(s, f, !!o.bank, o.offset || 0);
    const up = o.bank ? f.up : _UP;
    const hh = track.headingAt(clamp(s, 0, track.length));
    const right = o.bank ? f.right : _R.set(Math.cos(hh), 0, Math.sin(hh));
    const yAdd = o.yFn ? o.yFn(s) : 0;
    for (let i = 0; i < M; i++) {
      const [x, y] = shape[i];
      pos.push(f.pos.x + right.x * x + up.x * y, f.pos.y + right.y * x + up.y * y + yAdd, f.pos.z + right.z * x + up.z * y);
      uv.push(o.uAcross ? lens[i] / tot : lens[i] / (o.vScale || 1), s / (o.uScale || 1));
    }
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < M - 1; i++) { const a = j * M + i, b = a + 1, c = a + M, d = c + 1; idx.push(a, b, c, b, d, c); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const _UP = new THREE.Vector3(0, 1, 0), _R = new THREE.Vector3();
const std = (o) => new THREE.MeshStandardMaterial(o);

/* =====================================================================
 * World
 * ===================================================================== */
export class World {
  constructor({ scene, track, route, quality, progress, trainLen }) {
    this.scene = scene; this.track = track; this.route = route; this.q = quality; this.progress = progress || (() => {});
    this.noise = new Noise(route.id.length * 977 + 13);
    this.env = makeEnv(route, this.noise, track);
    this.index = new TrackIndex(track);
    this.group = new THREE.Group();
    scene.add(this.group);
    this.chunks = []; this.nightMats = []; this.waterMats = []; this.pools = [];
    this.trainLen = trainLen;
  }
  groundAt(x, z) { const n = this.index.nearest(x, z); return this.env.h(n.s, n.off, x, z, n.tor); }

  async build() {
    this.progress('Loading photo-scanned materials', 0.01);
    const names = ['ballast', 'concrete', 'platform', 'asphalt', 'rust', 'metal', 'plaster', 'brick', 'sandstone'];
    const sets = await Promise.all(names.map((n) => pbr(n)));
    this.tex = Object.fromEntries(names.map((n, i) => [n, sets[i]]));
    this.layers = await Promise.all(this.env.layers.map((n) => (n === 'snow' ? snowSet(this.noise) : pbr(n))));
    const steps = [
      ['Sculpting terrain', () => this.buildTerrain()],
      ['Laying ballast & rails', () => this.buildTrackBed()],
      ['Erecting overhead line', () => this.buildCatenary()],
      ['Building stations', () => this.buildStations()],
      ['Building the city', () => this.buildScenery()],
      ['Planting trees', () => this.buildTrees()],
      ['Growing grass', () => this.buildGrass()],
      ['Starting traffic', () => this.buildTraffic()],
      ['Adding water & signs', () => { this.buildWater(); this.buildSigns(); }],
    ];
    for (let i = 0; i < steps.length; i++) {
      this.progress(steps[i][0], 0.05 + (i / steps.length) * 0.95);
      await yieldUI();
      await steps[i][1]();
    }
  }
  /** Call once everything (including signals) has been added to the world group. */
  finalizeScenery(maxDist = Infinity) {
    this.scenery = new Scenery(this.group, { maxDist });
    this.scenery.finalize();
  }

  /* ------------------------------------------------------------------ terrain */
  async buildTerrain() {
    const t = this.track, env = this.env;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const p = new THREE.Vector3();
    for (let s = 0; s <= t.length; s += 50) { t.posAt(s, p); minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    const M = env.margin, CH = 1000;
    minX -= M; maxX += M; minZ -= M; maxZ += M;
    this.terrainMat = terrainMaterial(this.layers, env.scales, env.tints, this.q === 'low' ? 0 : this.q === 'medium' ? 1 : 2, env.layers.indexOf('rock'));
    const resNear = this.q === 'low' ? 96 : this.q === 'high' || this.q === 'ultra' ? 160 : 128;
    const far = new Map();
    let count = 0;
    const total = Math.ceil((maxX - minX) / CH) * Math.ceil((maxZ - minZ) / CH);
    const addMesh = (g, ud) => {
      const m = new THREE.Mesh(g, this.terrainMat);
      m.receiveShadow = true; m.matrixAutoUpdate = false;
      if (ud) Object.assign(m.userData, ud);
      this.group.add(m);
      this.chunks.push({ mesh: m });
    };
    for (let cx = minX; cx < maxX; cx += CH) for (let cz = minZ; cz < maxZ; cz += CH) {
      count++;
      const n = this.index.nearest(cx + CH / 2, cz + CH / 2);
      const dc = n.d - CH * 0.71;
      if (dc > M) continue;
      if (dc < 250) {
        // tiles beside the line: detailed near the camera, a light version beyond
        const lodCenter = new THREE.Vector3(cx + CH / 2, 0, cz + CH / 2);
        addMesh(this._terrainGeo(cx, cz, CH, resNear), { lodDist: 1400, lodNear: true, lodCenter });
        addMesh(this._terrainGeo(cx, cz, CH, 64, true), { lodDist: 1400, lodNear: false, lodCenter });
      } else {
        const key = Math.floor(cx / 4000) + ',' + Math.floor(cz / 4000);
        if (!far.has(key)) far.set(key, []);
        far.get(key).push(this._terrainGeo(cx, cz, CH, dc < 1300 ? 32 : 12));
      }
      if (count % 6 === 0) { this.progress('Sculpting terrain', 0.05 + (count / total) * 0.12); await yieldUI(); }
    }
    for (const list of far.values()) { const g = list.length > 1 ? mergeGeometries(list) : list[0]; g.computeBoundingSphere(); addMesh(g); }
  }
  _terrainGeo(x0, z0, size, res, flat = false) {
    const step = size / res;
    const env = this.env, idx = this.index;
    const N = res + 1, NV = N * N + 4 * N;
    const pos = new Float32Array(NV * 3), col = new Float32Array(NV * 3), spl = new Float32Array(NV * 4);
    const meta = new Float32Array(N * N * 3);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const x = x0 + (i / res) * size, z = z0 + (j / res) * size;
      const nr = idx.nearest(x, z);
      const k = j * N + i;
      let y = env.h(nr.s, nr.off, x, z, nr.tor);
      // coarse far tiles: keep the track corridor clear so the grid cannot poke through the rails
      if (flat && Math.abs(nr.off) < step * 1.5) y = Math.min(y, nr.tor - 1.2);
      pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
      meta[k * 3] = nr.s; meta[k * 3 + 1] = nr.off; meta[k * 3 + 2] = nr.tor;
    }
    let k = N * N;
    const edge = [];
    for (let i = 0; i < N; i++) edge.push(i);
    for (let i = 0; i < N; i++) edge.push((N - 1) * N + i);
    for (let j = 0; j < N; j++) edge.push(j * N);
    for (let j = 0; j < N; j++) edge.push(j * N + N - 1);
    for (const e of edge) { pos[k * 3] = pos[e * 3]; pos[k * 3 + 1] = pos[e * 3 + 1] - 6; pos[k * 3 + 2] = pos[e * 3 + 2]; k++; }
    const ind = [];
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) { const a = j * N + i, b = a + 1, c = a + N, d = c + 1; ind.push(a, c, b, b, c, d); }
    const S = N * N;
    const strip = (o, flip) => { for (let i = 0; i < N - 1; i++) { const a = edge[o + i], b = edge[o + i + 1], c = S + o + i, d = S + o + i + 1; if (flip) ind.push(a, b, c, b, d, c); else ind.push(a, c, b, b, c, d); } };
    strip(0, true); strip(N, false); strip(2 * N, false); strip(3 * N, true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(ind);
    g.computeVertexNormals();
    const nrm = g.attributes.normal.array;
    for (let q = 0; q < N * N; q++) {
      const w = env.splat(meta[q * 3], meta[q * 3 + 1], pos[q * 3], pos[q * 3 + 2], pos[q * 3 + 1], meta[q * 3 + 2], nrm[q * 3 + 1]);
      spl.set([w[0], w[1], w[2], w[3]], q * 4);
      col.set([w[4], w[5], w[6]], q * 3);
    }
    for (let q = 0; q < edge.length; q++) { const e = edge[q]; spl.set(spl.subarray(e * 4, e * 4 + 4), (S + q) * 4); col.set(col.subarray(e * 3, e * 3 + 3), (S + q) * 3); }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('splat', new THREE.BufferAttribute(spl, 4));
    g.computeBoundingSphere();
    return g;
  }

  /* ------------------------------------------------------------------ track bed */
  buildTrackBed() {
    const t = this.track, r = this.route, env = this.env;
    const L = t.length;
    const bal = pbrRepeat(this.tex.ballast, 1, 1);
    const ballastM = std({ ...bal, roughness: 1, color: r.env === 'arizona' ? 0xf0d8c4 : r.env === 'mumbai' || r.env === 'delhi' ? 0xd8d4cc : 0xf0ede6 });
    // crushed granite ballast is grey: desaturate the photo and add contrast
    ballastM.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        float bl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        diffuseColor.rgb = mix(vec3(bl), diffuseColor.rgb, ${r.env === 'arizona' ? '0.45' : '0.15'});
        diffuseColor.rgb = clamp((diffuseColor.rgb - 0.2) * 1.3 + 0.26, 0.0, 1.0);`);
    };
    const railM = std({ map: railTexture(), roughness: 0.35, metalness: 0.85 });
    const railFarM = std({ color: 0xb9b6b0, roughness: 0.35, metalness: 0.85 });
    const concM = std({ ...this.tex.concrete, roughness: 1, side: THREE.DoubleSide });
    this.concM = concM;
    const brickM = std({ ...this.tex.brick, roughness: 1, side: THREE.DoubleSide });
    const offsets = [0, ...(r.extraTracks || [])];
    const CH = 1000;
    const g = r.gauge / 2 + 0.036;
    const railShape = (x0) => [[x0 - 0.075, -0.172], [x0 - 0.012, -0.15], [x0 - 0.012, -0.04], [x0 - 0.036, -0.032], [x0 - 0.036, 0], [x0 + 0.036, 0], [x0 + 0.036, -0.032], [x0 + 0.012, -0.04], [x0 + 0.012, -0.15], [x0 + 0.075, -0.172]];
    const via = env.viaduct;
    const slab = r.env === 'tokyo';
    const bk = env.bed || 1;
    for (let s0 = -200; s0 < L + 300; s0 += CH) {
      const s1 = Math.min(s0 + CH, L + 300);
      const parts = { ballast: [], rail: [[], []], railFar: [], conc: [], brick: [] };
      const sm = Math.min(s0 + CH / 2, s1);
      for (const off of offsets) {
        if (!slab) parts.ballast.push(ribbon(t, s0, s1, 6, [[-3.5 * bk, -1.05], [-1.9 * bk, -0.31], [1.9 * bk, -0.31], [3.5 * bk, -1.05]], { bank: off === 0, offset: off, vScale: 2.6, uScale: 2.6 }));
        else parts.conc.push(ribbon(t, s0, s1, 6, [[-1.6, -0.55], [-1.3, -0.4], [1.3, -0.4], [1.6, -0.55]], { bank: off === 0, offset: off, vScale: 4, uScale: 4 }));
        for (const gx of [-g, g]) {
          parts.rail[0].push(ribbon(t, s0, sm, 3, railShape(gx), { bank: off === 0, offset: off, uAcross: true, uScale: 4 }));
          if (s1 > sm) parts.rail[1].push(ribbon(t, sm, s1, 3, railShape(gx), { bank: off === 0, offset: off, uAcross: true, uScale: 4 }));
          parts.railFar.push(ribbon(t, s0, s1, 10, [[gx - 0.034, -0.003], [gx + 0.034, -0.003]], { bank: off === 0, offset: off, uAcross: true, uScale: 4 }));
        }
        if (r.thirdRail) parts.railFar.push(ribbon(t, s0, s1, 3, [[g + 0.38, 0.03], [g + 0.38, 0.1], [g + 0.46, 0.1], [g + 0.46, 0.03]], { offset: off, uAcross: true, uScale: 4 }));
      }
      if (via && (!via.until || s0 < via.until)) {
        const vs1 = via.until ? Math.min(s1, via.until + 200) : s1;
        if (vs1 > s0) {
          const { xl, xr } = via, dd = -0.56 - (via.depth || 1.2);
          const tgt = via.mat === 'brick' ? parts.brick : parts.conc;
          tgt.push(ribbon(t, s0, vs1, 8, [[xl, -0.56], [xr, -0.56]], { vScale: 4, uScale: 4 }));
          tgt.push(ribbon(t, s0, vs1, 8, [[xr, -0.56], [xr, via.mat === 'brick' ? -via.height - 1 : dd], [xl, via.mat === 'brick' ? -via.height - 1 : dd], [xl, -0.56]], { vScale: 4, uScale: 4 }));
          let segs = [[s0, vs1]];
          for (const st of r.stations) {
            const za = st.s - r.platformLen + 5, zb = st.s + 25;
            segs = segs.flatMap(([a, b]) => (zb <= a || za >= b ? [[a, b]] : [[a, za], [zb, b]].filter(([p, q]) => q - p > 1)));
          }
          const bh = via.barrier;
          for (const [a, b] of segs) tgt.push(ribbon(t, a, b, 8, [[xl, -0.56], [xl, bh], [xl + 0.25, bh], [xl + 0.25, -0.56]], { vScale: 3, uScale: 3 }));
          tgt.push(ribbon(t, s0, vs1, 8, [[xr - 0.25, -0.56], [xr - 0.25, bh], [xr, bh], [xr, -0.56]], { vScale: 3, uScale: 3 }));
        }
      }
      if (r.env === 'mumbai') {
        parts.conc.push(ribbon(t, s0, s1, 8, [[-11.2, -1.2], [-11.2, 1.6], [-11.0, 1.6], [-11.0, -1.2]], { vScale: 3, uScale: 3 }));
        parts.conc.push(ribbon(t, s0, s1, 8, [[17.4, -1.2], [17.4, 1.7], [17.6, 1.7], [17.6, -1.2]], { vScale: 3, uScale: 3 }));
      }
      const add = (arr, m, shadow, ud) => {
        if (!arr.length) return;
        const mesh = new THREE.Mesh(mergeGeometries(arr), m);
        mesh.receiveShadow = true; mesh.castShadow = !!shadow; mesh.matrixAutoUpdate = false;
        if (ud) Object.assign(mesh.userData, ud);
        this.group.add(mesh);
      };
      add(parts.ballast, ballastM); add(parts.conc, concM, !!via); add(parts.brick, brickM, true);
      add(parts.rail[0], railM, false, { cullMax: 380 });
      add(parts.rail[1], railM, false, { cullMax: 380 });
      add(parts.railFar, railFarM, false, { cullMax: 2600 });
    }
    if (via && via.pier) this._piers(via, concM);
    if (['rhine', 'arizona', 'swiss', 'paris', 'konkan', 'himalaya'].includes(r.env)) {
      const roadM = std({ ...pbrRepeat(this.tex.asphalt, 1, 1), roughness: 1 });
      const ro = { rhine: [10.5, 18.5], arizona: [70, 78], swiss: [-46, -38], paris: [60, 70], konkan: [-23, -16], himalaya: [3.4, 9.0] }[r.env];
      this.roadBand = [ro[0] - 1.5, ro[1] + 1.5];
      for (let s0 = -200; s0 < L + 300; s0 += CH) {
        const gr = this._groundRibbon(Math.max(s0, r.env === 'paris' ? 3000 : -200), Math.min(s0 + CH, L + 300), ro[0], ro[1], 0.06, 6);
        if (!gr) continue;
        const mesh = new THREE.Mesh(gr, roadM);
        mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
      }
    }
    // sleeper / slab pools around the camera
    const sl = slab ? { w: 2.34, h: 0.16, d: 4.9, sp: 5.0, n: 70, y: -0.32 } : r.env === 'arizona' ? { w: 2.6, h: 0.18, d: 0.23, sp: 0.495, n: 620, y: -0.26 } : { w: r.gauge < 1 ? 1.45 : r.gauge > 1.6 ? 2.75 : 2.6, h: 0.2, d: 0.28, sp: 0.6, n: 520, y: -0.27 };
    const sg = new THREE.BoxGeometry(sl.w, sl.h, sl.d);
    const sm = r.env === 'arizona' ? std({ color: 0x5b4532, roughness: 0.95, ...{ normalMap: this.tex.metal.normalMap } }) : std({ ...pbrRepeat(this.tex.concrete, 0.4, 0.4), roughness: 1, color: 0xd0cdc6 });
    for (const off of offsets) {
      const im = new THREE.InstancedMesh(sg, sm, sl.n);
      im.frustumCulled = false; im.receiveShadow = true; im.castShadow = this.q !== 'low'; im.userData.dynamic = true;
      this.group.add(im);
      this.pools.push({ im, off, sp: sl.sp, n: sl.n, y: sl.y, last: -1e9 });
    }
  }
  _piers(via, mat) {
    const t = this.track, f = newFrame();
    const list = [];
    for (let s = -150; s < t.length + 200; s += via.pier) {
      if (via.until && s > via.until) break;
      t.frame(s, f, false);
      const cx = (via.xl + via.xr) / 2;
      const p = f.pos.clone().addScaledVector(f.right, cx);
      const gy = this.groundAt(p.x, p.z);
      const top = f.pos.y - 0.56 - (via.depth || 1.2);
      if (top - gy < 1) continue;
      list.push([p.x, gy - 0.5, p.z, top - gy + 0.5, -t.headingAt(clamp(s, 0, t.length))]);
    }
    const g = new THREE.BoxGeometry(1, 1, 1); g.translate(0, 0.5, 0);
    const cap = new THREE.BoxGeometry(1, 1, 1); cap.translate(0, 0.5, 0);
    const im = new THREE.InstancedMesh(g, mat, list.length), ic = new THREE.InstancedMesh(cap, mat, list.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s3 = new THREE.Vector3(), p3 = new THREE.Vector3();
    list.forEach(([x, y, z, h, yaw], i) => {
      q.setFromAxisAngle(_UP, yaw);
      im.setMatrixAt(i, m4.compose(p3.set(x, y, z), q, s3.set(2.2, h - 1.2, 2.6)));
      ic.setMatrixAt(i, m4.compose(p3.set(x, y + h - 1.2, z), q, s3.set(via.xr - via.xl - 1.5, 1.2, 2.8)));
    });
    for (const o of [im, ic]) { o.castShadow = true; o.receiveShadow = true; o.computeBoundingSphere(); this.group.add(o); }
  }
  _groundRibbon(s0, s1, a, b, lift, step = 8) {
    if (s1 <= s0) return null;
    const n = Math.max(2, Math.ceil(Math.abs(b - a) / 5));
    const shape = Array.from({ length: n + 1 }, (_, k) => [a + ((b - a) * k) / n, 0]);
    const g = ribbon(this.track, s0, s1, step, shape, { uAcross: true, uScale: 8 });
    const P = g.attributes.position, U = g.attributes.uv;
    for (let i = 0; i < P.count; i++) { P.setY(i, this.groundAt(P.getX(i), P.getZ(i)) + lift); U.setX(i, U.getX(i) * Math.abs(b - a) / 8); }
    g.computeVertexNormals();
    return g;
  }

  /* ------------------------------------------------------------------ catenary */
  buildCatenary() {
    const r = this.route, t = this.track;
    if (!r.electrified || r.thirdRail) { if (r.env === 'arizona') this._poleLine(); return; }
    const wireH = r.wireH || 5.5;
    const spacing = { tokyo: 50, mumbai: 55, delhi: 50 }[r.env] || 60;
    const mastM = std({ ...pbrRepeat(this.tex.metal, 0.5, 2), color: r.env === 'rhine' || r.env === 'swiss' ? 0xa4a9ae : 0x8b8f92, roughness: 0.7, metalness: 0.6 });
    const offsets = [0, ...(r.extraTracks || [])];
    const parts = [];
    const B = (w, h, d, x, y, z) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
    const via = this.env.viaduct;
    if (r.env === 'mumbai' || via) {
      const xl = r.env === 'mumbai' ? -3.0 : via.xl + 0.3, xr = r.env === 'mumbai' ? 16.6 : via.xr - 0.3;
      const top = wireH + 2.2, base = via ? -0.55 : -1.0;
      parts.push(B(0.35, top - base, 0.35, xl, (top + base) / 2, 0), B(0.35, top - base, 0.35, xr, (top + base) / 2, 0));
      parts.push(B(xr - xl + 0.4, 0.45, 0.3, (xl + xr) / 2, top, 0));
      for (const o of offsets) { parts.push(B(0.08, top - wireH - 0.2, 0.08, o, (top + wireH) / 2 + 0.1, 0)); parts.push(B(0.18, 0.5, 0.18, o, top - 0.4, 0)); }
    } else {
      for (const o of offsets) {
        const side = o === 0 ? (offsets.some((x) => x > 0 && x < 8) ? -1 : 1) : Math.sign(o) || 1;
        const mx = o + side * 3.3;
        parts.push(B(0.3, wireH + 2.6, 0.3, mx, (wireH + 2.6) / 2 - 1.0, 0));
        parts.push(B(Math.abs(mx - o) + 0.4, 0.08, 0.08, (mx + o) / 2, wireH + 1.3, 0));
        parts.push(B(Math.abs(mx - o) + 0.3, 0.06, 0.06, (mx + o) / 2, wireH + 0.2, 0));
        parts.push(B(0.12, 0.4, 0.12, mx - side * 0.25, wireH + 1.3, 0));
      }
    }
    const mastG = mergeGeometries(parts);
    const n = Math.ceil((t.length + 400) / spacing);
    const im = new THREE.InstancedMesh(mastG, mastM, n);
    const f = newFrame(), m4 = new THREE.Matrix4(), back = new THREE.Vector3();
    let k = 0;
    const masts = [];
    for (let s = -200; s < t.length + 200 && k < n; s += spacing) {
      t.frame(s, f, false);
      back.copy(f.dir).negate();
      im.setMatrixAt(k++, m4.makeBasis(f.right, f.up, back).setPosition(f.pos));
      masts.push(s);
    }
    im.count = k; im.castShadow = true; im.computeBoundingSphere(); im.userData.cullMax = 1300; im.userData.shadowMax = 160;
    this.group.add(im);
    const fb = newFrame();
    const segs = [];
    for (const off of offsets) for (let q = 0; q < masts.length - 1; q++) {
      const sa = masts[q], sb = masts[q + 1];
      const za = q % 2 ? 0.2 : -0.2, zb = q % 2 ? -0.2 : 0.2;
      let prevC = null, prevM = null;
      for (let i = 0; i <= 6; i++) {
        const u = i / 6, s = lerp(sa, sb, u);
        t.frame(s, fb, false, off);
        const C = fb.pos.clone().addScaledVector(fb.right, lerp(za, zb, u)).addScaledVector(fb.up, wireH);
        const Mw = fb.pos.clone().addScaledVector(fb.up, wireH + 1.35 - 4 * u * (1 - u) * 0.95);
        if (prevC) segs.push(prevC.x, prevC.y, prevC.z, C.x, C.y, C.z, prevM.x, prevM.y, prevM.z, Mw.x, Mw.y, Mw.z);
        if (i > 0 && i < 6) segs.push(C.x, C.y, C.z, Mw.x, Mw.y, Mw.z);
        prevC = C; prevM = Mw;
      }
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    this.group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x2a2826 })));
  }
  _poleLine() {
    const t = this.track, L = t.length;
    const g1 = new THREE.CylinderGeometry(0.13, 0.17, 8.5, 7); g1.translate(0, 4.25, 0);
    const g2 = new THREE.BoxGeometry(2.4, 0.12, 0.12); g2.translate(0, 7.9, 0);
    const g3 = new THREE.BoxGeometry(1.8, 0.1, 0.1); g3.translate(0, 7.2, 0);
    const pm = std({ color: 0x5a4632, roughness: 1, normalMap: this.tex.rust.normalMap });
    const sp = 55, n = Math.ceil(L / sp) + 2;
    const im = new THREE.InstancedMesh(mergeGeometries([g1, g2, g3]), pm, n);
    const f = newFrame(), m4 = new THREE.Matrix4(), back = new THREE.Vector3();
    const segs = [];
    let prev = null, k = 0;
    for (let s = 0; s < L; s += sp) {
      t.frame(s, f, false, 14);
      f.pos.y = this.groundAt(f.pos.x, f.pos.z) - 0.2;
      back.copy(f.dir).negate();
      m4.makeBasis(f.right, f.up, back).setPosition(f.pos).multiply(new THREE.Matrix4().makeRotationZ(Math.sin(s * 0.013) * 0.04));
      im.setMatrixAt(k++, m4);
      const pts = [-1.1, -0.4, 0.4, 1.1].map((x) => f.pos.clone().addScaledVector(f.right, x).add(new THREE.Vector3(0, 8.0, 0)));
      if (prev) for (let i = 0; i < 4; i++) {
        const a = prev[i], b = pts[i];
        for (let q = 0; q < 4; q++) {
          const u0 = q / 4, u1 = (q + 1) / 4, sag = (u) => -1.1 * 4 * u * (1 - u);
          segs.push(lerp(a.x, b.x, u0), lerp(a.y, b.y, u0) + sag(u0), lerp(a.z, b.z, u0), lerp(a.x, b.x, u1), lerp(a.y, b.y, u1) + sag(u1), lerp(a.z, b.z, u1));
        }
      }
      prev = pts;
    }
    im.count = k; im.castShadow = true; im.computeBoundingSphere();
    this.group.add(im);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
    this.group.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x2b2b2b })));
  }

  /* ------------------------------------------------------------------ stations */
  buildStations() {
    const r = this.route, t = this.track;
    this.stationInfo = [];
    if (!r.platformLen) {
      for (const st of r.stations) this.stationInfo.push({ ...st, a: st.s - 400, b: st.s + 60 });
      const last = r.stations[r.stations.length - 1];
      this._board(last.s + 8, 3.2, 'STOP', '#c41616', '#ffffff', 1.6, 0.9);
      this._board(last.s - 3000, 3.2, 'YARD LIMIT', '#f2d21c', '#111', 2.0, 0.8);
      return;
    }
    const platM = std({ ...pbrRepeat(this.tex.platform, 1, 1), roughness: 1, color: 0xe8e4dc, side: THREE.DoubleSide });
    const edgeCol = { tokyo: 0xe0b82a, delhi: 0xe0b82a, london: 0xf2f2ee, mumbai: 0xf2f0e8 }[r.env] || 0xf4f4f2;
    const edgeM = std({ color: edgeCol, roughness: 0.6 });
    const roofM = std({ color: r.env === 'tokyo' ? 0xe4e4e0 : r.env === 'mumbai' ? 0xb8b0a4 : 0xc4c8cc, roughness: 0.7, metalness: 0.25, side: THREE.DoubleSide });
    const lampM = std({ color: 0xffffff, emissive: 0xfff2d8, emissiveIntensity: 0.0 });
    this.nightMats.push({ m: lampM, k: 6 });
    const postG = new THREE.CylinderGeometry(0.11, 0.11, 1, 10); postG.translate(0, 0.5, 0);
    const posts = [], lamps = [], people = [];
    const H = r.platformH, E = r.platformEdge;
    const W = { mumbai: 8.5, tokyo: 9, delhi: 8, london: 7 }[r.env] || 6;
    const rr = rng(101);
    const f = newFrame();
    this.platW = W;
    for (const st of r.stations) {
      const side = st.side, si = r.stations.indexOf(st);
      const a = st.s - r.platformLen + 15, b = st.s + 15;
      this.stationInfo.push({ ...st, a, b });
      const x0 = side * E, x1 = side * (E + W);
      const yb = this.env.viaduct && (!this.env.viaduct.until || st.s < this.env.viaduct.until) ? -2.4 : -1.8;
      const shape = side > 0 ? [[x0, yb], [x0, H], [x1, H], [x1, yb], [x0, yb]] : [[x1, yb], [x1, H], [x0, H], [x0, yb], [x1, yb]];
      const pg = mergeGeometries([ribbon(t, a, b, 6, side > 0 ? [[x0, H], [x1, H]] : [[x1, H], [x0, H]], { vScale: 3, uScale: 3 }), ribbon(t, a, b, 6, side > 0 ? [[x0, yb], [x0, H]] : [[x0, H], [x0, yb]], { vScale: 3, uScale: 3 }), ribbon(t, a, b, 6, side > 0 ? [[x1, H], [x1, yb]] : [[x1, yb], [x1, H]], { vScale: 3, uScale: 3 })]);
      const plat = new THREE.Mesh(pg, platM); plat.receiveShadow = true; plat.castShadow = true;
      this.group.add(plat);
      const eg = ribbon(t, a, b, 6, side > 0 ? [[x0 + 0.45, H + 0.005], [x0 + 0.62, H + 0.005]] : [[x0 - 0.62, H + 0.005], [x0 - 0.45, H + 0.005]], { uScale: 3 });
      const egm = new THREE.Mesh(eg, edgeM); egm.userData.cullMax = 700;
      this.group.add(egm);
      const ca = a + r.platformLen * 0.15, cb = b - 10;
      const cx0 = side * (E + 0.6), cx1 = side * (E + W - 0.3), roofY = H + 3.6;
      const roof = ribbon(t, ca, cb, 8, side > 0 ? [[cx0, roofY], [(cx0 + cx1) / 2, roofY + 0.5], [cx1, roofY]] : [[cx1, roofY], [(cx0 + cx1) / 2, roofY + 0.5], [cx0, roofY]], { uScale: 6, vScale: 6 });
      const rm = new THREE.Mesh(roof, roofM); rm.castShadow = true; rm.receiveShadow = true;
      this.group.add(rm);
      for (let s = ca + 4; s < cb; s += 10) {
        t.frame(s, f, false);
        posts.push([f.pos.clone().addScaledVector(f.right, side * (E + W * 0.62)).setY(f.pos.y + H), roofY - H + 0.25]);
        lamps.push([f.pos.clone().addScaledVector(f.right, side * (E + 1.3)).setY(f.pos.y + roofY - 0.08), f.dir.clone()]);
      }
      for (const sb of [a + 25, (a + b) / 2, b - 35]) this._stationBoard(st, sb, side * (E + W - 1.2), H);
      this._board(st.s, side * (E + 0.5), { tokyo: '16', mumbai: '12', delhi: '6', london: '8' }[r.env] || 'H', r.env === 'rhine' || r.env === 'swiss' ? '#ffffff' : '#f1c40f', '#111', 0.5, 0.5, H + 1.0);
      const nP = { mumbai: 300, tokyo: 120, delhi: 160, london: 60 }[r.env] || 26;
      const cars = Math.round(r.platformLen / 26);
      for (let i = 0; i < nP; i++) {
        let s;
        if (r.env === 'tokyo' || r.env === 'delhi') { const door = Math.floor(rr() * cars); s = st.s - 3 - door * (r.platformLen / cars) - rr() * 1.5; }
        else s = lerp(a + 8, b - 8, Math.pow(rr(), r.env === 'mumbai' ? 0.8 : 1));
        t.frame(s, f, false);
        const lat = side * (E + (r.env === 'tokyo' ? 2.2 + rr() * 4 : 1.1 + rr() * (W - 1.8)));
        const p = f.pos.clone().addScaledVector(f.right, lat);
        p.y = f.pos.y + H;
        people.push([p, rr() * Math.PI * 2, rr(), s, lat, si]);
      }
      t.frame(st.s - r.platformLen * 0.5, f, false);
      let bx = E + W + 9;
      const rb = this.roadBand;
      if (rb && Math.sign(rb[0]) === side && Math.sign(rb[1]) === side) bx = Math.max(bx, Math.max(Math.abs(rb[0]), Math.abs(rb[1])) + 9);
      this.stationInfo[this.stationInfo.length - 1].hall = bx + 8;
      const bp = f.pos.clone().addScaledVector(f.right, side * bx);
      const inner = f.pos.clone().addScaledVector(f.right, side * (bx - 7));
      const bh = { tokyo: 22, mumbai: 11, delhi: 14, london: 10 }[r.env] || 9;
      const bm = new THREE.Mesh(new THREE.BoxGeometry(16, bh, Math.min(70, r.platformLen * 0.4)), std({ ...pbrRepeat(r.env === 'london' ? this.tex.brick : r.env === 'delhi' ? this.tex.sandstone : this.tex.plaster, 3, 2), color: r.env === 'mumbai' ? 0xc7765e : 0xffffff, roughness: 1 }));
      bm.position.set(bp.x, Math.min(this.groundAt(bp.x, bp.z), this.groundAt(inner.x, inner.z)) + bh / 2, bp.z);
      bm.rotation.y = -t.headingAt(st.s - r.platformLen * 0.5);
      bm.castShadow = bm.receiveShadow = true;
      this.group.add(bm);
    }
    const pim = new THREE.InstancedMesh(postG, roofM, posts.length);
    const m4 = new THREE.Matrix4();
    posts.forEach(([p, h], i) => pim.setMatrixAt(i, m4.makeScale(1, h, 1).setPosition(p)));
    pim.castShadow = true; pim.computeBoundingSphere(); pim.userData.cullMax = 900; pim.userData.shadowMax = 120;
    this.group.add(pim);
    const lim = new THREE.InstancedMesh(new THREE.BoxGeometry(0.25, 0.08, 1.4), lampM, lamps.length);
    lamps.forEach(([p, d], i) => lim.setMatrixAt(i, m4.makeRotationY(Math.atan2(d.x, d.z)).setPosition(p)));
    lim.computeBoundingSphere(); lim.userData.cullMax = 900;
    this.group.add(lim);
    this._people(people);
  }
  _people(list) {
    if (!list.length) return;
    // Low-poly figures (≈260 triangles) drawn only near the camera through one small instanced pool.
    const C = (r1, r2, h, x, y, z, s = 6, open = true) => new THREE.CylinderGeometry(r1, r2, h, s, 1, open).translate(x, y, z);
    const B = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    const legs = mergeGeometries([C(0.068, 0.055, 0.84, -0.085, 0.44, 0), C(0.068, 0.055, 0.84, 0.085, 0.44, 0), B(0.11, 0.07, 0.22, -0.085, 0.035, 0.04), B(0.11, 0.07, 0.22, 0.085, 0.035, 0.04), B(0.3, 0.16, 0.18, 0, 0.9, 0)]);
    const skirt = C(0.15, 0.26, 0.92, 0, 0.46, 0, 8);
    const torso = mergeGeometries([C(0.2, 0.155, 0.58, 0, 1.18, 0, 8, false), C(0.052, 0.046, 0.3, -0.235, 1.3, 0, 5), C(0.052, 0.046, 0.3, 0.235, 1.3, 0, 5), C(0.045, 0.04, 0.28, -0.25, 1.02, 0.02, 5), C(0.045, 0.04, 0.28, 0.25, 1.02, 0.02, 5)]);
    const skin = mergeGeometries([new THREE.SphereGeometry(0.105, 8, 6).scale(0.92, 1.08, 1).translate(0, 1.6, 0), C(0.048, 0.05, 0.1, 0, 1.49, 0, 5), B(0.07, 0.09, 0.07, -0.25, 0.86, 0.03), B(0.07, 0.09, 0.07, 0.25, 0.86, 0.03)]);
    const hair = new THREE.SphereGeometry(0.112, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.95, 1.05, 1.02).translate(0, 1.62, -0.01);
    const env = this.route.env;
    const indian = this.route.country === 'India';
    const shirts = indian ? [0xf2f0ea, 0xa8c4e0, 0xd8d0c0, 0x7a2a2a, 0x2a3a5a, 0x8a9a6a, 0xe8d8b8, 0xc8a0a0, 0x5a7a9a, 0xffffff]
      : env === 'tokyo' ? [0xf4f4f2, 0x22252a, 0x3a3e46, 0xd8dce0, 0x2a3446, 0x5a5e64, 0xe8e0d4] : [0x2d3a52, 0x5a5a5a, 0x7a3a2a, 0xd8d8d0, 0x1f2a22, 0x9a8a6a, 0x222222, 0xc8c0b0, 0x4a5a7a];
    const pants = indian ? [0x1e2433, 0x2a2a2a, 0x5a5a60, 0xb8a888, 0x34465e, 0x6a5a48] : env === 'tokyo' ? [0x1a1c20, 0x2a2e36, 0x3a3c40, 0x22262e] : [0x1e2433, 0x2a2a2a, 0x34465e, 0x5a5a60, 0x3a3226];
    const saris = [0xc0262c, 0xe0862a, 0x2a8a4a, 0xd04a8a, 0xe8c02a, 0x6a2a9a, 0x1a6aa0, 0xf0f0e8];
    const skins = indian ? [0x8a5a3c, 0x6e452c, 0xa06a48, 0x5a3a26, 0x9a6440] : env === 'tokyo' ? [0xd9b48f, 0xcfa680, 0xe2c09c] : [0xe6c2a4, 0xd9a882, 0x8a5a3c, 0xf0d0b8, 0x5a3a26, 0xc89870];
    const hairs = [0x111010, 0x1a1512, 0x2a2018, 0x3a2a1a, 0x6a5a48, 0xaaa49a];
    const pickC = (arr, k) => arr[Math.floor(k * 1000) % arr.length];
    const items = list.map(([p, yaw, rnd, s, lat, st]) => {
      const dress = (indian ? 0.35 : 0.15) > ((rnd * 7.31) % 1);
      return { p, yaw, yaw0: yaw, home: p.clone(), home0: p.clone(), s, lat, st, s0: s, lat0: lat, st0: st, hidden: false, h: 0.9 + ((rnd * 13.7) % 1) * 0.18, dress, low: dress ? pickC(saris, rnd * 3.3) : pickC(pants, rnd * 1.7), top: dress && indian ? pickC(saris, rnd * 3.3) : pickC(shirts, rnd * 2.9), skin: pickC(skins, rnd * 5.1), hair: pickC(hairs, rnd * 0.37 * (rnd > 0.9 ? 6 : 1)) };
    });
    const cap = this.q === 'low' ? 160 : 420;
    const mk = (geo, rough = 0.85) => {
      const im = new THREE.InstancedMesh(geo, std({ roughness: rough }), cap);
      im.count = 0; im.frustumCulled = false; im.castShadow = this.q !== 'low'; im.receiveShadow = true; im.userData.dynamic = true;
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      this.group.add(im);
      return im;
    };
    this.people = { items, cap, radius: this.q === 'low' ? 130 : this.q === 'medium' ? 200 : 280, legs: mk(legs), skirt: mk(skirt), torso: mk(torso), skin: mk(skin, 0.55), hair: mk(hair), last: new THREE.Vector3(1e9, 0, 0), lastDir: new THREE.Vector3() };
  }
  _peopleUpdate(cam, dir) {
    const P = this.people;
    if (!P || (cam.distanceToSquared(P.last) < 100 && dir.dot(P.lastDir) > 0.95)) return;
    P.last.copy(cam); P.lastDir.copy(dir);
    const R2 = P.radius * P.radius, m4 = _pm, q = _pq, sc = _ps, c = _pc;
    let n = 0, nl = 0, ns = 0;
    for (const o of P.items) {
      const dx = o.p.x - cam.x, dz = o.p.z - cam.z, d2 = dx * dx + dz * dz;
      if (o.hidden || d2 > R2 || n >= P.cap) continue;
      if (d2 > 900 && dx * dir.x + dz * dir.z < -0.2 * Math.sqrt(d2)) continue;
      q.setFromAxisAngle(_UP, o.yaw);
      m4.compose(o.p, q, sc.set(1, o.h, 1));
      if (o.dress) { P.skirt.setMatrixAt(ns, m4); P.skirt.setColorAt(ns++, c.setHex(o.low)); }
      else { P.legs.setMatrixAt(nl, m4); P.legs.setColorAt(nl++, c.setHex(o.low)); }
      P.torso.setMatrixAt(n, m4); P.torso.setColorAt(n, c.setHex(o.top));
      P.skin.setMatrixAt(n, m4); P.skin.setColorAt(n, c.setHex(o.skin));
      P.hair.setMatrixAt(n, m4); P.hair.setColorAt(n, c.setHex(o.hair));
      n++;
    }
    P.legs.count = nl; P.skirt.count = ns; P.torso.count = P.skin.count = P.hair.count = n;
    for (const im of [P.legs, P.skirt, P.torso, P.skin, P.hair]) { im.visible = im.count > 0; im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
  }
  /* ------------------------------------------------------------------ passengers boarding and alighting */
  boardReset() {
    const P = this.people;
    this.boarding = null;
    if (!P) return;
    for (const o of P.items) { o.hidden = false; o.home.copy(o.home0); o.p.copy(o.home0); o.yaw = o.yaw0; o.s = o.s0; o.lat = o.lat0; o.st = o.st0; }
    P.last.set(1e9, 0, 0);
  }
  /** Doors have opened at station si: people beside the train walk in, earlier passengers step out. */
  /** Doors closed: everyone still walking finishes at once, so no one walks into a departed train. */
  boardFinish() {
    const B = this.boarding;
    if (!B) return;
    for (const e of B.list) e.t = Math.max(e.t, e.dur);
    this._boardUpdate(0);
  }
  boardStart(si, frontS, consist, side, budget = 0) {
    const P = this.people, r = this.route, info = this.stationInfo?.[si];
    if (!P || !info || !r.platformLen) return;
    const doors = [];
    for (const c of consist.cars) { if (c.def.loco && !c.def.cfg) continue; doors.push(frontS - c.off - c.len * 0.28, frontS - c.off - c.len * 0.72); }
    if (!doors.length) return;
    const rear = frontS - consist.length, cap = this.q === 'low' ? 26 : 56, E = r.platformEdge, W = this.platW || 6;
    const near = (s) => doors.reduce((b, d) => (Math.abs(d - s) < Math.abs(b - s) ? d : b), doors[0]);
    const list = [];
    const cand = si === r.stations.length - 1 ? [] : P.items.filter((o) => o.st === si && !o.hidden && o.s > rear - 3 && o.s < frontS + 3);
    const stepN = Math.max(1, Math.ceil(cand.length / cap));
    for (let i = 0; i < cand.length && list.length < cap; i += stepN) {
      const o = cand[i];
      list.push({ o, mode: 'in', t: -((i / stepN) % 6) * 0.45 - Math.random() * 1.2, sA: o.s, sB: near(o.s) + (Math.random() - 0.5) * 0.7, lA: o.lat, lB: side * 0.8 });
    }
    const riders = P.items.filter((o) => o.hidden && o.st !== si);
    const nOut = Math.min(riders.length, Math.floor(cap * 0.6));
    for (let i = 0; i < nOut; i++) {
      const o = riders[i], d = doors[(i * 7) % doors.length];
      o.st = si; o.hidden = false;
      o.s = clamp(d + (Math.random() - 0.5) * 34, info.a + 3, info.b - 3); o.lat = side * (E + 1.2 + Math.random() * Math.max(0.5, W - 2.4));
      list.push({ o, mode: 'out', t: -Math.random() * 2 - (i % 5) * 0.35, sA: d + (Math.random() - 0.5) * 0.7, sB: o.s, lA: side * 0.8, lB: o.lat });
    }
    for (const e of list) e.dur = clamp((Math.abs(e.sB - e.sA) + Math.abs(e.lB - e.lA)) / 1.5, 2.2, 7);
    // a short stop (Quick Play): everyone walks faster so that boarding is over before the doors close
    if (budget) for (const e of list) { const tot = e.dur - e.t; if (tot > budget) { const k = budget / tot; e.t *= k; e.dur *= k; } }
    this.boarding = { list, edge: side * (E + 0.55), H: r.platformH };
  }
  _boardUpdate(dt) {
    const B = this.boarding, P = this.people;
    if (!B || !P) return;
    const t = this.track, f = _pf;
    for (let i = B.list.length - 1; i >= 0; i--) {
      const e = B.list[i], o = e.o;
      e.t += dt;
      if (e.t < 0) { if (e.mode === 'out') o.hidden = true; continue; }
      o.hidden = false;
      const k = Math.min(1, e.t / e.dur);
      // walk along the platform, and cross the platform edge at the door
      let sNow, lNow;
      if (e.mode === 'in') { const a = Math.min(1, k / 0.6), b = Math.max(0, (k - 0.6) / 0.4); sNow = lerp(e.sA, e.sB, a); lNow = b > 0 ? lerp(B.edge, e.lB, b) : lerp(e.lA, B.edge, a); }
      else { const a = Math.min(1, k / 0.35), b = Math.max(0, (k - 0.35) / 0.65); sNow = lerp(e.sA, e.sB, b); lNow = b > 0 ? lerp(B.edge, e.lB, b) : lerp(e.lA, B.edge, a); }
      t.frame(sNow, f, false, lNow);
      const px = o.p.x, pz = o.p.z;
      o.p.set(f.pos.x, f.pos.y + B.H + Math.abs(Math.sin(e.t * 9)) * 0.035, f.pos.z);
      const dx = o.p.x - px, dz = o.p.z - pz;
      if (dx * dx + dz * dz > 1e-6) o.yaw = Math.atan2(dx, dz);
      if (k >= 1) {
        if (e.mode === 'in') o.hidden = true; else { o.p.y = f.pos.y + B.H; o.home.copy(o.p); }
        B.list.splice(i, 1);
      }
    }
    P.last.set(1e9, 0, 0);
    if (!B.list.length) this.boarding = null;
  }
  _stationBoardMat(st) {
    this._sbMats = this._sbMats || new Map();
    if (this._sbMats.has(st.name)) return this._sbMats.get(st.name);
    const r = this.route;
    const [c, ctx] = makeCanvas(1024, 256);
    let bg = '#f4d03f', fg = '#111';
    if (r.env === 'tokyo') { bg = '#f5f5f2'; fg = '#1a1a1a'; }
    if (r.env === 'rhine') { bg = '#1d3f8f'; fg = '#ffffff'; }
    if (r.env === 'swiss') { bg = '#1d2a6b'; fg = '#ffffff'; }
    if (r.env === 'london') { bg = '#f5f5f2'; fg = '#1a1a1a'; }
    if (r.env === 'delhi') { bg = '#1a5a9e'; fg = '#ffffff'; }
    if (r.env === 'paris') { bg = '#1e2a5a'; fg = '#ffffff'; }
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 1024, 256);
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (r.country === 'India' && st.local !== st.name) {
      ctx.font = 'bold 86px "Nirmala UI", "Mangal", sans-serif'; ctx.fillText(st.local, 512, 78);
      ctx.font = 'bold 74px Arial'; ctx.fillText(st.name.toUpperCase(), 512, 186);
      if (r.env !== 'delhi') { ctx.strokeStyle = '#111'; ctx.lineWidth = 10; ctx.strokeRect(5, 5, 1014, 246); }
    } else if (r.env === 'tokyo') {
      ctx.font = 'bold 110px "Yu Gothic", "Meiryo", sans-serif'; ctx.fillText(st.local, 512, 92);
      ctx.font = '56px Arial'; ctx.fillText(st.name, 512, 200);
      ctx.fillStyle = '#1b3c8f'; ctx.fillRect(0, 236, 1024, 20);
    } else if (r.env === 'london') {
      ctx.fillStyle = '#d32f2f'; ctx.fillRect(0, 0, 1024, 30);
      ctx.fillStyle = fg; ctx.font = 'bold 104px Arial'; ctx.fillText(st.name, 512, 145);
    } else { ctx.font = 'bold 110px Arial'; ctx.fillText(st.name, 512, 130); }
    const tex = texFrom(c);
    const m = std({ map: tex, roughness: 0.4, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0 });
    this.nightMats.push({ m, k: 0.35 });
    this._sbMats.set(st.name, m);
    return m;
  }
  _stationBoard(st, s, x, H) {
    const t = this.track, m = this._stationBoardMat(st);
    const f = newFrame();
    t.frame(s, f, false);
    const p = f.pos.clone().addScaledVector(f.right, x);
    p.y = f.pos.y + H + 2.6;
    this._sbGeo = this._sbGeo || new THREE.PlaneGeometry(4, 1);
    const grp = new THREE.Group();
    for (const flip of [0, 1]) { const pl = new THREE.Mesh(this._sbGeo, m); pl.rotation.y = Math.PI / 2 + (flip ? Math.PI : 0); grp.add(pl); }
    this._sbPoleG = this._sbPoleG || new THREE.CylinderGeometry(0.06, 0.06, 2.3, 8);
    this._sbPoleM = this._sbPoleM || std({ color: 0x555555, metalness: 0.6, roughness: 0.4 });
    const pole = new THREE.Mesh(this._sbPoleG, this._sbPoleM);
    pole.position.y = -1.6;
    grp.add(pole);
    grp.position.copy(p); grp.rotation.y = -t.headingAt(s);
    grp.userData.cullMax = 900;
    this.group.add(grp);
  }
  _board(s, x, text, bg, fg, w = 0.8, h = 0.8, y = 2.4, shape = 'rect') {
    const t = this.track;
    const key = [text, bg, fg, w, h, shape].join('|');
    this._boardMats = this._boardMats || new Map();
    let m = this._boardMats.get(key);
    if (!m) {
      const [c, ctx] = makeCanvas(256, Math.round((256 * h) / w));
      ctx.fillStyle = bg;
      if (shape === 'tri') { ctx.beginPath(); ctx.moveTo(128, c.height - 6); ctx.lineTo(6, 6); ctx.lineTo(250, 6); ctx.closePath(); ctx.fill(); ctx.strokeStyle = '#111'; ctx.lineWidth = 8; ctx.stroke(); }
      else { ctx.fillRect(0, 0, 256, c.height); ctx.strokeStyle = fg; ctx.lineWidth = 8; ctx.strokeRect(6, 6, 244, c.height - 12); }
      ctx.fillStyle = fg; ctx.font = 'bold ' + Math.round(c.height * (text.length > 3 ? 0.36 : 0.62)) + 'px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, shape === 'tri' ? c.height * 0.38 : c.height / 2 + 4);
      m = std({ map: texFrom(c), roughness: 0.4, alphaTest: shape === 'tri' ? 0.5 : 0 });
      this._boardMats.set(key, m);
    }
    this._poleM = this._poleM || std({ color: 0x777777, metalness: 0.6, roughness: 0.4 });
    this._poleG = this._poleG || new THREE.CylinderGeometry(0.04, 0.04, 1, 6);
    const f = newFrame();
    t.frame(s, f, false);
    const p = f.pos.clone().addScaledVector(f.right, x);
    const gy = Math.max(f.pos.y - 1.0, this.groundAt(p.x, p.z));
    const grp = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    board.position.set(0, f.pos.y + y - gy, 0);
    board.castShadow = true;
    const pole = new THREE.Mesh(this._poleG, this._poleM);
    const ph = f.pos.y + y - gy;
    pole.scale.y = ph; pole.position.set(0, ph / 2 - h / 2, 0);
    grp.add(board, pole);
    grp.position.set(p.x, gy, p.z);
    grp.rotation.y = -t.headingAt(clamp(s, 0, t.length));
    grp.userData.cullMax = Math.max(350, Math.max(w, h) * 520); grp.userData.shadowMax = 70;
    this.group.add(grp);
    return board;
  }

  /* ------------------------------------------------------------------ scenery */
  buildScenery() {
    const r = this.route, env = r.env, style = r.style || r.env, t = this.track, L = t.length;
    const rr = rng(4242);
    const f = newFrame();
    const M = (this.cityMats = cityMaterials(style, this.tex, 3));
    for (const m of [...M.walls, ...M.shops]) this.nightMats.push({ m, k: 1.6 });
    const nArch = this.q === 'low' ? 14 : this.q === 'medium' ? 24 : 32;
    const arch = (this.archetypes = makeArchetypes(style, M, nArch, 11));
    const byH = arch.map((a, i) => [a.h, i]).sort((a, b) => a[0] - b[0]);
    const placements = [];
    const clear = (x, z, rad) => this.index.nearest(x, z).d > rad;
    const stZones = (this.stationInfo || []).map((s) => [s.a - 30, s.b + 30, s.side, Math.max(30, (s.hall || 0) + 4)]);
    const inStation = (s, off) => stZones.some(([a, b, side, lim]) => s > a && s < b && Math.sign(off) === side && Math.abs(off) < lim);
    const taken = [];
    const overlaps = (x, z, rad) => {
      for (let i = taken.length - 1; i >= Math.max(0, taken.length - 60); i--) { const o = taken[i]; if ((o[0] - x) ** 2 + (o[1] - z) ** 2 < (o[2] + rad) ** 2) return true; }
      return false;
    };
    // choose an archetype with height near the request (with randomness)
    const choose = (hWant) => {
      let lo = 0; while (lo < byH.length - 1 && byH[lo][0] < hWant) lo++;
      const k = clamp(lo + Math.floor((rr() - 0.5) * 6), 0, byH.length - 1);
      return byH[k][1];
    };
    const place = (s, off, _w, _d, h, color, minH = 0) => {
      let a = choose(h);
      for (let k = 0; k < 8 && arch[a].h < minH; k++) a = choose(h + 4);
      if (arch[a].h < minH) return false;
      // no towers right beside the line
      for (let k = 0; k < 6 && Math.abs(off) < 70 && arch[a].h > 26; k++) a = choose(Math.min(h, 18));
      if (Math.abs(off) < 70 && arch[a].h > 26) return false;
      const A = arch[a];
      t.frame(clamp(s, -300, L + 300), f, false);
      const p = f.pos.clone().addScaledVector(f.right, off);
      const rad = Math.hypot(A.w, A.d) * 0.5;
      if (!clear(p.x, p.z, rad + Math.min(10, Math.abs(off) * 0.3))) return false;
      if (inStation(s, off) || overlaps(p.x, p.z, rad * 0.85)) return false;
      if (this.roadBand && off + rad * 0.8 > this.roadBand[0] && off - rad * 0.8 < this.roadBand[1]) return false;   // never on the road
      // face the track (front facade with balconies/shops toward the railway)
      const yaw = -t.headingAt(clamp(s, 0, L)) + (off > 0 ? -Math.PI / 2 : Math.PI / 2) + (rr() - 0.5) * 0.05;
      const cs = Math.cos(yaw), sn = Math.sin(yaw);
      let gMin = Infinity, gMax = -Infinity;
      for (const [u, v] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0, 0]]) {
        const lx = u * A.w, lz = v * A.d, g = this.groundAt(p.x + lx * cs + lz * sn, p.z - lx * sn + lz * cs);
        gMin = Math.min(gMin, g); gMax = Math.max(gMax, g);
      }
      if (gMax - gMin > 4) return false;                       // too steep for this footprint
      taken.push([p.x, p.z, rad]);
      const gy = gMin;
      const c = new THREE.Color(color || 0xffffff);
      placements.push({ a, chunk: Math.floor(s / 2500), x: p.x, y: gy - 0.3, z: p.z, yaw, tint: [lerp(1, c.r, 0.55), lerp(1, c.g, 0.55), lerp(1, c.b, 0.55)] });
      return true;
    };
    const pal = {
      mumbai: [0xe8e0cc, 0xd9cfa8, 0xbfc9cf, 0xe3c0b5, 0xcfd6c0, 0xf2f0ea, 0xb8b2a6, 0xd8b88a, 0x9fb6c7],
      delhi: [0xf0dcc0, 0xe8c9a0, 0xd9a07a, 0xf2e6d0, 0xc9b49a, 0xe8d8b8],
      tokyo: [0xf0efeb, 0xdedcd6, 0xc9c6bf, 0xe8e2d6, 0xd2cbbd],
      london: [0xffffff, 0xf0e8e0, 0xe8dcd0, 0xd8c8b8],
      rhine: [0xffffff, 0xf2ece0, 0xeadfc8, 0xf3d9c4],
      swiss: [0xffffff, 0xf4efe6, 0xe8dcc4],
      paris: [0xffffff, 0xf0e6d0, 0xe8dcc0],
      arizona: [0xffffff, 0xb8a58a],
      konkan: [0xf2ead8, 0xe8c9a0, 0xd9a07a, 0xf2f0ea, 0xcfd6c0, 0xe3c0b5],
      himalaya: [0xf2ead8, 0xe8d0b0, 0xd0e0e8, 0xf0c8c0, 0xc8e0c0, 0xf2f0ea, 0xe8e0a8],
    }[env];
    const pick = () => pal[Math.floor(rr() * pal.length)];
    const rows = (side, o0, step, bands, hf = () => 1) => {
      for (let s = -150; s < L + 200; s += step[0] + rr() * step[1]) {
        for (const [a, b, h0, h1, tallP, tallH] of bands) {
          const tall = rr() < tallP * hf(s);
          place(s + rr() * 8, side * (o0 + a + rr() * (b - a)), 0, 0, tall ? tallH : h0 + rr() * (h1 - h0), pick());
        }
      }
    };
    if (env === 'mumbai') {
      for (const side of [-1, 1]) {
        rows(side, side < 0 ? 15 : 22, [7, 9], [[0, 25, 6, 18, 0, 0], [30, 120, 10, 34, 0.25, 90], [130, 520, 12, 40, 0.15, 90]], (s) => (s > 6200 && s < 8200 ? 1.6 : 0.5));
      }
    } else if (env === 'delhi') {
      for (const side of [-1, 1]) rows(side, side < 0 ? 12 : 16, [8, 9], [[0, 40, 6, 16, 0, 0], [45, 200, 8, 22, 0, 0], [210, 700, 9, 26, 0, 0]]);
    } else if (env === 'london') {
      for (const side of [-1, 1]) rows(side, 16, [26, 4], [[0, 6, 8, 11, 0.06, 40], [30, 36, 8, 11, 0.06, 40], [60, 66, 8, 11, 0.04, 40], [100, 400, 8, 11, 0.1, 40]]);
    } else if (env === 'tokyo') {
      for (const side of [-1, 1]) rows(side, side < 0 ? 12 : 16, [8, 10], [[0, 50, 8, 26, 0.12, 120], [55, 110, 8, 26, 0.12, 120], [110, 170, 8, 30, 0.15, 120], [180, 1100, 10, 40, 0.25, 120]], (s) => 1 - smoothstep(2500, 6000, s) + (s > 26500 ? 0.5 : 0) + 0.25);
    } else if (env === 'paris') {
      for (const side of [-1, 1]) for (let s = -150; s < 3600; s += 14 + rr() * 6) for (const o of [26, 52, 80, 112, 150]) place(s + rr() * 6, side * (o + rr() * 8), 0, 0, 24, pick(), 15);
      for (let i = 0; i < 60; i++) { const s = 4000 + rr() * (L - 5000); const side = rr() < 0.5 ? -1 : 1; for (let k = 0; k < 4; k++) place(s + rr() * 60, side * (90 + rr() * 500), 0, 0, 8, pick()); }
      // drop the city blocks beyond the city limits
      for (let i = placements.length - 1; i >= 0; i--) if (arch[placements[i].a].h > 15 && this.index.nearest(placements[i].x, placements[i].z).s > 3600) placements.splice(i, 1);
    } else if (env === 'rhine' || env === 'swiss') {
      for (const st of r.stations) {
        for (let i = 0; i < 80; i++) place(st.s - 450 + rr() * 900, env === 'swiss' ? (rr() < 0.5 ? -1 : 1) * (12 + rr() * 90) : -(18 + rr() * 110), 0, 0, 8, pick());
        if (env === 'rhine') for (let i = 0; i < 14; i++) place(st.s - 300 + rr() * 600, 24 + rr() * 5, 0, 0, 8, pick());
      }
    } else if (env === 'konkan') {
      for (const st of r.stations) {
        for (let i = 0; i < 90; i++) place(st.s - 520 + rr() * 900, -(26 + rr() * 80), 0, 0, 7, pick());
        for (let i = 0; i < 30; i++) place(st.s - 400 + rr() * 800, 16 + rr() * 90, 0, 0, 6, pick());
      }
      for (let i = 0; i < 90; i++) { const s0 = rr() * L; for (let k = 0; k < 3; k++) place(s0 + rr() * 50, rr() < 0.7 ? -(28 + rr() * 60) : 18 + rr() * 80, 0, 0, 6, pick()); }
    } else if (env === 'himalaya') {
      for (const st of r.stations) {
        for (let i = 0; i < 110; i++) place(st.s - 480 + rr() * 900, rr() < 0.55 ? 16 + rr() * 30 : -(15 + rr() * 60), 0, 0, 8, pick());
      }
      for (let i = 0; i < 110; i++) place(rr() * L, 15 + rr() * 10, 0, 0, 6, pick());
    } else {
      for (const st of r.stations) for (let i = 0; i < 9; i++) place(st.s - 600 + rr() * 900, (rr() < 0.5 ? -1 : 1) * (30 + rr() * 60), 0, 0, 6, pick());
    }
    const city = buildCity(arch, placements, M, { shadows: this.q !== 'low', detailRadius: this.q === 'low' ? 170 : this.q === 'medium' ? 280 : 420, cap: 72 });
    for (const m of city.meshes) this.group.add(m);
    this.detail = city.pool; this.detail.group.userData.dynamic = true;
    this.group.add(this.detail.group);
    // Mumbai: informal settlement strip along the boundary walls (low shacks, tarpaulin roofs)
    if (env === 'mumbai') {
      const list = [];
      for (const side of [-1, 1]) for (let s = 300; s < L; s += 3 + rr() * 4) {
        if (rr() < 0.4) continue;
        t.frame(s, f, false);
        const p = f.pos.clone().addScaledVector(f.right, side * (side < 0 ? 12.8 + rr() * 2 : 19.2 + rr() * 2));
        if (inStation(s, side)) continue;
        list.push([p, -t.headingAt(s) + (rr() - 0.5) * 0.2, 3 + rr() * 3, 2.3 + rr() * 2.4, 3 + rr() * 2, [0x3b6db3, 0x2f5a9a, 0x8a7d70, 0x9c6a4a, 0x6f7f6a, 0xb04030][Math.floor(rr() * 6)]]);
      }
      const paint = (g, hex) => { const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
      const shackG = mergeGeometries([paint(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), 0xa39a8b), paint(new THREE.BoxGeometry(1.15, 0.03, 1.2).rotateX(0.05).translate(0, 1.02, 0), 0xffffff)]);
      const si = new THREE.InstancedMesh(shackG, std({ vertexColors: true, roughness: 0.9, metalness: 0.1 }), list.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color(), v = new THREE.Vector3(), sc = new THREE.Vector3();
      list.forEach(([p, yaw, w, h, d, col], i) => {
        q.setFromAxisAngle(_UP, yaw);
        si.setMatrixAt(i, m4.compose(v.set(p.x, this.groundAt(p.x, p.z), p.z), q, sc.set(w, h, d)));
        si.setColorAt(i, c.setHex(rr() < 0.45 ? col : 0xd8d2c8));
      });
      si.castShadow = true; si.receiveShadow = true; si.computeBoundingSphere(); si.userData.cullMax = 1300; si.userData.shadowMax = 150;
      this.group.add(si);
    }
    if (env === 'rhine') { this._castle(4300, -230); this._castle(13400, 650, 1.2); this._vineyards(); for (const st of r.stations) this._church(st.s - 120, -70); }
    if (env === 'swiss') for (const st of r.stations) this._church(st.s - 150, -60);
    if (env === 'arizona') this._mountains();
    if (env === 'mumbai' || this.env.palms) this._palms();
    if (this.env.tea) this._vineyards(true);
    if (this.env.peaks) this._snowRange();
  }
  _church(s, off) {
    const t = this.track, f = newFrame();
    t.frame(s, f, false);
    const p = f.pos.clone().addScaledVector(f.right, off);
    const gy = this.groundAt(p.x, p.z);
    const stone = std({ ...pbrRepeat(this.tex.plaster, 2, 4), color: 0xf2ece0, roughness: 1 });
    const slate = std({ color: 0x353a42, roughness: 0.6, normalMap: this.tex.metal.normalMap });
    const tower = new THREE.Mesh(new THREE.BoxGeometry(5, 26, 5), stone); tower.position.set(p.x, gy + 13, p.z);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.9, 14, 4), slate); spire.position.set(p.x, gy + 33, p.z); spire.rotation.y = Math.PI / 4;
    const nave = new THREE.Mesh(new THREE.BoxGeometry(9, 12, 22), stone); nave.position.set(p.x, gy + 6, p.z + 12);
    for (const o of [tower, spire, nave]) { o.castShadow = o.receiveShadow = true; o.rotation.y += -t.headingAt(s); this.group.add(o); }
  }
  _castle(s, off, k = 1) {
    const t = this.track, f = newFrame();
    t.frame(s, f, false);
    const p = f.pos.clone().addScaledVector(f.right, off);
    const gy = this.groundAt(p.x, p.z);
    const stone = std({ ...pbrRepeat(this.tex.sandstone, 4, 3), color: 0xe0c8a8, roughness: 1 });
    const roof = std({ color: 0x3a3e46, roughness: 0.6 });
    const grp = new THREE.Group();
    const add = (g, m, x, y, z) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; grp.add(o); };
    add(new THREE.BoxGeometry(34, 16, 22), stone, 0, 8, 0);
    add(new THREE.CylinderGeometry(5, 5.5, 30, 16), stone, 17, 15, 11);
    add(new THREE.ConeGeometry(6, 9, 16), roof, 17, 34.5, 11);
    add(new THREE.BoxGeometry(9, 26, 9), stone, -15, 13, -9);
    add(new THREE.ConeGeometry(7, 8, 4), roof, -15, 30, -9);
    add(new THREE.BoxGeometry(26, 5, 18), roof, 0, 18.5, 0);
    add(new THREE.BoxGeometry(50, 8, 40), stone, 2, -3, 2);
    grp.scale.setScalar(k);
    grp.position.set(p.x, gy - 1, p.z);
    grp.rotation.y = -t.headingAt(s) + 0.4;
    this.group.add(grp);
  }
  _vineyards(tea = false) {
    const m = std({ map: vineyardTexture(), roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, color: tea ? 0x8fd070 : 0xffffff });
    const rr = rng(17);
    for (let s = tea ? 350 : 600; s < this.track.length - (tea ? 300 : 600); s += tea ? 260 + rr() * 300 : 700 + rr() * 900) {
      const len = tea ? 160 + rr() * 200 : 300 + rr() * 500;
      let a = -(40 + rr() * 50), b = a - (60 + rr() * 80);
      if (tea) { const w = 30 + rr() * 22; if (rr() < 0.5) { a = -(9 + rr() * 30); b = a - w; } else { b = 24 + rr() * 60; a = b + w; } if ((this.stationInfo || []).some((o) => s + len > o.a - 420 && s < o.b + 420)) continue; }
      const g = this._groundRibbon(s, s + len, b, a, tea ? 0.25 : 0.15, tea ? 5 : 8);
      const uv = g.attributes.uv, P = g.attributes.position;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, P.getX(i) / 2.2, uv.getY(i) * 0.2);
      const mm = new THREE.Mesh(g, m); mm.receiveShadow = true;
      this.group.add(mm);
    }
  }
  /** Distant snow peaks beyond the valley. */
  _snowRange() {
    const t = this.track, f = newFrame(), nz = this.noise;
    const m = std({ vertexColors: true, roughness: 0.9 });
    const parts = [];
    const rock = new THREE.Color(0x5a6470), snow = new THREE.Color(0xf4f7fa), c = new THREE.Color();
    for (const [u, off, rad, h] of [[0.02, 5200, 2600, 2900], [0.3, 6400, 3400, 3800], [0.55, 5600, 2800, 3100], [0.8, 6600, 3600, 4200], [1.0, 5400, 2500, 2700], [0.45, 8200, 4200, 4800]]) {
      t.frame(u * t.length, f, false);
      const G = this.env.sideG;
      const p = G ? f.pos.clone().add(new THREE.Vector3(-G.cz, 0, G.cx).multiplyScalar(off)) : f.pos.clone().addScaledVector(f.right, off);
      const g = new THREE.ConeGeometry(rad, h, 36, 10, true).toNonIndexed();
      const Pp = g.attributes.position, col = new Float32Array(Pp.count * 3);
      for (let i = 0; i < Pp.count; i++) {
        const x = Pp.getX(i), y = Pp.getY(i), z = Pp.getZ(i), k = 1 + 0.3 * nz.fbm(x / 700 + u * 9, z / 700, 3);
        const yy = y + nz.n2(x / 500, z / 500) * 160 * (y < h / 2 - 1 ? 1 : 0);
        Pp.setXYZ(i, x * k + p.x, yy + f.pos.y - 900 + h / 2, z * k + p.z);
        c.copy(rock).lerp(snow, smoothstep(-0.12, 0.08, (yy + h / 2) / h - 0.42 + 0.1 * nz.n2(x / 300, z / 300)));
        col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.deleteAttribute('uv');
      g.computeVertexNormals();
      parts.push(g);
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts), m);
    mesh.userData.cullMax = Infinity; mesh.frustumCulled = false;
    this.group.add(mesh);
  }
  _mountains() {
    const t = this.track, f = newFrame();
    const m = std({ ...pbrRepeat(this.layers[2], 40, 10), color: 0xc08a6a, roughness: 1 });
    const nz = this.noise;
    for (const [s, off, rad, h] of [[2000, -5200, 1300, 820], [9000, 5600, 1800, 420], [16000, -6000, 2200, 560], [24000, 5200, 1600, 380], [30000, -4800, 2400, 300]]) {
      t.frame(Math.min(s, t.length), f, false);
      const p = f.pos.clone().addScaledVector(f.right, off);
      const g = new THREE.ConeGeometry(rad, h, 40, 8, true);
      const P = g.attributes.position;
      for (let i = 0; i < P.count; i++) {
        const x = P.getX(i), y = P.getY(i), z = P.getZ(i), k = 1 + 0.25 * nz.fbm(x / 400 + s, z / 400, 3);
        P.setXYZ(i, x * k, y + nz.n2(x / 300, z / 300) * 40 * (y < h / 2 - 1 ? 1 : 0), z * k);
      }
      g.computeVertexNormals();
      const o = new THREE.Mesh(g, m);
      o.position.set(p.x, f.pos.y - 80 + h / 2, p.z);
      o.scale.y = 0.6;
      this.group.add(o);
    }
  }
  _palms() {
    const t = this.track, rr = rng(55), f = newFrame();
    const fronds = []; for (let i = 0; i < 11; i++) { const g = new THREE.PlaneGeometry(0.5, 3.2, 1, 6); const P = g.attributes.position; for (let k = 0; k < P.count; k++) { const yy = P.getY(k) + 1.6; P.setXYZ(k, P.getX(k) * (1 - yy / 3.6), 0, yy); P.setY(k, -0.09 * yy * yy); } g.rotateY((i / 11) * Math.PI * 2); fronds.push(g); }
    const crownG = mergeGeometries(fronds); crownG.computeVertexNormals();
    const trunkG = new THREE.CylinderGeometry(0.16, 0.24, 1, 8); trunkG.translate(0, 0.5, 0);
    const list = [];
    for (let i = 0; i < 1100; i++) {
      const s = rr() * t.length, off = (rr() < 0.5 ? -1 : 1) * (14 + rr() * 480);
      t.frame(s, f, false); const p = f.pos.clone().addScaledVector(f.right, off);
      const n = this.index.nearest(p.x, p.z); if (n.d < 12) continue;
      const gy = this.env.h(n.s, n.off, p.x, p.z, n.tor); if (gy < (this.env.sea ? 2.0 : 0.6)) continue;
      if (this.roadBand && n.off > this.roadBand[0] - 2 && n.off < this.roadBand[1] + 2) continue;
      list.push([p.x, gy, p.z, 7 + rr() * 7, rr() * 6.28, (rr() - 0.5) * 0.12]);
    }
    const paint = (g, hex) => { const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g.index ? g.toNonIndexed() : g; };
    const palmG = mergeGeometries([paint(new THREE.CylinderGeometry(0.16, 0.24, 10, 7).translate(0, 5, 0), 0x7d6850), paint(crownG.scale(1.5, 1.5, 1.5).translate(0, 10, 0), 0x3f6a25)]);
    const pm = std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
    const pi = new THREE.InstancedMesh(palmG, pm, list.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    list.forEach(([x, y, z, h, yaw, lean], i) => {
      q.setFromEuler(e.set(lean, yaw, lean * 0.5));
      pi.setMatrixAt(i, m4.compose(v.set(x, y - 0.2, z), q, sc.setScalar(h / 10)));
    });
    pi.castShadow = true; pi.receiveShadow = true; pi.computeBoundingSphere(); pi.userData.cullMax = 1600; pi.userData.shadowMax = 150;
    this.group.add(pi);
  }

  /* ------------------------------------------------------------------ trees (photo impostors) */
  async buildTrees() {
    const env = this.env, t = this.track, L = t.length, r = this.route;
    const rr = rng(808);
    const f = newFrame();
    const qmul = this.q === 'low' ? 0.4 : this.q === 'high' ? 1.3 : this.q === 'ultra' ? 1.7 : 1;
    for (const [id, count, s0, s1, tint] of env.trees || []) {
      const imp = await loadImpostor(id);
      const list = [];
      const N = Math.round(count * qmul);
      for (let i = 0; i < N * 2 && list.length < N; i++) {
        let s = -400 + rr() * (L + 800), off;
        const fo = env.forest;
        if (fo) off = rr() < 0.62 ? lerp(fo.off[1], fo.off[0], Math.pow(rr(), 0.7)) : lerp(fo.far[0], fo.far[1], rr());
        else off = (rr() < 0.5 ? -1 : 1) * (12 + Math.pow(rr(), 0.8) * (env.margin * 0.6));
        t.frame(clamp(s, 0, L), f, false);
        const p = f.pos.clone().addScaledVector(f.right, off);
        const n = this.index.nearest(p.x, p.z);
        if (n.d < 9 + (env.viaduct ? 4 : 0)) continue;
        const gy = env.h(n.s, n.off, p.x, p.z, n.tor);
        const rel = gy - n.tor;
        if (env.waterOff && n.off > env.waterOff[0] - 4 && n.off < env.waterOff[1] + 4) continue;
        if ((r.env === 'mumbai' && gy < 0.6) || (env.sea && gy < 2.4)) continue;
        if (this.roadBand && n.off > this.roadBand[0] - 2 && n.off < this.roadBand[1] + 2) continue;
        if (fo?.bareBand && n.off < 0 && rel > fo.bareBand[0] && rel < fo.bareBand[1] && rr() < 0.85) continue;
        if (fo?.relBand && (rel < -20 || rel > fo.relBand[1] || (rel < fo.relBand[0] && rr() < 0.5))) continue;
        if (fo?.patches && this.noise.fbm(p.x / 500, p.z / 500, 2) < 0.05 && Math.abs(n.off) > 60) continue;
        if (r.env === 'arizona' && id === 'fir_tree_01' && n.s > 9000) continue;
        const k = 0.8 + rr() * 0.35;
        list.push({ x: p.x, y: gy - 0.15, z: p.z, s: lerp(s0, s1, rr()), yaw: rr() * Math.PI * 2, tint: tint ? [tint[0] * k, tint[1] * k, tint[2] * k] : [k, k, k] });
      }
      if (!list.length) continue;
      const im = impostorMesh(imp, list, { sway: id.startsWith('fir') ? 0.5 : 1, castShadow: this.q !== 'low' });
      this.group.add(im);
    }
    const side = { rhine: [['shrub_02', 0.4, 0.8], ['tree_small_02', 1.4, 2.4]], swiss: [['shrub_02', 0.35, 0.7], ['fir_tree_01', 0.25, 0.5]], paris: [['shrub_02', 0.4, 0.85], ['tree_small_02', 1.5, 2.6]], london: [['shrub_02', 0.4, 0.8], ['tree_small_02', 1.6, 2.6]], arizona: [['shrub_02', 0.25, 0.5, [0.6, 0.66, 0.5]]], konkan: [['shrub_02', 0.45, 0.9, [0.8, 1, 0.7]], ['island_tree_01', 0.9, 1.5]], himalaya: [['shrub_02', 0.35, 0.7], ['fir_tree_01', 0.22, 0.42]] }[r.env];
    const st = this.stationInfo || [];
    for (const [id, s0, s1, tint] of side || []) {
      const imp = await loadImpostor(id), list = [];
      const step = (r.env === 'arizona' ? 9 : 14) / qmul;
      for (let s = 30; s < L - 30; s += step * (0.4 + rr() * 1.2)) {
        if (r.env === 'paris' && s < 3600) continue;
        const sd = rr() < 0.5 ? -1 : 1, d = 2.5 + Math.pow(rr(), 1.5) * 30;
        const off = sd < 0 ? env.band[0] - d : env.band[1] + d;
        if (env.waterOff && off > env.waterOff[0] - 6 && off < env.waterOff[1] + 6) continue;
        if (this.roadBand && off > this.roadBand[0] - 2.5 && off < this.roadBand[1] + 2.5) continue;
        if (st.some((o) => s > o.a - 20 && s < o.b + 20 && Math.sign(off) === o.side)) continue;
        t.frame(s, f, false, off);
        const gy = env.h(s, off, f.pos.x, f.pos.z, f.pos.y);
        if (Math.abs(gy - f.pos.y) > 25) continue;
        const k = 0.75 + rr() * 0.4;
        list.push({ x: f.pos.x, y: gy - 0.1, z: f.pos.z, s: lerp(s0, s1, rr()), yaw: rr() * 6.283, tint: tint ? [tint[0] * k, tint[1] * k, tint[2] * k] : [k, k, k] });
      }
      if (list.length) this.group.add(impostorMesh(imp, list, { sway: 1, castShadow: this.q !== 'low' }));
    }
  }

  /* ------------------------------------------------------------------ lineside grass (camera-following pool) */
  buildGrass() {
    const env = this.env, gi = env.layers.indexOf('grass');
    if (gi < 0 || this.route.env === 'mumbai' || this.route.env === 'delhi' || this.route.env === 'tokyo') return;
    const n = this.q === 'low' ? 1400 : this.q === 'medium' ? 3600 : 6500;
    // two crossed cards, pivot at the roots, normals up so the tuft is lit like the ground it stands on
    const pos = [], uv = [], nrm = [];
    for (const a of [0, Math.PI / 2]) {
      const cx = Math.cos(a) * 0.5, cz = Math.sin(a) * 0.5;
      const P = [[-cx, 0, -cz, 0, 0], [cx, 0, cz, 1, 0], [cx, 1, cz, 1, 1], [-cx, 0, -cz, 0, 0], [cx, 1, cz, 1, 1], [-cx, 1, -cz, 0, 1]];
      for (const p of P) { pos.push(p[0], p[1], p[2]); uv.push(p[3], p[4]); nrm.push(0, 1, 0); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    const mat = std({ map: tuftTexture(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 1 });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = shared.uTime;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          #ifdef USE_INSTANCING
            float gw = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
            transformed.x += sin(uTime * 2.1 + gw) * 0.09 * uv.y * uv.y;
            transformed.z += cos(uTime * 1.7 + gw * 1.3) * 0.06 * uv.y * uv.y;
          #endif`);
    };
    const im = new THREE.InstancedMesh(g, mat, n);
    im.frustumCulled = false; im.receiveShadow = true; im.castShadow = false; im.userData.dynamic = true;
    im.setColorAt(0, new THREE.Color(1, 1, 1));
    this.group.add(im);
    const tint = env.tints?.[gi] || [1, 1, 1];
    this.grass = { im, n, span: 230, back: 25, gi, tint, last: null };
  }
  _grassUpdate(sCam) {
    const G = this.grass;
    if (!G) return;
    const sp = G.span / G.n, start = Math.floor((sCam - G.back) / sp);
    if (G.last === start) return;
    let k0 = start, k1 = start + G.n;                       // global tuft indices that must be valid
    if (G.last !== null && Math.abs(start - G.last) < G.n) { if (start > G.last) k0 = G.last + G.n; else k1 = G.last; }
    G.last = start;
    const t = this.track, env = this.env, L = t.length, f = _pf, im = G.im, st = this.stationInfo || [];
    const H = (k, s) => { const v = Math.sin(k * 12.9898 + s * 78.233) * 43758.5453; return v - Math.floor(v); };
    for (let k = k0; k < k1; k++) {
      const slot = ((k % G.n) + G.n) % G.n, s = k * sp;
      let ok = s > 0 && s < L;
      let x = 0, y = 0, z = 0, off = 0;
      if (ok) {
        const side = H(k, 1) < 0.5 ? -1 : 1, d = 0.2 + Math.pow(H(k, 2), 1.7) * 24;
        off = side < 0 ? env.band[0] - d : env.band[1] + d;
        t.frame(s, f, false, off);
        x = f.pos.x; z = f.pos.z;
        const tor = f.pos.y;
        y = env.h(s, off, x, z, tor);
        const w = env.splat(s, off, x, z, y, tor, 1);
        ok = w[G.gi] >= 0.45 * Math.max(w[0], w[1], w[2], w[3]) && w[G.gi] > 0.2;
        if (ok && env.waterOff && off > env.waterOff[0] - 3 && off < env.waterOff[1] + 3) ok = false;
        if (ok && this.roadBand && off > this.roadBand[0] && off < this.roadBand[1]) ok = false;
        if (ok) for (const o of st) if (s > o.a - 12 && s < o.b + 12 && Math.sign(off) === o.side && Math.abs(off) < 26) { ok = false; break; }
      }
      if (!ok) { im.setMatrixAt(slot, _pm.makeScale(0, 0, 0)); continue; }
      const h = 0.2 + H(k, 3) * 0.42, wdt = h * (1.2 + H(k, 4) * 0.8);
      _pq.setFromAxisAngle(_UP, H(k, 5) * 6.283);
      im.setMatrixAt(slot, _pm.compose(_pb.set(x, y - 0.04, z), _pq, _ps.set(wdt, h, wdt)));
      const v = 0.52 + H(k, 6) * 0.32, dry = H(k, 7) * 0.25;
      im.setColorAt(slot, _pc.setRGB(G.tint[0] * v * (1.05 + dry), G.tint[1] * v, G.tint[2] * v * (0.72 - dry * 0.6)));
    }
    im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ road traffic (camera-following pool) */
  buildTraffic() {
    if (!this.roadBand) return;
    const n = this.q === 'low' ? 10 : 24;
    const paint = (g, hex) => { const c = new THREE.Color(hex), k = g.attributes.position.count, a = new Float32Array(k * 3); for (let i = 0; i < k; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
    const parts = [
      paint(new THREE.BoxGeometry(1.78, 0.6, 4.3).translate(0, 0.6, 0), 0xffffff),
      paint(new THREE.BoxGeometry(1.6, 0.52, 2.2).translate(0, 1.14, 0.3), 0x14171a),
      paint(new THREE.BoxGeometry(1.5, 0.12, 0.06).translate(0, 0.72, -2.16), 0xfff6d8),   // headlights
      paint(new THREE.BoxGeometry(1.5, 0.1, 0.06).translate(0, 0.74, 2.16), 0xb01008),     // tail lights
    ];
    for (const [x, z] of [[-0.85, -1.35], [0.85, -1.35], [-0.85, 1.35], [0.85, 1.35]]) parts.push(paint(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10).rotateZ(Math.PI / 2).translate(x, 0.33, z), 0x0d0d0d));
    const im = new THREE.InstancedMesh(mergeGeometries(parts), std({ vertexColors: true, roughness: 0.35, metalness: 0.35 }), n);
    im.frustumCulled = false; im.castShadow = this.q !== 'low'; im.receiveShadow = true; im.userData.dynamic = true;
    const rr = rng(321), cols = [0xf2f2f0, 0xc9ccd0, 0x1c1d20, 0x8a1c1c, 0x1f3f7a, 0x5a5e62, 0xd8d2c0, 0x2e5a3a], c = new THREE.Color();
    const cars = [];
    for (let i = 0; i < n; i++) {
      cars.push({ u: rr(), dir: rr() < 0.5 ? 1 : -1, v: 20 + rr() * 11 });
      im.setColorAt(i, c.setHex(cols[Math.floor(rr() * cols.length)]));
    }
    this.group.add(im);
    const mid = (this.roadBand[0] + this.roadBand[1]) / 2;
    this.traffic = { im, cars, mid, span: 1500, back: 380, start: this.route.env === 'paris' ? 3050 : 0, off: null };
  }
  _trafficUpdate(sCam, dt) {
    const T = this.traffic;
    if (!T) return;
    const t = this.track, f = _pf, lo = sCam - T.back;
    T.cars.forEach((car, i) => {
      // position inside the moving window; faster and oncoming cars wrap around its ends
      if (car.s === undefined) car.s = lo + car.u * T.span;
      car.s += car.dir * car.v * dt;
      car.s = lo + ((((car.s - lo) % T.span) + T.span) % T.span);
      if (car.s < T.start || car.s > t.length - 5) { T.im.setMatrixAt(i, _pm.makeScale(0, 0, 0)); return; }
      const off = T.mid + car.dir * 1.9;
      t.frame(car.s, f, false, off);
      const y = this.env.h(car.s, off, f.pos.x, f.pos.z, f.pos.y) + 0.07;
      _pb.copy(f.dir).multiplyScalar(-car.dir); _ps.copy(f.right).multiplyScalar(car.dir);
      T.im.setMatrixAt(i, _pm.makeBasis(_ps, f.up, _pb).setPosition(f.pos.x, y, f.pos.z));
    });
    T.im.instanceMatrix.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ water */
  buildWater() {
    const r = this.route, t = this.track;
    const wn = waterNormal(this.noise);
    const col = { mumbai: 0x2d4b55, tokyo: 0x37504e, swiss: 0x35605c, rhine: 0x34493f, konkan: 0x1f5a6e }[r.env] || 0x3a5148;
    const mat = std({ color: col, roughness: 0.04, metalness: 0.0, normalMap: wn, normalScale: new THREE.Vector2(0.55, 0.55), envMapIntensity: 0.85 });
    this.waterMats.push({ m: mat, tex: wn });
    if (r.env === 'mumbai' || this.env.sea) {
      const big = !!this.env.sea, size = big ? 60000 : 12000;
      const p = new THREE.Vector3(); t.posAt(big ? t.length / 2 : 1500, p);
      const g = new THREE.PlaneGeometry(size, size); g.rotateX(-Math.PI / 2);
      wn.repeat.set(size / 40, size / 40);
      const w = new THREE.Mesh(g, mat); w.position.set(p.x, 0.25, p.z); w.receiveShadow = true;
      this.group.add(w);
    } else if (r.env === 'rhine' || r.env === 'swiss') {
      wn.repeat.set(1, 1);
      const [a, b] = this.env.waterOff, dy = r.env === 'rhine' ? -5.0 : -7.5;
      for (let s0 = -400; s0 < t.length + 400; s0 += 1000) {
        const g = ribbon(t, s0, Math.min(s0 + 1000, t.length + 400), 15, [[a, 0], [(a + b) / 2, 0], [b, 0]], { yFn: () => dy, vScale: 25, uScale: 25 });
        const w = new THREE.Mesh(g, mat); w.receiveShadow = true;
        this.group.add(w);
      }
    } else if (r.env === 'tokyo') {
      const p = new THREE.Vector3(); t.posAt(15000, p);
      const g = new THREE.PlaneGeometry(3000, 190); g.rotateX(-Math.PI / 2);
      wn.repeat.set(60, 4);
      const w = new THREE.Mesh(g, mat); w.position.set(p.x, p.y - 13.7, p.z); w.rotation.y = -t.headingAt(15000) + Math.PI;
      this.group.add(w);
    }
  }

  /* ------------------------------------------------------------------ signs */
  buildSigns() {
    const r = this.route, t = this.track;
    const side = r.driveOn === 'left' ? -1 : 1;
    const x = side * (r.env === 'mumbai' ? 3.0 : this.env.viaduct ? 2.6 : 3.4);
    const mph = r.speedUnit === 'mph';
    if (!['atc', 'cbtc', 'tvm'].includes(r.signalling.type)) {
      const secs = t.limitSecs;
      for (let i = 1; i < secs.length; i++) {
        const prev = secs[i - 1].v, v = secs[i].v;
        const num = mph ? Math.round(v / 1.609344) : Math.round(v);
        const s = secs[i].s0;
        if (s > t.length) continue;
        if (r.env === 'rhine' || r.env === 'swiss') {
          this._board(s, x, String(Math.round(num / 10)), '#ffffff', '#111', 0.7, 0.9, 2.6);
          if (v < prev) this._board(s - 1000, x, String(Math.round(num / 10)), '#f2c80f', '#111', 0.95, 0.85, 2.6, 'tri');
        } else if (r.env === 'mumbai') {
          this._board(s, x, String(num), '#f2f2f2', '#111', 0.7, 0.7, 2.4);
          if (v < prev) this._board(s - 600, x, String(num), '#f2c80f', '#111', 0.7, 0.7, 2.4);
        } else this._board(s, x, String(num), '#ffffff', '#111', 0.6, 0.85, 2.2);
      }
    }
    const unit = r.units === 'imperial' || mph ? 1609.344 : 1000;
    for (let s = unit; s < t.length; s += unit) this._board(s, side * 3.2, String(Math.round(s / unit)), '#f6f6f2', '#111', 0.35, 0.45, 0.6);
    if (r.env === 'arizona') for (let s = 2400; s < t.length; s += 4100) this._board(s, side * 3.2, 'W', '#f6f6f2', '#111', 0.5, 0.6, 1.4);
  }

  /* ------------------------------------------------------------------ per frame */
  update(sCam, dt, cam, dir) {
    const t = this.track;
    if (cam) { this.scenery?.update(cam); this.detail?.update(cam, dir); this._peopleUpdate(cam, dir); }
    this._boardUpdate(dt);
    this._grassUpdate(sCam);
    this._trafficUpdate(sCam, dt);
    for (const pl of this.pools) {
      const start = Math.floor((sCam - pl.n * pl.sp * 0.4) / pl.sp);
      if (start === pl.last) continue;
      pl.last = start;
      for (let i = 0; i < pl.n; i++) {
        t.frame((start + i) * pl.sp, _pf, pl.off === 0, pl.off);
        _pf.pos.addScaledVector(_pf.up, pl.y);
        _pb.copy(_pf.dir).negate();
        pl.im.setMatrixAt(i, _pm.makeBasis(_pf.right, _pf.up, _pb).setPosition(_pf.pos));
      }
      pl.im.instanceMatrix.needsUpdate = true;
    }
    for (const w of this.waterMats) { w.tex.offset.x += dt * 0.004; w.tex.offset.y += dt * 0.0025; }
  }
  setNight(night, gain = 1) { for (const { m, k } of this.nightMats) m.emissiveIntensity = night * k * gain * 0.6; }
}
const _pf = newFrame(), _pm = new THREE.Matrix4(), _pb = new THREE.Vector3(), _pq = new THREE.Quaternion(), _ps = new THREE.Vector3(), _pc = new THREE.Color();
