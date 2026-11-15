import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeCanvas, texFrom, rng, clamp } from './util.js';

/**
 * Procedural architecture: a set of unique building archetypes per city, each modelled with
 * real geometry (balconies, shopfronts, setbacks, bay windows, pitched/mansard roofs, rooftop
 * clutter) and photo-based facade textures (scanned wall material + painted windows).
 * Archetypes are instanced many times with per-instance tint and rotation.
 */

/* ------------------------------------------------------------------ texture helpers */
function heightToNormal(src, strength = 2) {
  const w = src.width, h = src.height;
  const d = src.getContext('2d').getImageData(0, 0, w, h).data;
  const [c, x] = makeCanvas(w, h);
  const img = x.createImageData(w, h), o = img.data;
  const H = (i, j) => d[(((j + h) % h) * w + ((i + w) % w)) * 4] / 255;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const dx = (H(i + 1, j) - H(i - 1, j)) * strength, dy = (H(i, j + 1) - H(i, j - 1)) * strength;
    const l = Math.hypot(dx, dy, 1), k = (j * w + i) * 4;
    o[k] = (-dx / l * 0.5 + 0.5) * 255; o[k + 1] = (dy / l * 0.5 + 0.5) * 255; o[k + 2] = (1 / l * 0.5 + 0.5) * 255; o[k + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return texFrom(c, { srgb: false, repeat: true });
}
function photoBG(ctx, img, W, H, tint, alpha = 1, scale = 1, mode = 'overlay') {
  ctx.fillStyle = tint; ctx.fillRect(0, 0, W, H);
  if (!img) return;
  const s = (img.width || 1024) * scale;
  if (mode === 'multiply') {
    // strongly patterned materials (brick): the photograph carries the colour, the tint only shifts it
    for (let y = 0; y < H; y += s) for (let x = 0; x < W; x += s) ctx.drawImage(img, x, y, s, s);
    ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = tint; ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = 'rgba(70,48,38,0.55)'; ctx.fillRect(0, 0, W, H);
  } else {
    ctx.globalCompositeOperation = 'overlay'; ctx.globalAlpha = 0.75 * alpha;
    for (let y = 0; y < H; y += s) for (let x = 0; x < W; x += s) ctx.drawImage(img, x, y, s, s);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

/**
 * Facade texture = 4 bays x 4 floors. Returns {map, rough, emis} canvases.
 * opts: bayW, floorH (metres) define the physical tile size.
 */
function facade(style, photos, seed) {
  const W = 1024, H = 1024, r = rng(seed);
  const [c, x] = makeCanvas(W, H), [rc, rx] = makeCanvas(W, H), [ec, ex] = makeCanvas(W, H);
  rx.fillStyle = '#e8e8e8'; rx.fillRect(0, 0, W, H);
  ex.fillStyle = '#000'; ex.fillRect(0, 0, W, H);
  const bw = W / 4, fh = H / 4;
  const curtains = ['#d8c8a8', '#b8433a', '#3a5a8a', '#e8e0d0', '#6a8a4a', '#c89a3a', '#f0f0f0'];
  const win = (X, Y, w, h, o = {}) => {
    const lit = r() < (o.litP ?? 0.4);
    // reveal / frame
    x.fillStyle = o.frame || '#ece8e0'; x.fillRect(X - 5, Y - 5, w + 10, h + 10);
    x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillRect(X, Y, w, 6);
    // glass with sky reflection gradient and interior hint
    const g = x.createLinearGradient(X, Y, X + w * 0.6, Y + h);
    g.addColorStop(0, '#8fa3b8'); g.addColorStop(0.45, '#3c4a59'); g.addColorStop(1, '#1d242c');
    x.fillStyle = g; x.fillRect(X, Y, w, h);
    if (r() < 0.55) { x.fillStyle = curtains[Math.floor(r() * curtains.length)]; x.globalAlpha = 0.55; x.fillRect(X + (r() < 0.5 ? 0 : w * 0.55), Y + 4, w * 0.45, h - 4); x.globalAlpha = 1; }
    if (o.mullion !== false) { x.fillStyle = o.frame || '#ece8e0'; x.fillRect(X + w / 2 - 3, Y, 6, h); if (o.transom) x.fillRect(X, Y + h * 0.3, w, 5); }
    if (o.bars) { x.fillStyle = '#4a4a46'; for (let i = 1; i < 5; i++) x.fillRect(X, Y + (h * i) / 5, w, 3); for (let i = 1; i < 4; i++) x.fillRect(X + (w * i) / 4, Y, 3, h); }
    if (o.sill !== false) { x.fillStyle = 'rgba(255,255,255,0.75)'; x.fillRect(X - 8, Y + h + 4, w + 16, 8); x.fillStyle = 'rgba(0,0,0,0.3)'; x.fillRect(X - 8, Y + h + 12, w + 16, 4); }
    rx.fillStyle = '#121212'; rx.fillRect(X, Y, w, h);
    if (lit) { ex.fillStyle = r() < 0.7 ? '#ffc98a' : '#dff0ff'; ex.fillRect(X + 4, Y + 4, w - 8, h - 8); }
    if (o.shutters) { x.fillStyle = o.shutters; x.fillRect(X - 5 - w * 0.42, Y - 5, w * 0.42, h + 10); x.fillRect(X + w + 5, Y - 5, w * 0.42, h + 10); x.fillStyle = 'rgba(0,0,0,0.25)'; for (let yy = Y; yy < Y + h; yy += 9) { x.fillRect(X - 5 - w * 0.42, yy, w * 0.42, 2); x.fillRect(X + w + 5, yy, w * 0.42, 2); } }
  };
  const grime = (k = 1) => {
    for (let i = 0; i < 140 * k; i++) { x.fillStyle = `rgba(40,36,30,${0.04 + r() * 0.12 * k})`; const X = r() * W, w = 3 + r() * 14; x.fillRect(X, r() * H * 0.8, w, 60 + r() * 300); }
    const g = x.createLinearGradient(0, H, 0, H * 0.75); g.addColorStop(0, `rgba(30,25,20,${0.25 * k})`); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, W, H);
  };
  switch (style) {
    case 'chawl': // old Mumbai residential: stained plaster, barred windows, AC boxes, laundry
      photoBG(x, photos.plaster, W, H, ['#e6dcc8', '#d8e0e0', '#e8d0c0', '#d8d8b8'][Math.floor(r() * 4)], 1, 0.5);
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) {
        win(bx * bw + bw * 0.2, by * fh + fh * 0.18, bw * 0.6, fh * 0.48, { bars: true, frame: '#7d8a8a', litP: 0.5 });
        if (r() < 0.3) { x.fillStyle = '#9da2a4'; x.fillRect(bx * bw + bw * 0.62, by * fh + fh * 0.7, bw * 0.3, fh * 0.2); x.fillStyle = '#555'; for (let i = 0; i < 6; i++) x.fillRect(bx * bw + bw * 0.64 + i * 12, by * fh + fh * 0.72, 4, fh * 0.16); }
        if (r() < 0.25) { for (let i = 0; i < 5; i++) { x.fillStyle = curtains[Math.floor(r() * curtains.length)]; x.fillRect(bx * bw + 10 + i * 40, by * fh + fh * 0.72, 30, 40); } }
      }
      grime(1.4);
      break;
    case 'apt': // painted RCC apartment block
      photoBG(x, photos.concrete, W, H, ['#f0ead8', '#e0e8f0', '#f0dcd0', '#e4ecd8', '#f4f0e8'][Math.floor(r() * 5)], 1, 0.5);
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) win(bx * bw + bw * 0.15, by * fh + fh * 0.2, bw * 0.7, fh * 0.5, { frame: '#f4f4f0', transom: true, bars: r() < 0.4 });
      grime(0.9);
      break;
    case 'glass': // curtain-wall tower: high-reflectance coated glass (bright albedo + metalness = mirror)
      x.fillStyle = '#8f9aa4'; x.fillRect(0, 0, W, H);
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 8; bx++) {
        const X = bx * (W / 8), Y = by * fh, g = x.createLinearGradient(X, Y, X + W / 8, Y + fh);
        const t = r() * 0.12;
        g.addColorStop(0, `rgb(${178 + t * 60},${196 + t * 40},${210 + t * 30})`); g.addColorStop(1, `rgb(${150 + t * 50},${168 + t * 40},${186 + t * 30})`);
        x.fillStyle = g; x.fillRect(X + 3, Y + 3, W / 8 - 6, fh - 16);
        if (r() < 0.35) { ex.fillStyle = '#e8f2ff'; ex.fillRect(X + 3, Y + 3, W / 8 - 6, fh - 16); }
      }
      x.fillStyle = '#9aa3aa'; for (let by = 0; by < 4; by++) x.fillRect(0, by * fh + fh - 14, W, 14);
      rx.fillStyle = '#0a0a0a'; rx.fillRect(0, 0, W, H);
      rx.fillStyle = '#909090'; for (let by = 0; by < 4; by++) rx.fillRect(0, by * fh + fh - 14, W, 14);
      break;
    case 'mansion': // Japanese apartment ("mansion"): tiled facade, balcony doors
      photoBG(x, photos.concrete, W, H, ['#efece4', '#e8e0d0', '#dcd4c4', '#f2f2ee'][Math.floor(r() * 4)], 1, 0.35);
      x.strokeStyle = 'rgba(0,0,0,0.06)'; for (let yy = 0; yy < H; yy += 14) { x.beginPath(); x.moveTo(0, yy); x.lineTo(W, yy); x.stroke(); }
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) win(bx * bw + bw * 0.1, by * fh + fh * 0.12, bw * 0.8, fh * 0.7, { frame: '#bfc4c8', sill: false, litP: 0.45 });
      grime(0.4);
      break;
    case 'brick': // London stock brick with white sash windows
      photoBG(x, photos.brick, W, H, ['#e0b8a0', '#d8a890', '#e8c8b0', '#cfa088'][Math.floor(r() * 4)], 1, 0.5, 'multiply');
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) win(bx * bw + bw * 0.28, by * fh + fh * 0.14, bw * 0.44, fh * 0.62, { frame: '#f4f2ec', transom: true, litP: 0.35 });
      grime(0.6);
      break;
    case 'euro': // European plaster house with shutters
      photoBG(x, photos.plaster, W, H, ['#f2ecdf', '#ede0c4', '#f0d8c0', '#e4e8e0', '#f4e4b8'][Math.floor(r() * 5)], 1, 0.5);
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) win(bx * bw + bw * 0.33, by * fh + fh * 0.18, bw * 0.34, fh * 0.52, { frame: '#f7f7f4', shutters: ['#3a5a3a', '#6a3a2a', '#3a4a6a', '#7a6a4a'][Math.floor(seed % 4)], litP: 0.3 });
      grime(0.4);
      break;
    case 'chalet': // Swiss chalet: dark timber
      photoBG(x, null, W, H, '#6a4428');
      for (let yy = 0; yy < H; yy += 26) { x.fillStyle = `rgba(30,18,10,${0.3 + r() * 0.3})`; x.fillRect(0, yy, W, 3); }
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) win(bx * bw + bw * 0.3, by * fh + fh * 0.2, bw * 0.4, fh * 0.45, { frame: '#f2ece0', shutters: '#8a2a1a', litP: 0.3 });
      break;
    case 'haussmann': // Paris: cream ashlar, tall windows, wrought iron balconies
      photoBG(x, photos.sandstone, W, H, '#f4e6c8', 1, 0.5);
      x.fillStyle = 'rgba(90,70,40,0.25)'; for (let yy = 0; yy < H; yy += 42) x.fillRect(0, yy, W, 2);
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) {
        win(bx * bw + bw * 0.3, by * fh + fh * 0.08, bw * 0.4, fh * 0.74, { frame: '#f6efe0', transom: true, sill: false, litP: 0.35 });
        x.fillStyle = '#1c1c1c'; x.fillRect(bx * bw + bw * 0.24, by * fh + fh * 0.62, bw * 0.52, 5);
        for (let i = 0; i < 12; i++) x.fillRect(bx * bw + bw * 0.24 + i * (bw * 0.52 / 11), by * fh + fh * 0.62, 3, fh * 0.2);
        x.fillRect(bx * bw + bw * 0.24, by * fh + fh * 0.82, bw * 0.52, 4);
      }
      grime(0.35);
      break;
    case 'sandstone': // Delhi: red/buff sandstone and plaster
      photoBG(x, photos.sandstone, W, H, ['#e8c8a0', '#d8a888', '#f0dcc0'][Math.floor(r() * 3)], 1, 0.5);
      for (let by = 0; by < 4; by++) for (let bx = 0; bx < 4; bx++) win(bx * bw + bw * 0.22, by * fh + fh * 0.2, bw * 0.56, fh * 0.48, { frame: '#e8e0d0', bars: r() < 0.6, litP: 0.4 });
      grime(1.0);
      break;
    default: // industrial shed
      photoBG(x, photos.metal, W, H, '#b4b8ba', 1, 0.5);
      for (let i = 0; i < W; i += 22) { x.fillStyle = 'rgba(0,0,0,0.16)'; x.fillRect(i, 0, 8, H); }
      rx.fillStyle = '#707070'; rx.fillRect(0, 0, W, H);
  }
  return { c, rc, ec };
}

