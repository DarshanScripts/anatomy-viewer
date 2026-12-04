import * as THREE from 'three';
import { NOISE } from './glsl.js';
import { GLSL as THERMAL, T180, T360 } from './thermal.js';

// Uniforms shared by every tissue, cap, nerve and balloon material.
export const shared = {
  uTime: { value: 0 },
  uBalRad: { value: null },
  uBalloonC: { value: new THREE.Vector3() },
  uBalloonInvR: { value: new THREE.Matrix3() },
  uBalloonOn: { value: 0 },
  uCoolT: { value: 0 },      // seconds of cooling now
  uPeakT: { value: 0 },      // longest cooling reached (lesion)
  uThaw: { value: 0 },       // 0 frozen field .. 1 back to body temperature
  uOvershoot: { value: 0 },  // mm the freezing zone is assumed to reach beyond the reference
  uRiskMode: { value: 3 },   // 0 off, 1 cold, 2 pressure, 3 both
  uT180: { value: T180 },
  uT360: { value: T360 },
};

const col = (c) => (c instanceof THREE.Color ? c : new THREE.Color(c));

// Correct surface-gradient bump (Mikkelsen) with a height given in millimetres.
const BUMP = /* glsl */ `
vec3 bumpNormal(vec3 pos, vec3 n, float h){
  vec3 sx = dFdx(pos), sy = dFdy(pos);
  vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1);
  float hx = dFdx(h), hy = dFdy(h);
  vec3 g = sign(det) * (hx * r1 + hy * r2);
  return normalize(abs(det) * n - g);
}
`;

/**
 * Procedural tissue. Options (all optional):
 * color, color2, deep, veinColor, mottle, mottleFreq, veinAmount, veinFreq,
 * bump (mm), bumpFreq (1/mm), cellBump (mm), cellFreq, fibre (vec3 dir), fibreAmount,
 * mucosa (uses rugae/fields attributes), backMucosa (back faces drawn as lining),
 * freeze (shows the cryo field), rest (uses the `rest` attribute for noise coordinates),
 * plus any MeshPhysicalMaterial parameter.
 */
export function tissue(o = {}) {
  const {
    color = '#c77a6a', color2, deep, veinColor = '#7a1a1c', mottle = 0.35, mottleFreq = 0.035,
    veinAmount = 0, veinFreq = 0.05, bump = 0.12, bumpFreq = 0.18, cellBump = 0, cellFreq = 0.5,
    fibre = null, fibreAmount = 0, mucosa = false, backMucosa = false, freeze = false, rest = false, risk = false, dent = false,
    ...phys
  } = o;
  const m = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.5, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.25,
    sheen: 0.35, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffb0a0'), ...phys,
  });
  const u = {
    uColor: { value: col(color) },
    uColor2: { value: col(color2 ?? new THREE.Color(color).offsetHSL(0.01, -0.05, 0.08)) },
    uDeep: { value: col(deep ?? new THREE.Color(color).multiplyScalar(0.55)) },
    uVeinColor: { value: col(veinColor) },
    uMottle: { value: mottle }, uMottleFreq: { value: mottleFreq },
    uVeinAmount: { value: veinAmount }, uVeinFreq: { value: veinFreq },
    uBump: { value: bump }, uBumpFreq: { value: bumpFreq },
    uCellBump: { value: cellBump }, uCellFreq: { value: cellFreq },
    uFibre: { value: new THREE.Vector3(...(fibre ?? [0, 1, 0])) }, uFibreAmount: { value: fibreAmount },
  };
  m.userData.tissue = u;
  const defines = [];
  if (mucosa) defines.push('MUCOSA');
  if (backMucosa) defines.push('BACK_MUCOSA');
  if (freeze) defines.push('THERMAL');
  if (rest) defines.push('USE_REST');
  if (risk) defines.push('RISK');
  if (dent) defines.push('DENT');
  m.customProgramCacheKey = () => 'tissue:' + defines.join(',');
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, shared);
    const def = defines.map((d) => `#define ${d}\n`).join('');
    sh.vertexShader = def + sh.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vOP; varying vec3 vWP;
