import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

/* =====================================================================
 * Asset library (CC0 photo-scanned textures, HDRI skies, baked tree impostors)
 * ===================================================================== */
const texLoader = new THREE.TextureLoader();
const cache = new Map();
export const shared = { uTime: { value: 0 }, maxAniso: 8 };

function loadTex(url, srgb) {
  const key = url + srgb;
  if (cache.has(key)) return cache.get(key);
  const p = texLoader.loadAsync(url).then((t) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = shared.maxAniso;
    return t;
  }).catch(() => null);
  cache.set(key, p);
  return p;
}

/** PBR set {map, normalMap, roughnessMap} for a texture folder in assets/tex. */
export async function pbr(name) {
  const base = `assets/tex/${name}/`;
  const [map, normalMap, roughnessMap] = await Promise.all([loadTex(base + 'diff.jpg', true), loadTex(base + 'nor.jpg', false), loadTex(base + 'rough.jpg', false)]);
  return { map, normalMap, roughnessMap };
}
/** Clone a PBR set with its own repeat. */
export function pbrRepeat(set, rx, ry = rx) {
  const o = {};
  for (const [k, t] of Object.entries(set)) {
    if (!t) continue;
    const c = t.clone(); c.repeat.set(rx, ry); c.needsUpdate = true; o[k] = c;
  }
  return o;
}

/* =====================================================================
 * HDRI sky: background, image-based lighting, sun direction, auto exposure
 * ===================================================================== */
export async function loadSky(renderer, name) {
  const loader = new RGBELoader().setDataType(THREE.FloatType);
  const tex = await loader.loadAsync(`assets/hdri/${name}.hdr`);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  const { width: W, height: H, data } = tex.image;
  // pixel (x,y) -> direction, three.js equirect convention (row 0 = zenith side)
  const dirOf = (x, y) => {
    const u = x / W, v = 1 - y / H;
    const el = (v - 0.5) * Math.PI, az = (u - 0.5) * 2 * Math.PI;
    return new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
  };
  const lum = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  let best = 0, bx = 0, by = 0;
  for (let y = 0; y < H / 2; y++) for (let x = 0; x < W; x += 2) { const L = lum((y * W + x) * 4); if (L > best) { best = L; bx = x; by = y; } }
  const sunDir = dirOf(bx, by);
  // sky irradiance on a horizontal surface, sun disc excluded (the directional light provides it)
  let E = 0, Esun = 0, hr = 0, hg = 0, hb = 0, hn = 0;
  const dEl = Math.PI / H, dAz = (2 * Math.PI) / W * 2;
  const cosSun = Math.cos(THREE.MathUtils.degToRad(5));
  for (let y = 0; y < H / 2; y++) {
    const el = (0.5 - (y + 0.5) / H) * Math.PI;
    const k = Math.sin(el) * Math.cos(el) * dEl * dAz;
    const kn = Math.cos(el) * dEl * dAz; // solid angle, for irradiance normal to the sun
    for (let x = 0; x < W; x += 2) {
      const i = (y * W + x) * 4;
      if (dirOf(x, y).dot(sunDir) > cosSun) { Esun += lum(i) * kn; continue; }
      E += lum(i) * k;
      if (y > H * 0.44) { hr += data[i]; hg += data[i + 1]; hb += data[i + 2]; hn++; }
    }
  }
  const skyIrr = E;
  const horizon = new THREE.Color(hr / hn, hg / hn, hb / hn);
  // "pure sky" HDRIs are black below the horizon: fill with ground bounce light so reflections,
  // glass and image-based ambient from below look right (sunlit ground ≈ 0.25 albedo).
  const g = { r: 0.42, g: 0.38, b: 0.32 };
  const sunIrr = Math.min(Esun, E * 9);
  const groundL = ((E + sunIrr * Math.max(0, sunDir.y)) / Math.PI) * 0.25;
  for (let y = Math.floor(H / 2); y < H; y++) {
    const t = Math.min(1, (y - H / 2) / (H * 0.03));
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      data[i] = data[i] * (1 - t) + (horizon.r * 0.35 * (1 - t) + groundL * g.r * 2.4) * t;
      data[i + 1] = data[i + 1] * (1 - t) + (horizon.g * 0.35 * (1 - t) + groundL * g.g * 2.4) * t;
      data[i + 2] = data[i + 2] * (1 - t) + (horizon.b * 0.35 * (1 - t) + groundL * g.b * 2.4) * t;
    }
  }
  tex.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromEquirectangular(tex).texture;
  pmrem.dispose();
  return { tex, env, sunDir, sunPeak: best, skyIrr, sunIrr, horizon };
}