const SHOP_WORDS = {
  mumbai: ['जनरल स्टोर', 'मेडिकल', 'SHREE STORES', 'TAILORS', 'CHEMIST', 'VADA PAV', 'MOBILE REPAIR', 'स्वीट्स', 'HARDWARE', 'CYBER CAFE'],
  delhi: ['मिठाई भंडार', 'GENERAL STORE', 'टेलर्स', 'PHOTOSTAT', 'DHABA', 'ELECTRICALS', 'मेडिकल स्टोर', 'BOOK DEPOT'],
  tokyo: ['ラーメン', '居酒屋', '薬局', 'カフェ', '書店', '不動産', '歯科', 'クリーニング', '焼肉', '花屋'],
  london: ['NEWSAGENT', 'CAFÉ', 'LAUNDERETTE', 'BARBER', 'FISH & CHIPS', 'OFF LICENCE', 'BAKERY', 'FLORIST'],
  paris: ['BOULANGERIE', 'CAFÉ', 'PHARMACIE', 'TABAC', 'BRASSERIE', 'FLEURISTE', 'LIBRAIRIE', 'FROMAGERIE'],
  rhine: ['Bäckerei', 'Apotheke', 'Café', 'Metzgerei', 'Weinstube', 'Blumen'],
  swiss: ['Bäckerei', 'Apotheke', 'Café', 'Käserei', 'Post', 'Sport'],
};
function shopfront(env, photos, seed) {
  const W = 1024, H = 256, r = rng(seed);
  const [c, x] = makeCanvas(W, H), [rc, rx] = makeCanvas(W, H), [ec, ex] = makeCanvas(W, H);
  rx.fillStyle = '#d0d0d0'; rx.fillRect(0, 0, W, H);
  ex.fillStyle = '#000'; ex.fillRect(0, 0, W, H);
  photoBG(x, photos.concrete, W, H, '#c8c4bc', 1, 0.3);
  const words = SHOP_WORDS[env] || SHOP_WORDS.london;
  const n = 2;
  for (let i = 0; i < n; i++) {
    const X = (i * W) / n + 10, w = W / n - 20;
    const signCol = ['#c0392b', '#1f5f9f', '#e0a020', '#2e7d32', '#6a1b9a', '#f4f4f0', '#111111'][Math.floor(r() * 7)];
    x.fillStyle = signCol; x.fillRect(X, 8, w, 56);
    const word = words[Math.floor(r() * words.length)];
    x.fillStyle = signCol === '#f4f4f0' ? '#222' : '#ffffff';
    x.font = `bold ${env === 'tokyo' ? 40 : 34}px ${env === 'tokyo' ? '"Yu Gothic", "Meiryo"' : env === 'mumbai' || env === 'delhi' ? '"Nirmala UI", Arial' : 'Arial'}`;
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(word, X + w / 2, 37);
    ex.fillStyle = signCol; ex.fillRect(X, 8, w, 56);
    const shut = r() < (env === 'mumbai' || env === 'delhi' ? 0.35 : 0.15);
    if (shut) { // rolling shutter
      photoBG(x, null, 0, 0, '#000');
      x.fillStyle = '#8f9396'; x.fillRect(X, 72, w, H - 80);
      for (let yy = 72; yy < H - 8; yy += 7) { x.fillStyle = 'rgba(0,0,0,0.22)'; x.fillRect(X, yy, w, 2); }
      x.fillStyle = 'rgba(120,60,20,0.25)'; x.fillRect(X, H - 40, w, 32);
    } else {
      const g = x.createLinearGradient(X, 72, X, H);
      g.addColorStop(0, '#d8c8a0'); g.addColorStop(1, '#5a4a38');
      x.fillStyle = g; x.fillRect(X + 6, 76, w - 12, H - 86);
      for (let k = 0; k < 14; k++) { x.fillStyle = `hsl(${Math.floor(r() * 360)},45%,${35 + r() * 30}%)`; x.fillRect(X + 12 + r() * (w - 40), 110 + r() * 100, 14 + r() * 26, 10 + r() * 30); }
      x.fillStyle = 'rgba(180,200,220,0.25)'; x.fillRect(X + 6, 76, w - 12, H - 86);
      x.fillStyle = '#2a2a2a'; x.fillRect(X + w * 0.5 - 3, 76, 6, H - 86);
      rx.fillStyle = '#151515'; rx.fillRect(X + 6, 76, w - 12, H - 86);
      ex.fillStyle = '#ffdcae'; ex.fillRect(X + 6, 76, w - 12, H - 86);
    }
  }
  return { c, rc, ec };
}
function roofTiles(kind, seed) {
  const W = 512, H = 512, r = rng(seed);
  const [c, x] = makeCanvas(W, H), [hc, hx] = makeCanvas(W, H);
  const base = kind === 'slate' ? [58, 62, 70] : kind === 'terracotta' ? [150, 72, 48] : kind === 'zinc' ? [118, 126, 134] : [92, 64, 44];
  hx.fillStyle = '#000'; hx.fillRect(0, 0, W, H);
  const rows = kind === 'zinc' ? 0 : 16, rh = H / Math.max(rows, 1);
  if (kind === 'zinc') {
    x.fillStyle = `rgb(${base})`; x.fillRect(0, 0, W, H);
    for (let i = 0; i < W; i += 32) { x.fillStyle = 'rgba(255,255,255,0.18)'; x.fillRect(i, 0, 4, H); hx.fillStyle = '#fff'; hx.fillRect(i, 0, 4, H); }
  } else for (let j = 0; j < rows; j++) {
    const off = (j % 2) * 16;
    for (let i = -32; i < W; i += 32) {
      const k = 0.8 + r() * 0.35;
      x.fillStyle = `rgb(${base[0] * k},${base[1] * k},${base[2] * k})`;
      x.fillRect(i + off + 1, j * rh + 1, 30, rh - 2);
      const g = hx.createLinearGradient(0, j * rh, 0, (j + 1) * rh); g.addColorStop(0, '#222'); g.addColorStop(1, '#fff');
      hx.fillStyle = g; hx.fillRect(i + off + 1, j * rh + 1, 30, rh - 2);
    }
  }
  for (let i = 0; i < 400; i++) { x.fillStyle = `rgba(${r() < 0.5 ? '40,50,30' : '90,90,80'},${r() * 0.12})`; x.fillRect(r() * W, r() * H, 3 + r() * 20, 3 + r() * 20); }
  return { map: texFrom(c, { repeat: true }), normalMap: heightToNormal(hc, 3) };
}

