import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeCanvas, texFrom, rng, clamp, glowTexture } from './util.js';

/* =====================================================================
 * Physics + consist specifications (values approximate real classes)
 * ===================================================================== */
export const TRAINS = {
  in_emu: {
    name: 'Mumbai suburban EMU — 12-car, 3-phase IGBT',
    controller: 'combined', powerNotches: 4, brakeNotches: 7, brakeSystem: 'ep', traction: 'electric',
    TEmax: 420, Pmax: 4300, regenMax: 300, regenPower: 4000, maxKmh: 110,
    epDecel: 0.95, ebDecel: 1.3, davis: { A: 12, B: 0.1, CdA: 9.5 }, rotFactor: 1.08, teRate: 170,
    sound: { motor: 'vvvf_in', hum: 100, horn: 'in' }, driverSide: -1, eye: [-0.62, 2.8, 1.05],
    cab: { style: 'emu', windows: [[-1.55, -0.15], [0.15, 1.55]], winY: [2.45, 3.4], deskY: 2.05 },
    wireH: 5.55, gap: 0.7,
    consist() {
      const cars = [];
      for (let i = 0; i < 12; i++) {
        const motor = i % 3 === 1;
        cars.push({ kind: 'in', len: 20.7, mass: (motor ? 58 : 42) + 18, motor, cabF: i === 0, cabR: i === 11, panto: motor, b: 3.05, bogie: 'emu' });
      }
      return cars;
    },
  },
  jp_hsr: {
    name: 'Japanese high-speed EMU — 16-car (inspired)',
    controller: 'combined', powerNotches: 5, brakeNotches: 7, brakeSystem: 'ep', traction: 'electric',
    TEmax: 600, Pmax: 17000, regenMax: 420, regenPower: 15000, maxKmh: 285,
    epDecel: 0.82, ebDecel: 1.0, highSpeedBrakeFade: true, davis: { A: 10, B: 0.06, CdA: 18 }, rotFactor: 1.06, teRate: 220,
    sound: { motor: 'vvvf_jp', hum: 120, horn: 'jp' }, driverSide: -1, eye: [-0.55, 2.62, 8.6],
    cab: { style: 'hsr', windows: [[-1.25, 1.25]], winY: [2.2, 2.95], deskY: 2.05 },
    wireH: 5.0, gap: 0.6,
    consist() {
      const cars = [];
      for (let i = 0; i < 16; i++) {
        const end = i === 0 || i === 15;
        cars.push({ kind: 'jp', len: end ? 27.35 : 25.0, mass: 44.7, motor: !end, cabF: i === 0, cabR: i === 15, panto: i === 4 || i === 12, b: 3.75, bogie: 'hsr' });
      }
      return cars;
    },
  },
  de_re: {
    name: 'German Regional-Express — electric loco + 5 double-deck coaches',
    controller: 'separate', powerNotches: 10, dynNotches: 10, brakeSystem: 'uic', traction: 'electric',
    TEmax: 300, Pmax: 5600, regenMax: 150, regenPower: 5000, maxKmh: 160,
    serviceDecel: 0.95, emgDecel: 1.08, indDecel: 1.2, davis: { A: 13, B: 0.09, CdA: 11 }, rotFactor: 1.06, teRate: 110,
    sound: { motor: 'loco_de', hum: 33, horn: 'de' }, driverSide: 1, eye: [0.58, 3.3, 1.55],
    cab: { style: 'loco', windows: [[-1.25, 1.25]], winY: [2.85, 3.75], deskY: 2.6 },
    wireH: 5.5, gap: 0.9,
    consist() {
      const cars = [{ kind: 'de_loco', len: 18.9, mass: 87, motor: true, cabF: true, cabR: true, panto: true, b: 4.5, bogie: 'loco', loco: true }];
      for (let i = 0; i < 5; i++) cars.push({ kind: 'de_dd', len: 26.8, mass: 50 + 11, motor: false, cabF: false, cabR: i === 4, panto: false, b: 3.9, bogie: 'coach' });
      return cars;
    },
  },
  us_freight: {
    name: 'US heavy freight — 2 × 4,400 hp AC diesel-electric + 40 double-stack wells',
    controller: 'separate', powerNotches: 8, dynNotches: 8, brakeSystem: 'aar', traction: 'diesel',
    TEmax: 1300, Pmax: 6400, regenMax: 900, regenPower: 8600, maxKmh: 121,
    serviceDecel: 0.34, emgDecel: 0.46, indDecel: 0.9, davis: { A: 9, B: 0.045, CdA: 60 }, rotFactor: 1.04, teRate: 140,
    sound: { motor: 'diesel', horn: 'us' }, driverSide: 1, eye: [0.62, 3.75, 3.3],
    cab: { style: 'us', windows: [[-1.35, -0.12], [0.12, 1.35]], winY: [3.45, 4.25], deskY: 3.15 },
    wireH: 0, gap: 0.9,
    consist() {
      const cars = [
        { kind: 'us_loco', len: 22.3, mass: 195, motor: true, cabF: true, cabR: false, b: 4.3, bogie: 'loco3', loco: true },
        { kind: 'us_loco', len: 22.3, mass: 195, motor: true, cabF: true, cabR: false, b: 4.3, bogie: 'loco3', loco: true },
      ];
      const r = rng(77);
      for (let i = 0; i < 40; i++) cars.push({ kind: 'us_well', variant: Math.floor(r() * 12), len: 20.0, mass: 64 + Math.floor(r() * 24), motor: false, b: 2.0, bogie: 'freight', eot: i === 39 });
      return cars;
    },
  },
};

/* =====================================================================
 * Geometry helpers
 * ===================================================================== */
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();

function boxG(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  _q.setFromEuler(new THREE.Euler(rx, ry, rz));
  g.applyMatrix4(_m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1)));
  return g;
}
function cylG(r, len, x, y, z, axis = 'x', seg = 16) {
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  else if (axis === 'z') g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}
/** Thin beam between two points. */
function beamG(a, b, t) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const len = A.distanceTo(B);
  const g = new THREE.BoxGeometry(t, t, len);
  const m = new THREE.Matrix4().lookAt(A, B, new THREE.Vector3(0, 1, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), 0.001));
  g.applyMatrix4(m);
  g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  return g;
}

/**
 * Loft a symmetric half cross-section along the car length.
 * profile: [[x,y]] from bottom centre (x=0) round the right side to top centre (x=0), y above rail.
 * sections: z positions 0..L from the front. shapeFn(z, L) -> {sx, sy, lift, rakeF, rakeR, rakeY}
 * UV: u = z/L, v = height fraction of the unscaled profile (side elevation mapping).
 */