/* =====================================================================
 * Splat-mapped terrain material: 4 photo layers, normal-mapped,
 * two-scale sampling + macro variation to hide tiling.
 * Vertex attributes: splat (vec4 weights), color (tint).
 * ===================================================================== */
export const FLAT_NORMAL = (() => { const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1); t.needsUpdate = true; return t; })();
const WHITE = (() => { const t = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t; })();
export function terrainMaterial(layers, scales = [9, 11, 14, 10], tints = null, detail = 2, steep = -1) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, vertexColors: true });
  const uniforms = {};
  layers.forEach((l, i) => {
    uniforms[`tD${i}`] = { value: l.map || WHITE };
    uniforms[`tN${i}`] = { value: l.normalMap || FLAT_NORMAL };
  });
  uniforms.uScale = { value: new THREE.Vector4(...scales) };
  uniforms.uTint0 = { value: new THREE.Vector3(...(tints?.[0] || [1, 1, 1])) };
  uniforms.uTint1 = { value: new THREE.Vector3(...(tints?.[1] || [1, 1, 1])) };
  uniforms.uTint2 = { value: new THREE.Vector3(...(tints?.[2] || [1, 1, 1])) };
  uniforms.uTint3 = { value: new THREE.Vector3(...(tints?.[3] || [1, 1, 1])) };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 splat; varying vec4 vSplat; varying vec3 vWPos; varying vec3 vWNrm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSplat = splat; vWPos = (modelMatrix * vec4(transformed,1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D tD0, tD1, tD2, tD3, tN0, tN1, tN2, tN3;
        uniform vec4 uScale; uniform vec3 uTint0, uTint1, uTint2, uTint3;
        varying vec4 vSplat; varying vec3 vWPos; varying vec3 vWNrm;
        vec3 tsN; float hashN(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
        float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(hashN(i),hashN(i+vec2(1,0)),f.x), mix(hashN(i+vec2(0,1)),hashN(i+vec2(1,1)),f.x), f.y); }
        ${detail >= 2 ? "vec4 layerD(sampler2D t, vec2 uv, float far){ vec4 a = texture2D(t, uv); vec4 b = texture2D(t, uv*0.173 + 0.37); return mix(a, mix(a,b,0.5), far); }" : "vec4 layerD(sampler2D t, vec2 uv, float far){ return texture2D(t, uv); }"}
        vec3 layerN(sampler2D t, vec2 uv){ return texture2D(t, uv).xyz*2.0-1.0; }
      `)
      .replace('#include <map_fragment>', `
        vec2 wuv = vWPos.xz;
        float dist = length(vWPos - cameraPosition);
        float far = smoothstep(40.0, 260.0, dist);
        vec4 w = vSplat / max(1e-3, vSplat.x+vSplat.y+vSplat.z+vSplat.w);
        vec3 c0 = layerD(tD0, wuv/uScale.x, far).rgb * uTint0;
        vec3 c1 = layerD(tD1, wuv/uScale.y, far).rgb * uTint1;
        vec3 c2 = layerD(tD2, wuv/uScale.z, far).rgb * uTint2;
        vec3 c3 = layerD(tD3, wuv/uScale.w, far).rgb * uTint3;
        ${steep >= 0 ? `{ float flat_ = smoothstep(0.5, 0.8, normalize(vWNrm).y); c${steep} = mix(texture2D(tD${steep}, vec2(vWPos.x + vWPos.z, vWPos.y) / uScale.${'xyzw'[steep]}).rgb * uTint${steep}, c${steep}, flat_); }` : ''}
        // height-aware blend: sharpen transitions using luminance as pseudo height
        vec4 hb = w * (vec4(dot(c0,vec3(.33)),dot(c1,vec3(.33)),dot(c2,vec3(.33)),dot(c3,vec3(.33)))+0.35);
        hb = pow(hb, vec4(2.2)); hb /= max(1e-4, hb.x+hb.y+hb.z+hb.w);
        vec3 alb = c0*hb.x + c1*hb.y + c2*hb.z + c3*hb.w;
        float macro = 0.82 + 0.36 * vnoise(wuv/90.0) * vnoise(wuv/23.0 + 7.0);
        diffuseColor.rgb *= alb * macro;
        ${detail >= 1 ? "tsN = layerN(tN0, wuv/uScale.x)*hb.x + layerN(tN1, wuv/uScale.y)*hb.y + layerN(tN2, wuv/uScale.z)*hb.z + layerN(tN3, wuv/uScale.w)*hb.w; tsN.xy *= (1.0 - far*0.7);" : ""}
      `)
      .replace('#include <normal_fragment_maps>', detail < 1 ? '' : `
        {
          vec3 Nw = normalize(vWNrm);
          vec3 T = normalize(vec3(1.0,0.0,0.0) - Nw*Nw.x);
          vec3 B = normalize(cross(T, Nw));
          vec3 wn = normalize(T*tsN.x + B*tsN.y + Nw*max(tsN.z,0.2));
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }
      `);
  };
  return m;
}

/* =====================================================================
 * Tree impostors: 8-view baked atlases (albedo + view-space normals),
 * cylindrical billboards that pick the closest baked view, wind sway,
 * proper sun shadows via a matching depth material.
 * ===================================================================== */
const impCache = new Map();
export async function loadImpostor(id) {
  if (impCache.has(id)) return impCache.get(id);
  const p = (async () => {
    const meta = await (await fetch(`assets/impostors/${id}.json`)).json();
    const [map, normalMap] = await Promise.all([loadTex(`assets/impostors/${id}_albedo.png`, true), loadTex(`assets/impostors/${id}_normal.png`, false)]);
    for (const t of [map, normalMap]) { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = 4; }
    return { meta, map, normalMap };
  })();
  impCache.set(id, p);
  return p;
}

function billboardPatch(sh, frames, size, sway) {
  sh.uniforms.uTime = shared.uTime;
  const pre = `
    uniform float uTime;
    vec3 bbPos; vec2 bbUv; vec3 bbF;
  `;
  const compute = `
    {
      vec3 ip = (modelMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0)).xyz;
      float sc = length(instanceMatrix[1].xyz);
      vec3 tc = cameraPosition - ip; tc.y = 0.0;
      bbF = length(tc) > 1e-3 ? normalize(tc) : vec3(0.0,0.0,1.0);
      vec3 r = vec3(bbF.z, 0.0, -bbF.x);
      float S = ${size.toFixed(3)} * sc;
      float hy = position.y + 0.5;
      float wind = sin(uTime*1.3 + ip.x*0.11 + ip.z*0.07) * 0.012 * ${sway.toFixed(3)} * hy * hy * S;
      bbPos = ip + r * (position.x * S + wind) + vec3(0.0, hy * S, 0.0);
      float yaw = atan(instanceMatrix[0].z, instanceMatrix[0].x);
      float ang = atan(bbF.x, bbF.z) + yaw;
      float fr = mod(floor(ang / 6.2831853 * ${frames.toFixed(1)} + 0.5), ${frames.toFixed(1)});
      bbUv = vec2((uv.x + fr) / ${frames.toFixed(1)}, uv.y);
    }
  `;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\n' + pre)
    .replace('void main() {', 'void main() {\n' + compute)
    .replace('#include <uv_vertex>', `#include <uv_vertex>
      #ifdef USE_MAP
        vMapUv = bbUv;
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv = bbUv;
      #endif
      #ifdef USE_ALPHAMAP
        vAlphaMapUv = bbUv;
      #endif
    `)
    .replace('#include <project_vertex>', 'vec4 mvPosition = viewMatrix * vec4(bbPos, 1.0); gl_Position = projectionMatrix * mvPosition;')
    .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(bbPos, 1.0);')
    .replace('#include <normal_vertex>', '#ifndef FLAT_SHADED\n vNormal = normalize((viewMatrix * vec4(bbF, 0.0)).xyz);\n#endif');
  sh.fragmentShader = sh.fragmentShader.replace('#include <alphatest_fragment>', 'diffuseColor.a = clamp(diffuseColor.a * 1.7, 0.0, 1.0);\n#include <alphatest_fragment>');
}

/** Build an instanced impostor forest from [{x,y,z,s,yaw,tint}] for one tree type. */
export function impostorMesh(imp, list, { sway = 1, castShadow = true } = {}) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.MeshStandardMaterial({ map: imp.map, normalMap: imp.normalMap, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.82, metalness: 0 });
  mat.onBeforeCompile = (sh) => billboardPatch(sh, imp.meta.frames, imp.meta.size, sway);
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: imp.map, alphaTest: 0.5, side: THREE.DoubleSide });
  depth.onBeforeCompile = (sh) => billboardPatch(sh, imp.meta.frames, imp.meta.size, sway);
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  im.customDepthMaterial = depth;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
  const Y = new THREE.Vector3(0, 1, 0);
  list.forEach((t, i) => {
    q.setFromAxisAngle(Y, t.yaw);
    m4.compose(p.set(t.x, t.y, t.z), q, s.setScalar(t.s));
    im.setMatrixAt(i, m4);
    im.setColorAt(i, c.setRGB(t.tint?.[0] ?? 1, t.tint?.[1] ?? 1, t.tint?.[2] ?? 1));
  });
  im.castShadow = castShadow; im.receiveShadow = true;
  im.userData.noSplit = true; im.userData.shadowMax = Infinity;
  // bounding sphere from instance positions (billboards extend upward by size*scale)
  const box = new THREE.Box3();
  for (const t of list) box.expandByPoint(p.set(t.x, t.y, t.z)), box.expandByPoint(p.set(t.x, t.y + imp.meta.size * t.s, t.z));
  im.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  im.boundingSphere.radius += imp.meta.size * 3;
  return im;
}

/* =====================================================================
 * Global shader patches (must run before the first frame is compiled)
 * ===================================================================== */
/** Cheaper soft shadows: three's PCF uses 17 depth taps per pixel; use 5 (or 9 on high tiers). */
export function patchShadowFilter(taps = 5) {
  const sc = THREE.ShaderChunk, src = sc.shadowmap_pars_fragment;
  const a = src.indexOf('#if defined( SHADOWMAP_TYPE_PCF )'), b = src.indexOf('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )');
  if (a < 0 || b < a) return;
  const five = `
      vec2 o = shadowRadius / shadowMapSize;
      shadow = ( 2.0 * texture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z ) +
        texture2DCompare( shadowMap, shadowCoord.xy + vec2( -o.x * 0.94, -o.y * 0.34 ), shadowCoord.z ) +
        texture2DCompare( shadowMap, shadowCoord.xy + vec2( o.x * 0.34, -o.y * 0.94 ), shadowCoord.z ) +
        texture2DCompare( shadowMap, shadowCoord.xy + vec2( o.x * 0.94, o.y * 0.34 ), shadowCoord.z ) +
        texture2DCompare( shadowMap, shadowCoord.xy + vec2( -o.x * 0.34, o.y * 0.94 ), shadowCoord.z ) ) * ( 1.0 / 6.0 );`;
  const nine = `
      vec2 o = shadowRadius / shadowMapSize;
      shadow = 0.0;
      for ( int sx = -1; sx <= 1; sx ++ ) for ( int sy = -1; sy <= 1; sy ++ )
        shadow += texture2DCompare( shadowMap, shadowCoord.xy + vec2( float( sx ), float( sy ) ) * o, shadowCoord.z );
      shadow *= ( 1.0 / 9.0 );`;
  sc.shadowmap_pars_fragment = src.slice(0, a) + '#if defined( SHADOWMAP_TYPE_PCF )\n' + (taps >= 9 ? nine : five) + '\n\n\t\t' + src.slice(b);
}

/**
 * Aerial perspective: exponential fog with height falloff and a warm glow toward the sun.
 * Constants are baked into the fog chunks (sun and weather are fixed for a session).
 */
export function patchFog({ sunDir, sunGlow, scaleHeight = 600 }) {
  const sc = THREE.ShaderChunk, f = (v) => v.toFixed(5);
  sc.fog_pars_vertex = '#ifdef USE_FOG\n varying float vFogDepth; varying vec3 vFogView;\n#endif';
  sc.fog_vertex = '#ifdef USE_FOG\n vFogDepth = - mvPosition.z; vFogView = mvPosition.xyz;\n#endif';
  sc.fog_pars_fragment = `#ifdef USE_FOG
    uniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogView;
    #ifdef FOG_EXP2
      uniform float fogDensity;
    #else
      uniform float fogNear; uniform float fogFar;
    #endif
    const vec3 FOG_SUN = vec3(${f(sunDir.x)}, ${f(sunDir.y)}, ${f(sunDir.z)});
    const vec3 FOG_GLOW = vec3(${f(sunGlow.r)}, ${f(sunGlow.g)}, ${f(sunGlow.b)});
  #endif`;
  sc.fog_fragment = `#ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
      vec3 fogCol = fogColor;
    #else
      float fogDist = length( vFogView );
      float fogDy = dot( viewMatrix[1].xyz, vFogView ) * ${f(1 / scaleHeight)};
      float fogG = abs( fogDy ) < 0.01 ? 1.0 : clamp( ( 1.0 - exp( - fogDy ) ) / fogDy, 0.0, 3.0 );
      float fogFactor = 1.0 - exp( - 3.0 * fogDist / fogFar * fogG );
      float fogSa = max( dot( vFogView / max( fogDist, 1e-3 ), ( viewMatrix * vec4( FOG_SUN, 0.0 ) ).xyz ), 0.0 );
      fogSa *= fogSa; fogSa *= fogSa;
      vec3 fogCol = fogColor + FOG_GLOW * ( fogSa * fogSa );
    #endif
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogCol, fogFactor );
  #endif`;
}

