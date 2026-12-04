import * as THREE from 'three';
import { nerveMaterial, shared } from './materials.js';

// Depth of each illustrative fibre population, as a fraction of wall thickness from the serosa.
const LAYER_DEPTH = { serosa: -0.35, myenteric: 0.45 }; // negative = mm above the surface

/**
 * Illustrative gastric nerve fibres (vagal branches on the serosa + an intramural plexus in the
 * fundus / upper body). Geometry comes from manifest.nerves (traced in tools/build_atlas.py).
 */
export class Nerves {
  constructor(fibres, stomach, clipPlanes) {
    this.stomach = stomach;
    this.group = new THREE.Group();
    this.group.name = 'nerves';
    this.material = nerveMaterial();
    this.material.clippingPlanes = clipPlanes;
    this.items = [];
    for (const f of fibres) {
      if (f.pts.length < 3) continue;
      const pts = f.pts.map((p, j) => {
        const i = f.vi[j];
        const [nx, ny, nz] = stomach.normalAt(i);
        const d = f.layer === 'serosa' ? LAYER_DEPTH.serosa : LAYER_DEPTH.myenteric * stomach.T[i];
        return new THREE.Vector3(p[0] - nx * d, p[1] - ny * d, p[2] - nz * d);
      });
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const segs = Math.max(8, pts.length * 3);
      const radial = 6;
      const geo = new THREE.TubeGeometry(curve, segs, f.r, radial, false);
      const len = curve.getLength();
      const along = new Float32Array(geo.attributes.position.count);
      const vidx = new Uint32Array(geo.attributes.position.count);
      for (let s = 0; s <= segs; s++) {
        const u = s / segs;
        const src = f.vi[Math.min(f.vi.length - 1, Math.round(u * (f.vi.length - 1)))];
        for (let r = 0; r <= radial; r++) {
          along[s * (radial + 1) + r] = u * len;
          vidx[s * (radial + 1) + r] = src;
        }
      }
      geo.setAttribute('along', new THREE.BufferAttribute(along, 1));
      geo.userData.rest = geo.attributes.position.array.slice();
      geo.userData.vidx = vidx;
      geo.userData.weight = f.layer === 'serosa' ? 0.72 : 0.85;
      const mesh = new THREE.Mesh(geo, this.material);
      mesh.userData.structure = 'nerves';
      mesh.userData.layer = f.layer;
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.items.push({ mesh, layer: f.layer, samples: pts, vi: f.vi, w: geo.userData.weight, len });
    }
  }

  setLayers({ serosa, myenteric }) {
    for (const it of this.items) it.mesh.visible = it.layer === 'serosa' ? serosa : myenteric;
  }

  followWall() {
    const D = this.stomach.disp;
    for (const { mesh } of this.items) {
      const g = mesh.geometry;
      const pos = g.attributes.position.array;
      const { rest, vidx, weight } = g.userData;
      for (let v = 0; v < vidx.length; v++) {
        const i = vidx[v] * 3;
        pos[v * 3] = rest[v * 3] + D[i] * weight;
        pos[v * 3 + 1] = rest[v * 3 + 1] + D[i + 1] * weight;
        pos[v * 3 + 2] = rest[v * 3 + 2] + D[i + 2] * weight;
      }
      g.attributes.position.needsUpdate = true;
    }
  }

  // Share of fibre length inside the frozen / lesion zone (same formula as the shaders).
  stats() {
    const u = shared;
    const c = u.uBalloonC.value, e = u.uBalloonInvR.value.elements, ax = u.uBalloonAxes.value;
    const depth = Math.max(u.uFreezeDepth.value, u.uLesionDepth.value);
    const out = { serosa: [0, 0], myenteric: [0, 0] };
    const D = this.stomach.disp;
    for (const it of this.items) {
      for (let j = 0; j < it.samples.length; j++) {
        const p = it.samples[j], k = it.vi[j] * 3;
        const x = p.x + D[k] * it.w - c.x, y = p.y + D[k + 1] * it.w - c.y, z = p.z + D[k + 2] * it.w - c.z;
        const qx = e[0] * x + e[3] * y + e[6] * z, qy = e[1] * x + e[4] * y + e[7] * z, qz = e[2] * x + e[5] * y + e[8] * z;
        const r = Math.hypot(qx / ax.x, qy / ax.y, qz / ax.z);
        const d = (r - 1) * Math.hypot(qx, qy, qz) / Math.max(r, 1e-4);
        out[it.layer][1]++;
        if (depth > 0.01 && d < depth) out[it.layer][0]++;
      }
    }
    return out;
  }
}