function loft(profile, L, sections, shapeFn, capF = true, capR = true) {
  const yb = profile[0][1], yt = profile[profile.length - 1][1], H = yt - yb;
  const ring = profile.slice();
  for (let i = profile.length - 2; i >= 1; i--) ring.push([-profile[i][0], profile[i][1]]);
  const M = ring.length;
  const pos = [], uv = [], idx = [];
  const rings = [];
  for (let j = 0; j < sections.length; j++) {
    const z = sections[j];
    const sh = shapeFn ? shapeFn(z, L) : {};
    const sx = sh.sx ?? 1, sy = sh.sy ?? 1, lift = sh.lift || 0;
    const rr = [];
    for (let i = 0; i < M; i++) {
      const [x, y] = ring[i];
      const vv = (y - yb) / H;
      const X = x * sx;
      let Y = yb + (y - yb) * sy;
      if (lift) Y = yb + lift + ((Y - yb) * (H - lift)) / H;
      let Z = z;
      if (sh.rakeF) Z = Math.max(z, sh.rakeF * clamp((y - sh.rakeY) / (yt - sh.rakeY), 0, 1));
      if (sh.rakeR) Z = Math.min(Z, L - sh.rakeR * clamp((y - sh.rakeY) / (yt - sh.rakeY), 0, 1));
      Z -= L / 2;
      pos.push(X, Y, Z); uv.push(z / L, vv);
      rr.push([X, Y, Z]);
    }
    rings.push(rr);
  }
  for (let j = 0; j < sections.length - 1; j++)
    for (let i = 0; i < M; i++) {
      const i2 = (i + 1) % M;
      const a = j * M + i, b = j * M + i2, c = (j + 1) * M + i, d = (j + 1) * M + i2;
      idx.push(a, b, c, b, d, c);
    }
  const body = new THREE.BufferGeometry();
  body.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  body.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  body.setIndex(idx);
  body.computeVertexNormals();

  const W = profile.reduce((a, p) => Math.max(a, p[0]), 0) * 2;
  const mkCap = (rr, front) => {
    const p = [], u = [], ix = [];
    let cx = 0, cy = 0, cz = 0;
    for (const v of rr) { cx += v[0]; cy += v[1]; cz += v[2]; }
    cx /= rr.length; cy /= rr.length; cz /= rr.length;
    p.push(cx, cy, cz); u.push(0.5 + cx / W, (cy - yb) / H);
    for (const v of rr) { p.push(v[0], v[1], v[2]); u.push(front ? 0.5 + v[0] / W : 0.5 - v[0] / W, (v[1] - yb) / H); }
    for (let i = 0; i < rr.length; i++) {
      const a = 1 + i, b = 1 + ((i + 1) % rr.length);
      if (front) ix.push(0, b, a); else ix.push(0, a, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    g.setIndex(ix);
    g.computeVertexNormals();
    return g;
  };
  return { body, capF: capF ? mkCap(rings[0], true) : null, capR: capR ? mkCap(rings[rings.length - 1], false) : null, W, H, yb, yt };
}

function flatSections(L, extra = []) {
  const s = [0, 0.05, 0.16, 0.35, 0.7, ...extra, L - 0.7, L - 0.35, L - 0.16, L - 0.05, L];
  for (let z = 2; z < L - 2; z += 2.5) s.push(z);
  return [...new Set(s.filter((z) => z >= 0 && z <= L).map((z) => +z.toFixed(3)))].sort((a, b) => a - b);
}
function edgeRound(z, L, k = 1) {
  const d = Math.min(z, L - z);
  const t = clamp(d / 0.35, 0, 1);
  return 1 - 0.035 * k * (1 - Math.sqrt(t));
}

/* =====================================================================
 * Livery painter: side elevation canvas + matching roughness canvas
 * ===================================================================== */
/** Active paint scheme while a consist is being built (null = factory livery). */
let PAINT = null;
const _pc = new THREE.Color(), _pt = new THREE.Color(), _hsl = { h: 0, s: 0, l: 0 }, _hs2 = { h: 0, s: 0, l: 0 };
/** Light neutral body colours take the scheme's body colour; saturated livery colours take its accents. */
function remap(color) {
  if (!PAINT || !PAINT.body || typeof color !== 'string' || color[0] !== '#' || color.length !== 7) return color;
  _pc.set(color).getHSL(_hsl, THREE.SRGBColorSpace);
  const pale = _hsl.l > 0.66 && (_hsl.s <= 0.3 || (_hsl.l > 0.78 && _hsl.s < 0.6));
  if (!pale && _hsl.s > 0.3 && _hsl.l > 0.1 && _hsl.l < 0.9) {
    if (!PAINT.map.has(color)) PAINT.map.set(color, PAINT.map.size % 2 === 0 ? PAINT.accent : PAINT.accent2);
    return PAINT.map.get(color);
  }
  if (pale) {
    _pt.set(PAINT.body).getHSL(_hs2, THREE.SRGBColorSpace);
    return '#' + _pt.setHSL(_hs2.h, _hs2.s, clamp(_hs2.l * (0.82 + 0.2 * (_hsl.l / 0.9)), 0, 1), THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace);
  }
  return color;
}
const SOLID = new Map();
/** Plain glossy paint for box-built locomotives (follows the paint scheme). */
function solidPaint(hex, metal = 0.2) {
  const c = remap(hex), key = c + metal;
  if (!SOLID.has(key)) SOLID.set(key, new THREE.MeshPhysicalMaterial({ color: new THREE.Color(c), roughness: 0.42, metalness: metal, clearcoat: 0.6, clearcoatRoughness: 0.2 }));
  return SOLID.get(key);
}

class Painter {
  constructor(L, H, wpx = 2048, hpx = 256) {
    [this.c, this.x] = makeCanvas(wpx, hpx);
    [this.rc, this.rx] = makeCanvas(wpx, hpx);
    this.L = L; this.H = H; this.wp = wpx; this.hp = hpx;
    this.sx = wpx / L; this.sy = hpx / H;
    this.rx.fillStyle = gray(0.45); this.rx.fillRect(0, 0, wpx, hpx);
  }
  X(z) { return z * this.sx; }
  Y(y) { return this.hp - y * this.sy; }
  fill(color, rough = 0.42) { this.rect(0, this.L, 0, this.H, color, rough); }
  rect(z0, z1, y0, y1, color, rough = null, r = 0) {
    const X = this.X(z0), Y = this.Y(y1), w = (z1 - z0) * this.sx, h = (y1 - y0) * this.sy;
    this.x.fillStyle = remap(color);
    this.x.beginPath(); r ? this.x.roundRect(X, Y, w, h, r * this.sx) : this.x.rect(X, Y, w, h); this.x.fill();
    if (rough !== null) {
      this.rx.fillStyle = gray(rough);
      this.rx.beginPath(); r ? this.rx.roundRect(X, Y, w, h, r * this.sx) : this.rx.rect(X, Y, w, h); this.rx.fill();
    }
  }
  glass(z0, z1, y0, y1, r = 0.08, tint = ['#4a5664', '#141920']) {
    const X = this.X(z0), Y = this.Y(y1), w = (z1 - z0) * this.sx, h = (y1 - y0) * this.sy;
    const g = this.x.createLinearGradient(X, Y, X + w * 0.4, Y + h);
    g.addColorStop(0, tint[0]); g.addColorStop(0.55, tint[1]); g.addColorStop(1, tint[1]);
    this.x.fillStyle = g;
    this.x.beginPath(); this.x.roundRect(X, Y, w, h, r * this.sx); this.x.fill();
    this.x.strokeStyle = 'rgba(20,20,20,0.85)'; this.x.lineWidth = Math.max(1, 0.03 * this.sx); this.x.stroke();
    this.rx.fillStyle = gray(0.06);
    this.rx.beginPath(); this.rx.roundRect(X, Y, w, h, r * this.sx); this.rx.fill();
  }
  outline(z0, z1, y0, y1, color = 'rgba(30,30,30,0.7)', lw = 0.025, r = 0.05) {
    this.x.strokeStyle = color; this.x.lineWidth = Math.max(1, lw * this.sx);
    this.x.beginPath(); this.x.roundRect(this.X(z0), this.Y(y1), (z1 - z0) * this.sx, (y1 - y0) * this.sy, r * this.sx); this.x.stroke();
  }
  text(str, z, y, size, color = '#111', align = 'left', font = 'Arial') {
    this.x.save();
    this.x.fillStyle = color; this.x.font = `bold ${Math.round(size * this.sy)}px ${font}`; this.x.textAlign = align; this.x.textBaseline = 'middle';
    // canvas sy and sx differ; squash horizontally to keep aspect
    const k = this.sx / this.sy;
    this.x.translate(this.X(z), this.Y(y)); this.x.scale(k, 1);
    this.x.fillText(str, 0, 0);
    this.x.restore();
  }
  grime(amount = 1, seed = 1) {
    const x = this.x, r = rng(seed);
    let g = x.createLinearGradient(0, this.hp, 0, this.hp * 0.55);
    g.addColorStop(0, `rgba(55,45,35,${0.55 * amount})`); g.addColorStop(1, 'rgba(55,45,35,0)');
    x.fillStyle = g; x.fillRect(0, 0, this.wp, this.hp);
    g = x.createLinearGradient(0, 0, 0, this.hp * 0.18);
    g.addColorStop(0, `rgba(40,38,35,${0.35 * amount})`); g.addColorStop(1, 'rgba(40,38,35,0)');
    x.fillStyle = g; x.fillRect(0, 0, this.wp, this.hp);
    for (let i = 0; i < 60 * amount; i++) {
      const X = r() * this.wp, Y = r() * this.hp * 0.7, w = 1 + r() * 4, h = 10 + r() * 60;
      x.fillStyle = `rgba(60,50,40,${0.05 + r() * 0.08 * amount})`;
      x.fillRect(X, Y, w, h);
    }
  }
  textures() {
    return { map: texFrom(this.c), roughnessMap: texFrom(this.rc, { srgb: false }) };
  }
}
/** Front-elevation painter for end caps: x in [-W/2,W/2], y above body bottom. */
class FrontPainter extends Painter {
  constructor(W, H, px = 512) { super(W, H, px, Math.round((px * H) / W)); this.W = W; }
  X(x) { return (x + this.W / 2) * this.sx; }
  rectX(x0, x1, y0, y1, color, rough = null, r = 0) { this.rect(x0, x1, y0, y1, color, rough, r); }
}
function gray(v) { const c = Math.round(clamp(v, 0, 1) * 255); return `rgb(${c},${c},${c})`; }

/* =====================================================================
 * Shared materials
 * ===================================================================== */
export const TRAIN_TEX = { rust: null, metal: null };
export function setTrainTextures(t) { Object.assign(TRAIN_TEX, t); MAT = null; }
/** Glossy clear-coated paint (reflects the real HDRI sky). */
function paintMat(t, metal = 0.15) {
  return new THREE.MeshPhysicalMaterial({ map: t.map, roughnessMap: t.roughnessMap, roughness: 1, metalness: metal, clearcoat: 0.75, clearcoatRoughness: 0.16 });
}
let MAT = null;
function mats() {
  if (MAT) return MAT;
  const R = TRAIN_TEX.rust, Mt = TRAIN_TEX.metal;
  const S = ({ rusty, plate, ...o }) => new THREE.MeshStandardMaterial({ ...(rusty && R ? { normalMap: R.normalMap, roughnessMap: R.roughnessMap } : plate && Mt ? { normalMap: Mt.normalMap } : {}), ...o });
  MAT = {
    dark: S({ color: 0x2a2b2e, roughness: 0.85, metalness: 0.45, rusty: true }),
    under: S({ color: 0x24221f, roughness: 0.95, metalness: 0.3, rusty: true }),
    steel: S({ color: 0x777b80, roughness: 0.42, metalness: 0.8 }),
    roof: S({ color: 0x8a8d90, roughness: 0.7, metalness: 0.5, plate: true }),
    rubber: S({ color: 0x151515, roughness: 0.95, metalness: 0 }),
    yellow: S({ color: 0xd9b52c, roughness: 0.55, metalness: 0.2 }),
    insul: S({ color: 0x6b3b2a, roughness: 0.4, metalness: 0.1 }),
    wheel: S({ color: 0x5a524a, roughness: 0.6, metalness: 0.7, rusty: true }),
    grey: S({ color: 0x5b5e62, roughness: 0.75, metalness: 0.35, plate: true }),
    white: S({ color: 0xe6e8e6, roughness: 0.4, metalness: 0.1 }),
  };
  return MAT;
}

/* =====================================================================
 * Bogies
 * ===================================================================== */
function bogieGeometry(type, gauge) {
  const parts = [];
  const gx = gauge / 2 + 0.035;
  let wb = 2.6, r = 0.46, axles = 2, frameW = gauge / 2 + 0.12;
  if (type === 'hsr') { wb = 2.5; r = 0.43; }
  if (type === 'coach') { wb = 2.5; r = 0.44; }
  if (type === 'loco') { wb = 2.65; r = 0.625; }
  if (type === 'loco3') { wb = 2.0; r = 0.53; axles = 3; frameW = gauge / 2 + 0.2; }
  if (type === 'freight') { wb = 1.78; r = 0.42; frameW = gauge / 2 + 0.13; }
  if (type === 'toy') { wb = 1.25; r = 0.3; frameW = gauge / 2 + 0.16; }
  if (type === 'toyaxle') { wb = 0; r = 0.36; axles = 1; frameW = gauge / 2 + 0.16; }
  const zs = axles === 1 ? [0] : axles === 2 ? [-wb / 2, wb / 2] : [-wb, 0, wb];
  for (const z of zs) {
    parts.push(cylG(0.075, gauge + 0.35, 0, r, z, 'x', 10)); // axle
    for (const sx of [-1, 1]) {
      parts.push(cylG(r, 0.13, sx * gx, r, z, 'x', 22)); // wheel
      parts.push(cylG(r * 0.55, 0.16, sx * gx, r, z, 'x', 14)); // hub
      parts.push(boxG(0.22, 0.24, 0.36, sx * (frameW + 0.06), r, z)); // axle box
    }
  }
  const span = (zs[zs.length - 1] - zs[0]) + 1.2;
  const fh = type === 'freight' ? 0.45 : 0.32;
  for (const sx of [-1, 1]) {
    if (type === 'freight') {
      // three-piece truck side frame with arch
      parts.push(boxG(0.16, 0.18, span, sx * frameW, r + 0.18, 0));
      parts.push(boxG(0.16, 0.16, span * 0.75, sx * frameW, r - 0.15, 0));
      parts.push(boxG(0.16, 0.5, 0.6, sx * frameW, r, 0));
    } else {
      parts.push(boxG(0.16, fh, span, sx * frameW, r + 0.12, 0));
      for (const z of zs) parts.push(cylG(0.11, 0.3, sx * frameW, r + 0.38, z, 'y', 10)); // springs
      parts.push(boxG(0.3, 0.25, 0.35, sx * (frameW + 0.12), r + 0.05, (zs[0] + (zs[1] ?? zs[0])) / 2 + (axles === 1 ? 0.3 : 0.6))); // damper/brake unit
    }
  }
  parts.push(boxG(gauge + 0.3, 0.25, 0.5, 0, r + 0.25, 0)); // bolster / transom
  if (type === 'loco' || type === 'loco3') {
    for (let i = 0; i < zs.length; i++) parts.push(boxG(0.9, 0.55, 0.6, 0, r, zs[i] + (i === 0 ? 0.55 : -0.55) * (axles === 3 && i === 1 ? 0 : 1)));
  }
  const g = mergeGeometries(parts);
  return g;
}

/* =====================================================================
 * Pantograph (single-arm, raised to contact wire height)
 * ===================================================================== */
function pantographParts(roofY, wireH, z0, parts, dir = 1) {
  const M = mats();
  const y0 = roofY + 0.35, yh = wireH - 0.02;
  parts.push({ g: boxG(1.1, 0.06, 1.6, 0, roofY + 0.28, z0), m: M.steel });
  for (const sx of [-0.45, 0.45]) for (const sz of [-0.6, 0.6]) parts.push({ g: cylG(0.07, 0.3, sx, roofY + 0.12, z0 + sz, 'y', 8), m: M.insul });
  const knee = [0, y0 + (yh - y0) * 0.55, z0 + dir * 1.25];
  for (const sx of [-0.25, 0.25]) parts.push({ g: beamG([sx, y0, z0 - dir * 0.7], [sx * 0.2, knee[1], knee[2]], 0.06), m: M.steel });
  parts.push({ g: beamG(knee, [0, yh - 0.12, z0 - dir * 0.1], 0.05), m: M.steel });
  parts.push({ g: boxG(1.6, 0.05, 0.08, 0, yh - 0.06, z0 - dir * 0.1), m: M.dark });
  parts.push({ g: boxG(1.9, 0.03, 0.05, 0, yh - 0.015, z0 - dir * 0.1 + 0.08), m: M.steel });
  parts.push({ g: boxG(1.9, 0.03, 0.05, 0, yh - 0.015, z0 - dir * 0.1 - 0.08), m: M.steel });
}

/* =====================================================================
 * Car kinds
 * ===================================================================== */
const KIND_CACHE = new Map();

function finishKind(parts, extra) {
  // merge per material
  const byMat = new Map();
  for (const p of parts) {
    if (!byMat.has(p.m)) byMat.set(p.m, []);
    byMat.get(p.m).push(p.g);
  }
  const meshes = [];
  for (const [m, gs] of byMat) {
    const g = gs.length === 1 ? gs[0] : mergeGeometries(gs.map((x) => (x.index ? x : x)));
    meshes.push({ g, m });
  }
  return { meshes, ...extra };
}

// ---------------------------------------------------------------- Mumbai EMU
function kindIN(car, opts) {
  const M = mats();
  const L = car.len;
  const P = [[0, 1.0], [1.7, 1.0], [1.8, 1.08], [1.83, 1.25], [1.83, 3.55], [1.78, 3.8], [1.55, 4.02], [1.0, 4.14], [0, 4.18]];
  const lo = loft(P, L, flatSections(L), (z, L) => ({ sx: edgeRound(z, L), sy: 1 - (1 - edgeRound(z, L)) * 0.4 }));
  const H = lo.H;
  const ac = car.livery?.key === 'ac';
  const C = ac ? { body: '#f1f2f0', band: '#1f4fa0', line: '#e53935', front: '#1f4fa0' } : { body: '#e7e0cf', band: '#5a3486', line: '#7a2131', front: '#6e1d2a' };
  const pt = new Painter(L, H);
  pt.fill(C.body, 0.45);
  pt.rect(0, L, 2.78, H, '#8c8e8b', 0.7);
  pt.rect(0, L, 2.6, 2.7, C.band, 0.4);
  pt.rect(0, L, 0.35, 0.62, C.band, 0.4);
  pt.rect(0, L, 0.66, 0.72, C.line, 0.4);
  pt.rect(0, L, 0, 0.12, '#3a3532', 0.8);
  const cabLen = 2.4;
  const z0 = car.cabF ? cabLen : 0.3, z1 = car.cabR ? L - cabLen : L - 0.3;
  const span = z1 - z0;
  const doors = [z0 + span * 0.12, z0 + span * 0.5, z0 + span * 0.88];
  const dw = 1.3;
  // windows between doors
  const gaps = [[z0 + 0.2, doors[0] - dw / 2 - 0.2], [doors[0] + dw / 2 + 0.2, doors[1] - dw / 2 - 0.2], [doors[1] + dw / 2 + 0.2, doors[2] - dw / 2 - 0.2], [doors[2] + dw / 2 + 0.2, z1 - 0.2]];
  for (const [a, b] of gaps) {
    const n = Math.max(1, Math.floor((b - a + 0.3) / 1.4));
    const w = 1.05, sp = (b - a - n * w) / (n + 1);
    for (let i = 0; i < n; i++) {
      const wz = a + sp + i * (w + sp);
      pt.glass(wz, wz + w, 0.95, 2.05, 0.06, ['#3c4652', '#101318']);
      for (const by of [1.25, 1.5, 1.75]) pt.rect(wz, wz + w, by, by + 0.035, '#b9bcbf', 0.45);
    }
  }
  for (const dz of doors) {
    pt.rect(dz - dw / 2, dz + dw / 2, 0.2, 2.3, '#16181c', 0.9, 0.04);
    const x = pt.x, X = pt.X(dz - dw / 2), Y = pt.Y(2.3);
    const g = x.createLinearGradient(0, Y, 0, pt.Y(0.2));
    g.addColorStop(0, 'rgba(210,205,180,0.35)'); g.addColorStop(0.5, 'rgba(60,60,60,0.1)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(X, Y, dw * pt.sx, 2.1 * pt.sy);
    pt.rect(dz - 0.025, dz + 0.025, 0.2, 2.3, '#c9a227', 0.4);
    pt.outline(dz - dw / 2, dz + dw / 2, 0.2, 2.3, '#9da0a3', 0.05, 0.04);
  }
  const cabSide = (front) => {
    const f = (z) => (front ? z : L - z);
    const zz = (a, b) => (front ? [f(a), f(b)] : [f(b), f(a)]);
    let [a, b] = zz(0.35, 1.25); pt.glass(a, b, 1.15, 2.05, 0.06);
    [a, b] = zz(1.45, 2.15); pt.outline(a, b, 0.25, 2.3, '#4a4a4a', 0.03, 0.03);
    [a, b] = zz(1.55, 2.05); pt.glass(a, b, 1.3, 2.0, 0.04);
  };
  if (car.cabF) cabSide(true);
  if (car.cabR) cabSide(false);
  pt.text(`${5000 + (opts.idx || 0) * 3 + 21}${car.motor ? 'M' : 'T'}`, 0.8 + (car.cabF ? cabLen : 0), 2.42, 0.13, '#222');
  pt.grime(1.15, 11 + (opts.idx || 0));
  const tex = pt.textures();
  const paint = paintMat(tex, 0.15);
  const parts = [{ g: lo.body, m: paint }];
  // cab ends
  const front = (cap, isFront) => {
    const fp = new FrontPainter(lo.W, H);
    fp.fill(C.body, 0.45);
    fp.rectX(-2, 2, 0, 0.6, C.front, 0.5);
    fp.rectX(-2, 2, 0.35, 0.62, C.band, 0.4);
    fp.rectX(-2, 2, 2.78, H, '#8c8e8b', 0.7);
    for (const [a, b] of opts.spec.cab.windows) fp.glass(a, b, 1.45, 2.42, 0.08, ['#556170', '#0e1116']);
    fp.rectX(-0.95, 0.35, 2.55, 2.85, '#0b0b0b', 0.3, 0.03);
    fp.x.save(); fp.x.fillStyle = '#ffb21a'; fp.x.font = `bold ${Math.round(0.22 * fp.sy)}px monospace`; fp.x.textAlign = 'center'; fp.x.textBaseline = 'middle';
    fp.x.fillText(isFront ? (opts.dest || 'DADAR   S') : 'CHURCHGATE', fp.X(-0.3), fp.Y(2.7)); fp.x.restore();
    fp.rectX(0.55, 0.95, 2.52, 2.9, '#555', 0.3, 0.2);
    for (const sx of [-1.3, 1.3]) fp.rectX(sx - 0.14, sx + 0.14, 0.82, 1.08, '#444', 0.3, 0.1);
    fp.x.strokeStyle = '#222'; fp.x.lineWidth = 3;
    for (const [a] of opts.spec.cab.windows) { fp.x.beginPath(); fp.x.moveTo(fp.X(a + 0.2), fp.Y(1.5)); fp.x.lineTo(fp.X(a + 0.9), fp.Y(2.3)); fp.x.stroke(); }
    fp.grime(1.0, 5);
    const t = fp.textures();
    const m = paintMat(t, 0.15);
    parts.push({ g: cap, m });
  };
  if (car.cabF) front(lo.capF, true); else parts.push({ g: lo.capF, m: M.dark });
  if (car.cabR) front(lo.capR, false); else parts.push({ g: lo.capR, m: M.dark });
  // roof ventilators
  for (let z = 2.5; z < L - 2; z += 2.2) parts.push({ g: boxG(0.55, 0.14, 0.55, 0, 4.2, z - L / 2), m: M.roof });
  // underframe equipment
  parts.push({ g: boxG(2.6, 0.12, L - 1.2, 0, 1.0, 0), m: M.under });
  const nEq = car.motor ? 5 : 3;
  for (let i = 0; i < nEq; i++) parts.push({ g: boxG(1.6 + (i % 2) * 0.5, 0.45, 1.2, 0, 0.72, -L / 2 + 5 + i * ((L - 10) / Math.max(1, nEq - 1))), m: M.dark });
  // gangway/coupler
  for (const sgn of [-1, 1]) {
    const cab = sgn < 0 ? car.cabF : car.cabR;
    parts.push({ g: boxG(0.25, 0.25, 0.7, 0, 1.0, sgn * (L / 2 + 0.2)), m: M.dark });
    if (cab) {
      parts.push({ g: boxG(2.7, 0.12, 0.7, 0, 0.42, sgn * (L / 2 + 0.05), sgn * -0.5), m: M.dark }); // pilot
      parts.push({ g: boxG(0.5, 0.35, 0.12, 0, 4.15, sgn * (L / 2 - 0.4)), m: M.roof }); // horn
    }
  }
  if (car.panto) pantographParts(4.1, opts.wireH, -L / 2 + 4.2, parts, 1);
  const lamps = [];
  if (car.cabF) lamps.push({ end: -1, head: [[0.75, 3.71]], marker: [[-1.3, 1.95], [1.3, 1.95]] });
  if (car.cabR) lamps.push({ end: 1, head: [[-0.75, 3.71]], marker: [[1.3, 1.95], [-1.3, 1.95]] });
  return finishKind(parts, { lamps, roofY: 4.18 });
}

// ---------------------------------------------------------------- Japanese HSR
function kindJP(car, opts) {
  const M = mats();
  const L = car.len;
  const P = [[0, 0.75], [1.45, 0.75], [1.6, 0.92], [1.68, 1.35], [1.69, 2.2], [1.62, 2.75], [1.4, 3.18], [0.95, 3.42], [0, 3.52]];
  const Ln = 10.7;
  const nose = (d) => {
    const t = clamp(d / Ln, 0, 1);
    return { sx: 0.2 + 0.8 * (1 - Math.pow(1 - t, 2.3)), sy: 0.14 + 0.86 * Math.pow(t, 0.72) };
  };
  const secs = [];
  if (car.cabF) for (let i = 0; i <= 34; i++) secs.push(Ln * Math.pow(i / 34, 1.5));
  else secs.push(0, 0.05, 0.2, 0.45);
  for (let z = 12; z < L - 12; z += 3) secs.push(z);
  if (car.cabR) for (let i = 34; i >= 0; i--) secs.push(L - Ln * Math.pow(i / 34, 1.5));
  else secs.push(L - 0.45, L - 0.2, L - 0.05, L);
  const sections = [...new Set(secs.map((z) => +z.toFixed(3)))].sort((a, b) => a - b);
  const lo = loft(P, L, sections, (z, L) => {
    if (car.cabF && z < Ln) return nose(z);
    if (car.cabR && z > L - Ln) return nose(L - z);
    const e = edgeRound(z, L, 0.6);
    return { sx: e, sy: 1 - (1 - e) * 0.3 };
  });
  const H = lo.H;
  const stripe = car.livery?.key === 'gold' ? '#a8792a' : '#1b3c8f';
  const pt = new Painter(L, H, 2048, 256);
  pt.fill('#f1f2ee', 0.32);
  pt.rect(0, L, 0, 0.32, '#c4c8cc', 0.5);
  pt.rect(0, L, 0.98, 1.16, stripe, 0.3);
  pt.rect(0, L, 0.9, 0.94, stripe, 0.3);
  const ws = car.cabF ? Ln + 2.2 : 3.2, we = car.cabR ? L - Ln - 2.2 : L - 3.2;
  // doors
  const doorAt = [];
  if (!car.cabF) doorAt.push(1.0); else doorAt.push(Ln + 0.6);
  if (!car.cabR) doorAt.push(L - 2.0);
  for (const dz of doorAt) {
    pt.outline(dz, dz + 1.0, 0.35, 2.25, 'rgba(90,95,100,0.9)', 0.025, 0.08);
    pt.glass(dz + 0.3, dz + 0.7, 1.4, 1.95, 0.08);
  }
  for (let z = ws; z + 1.3 < we; z += 1.95) pt.glass(z, z + 1.32, 1.42, 2.02, 0.12, ['#59626e', '#1a1f26']);
  if (car.cabF) {
    // cockpit canopy glass wraps the nose shoulder
    const x = pt.x;
    const g = x.createLinearGradient(0, pt.Y(3.5), 0, pt.Y(2.0));
    g.addColorStop(0, '#2a3340'); g.addColorStop(1, '#07090c');
    x.fillStyle = g; x.beginPath();
    x.moveTo(pt.X(5.6), pt.Y(3.52)); x.lineTo(pt.X(8.6), pt.Y(3.52)); x.lineTo(pt.X(8.4), pt.Y(2.15));
    x.quadraticCurveTo(pt.X(7.0), pt.Y(1.95), pt.X(6.1), pt.Y(2.45)); x.closePath(); x.fill();
    pt.rx.fillStyle = gray(0.05); pt.rx.fillRect(pt.X(5.5), pt.Y(3.52), 3.2 * pt.sx, 1.6 * pt.sy);
    pt.rect(0.0, 0.35, 0.35, 1.2, '#2b2f35', 0.3);
  }
  if (car.cabR) {
    const x = pt.x;
    const g = x.createLinearGradient(0, pt.Y(3.5), 0, pt.Y(2.0));
    g.addColorStop(0, '#2a3340'); g.addColorStop(1, '#07090c');
    x.fillStyle = g; x.beginPath();
    x.moveTo(pt.X(L - 5.6), pt.Y(3.52)); x.lineTo(pt.X(L - 8.6), pt.Y(3.52)); x.lineTo(pt.X(L - 8.4), pt.Y(2.15));
    x.quadraticCurveTo(pt.X(L - 7.0), pt.Y(1.95), pt.X(L - 6.1), pt.Y(2.45)); x.closePath(); x.fill();
    pt.rx.fillStyle = gray(0.05); pt.rx.fillRect(pt.X(L - 8.7), pt.Y(3.52), 3.2 * pt.sx, 1.6 * pt.sy);
  }
  pt.text(`${(opts.idx || 0) + 1}`, car.cabF ? Ln + 1.9 : 2.5, 2.35, 0.2, '#30343a');
  pt.grime(0.25, 3 + (opts.idx || 0));
  const tex = pt.textures();
  const paint = paintMat(tex, 0.12);
  const parts = [{ g: lo.body, m: paint }];
  parts.push({ g: lo.capF, m: car.cabF ? paint : M.rubber });
  parts.push({ g: lo.capR, m: car.cabR ? paint : M.rubber });
  // full-width gangway covers
  if (!car.cabR) parts.push({ g: boxG(2.95, 2.75, 0.62, 0, 2.05, L / 2 + 0.28), m: M.rubber });
  // underfloor + skirts
  parts.push({ g: boxG(2.9, 0.15, L - (car.cabF ? Ln : 1) - (car.cabR ? Ln : 1), 0, 0.82, ((car.cabF ? Ln : 1) - (car.cabR ? Ln : 1)) / 2), m: M.under });
  if (car.panto) {
    pantographParts(3.52, opts.wireH, -L / 2 + 8, parts, 1);
    parts.push({ g: boxG(0.4, 0.5, 3.4, 1.1, 3.55, -L / 2 + 8), m: M.white });
    parts.push({ g: boxG(0.4, 0.5, 3.4, -1.1, 3.55, -L / 2 + 8), m: M.white });
  }
  const lamps = [];
  if (car.cabF) lamps.push({ end: -1, nose: true, head: [[-0.17, 0.97, -0.03], [0.17, 0.97, -0.03]], marker: [] });
  if (car.cabR) lamps.push({ end: 1, nose: true, head: [[0.17, 0.97, -0.03], [-0.17, 0.97, -0.03]], marker: [] });
  return finishKind(parts, { lamps, roofY: 3.52 });
}

// ---------------------------------------------------------------- German loco
function kindDELoco(car, opts) {
  const M = mats();
  const L = car.len;
  const P = [[0, 1.15], [1.38, 1.15], [1.49, 1.28], [1.49, 3.6], [1.44, 3.92], [1.25, 4.15], [0.7, 4.24], [0, 4.26]];
  const rake = 0.55, rakeY = 2.6;
  const sec = flatSections(L, [0.12, 0.25, 0.4, 0.55, L - 0.55, L - 0.4, L - 0.25, L - 0.12]);
  const lo = loft(P, L, sec, (z, L) => ({ sx: edgeRound(z, L, 1.4), sy: 1, rakeF: rake, rakeR: rake, rakeY }));
  const H = lo.H;
  const pal = { body: '#bf111b', grille: '#8f1016', slat: '#3b0b0e', num: '147 563', band: null, ...(car.pal || {}) };
  const pt = new Painter(L, H);
  pt.fill(pal.body, 0.38);
  if (pal.band) pt.rect(0, L, 0.62, 0.8, pal.band, 0.4);
  pt.rect(0, L, 0, 0.32, '#3b3e42', 0.6);
  pt.rect(0, L, 2.86, H, '#9b9fa3', 0.55);
  for (const front of [true, false]) {
    const f = (z) => (front ? z : L - z);
    const zz = (a, b) => (front ? [f(a), f(b)] : [f(b), f(a)]);
    let [a, b] = zz(0.75, 1.55); pt.glass(a, b, 1.75, 2.55, 0.06);
    [a, b] = zz(1.75, 2.5); pt.outline(a, b, 0.25, 2.65, 'rgba(40,10,10,0.7)', 0.03, 0.04);
    [a, b] = zz(1.85, 2.4); pt.glass(a, b, 1.75, 2.45, 0.04);
  }
  for (let z = 4.2; z < L - 4.3; z += 1.75) {
    pt.rect(z, z + 1.45, 1.55, 2.6, pal.grille, 0.45, 0.04);
    for (let y = 1.6; y < 2.55; y += 0.075) pt.rect(z + 0.04, z + 1.41, y, y + 0.03, pal.slat, 0.6);
  }
  pt.text(pal.num + '-1', 3.0, 1.02, 0.17, '#f2f2f2');
  pt.grime(0.6, 21);
  const tex = pt.textures();
  const paint = paintMat(tex, 0.2);
  const parts = [{ g: lo.body, m: paint }];
  const fp = new FrontPainter(lo.W, H);
  fp.fill(pal.body, 0.38);
  if (pal.band) fp.rectX(-2, 2, 0.62, 0.8, pal.band, 0.4);
  fp.rectX(-2, 2, 0, 0.45, '#3b3e42', 0.6);
  fp.glass(-1.25, 1.25, 1.7, 2.6, 0.12, ['#5b6876', '#0d1015']);
  fp.rectX(-0.04, 0.04, 1.7, 2.6, '#222', 0.4);
  for (const sx of [-0.95, 0.95]) fp.rectX(sx - 0.2, sx + 0.2, 0.75, 1.0, '#ddd', 0.2, 0.06);
  fp.rectX(-0.16, 0.16, 2.72, 2.92, '#ddd', 0.2, 0.05);
  fp.x.fillStyle = '#f4f4f4'; fp.x.font = `bold ${Math.round(0.14 * fp.sy)}px Arial`; fp.x.textAlign = 'center';
  fp.x.fillText(pal.num, fp.X(0), fp.Y(1.35));
  fp.grime(0.6, 2);
  const ft = fp.textures();
  const fm = paintMat(ft, 0.2);
  parts.push({ g: lo.capF, m: fm }, { g: lo.capR, m: fm });
  for (const sgn of [-1, 1]) {
    for (const sx of [-0.875, 0.875]) {
      parts.push({ g: cylG(0.09, 0.55, sx, 1.06, sgn * (L / 2 + 0.25), 'z', 10), m: M.steel });
      parts.push({ g: cylG(0.22, 0.05, sx, 1.06, sgn * (L / 2 + 0.53), 'z', 18), m: M.steel });
    }
    parts.push({ g: boxG(2.9, 0.35, 0.25, 0, 1.06, sgn * (L / 2 + 0.05)), m: M.dark });
    parts.push({ g: boxG(0.3, 0.12, 0.4, 0, 1.06, sgn * (L / 2 + 0.3)), m: M.dark });
  }
  parts.push({ g: boxG(2.7, 0.55, 5.0, 0, 0.92, 0), m: M.dark }); // transformer
  pantographParts(4.26, opts.wireH, -L / 2 + 4.0, parts, 1);
  parts.push({ g: boxG(1.0, 0.25, 5.5, 0, 4.36, 0), m: M.roof });
  const lamps = [
    { end: -1, head: [[-0.95, 2.02], [0.95, 2.02], [0, 3.97]], marker: [] },
    { end: 1, head: [[0.95, 2.02], [-0.95, 2.02], [0, 3.97]], marker: [] },
  ];
  return finishKind(parts, { lamps, roofY: 4.26, rakeY: rakeY, rake });
}

// ---------------------------------------------------------------- German double-deck coach / control car
function kindDEDD(car, opts) {
  const M = mats();
  const L = car.len;
  const P = [[0, 0.55], [1.3, 0.55], [1.39, 0.68], [1.4, 1.1], [1.4, 4.0], [1.32, 4.32], [1.05, 4.53], [0.5, 4.62], [0, 4.63]];
  const endLen = 3.6, lift = 0.62;
  const extra = [endLen - 0.4, endLen, endLen + 0.01, L - endLen, L - endLen + 0.4, L - endLen - 0.01];
  const isCab = car.cabR;
  const sec = flatSections(L, isCab ? [...extra, L - 0.12, L - 0.25, L - 0.4, L - 0.6, L - 0.8, L - 1.0] : extra);
  const lo = loft(P, L, sec, (z, L) => {
    const d = Math.min(z, L - z);
    const lf = d < endLen ? lift * clamp((endLen - d) / 0.4, 0, 1) : 0;
    const e = isCab && z > L - 2 ? 1 - 0.06 * (1 - clamp((L - z) / 2, 0, 1)) : edgeRound(z, L, 0.8);
    return { sx: e, sy: 1, lift: lf, rakeR: isCab ? 1.1 : 0, rakeY: 2.6 };
  });
  const H = lo.H;
  const pt = new Painter(L, H, 2048, 320);
  pt.fill('#c51a22', 0.4);
  pt.rect(0, L, 1.6, 2.05, '#dcdfe0', 0.4);
  pt.rect(0, L, 3.85, H, '#a7abae', 0.55);
  // lower and upper deck windows
  for (let z = endLen + 1.9; z < L - endLen - 1.5; z += 1.85) {
    pt.glass(z, z + 1.55, 0.6, 1.4, 0.1);
    pt.glass(z, z + 1.55, 2.25, 3.15, 0.1);
  }
  for (const [a, b] of [[0.4, endLen - 0.3], [L - endLen + 0.3, L - (isCab ? 2.6 : 0.4)]]) if (b > a + 0.5) pt.glass(a, b, 1.65, 2.5, 0.1);
  for (const dz of [endLen + 0.15, L - endLen - 1.65]) {
    pt.rect(dz, dz + 1.5, 0.08, 2.0, '#9ea2a5', 0.35, 0.05);
    pt.glass(dz + 0.12, dz + 0.72, 0.6, 1.85, 0.05);
    pt.glass(dz + 0.78, dz + 1.38, 0.6, 1.85, 0.05);
    pt.rect(dz + 1.52, dz + 1.62, 1.0, 1.1, '#e3e64a', 0.4, 0.04);
  }
  if (isCab) {
    pt.glass(L - 2.3, L - 1.3, 2.4, 3.2, 0.06);
  }
  pt.text('DB Regio', 0, 0, 0.01, 'rgba(0,0,0,0)');
  pt.grime(0.55, 33 + (opts.idx || 0));
  const tex = pt.textures();
  const paint = paintMat(tex, 0.15);
  const parts = [{ g: lo.body, m: paint }];
  parts.push({ g: lo.capF, m: M.rubber });
  if (isCab) {
    const fp = new FrontPainter(lo.W, H);
    fp.fill('#c51a22', 0.4);
    fp.rectX(-2, 2, 0, 0.7, '#3b3e42', 0.6);
    fp.glass(-1.15, 1.15, 2.2, 3.15, 0.14, ['#5b6876', '#0d1015']);
    fp.rectX(-2, 2, 3.85, H, '#a7abae', 0.55);
    for (const sx of [-0.85, 0.85]) fp.rectX(sx - 0.18, sx + 0.18, 1.1, 1.32, '#ddd', 0.2, 0.06);
    fp.grime(0.5, 4);
    const ft = fp.textures();
    parts.push({ g: lo.capR, m: paintMat(ft, 0.2) });
  } else {
    parts.push({ g: lo.capR, m: M.rubber });
    parts.push({ g: boxG(1.3, 2.2, 0.8, 0, 2.4, L / 2 + 0.35), m: M.rubber });
  }
  for (const sgn of [-1, 1]) {
    for (const sx of [-0.875, 0.875]) {
      parts.push({ g: cylG(0.09, 0.5, sx, 1.06, sgn * (L / 2 + 0.2), 'z', 10), m: M.steel });
      parts.push({ g: cylG(0.2, 0.05, sx, 1.06, sgn * (L / 2 + 0.45), 'z', 16), m: M.steel });
    }
  }
  parts.push({ g: boxG(2.2, 0.35, 8, 0, 0.42, 0), m: M.dark });
  const lamps = [];
  if (isCab) lamps.push({ end: 1, head: [[0.85, 1.76], [-0.85, 1.76], [0, 4.0]], marker: [] });
  return finishKind(parts, { lamps, roofY: 4.63 });
}

// ---------------------------------------------------------------- US diesel loco
function kindUSLoco(car, opts) {
  const M = mats();
  const L = car.len;
  const deckY = 1.82;
  const parts = [];
  const green = '#1f4a34', cream = '#e3c45c';
  // underframe + deck
  parts.push({ g: boxG(3.1, 0.42, L, 0, deckY - 0.21, 0), m: M.dark });
  parts.push({ g: boxG(3.12, 0.12, L - 0.2, 0, deckY - 0.06, 0), m: new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.7, metalness: 0.4 }) });
  // long hood
  const hz0 = 5.0, hL = L - hz0 - 0.4;
  const HP = [[0, deckY], [1.2, deckY], [1.25, deckY + 0.1], [1.25, 4.2], [1.12, 4.42], [0.8, 4.52], [0, 4.55]];
  const hsec = flatSections(hL, [hL - 4.6, hL - 4.0]);
  const hood = loft(HP, hL, hsec, (z) => ({ sx: z > hL - 4.2 ? 1.18 : z > hL - 4.6 ? 1 + 0.18 * ((z - (hL - 4.6)) / 0.4) : 1, sy: 1 }));
  hood.body.translate(0, 0, -L / 2 + hz0 + hL / 2);
  hood.capF.translate(0, 0, -L / 2 + hz0 + hL / 2); hood.capR.translate(0, 0, -L / 2 + hz0 + hL / 2);
  const hp = new Painter(hL, 4.55 - deckY, 2048, 256);
  hp.fill(green, 0.4);
  hp.rect(0, hL, 0.85, 1.0, cream, 0.4);
  for (let z = 0.3; z < hL - 4.5; z += 1.25) hp.outline(z, z + 1.12, 0.12, 2.25, 'rgba(0,0,0,0.45)', 0.02, 0.03);
  for (let z = hL - 4.2; z < hL - 0.2; z += 0.06) hp.rect(z, z + 0.03, 1.1, 2.3, 'rgba(10,20,15,0.6)', 0.6);
  hp.grime(1.2, 41);
  const ht = hp.textures();
  const hoodM = paintMat(ht, 0.2);
  parts.push({ g: hood.body, m: hoodM }, { g: hood.capF, m: M.dark }, { g: hood.capR, m: hoodM });
  // cab
  const cz0 = 1.85, cL = 3.15;
  const CP = [[0, deckY], [1.5, deckY], [1.55, deckY + 0.1], [1.55, 4.45], [1.45, 4.62], [0.9, 4.7], [0, 4.72]];
  const cab = loft(CP, cL, flatSections(cL, [0.15, 0.3, 0.45]), (z, L) => ({ sx: 1, sy: 1, rakeF: 0.42, rakeY: 3.3 }));
  for (const g of [cab.body, cab.capF, cab.capR]) g.translate(0, 0, -L / 2 + cz0 + cL / 2);
  const cp = new Painter(cL, 4.72 - deckY, 512, 256);
  cp.fill(green, 0.4);
  cp.rect(0, cL, 0.85, 1.0, cream, 0.4);
  cp.glass(0.55, 1.45, 1.55, 2.4, 0.05);
  cp.glass(1.6, 2.65, 1.55, 2.4, 0.05);
  cp.rect(0, cL, 2.6, 2.9, '#16181a', 0.6);
  cp.grime(0.9, 42);
  const ct = cp.textures();
  const cabM = paintMat(ct, 0.2);
  const fp = new FrontPainter(cab.W, 4.72 - deckY);
  fp.fill(green, 0.4);
  for (const [a, b] of opts.spec.cab.windows) fp.glass(a, b, 1.62, 2.43, 0.06, ['#5b6876', '#0d1015']);
  fp.rectX(-0.6, 0.6, 2.55, 2.82, '#0b0b0b', 0.3, 0.04);
  fp.x.fillStyle = '#f5f5f5'; fp.x.font = `bold ${Math.round(0.22 * fp.sy)}px Arial`; fp.x.textAlign = 'center'; fp.x.textBaseline = 'middle';
  fp.x.fillText(opts.idx === 1 ? '4413' : '4412', fp.X(0), fp.Y(2.69));
  fp.rectX(-2, 2, 0.85, 1.0, cream, 0.4);
  fp.grime(0.8, 6);
  const ft = fp.textures();
  parts.push({ g: cab.body, m: cabM }, { g: cab.capF, m: paintMat(ft, 0.2) }, { g: cab.capR, m: cabM });
  // short nose
  const nL = 1.6;
  const NP = [[0, deckY], [1.4, deckY], [1.45, deckY + 0.1], [1.45, 3.05], [1.3, 3.25], [0, 3.32]];
  const nose = loft(NP, nL, flatSections(nL, [0.1, 0.25, 0.4, 0.6, 0.8]), () => ({ rakeF: 0.85, rakeY: 2.3 }));
  for (const g of [nose.body, nose.capF, nose.capR]) g.translate(0, 0, -L / 2 + 0.25 + nL / 2);
  const np = new Painter(nL, 3.32 - deckY, 256, 128);
  np.fill(cream, 0.4);
  for (let i = -2; i < 6; i++) { np.x.fillStyle = green; np.x.beginPath(); const X = np.X(i * 0.45); np.x.moveTo(X, 0); np.x.lineTo(X + 30, 0); np.x.lineTo(X + 70, 128); np.x.lineTo(X + 40, 128); np.x.fill(); }
  np.grime(1, 7);
  const nt = np.textures();
  const noseM = paintMat(nt, 0.2);
  parts.push({ g: nose.body, m: noseM }, { g: nose.capF, m: noseM });
  // fuel tank, pilots, steps, handrails
  parts.push({ g: boxG(2.7, 1.05, 7.6, 0, 1.0, 0.6), m: M.dark });
  for (const sgn of [-1, 1]) {
    parts.push({ g: boxG(3.1, 0.75, 0.3, 0, 1.0, sgn * (L / 2 - 0.1)), m: M.yellow });
    parts.push({ g: boxG(0.35, 0.3, 0.6, 0, 1.0, sgn * (L / 2 + 0.25)), m: M.dark });
    for (const sx of [-1.45, 1.45]) parts.push({ g: boxG(0.08, 1.2, 0.08, sx, 2.4, sgn * (L / 2 - 0.25)), m: M.yellow });
  }
  for (const sx of [-1.52, 1.52]) {
    parts.push({ g: boxG(0.045, 0.045, L - 5.4, sx, 2.86, 2.4), m: M.yellow });
    for (let z = -L / 2 + 5.2; z < L / 2 - 0.3; z += 1.6) parts.push({ g: boxG(0.04, 1.0, 0.04, sx, 2.35, z), m: M.yellow });
  }
  parts.push({ g: boxG(0.9, 0.35, 0.9, 0, 4.7, -L / 2 + 11), m: M.dark }); // exhaust
  parts.push({ g: boxG(2.2, 0.15, 3.2, 0, 4.6, -L / 2 + 7.2), m: M.grey }); // dyn brake hatch
  parts.push({ g: boxG(2.6, 0.08, 4.0, 0, 4.58, L / 2 - 2.5), m: M.grey }); // radiator fans deck
  parts.push({ g: boxG(0.6, 0.25, 0.25, 0.4, 4.85, -L / 2 + 3.0), m: M.steel }); // horn
  const lamps = [{ end: -1, head: [[-0.38, 3.15, 0.95], [0.38, 3.15, 0.95]], ditch: true, marker: [[-1.2, 1.35, 0.05], [1.2, 1.35, 0.05]] }];
  return finishKind(parts, { lamps, roofY: 4.72 });
}

// ---------------------------------------------------------------- US double-stack well car
const CONTAINER_COLORS = [0x8a2a22, 0x1f4f8a, 0x7a7d80, 0xe0e0dc, 0x2c6b3a, 0x9a5a2a, 0xb03a2e, 0x355b6e, 0xc7a23a, 0x6b2d5c, 0x404448, 0xd06a1e];
let CONTAINER_TEX = null;
function containerTex() {
  if (CONTAINER_TEX) return CONTAINER_TEX;
  const [c, x] = makeCanvas(512, 128);
  x.fillStyle = '#d8d8d8'; x.fillRect(0, 0, 512, 128);
  for (let i = 0; i < 512; i += 8) { x.fillStyle = 'rgba(0,0,0,0.18)'; x.fillRect(i, 0, 3, 128); x.fillStyle = 'rgba(255,255,255,0.12)'; x.fillRect(i + 4, 0, 2, 128); }
  x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillRect(0, 0, 512, 6); x.fillRect(0, 122, 512, 6); x.fillRect(0, 0, 8, 128); x.fillRect(504, 0, 8, 128);
  const r = rng(5);
  for (let i = 0; i < 70; i++) { x.fillStyle = `rgba(80,45,20,${0.04 + r() * 0.1})`; x.fillRect(r() * 512, r() * 40, 2 + r() * 6, 20 + r() * 80); }
  CONTAINER_TEX = texFrom(c, { repeat: false });
  return CONTAINER_TEX;
}
const CMAT = new Map();
function containerMat(i) {
  if (!CMAT.has(i)) CMAT.set(i, new THREE.MeshStandardMaterial({ color: CONTAINER_COLORS[i % CONTAINER_COLORS.length], map: containerTex(), roughness: 0.62, metalness: 0.35 }));
  return CMAT.get(i);
}
function kindUSWell(car) {
  const M = mats();
  const L = car.len;
  const parts = [];
  for (const sx of [-1.3, 1.3]) parts.push({ g: boxG(0.3, 0.75, L - 3.2, sx, 0.75, 0), m: M.grey });
  for (const sgn of [-1, 1]) {
    parts.push({ g: boxG(2.9, 0.35, 1.9, 0, 1.15, sgn * (L / 2 - 0.95)), m: M.grey });
    parts.push({ g: boxG(2.9, 0.9, 0.18, 0, 1.25, sgn * (L / 2 - 1.9)), m: M.grey });
    parts.push({ g: boxG(0.3, 0.25, 0.5, 0, 0.95, sgn * (L / 2 + 0.2)), m: M.dark });
  }
  const v = car.variant;
  const c1 = boxG(2.44, 2.9, 12.19, 0, 0.42 + 1.45, 0);
  parts.push({ g: c1, m: containerMat(v) });
  if (v % 7 !== 3) {
    const long = v % 3 === 0;
    parts.push({ g: boxG(2.59, 2.9, long ? 16.15 : 12.19, 0, 3.32 + 1.45, 0), m: containerMat(v + 5) });
  }
  return finishKind(parts, { lamps: car.eot ? [{ end: 1, eot: true, head: [], marker: [[0, 1.5, 0.3]] }] : [], roofY: 6.2 });
}

// ---------------------------------------------------------------- generic modern EMU (Delhi Metro, UK commuter)
function kindEMU(car, opts) {
  const M = mats();
  const L = car.len, cfg = car.cfg;
  const hw = cfg.halfW, yb = cfg.yb, yt = cfg.yt;
  const P = [[0, yb], [hw - 0.12, yb], [hw - 0.02, yb + 0.1], [hw, yb + 0.35], [hw, yt - 0.75], [hw - 0.08, yt - 0.4], [hw - 0.35, yt - 0.12], [hw * 0.5, yt - 0.02], [0, yt]];
  const nose = car.cabF || car.cabR;
  const extra = nose ? [0.1, 0.22, 0.38, 0.55, 0.75, 0.95, L - 0.95, L - 0.75, L - 0.55, L - 0.38, L - 0.22, L - 0.1] : [];
  const lo = loft(P, L, flatSections(L, extra), (z, L) => {
    const df = car.cabF ? z : 99, dr = car.cabR ? L - z : 99, d = Math.min(df, dr);
    if (d < 1.0) { const t = d / 1.0; return { sx: 0.86 + 0.14 * Math.sqrt(t), sy: 0.97 + 0.03 * t, rakeF: car.cabF ? 0.75 : 0, rakeR: car.cabR ? 0.75 : 0, rakeY: yb + 1.2 }; }
    const e = edgeRound(z, L, 0.7); return { sx: e, sy: 1 };
  });
  const H = lo.H, c = cfg.colors;
  const pt = new Painter(L, H);
  pt.fill(c.body, cfg.stainless ? 0.28 : 0.4);
  if (cfg.stainless) for (let z = 0; z < L; z += 0.09) pt.rect(z, z + 0.03, 0.05, H * 0.82, 'rgba(255,255,255,0.08)', null);
  pt.rect(0, L, H - 0.55, H, c.roof, 0.6);
  pt.rect(0, L, 0, 0.18, '#2a2c2e', 0.7);
  if (c.band) pt.rect(0, L, cfg.bandY[0], cfg.bandY[1], c.band, 0.35);
  if (c.band2) pt.rect(0, L, cfg.band2Y[0], cfg.band2Y[1], c.band2, 0.35);
  const cab = cfg.cabLen;
  const z0 = car.cabF ? cab : 0.3, z1 = car.cabR ? L - cab : L - 0.3;
  const nd = cfg.doors, dw = cfg.doorW;
  const doors = []; for (let i = 0; i < nd; i++) doors.push(z0 + ((z1 - z0) * (i + 0.5)) / nd);
  // windows between doors (continuous ribbon on the metro, separate panes on UK stock)
  const wy0 = cfg.winY[0], wy1 = cfg.winY[1];
  const edges = [z0 + 0.25, ...doors.flatMap((d) => [d - dw / 2 - 0.25, d + dw / 2 + 0.25]), z1 - 0.25];
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i], b = edges[i + 1];
    if (b - a < 0.6) continue;
    if (cfg.ribbon) pt.glass(a, b, wy0, wy1, 0.1, ['#55636f', '#151b21']);
    else { const n = Math.max(1, Math.round((b - a) / 1.8)), w = (b - a) / n; for (let k = 0; k < n; k++) pt.glass(a + k * w + 0.08, a + (k + 1) * w - 0.08, wy0, wy1, 0.12, ['#55636f', '#151b21']); }
  }
  for (const d of doors) {
    pt.rect(d - dw / 2, d + dw / 2, 0.12, wy1 + 0.2, c.door, 0.35, 0.05);
    pt.glass(d - dw / 2 + 0.12, d - 0.06, wy0 - 0.1, wy1, 0.06);
    pt.glass(d + 0.06, d + dw / 2 - 0.12, wy0 - 0.1, wy1, 0.06);
    pt.outline(d - dw / 2, d + dw / 2, 0.12, wy1 + 0.2, 'rgba(20,20,20,0.6)', 0.03, 0.05);
    pt.rect(d - 0.01, d + 0.01, 0.12, wy1 + 0.2, 'rgba(0,0,0,0.6)', null);
  }
  const cabSide = (front) => { const zz = (a, b) => (front ? [a, b] : [L - b, L - a]); const [a, b] = zz(0.9, cab - 0.25); if (b > a) pt.glass(a, b, wy0, wy1, 0.08); };
  if (car.cabF) cabSide(true);
  if (car.cabR) cabSide(false);
  pt.grime(cfg.stainless ? 0.5 : 0.7, 51 + (opts.idx || 0));
  const tex = pt.textures();
  const paint = paintMat(tex, cfg.stainless ? 0.6 : 0.15);
  const parts = [{ g: lo.body, m: paint }];
  const front = (cap, isFront) => {
    const fp = new FrontPainter(lo.W, H);
    fp.fill(c.front || c.body, cfg.stainless ? 0.28 : 0.4);
    if (c.warn) fp.rectX(-2, 2, 0, 1.25, c.warn, 0.35);
    if (c.band) fp.rectX(-2, 2, cfg.bandY[0], cfg.bandY[1], c.band, 0.35);
    // black glazing mask with windscreen
    fp.rectX(-hw + 0.12, hw - 0.12, 1.3, H - 0.35, '#0c0e10', 0.15, 0.25);
    fp.glass(-hw + 0.25, hw - 0.25, 1.55, H - 0.55, 0.18, ['#5b6876', '#0a0d10']);
    fp.rectX(-0.9, 0.9, H - 0.52, H - 0.38, '#050505', 0.2, 0.02);
    fp.x.save(); fp.x.fillStyle = '#ffb21a'; fp.x.font = `bold ${Math.round(0.12 * fp.sy)}px monospace`; fp.x.textAlign = 'center'; fp.x.textBaseline = 'middle';
    fp.x.fillText(isFront ? cfg.destA : cfg.destB, fp.X(0), fp.Y(H - 0.45)); fp.x.restore();
    for (const sx of [-hw + 0.38, hw - 0.38]) { fp.rectX(sx - 0.2, sx + 0.2, 0.95, 1.18, '#1a1a1a', 0.2, 0.06); }
    fp.grime(0.5, 9);
    const t = fp.textures();
    parts.push({ g: cap, m: paintMat(t, cfg.stainless ? 0.55 : 0.15) });
  };
  if (car.cabF) front(lo.capF, true); else parts.push({ g: lo.capF, m: M.rubber });
  if (car.cabR) front(lo.capR, false); else parts.push({ g: lo.capR, m: M.rubber });
  if (!car.cabR) parts.push({ g: boxG(2.2, 2.3, 0.65, 0, yb + 1.25, L / 2 + 0.3), m: M.rubber });
  parts.push({ g: boxG(hw * 1.7, 0.12, L - 1.2, 0, yb - 0.02, 0), m: M.under });
  for (let i = 0; i < (car.motor ? 4 : 2); i++) parts.push({ g: boxG(1.7, 0.5, 1.4, 0, yb - 0.32, -L / 2 + 5 + i * ((L - 10) / 3)), m: M.dark });
  for (let z = 3; z < L - 3; z += 4.5) parts.push({ g: boxG(1.2, 0.28, 1.6, 0, yt + 0.1, z - L / 2), m: M.roof });
  for (const sgn of [-1, 1]) { const isCab = sgn < 0 ? car.cabF : car.cabR; if (isCab) parts.push({ g: boxG(hw * 1.7, 0.4, 0.4, 0, yb - 0.15, sgn * (L / 2 + 0.05)), m: M.dark }); }
  if (car.panto && opts.wireH) pantographParts(yt, opts.wireH, -L / 2 + 4, parts, 1);
  if (car.shoe) for (const sx of [-1, 1]) parts.push({ g: boxG(0.12, 0.08, 0.5, sx * (opts.gauge / 2 + 0.42), 0.12, 0), m: M.dark });
  const lamps = [];
  const lx = hw - 0.38;
  if (car.cabF) lamps.push({ end: -1, head: [[-lx, yb + 1.06 - yb + yb], [lx, yb + 1.06 - yb + yb]].map(([x, y]) => [x, 1.06 + yb - 1.0]), marker: [] });
  if (car.cabR) lamps.push({ end: 1, head: [[lx, 1.06 + yb - 1.0], [-lx, 1.06 + yb - 1.0]], marker: [] });
  return finishKind(parts, { lamps, roofY: yt });
}