/* =====================================================================
 * Post-processing, built for integrated GPUs:
 *   scene (HDR) -> bloom (4 small mips, ~0.4 of a full-screen pass in total)
 *   -> one composite pass (bloom + ACES tone map + grade) -> FXAA + sharpen + vignette + grain.
 * Internal resolution is scalable at runtime (dynamic resolution).
 * ===================================================================== */
const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }';
const mkMat = (fs, uniforms, defines = {}) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms, defines, depthTest: false, depthWrite: false, toneMapped: false });
const DOWN_FS = `
  uniform sampler2D tSrc; uniform vec2 uPx; uniform float uThresh; uniform float uMax; varying vec2 vUv;
  vec3 s( vec2 o ) { return min( texture2D( tSrc, vUv + o * uPx ).rgb, vec3( uMax ) ); }
  void main() {
    vec3 c = ( s( vec2( -1.0, -1.0 ) ) + s( vec2( 1.0, -1.0 ) ) + s( vec2( -1.0, 1.0 ) ) + s( vec2( 1.0, 1.0 ) ) ) * 0.25;
    #ifdef THRESH
      float br = max( c.r, max( c.g, c.b ) );
      float knee = uThresh * 0.5;
      float soft = clamp( br - uThresh + knee, 0.0, 2.0 * knee ); soft = soft * soft / ( 4.0 * knee + 1e-4 );
      c *= max( soft, br - uThresh ) / max( br, 1e-4 );
    #endif
    gl_FragColor = vec4( c, 1.0 );
  }`;
