import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, glowTexture } from './util.js';
import { newFrame } from './track.js';

/**
 * Block signalling driven by a simulated preceding train ("ghost") running the same
 * timetable a headway ahead. Aspects: 0 = stop, 1 = caution, 2 = preliminary caution
 * (4-aspect only), 3 = clear. Japan uses in-cab ATC instead of lineside signals.
 */
export class Signalling {
  constructor(route, track, world, playerLen) {
    this.route = route; this.track = track; this.world = world;
    this.type = route.signalling.type;
    this.sigs = [];
    this.holdFn = null;
    const st = route.stations;
    const L = track.length;
    if (this.type !== 'atc') {
      const must = [];
      const freight = !route.platformLen;
      st.forEach((x, i) => {
        if (i < st.length - 1) must.push({ s: x.s + 40, kind: 'starter', station: i });
        if (i > 0 && !freight) must.push({ s: x.s - route.platformLen - 130, kind: 'home', station: i });
      });
      if (freight) must.push({ s: st[st.length - 1].s - 1200, kind: 'home', station: st.length - 1 });
      must.sort((a, b) => a.s - b.s);
      const sp = route.signalling.spacing;
      const all = [];
      for (let i = 0; i < must.length; i++) {
        all.push(must[i]);
        const a = must[i].s, b = i + 1 < must.length ? must[i + 1].s : L - 50;
        const n = Math.floor((b - a) / sp);
        for (let k = 1; k < n; k++) all.push({ s: a + ((b - a) * k) / n, kind: 'auto' });
      }
      this.sigs = all.filter((s) => s.s > 0 && s.s < L).map((s, i) => ({ ...s, idx: i, aspect: 3, shown: -1 }));
      this._buildMeshes();
    }
    // ghost (preceding) train
    const g = (this.ghost = { s: st[0].s, v: 0, len: playerLen, dwell: 0, next: 1, active: true });
    this.ghostFactor = route.signalling.ghostFactor || 0.97;
    const pre = route.signalling.headway - 45;
    for (let t = 0; t < pre; t += 0.5) this._ghostStep(0.5);
    this.blink = 0;
  }

  /** Restart the preceding train (or run without one). */
  reset(withGhost = true) {
    const st = this.route.stations;
    this.ghost = { s: st[0].s, v: 0, len: this.ghost.len, dwell: 0, next: 1, active: withGhost };
    this.forced = null;
    if (withGhost) { const pre = this.route.signalling.headway - 45; for (let t = 0; t < pre; t += 0.5) this._ghostStep(0.5); }
    for (const sg of this.sigs) { sg.aspect = 3; sg.prev = 3; }
  }
  _ghostStep(dt) {
    const g = this.ghost, t = this.track, r = this.route;
    if (!g.active) return;
    if (g.dwell > 0) { g.dwell -= dt; if (g.dwell <= 0) g.next++; return; }
    const acc = 0.55, dec = 0.65;
    let vt = (t.limitAt(g.s) / 3.6) * this.ghostFactor;
    const nl = t.nextLimit(g.s, 3000);
    if (nl && nl.v / 3.6 < vt) vt = Math.min(vt, Math.sqrt(Math.pow((nl.v / 3.6) * this.ghostFactor, 2) + 2 * dec * Math.max(0, nl.s - g.s)));
    // rear must clear restrictions before accelerating
    vt = Math.min(vt, (t.limitForTrain(g.s, g.s - g.len) / 3.6) * this.ghostFactor);
    const st = r.stations[g.next];
    if (st && g.next < r.stations.length - 1 && r.platformLen) {
      const d = st.s - g.s;
      if (d < 0.6 && g.v < 0.6) { g.v = 0; g.dwell = r.dwell + 15; return; }
      vt = Math.min(vt, Math.sqrt(2 * dec * Math.max(0, d)) + 0.4);
    }
    g.v += clamp(vt - g.v, -dec * 1.3 * dt, acc * dt);
    g.s += g.v * dt;
    if (g.s - g.len > t.length + 300) g.active = false;
  }