// ---------------------------------------------------------------- French high-speed train (power cars + trailers)
function kindFR(car, opts) {
  const M = mats();
  const L = car.len, power = car.loco, pal = car.pal || {};
  const P = [[0, 0.62], [1.38, 0.62], [1.45, 0.8], [1.48, 1.3], [1.48, 2.6], [1.38, 3.25], [1.1, 3.6], [0.6, 3.75], [0, 3.78]];
  const Ln = 7.6;
  const nose = (d) => { const t = clamp(d / Ln, 0, 1); return { sx: 0.16 + 0.84 * (1 - Math.pow(1 - t, 2.0)), sy: 0.2 + 0.8 * Math.pow(t, 0.55) }; };
  const secs = [];
  if (car.cabF) for (let i = 0; i <= 30; i++) secs.push(Ln * Math.pow(i / 30, 1.5)); else secs.push(0, 0.05, 0.2, 0.45);
  for (let z = 9; z < L - 9; z += 3) secs.push(z);
  if (car.cabR) for (let i = 30; i >= 0; i--) secs.push(L - Ln * Math.pow(i / 30, 1.5)); else secs.push(L - 0.45, L - 0.2, L - 0.05, L);
  const sections = [...new Set(secs.map((z) => +z.toFixed(3)))].sort((a, b) => a - b);
  const lo = loft(P, L, sections, (z, L) => {
    if (car.cabF && z < Ln) return nose(z);
    if (car.cabR && z > L - Ln) return nose(L - z);
    const e = edgeRound(z, L, 0.6); return { sx: e, sy: 1 - (1 - e) * 0.3 };
  });
  const H = lo.H;
  const body = pal.body || '#d9dcdf', band = pal.band || '#2b2f73', band2 = pal.band2 || '#c8102e';
  const pt = new Painter(L, H, 2048, 256);
  pt.fill(body, 0.3);
  pt.rect(0, L, 0, 0.42, '#5d6268', 0.5);
  pt.rect(0, L, 1.2, 2.05, band, 0.3);
  pt.rect(0, L, 1.08, 1.16, band2, 0.3);
  if (power) {
    for (let z = Ln + 1.5; z < L - 2; z += 1.4) { pt.rect(z, z + 1.1, 1.3, 1.95, '#3a3d44', 0.6, 0.05); for (let y = 1.35; y < 1.92; y += 0.07) pt.rect(z + 0.05, z + 1.05, y, y + 0.025, '#1a1c20', 0.7); }
    pt.glass(Ln - 0.3, Ln + 0.9, 1.4, 2.0, 0.06);
  } else {
    for (let z = 1.6; z + 1.0 < L - 1.4; z += 1.62) pt.glass(z, z + 1.12, 1.3, 1.95, 0.1, ['#5f6b77', '#141a20']);
    for (const dz of [0.3, L - 1.25]) pt.outline(dz, dz + 0.95, 0.5, 2.3, 'rgba(40,40,60,0.8)', 0.025, 0.06);
  }
  if (car.cabF || car.cabR) {
    const x = pt.x, zA = car.cabF ? 3.2 : L - 6.4, zB = car.cabF ? 6.4 : L - 3.2;
    const g = x.createLinearGradient(0, pt.Y(3.7), 0, pt.Y(2.2)); g.addColorStop(0, '#2a3340'); g.addColorStop(1, '#07090c');
    x.fillStyle = g; x.fillRect(pt.X(zA), pt.Y(3.78), (zB - zA) * pt.sx, 1.5 * pt.sy);
    pt.rx.fillStyle = gray(0.05); pt.rx.fillRect(pt.X(zA), pt.Y(3.78), (zB - zA) * pt.sx, 1.5 * pt.sy);
  }
  pt.grime(0.35, 61 + (opts.idx || 0));
  const paint = paintMat(pt.textures(), 0.25);
  const parts = [{ g: lo.body, m: paint }];
  parts.push({ g: lo.capF, m: car.cabF ? paint : M.rubber }, { g: lo.capR, m: car.cabR ? paint : M.rubber });
  if (!car.cabR) parts.push({ g: boxG(2.7, 2.6, 0.6, 0, 1.95, L / 2 + 0.27), m: M.rubber });
  parts.push({ g: boxG(2.6, 0.18, L - 2, 0, 0.6, 0), m: M.under });
  if (power) { pantographParts(3.78, opts.wireH, car.cabF ? L / 2 - 5 : -L / 2 + 5, parts, car.cabF ? -1 : 1); parts.push({ g: boxG(1.6, 0.35, 6, 0, 3.85, 0), m: M.roof }); }
  const lamps = [];
  if (car.cabF) lamps.push({ end: -1, nose: true, head: [[-0.32, 1.02, -0.02], [0.32, 1.02, -0.02]], marker: [] });
  if (car.cabR) lamps.push({ end: 1, nose: true, head: [[0.32, 1.02, -0.02], [-0.32, 1.02, -0.02]], marker: [] });
  return finishKind(parts, { lamps, roofY: 3.78 });
}