const UP_FS = `
  uniform sampler2D tLow; uniform sampler2D tHigh; uniform vec2 uPx; varying vec2 vUv;
  void main() {
    vec3 c = ( texture2D( tLow, vUv + vec2( -0.5, -0.5 ) * uPx ).rgb + texture2D( tLow, vUv + vec2( 0.5, -0.5 ) * uPx ).rgb
             + texture2D( tLow, vUv + vec2( -0.5, 0.5 ) * uPx ).rgb + texture2D( tLow, vUv + vec2( 0.5, 0.5 ) * uPx ).rgb ) * 0.25;
    gl_FragColor = vec4( texture2D( tHigh, vUv ).rgb + c, 1.0 );
  }`;
const FINISH = `
  uniform float uVig, uGrain, uTime;
  float hash12( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) + uTime * 13.1 ) * 43758.5453 ); }
  vec3 finish( vec3 c, vec2 uv ) {
    vec2 d = uv - 0.5; c *= 1.0 - uVig * dot( d, d ) * 1.6;
    return c + ( hash12( uv * 1024.0 ) - 0.5 ) * uGrain;
  }`;
const COMPOSITE_FS = `
  uniform sampler2D tScene; uniform sampler2D tBloom; uniform sampler2D tDepth; uniform float uExposure, uBloom, uSat, uContrast, uWarm;
  uniform float uBlur, uRays, uNear, uSplit; uniform vec2 uBlurC, uSunUv; varying vec2 vUv;
  ${FINISH}
  vec3 RRTAndODTFit( vec3 v ) { vec3 a = v * ( v + 0.0245786 ) - 0.000090537; vec3 b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081; return a / b; }
  vec3 aces( vec3 color ) {
    const mat3 I = mat3( vec3( 0.59719, 0.07600, 0.02840 ), vec3( 0.35458, 0.90834, 0.13383 ), vec3( 0.04823, 0.01566, 0.83777 ) );
    const mat3 O = mat3( vec3( 1.60475, -0.10208, -0.00327 ), vec3( -0.53108, 1.10813, -0.07276 ), vec3( -0.07367, -0.00605, 1.07602 ) );
    color *= uExposure / 0.6;
    return clamp( O * RRTAndODTFit( I * color ), 0.0, 1.0 );
  }
  void main() {
    vec3 c = texture2D( tScene, vUv ).rgb;
    #ifdef SPEEDFX
      if ( uBlur > 0.0005 ) {
        // radial motion blur away from the direction of travel; nearer things streak more
        float d0 = texture2D( tDepth, vUv ).x;
        float z0 = uNear / ( 1.0 - d0 + 1e-6 );
        if ( z0 > 3.5 ) {
          vec2 dir = vUv - uBlurC;
          float amt = uBlur * smoothstep( 0.04, 0.55, length( dir ) ) * clamp( 22.0 / z0, 0.07, 1.0 );
          vec3 acc = c; float ws = 1.0;
          // per-pixel jitter turns the five taps into a smooth streak instead of visible copies
          float jit = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
          for ( int i = 1; i <= 5; i ++ ) {
            vec2 uv2 = vUv - dir * amt * ( ( float( i ) - 0.5 + jit ) / 5.0 );
            float w = step( 3.5, uNear / ( 1.0 - texture2D( tDepth, uv2 ).x + 1e-6 ) );
            acc += texture2D( tScene, uv2 ).rgb * w; ws += w;
          }
          c = acc / ws;
        }
      }
    #endif
    #ifdef BLOOM
      c += texture2D( tBloom, vUv ).rgb * uBloom;
      if ( uRays > 0.001 ) {
        // sun shafts: smear the bright sky around the sun outwards across the frame
        vec2 stepv = ( uSunUv - vUv ) * ( 0.8 / 6.0 ); vec2 p = vUv; vec3 rays = vec3( 0.0 ); float w = 1.0;
        for ( int i = 0; i < 6; i ++ ) {
          p += stepv;
          #ifdef SPEEDFX
            // only the sky (and the far horizon) feeds the shafts: bright lights such as headlights would otherwise be
            // copied into a trail of specks towards the sun
            float sky = step( 0.9999, texture2D( tDepth, p ).x );
          #else
            float sky = 1.0;
          #endif
          rays += texture2D( tBloom, p ).rgb * w * sky; w *= 0.8;
        }
        c += rays * uRays;
      }
    #endif
    c = aces( c );
    c = mix( c * 12.92, 1.055 * pow( c, vec3( 0.41666 ) ) - 0.055, step( 0.0031308, c ) );
    float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
    c = mix( vec3( l ), c, uSat );
    c = ( c - 0.5 ) * uContrast + 0.5;
    c *= vec3( 1.0 + uWarm * 0.06, 1.0, 1.0 - uWarm * 0.06 );
    // split toning: cool shadows, warm highlights
    float l2 = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
    c += ( ( 1.0 - smoothstep( 0.0, 0.45, l2 ) ) * vec3( -0.014, 0.002, 0.02 ) + smoothstep( 0.55, 1.0, l2 ) * vec3( 0.022, 0.008, -0.022 ) ) * uSplit;
    #ifdef TO_SCREEN
      c = finish( c, vUv );
    #endif
    gl_FragColor = vec4( clamp( c, 0.0, 1.0 ), dot( clamp( c, 0.0, 1.0 ), vec3( 0.299, 0.587, 0.114 ) ) );
  }`;
