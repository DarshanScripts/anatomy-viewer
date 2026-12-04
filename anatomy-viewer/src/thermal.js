import * as THREE from 'three';

// Illustrative tissue-temperature model around the cryoballoon, anchored to the reference curve
// shown by Sedivention (porcine tissue, same balloon family, measured at the equator):
//   180 s: -40 °C at 2 mm, -33 °C at 4 mm, ~0 °C at 5-6 mm;   360 s: -45 / -40 / -7 °C.
// Away from the equator the balloon is less cold (factor k(lat)). Nerves die at <= -25 °C.
export const KNOTS = [0, 2, 4, 6, 8, 12, 16];
export const T180 = [-55, -41.4, -33.0, 8.0, 24, 34, 37];
export const T360 = [-60, -44.9, -39.5, -6.8, 14, 30, 37];
export const LETHAL_C = -25;
export const MAX_TIME_S = 360;

const g180 = 1 - Math.exp(-4);
export function tref(d, t) {
  d = Math.min(Math.max(d, 0), 16);
  let a = 37, b = 37;
  for (let i = 0; i < 6; i++) {
    if (d >= KNOTS[i] && d <= KNOTS[i + 1]) {
      const f = (d - KNOTS[i]) / (KNOTS[i + 1] - KNOTS[i]);
      a = T180[i] + (T180[i + 1] - T180[i]) * f;
      b = T360[i] + (T360[i + 1] - T360[i]) * f;
      break;
    }
  }
  if (t <= 180) return 37 + (a - 37) * Math.min((1 - Math.exp(-t / 45)) / g180, 1);
  return a + (b - a) * Math.min((t - 180) / 180, 1);
}
export const latFactor = (lat) => 0.35 + 0.65 * Math.exp(-((lat / 0.31) ** 2));

// Score 0..1 for the risk colour ramp.
export const coldScore = (T) => Math.min(Math.max((10 - T) / 35, 0), 1);
export const LEVELS = ['None', 'Low', 'Moderate', 'High', 'Severe'];
export const RAMP = ['#f3d35b', '#f0973a', '#e0522f', '#8f1d3b'];
export function levelOf(score) {
  if (score < 0.02) return 0;
  if (score < 0.3) return 1;
  if (score < 0.58) return 2;
  if (score < 0.97) return 3;
  return 4;
}

export const GLSL = /* glsl */ `
uniform sampler2D uBalRad;
uniform vec3 uBalloonC;
uniform mat3 uBalloonInvR;
uniform float uBalloonOn, uCoolT, uPeakT, uThaw, uOvershoot, uRiskMode, uTime;
uniform float uT180[7];
uniform float uT360[7];
float trefG(float d, float t){
  d = clamp(d, 0.0, 16.0);
  float k0 = 0.0, k1 = 2.0; float a = 37.0, b = 37.0;
  float K[7] = float[7](0.0, 2.0, 4.0, 6.0, 8.0, 12.0, 16.0);
  for (int i = 0; i < 6; i++) {
    if (d >= K[i] && d <= K[i + 1]) {
      float f = (d - K[i]) / (K[i + 1] - K[i]);
      a = mix(uT180[i], uT180[i + 1], f); b = mix(uT360[i], uT360[i + 1], f);
    }
  }
  if (t <= 180.0) return 37.0 + (a - 37.0) * min((1.0 - exp(-t / 45.0)) / ${g180.toFixed(6)}, 1.0);
  return mix(a, b, clamp((t - 180.0) / 180.0, 0.0, 1.0));
}
float balDist(vec3 p, out float lat){
  vec3 q = uBalloonInvR * (p - uBalloonC);
  float L = length(q);
  vec3 d = q / max(L, 1e-4);
  lat = asin(clamp(d.y, -1.0, 1.0));
  float lon = atan(d.z, d.x);
  float r = texture2D(uBalRad, vec2(lon / 6.2831853 + 0.5, lat / 3.14159265 + 0.5)).r;
  return L - r;
}
float tissueT(vec3 p, float t){
  if (uBalloonOn < 0.5 || t <= 0.0) return 37.0;
  float lat; float d = balDist(p, lat);
  float k = 0.35 + 0.65 * exp(-pow(lat / 0.31, 2.0));
  return 37.0 + (trefG(max(d - uOvershoot, 0.0), t) - 37.0) * k;
}
float tempNow(vec3 p){ return mix(tissueT(p, uCoolT), 37.0, uThaw); }
float lethalAt(vec3 p){ return uPeakT > 0.0 ? 1.0 - smoothstep(${LETHAL_C - 2}.0, ${LETHAL_C + 2}.0, tissueT(p, uPeakT)) : 0.0; }
float coldScore(float T){ return clamp((10.0 - T) / 35.0, 0.0, 1.0); }
vec3 riskRamp(float s){
  vec3 c1 = vec3(0.90, 0.66, 0.10), c2 = vec3(0.87, 0.30, 0.04), c3 = vec3(0.75, 0.08, 0.03), c4 = vec3(0.27, 0.01, 0.05);
  if (s < 0.33) return mix(c1, c2, s / 0.33);
  if (s < 0.66) return mix(c2, c3, (s - 0.33) / 0.33);
  return mix(c3, c4, (s - 0.66) / 0.34);
}
// combined risk score at a surface point, given the per-vertex pressure score
float riskScore(vec3 p, float mech){
  float c = (uRiskMode == 1.0 || uRiskMode == 3.0) ? coldScore(tempNow(p)) : 0.0;
  float m = (uRiskMode == 2.0 || uRiskMode == 3.0) ? mech : 0.0;
  return max(c, m);
}
`;