// ---------------------------------------------------------------- Swiss single-deck InterCity coach
function kindCHCoach(car, opts) {
  const M = mats();
  const L = car.len, pal = car.pal || {};
  const P = [[0, 0.98], [1.36, 0.98], [1.44, 1.1], [1.45, 1.4], [1.45, 3.3], [1.38, 3.68], [1.1, 3.95], [0.55, 4.05], [0, 4.06]];
  const isCab = car.cabR;
  const lo = loft(P, L, flatSections(L, isCab ? [L - 0.12, L - 0.3, L - 0.5, L - 0.8] : []), (z, L) => ({ sx: edgeRound(z, L, 0.8), sy: 1, rakeR: isCab ? 0.7 : 0, rakeY: 2.4 }));
  const H = lo.H;
  const pt = new Painter(L, H);
  pt.fill(pal.body || '#eef0ee', 0.38);
  pt.rect(0, L, 0, 0.3, '#43464a', 0.6);
  pt.rect(0, L, 0.55, 0.8, pal.band || '#d4121c', 0.35);
  pt.rect(0, L, 2.6, H, '#9a9ea2', 0.55);
  for (let z = 3.6; z + 1.4 < L - 3.4; z += 1.9) pt.glass(z, z + 1.55, 1.05, 2.2, 0.12, ['#5f6b77', '#141a20']);
  for (const dz of [0.9, L - 2.3]) { pt.rect(dz, dz + 1.4, 0.1, 2.35, '#5a5e64', 0.35, 0.05); pt.glass(dz + 0.12, dz + 0.65, 1.0, 2.15, 0.05); pt.glass(dz + 0.75, dz + 1.28, 1.0, 2.15, 0.05); }
  pt.grime(0.45, 71 + (opts.idx || 0));
  const parts = [{ g: lo.body, m: paintMat(pt.textures(), 0.15) }];
  parts.push({ g: lo.capF, m: M.rubber });
  if (isCab) {
    const fp = new FrontPainter(lo.W, H);
    fp.fill(pal.body || '#eef0ee', 0.38); fp.rectX(-2, 2, 0.55, 0.8, pal.band || '#d4121c', 0.35);
    fp.glass(-1.15, 1.15, 1.75, 2.75, 0.14, ['#5b6876', '#0d1015']);
    for (const sx of [-0.85, 0.85]) fp.rectX(sx - 0.18, sx + 0.18, 1.05, 1.28, '#ddd', 0.2, 0.06);
    parts.push({ g: lo.capR, m: paintMat(fp.textures(), 0.15) });
  } else { parts.push({ g: lo.capR, m: M.rubber }); parts.push({ g: boxG(1.3, 2.2, 0.8, 0, 2.2, L / 2 + 0.35), m: M.rubber }); }
  for (const sgn of [-1, 1]) for (const sx of [-0.875, 0.875]) { parts.push({ g: cylG(0.09, 0.5, sx, 1.06, sgn * (L / 2 + 0.2), 'z', 10), m: M.steel }); parts.push({ g: cylG(0.2, 0.05, sx, 1.06, sgn * (L / 2 + 0.45), 'z', 16), m: M.steel }); }
  parts.push({ g: boxG(2.2, 0.4, 8, 0, 0.75, 0), m: M.dark });
  const lamps = isCab ? [{ end: 1, head: [[0.85, 1.15], [-0.85, 1.15], [0, 3.8]], marker: [] }] : [];
  return finishKind(parts, { lamps, roofY: 4.06 });
}