#ifdef USE_REST
attribute vec3 rest;
#endif
#ifdef MUCOSA
attribute float rugae; attribute vec4 fields; varying float vRug; varying vec4 vFld;
#endif
#ifdef RISK
attribute float mech; varying float vMech;
#endif
#ifdef DENT
attribute float dent;
#endif`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef DENT
transformed -= normal * dent; // pressed in by the stretched stomach wall
#endif
#ifdef USE_REST
vOP = rest;
#else
vOP = position;
#endif
#ifdef MUCOSA
vRug = rugae; vFld = fields;
#endif
#ifdef RISK
vMech = mech;
#endif`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;`);

    sh.fragmentShader = def + sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vOP; varying vec3 vWP;
#ifdef MUCOSA
varying float vRug; varying vec4 vFld;
#endif
#ifdef RISK
varying float vMech;
#endif
uniform vec3 uColor, uColor2, uDeep, uVeinColor, uFibre;
uniform float uMottle, uMottleFreq, uVeinAmount, uVeinFreq, uBump, uBumpFreq, uCellBump, uCellFreq, uFibreAmount;
${NOISE}
${THERMAL}
${BUMP}
float tFz = 0.0; float tLs = 0.0; float tRisk = 0.0; bool tLining = false;
float heightField(vec3 p, float fw){
  float h = 0.0;
  float f = uBumpFreq;
  h += uBump * snoise(p * f) * (1.0 - smoothstep(0.25, 0.6, f * fw));
  h += uBump * 0.5 * snoise(p * f * 2.3) * (1.0 - smoothstep(0.25, 0.6, f * 2.3 * fw));
  if (uCellBump > 0.0) h += uCellBump * cells(p * uCellFreq) * (1.0 - smoothstep(0.2, 0.55, uCellFreq * fw));
  if (uFibreAmount > 0.0) {
    vec3 d = normalize(uFibre);
    vec3 q = p - d * dot(p, d) * 0.92;
    h += uFibreAmount * snoise(q * 0.9) * (1.0 - smoothstep(0.2, 0.5, 0.9 * fw));
  }
  return h;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float fw = length(fwidth(vOP));
  tLining = false;
#ifdef BACK_MUCOSA
  tLining = !gl_FrontFacing;
#endif
#ifdef MUCOSA
  tLining = true;
#endif
  float m1 = fbm3(vOP * uMottleFreq);
  vec3 c = mix(uColor, uColor2, smoothstep(-0.35, 0.55, m1) * uMottle);
  float vfade = 1.0 - smoothstep(0.15, 0.6, uVeinFreq * 6.0 * fw);
  float vmask = smoothstep(-0.15, 0.45, snoise(vOP * uVeinFreq * 0.35 + 7.0));
  float vn = clamp(veinNet(vOP * uVeinFreq) * uVeinAmount * vfade * vmask, 0.0, 1.0);
  c = mix(c, uVeinColor, vn);
  if (tLining) {
    // gastric / oesophageal lining: orange-pink, darker in the furrows, paler on crests
    vec3 lining = vec3(0.93, 0.36, 0.22);
    vec3 crest = vec3(1.0, 0.62, 0.44);
    vec3 furrow = vec3(0.52, 0.07, 0.06);
    float rug = 0.0;
#ifdef MUCOSA
    rug = vRug;
    lining = mix(lining, vec3(0.86, 0.50, 0.40), smoothstep(0.72, 0.95, vFld.x)); // paler antrum
    lining = mix(lining, vec3(0.74, 0.27, 0.22), vFld.y * 0.5);                // redder fundus
#endif
    float mott = fbm3(vOP * 0.11);
    c = mix(lining, crest, smoothstep(1.2, 3.6, rug) * 0.55 + 0.12 * mott);
    c = mix(c, furrow, (1.0 - smoothstep(0.15, 1.1, rug)) * 0.55 * smoothstep(0.0, 0.4, rug + 0.3));
    c *= 0.9 + 0.2 * cells(vOP * 0.7);
    float cap = pow(clamp(veinNet(vOP * 0.09) * vfade, 0.0, 1.0), 0.8);
    c = mix(c, vec3(0.55, 0.06, 0.07), cap * 0.45);
  }
#ifdef THERMAL
  float Tn = tempNow(vWP);
  tFz = 1.0 - smoothstep(-1.0, 1.0, Tn);
  tLs = lethalAt(vWP) * (1.0 - tFz);
  c = mix(c, vec3(0.88, 0.80, 0.76) * (0.92 + 0.12 * snoise(vOP * 0.6)), tLs * 0.8);   // blanched lesion
  vec3 frost = mix(vec3(0.80, 0.90, 1.0), vec3(0.93, 0.97, 1.0), smoothstep(-5.0, -30.0, Tn));
  c = mix(c, frost * (0.88 + 0.12 * snoise(vOP * 1.7)), tFz);
#endif
#ifdef RISK
  float rs = riskScore(vWP, vMech);
  tRisk = rs;
  c = mix(c, riskRamp(rs), smoothstep(0.02, 0.14, rs) * 0.9);
#endif
  diffuseColor.rgb *= c;
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
#ifdef RISK
  // risk areas glow in their ramp colour and breathe slowly, stronger where the risk is higher
  totalEmissiveRadiance += riskRamp(tRisk) * smoothstep(0.04, 0.3, tRisk) * (0.28 + 0.22 * sin(uTime * 2.4)) * (0.6 + 0.4 * tRisk);
#endif`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
if (tLining) roughnessFactor = min(roughnessFactor, 0.32);
roughnessFactor = mix(roughnessFactor, 0.55 - 0.4 * step(0.6, snoise(vOP*3.1)), tFz);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
{
  float fw = length(fwidth(vOP));
  float h = heightField(vOP, fw);
  if (tLining) h += 0.12 * cells(vOP * 0.65) * (1.0 - smoothstep(0.2, 0.55, 0.65 * fw));
  h += tFz * 0.08 * snoise(vOP * 2.5) * (1.0 - smoothstep(0.2, 0.55, 2.5 * fw));
  normal = bumpNormal(-vViewPosition, normal, h);
}`)
      .replace('#include <clearcoat_normal_fragment_maps>', `#include <clearcoat_normal_fragment_maps>
clearcoatNormal = normal;`);
  };
  return m;
}

// Cap for the cut surface. `kind` selects the look of the sectioned tissue.
const CAPS = {
  muscle: { a: '#9b2f2b', b: '#c4554b', striate: 1.0 },
  submucosa: { a: '#e8d3bf', b: '#f3e4d3', striate: 0.0 },
  mucosa: { a: '#c9604a', b: '#e08a70', striate: 0.0 },
  liver: { a: '#5b1e15', b: '#7a2c20', striate: 0.0 },
  spleen: { a: '#4a1020', b: '#6d1a2c', striate: 0.0 },
  soft: { a: '#c98872', b: '#e3ab92', striate: 0.0 },
  vessel: { a: '#5a0b0d', b: '#7a1214', striate: 0.0 },
  bone: { a: '#d9ccb0', b: '#efe5cf', striate: 0.0 },
};
export function capMaterial(kind, bit) {
  const k = CAPS[kind];
  const m = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.42, clearcoat: 0.8, clearcoatRoughness: 0.18, side: THREE.DoubleSide,
    stencilWrite: true, stencilRef: bit, stencilFuncMask: bit, stencilFunc: THREE.EqualStencilFunc,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp,
  });
  const organ = !['muscle', 'submucosa', 'mucosa'].includes(kind) ? 1 : 0;
  const u = { uA: { value: new THREE.Color(k.a) }, uB: { value: new THREE.Color(k.b) }, uStriate: { value: k.striate }, uOrgan: { value: organ } };
  m.customProgramCacheKey = () => 'cap';
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, shared);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed,1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWP;
uniform vec3 uA, uB; uniform float uStriate, uOrgan;
${NOISE}
${THERMAL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 c = mix(uA, uB, smoothstep(-0.4, 0.6, fbm3(vWP * 0.12)));
  if (uStriate > 0.0) c *= 0.85 + 0.25 * smoothstep(-0.2, 0.8, snoise(vec3(vWP.x*0.15, vWP.y*1.6, vWP.z*0.15)));
  c *= 0.92 + 0.1 * snoise(vWP * 0.9);
  float T = tempNow(vWP);
  if (uOrgan > 0.5) {
    // neighbouring organ cut by the section: show cold injury risk with the risk ramp
    float rs = (uRiskMode == 1.0 || uRiskMode == 3.0) ? coldScore(T) : 0.0;
    c = mix(c, riskRamp(rs), smoothstep(0.02, 0.14, rs) * 0.9);
  } else if (T < 10.0) {
    // isotherms at 0, -10, -25 (lethal for nerves) and -40 C
    vec3 ice = mix(vec3(0.62, 0.80, 0.97), vec3(0.20, 0.42, 0.85), smoothstep(0.0, -45.0, T));
    c = mix(c, ice, (1.0 - smoothstep(-1.0, 1.0, T)) * 0.9);
    float w = fwidth(T) * 1.2;
    float ring = 0.0;
    ring = max(ring, 1.0 - smoothstep(0.0, w, abs(T - 0.0)));
    ring = max(ring, 1.0 - smoothstep(0.0, w, abs(T + 10.0)));
    ring = max(ring, 1.0 - smoothstep(0.0, w * 1.6, abs(T + 25.0)));
    ring = max(ring, 1.0 - smoothstep(0.0, w, abs(T + 40.0)));
    c = mix(c, vec3(0.04, 0.10, 0.30), ring * 0.85);
  }
  float ls = lethalAt(vWP) * step(0.5, uThaw);
  c = mix(c, vec3(0.86, 0.79, 0.74), ls * 0.85);
  diffuseColor.rgb *= c;
}`);
  };
  return m;
}