/**
 * Balloon radius field: per direction (lat, lon in the balloon frame, y = axis) the current membrane
 * radius = min(inflating ellipsoid, wall distance + indentation). Mirrors the GPU texture.
 */
export class RadiusField {
  constructor(table, semi) {
    this.nLat = table.nLat;
    this.nLon = table.nLon;
    this.wall = Float32Array.from(table.mm);
    this.semi = semi;
    this.size = 1; // 0.8 .. 1.3 of the reference balloon
    this.cur = new Float32Array(this.nLat * this.nLon);
    this.data = new Uint16Array(this.nLat * this.nLon);
    this.texture = new THREE.DataTexture(this.data, this.nLon, this.nLat, THREE.RedFormat, THREE.HalfFloatType);
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
    this.set(0, false);
  }

  /** radius in a local unit direction for inflation e (0 folded .. 1 full); `conform` clamps to the wall */
  radiusAt(x, y, z, e, conform = true) {
    const k = this.size;
    const R = 2.6 + (this.semi.radial * k - 2.6) * e;
    const A = this.semi.axial * k * (0.86 + 0.14 * e);
    const rE = 1 / Math.sqrt((x / R) ** 2 + (y / A) ** 2 + (z / R) ** 2);
    if (!conform || e < 0.05) return rE;
    // a larger balloon presses further into the wall and stretches it (2 mm at the reference size)
    return Math.min(rE, this.wallAt(x, y, z) + (2.0 + 22 * Math.max(0, k - 1)) * e);
  }

  wallAt(x, y, z) {
    const lat = Math.asin(Math.max(-1, Math.min(1, y)));
    const lon = Math.atan2(z, x);
    const u = (lon / (2 * Math.PI) + 0.5) * this.nLon - 0.5;
    const v = (lat / Math.PI + 0.5) * this.nLat - 0.5;
    const i0 = Math.floor(u), j0 = Math.max(0, Math.min(this.nLat - 2, Math.floor(v)));
    const fu = u - i0, fv = Math.max(0, Math.min(1, v - j0));
    const W = (i, j) => this.wall[j * this.nLon + (((i % this.nLon) + this.nLon) % this.nLon)];
    return (W(i0, j0) * (1 - fu) + W(i0 + 1, j0) * fu) * (1 - fv) + (W(i0, j0 + 1) * (1 - fu) + W(i0 + 1, j0 + 1) * fu) * fv;
  }

  /** Current radius for a local direction (bilinear in the cached grid). */
  current(x, y, z) {
    const lat = Math.asin(Math.max(-1, Math.min(1, y)));
    const lon = Math.atan2(z, x);
    const u = (lon / (2 * Math.PI) + 0.5) * this.nLon - 0.5;
    const v = (lat / Math.PI + 0.5) * this.nLat - 0.5;
    const i0 = Math.floor(u), j0 = Math.max(0, Math.min(this.nLat - 2, Math.floor(v)));
    const fu = u - i0, fv = Math.max(0, Math.min(1, v - j0));
    const C = (i, j) => this.cur[j * this.nLon + (((i % this.nLon) + this.nLon) % this.nLon)];
    return (C(i0, j0) * (1 - fu) + C(i0 + 1, j0) * fu) * (1 - fv) + (C(i0, j0 + 1) * (1 - fu) + C(i0 + 1, j0 + 1) * fu) * fv;
  }

  set(e, conform) {
    this.e = e;
    for (let j = 0; j < this.nLat; j++) {
      const lat = ((j + 0.5) / this.nLat) * Math.PI - Math.PI / 2;
      for (let i = 0; i < this.nLon; i++) {
        const lon = ((i + 0.5) / this.nLon) * 2 * Math.PI - Math.PI;
        const x = Math.cos(lat) * Math.cos(lon), y = Math.sin(lat), z = Math.cos(lat) * Math.sin(lon);
        const r = this.radiusAt(x, y, z, e, conform);
        this.cur[j * this.nLon + i] = r;
        this.data[j * this.nLon + i] = THREE.DataUtils.toHalfFloat(r);
      }
    }
    this.texture.needsUpdate = true;
  }
}

/** CPU mirror of tissueT() for the risk table and the nerve statistics. */
export function tissueTemp(px, py, pz, s, field, t) {
  if (!s.on || t <= 0) return 37;
  const e = s.invR.elements;
  const x = px - s.c.x, y = py - s.c.y, z = pz - s.c.z;
  const qx = e[0] * x + e[3] * y + e[6] * z, qy = e[1] * x + e[4] * y + e[7] * z, qz = e[2] * x + e[5] * y + e[8] * z;
  const L = Math.hypot(qx, qy, qz) || 1e-4;
  const lat = Math.asin(Math.max(-1, Math.min(1, qy / L)));
  const d = L - field.current(qx / L, qy / L, qz / L);
  return 37 + (tref(Math.max(d - s.overshoot, 0), t) - 37) * latFactor(lat);
}
