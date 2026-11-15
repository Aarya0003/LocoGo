import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeCanvas, texFrom, clamp, rng, lerp } from './util.js';

const PALETTE = {
  emu: { wall: 0x8d9692, low: 0x4b5156, ceil: 0xb9beb8, desk: 0x25282c, hood: 0x17191b, floor: 0x1b1c1e },
  hsr: { wall: 0x6a7076, low: 0x3a3e43, ceil: 0x9aa0a4, desk: 0x1d1f22, hood: 0x121315, floor: 0x18191b },
  loco: { wall: 0x838d92, low: 0x464c52, ceil: 0xaeb4b6, desk: 0x23272c, hood: 0x15171a, floor: 0x1a1b1d },
  us: { wall: 0x9a967f, low: 0x4c4a3e, ceil: 0xb5b19c, desk: 0x27362c, hood: 0x161d18, floor: 0x1c1b18 },
};

/** Driver's cab interior, attached to the lead car. The static shell is a single vertex-coloured mesh. */
export class Cab {
  constructor(spec, car, route, { rain = false, decor = [] } = {}) {
    this.spec = spec; this.route = route;
    const L = car.len, cab = spec.cab, pal = PALETTE[cab.style] || PALETTE.emu;
    this.group = new THREE.Group();
    const front = -L / 2;
    const eye = (this.eye = new THREE.Vector3(spec.eye[0], spec.eye[1], front + spec.eye[2]));
    const frameZ = cab.frameZ !== undefined ? front + cab.frameZ : { emu: front + 0.16, hsr: front + 7.75, loco: front + 0.62, us: front + 1.85 + 0.47 }[cab.style];
    this.frameZ = frameZ;
    const hw = cab.hw || (cab.style === 'hsr' ? 1.45 : cab.style === 'us' ? 1.5 : cab.style === 'loco' ? 1.42 : 1.75);
    const [y0, y1] = cab.winY;
    const yBot = cab.floor ?? eye.y - 1.9, yTop = cab.top ?? eye.y + 1.0;

    // ---------------------------------------------------------------- static shell (one merged geometry)
    const parts = [], col = new THREE.Color();
    const add = (g, hex) => {
      const gg = g.index ? g.toNonIndexed() : g;
      if (!gg.attributes.normal) gg.computeVertexNormals();
      gg.deleteAttribute('uv');
      col.setHex(hex);
      const n = gg.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
      gg.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(gg);
    };
    const box = (w, h, d, x, y, z, hex, rx = 0, ry = 0) => { const g = new THREE.BoxGeometry(w, h, d); if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); g.translate(x, y, z); add(g, hex); };
    const cyl = (r1, r2, h, x, y, z, hex, seg = 12) => add(new THREE.CylinderGeometry(r1, r2, h, seg).translate(x, y, z), hex);
    const GASKET = 0x0b0c0d, gk = 0.05, rv = 0.09;