/* ------------------------------------------------------------------ geometry helpers */
/** Box with metric UVs on its side faces (u: horizontal metres / tw, v: vertical metres / th). */
function box(w, h, d, x, y, z, tw = 12, th = 12.4, v0 = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
    const i = f * 4 + k;
    if (f === 2 || f === 3) { uv.setXY(i, 0.003, 0.003); continue; } // roofs/soffits sample the roof patch
    uv.setXY(i, uv.getX(i) * (dims[f][0] / tw), uv.getY(i) * (dims[f][1] / th) + v0 / th);
  }
  g.translate(x, y + h / 2, z);
  return g;
}
function gable(w, h, d, x, y, z, overhang = 0.4, along = 'z') {
  // triangular prism roof with metric UVs, ridge along z (depth)
  const W2 = w / 2 + overhang, D2 = d / 2 + overhang;
  const P = [[-W2, 0, D2], [W2, 0, D2], [0, h, D2], [-W2, 0, -D2], [W2, 0, -D2], [0, h, -D2]];
  const slope = Math.hypot(W2, h);
  const quads = [[0, 3, 5, 2], [4, 1, 2, 5]];
  const pos = [], uv = [];
  for (const q of quads) {
    const [a, b, c2, d2] = q.map((i) => P[i]);
    pos.push(...a, ...b, ...c2, ...a, ...c2, ...d2);
    const U = 2 * D2 / 4, V = slope / 4;
    uv.push(0, 0, U, 0, U, V, 0, 0, U, V, 0, V);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  if (along === 'x') g.rotateY(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}
/** The two triangular gable-end walls matching gable(); uses facade UVs. */
function gableEnds(w, h, d, x, y, z, along = 'z') {
  const W2 = w / 2, D2 = d / 2;
  const pos = [-W2, 0, D2, W2, 0, D2, 0, h, D2, W2, 0, -D2, -W2, 0, -D2, 0, h, -D2];
  const uv = [0, 0, w / 12, 0, w / 24, h / 12.4, 0, 0, w / 12, 0, w / 24, h / 12.4];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  if (along === 'x') g.rotateY(Math.PI / 2);
  g.translate(x, y, z);
  return g;
}
const cyl = (r1, r2, h, x, y, z, s = 12) => new THREE.CylinderGeometry(r1, r2, h, s).translate(x, y + h / 2, z);

/* ------------------------------------------------------------------ material library per city */
export function cityMaterials(env, tex, seed = 1) {
  const photos = { plaster: tex.plaster.map?.image, concrete: tex.concrete.map?.image, brick: tex.brick.map?.image, sandstone: tex.sandstone.map?.image, metal: tex.metal.map?.image };
  const styles = {
    mumbai: ['chawl', 'chawl', 'apt', 'apt', 'apt', 'glass'],
    delhi: ['sandstone', 'sandstone', 'apt', 'apt', 'chawl'],
    tokyo: ['mansion', 'mansion', 'mansion', 'apt', 'glass', 'glass'],
    london: ['brick', 'brick', 'brick', 'apt', 'glass'],
    rhine: ['euro', 'euro', 'euro', 'euro'],
    swiss: ['euro', 'chalet', 'chalet', 'euro'],
    paris: ['haussmann', 'haussmann', 'euro', 'euro'],
    arizona: ['shed', 'shed'],
  }[env] || ['euro'];
  const detailN = { brick: tex.brick.normalMap, sandstone: tex.sandstone.normalMap, haussmann: tex.sandstone.normalMap, glass: null, shed: tex.metal.normalMap };
  const walls = styles.map((st, i) => {
    const f = facade(st, photos, seed * 31 + i * 7);
    const m = new THREE.MeshStandardMaterial({
      map: texFrom(f.c, { repeat: true }), roughnessMap: texFrom(f.rc, { srgb: false, repeat: true }), emissiveMap: texFrom(f.ec, { repeat: true }),
      emissive: 0xffffff, emissiveIntensity: 0, roughness: 1, metalness: st === 'glass' ? 0.92 : 0,
      normalMap: detailN[st] === undefined ? tex.plaster.normalMap : detailN[st], normalScale: new THREE.Vector2(0.6, 0.6),
    });
    m.userData.style = st;
    return m;
  });
  const shops = [0, 1, 2].map((i) => {
    const f = shopfront(env, photos, seed * 13 + i);
    return new THREE.MeshStandardMaterial({ map: texFrom(f.c, { repeat: true }), roughnessMap: texFrom(f.rc, { srgb: false, repeat: true }), emissiveMap: texFrom(f.ec, { repeat: true }), emissive: 0xffffff, emissiveIntensity: 0, roughness: 1 });
  });
  const roofKind = { rhine: 'slate', swiss: 'wood', paris: 'zinc', london: 'slate' }[env] || 'terracotta';
  const rt = roofTiles(roofKind, seed);
  const parisTerra = roofTiles('terracotta', seed + 1);
  const S = (o) => new THREE.MeshStandardMaterial(o);
  const roof = S({ ...rt, roughness: 0.85, metalness: roofKind === 'zinc' ? 0.5 : 0 }), roof2 = S({ ...parisTerra, roughness: 0.9 });
  for (const m of [...walls, ...shops, roof, roof2]) m.vertexColors = true;
  return {
    walls, shops, roof, roof2,
    props: S({ vertexColors: true, roughness: 0.7, metalness: 0.15 }),
    // detail-layer colours (numbers => instanced near-camera detail)
    concrete: 0xcfcbc3, metal: 0xb4b8ba, dark: 0x1a1b1c, tank: 0x151617, wood: 0x5a3a22, railing: 0x2c2c2c, panel: 0xdde3e6,
    sign: [0xc0392b, 0x1f5f9f, 0xe0a020, 0x2e7d32, 0xf2f2f2],
  };
}

/* ------------------------------------------------------------------ archetype generator */
/**
 * Returns [{parts:[{g, m}], w, d, h}] — unique buildings for the city.
 * band: 'near' (lowrise, close to the line), 'mid', 'tall'
 */
export function makeArchetypes(env, M, count, seed = 7) {
  const r = rng(seed);
  const out = [];
  const pickWall = (filter) => { const c = M.walls.filter((m) => filter(m.userData.style)); return c.length ? c[Math.floor(r() * c.length)] : M.walls[0]; };
  for (let a = 0; a < count; a++) {
    const parts = [];
    const add = (g, m) => parts.push({ g, m });
    const kind = a / count;
    let w, d, h;
    if (env === 'mumbai' || env === 'delhi') {
      const tower = env === 'mumbai' && kind > 0.82;
      const floors = tower ? 18 + Math.floor(r() * 30) : 2 + Math.floor(r() * (kind > 0.5 ? 10 : 4));
      w = tower ? 22 + r() * 14 : 9 + r() * 16; d = tower ? 20 + r() * 12 : 9 + r() * 12;
      const fh = 3.1, shop = !tower && r() < 0.7;
      const wall = tower ? pickWall((s) => s === 'glass') : pickWall((s) => s !== 'glass');
      const y0 = shop ? 4.0 : 0;
      if (shop) add(box(w, 4.0, d, 0, 0, 0, w / Math.max(1, Math.round(w / 6)) * 2, 4.0), M.shops[Math.floor(r() * 3)]);
      h = y0 + floors * fh;
      if (tower) {
        const podium = 4 * fh;
        add(box(w + 6, podium, d + 6, 0, 0, 0), pickWall((s) => s === 'apt'));
        add(box(w, h - podium, d, 0, podium, 0), wall);
        add(box(w * 0.4, 4, d * 0.4, 0, h, 0), M.concrete);
        h += 4;
      } else {
        add(box(w, floors * fh, d, 0, y0, 0), wall);
        // balconies with railings on the front face, every other bay
        const bays = Math.max(1, Math.floor(w / 3));
        for (let f = 1; f < floors; f++) for (let b = 0; b < bays; b++) {
          if (r() < 0.45) continue;
          const bx = -w / 2 + (b + 0.5) * (w / bays);
          add(box(w / bays - 0.3, 0.14, 1.1, bx, y0 + f * fh - 0.07, d / 2 + 0.55), M.concrete);
          add(box(w / bays - 0.3, 0.9, 0.05, bx, y0 + f * fh + 0.07, d / 2 + 1.08), M.railing);
          if (r() < 0.4) add(box(0.9, 0.6, 0.45, bx + 0.6, y0 + f * fh + 0.6, d / 2 + 0.3), M.metal); // AC unit
        }
        // parapet + water tanks + stair room + dish
        add(box(w, 0.9, 0.2, 0, h, d / 2 - 0.1), M.concrete); add(box(w, 0.9, 0.2, 0, h, -d / 2 + 0.1), M.concrete);
        add(box(0.2, 0.9, d, w / 2 - 0.1, h, 0), M.concrete); add(box(0.2, 0.9, d, -w / 2 + 0.1, h, 0), M.concrete);
        const nt = 1 + Math.floor(r() * 3);
        for (let i = 0; i < nt; i++) { const tx = (r() - 0.5) * w * 0.6, tz = (r() - 0.5) * d * 0.6; add(cyl(0.65, 0.65, 1.3, tx, h, tz, 14), M.tank); add(cyl(0.3, 0.65, 0.25, tx, h + 1.3, tz, 14), M.tank); }
        if (r() < 0.6) add(box(3, 2.6, 3, w * 0.25, h, -d * 0.2), wall);
        if (r() < 0.5) add(cyl(0.02, 0.45, 0.2, -w * 0.3, h + 1.2, d * 0.3, 10).rotateX(0.6), M.metal);
      }
    } else if (env === 'tokyo') {
      const office = kind > 0.7;
      const floors = office ? 12 + Math.floor(r() * 30) : 3 + Math.floor(r() * 9);
      w = office ? 24 + r() * 20 : 10 + r() * 16; d = office ? 20 + r() * 16 : 9 + r() * 10;
      const fh = office ? 3.8 : 2.9;
      const shop = r() < 0.6, y0 = shop ? 4.2 : 0;
      if (shop) add(box(w, 4.2, d, 0, 0, 0, 6, 4.2), M.shops[Math.floor(r() * 3)]);
      const wall = office ? pickWall((s) => s === 'glass') : pickWall((s) => s === 'mansion' || s === 'apt');
      h = y0 + floors * fh;
      if (office && r() < 0.6) {
        const h1 = h * 0.6;
        add(box(w, h1 - y0, d, 0, y0, 0, 12, 12.4), wall);
        add(box(w * 0.7, h - h1, d * 0.75, 0, h1, 0, 12, 12.4), wall);
      } else add(box(w, h - y0, d, 0, y0, 0, 12, 12.4), wall);
      if (!office) {
        // continuous balcony slabs with frosted panels — the Japanese mansion look
        for (let f = 1; f < floors; f++) {
          add(box(w, 0.15, 1.2, 0, y0 + f * fh - 0.1, d / 2 + 0.6), M.concrete);
          add(box(w, 1.0, 0.06, 0, y0 + f * fh + 0.05, d / 2 + 1.17), M.panel);
        }
        if (r() < 0.5) add(box(w * 0.2, 2.5, d * 0.25, w * 0.3, h, 0), M.concrete);
      }
      for (let i = 0; i < 2 + Math.floor(r() * 4); i++) add(box(1.4, 1.0, 0.9, (r() - 0.5) * w * 0.7, h, (r() - 0.5) * d * 0.7), M.metal);
      if (r() < 0.35) { add(box(w * 0.6, 3.2, 0.25, 0, h + 1.2, 0), M.sign[Math.floor(r() * 5)]); add(box(0.2, 1.2, 0.2, -w * 0.25, h, 0), M.railing); add(box(0.2, 1.2, 0.2, w * 0.25, h, 0), M.railing); }
    } else if (env === 'london') {
      if (kind < 0.7) { // terrace of 5 houses with bay windows, chimneys
        const n = 5, hw = 5.4; w = n * hw; d = 9; const floors = 2 + (r() < 0.4 ? 1 : 0), fh = 3.0;
        h = floors * fh;
        const wall = pickWall((s) => s === 'brick');
        add(box(w, h, d, 0, 0, 0, 12, 12.4), wall);
        for (let i = 0; i < n; i++) {
          const cx = -w / 2 + (i + 0.5) * hw;
          add(box(2.6, 2 * fh - 0.2, 0.8, cx - 0.9, 0, d / 2 + 0.4, 3, 12.4), wall); // bay window
          add(box(2.8, 0.25, 1.0, cx - 0.9, 2 * fh - 0.2, d / 2 + 0.4), 0x3e4249);
          add(box(0.9, 2.2, 0.12, cx + 1.6, 0, d / 2 + 0.06), M.sign[Math.floor(r() * 5)]); // front door
          add(box(0.8, 1.4, 1.6, cx + hw / 2 - 0.4, h + d * 0.28, 0), wall);
          for (const k of [-0.25, 0.25]) add(cyl(0.12, 0.12, 0.5, cx + hw / 2 - 0.4, h + d * 0.28 + 1.4, k, 6), 0xa5583a);
        }
        add(gable(d, d * 0.45, w, 0, h, 0, 0.3, 'x'), M.roof); add(gableEnds(d, d * 0.45, w, 0, h, 0, 'x'), wall);
        h += d * 0.45;
      } else {
        const floors = 6 + Math.floor(r() * 12); w = 20 + r() * 20; d = 14 + r() * 10; h = floors * 3;
        add(box(w, h, d, 0, 0, 0), pickWall((s) => s !== 'brick' || r() < 0.5));
        for (let f = 1; f < floors; f++) add(box(w * 0.92, 0.14, 1.0, 0, f * 3 - 0.07, d / 2 + 0.5), M.concrete);
      }
    } else if (env === 'paris') {
      if (kind < 0.6) { // Haussmannian block with mansard roof
        const floors = 5 + Math.floor(r() * 2), fh = 3.4; w = 16 + r() * 18; d = 14 + r() * 6;
        add(box(w, 4.5, d, 0, 0, 0, 6, 4.5), M.shops[Math.floor(r() * 3)]);
        h = 4.5 + floors * fh;
        add(box(w, floors * fh, d, 0, 4.5, 0), pickWall((s) => s === 'haussmann'));
        for (const f of [2, 5]) add(box(w, 0.16, 1.0, 0, 4.5 + (f - 1) * fh + 0.8, d / 2 + 0.5), M.concrete);
        // mansard: steep zinc slopes with dormers
        const mg = new THREE.CylinderGeometry(0.5, 0.5, 1, 4, 1).rotateY(Math.PI / 4);
        mg.scale(w * 1.414 * 0.92, 4, d * 1.414 * 0.92); mg.translate(0, h + 2, 0);
        const P = mg.attributes.position; for (let i = 0; i < P.count; i++) if (P.getY(i) > h + 2.1) { P.setX(i, P.getX(i) * 0.78); P.setZ(i, P.getZ(i) * 0.7); }
        mg.computeVertexNormals();
        add(mg, M.roof);
        for (let i = 0; i < Math.floor(w / 3.2); i++) add(box(1.2, 1.5, 1.0, -w / 2 + 1.6 + i * 3.2, h + 0.6, d / 2 - 0.3, 3, 3), pickWall((s) => s === 'haussmann'));
        for (let i = 0; i < 3; i++) add(box(1.0, 1.8, 0.6, (r() - 0.5) * w * 0.7, h + 3.6, 0), M.concrete);
        h += 5.4;
      } else { // farmhouse with terracotta roof
        w = 12 + r() * 8; d = 8 + r() * 4; h = 6 + r() * 2;
        add(box(w, h, d, 0, 0, 0), pickWall((s) => s === 'euro'));
        add(gable(d, d * 0.4, w, 0, h, 0, 0.5, 'x'), M.roof2); add(gableEnds(d, d * 0.4, w, 0, h, 0, 'x'), M.walls.find((m) => m.userData.style === 'euro') || M.walls[0]);
        h += d * 0.4;
      }
    } else if (env === 'rhine' || env === 'swiss') {
      w = 7 + r() * 7; d = 8 + r() * 6; const floors = 2 + Math.floor(r() * 2), fh = 2.9;
      h = floors * fh;
      const chalet = env === 'swiss' && r() < 0.6;
      if (chalet) {
        add(box(w, fh, d, 0, 0, 0), pickWall((s) => s === 'euro'));
        add(box(w, h - fh, d, 0, fh, 0), pickWall((s) => s === 'chalet'));
        add(box(w + 0.2, 0.12, 1.2, 0, fh + 0.05, d / 2 + 0.6), M.wood);
        add(box(w + 0.2, 1.0, 0.08, 0, fh + 0.17, d / 2 + 1.16), M.wood);
        add(gable(w, w * 0.3, d, 0, h, 0, 1.3), M.roof); add(gableEnds(w, w * 0.3, d, 0, h, 0), pickWall((s) => s === 'chalet'));
        h += w * 0.3;
      } else {
        const hw = pickWall((s) => s === 'euro');
        add(box(w, h, d, 0, 0, 0), hw);
        const rh = w * 0.62;
        add(gable(w, rh, d, 0, h, 0, 0.45), M.roof); add(gableEnds(w, rh, d, 0, h, 0), hw);
        if (r() < 0.6) { add(box(1.6, 1.4, 1.4, w * 0.12, h + rh * 0.25, d * 0.2), pickWall((s) => s === 'euro')); add(gable(1.6, 0.8, 1.6, w * 0.12, h + rh * 0.25 + 1.4, d * 0.2, 0.15), M.roof); }
        add(box(0.7, 1.6, 0.7, -w * 0.2, h + rh * 0.55, -d * 0.2), M.concrete);
        h += rh;
      }
    } else { // arizona sheds
      w = 12 + r() * 20; d = 10 + r() * 24; h = 4 + r() * 4;
      add(box(w, h, d, 0, 0, 0, 12, 12.4), M.walls[0]);
      add(gable(w, 1.2, d, 0, h, 0, 0.3), M.roof);
    }
    out.push(finishArchetype(parts, { w, d, h }));
  }
  return out;
}

/* ------------------------------------------------------------------ rendering strategy
 * A city has thousands of buildings, so they are drawn in two layers:
 *  - CORE (walls, shopfronts, roofs): baked into one static mesh per material per stretch of line.
 *    A whole district costs a handful of draw calls and is culled as a block when off-screen.
 *  - DETAIL (balconies, railings, AC units, water tanks, chimneys): one instanced mesh per archetype,
 *    refilled with only the buildings near the camera. Far buildings never pay for it.
 */
function toArrays(geos) {
  // merge to flat non-indexed position / normal / uv arrays
  const parts = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  let o = 0;
  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3); nrm.set(g.attributes.normal.array, o * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
    o += g.attributes.position.count;
  }
  return { pos, nrm, uv, n };
}

/** Split archetype parts into core arrays (by material) and one vertex-coloured detail geometry. */
export function finishArchetype(parts, dims) {
  const byMat = new Map(), det = [];
  for (const p of parts) {
    if (typeof p.m === 'number') det.push(p);
    else { if (!byMat.has(p.m)) byMat.set(p.m, []); byMat.get(p.m).push(p.g); }
  }
  const core = new Map();
  for (const [m, gs] of byMat) core.set(m, toArrays(gs));
  let detail = null;
  if (det.length) {
    const c = new THREE.Color();
    const gs = det.map(({ g, m }) => {
      const gg = g.index ? g.toNonIndexed() : g;
      if (!gg.attributes.normal) gg.computeVertexNormals();
      c.setHex(m);
      const col = new Float32Array(gg.attributes.position.count * 3);
      for (let i = 0; i < col.length; i += 3) { col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b; }
      gg.setAttribute('color', new THREE.BufferAttribute(col, 3));
      gg.deleteAttribute('uv');
      return gg;
    });
    detail = mergeGeometries(gs);
    detail.computeBoundingSphere();
  }
  return { core, detail, ...dims };
}

/**
 * placements: [{a, x, y, z, yaw, tint:[r,g,b], chunk}]
 * Returns { meshes: static core meshes (one per chunk+material), pool: DetailPool }.
 */
export function buildCity(archetypes, placements, M, { shadows = true, detailRadius = 300, cap = 64 } = {}) {
  const chunks = new Map();
  for (const p of placements) { if (!chunks.has(p.chunk)) chunks.set(p.chunk, []); chunks.get(p.chunk).push(p); }
  const meshes = [];
  for (const list of chunks.values()) {
    const count = new Map();
    for (const p of list) for (const [m, a] of archetypes[p.a].core) count.set(m, (count.get(m) || 0) + a.n);
    for (const [mat, n] of count) {
      const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2), col = new Float32Array(n * 3);
      let o = 0;
      const tinted = mat.userData.style && mat.userData.style !== 'glass';
      for (const p of list) {
        const a = archetypes[p.a].core.get(mat);
        if (!a) continue;
        const cs = Math.cos(p.yaw), sn = Math.sin(p.yaw);
        const tr = tinted ? p.tint[0] : 1, tg = tinted ? p.tint[1] : 1, tb = tinted ? p.tint[2] : 1;
        for (let i = 0; i < a.n; i++) {
          const x = a.pos[i * 3], y = a.pos[i * 3 + 1], z = a.pos[i * 3 + 2], k = (o + i) * 3;
          pos[k] = p.x + x * cs + z * sn; pos[k + 1] = p.y + y; pos[k + 2] = p.z - x * sn + z * cs;
          const nx = a.nrm[i * 3], nz = a.nrm[i * 3 + 2];
          nrm[k] = nx * cs + nz * sn; nrm[k + 1] = a.nrm[i * 3 + 1]; nrm[k + 2] = -nx * sn + nz * cs;
          col[k] = tr; col[k + 1] = tg; col[k + 2] = tb;
        }
        uv.set(a.uv, o * 2);
        o += a.n;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = shadows; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
      mesh.userData.shadowMax = 260;
      meshes.push(mesh);
    }
  }
  return { meshes, pool: new DetailPool(archetypes, placements, M.props, { radius: detailRadius, cap, shadows }) };
}

/** Instanced near-camera detail: refilled as the camera moves. */
export class DetailPool {
  constructor(archetypes, placements, material, { radius, cap, shadows }) {
    this.radius = radius; this.cap = cap;
    this.items = placements.filter((p) => archetypes[p.a].detail);
    this.meshes = new Map();
    this.group = new THREE.Group();
    for (const p of this.items) {
      if (this.meshes.has(p.a)) continue;
      const im = new THREE.InstancedMesh(archetypes[p.a].detail, material, cap);
      im.count = 0; im.frustumCulled = false; im.castShadow = shadows; im.receiveShadow = true;
      im.userData.dynamic = true;
      this.meshes.set(p.a, im); this.group.add(im);
    }
    this.last = new THREE.Vector3(1e9, 0, 0); this.lastDir = new THREE.Vector3();
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._p = new THREE.Vector3(); this._s = new THREE.Vector3(1, 1, 1);
  }
  update(cam, dir) {
    if (cam.distanceToSquared(this.last) < 30 * 30 && dir.dot(this.lastDir) > 0.94) return;
    this.last.copy(cam); this.lastDir.copy(dir);
    const R2 = this.radius * this.radius, Y = _Y;
    for (const im of this.meshes.values()) im.count = 0;
    for (const p of this.items) {
      const dx = p.x - cam.x, dz = p.z - cam.z, d2 = dx * dx + dz * dz;
      if (d2 > R2) continue;
      // behind the camera: only keep what is very close (its shadow / edge may still be on screen)
      if (d2 > 70 * 70 && dx * dir.x + dz * dir.z < -0.25 * Math.sqrt(d2)) continue;
      const im = this.meshes.get(p.a);
      if (im.count >= this.cap) continue;
      this._q.setFromAxisAngle(Y, p.yaw);
      im.setMatrixAt(im.count++, this._m.compose(this._p.set(p.x, p.y, p.z), this._q, this._s));
    }
    for (const im of this.meshes.values()) { im.visible = im.count > 0; im.instanceMatrix.needsUpdate = true; }
  }
}
const _Y = new THREE.Vector3(0, 1, 0);