// ---------------------------------------------------------------- Indian semi-high-speed trainset (inspired by the newest EMU sets)
function kindVB(car, opts) {
  const M = mats();
  const L = car.len, pal = car.pal || {}, yb = 0.75;
  const P = [[0, yb], [1.52, yb], [1.6, 0.92], [1.64, 1.4], [1.64, 3.0], [1.56, 3.6], [1.26, 3.95], [0.7, 4.1], [0, 4.13]];
  const Ln = 3.6;
  const shape = (d) => { const t = clamp(d / Ln, 0, 1); return { sx: 0.46 + 0.54 * (1 - Math.pow(1 - t, 2.2)), sy: 0.44 + 0.56 * Math.pow(t, 0.55) }; };
  const secs = [];
  if (car.cabF) for (let i = 0; i <= 18; i++) secs.push(Ln * Math.pow(i / 18, 1.4)); else secs.push(0, 0.05, 0.2, 0.45);
  for (let z = 4.5; z < L - 4.5; z += 2.8) secs.push(z);
  if (car.cabR) for (let i = 18; i >= 0; i--) secs.push(L - Ln * Math.pow(i / 18, 1.4)); else secs.push(L - 0.45, L - 0.2, L - 0.05, L);
  const sections = [...new Set(secs.map((z) => +z.toFixed(3)))].sort((a, b) => a - b);
  const lo = loft(P, L, sections, (z, L) => {
    if (car.cabF && z < Ln) return shape(z);
    if (car.cabR && z > L - Ln) return shape(L - z);
    const e = edgeRound(z, L, 0.6); return { sx: e, sy: 1 - (1 - e) * 0.3 };
  });
  const H = lo.H;
  const body = pal.body || '#f3f4f2', band = pal.band || '#1b4f9c', line = pal.line || '#2a6fc9', skirt = pal.skirt || '#5d6268';
  const pt = new Painter(L, H, 2048, 256);
  pt.fill(body, 0.3);
  pt.rect(0, L, 0, 0.32, skirt, 0.55);
  pt.rect(0, L, 1.16, 2.24, band, 0.3);
  pt.rect(0, L, 0.96, 1.05, line, 0.3);
  pt.rect(0, L, H - 0.5, H, '#a9adb1', 0.55);
  const zA = car.cabF ? Ln + 1.5 : 0.25, zB = car.cabR ? L - Ln - 1.5 : L - 0.25;
  for (const dz of [zA, zB - 1.0]) {
    pt.rect(dz, dz + 1.0, 0.36, 2.34, body, 0.3, 0.05);
    pt.glass(dz + 0.2, dz + 0.8, 1.3, 2.12, 0.06);
    pt.outline(dz, dz + 1.0, 0.36, 2.34, 'rgba(30,40,60,0.75)', 0.025, 0.05);
  }
  for (let z = zA + 1.35; z + 1.5 < zB - 1.3; z += 1.72) pt.glass(z, z + 1.5, 1.28, 2.12, 0.1, ['#5f6b77', '#141a20']);
  const noseArt = (front) => {
    const zz = (a, b) => (front ? [a, b] : [L - b, L - a]);
    let [a, b] = zz(0, Ln + 1.0);
    pt.rect(a, b, 0.32, 1.95, band, 0.3);
    [a, b] = zz(0.55, Ln + 0.1);
    const x = pt.x, g = x.createLinearGradient(0, pt.Y(H - 0.45), 0, pt.Y(1.95));
    g.addColorStop(0, '#2a3340'); g.addColorStop(1, '#07090c');
    x.fillStyle = g; x.fillRect(pt.X(a), pt.Y(H - 0.45), (b - a) * pt.sx, (H - 0.45 - 1.95) * pt.sy);
    pt.rx.fillStyle = gray(0.05); pt.rx.fillRect(pt.X(a), pt.Y(H - 0.45), (b - a) * pt.sx, (H - 0.45 - 1.95) * pt.sy);
    [a, b] = zz(Ln + 0.25, Ln + 1.0); pt.glass(a, b, 1.45, 2.15, 0.06);
  };
  if (car.cabF) noseArt(true);
  if (car.cabR) noseArt(false);
  pt.grime(0.45, 81 + (opts.idx || 0));
  const paint = paintMat(pt.textures(), 0.2);
  const parts = [{ g: lo.body, m: paint }];
  const cap = (g) => {
    const fp = new FrontPainter(lo.W, H);
    fp.fill(band, 0.3);
    fp.rectX(-0.8, 0.8, 0.95, 1.6, '#0b0d10', 0.12, 0.2);
    fp.rectX(-0.3, 0.3, 0.05, 0.5, '#1a1c20', 0.6, 0.06);
    for (const sx of [-0.47, 0.47]) fp.rectX(sx - 0.2, sx + 0.2, 0.38, 0.66, '#101214', 0.2, 0.1);
    fp.rectX(-0.75, 0.75, 0.74, 0.8, line, 0.3);
    parts.push({ g, m: paintMat(fp.textures(), 0.2) });
  };
  if (car.cabF) cap(lo.capF); else parts.push({ g: lo.capF, m: M.rubber });
  if (car.cabR) cap(lo.capR); else parts.push({ g: lo.capR, m: M.rubber });
  if (!car.cabR) parts.push({ g: boxG(2.9, 2.9, 0.6, 0, 2.3, L / 2 + 0.26), m: M.rubber });
  parts.push({ g: boxG(2.9, 0.16, L - 2 * (car.cabF || car.cabR ? 2 : 1), 0, yb - 0.02, car.cabF ? 1 : car.cabR ? -1 : 0), m: M.under });
  for (let i = 0; i < (car.motor ? 4 : 2); i++) parts.push({ g: boxG(2.0, 0.42, 1.5, 0, yb - 0.26, -L / 2 + 6 + i * ((L - 12) / 3)), m: M.dark });
  for (let z = 5; z < L - 5; z += 5.5) parts.push({ g: boxG(1.5, 0.26, 2.4, 0, 4.2, z - L / 2), m: M.roof });
  if (car.panto && opts.wireH) pantographParts(4.13, opts.wireH, 0, parts, 1);
  const lamps = [];
  if (car.cabF) lamps.push({ end: -1, head: [[-0.47, yb + 0.52], [0.47, yb + 0.52]], marker: [] });
  if (car.cabR) lamps.push({ end: 1, head: [[0.47, yb + 0.52], [-0.47, yb + 0.52]], marker: [] });
  return finishKind(parts, { lamps, roofY: 4.13, noseColor: remap(band) });
}