    // front wall with window openings
    const sh = new THREE.Shape();
    const fw = cab.hw ? hw + 0.02 : hw + 0.1;                                       // narrow cabs: keep the wall inside the body
    sh.moveTo(-fw, yBot); sh.lineTo(fw, yBot); sh.lineTo(fw, yTop); sh.lineTo(-fw, yTop); sh.closePath();
    for (const [a, b] of cab.windows) {
      const h = new THREE.Path(), r = 0.07;
      h.moveTo(a + r, y0); h.lineTo(b - r, y0); h.quadraticCurveTo(b, y0, b, y0 + r); h.lineTo(b, y1 - r); h.quadraticCurveTo(b, y1, b - r, y1);
      h.lineTo(a + r, y1); h.quadraticCurveTo(a, y1, a, y1 - r); h.lineTo(a, y0 + r); h.quadraticCurveTo(a, y0, a + r, y0);
      sh.holes.push(h);
      // window surround with depth: rubber gasket + pillar reveal
      box(b - a + 2 * gk, gk, rv, (a + b) / 2, y1 + gk / 2, frameZ + rv / 2, GASKET);
      box(b - a + 2 * gk, gk, rv, (a + b) / 2, y0 - gk / 2, frameZ + rv / 2, GASKET);
      box(gk, y1 - y0, rv, a - gk / 2, (y0 + y1) / 2, frameZ + rv / 2, GASKET);
      box(gk, y1 - y0, rv, b + gk / 2, (y0 + y1) / 2, frameZ + rv / 2, GASKET);
    }
    add(new THREE.ShapeGeometry(sh, 6).translate(0, 0, frameZ), pal.wall);
    // side walls with windows
    const w0 = cab.style === 'hsr' ? 0.15 : 0.35, w1 = cab.style === 'hsr' ? 1.0 : 1.35, sy0 = y0 - 0.05, sy1 = y1 - 0.05, depth = cab.depth || 3.2;
    for (const sx of [-1, 1]) {
      const s2 = new THREE.Shape();
      s2.moveTo(0, yBot); s2.lineTo(depth, yBot); s2.lineTo(depth, yTop); s2.lineTo(0, yTop); s2.closePath();
      const h = new THREE.Path();
      h.moveTo(w0, sy0); h.lineTo(w1, sy0); h.lineTo(w1, sy1); h.lineTo(w0, sy1); h.closePath();
      s2.holes.push(h);
      add(new THREE.ShapeGeometry(s2, 2).rotateY(-Math.PI / 2).translate(sx * hw, 0, frameZ), pal.wall);
      const xr = sx * (hw - rv / 2), zc = frameZ + (w0 + w1) / 2;
      box(rv, gk, w1 - w0 + 2 * gk, xr, sy1 + gk / 2, zc, GASKET); box(rv, gk, w1 - w0 + 2 * gk, xr, sy0 - gk / 2, zc, GASKET);
      box(rv, sy1 - sy0, gk, xr, (sy0 + sy1) / 2, frameZ + w0 - gk / 2, GASKET); box(rv, sy1 - sy0, gk, xr, (sy0 + sy1) / 2, frameZ + w1 + gk / 2, GASKET);
      // dark dado panel below the window line + a cable duct
      box(0.03, sy0 - 0.12 - yBot, depth, sx * (hw - 0.02), (sy0 - 0.12 + yBot) / 2, frameZ + depth / 2, pal.low);
      box(0.07, 0.07, depth, sx * (hw - 0.05), yTop - 0.1, frameZ + depth / 2, pal.low);
    }
    add(new THREE.PlaneGeometry(hw * 2, depth).rotateX(Math.PI / 2).translate(0, yTop, frameZ + depth / 2), pal.ceil);
    add(new THREE.PlaneGeometry(hw * 2, depth).rotateX(-Math.PI / 2).translate(0, yBot, frameZ + depth / 2), pal.floor);
    add(new THREE.PlaneGeometry(hw * 2, yTop - yBot).rotateY(Math.PI).translate(0, (yTop + yBot) / 2, frameZ + depth), pal.wall);
    // ceiling light fitting and a roll-down sun blind housing above the windscreen
    box(0.5, 0.03, 0.22, eye.x, yTop - 0.02, eye.z + 0.1, 0xe8e6da);
    box(hw * 2 - 0.2, 0.09, 0.09, 0, Math.min(yTop - 0.06, y1 + 0.16), frameZ + 0.06, pal.low);

