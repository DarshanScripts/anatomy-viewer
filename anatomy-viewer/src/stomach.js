import * as THREE from 'three';
import { tissue, stencilWriter } from './materials.js';

// Layer boundaries as a fraction of the local wall thickness, measured inward from the serosa.
// 0 serosa | muscularis propria | 0.58 | submucosa | 0.78 | mucosa (+ rugae) | lumen
const SHELLS = [
  { key: 'outer', depth: 0, weight: 0.72 },
  { key: 'b1', depth: 0.58, weight: 0.85 },
  { key: 'b2', depth: 0.78, weight: 0.93 },
  { key: 'inner', depth: 1, weight: 1 },
];
export const STOMACH_BITS = { muscle: 1, submucosa: 2, mucosa: 4 };

/**
 * Builds the layered gastric wall from the high-resolution serosal surface exported by
 * tools/build_atlas.py (position, smoothed normal, rugae height, wall thickness, fields).
 */
export class Stomach {
  constructor(src, clipPlanes) {
    const g = src.geometry;
    this.n = g.attributes.position.count;
    this.P = g.attributes.position.array;
    this.N = g.attributes.normal.array;
    this.R = g.attributes._rugae.array;
    this.T = g.attributes._thick.array;
    this.F = g.attributes._fields.array; // s along, fundus, dist to lesser curvature, side
    this.index = g.index.array;
    this.clipPlanes = clipPlanes;
    this.group = new THREE.Group();
    this.group.name = 'stomach';
    this.disp = new Float32Array(this.n * 3); // current balloon-contact displacement (lumen side)

    const flipped = new Uint32Array(this.index.length);
    for (let i = 0; i < this.index.length; i += 3) {
      flipped[i] = this.index[i];
      flipped[i + 1] = this.index[i + 2];
      flipped[i + 2] = this.index[i + 1];
    }
    this.shells = {};
    for (const s of SHELLS) {
      const rest = new Float32Array(this.n * 3);
      for (let i = 0; i < this.n; i++) {
        const t = this.T[i];
        const d = s.key === 'inner' ? t + this.R[i] : s.depth * t;
        rest[i * 3] = this.P[i * 3] - this.N[i * 3] * d;
        rest[i * 3 + 1] = this.P[i * 3 + 1] - this.N[i * 3 + 1] * d;
        rest[i * 3 + 2] = this.P[i * 3 + 2] - this.N[i * 3 + 2] * d;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(rest.slice(), 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('rest', new THREE.BufferAttribute(rest, 3));
      geo.setIndex(new THREE.BufferAttribute(s.key === 'inner' ? flipped : this.index, 1));
      if (s.key === 'inner') {
        geo.setAttribute('rugae', new THREE.BufferAttribute(this.R, 1));
        geo.setAttribute('fields', new THREE.BufferAttribute(this.F, 4));
      }
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      this.shells[s.key] = { ...s, geo, rest };
    }
    this._buildBoundary();
    this._buildRims();
    this._buildLumenCaps();

    this.serosaMat = tissue({
      color: '#c4705c', color2: '#d98f7a', veinColor: '#8a2026', veinAmount: 0.6, veinFreq: 0.05,
      mottle: 0.45, bump: 0.05, bumpFreq: 0.25, freeze: true, rest: true,
      roughness: 0.42, clearcoat: 0.85, clearcoatRoughness: 0.14, sheen: 0.3,
    });
    this.mucosaMat = tissue({
      color: '#c75a46', mucosa: true, freeze: true, rest: true, bump: 0.04, bumpFreq: 0.4,
      roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06, sheen: 0.6, sheenColor: new THREE.Color('#ff9f8a'),
      clippingPlanes: clipPlanes,
    });
    this.serosaMat.clippingPlanes = clipPlanes;
    this.rimMat = tissue({ color: '#b2463c', color2: '#d77462', bump: 0.06, freeze: true, side: THREE.DoubleSide, clippingPlanes: clipPlanes });

    this.outer = new THREE.Mesh(this.shells.outer.geo, this.serosaMat);
    this.inner = new THREE.Mesh(this.shells.inner.geo, this.mucosaMat);
    this.rim = new THREE.Mesh(this.rimGeo, this.rimMat);
    for (const m of [this.outer, this.inner, this.rim]) { m.userData.structure = 'stomach'; m.renderOrder = 3; this.group.add(m); }

    // stencil writers (parity per layer) for the cutaway caps
    const B = STOMACH_BITS;
    const writerMasks = { outer: B.muscle, b1: B.muscle | B.submucosa, b2: B.submucosa | B.mucosa, inner: B.mucosa };
    this.writers = [];
    for (const [k, mask] of Object.entries(writerMasks)) {
      const w = new THREE.Mesh(this.shells[k].geo, stencilWriter(mask, clipPlanes));
      w.renderOrder = 1;
      w.visible = false;
      this.writers.push(w);
      this.group.add(w);
    }
    this.layerRims.forEach((geo, i) => {
      const w = new THREE.Mesh(geo, stencilWriter([B.muscle, B.submucosa, B.mucosa][i], clipPlanes));
      w.renderOrder = 1;
      w.visible = false;
      this.writers.push(w);
      this.group.add(w);
    });
    this._computeLumen();
  }

  _buildBoundary() {
    const idx = this.index;
    const count = new Map();
    for (let f = 0; f < idx.length; f += 3) {
      for (let e = 0; e < 3; e++) {
        const a = idx[f + e], b = idx[f + ((e + 1) % 3)];
        const k = a < b ? a * 1e6 + b : b * 1e6 + a;
        const c = count.get(k);
        if (c) c.n++; else count.set(k, { n: 1, a, b });
      }
    }
    this.bEdges = [...count.values()].filter((c) => c.n === 1).map((c) => [c.a, c.b]);
    // ordered loops
    const next = new Map();
    for (const [a, b] of this.bEdges) next.set(a, b);
    const seen = new Set();
    this.loops = [];
    for (const [a] of this.bEdges) {
      if (seen.has(a)) continue;
      const loop = [];
      let v = a;
      while (!seen.has(v) && next.has(v)) { seen.add(v); loop.push(v); v = next.get(v); }
      if (loop.length > 2) this.loops.push(loop);
    }
  }

  _rimGeometry(ka, kb) {
    const pos = new Float32Array(this.bEdges.length * 6 * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.userData.pair = [ka, kb];
    this._fillRim(geo);
    return geo;
  }

  _fillRim(geo) {
    const [ka, kb] = geo.userData.pair;
    const A = this.shells[ka].geo.attributes.position.array;
    const Bp = this.shells[kb].geo.attributes.position.array;
    const out = geo.attributes.position.array;
    let o = 0;
    const put = (arr, i) => { out[o++] = arr[i * 3]; out[o++] = arr[i * 3 + 1]; out[o++] = arr[i * 3 + 2]; };
    for (const [a, b] of this.bEdges) {
      put(A, a); put(A, b); put(Bp, b);
      put(A, a); put(Bp, b); put(Bp, a);
    }
    geo.attributes.position.needsUpdate = true;
    geo.computeVertexNormals();
  }

  _buildRims() {
    this.rimGeo = this._rimGeometry('outer', 'inner');
    this.layerRims = [this._rimGeometry('outer', 'b1'), this._rimGeometry('b1', 'b2'), this._rimGeometry('b2', 'inner')];
  }

  // closed lumen surface for the X-ray pass (inner shell + fans over the two openings)
  _buildLumenCaps() {
    const g = this.shells.inner.geo;
    const tris = [];
    const extra = [];
    let next = this.n;
    for (const loop of this.loops) {
      const c = [0, 0, 0];
      for (const v of loop) for (let k = 0; k < 3; k++) c[k] += this.shells.inner.rest[v * 3 + k] / loop.length;
      extra.push(c);
      const ci = next++;
      for (let i = 0; i < loop.length; i++) tris.push(loop[i], loop[(i + 1) % loop.length], ci);
    }
    const pos = g.attributes.position;
    const lumenPos = new THREE.BufferAttribute(new Float32Array((this.n + extra.length) * 3), 3);
    this.lumenGeo = new THREE.BufferGeometry();
    this.lumenGeo.setAttribute('position', lumenPos);
    const idx = new Uint32Array(g.index.array.length + tris.length);
    idx.set(g.index.array);
    idx.set(tris, g.index.array.length);
    this.lumenGeo.setIndex(new THREE.BufferAttribute(idx, 1));
    this._lumenExtra = extra;
    this._syncLumen();
  }

  _syncLumen() {
    const src = this.shells.inner.geo.attributes.position.array;
    const dst = this.lumenGeo.attributes.position.array;
    dst.set(src);
    this._lumenExtra.forEach((c, i) => dst.set(c, (this.n + i) * 3));
    this.lumenGeo.attributes.position.needsUpdate = true;
    this.lumenGeo.computeBoundingSphere();
  }

  // lumen landmarks used for cameras and device placement
  _computeLumen() {
    const rest = this.shells.inner.rest;
    const F = this.F;
    const bins = 24;
    const acc = Array.from({ length: bins }, () => [0, 0, 0, 0]);
    const fundus = [0, 0, 0, 0];
    for (let i = 0; i < this.n; i++) {
      const b = Math.min(bins - 1, Math.floor(F[i * 4] * bins));
      const a = acc[b];
      a[0] += rest[i * 3]; a[1] += rest[i * 3 + 1]; a[2] += rest[i * 3 + 2]; a[3]++;
      if (F[i * 4 + 1] > 0.75) { fundus[0] += rest[i * 3]; fundus[1] += rest[i * 3 + 1]; fundus[2] += rest[i * 3 + 2]; fundus[3]++; }
    }
    this.centerline = acc.filter((a) => a[3] > 20).map((a) => new THREE.Vector3(a[0] / a[3], a[1] / a[3], a[2] / a[3]));
    this.fundusCenter = new THREE.Vector3(fundus[0], fundus[1], fundus[2]).divideScalar(Math.max(fundus[3], 1));
    const box = new THREE.Box3().setFromBufferAttribute(this.shells.outer.geo.attributes.position);
    this.box = box;
  }

  setMode(mode, { seeThrough = false } = {}) {
    const cut = mode === 'cutaway';
    this.outer.visible = mode !== 'inside';
    this.inner.visible = mode === 'inside' || cut;
    this.rim.visible = mode !== 'inside';
    for (const w of this.writers) w.visible = cut;
    const op = seeThrough && !cut && mode !== 'inside' ? 0.28 : 1;
    this.serosaMat.transparent = op < 1;
    this.serosaMat.opacity = op;
    this.serosaMat.depthWrite = op === 1;
    this.serosaMat.needsUpdate = true;
  }

  /**
   * Push the wall outward where the balloon (ellipsoid c, R, axes) overlaps the lumen surface.
   * Returns the maximum indentation in mm.
   */
  deform(balloon) {
    const inner = this.shells.inner.rest;
    const D = this.disp;
    let maxPush = 0;
    if (!balloon) {
      D.fill(0);
    } else {
      const { c, invR, axes } = balloon;
      const e = invR.elements;
      const SOFT = 3.0;
      for (let i = 0; i < this.n; i++) {
        const x = inner[i * 3] - c.x, y = inner[i * 3 + 1] - c.y, z = inner[i * 3 + 2] - c.z;
        const qx = e[0] * x + e[3] * y + e[6] * z, qy = e[1] * x + e[4] * y + e[7] * z, qz = e[2] * x + e[5] * y + e[8] * z;
        const sx = qx / axes.x, sy = qy / axes.y, sz = qz / axes.z;
        const r = Math.hypot(sx, sy, sz);
        const len = Math.hypot(qx, qy, qz) || 1;
        const d = (r - 1) * len / Math.max(r, 1e-4);
        let push = 0;
        if (d < 0) push = -d + SOFT / 4;
        else if (d < SOFT) push = ((SOFT - d) * (SOFT - d)) / (4 * SOFT);
        if (push > 0) {
          const L = Math.hypot(x, y, z) || 1;
          D[i * 3] = (x / L) * push; D[i * 3 + 1] = (y / L) * push; D[i * 3 + 2] = (z / L) * push;
          if (push > maxPush) maxPush = push;
        } else {
          D[i * 3] = D[i * 3 + 1] = D[i * 3 + 2] = 0;
        }
      }
    }
    for (const s of Object.values(this.shells)) {
      const pos = s.geo.attributes.position.array;
      const w = s.weight;
      for (let i = 0; i < pos.length; i++) pos[i] = s.rest[i] + D[i] * w;
      s.geo.attributes.position.needsUpdate = true;
      s.geo.computeVertexNormals();
      s.geo.computeBoundingSphere();
    }
    this._fillRim(this.rimGeo);
    this.layerRims.forEach((g) => this._fillRim(g));
    this._syncLumen();
    return maxPush;
  }

  // Penetration of the lumen surface into an ellipsoid; used to size the balloon for contact.
  maxPenetration(c, invR, axes, sample = 3) {
    const inner = this.shells.inner.rest;
    const e = invR.elements;
    let worst = -Infinity;
    for (let i = 0; i < this.n; i += sample) {
      const x = inner[i * 3] - c.x, y = inner[i * 3 + 1] - c.y, z = inner[i * 3 + 2] - c.z;
      const qx = e[0] * x + e[3] * y + e[6] * z, qy = e[1] * x + e[4] * y + e[7] * z, qz = e[2] * x + e[5] * y + e[8] * z;
      const sx = qx / axes.x, sy = qy / axes.y, sz = qz / axes.z;
      const r = Math.hypot(sx, sy, sz);
      const d = (r - 1) * Math.hypot(qx, qy, qz) / Math.max(r, 1e-4);
      if (-d > worst) worst = -d;
    }
    return worst;
  }

  /** Centroid and mean outward direction of the lumen surface the ellipsoid presses (or null). */
  contactPatch(c, invR, axes) {
    const inner = this.shells.inner.rest;
    const e = invR.elements;
    const acc = new THREE.Vector3();
    let n = 0;
    for (let i = 0; i < this.n; i++) {
      const x = inner[i * 3] - c.x, y = inner[i * 3 + 1] - c.y, z = inner[i * 3 + 2] - c.z;
      const qx = e[0] * x + e[3] * y + e[6] * z, qy = e[1] * x + e[4] * y + e[7] * z, qz = e[2] * x + e[5] * y + e[8] * z;
      if (Math.hypot(qx / axes.x, qy / axes.y, qz / axes.z) < 1.0) { acc.x += inner[i * 3]; acc.y += inner[i * 3 + 1]; acc.z += inner[i * 3 + 2]; n++; }
    }
    return n ? { point: acc.divideScalar(n), count: n } : null;
  }

  // signed volume of the closed lumen (sign tells the winding for the X-ray pass)
  lumenSign() {
    const p = this.lumenGeo.attributes.position.array, ix = this.lumenGeo.index.array;
    let v = 0;
    for (let f = 0; f < ix.length; f += 3) {
      const a = ix[f] * 3, b = ix[f + 1] * 3, c = ix[f + 2] * 3;
      v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return Math.sign(v) || 1;
  }

  // nearest-vertex lookups for nerve fibres
  normalAt(i) { return [this.N[i * 3], this.N[i * 3 + 1], this.N[i * 3 + 2]]; }
}