const FXAA_FS = `
  uniform sampler2D tSrc; uniform vec2 uPx; uniform float uSharp; varying vec2 vUv;
  ${FINISH}
  void main() {
    vec4 M = texture2D( tSrc, vUv );
    vec4 NW = texture2D( tSrc, vUv + vec2( -1.0, -1.0 ) * uPx ), NE = texture2D( tSrc, vUv + vec2( 1.0, -1.0 ) * uPx );
    vec4 SW = texture2D( tSrc, vUv + vec2( -1.0, 1.0 ) * uPx ), SE = texture2D( tSrc, vUv + vec2( 1.0, 1.0 ) * uPx );
    float lMin = min( M.a, min( min( NW.a, NE.a ), min( SW.a, SE.a ) ) ), lMax = max( M.a, max( max( NW.a, NE.a ), max( SW.a, SE.a ) ) );
    vec3 c = M.rgb;
    if ( lMax - lMin > max( 0.04, lMax * 0.11 ) ) {
      vec2 dir = vec2( -( ( NW.a + NE.a ) - ( SW.a + SE.a ) ), ( NW.a + SW.a ) - ( NE.a + SE.a ) );
      float rd = 1.0 / ( min( abs( dir.x ), abs( dir.y ) ) + max( ( NW.a + NE.a + SW.a + SE.a ) * 0.03125, 0.0078125 ) );
      dir = clamp( dir * rd, vec2( -8.0 ), vec2( 8.0 ) ) * uPx;
      vec4 A = 0.5 * ( texture2D( tSrc, vUv + dir * ( 1.0 / 3.0 - 0.5 ) ) + texture2D( tSrc, vUv + dir * ( 2.0 / 3.0 - 0.5 ) ) );
      vec4 B = A * 0.5 + 0.25 * ( texture2D( tSrc, vUv - dir * 0.5 ) + texture2D( tSrc, vUv + dir * 0.5 ) );
      c = ( B.a < lMin || B.a > lMax ) ? A.rgb : B.rgb;
    } else {
      c += ( M.rgb - 0.25 * ( NW.rgb + NE.rgb + SW.rgb + SE.rgb ) ) * uSharp;   // sharpen flat detail only
    }
    gl_FragColor = vec4( finish( c, vUv ), 1.0 );
  }`;