// Nerve fibres: glossy pale yellow, travelling impulses, grey-brown where ablated.
export function nerveMaterial() {
  const m = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, roughness: 0.35, clearcoat: 0.7, clearcoatRoughness: 0.2, emissive: 0x000000,
  });
  const u = { uPulse: { value: 1 } };
  m.userData.nerve = u;
  m.customProgramCacheKey = () => 'nerve';
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, shared);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float along; varying float vAlong; varying vec3 vWP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = along;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed,1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vAlong; varying vec3 vWP; uniform float uPulse;
${NOISE}
${THERMAL}
float nAbl = 0.0;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  float Tn = tempNow(vWP);
  float fz = 1.0 - smoothstep(-1.0, 1.0, Tn);
  nAbl = max(1.0 - smoothstep(-27.0, -23.0, Tn), lethalAt(vWP));
  vec3 healthy = vec3(0.98, 0.88, 0.52);
  vec3 dead = vec3(0.30, 0.26, 0.24);
  vec3 c = mix(healthy, dead, nAbl);
  c = mix(c, vec3(0.75, 0.88, 1.0), fz * 0.6);
  diffuseColor.rgb *= c;
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  float ph = fract(vAlong / 22.0 - uTime * 0.9);
  float p = smoothstep(0.0, 0.05, ph) * (1.0 - smoothstep(0.05, 0.16, ph));
  totalEmissiveRadiance += vec3(1.0, 0.82, 0.35) * p * 2.2 * uPulse * (1.0 - nAbl);
  totalEmissiveRadiance += vec3(0.25, 0.2, 0.08) * (1.0 - nAbl) * 0.25;
}`);
  };
  return m;
}

// Stencil writer: parity (INVERT) on `mask` bits for every surface behind the clip plane.
export function stencilWriter(mask, planes) {
  return new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide, colorWrite: false, depthWrite: false, depthTest: false,
    clippingPlanes: planes,
    stencilWrite: true, stencilWriteMask: mask, stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.InvertStencilOp, stencilZFail: THREE.InvertStencilOp, stencilZPass: THREE.InvertStencilOp,
  });
}