    // ---------------------------------------------------------------- desk + instrument binnacle
    const dY = Math.min(eye.y - 0.62, y0 - 0.12);
    const zFar = frameZ + 0.04, zNear = eye.z - 0.3, D = zNear - zFar;
    box(hw * 2, dY - yBot, D, 0, (dY + yBot) / 2, zFar + D / 2, pal.desk);
    box(hw * 2, 0.035, 0.035, 0, dY + 0.004, zNear - 0.017, 0x8c9094);            // aluminium edge trim
    const bw = 0.78, bd = Math.min(0.36, D - 0.1), bh = 0.27;
    const bx = clamp(eye.x, -hw + bw / 2 + 0.1, hw - bw / 2 - 0.1);               // the instrument binnacle stays inside the cab
    const prof = new THREE.Shape();
    prof.moveTo(0, 0); prof.lineTo(0, bh); prof.lineTo(0.08, bh); prof.lineTo(bd, 0.03); prof.lineTo(bd, 0); prof.closePath();
    add(new THREE.ExtrudeGeometry(prof, { depth: bw, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(bx + bw / 2, dY, zFar), pal.hood);
    box(bw + 0.06, 0.02, 0.14, bx, dY + bh + 0.01, zFar + 0.05, pal.hood);     // glare hood lip
    // push-buttons in front of the binnacle, indicator row, emergency stop, timetable clip
    const zb = zFar + bd + Math.max(0.03, (D - bd) / 2);
    [0x2f9e4f, 0xc23a2a, 0xe0b020, 0xe6e6e0, 0x2a62c2, 0x1c1c1c, 0xe6e6e0].forEach((c, i) => {
      box(0.045, 0.012, 0.045, bx - 0.3 + i * 0.1, dY + 0.006, zb, 0x101112);
      cyl(0.016, 0.016, 0.014, bx - 0.3 + i * 0.1, dY + 0.019, zb, c, 10);
    });
    const farSide = eye.x < 0 ? 1 : -1;                                             // the non-driving side of the desk
    const ex = clamp(eye.x + farSide * 1.05, -hw + 0.25, hw - 0.25);
    cyl(0.05, 0.05, 0.02, ex, dY + 0.01, zFar + D * 0.6, 0xd8c020, 14); cyl(0.036, 0.04, 0.035, ex, dY + 0.037, zFar + D * 0.6, 0xc21a12, 14);
    add(new THREE.BoxGeometry(0.21, 0.004, 0.29).rotateY(0.12 * farSide).translate(ex + farSide * 0.02, dY + 0.004, zFar + D * 0.3), 0xe9e4d2);
    box(0.21, 0.012, 0.03, ex + farSide * 0.02, dY + 0.012, zFar + D * 0.3 - 0.13, 0x1a1a1a);
    // a secondary equipment box with a small screen on the far side
    box(0.34, 0.2, 0.16, ex, dY + 0.1, zFar + 0.1, pal.hood, -0.25);
    add(new THREE.PlaneGeometry(0.26, 0.13).rotateX(-0.25).translate(ex, dY + 0.105, zFar + 0.185), 0x0c1a2a);
    // lever quadrant plates
    const leverX = spec.controller === 'combined' ? [-0.52, 0.5] : [-0.52, 0.5, 0.68].concat(spec.dynNotches ? [-0.7] : []);
    const zl = zFar + D * 0.62;
    this._dk = { dY, zFar, D, ex, hw, y0, y1, yTop, frameZ, farSide, eye };
    // levers and their plates shift sideways if the driver sits close to the cab wall
    const lsh = Math.min(0, hw - 0.12 - (eye.x + Math.max(...leverX))) + Math.max(0, -hw + 0.12 - (eye.x + Math.min(...leverX)));
    for (const lx of leverX) box(0.15, 0.022, Math.min(0.34, D - 0.06), eye.x + lx + lsh, dY + 0.011, zFar + D / 2, 0x3b3f44);

    const shellM = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.08, side: THREE.DoubleSide, envMapIntensity: 0.3 });
    const shell = new THREE.Mesh(mergeGeometries(parts), shellM);
    shell.receiveShadow = true;                                                     // the car body shades the interior from direct sun
    this.group.add(shell);

    if (cab.style === 'hsr') {
      // visible nose ahead of the windscreen
      const NL = cab.noseLen || 6.5;
      const ng = new THREE.PlaneGeometry(2.6, NL, 1, 6), P = ng.attributes.position;
      for (let i = 0; i < P.count; i++) { const t = clamp((P.getY(i) + NL / 2) / NL, 0, 1); P.setXYZ(i, P.getX(i) * (1 - t * 0.7), -Math.pow(t, 1.4) * 1.3 * (NL / 6.5), -t * NL); }
      ng.computeVertexNormals();
      const nose = new THREE.Mesh(ng, new THREE.MeshStandardMaterial({ color: car.kind?.noseColor ?? cab.noseColor ?? 0xeef0ec, roughness: 0.3, metalness: 0.1, side: THREE.DoubleSide }));
      nose.position.set(0, y0 - 0.02, frameZ - 0.05);
      this.group.add(nose);
    }