export class Post {
  constructor(renderer, { bloom = true, fxaa = true, msaa = 0, speedFx = true } = {}) {
    this.r = renderer; this.useBloom = bloom; this.useFxaa = fxaa;
    this.speedFx = speedFx && msaa === 0;
    const hdr = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
    this.scene = new THREE.WebGLRenderTarget(4, 4, { ...hdr, depthBuffer: true, samples: msaa });
    if (this.speedFx) { this.scene.depthTexture = new THREE.DepthTexture(4, 4); this.scene.depthTexture.minFilter = this.scene.depthTexture.magFilter = THREE.NearestFilter; }
    this.mips = bloom ? [0, 1, 2, 3].map(() => new THREE.WebGLRenderTarget(4, 4, hdr)) : [];
    this.ups = bloom ? [0, 1, 2].map(() => new THREE.WebGLRenderTarget(4, 4, hdr)) : [];
    this.ldr = fxaa ? new THREE.WebGLRenderTarget(4, 4, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false }) : null;
    this.quad = new THREE.Mesh(new THREE.BufferGeometry(), null);
    this.quad.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
    this.quad.geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
    this.quad.frustumCulled = false;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.downT = mkMat(DOWN_FS, { tSrc: { value: null }, uPx: { value: new THREE.Vector2() }, uThresh: { value: 1 }, uMax: { value: 30 } }, { THRESH: 1 });
    this.down = mkMat(DOWN_FS, { tSrc: { value: null }, uPx: { value: new THREE.Vector2() }, uThresh: { value: 1 }, uMax: { value: 1e6 } });
    this.up = mkMat(UP_FS, { tLow: { value: null }, tHigh: { value: null }, uPx: { value: new THREE.Vector2() } });
    const fin = { uVig: { value: 0.3 }, uGrain: { value: 0.02 }, uTime: shared.uTime };
    const defs = {}; if (bloom) defs.BLOOM = 1; if (!fxaa) defs.TO_SCREEN = 1; if (this.speedFx) defs.SPEEDFX = 1;
    this.comp = mkMat(COMPOSITE_FS, { tScene: { value: this.scene.texture }, tBloom: { value: null }, uExposure: { value: 1 }, uBloom: { value: 0.05 }, uSat: { value: 1.08 }, uContrast: { value: 1.05 }, uWarm: { value: 0 }, tDepth: { value: this.scene.depthTexture || null }, uBlur: { value: 0 }, uBlurC: { value: new THREE.Vector2(0.5, 0.5) }, uRays: { value: 0 }, uSunUv: { value: new THREE.Vector2(0.5, 0.5) }, uNear: { value: 0.08 }, uSplit: { value: 1 }, ...fin }, defs);
    this.fx = fxaa ? mkMat(FXAA_FS, { tSrc: { value: this.ldr.texture }, uPx: { value: new THREE.Vector2() }, uSharp: { value: 0.35 }, ...fin }) : null;
    this.fin = fin;
  }
  /** Set bloom threshold relative to exposure, strength 0..1. */
  setLook({ exposure, bloomThreshold, bloomStrength, warm, sat }) {
    this.comp.uniforms.uExposure.value = exposure;
    this.downT.uniforms.uThresh.value = bloomThreshold;
    this.downT.uniforms.uMax.value = bloomThreshold * 24;
    this.comp.uniforms.uBloom.value = bloomStrength / 4;
    this.comp.uniforms.uWarm.value = warm; this.comp.uniforms.uSat.value = sat;
  }
  /** Per-frame effects: speed blur amount + vanishing point, sun shaft strength + sun position (uv). */
  setFx(blur, cx, cy, rays, sx, sy, near) {
    const u = this.comp.uniforms;
    u.uBlur.value = this.speedFx ? blur : 0; u.uBlurC.value.set(cx, cy); u.uRays.value = rays; u.uSunUv.value.set(sx, sy); u.uNear.value = near;
  }
  setSize(w, h) {
    w = Math.max(8, Math.floor(w)); h = Math.max(8, Math.floor(h));
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.scene.setSize(w, h);
    this.mips.forEach((rt, i) => rt.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
    this.ups.forEach((rt, i) => rt.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
    if (this.ldr) { this.ldr.setSize(w, h); this.fx.uniforms.uPx.value.set(1 / w, 1 / h); }
  }
  _pass(mat, target) { this.quad.material = mat; this.r.setRenderTarget(target); this.r.render(this.quad, this.cam); }
  render(scene, camera) {
    const r = this.r;
    r.setRenderTarget(this.scene);
    r.render(scene, camera);
    if (this.useBloom) {
      const m = this.mips, u = this.ups;
      let src = this.scene;
      for (let i = 0; i < m.length; i++) {
        const mat = i === 0 ? this.downT : this.down;
        mat.uniforms.tSrc.value = src.texture; mat.uniforms.uPx.value.set(1 / src.width, 1 / src.height);
        this._pass(mat, m[i]); src = m[i];
      }
      let low = m[3];
      for (let i = 2; i >= 0; i--) {
        this.up.uniforms.tLow.value = low.texture; this.up.uniforms.tHigh.value = m[i].texture; this.up.uniforms.uPx.value.set(1 / low.width, 1 / low.height);
        this._pass(this.up, u[i]); low = u[i];
      }
      this.comp.uniforms.tBloom.value = u[0].texture;
    }
    this._pass(this.comp, this.useFxaa ? this.ldr : null);
    if (this.useFxaa) this._pass(this.fx, null);
  }
}