// ---------------------------------------------------------------- 610 mm gauge hill railway: coach, diesel and steam locomotive
function kindToyCoach(car, opts) {
  const M = mats();
  const L = car.len, pal = car.pal || {};
  const P = [[0, 0.5], [0.98, 0.5], [1.05, 0.6], [1.05, 2.25], [0.98, 2.5], [0.7, 2.68], [0, 2.74]];
  const lo = loft(P, L, flatSections(L), (z, L) => ({ sx: edgeRound(z, L, 0.8), sy: 1 }));
  const H = lo.H;
  const pt = new Painter(L, H, 1024, 256);
  pt.fill(pal.body || '#1d4f9e', 0.4);
  pt.rect(0, L, 0.72, 1.72, pal.band || '#ecdfbe', 0.4);
  pt.rect(0, L, 0.62, 0.68, pal.line || '#e0b020', 0.4);
  pt.rect(0, L, H - 0.42, H, '#8f9498', 0.6);
  pt.rect(0, L, 0, 0.1, '#2c2e30', 0.8);
  for (let z = 1.25; z + 0.95 < L - 1.2; z += 1.12) pt.glass(z, z + 0.9, 0.86, 1.6, 0.06, ['#5f6b77', '#141a20']);
  for (const dz of [0.25, L - 0.95]) { pt.rect(dz, dz + 0.7, 0.14, 1.8, pal.body || '#1d4f9e', 0.4, 0.04); pt.glass(dz + 0.12, dz + 0.58, 0.95, 1.6, 0.04); pt.outline(dz, dz + 0.7, 0.14, 1.8, 'rgba(10,10,20,0.7)', 0.02, 0.04); }
  pt.grime(0.6, 91 + (opts.idx || 0));
  const parts = [{ g: lo.body, m: paintMat(pt.textures(), 0.15) }, { g: lo.capF, m: M.dark }, { g: lo.capR, m: M.dark }];
  parts.push({ g: boxG(1.5, 0.14, L - 0.6, 0, 0.47, 0), m: M.under });
  for (const sgn of [-1, 1]) parts.push({ g: boxG(0.2, 0.18, 0.5, 0, 0.55, sgn * (L / 2 + 0.18)), m: M.dark });
  return finishKind(parts, { lamps: [{ end: 1, head: [], marker: [[-0.6, 1.0, 0.02], [0.6, 1.0, 0.02]] }], roofY: 2.74 });
}
/** Outward-facing window pane (invisible from inside the cab). ry = 0 faces +z, PI faces -z, ±PI/2 faces ±x. */
function paneG(w, h, x, y, z, ry) {
  const g = new THREE.PlaneGeometry(w, h);
  g.rotateY(ry); g.translate(x, y, z);
  return g;
}
function kindToyLoco(car, opts) {
  const M = mats();
  const L = car.len, pal = car.pal || {}, z0 = -L / 2;
  const blue = solidPaint(pal.body || '#1d4f9e'), cream = solidPaint(pal.band || '#ecdfbe'), red = solidPaint('#b3261e');
  const glass = new THREE.MeshStandardMaterial({ color: 0x0c1014, roughness: 0.1, metalness: 0.6 });
  const parts = [];
  const add = (g, m) => parts.push({ g, m });
  add(boxG(1.7, 0.3, L - 0.3, 0, 0.72, 0), M.dark);                         // frame
  // cab walls are one-sided panels, so the cab is hollow and the driver can see out
  for (const [w, x, z, ry] of [[2.0, 0, z0 + 0.15, Math.PI], [2.0, 0, z0 + 2.25, 0], [2.1, 1.0, z0 + 1.2, Math.PI / 2], [2.1, -1.0, z0 + 1.2, -Math.PI / 2]]) {
    add(paneG(w, 1.1, x, 1.42, z, ry), blue); add(paneG(w, 0.12, x, 2.03, z, ry), cream); add(paneG(w, 0.6, x, 2.39, z, ry), blue);
  }
  add(boxG(2.14, 0.09, 2.3, 0, 2.72, z0 + 1.2), M.roof);                    // cab roof
  for (const sx of [-0.5, 0.5]) add(paneG(0.76, 0.5, sx, 2.36, z0 + 0.14, Math.PI), glass); // windscreens
  for (const sx of [-1, 1]) add(paneG(1.0, 0.5, sx * 1.01, 2.36, z0 + 1.1, sx * Math.PI / 2), glass);
  add(boxG(1.5, 1.2, L - 2.9, 0, 1.47, z0 + 2.3 + (L - 2.9) / 2), blue);    // long hood
  add(boxG(1.52, 0.1, L - 2.9, 0, 1.62, z0 + 2.3 + (L - 2.9) / 2), cream);
  for (let z = z0 + 2.9; z < L / 2 - 0.9; z += 0.75) for (const sx of [-1, 1]) add(boxG(0.03, 0.62, 0.52, sx * 0.76, 1.3, z), M.grey); // louvres
  add(boxG(1.2, 0.1, L - 3.5, 0, 2.11, z0 + 2.4 + (L - 3.1) / 2), M.roof);
  add(cylG(0.11, 0.3, 0.3, 2.2, L / 2 - 1.0, 'y', 10), M.dark);             // exhaust
  for (const sgn of [-1, 1]) {
    add(boxG(1.9, 0.34, 0.14, 0, 0.74, sgn * (L / 2 - 0.02)), red);         // buffer beams
    add(boxG(0.22, 0.2, 0.4, 0, 0.6, sgn * (L / 2 + 0.2)), M.dark);
  }
  add(boxG(1.7, 0.5, 2.0, 0, 0.42, 0.3), M.dark);                            // fuel tank
  const lamps = [{ end: -1, head: [[0, 2.62, 0.17]], marker: [[-0.7, 1.05, 0.17], [0.7, 1.05, 0.17]] }];
  return finishKind(parts, { lamps, roofY: 2.76 });
}
function kindToySteam(car, opts) {
  const M = mats();
  const L = car.len, pal = car.pal || {}, z0 = -L / 2;
  const green = solidPaint(pal.body || '#1f5c3a'), red = solidPaint('#b3261e'), brass = new THREE.MeshStandardMaterial({ color: 0xc9a23a, roughness: 0.3, metalness: 0.9 });
  const black = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.55, metalness: 0.5 });
  const parts = [];
  const add = (g, m) => parts.push({ g, m });
  const cz = z0 + 3.55;                                                     // cab front plate
  add(boxG(1.55, 0.26, L - 0.3, 0, 0.7, 0), black);                          // frame
  add(cylG(0.5, 2.9, 0, 1.5, z0 + 0.75 + 1.45, 'z', 20), green);            // boiler
  add(cylG(0.53, 0.62, 0, 1.5, z0 + 0.5, 'z', 20), black);                  // smokebox
  add(cylG(0.4, 0.05, 0, 1.5, z0 + 0.17, 'z', 18), black);
  add(cylG(0.06, 0.07, 0, 1.5, z0 + 0.14, 'z', 8), brass);
  add(boxG(1.1, 0.6, 1.9, 0, 1.96, z0 + 2.05), green);                      // saddle tank
  add(cylG(0.3, 1.9, -0.28, 2.0, z0 + 2.05, 'z', 10), green); add(cylG(0.3, 1.9, 0.28, 2.0, z0 + 2.05, 'z', 10), green);
  add(cylG(0.13, 0.62, 0, 2.3, z0 + 0.5, 'y', 12), black);                  // chimney
  add(cylG(0.17, 0.08, 0, 2.63, z0 + 0.5, 'y', 12), brass);
  add(new THREE.SphereGeometry(0.2, 12, 8).translate(0, 2.34, z0 + 3.2), brass); // dome
  // spectacle plate, built around the two window openings
  add(boxG(1.9, 1.1, 0.06, 0, 1.4, cz), green); add(boxG(1.9, 0.2, 0.06, 0, 2.65, cz), green);
  for (const [xa, xb] of [[-0.95, -0.84], [-0.3, 0.3], [0.84, 0.95]]) add(boxG(xb - xa, 0.6, 0.06, (xa + xb) / 2, 2.25, cz), green);
  for (const sx of [-1, 1]) { add(boxG(0.06, 0.95, L / 2 - cz - 0.25, sx * 0.95, 1.33, (cz + L / 2 - 0.25) / 2), green); add(boxG(0.07, 1.0, 0.07, sx * 0.93, 2.25, L / 2 - 0.3), black); add(boxG(0.07, 1.0, 0.07, sx * 0.93, 2.25, cz + 0.03), black); }
  add(boxG(2.06, 0.08, L / 2 - cz + 0.25, 0, 2.78, (cz + L / 2) / 2 - 0.02), M.roof);
  add(boxG(1.84, 0.9, 0.5, 0, 1.3, L / 2 - 0.45), black);                    // coal bunker
  for (const sx of [-1, 1]) { add(cylG(0.2, 0.7, sx * 0.78, 0.62, z0 + 0.9, 'z', 12), black); add(boxG(0.06, 0.07, 2.3, sx * 0.82, 0.5, z0 + 2.2), M.steel); }
  for (const sgn of [-1, 1]) { add(boxG(1.8, 0.32, 0.12, 0, 0.72, sgn * (L / 2 - 0.02)), red); add(boxG(0.22, 0.2, 0.4, 0, 0.6, sgn * (L / 2 + 0.2)), black); }
  const lamps = [{ end: -1, head: [[0, 1.85, 0.21]], marker: [] }];
  return finishKind(parts, { lamps, roofY: 2.82 });
}