    // ---------------------------------------------------------------- live instrument panel
    const [dc, dx] = makeCanvas(1024, 400);
    this.dc = dc; this.dx = dx;
    this.dtex = texFrom(dc, { aniso: 4 });
    this.dtex.generateMipmaps = false; this.dtex.minFilter = THREE.LinearFilter;
    const sdz = bd - 0.08, sdy = 0.03 - bh, slen = Math.hypot(sdz, sdy);
    const pw = bw - 0.04, ph = Math.min(slen - 0.02, pw / 2.56);
    const dash = (this.dash = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), new THREE.MeshBasicMaterial({ map: this.dtex, toneMapped: false })));
    const ny = sdz / slen, nz = -sdy / slen;
    dash.position.set(bx, dY + bh + sdy / 2 + ny * 0.004, zFar + 0.08 + sdz / 2 + nz * 0.004);
    dash.rotation.x = -Math.atan2(ny, nz);
    this.group.add(dash);

    // ---------------------------------------------------------------- levers (animated, draggable)
    const leverG = (() => {
      const gs = [], put = (g, hex) => { const gg = g.toNonIndexed(); gg.deleteAttribute('uv'); col.setHex(hex); const n = gg.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; } gg.setAttribute('color', new THREE.BufferAttribute(a, 3)); gs.push(gg); };
      return (knob) => { gs.length = 0; put(new THREE.CylinderGeometry(0.014, 0.018, 0.2, 8).translate(0, 0.1, 0), 0xa9adb0); put(new THREE.SphereGeometry(0.036, 12, 8).scale(1, 1.25, 1).translate(0, 0.22, 0), knob); put(new THREE.CylinderGeometry(0.03, 0.036, 0.03, 10).translate(0, 0.015, 0), 0x151618); return mergeGeometries(gs); };
    })();
    const leverM = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.5, envMapIntensity: 0.45 });
    const lever = (lx, knob) => {
      const pivot = new THREE.Group();
      pivot.position.set(eye.x + lx + lsh, dY + 0.02, zl);
      const m = new THREE.Mesh(leverG(knob), leverM);
      m.receiveShadow = true;
      pivot.add(m);
      this.group.add(pivot);
      return pivot;
    };
    if (spec.controller === 'combined') {
      this.master = lever(-0.52, 0x1a1a1a);
      this.revLever = lever(0.5, 0xc23a2a);
    } else {
      this.throttle = lever(-0.52, 0x1a1a1a);
      this.autoLever = lever(0.5, 0xc23a2a);
      this.indLever = lever(0.68, 0x2a52c2);
      if (spec.dynNotches) this.dynLever = lever(-0.7, 0xe0b020);
    }

    // ---------------------------------------------------------------- windscreen: wiper + glass (dirt, rain)
    const dark = new THREE.MeshBasicMaterial({ color: 0x050505 });
    const win = cab.windows.find(([a, b]) => eye.x >= a && eye.x <= b) || cab.windows[0];
    const wg = mergeGeometries([new THREE.BoxGeometry(0.014, 0.62, 0.01).translate(0, 0.31, 0), new THREE.BoxGeometry(0.02, 0.48, 0.016).translate(0.008, 0.4, 0.01)]);
    const wiper = (this.wiper = new THREE.Mesh(wg, dark));
    wiper.position.set((win[0] + win[1]) / 2, y0 - 0.035, frameZ - 0.035);
    this.wiperRest = 1.5 * (eye.x < (win[0] + win[1]) / 2 ? -1 : 1);
    wiper.rotation.z = this.wiperRest;
    this.group.add(wiper);
    this.rain = rain;
    const gtex = glassTexture(cab.windows, hw, y0, y1, rain);
    const glass = (this.glass = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2, y1 - y0), new THREE.MeshBasicMaterial({ map: gtex, transparent: true, depthWrite: false, fog: false })));
    glass.position.set(0, (y0 + y1) / 2, frameZ - 0.015);
    glass.renderOrder = 10;
    this.group.add(glass);
    this._t = 0;
    if (decor && decor.length) this._decor(decor);
  }

  /** Decorations bought in the garage: small vertex-coloured props on the desk and around the windscreen. */
  _decor(ids) {
    const { dY, zFar, D, ex, hw, y1, frameZ, farSide, eye } = this._dk;
    const parts = [], col = new THREE.Color();
    const put = (g, hex) => {
      const gg = g.index ? g.toNonIndexed() : g;
      gg.deleteAttribute('uv');
      col.setHex(hex);
      const n = gg.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
      gg.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(gg);
    };
    const mid = clamp(eye.x + farSide * 0.52, -hw + 0.2, hw - 0.2);
    if (ids.includes('chai')) {
      const x = mid, z = zFar + D * 0.72;
      put(new THREE.CylinderGeometry(0.03, 0.022, 0.075, 12).translate(x, dY + 0.04, z), 0xa85a26);
      put(new THREE.CylinderGeometry(0.032, 0.032, 0.008, 12).translate(x, dY + 0.08, z), 0xe8dcc8);
      put(new THREE.CylinderGeometry(0.045, 0.045, 0.004, 12).translate(x, dY + 0.004, z), 0xc8ccd0);
    }
    if (ids.includes('plant')) {
      const x = ex - farSide * 0.32, z = zFar + 0.13;
      put(new THREE.CylinderGeometry(0.05, 0.036, 0.07, 10).translate(x, dY + 0.036, z), 0xb5613a);
      for (let i = 0; i < 7; i++) { const a = (i / 7) * 6.283; put(new THREE.ConeGeometry(0.022, 0.16, 5).rotateZ(0.5).rotateY(a).translate(x + Math.cos(a) * 0.03, dY + 0.14, z - Math.sin(a) * 0.03), i % 2 ? 0x3f8a3a : 0x2f6e2c); }
    }
    if (ids.includes('garland')) {
      const n = 26, x0 = -hw + 0.22, x1 = hw - 0.22;
      for (let i = 0; i <= n; i++) { const t = i / n, sag = Math.sin(t * Math.PI) * 0.1; put(new THREE.SphereGeometry(0.03, 7, 5).translate(lerp(x0, x1, t), y1 - 0.02 - sag, frameZ + 0.07), i % 3 === 0 ? 0xffd21a : 0xff8a0a); }
    }
    if (ids.includes('nimbu')) {
      const x = clamp(eye.x + farSide * 0.95, -hw + 0.3, hw - 0.3), y = y1 - 0.04, z = frameZ + 0.08;
      put(new THREE.CylinderGeometry(0.003, 0.003, 0.2, 4).translate(x, y - 0.1, z), 0x202020);
      put(new THREE.SphereGeometry(0.03, 9, 7).scale(1, 1.15, 1).translate(x, y - 0.1, z), 0xf2e03a);
      for (let i = 0; i < 5; i++) put(new THREE.ConeGeometry(0.008, 0.075, 5).rotateZ(Math.PI + (i - 2) * 0.22).translate(x + (i - 2) * 0.012, y - 0.18, z), i % 2 ? 0x2f8a2a : 0x3fa032);
    }
    if (ids.includes('bunting')) {
      const n = 14, x0 = -hw + 0.15, x1 = hw - 0.15, cols = [0xe53935, 0xffb300, 0x43a047, 0x1e88e5, 0xff7043, 0x8e24aa];
      const tri = () => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([-0.05, 0, 0, 0.05, 0, 0, 0, -0.1, 0], 3)); g.computeVertexNormals(); return g; };
      const by = Math.min(y1 + 0.13, this._dk.yTop - 0.04);
      for (let i = 0; i < n; i++) put(tri().translate(lerp(x0, x1, (i + 0.5) / n), by, frameZ + 0.05), cols[i % cols.length]);
      put(new THREE.BoxGeometry(x1 - x0, 0.006, 0.006).translate(0, by, frameZ + 0.05), 0xf0f0f0);
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide, envMapIntensity: 0.35 });
    if (ids.includes('bobble')) {
      const x = clamp(eye.x + farSide * 0.3, -hw + 0.2, hw - 0.2), z = zFar + Math.min(0.5, D * 0.5) + 0.06;
      put(new THREE.SphereGeometry(0.04, 10, 8).scale(1, 0.9, 1.3).translate(x, dY + 0.04, z), 0xc8963c);
      const hp = [];
      const hput = (g, hex) => { const before = parts.length; put(g, hex); hp.push(parts.pop()); parts.length = before; };
      hput(new THREE.SphereGeometry(0.036, 10, 8).translate(0, 0.03, 0.01), 0xd8a64c);
      hput(new THREE.SphereGeometry(0.016, 8, 6).translate(0, 0.02, 0.045), 0xf0e0c0);
      hput(new THREE.SphereGeometry(0.007, 6, 5).translate(0, 0.024, 0.06), 0x111111);
      for (const sx of [-1, 1]) { hput(new THREE.SphereGeometry(0.014, 6, 5).scale(0.6, 1.5, 1).translate(sx * 0.03, 0.035, -0.002), 0x8a5a26); hput(new THREE.SphereGeometry(0.005, 5, 4).translate(sx * 0.014, 0.04, 0.042), 0x111111); }
      const head = (this.bobble = new THREE.Mesh(mergeGeometries(hp), mat));
      head.position.set(x, dY + 0.075, z + 0.02);
      this.group.add(head);
    }
    if (parts.length) { const m = new THREE.Mesh(mergeGeometries(parts), mat); m.receiveShadow = true; this.group.add(m); }
  }

  /** Veiling brightness of the glass dirt follows the daylight level (linear scene radiance). */
  setAmbient(level) { this.glass.material.color.setScalar(level); }

  /** Per-frame animation: the wiper sweeps in rain. */
  tick(dt, shake = 0) {
    this._t += dt;
    if (this.bobble) { this.bobble.rotation.x = Math.sin(this._t * 9.3) * (0.05 + 0.2 * shake); this.bobble.rotation.z = Math.sin(this._t * 6.1) * 0.12 * shake; }
    if (!this.rain) return;
    this.wiper.rotation.z = this.wiperRest * (1 - 1.55 * (0.5 - 0.5 * Math.cos(this._t * 3.4)));
  }

  /** Animate levers & redraw dashboard (call ~10 Hz). */
  update(st) {
    const sp = this.spec;
    if (this.master) {
      const m = st.master, ang = m >= 0 ? (m / sp.powerNotches) * 0.7 : (m / (sp.brakeNotches + 1)) * 0.9;
      this.master.rotation.x = -ang;
      this.revLever.rotation.x = -st.reverser * 0.5;
    } else {
      this.throttle.rotation.x = -(st.power / sp.powerNotches) * 0.8;
      this.autoLever.rotation.x = (st.auto / 9) * 1.1 - 0.5;
      this.indLever.rotation.x = st.ind * 1.0 - 0.5;
      if (this.dynLever) this.dynLever.rotation.x = (st.dyn / sp.dynNotches) * 0.8;
    }
    this._draw(st);
  }

  _draw(st) {
    const x = this.dx, W = 1024, H = 400, sp = this.spec, imp = this.route.units === 'imperial' || this.route.speedUnit === 'mph';
    x.fillStyle = '#0a0b0d'; x.fillRect(0, 0, W, H);
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    // instrument housing: metal bezel, recessed black face, glass highlight
    const face = (cx, cy, r) => {
      const g = x.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      g.addColorStop(0, '#9a9ea3'); g.addColorStop(0.45, '#3c3f43'); g.addColorStop(1, '#75797e');
      x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r + 9, 0, Math.PI * 2); x.fill();
      const f = x.createRadialGradient(cx, cy - r * 0.3, r * 0.2, cx, cy, r);
      f.addColorStop(0, '#1b1e22'); f.addColorStop(1, '#0c0d0f');
      x.fillStyle = f; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
    };
    const shine = (cx, cy, r) => { x.strokeStyle = 'rgba(255,255,255,0.07)'; x.lineWidth = r * 0.22; x.beginPath(); x.arc(cx, cy, r * 0.78, Math.PI * 1.08, Math.PI * 1.62); x.stroke(); };
    // ---- speedometer
    const maxV = imp ? Math.ceil(sp.maxKmh / 1.609 / 10) * 10 : Math.ceil(sp.maxKmh / 20) * 20;
    const v = imp ? st.kmh / 1.609 : st.kmh;
    const lim = imp ? st.limit / 1.609 : st.limit;
    const cx = 200, cy = 205, R = 172;
    face(cx, cy, R);
    const ang = (val) => a0 + (a1 - a0) * clamp(val / maxV, 0, 1);
    x.strokeStyle = 'rgba(255,60,40,0.9)'; x.lineWidth = 10;
    x.beginPath(); x.arc(cx, cy, R - 9, ang(lim), a1); x.stroke();
    x.strokeStyle = '#eceae2'; x.fillStyle = '#eceae2';
    x.font = 'bold 25px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle';
    const stepMaj = maxV > 200 ? 50 : maxV > 120 ? 20 : 10;
    for (let s = 0; s <= maxV; s += stepMaj / 2) {
      const a = ang(s), maj = s % stepMaj === 0;
      x.lineWidth = maj ? 4 : 2;
      x.beginPath(); x.moveTo(cx + Math.cos(a) * (R - (maj ? 30 : 20)), cy + Math.sin(a) * (R - (maj ? 30 : 20))); x.lineTo(cx + Math.cos(a) * (R - 4), cy + Math.sin(a) * (R - 4)); x.stroke();
      if (maj) x.fillText(String(s), cx + Math.cos(a) * (R - 54), cy + Math.sin(a) * (R - 54));
    }
    if (st.atc !== undefined) {
      const a = ang(st.atc);
      x.fillStyle = '#ffcc22'; x.beginPath(); x.arc(cx + Math.cos(a) * (R - 2), cy + Math.sin(a) * (R - 2), 9, 0, Math.PI * 2); x.fill();
    }
    x.fillStyle = '#050607'; x.fillRect(cx - 62, cy + 52, 124, 50);
    x.fillStyle = '#f2f0e6'; x.font = 'bold 46px Consolas, monospace'; x.fillText(String(Math.round(v)), cx, cy + 79);
    x.font = '19px Arial'; x.fillStyle = '#9a9a94'; x.fillText(imp ? 'mph' : 'km/h', cx, cy + 122);
    const an = ang(v);
    x.strokeStyle = '#ff6a1a'; x.lineWidth = 6; x.lineCap = 'round';
    x.beginPath(); x.moveTo(cx - Math.cos(an) * 24, cy - Math.sin(an) * 24); x.lineTo(cx + Math.cos(an) * (R - 24), cy + Math.sin(an) * (R - 24)); x.stroke();
    x.lineCap = 'butt';
    x.fillStyle = '#2a2c2f'; x.beginPath(); x.arc(cx, cy, 17, 0, Math.PI * 2); x.fill();
    shine(cx, cy, R);
    // ---- pressure gauges
    const psi = this.route.units === 'imperial';
    const gauge = (gx, gy, r, val, max, label, c1, c2, val2) => {
      face(gx, gy, r);
      x.strokeStyle = '#cfcdc6'; x.lineWidth = 2;
      for (let i = 0; i <= 10; i++) { const a = a0 + ((a1 - a0) * i) / 10, l = i % 5 === 0 ? 14 : 8; x.beginPath(); x.moveTo(gx + Math.cos(a) * (r - l - 3), gy + Math.sin(a) * (r - l - 3)); x.lineTo(gx + Math.cos(a) * (r - 3), gy + Math.sin(a) * (r - 3)); x.stroke(); }
      const nd = (vv, c) => { const a = a0 + (a1 - a0) * clamp(vv / max, 0, 1); x.strokeStyle = c; x.lineWidth = 4; x.beginPath(); x.moveTo(gx - Math.cos(a) * 10, gy - Math.sin(a) * 10); x.lineTo(gx + Math.cos(a) * (r - 14), gy + Math.sin(a) * (r - 14)); x.stroke(); };
      if (val2 !== undefined) nd(val2, c2);
      nd(val, c1);
      x.fillStyle = '#2a2c2f'; x.beginPath(); x.arc(gx, gy, 8, 0, Math.PI * 2); x.fill();
      x.fillStyle = '#b9b7b0'; x.font = 'bold 15px Arial'; x.fillText(label, gx, gy + r * 0.58);
      shine(gx, gy, r);
    };
    const k = psi ? 14.5038 : 1, mx = psi ? 150 : 10;
    gauge(495, 108, 78, st.mr * k, mx, psi ? 'MR / ER psi' : 'HBL / MR bar', '#e04040', '#e0e040', st.er * k);
    gauge(495, 292, 78, st.bp * k, mx, psi ? 'BP psi' : 'HL bar', '#f0f0ea');
    gauge(678, 108, 78, st.bc * k, psi ? 75 : 5, psi ? 'BC psi' : 'C bar', '#ff5a2a');
    // ---- tractive / braking effort meter
    const teK = st.te / 1000, dbK = st.db / 1000;
    x.fillStyle = '#101214'; x.fillRect(600, 210, 158, 172);
    x.strokeStyle = '#4a4d51'; x.lineWidth = 2; x.strokeRect(600, 210, 158, 172);
    const tm = sp.TEmax;
    x.fillStyle = '#3ad16a'; x.fillRect(620, 296 - clamp(teK / tm, 0, 1) * 70, 40, clamp(teK / tm, 0, 1) * 70);
    x.fillStyle = '#e8b030'; x.fillRect(620, 296, 40, clamp(dbK / sp.regenMax, 0, 1) * 70);
    x.strokeStyle = '#777'; x.strokeRect(620, 226, 40, 140);
    x.fillStyle = '#d6d4cc'; x.font = '16px Arial'; x.textAlign = 'left';
    x.fillText(`${Math.round(teK)} kN`, 670, 262); x.fillText(`${Math.round(dbK)} kN`, 670, 330);
    x.fillStyle = '#9a9a94'; if (sp.traction !== 'steam') x.fillText(sp.traction === 'diesel' ? `${Math.round(st.rpm)} rpm` : `${Math.round(st.amps)} A`, 670, 296);
    // ---- warning lamps
    const lamps = [
      ['DOORS', st.doorsOpen ? '#ff4030' : null],
      ['SLIP', st.wheelslip ? '#ffcc00' : null],
      ['WSP', st.wsp ? '#ffcc00' : null],
      [st.vigName || 'VIG', st.vigWarn ? (Math.floor(Date.now() / 250) % 2 ? '#ff3020' : '#551010') : null],
      ['PENALTY', st.penalty ? '#ff2020' : null],
      ['SAND', st.sand ? '#e8e8e8' : null],
    ];
    if (st.pzb) { lamps.push(['1000Hz', st.pzb.m1000 ? '#ffd020' : null]); lamps.push(['85', st.pzb.mon && (Math.floor(Date.now() / 500) % 2 || !st.pzb.flash) ? '#3a7aff' : null]); }
    x.textAlign = 'center';
    lamps.forEach(([lab, c], i) => {
      const lx = 792 + (i % 2) * 110, ly = 30 + Math.floor(i / 2) * 62;
      x.fillStyle = '#050506'; x.fillRect(lx - 3, ly - 3, 106, 54);
      if (c) { const g = x.createRadialGradient(lx + 50, ly + 24, 4, lx + 50, ly + 24, 60); g.addColorStop(0, '#ffffff'); g.addColorStop(0.25, c); g.addColorStop(1, c); x.fillStyle = g; }
      else x.fillStyle = '#1d1f22';
      x.fillRect(lx, ly, 100, 48);
      x.fillStyle = c ? '#111' : '#6c6e70'; x.font = 'bold 17px Arial';
      x.fillText(lab, lx + 50, ly + 25);
    });
    // ---- controller readout (small LCD)
    x.fillStyle = '#061018'; x.fillRect(792, 292, 210, 90);
    x.strokeStyle = '#33383d'; x.strokeRect(792, 292, 210, 90);
    x.fillStyle = '#8fe0ff'; x.font = 'bold 32px Consolas, monospace'; x.textAlign = 'left';
    x.fillText(st.ctrlLabel, 806, 322);
    x.fillStyle = '#7fb6c8'; x.font = '18px Consolas, monospace';
    x.fillText(`REV ${st.reverser > 0 ? 'FWD' : st.reverser < 0 ? 'REV' : 'N'}`, 806, 360);
    this.dtex.needsUpdate = true;
  }
}

