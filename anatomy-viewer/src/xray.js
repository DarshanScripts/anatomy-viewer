import * as THREE from 'three';

// Linear attenuation relative to soft tissue, per mm (illustrative, tuned for contrast).
export const MU = {
  body: 0.0021,      // soft-tissue body envelope
  bone: 0.010,
  lung: -0.0030,     // aerated lung relative to soft tissue
  liver: 0.00018,
  soft: 0.00006,
  barium: 0.0065,    // positive gastric contrast
  air: -0.0019,      // gastric air
  shaft: 0.03,
  marker: 0.12,
};

const drrVert = /* glsl */ `
varying vec3 vView;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
const drrFrag = /* glsl */ `
uniform float uDensity;
varying vec3 vView;
void main(){
  float d = length(vView);
  gl_FragColor = vec4((gl_FrontFacing ? -d : d) * uDensity, 0.0, 0.0, 1.0);
}`;

export function drrMaterial(density) {
  return new THREE.ShaderMaterial({
    uniforms: { uDensity: { value: density } },
    vertexShader: drrVert, fragmentShader: drrFrag,
    side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
  });
}

const compFrag = /* glsl */ `
uniform sampler2D tAcc;
uniform vec2 uTexel;
uniform float uTime, uGain, uInvert;
varying vec2 vUv;
float rnd(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + uTime) * 43758.5453); }
float att(vec2 uv){ return max(texture2D(tAcc, uv).r, 0.0); }
void main(){
  float a = att(vUv);
  // unsharp mask for crisp cortical edges
  float blur = 0.0;
  for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) blur += att(vUv + vec2(float(i), float(j)) * uTexel * 1.5);
  blur /= 25.0;
  a = max(a + (a - blur) * 0.9, 0.0);
  float b = 1.0 - exp(-uGain * a);
  b = pow(b, 1.15);
  b = mix(b, 1.0 - b, uInvert);
  // film grain + vignette
  b += (rnd(vUv * 731.0) - 0.5) * 0.045;
  vec2 c = vUv - 0.5;
  b *= 1.0 - 0.55 * dot(c, c);
  vec3 col = vec3(b) * vec3(0.93, 0.97, 1.0);
  gl_FragColor = vec4(col, 1.0);
}`;

export class XRay {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.comp = new THREE.ShaderMaterial({
      uniforms: { tAcc: { value: this.target.texture }, uTexel: { value: new THREE.Vector2() }, uTime: { value: 0 }, uGain: { value: 1.8 }, uInvert: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: compFrag, depthTest: false, depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.comp);
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.links = []; // { src, drr, density }
  }

  /** Mirror a mesh into the radiograph scene with its own density (geometry is shared). */
  add(src, density, { follow = true } = {}) {
    const m = new THREE.Mesh(src.geometry, drrMaterial(density));
    m.matrixAutoUpdate = false;
    m.frustumCulled = false;
    this.scene.add(m);
    const link = { src, drr: m, follow };
    this.links.push(link);
    return link;
  }

  setSize(w, h) {
    this.target.setSize(w, h);
    this.comp.uniforms.uTexel.value.set(1 / w, 1 / h);
  }

  render(camera, time) {
    for (const l of this.links) {
      l.src.updateWorldMatrix(true, false);
      l.drr.matrix.copy(l.src.matrixWorld);
      l.drr.matrixWorld.copy(l.src.matrixWorld);
      l.drr.visible = l.follow ? l.src.visible && isShown(l.src) : l.drr.visible;
    }
    const r = this.renderer;
    const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.render(this.scene, camera);
    r.setRenderTarget(null);
    r.setClearColor(prevClear, prevAlpha);
    this.comp.uniforms.uTime.value = time % 100;
    r.render(this.quadScene, this.quadCam);
  }
}

function isShown(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