/* ---------------------------------------------------------------- new train specs + premium variants */
const EMU_DL = { halfW: 1.6, yb: 1.0, yt: 3.9, cabLen: 2.2, doors: 4, doorW: 1.4, ribbon: true, winY: [1.0, 2.0], bandY: [0.55, 0.72], stainless: true, destA: 'RAJOURI GARDEN', destB: 'DWARKA SEC 21', colors: { body: '#c9ced3', roof: '#8e9398', door: '#c9ced3', band: '#1f5fb0', front: '#c9ced3' } };
const EMU_GB = { halfW: 1.41, yb: 1.05, yt: 3.82, cabLen: 2.4, doors: 2, doorW: 1.4, ribbon: false, winY: [1.15, 2.05], bandY: [0.2, 0.36], band2Y: [2.25, 2.35], stainless: false, destA: 'WIMBLEDON', destB: 'LONDON WATERLOO', colors: { body: '#1d2c55', roof: '#6d7277', door: '#e8a020', band: '#c8102e', band2: '#f2f2f2', warn: '#f4c800' } };
Object.assign(TRAINS, {
  dl_metro: {
    name: 'Delhi Metro 6-car stainless EMU', controller: 'combined', powerNotches: 4, brakeNotches: 7, brakeSystem: 'ep', traction: 'electric',
    TEmax: 300, Pmax: 3000, regenMax: 250, regenPower: 2800, maxKmh: 90, epDecel: 1.0, ebDecel: 1.3, davis: { A: 12, B: 0.1, CdA: 8 }, rotFactor: 1.08, teRate: 180,
    sound: { motor: 'vvvf_jp', hum: 100, horn: 'in' }, driverSide: -1, eye: [-0.55, 2.75, 1.25],
    cab: { style: 'emu', windows: [[-1.35, 1.35]], winY: [2.36, 3.45], deskY: 2.1 }, wireH: 5.1, gap: 0.6,
    consist() { return [0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'emu', cfg: EMU_DL, len: 21.8, mass: (i % 2 ? 44 : 40) + 16, motor: i % 2 === 1, cabF: i === 0, cabR: i === 5, panto: i === 2, b: 3.2, bogie: 'emu' })); },
  },
  gb_emu: {
    name: 'UK suburban EMU — 8-car, 750 V DC third rail', controller: 'combined', powerNotches: 4, brakeNotches: 3, brakeSystem: 'ep', traction: 'electric',
    TEmax: 280, Pmax: 3200, regenMax: 200, regenPower: 2500, maxKmh: 161, epDecel: 0.9, ebDecel: 1.2, davis: { A: 12, B: 0.09, CdA: 9 }, rotFactor: 1.08, teRate: 160,
    sound: { motor: 'vvvf_in', hum: 0, horn: 'de' }, driverSide: -1, eye: [-0.5, 2.85, 1.35],
    cab: { style: 'emu', windows: [[-1.2, 1.2]], winY: [2.46, 3.45], deskY: 2.2 }, wireH: 0, gap: 0.7,
    consist() { return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ kind: 'emu', cfg: EMU_GB, len: 20.0, mass: (i % 4 === 1 || i % 4 === 2 ? 44 : 38) + 10, motor: i % 4 === 1 || i % 4 === 2, cabF: i === 0 || i === 4, cabR: i === 3 || i === 7, shoe: true, b: 3.0, bogie: 'emu' })); },
  },
  ch_ic: {
    name: 'Swiss InterCity — 6.1 MW electric loco + 6 coaches', controller: 'separate', powerNotches: 10, dynNotches: 10, brakeSystem: 'uic', traction: 'electric',
    TEmax: 300, Pmax: 6100, regenMax: 230, regenPower: 6000, maxKmh: 200, serviceDecel: 0.95, emgDecel: 1.08, indDecel: 1.2, davis: { A: 13, B: 0.09, CdA: 11 }, rotFactor: 1.06, teRate: 120,
    sound: { motor: 'loco_de', hum: 33, horn: 'de' }, driverSide: 1, eye: [0.58, 3.3, 1.55],
    cab: { style: 'loco', windows: [[-1.25, 1.25]], winY: [2.85, 3.75], deskY: 2.6 }, wireH: 5.3, gap: 0.9,
    consist() {
      const cars = [{ kind: 'de_loco', pal: { body: '#d4121c', grille: '#a00e16', slat: '#3a0508', num: '460 017', band: '#f2f2f2' }, len: 18.5, mass: 84, motor: true, cabF: true, cabR: true, panto: true, b: 4.5, bogie: 'loco', loco: true }];
      for (let i = 0; i < 6; i++) cars.push({ kind: 'ch_coach', len: 26.4, mass: 48, motor: false, cabR: i === 5, b: 3.6, bogie: 'coach' });
      return cars;
    },
  },
  fr_tgv: {
    name: 'French high-speed trainset — 2 power cars + 8 trailers', controller: 'combined', powerNotches: 5, brakeNotches: 7, brakeSystem: 'ep', traction: 'electric',
    TEmax: 220, Pmax: 8800, regenMax: 160, regenPower: 8000, maxKmh: 320, epDecel: 0.75, ebDecel: 0.95, highSpeedBrakeFade: true, davis: { A: 10, B: 0.05, CdA: 12 }, rotFactor: 1.05, teRate: 140,
    sound: { motor: 'loco_de', hum: 50, horn: 'jp' }, driverSide: 1, eye: [0.45, 2.75, 6.6],
    cab: { style: 'hsr', frameZ: 5.75, hw: 1.3, top: 3.35, noseLen: 5, windows: [[-1.15, 1.15]], winY: [2.45, 3.25], deskY: 2.2 }, wireH: 5.08, gap: 0.5,
    consist() {
      const cars = [{ kind: 'fr', len: 22.15, mass: 68, motor: true, loco: true, cabF: true, panto: true, b: 3.6, bogie: 'loco' }];
      for (let i = 0; i < 8; i++) cars.push({ kind: 'fr', len: 18.7, mass: 40, motor: false, b: 2.6, bogie: 'hsr' });
      cars.push({ kind: 'fr', len: 22.15, mass: 68, motor: true, loco: true, cabR: true, panto: true, b: 3.6, bogie: 'loco' });
      return cars;
    },
  },
});
Object.assign(TRAINS, {
  in_vb: {
    name: 'Indian semi-high-speed trainset — 8-car (inspired)', controller: 'combined', powerNotches: 5, brakeNotches: 7, brakeSystem: 'ep', traction: 'electric',
    TEmax: 260, Pmax: 3600, regenMax: 220, regenPower: 3200, maxKmh: 160, epDecel: 0.9, ebDecel: 1.2, davis: { A: 11, B: 0.07, CdA: 10 }, rotFactor: 1.07, teRate: 170,
    sound: { motor: 'vvvf_jp', hum: 100, horn: 'in' }, driverSide: -1, eye: [-0.5, 2.95, 4.35],
    cab: { style: 'hsr', frameZ: 3.3, noseLen: 3.2, noseColor: 0x1b4f9c, hw: 1.4, top: 3.5, windows: [[-1.2, 1.2]], winY: [2.55, 3.35], deskY: 2.2 }, wireH: 5.5, gap: 0.55,
    consist() { return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ kind: 'vb', pal: {}, len: 23.2, mass: (i % 2 ? 52 : 46) + 6, motor: i % 2 === 1, cabF: i === 0, cabR: i === 7, panto: i === 2 || i === 5, b: i === 0 || i === 7 ? 4.4 : 3.4, bogie: 'emu' })); },
  },
  in_toy: {
    name: 'Hill railway diesel — narrow-gauge loco + 3 coaches', controller: 'separate', powerNotches: 8, dynNotches: 0, brakeSystem: 'uic', traction: 'diesel',
    TEmax: 62, Pmax: 330, regenMax: 0, regenPower: 0, maxKmh: 48, serviceDecel: 0.75, emgDecel: 0.95, indDecel: 0.9, davis: { A: 16, B: 0.12, CdA: 5 }, rotFactor: 1.08, teRate: 30,
    sound: { motor: 'diesel', horn: 'in' }, driverSide: 0, eye: [0, 2.34, 1.72],
    cab: { style: 'emu', hw: 0.98, top: 2.68, floor: 0.88, depth: 1.95, windows: [[-0.88, 0.88]], winY: [2.06, 2.62], deskY: 1.8 }, wireH: 0, gap: 0.45,
    consist() { return [{ kind: 'toy_loco', len: 6.6, mass: 28, motor: true, loco: true, cabF: true, b: 1.6, bogie: 'toy' }, ...[0, 1, 2].map(() => ({ kind: 'toy_coach', len: 8.6, mass: 9.5, motor: false, b: 1.5, bogie: 'toy' }))]; },
  },
  in_toy_steam: {
    name: 'Hill railway heritage steam — saddle-tank loco + 2 coaches', controller: 'separate', powerNotches: 10, dynNotches: 0, brakeSystem: 'uic', traction: 'steam',
    TEmax: 46, Pmax: 150, regenMax: 0, regenPower: 0, maxKmh: 36, serviceDecel: 0.7, emgDecel: 0.9, indDecel: 0.9, davis: { A: 18, B: 0.14, CdA: 5 }, rotFactor: 1.1, teRate: 22,
    sound: { motor: 'steam', hum: 0, horn: 'in' }, driverSide: 0, eye: [0.62, 2.32, 4.4],
    cab: { style: 'loco', frameZ: 3.6, hw: 0.9, top: 2.72, floor: 0.86, depth: 1.55, windows: [[-0.84, -0.3], [0.3, 0.84]], winY: [1.95, 2.55], deskY: 1.6 }, wireH: 0, gap: 0.45,
    consist() { return [{ kind: 'toy_steam', len: 5.6, mass: 15.5, motor: true, loco: true, cabF: true, smoke: [0, 2.75, 0.5], b: 1.9, bogie: 'toyaxle' }, ...[0, 1].map(() => ({ kind: 'toy_coach', pal: { body: '#7a2a22', band: '#ecdfbe', line: '#e0b020' }, len: 8.6, mass: 9.5, motor: false, b: 1.5, bogie: 'toy' }))]; },
  },
});
/** Premium variants sold in the career shop: better physics + a new livery. */
function variant(base, id, name, over, livery) {
  const b = TRAINS[base];
  TRAINS[id] = { ...b, ...over, name, base, consist() { return b.consist().map((c) => ({ ...c, livery, pal: c.pal && livery?.pal ? { ...c.pal, ...livery.pal } : livery?.pal && c.kind === 'de_loco' ? livery.pal : c.pal, cfg: c.cfg && livery?.cfg ? { ...c.cfg, colors: { ...c.cfg.colors, ...livery.cfg } } : c.cfg })); } };
}
variant('in_emu', 'in_emu_ac', 'Mumbai AC local — 12-car air-conditioned EMU', { TEmax: 480, Pmax: 4800, regenMax: 340 }, { key: 'ac' });
variant('dl_metro', 'dl_metro_new', 'Delhi Metro new-generation rake', { TEmax: 330, Pmax: 3400, maxKmh: 95 }, { cfg: { band: '#c2185b', door: '#c9ced3' } });
variant('gb_emu', 'gb_emu_new', 'UK new-build EMU — 100 mph', { TEmax: 320, Pmax: 3800, regenMax: 260 }, { cfg: { body: '#f2f2f2', band: '#c8102e', band2: '#1a1a1a', door: '#c8102e' } });
variant('de_re', 'de_re_new', 'German RE — 6.4 MW loco + double-deckers', { TEmax: 320, Pmax: 6400, regenMax: 180 }, { pal: { body: '#f0f0ee', grille: '#c4c8cc', slat: '#7a7e82', num: '147 590', band: '#bf111b' } });
variant('ch_ic', 'ch_ic_new', 'Swiss InterCity — 7 MW express loco', { TEmax: 330, Pmax: 7000 }, { pal: { body: '#1a1a1a', grille: '#333', slat: '#111', num: '460 088', band: '#d4121c' } });
variant('jp_hsr', 'jp_hsr_new', 'Japanese high-speed EMU — next-gen 300 km/h', { Pmax: 19000, maxKmh: 300, epDecel: 0.9 }, { key: 'gold' });
variant('fr_tgv', 'fr_tgv_new', 'French high-speed trainset — 320 km/h duplex', { Pmax: 9600, maxKmh: 330 }, { pal: { body: '#f2f2f2', band: '#6a1b9a', band2: '#c8102e' } });
variant('in_vb', 'in_vb_new', 'Indian semi-high-speed trainset — saffron edition, 180 km/h', { TEmax: 290, Pmax: 4200, maxKmh: 180, regenMax: 250 }, { pal: { body: '#f1efe9', band: '#e8731a', line: '#3a3d42', skirt: '#3a3d42' } });
variant('us_freight', 'us_freight_3', 'US freight — 3 locomotives, distributed power', { TEmax: 1950, Pmax: 9600, regenMax: 1350, regenPower: 12900 }, { key: 'dp' });
const _usBase = TRAINS.us_freight_3.consist;
TRAINS.us_freight_3.consist = () => { const c = _usBase(); c.splice(2, 0, { ...c[1] }); c.pop(); return c; };
TRAINS.fr_tgv_new.consist = ((orig) => () => orig().map((c) => ({ ...c, pal: { body: '#f2f2f2', band: '#6a1b9a', band2: '#c8102e' } })))(TRAINS.fr_tgv.consist);