/** Windscreen overlay: grime that the wipers do not reach, a few streaks, and droplets when it rains. */
function glassTexture(windows, hw, y0, y1, rain) {
  const W = 1024, H = Math.max(128, Math.round((1024 * (y1 - y0)) / (hw * 2)));
  const [c, x] = makeCanvas(W, H), r = rng(77);
  const X = (m) => ((m + hw) / (2 * hw)) * W;
  x.clearRect(0, 0, W, H);
  for (const [a, b] of windows) {
    const xa = X(a), xb = X(b), w = xb - xa;
    // dusty film towards the edges and the bottom
    for (const [gx0, gy0, gx1, gy1] of [[xa, 0, xa + w * 0.16, 0], [xb, 0, xb - w * 0.16, 0], [0, H, 0, H * 0.72], [0, 0, 0, H * 0.14]]) {
      const g = x.createLinearGradient(gx0, gy0, gx1, gy1);
      g.addColorStop(0, 'rgba(255,255,255,0.20)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      x.fillStyle = g; x.fillRect(xa, 0, w, H);
    }
    // faint wiper arc boundary
    x.strokeStyle = 'rgba(255,255,255,0.05)'; x.lineWidth = 3;
    x.beginPath(); x.arc(xa + w / 2, H * 1.02, Math.min(w * 0.62, H * 0.98), Math.PI * 1.08, Math.PI * 1.92); x.stroke();
    for (let i = 0; i < 40; i++) { x.fillStyle = `rgba(255,255,255,${0.03 + r() * 0.06})`; x.beginPath(); x.arc(xa + r() * w, r() * H, 0.6 + r() * 1.6, 0, 7); x.fill(); }
    if (rain) for (let i = 0; i < 260; i++) {
      const px = xa + r() * w, py = r() * H, rad = 1.2 + r() * 3.2;
      x.fillStyle = 'rgba(255,255,255,0.16)'; x.beginPath(); x.ellipse(px, py, rad, rad * 1.25, 0, 0, 7); x.fill();
      x.fillStyle = 'rgba(255,255,255,0.5)'; x.beginPath(); x.arc(px - rad * 0.3, py - rad * 0.4, rad * 0.28, 0, 7); x.fill();
      if (r() < 0.2) { x.strokeStyle = 'rgba(255,255,255,0.07)'; x.lineWidth = rad * 0.8; x.beginPath(); x.moveTo(px, py); x.lineTo(px + (r() - 0.5) * 6, py + 20 + r() * 60); x.stroke(); }
    }
  }
  const t = texFrom(c, { aniso: 2 });
  t.premultiplyAlpha = false;
  return t;
}
