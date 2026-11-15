import * as THREE from 'three';

/**
 * Scenery budget manager. three.js culls per object, so one instanced mesh spanning a whole route is
 * always drawn in full. This module:
 *  - splits static InstancedMeshes into spatial cells (so off-screen cells are skipped by the frustum test);
 *  - hides objects beyond a per-object distance (userData.cullMax) — tiny things are invisible long before the fog;
 *  - switches shadow casting off beyond userData.shadowMax (the sun shadow map only covers the near field).
 */
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _c = new THREE.Color(), _box = new THREE.Box3(), _sph = new THREE.Sphere();

export function splitInstanced(mesh, cell = 600) {
  const cells = new Map();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, _m); _p.setFromMatrixPosition(_m);
    const k = Math.floor(_p.x / cell) * 65536 + Math.floor(_p.z / cell);
    let a = cells.get(k); if (!a) cells.set(k, (a = []));
    a.push(i);
  }
  if (cells.size <= 1) return [mesh];
  const out = [];
  for (const idx of cells.values()) {
    const im = new THREE.InstancedMesh(mesh.geometry, mesh.material, idx.length);
    idx.forEach((src, j) => {
      mesh.getMatrixAt(src, _m); im.setMatrixAt(j, _m);
      if (mesh.instanceColor) { mesh.getColorAt(src, _c); im.setColorAt(j, _c); }
    });
    im.castShadow = mesh.castShadow; im.receiveShadow = mesh.receiveShadow;
    im.customDepthMaterial = mesh.customDepthMaterial; im.renderOrder = mesh.renderOrder;
    im.userData = { ...mesh.userData };
    im.computeBoundingSphere();
    out.push(im);
  }
  return out;
}

export class Scenery {
  constructor(group, { shadowMax = 230, maxDist = Infinity } = {}) { this.group = group; this.items = []; this.defShadow = shadowMax; this.defMax = maxDist; this.tick = 0; this.last = new THREE.Vector3(1e9, 0, 0); }

  /** Call once after the world is built. */
  finalize() {
    const g = this.group;
    for (const o of [...g.children]) {
      if (!o.isInstancedMesh || o.userData.noSplit || o.userData.dynamic || !o.frustumCulled || o.count < 16) continue;
      const parts = splitInstanced(o);
      if (parts.length > 1) { g.remove(o); for (const p of parts) g.add(p); o.dispose(); }
    }
    g.updateMatrixWorld(true);
    for (const o of g.children) {
      if (o.userData.dynamic) continue;
      if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); _sph.copy(o.boundingSphere).applyMatrix4(o.matrixWorld); }
      else { _box.setFromObject(o); if (_box.isEmpty()) continue; _box.getBoundingSphere(_sph); }
      const casters = [];
      o.traverse((c) => { if (c.castShadow) casters.push(c); });
      this.items.push({ o, x: _sph.center.x, y: _sph.center.y, z: _sph.center.z, r: _sph.radius, max: Math.min(o.userData.cullMax ?? Infinity, o.userData.noFogCull ? Infinity : this.defMax), sMax: o.userData.shadowMax ?? this.defShadow, casters, cast: true, lod: o.userData.lodDist || 0, near: !!o.userData.lodNear, lx: o.userData.lodCenter ? o.userData.lodCenter.x : _sph.center.x, lz: o.userData.lodCenter ? o.userData.lodCenter.z : _sph.center.z });
    }
  }

  update(cam) {
    if (cam.distanceToSquared(this.last) < 64 && this.tick++ % 30) return;
    this.last.copy(cam);
    for (const it of this.items) {
      const dx = it.x - cam.x, dy = it.y - cam.y, dz = it.z - cam.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - it.r;
      // level of detail pairs: the near version shows inside lodDist, the far version outside
      let vis = d < it.max;
      if (vis && it.lod) { const ex = it.lx - cam.x, ez = it.lz - cam.z, near = ex * ex + ez * ez < it.lod * it.lod; vis = it.near ? near : !near; }
      if (it.o.visible !== vis) it.o.visible = vis;
      if (it.casters.length) {
        const cs = d < it.sMax;
        if (cs !== it.cast) { it.cast = cs; for (const c of it.casters) c.castShadow = cs; }
      }
    }
  }
}