function getKind(car, opts) {
  const key = [car.kind, car.cabF, car.cabR, car.panto, car.motor, car.variant ?? '', car.eot ?? '', car.len, opts.spec.wireH, opts.isAI ? 'ai' : '', JSON.stringify(car.pal || ''), JSON.stringify(car.cfg?.colors || ''), car.livery?.key || '', PAINT ? PAINT.id : ''].join('|');
  if (KIND_CACHE.has(key)) return KIND_CACHE.get(key);
  let k;
  switch (car.kind) {
    case 'in': k = kindIN(car, opts); break;
    case 'jp': k = kindJP(car, opts); break;
    case 'de_loco': k = kindDELoco(car, opts); break;
    case 'de_dd': k = kindDEDD(car, opts); break;
    case 'us_loco': k = kindUSLoco(car, opts); break;
    case 'us_well': k = kindUSWell(car, opts); break;
    case 'emu': k = kindEMU(car, opts); break;
    case 'fr': k = kindFR(car, opts); break;
    case 'ch_coach': k = kindCHCoach(car, opts); break;
    case 'vb': k = kindVB(car, opts); break;
    case 'toy_coach': k = kindToyCoach(car, opts); break;
    case 'toy_loco': k = kindToyLoco(car, opts); break;
    case 'toy_steam': k = kindToySteam(car, opts); break;
  }
  KIND_CACHE.set(key, k);
  return k;
}

/* =====================================================================
 * Consist: a train on the track (player or AI)
 * ===================================================================== */
const _f1 = { pos: new THREE.Vector3(), dir: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3(), roll: 0 };
const _f2 = { pos: new THREE.Vector3(), dir: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3(), roll: 0 };
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _mm = new THREE.Matrix4();

export class Consist {
  constructor(specId, route, opts = {}) {
    const spec = (this.spec = typeof specId === 'string' ? TRAINS[specId] : specId);
    this.route = route;
    this.group = new THREE.Group();
    this.cars = [];
    const defs = spec.consist();
    PAINT = opts.paint && opts.paint.body ? { ...opts.paint, map: new Map() } : null;
    this.puffs = [];
    let off = 0;
    const bogieCounts = {};
    this.headMat = new THREE.MeshBasicMaterial({ color: 0xfff6e0 });
    this.tailMat = new THREE.MeshBasicMaterial({ color: 0xff1a10 });
    this.offMat = new THREE.MeshBasicMaterial({ color: 0x2a2a2a });
    this.lampSprites = [];
    defs.forEach((def, idx) => {
      const kind = getKind(def, { spec, idx, wireH: spec.wireH, dest: opts.dest, isAI: !!opts.isAI, gauge: route.gauge });
      const obj = new THREE.Group();
      obj.matrixAutoUpdate = false;
      for (const { g, m } of kind.meshes) {
        const mesh = new THREE.Mesh(g, m);
        mesh.castShadow = true; mesh.receiveShadow = true;
        obj.add(mesh);
      }
      const first = idx === 0, last = idx === defs.length - 1;
      for (const lp of kind.lamps) {
        const isFrontEnd = lp.end < 0 ? first : last;
        if (!isFrontEnd) continue;
        const z = lp.end * (def.len / 2 + 0.02);
        const addLamp = (p, r, matRole) => {
          const geo = new THREE.CircleGeometry(r, 18);
          const mesh = new THREE.Mesh(geo, this.headMat);
          mesh.userData.role = matRole;
          let zz = z;
          if (p.length > 2) zz = lp.end * (def.len / 2 - p[2]);
          mesh.position.set(p[0], p[1], zz + lp.end * 0.03);
          if (lp.end < 0) mesh.rotation.y = Math.PI;
          obj.add(mesh);
          const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xfff1d0, fog: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
          sp.scale.setScalar(1.6);
          sp.position.copy(mesh.position).add(new THREE.Vector3(0, 0, lp.end * 0.15));
          sp.userData.role = matRole;
          obj.add(sp);
          this.lampSprites.push({ mesh, sp, role: matRole, end: lp.end });
        };
        for (const p of lp.head) addLamp(p, lp.nose ? 0.08 : lp.head.length === 1 ? 0.16 : 0.13, 'head');
        for (const p of lp.marker) addLamp(p, 0.09, lp.eot ? 'eot' : 'marker');
      }
      if (def.smoke) {
        // exhaust puffs: soft sprites that rise from the chimney and fall behind
        for (let i = 0; i < 9; i++) {
          const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xd8d8d8, transparent: true, depthWrite: false, opacity: 0 }));
          sp.userData.ph = i / 9;
          obj.add(sp);
          this.puffs.push({ sp, at: def.smoke, z0: -def.len / 2 + def.smoke[2] });
        }
      }
      this.group.add(obj);
      bogieCounts[def.bogie] = (bogieCounts[def.bogie] || 0) + 2;
      this.cars.push({ def, obj, off, len: def.len, kind });
      off += def.len + spec.gap;
    });
    this.length = off - spec.gap;
    PAINT = null;
    // bogie instancing
    this.bogies = {};
    for (const [type, count] of Object.entries(bogieCounts)) {
      const im = new THREE.InstancedMesh(bogieGeometry(type, route.gauge), mats().wheel, count);
      im.castShadow = true;
      im.frustumCulled = false;
      this.group.add(im);
      this.bogies[type] = { im, i: 0 };
    }
    this.mass = defs.reduce((a, d) => a + d.mass, 0);
    this.driveMass = defs.filter((d) => d.motor).reduce((a, d) => a + d.mass, 0);
    this.locoMass = defs.filter((d) => d.loco).reduce((a, d) => a + d.mass, 0);
    this.lights = { head: 2, tailAtRear: true };
    this._t = 0;
  }

  /** Set lamp state: head = 0 off / 1 dim / 2 bright; nightFactor scales glow. */
  setLamps(head, night, frontIsHead = true, hideFrontGlow = false) {
    this._hideFront = hideFrontGlow;
    const gain = this.lampGain || 1;
    this.headMat.color.setHex(head ? 0xfff6e0 : 0x3a3a3a).multiplyScalar(head ? gain : 1);
    this.tailMat.color.setHex(0xff1a10).multiplyScalar(gain);
    for (const l of this.lampSprites) {
      const isFront = l.end < 0;
      let on, col;
      if (l.role === 'eot') { on = Math.sin(this._t * 6) > 0; col = 0xff2010; }
      else if (isFront && frontIsHead) { on = head > 0; col = l.role === 'marker' ? 0xfff0d0 : 0xfff3d6; }
      else { on = true; col = 0xff1a10; }
      l.mesh.material = on ? (col === 0xff1a10 || col === 0xff2010 ? this.tailMat : this.headMat) : this.headMat;
      if (!on) l.mesh.material = this.offMat;
      l.sp.material.color.setHex(col).multiplyScalar(gain * 0.6);
      l.sp.material.opacity = on ? (l.role === 'head' ? (head === 2 ? 1 : 0.6) : 0.7) * (0.25 + 0.75 * night) : 0;
      l.sp.visible = !(this._hideFront && isFront);
      l.sp.scale.setScalar(l.role === 'head' ? (head === 2 ? 2.6 : 1.6) : 0.9);
    }
  }

  /**
   * Position all cars. frontS = along-track position of the train front.
   * dirSign: +1 travelling towards increasing s, -1 for an opposing train.
   */
  update(track, frontS, dirSign = 1, lateral = 0, v = 0, dt = 0) {
    this._t += dt;
    for (const pf of this.puffs) {
      const k = (this._t * 0.55 + pf.sp.userData.ph) % 1;
      pf.sp.position.set(pf.at[0] + Math.sin(k * 9 + pf.sp.userData.ph * 20) * 0.15 * k, pf.at[1] + k * 3.2, pf.z0 + k * (0.6 + Math.abs(v) * 1.6));
      pf.sp.scale.setScalar(0.5 + k * 2.6);
      pf.sp.material.opacity = 0.5 * Math.sin(Math.min(1, k * 6) * Math.PI / 2) * (1 - k);
    }
    for (const b of Object.values(this.bogies)) b.i = 0;
    const kLat = v * v;
    for (const car of this.cars) {
      const sA = frontS - dirSign * (car.off + car.def.b);
      const sB = frontS - dirSign * (car.off + car.len - car.def.b);
      track.frame(sA, _f1, true, lateral);
      track.frame(sB, _f2, true, lateral);
      // bogies
      const bt = this.bogies[car.def.bogie];
      for (const f of [_f1, _f2]) {
        _a.copy(f.right).multiplyScalar(dirSign);
        _c.copy(f.dir).multiplyScalar(-dirSign);
        _mm.makeBasis(_a, f.up, _c).setPosition(f.pos);
        bt.im.setMatrixAt(bt.i++, _mm);
      }
      // body
      _d.subVectors(_f1.pos, _f2.pos).normalize(); // forward
      _a.addVectors(_f1.right, _f2.right).normalize().multiplyScalar(dirSign);
      _b.crossVectors(_a, _d).normalize(); // up
      // secondary suspension: lean outwards with cant deficiency
      const k = track.curvAt(Math.max(0, Math.min(track.length, (sA + sB) / 2)));
      const roll = 0.5 * (_f1.roll + _f2.roll);
      const unbal = kLat * k - 9.81 * Math.sin(roll);
      const lean = -clamp(unbal * 0.012, -0.03, 0.03) * dirSign;
      if (lean) { _b.applyAxisAngle(_d, lean); }
      _a.crossVectors(_d, _b).normalize();
      _c.copy(_d).negate();
      _mm.makeBasis(_a, _b, _c);
      _e.addVectors(_f1.pos, _f2.pos).multiplyScalar(0.5);
      _mm.setPosition(_e);
      car.obj.matrix.copy(_mm);
      car.obj.matrixWorldNeedsUpdate = true;
    }
    for (const b of Object.values(this.bogies)) b.im.instanceMatrix.needsUpdate = true;
  }
}
const _e = new THREE.Vector3();