  _buildMeshes() {
    const r = this.route, t = this.track;
    const side = r.driveOn === 'left' ? -1 : 1;
    const x = side * (r.env === 'mumbai' ? 2.7 : 3.1);
    const bodyM = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.35 });
    const boardM = this.type === 'ks' ? new THREE.MeshStandardMaterial({ map: mastBoard(), roughness: 0.5 }) : null;
    const lampG = new THREE.CircleGeometry(0.1, 14).rotateY(Math.PI);
    const f = newFrame(), c = new THREE.Color();
    const tint = (g, hex) => { c.setHex(hex); const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
    const lampsDef = {
      in4: { cols: [0xffb000, 0x18ff50, 0xff1a0a, 0xffb000], dy: [0.75, 0.42, 0.09, -0.24] },
      ks: { cols: [0x18ff50, 0xffb000, 0xff1a0a], dy: [0.5, 0.18, -0.14] },
      us: { cols: [0x18ff50, 0xffb000, 0xff1a0a], dy: [0.55, 0.2, -0.15] },
    }[this.type];
    this.lampsDef = lampsDef;
    const poleCol = r.env === 'rhine' || r.env === 'swiss' ? 0xcfd2d4 : 0x6a6d70;
    for (const sg of this.sigs) {
      t.frame(sg.s, f, false);
      const p = f.pos.clone().addScaledVector(f.right, x);
      const gy = Math.min(f.pos.y - 0.9, this.world.groundAt(p.x, p.z));
      const hy = f.pos.y + 4.6;
      const grp = new THREE.Group();
      const n = lampsDef.cols.length, H = hy - gy + 0.6;
      const midY = (lampsDef.dy[0] + lampsDef.dy[n - 1]) / 2;
      const parts = [
        tint(new THREE.CylinderGeometry(0.09, 0.11, H, 8).translate(0, H / 2 + gy - hy, 0), poleCol),
        tint(new THREE.BoxGeometry(0.42, 0.36 * n + 0.2, 0.3).translate(0, midY, 0), 0x111214),
        tint(new THREE.BoxGeometry(this.type === 'ks' ? 0.9 : 0.8, 0.36 * n + 0.5, 0.04).translate(0, midY, 0.17), 0x0c0c0c),
      ];
      for (let i = 0; i < n; i++) {
        parts.push(tint(new THREE.CylinderGeometry(0.15, 0.15, 0.22, 10, 1, true, 0, Math.PI).rotateY(Math.PI).rotateX(Math.PI / 2).translate(0, lampsDef.dy[i] + 0.02, -0.25), 0x111214));
        parts.push(tint(lampG.clone().translate(0, lampsDef.dy[i], -0.16), 0x161616));
      }
      const body = new THREE.Mesh(mergeGeometries(parts), bodyM);
      body.castShadow = true;
      grp.add(body);
      if (boardM) { const mb = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), boardM); mb.position.set(0, -1.1, -0.12); mb.rotation.y = Math.PI; grp.add(mb); }
      sg.lamps = [];
      for (let i = 0; i < n; i++) {
        const m = new THREE.MeshBasicMaterial({ color: lampsDef.cols[i] });
        const lamp = new THREE.Mesh(lampG, m);
        lamp.position.set(0, lampsDef.dy[i], -0.165);
        lamp.visible = false;
        grp.add(lamp);
        const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: lampsDef.cols[i], fog: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
        spr.position.set(0, lampsDef.dy[i], -0.3);
        spr.scale.setScalar(0.9);
        spr.visible = false;
        grp.add(spr);
        sg.lamps.push({ m, lamp, spr, col: lampsDef.cols[i] });
      }
      grp.position.set(p.x, hy, p.z);
      grp.rotation.y = -t.headingAt(sg.s) + Math.PI;
      grp.userData.cullMax = 2600; grp.userData.shadowMax = 120;
      this.world.group.add(grp);
      sg.grp = grp;
      sg.label = signalLabel(r, sg);
    }
  }

  update(dt, playerFront, playerRear, camPos, night) {
    this._ghostStep(dt);
    this.blink += dt;
    const g = this.ghost, n = this.sigs.length, L = this.track.length;
    for (let i = n - 1; i >= 0; i--) {
      const sg = this.sigs[i];
      const end = i + 1 < n ? this.sigs[i + 1].s : L + 5000;
      const ghostOcc = g.active && g.s - g.len < end + 40 && g.s > sg.s - 5;
      const playerOcc = playerRear < end && playerFront > sg.s + 1;
      const held = (this.holdFn ? this.holdFn(sg) : false) || this.forced === sg;
      let a;
      if (ghostOcc || playerOcc || held) a = 0;
      else {
        const nx = i + 1 < n ? this.sigs[i + 1].aspect : 3;
        a = nx === 0 ? 1 : this.type === 'in4' && nx === 1 ? 2 : 3;
      }
      sg.prev = sg.aspect; // aspect shown before this update (used for SPAD / magnet checks)
      sg.aspect = a;
      if (sg.lamps) this._show(sg, camPos, night);
    }
  }

  _show(sg, camPos, night) {
    const a = sg.aspect, T = this.type;
    // lamp index per aspect
    let on = [];
    if (T === 'in4') on = a === 0 ? [2] : a === 1 ? [0] : a === 2 ? [0, 3] : [1];
    else on = a === 0 ? [2] : a === 1 ? [1] : [0];
    const d = camPos.distanceTo(sg.grp.position);
    const sc = clamp(0.7 + d / 140, 0.7, 9) * (0.6 + night * 0.6);
    sg.lamps.forEach((l, i) => {
      const lit = on.includes(i);
      l.lamp.visible = l.spr.visible = lit;
      if (!lit) return;
      l.m.color.setHex(l.col).multiplyScalar(this.gain || 1);
      l.spr.material.color.setHex(l.col).multiplyScalar((this.gain || 1) * 0.6);
      l.spr.material.opacity = lit ? clamp(0.55 + night * 0.45, 0, 1) : 0;
      l.spr.scale.setScalar(sc);
    });
  }

  /** Next signal ahead of s (within look) -> {sig, dist}. */
  nextSignal(s, look = 5000) {
    for (const sg of this.sigs) if (sg.s > s && sg.s - s < look) return { sig: sg, dist: sg.s - s };
    return null;
  }

  /** Distance from s to the rear of the preceding train (for ATC). */
  ghostGap(s) {
    const g = this.ghost;
    if (!g.active) return Infinity;
    return g.s - g.len - s;
  }
}

function mastBoard() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, 64, 64);
  x.fillStyle = '#d01818'; for (let i = 0; i < 4; i++) x.fillRect(0, i * 16, 64, 8);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function signalLabel(route, sg) {
  if (route.env === 'mumbai') return (sg.kind === 'starter' ? 'S' : sg.kind === 'home' ? 'H' : 'A') + (100 + sg.idx);
  if (route.env === 'rhine') return (sg.kind === 'starter' ? 'N' : sg.kind === 'home' ? 'A' : 'B') + (sg.idx + 1);
  return `${Math.round(sg.s / 160.9) / 10}`;
}

export const ASPECT_NAMES = {
  in4: ['RED — Stop', 'YELLOW — Caution', 'DOUBLE YELLOW — Attention', 'GREEN — Proceed'],
  ks: ['Hp 0 — Halt', 'Ks 2 — Halt erwarten', '', 'Ks 1 — Fahrt'],
  us: ['STOP', 'APPROACH', '', 'CLEAR'],
};
