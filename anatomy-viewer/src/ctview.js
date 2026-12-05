import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/**
 * The anatomy of one CT: the structures segmented from it (organs.glb), the body outline taken from the
 * same scan, and the scan itself as a slice plane sampled from a 3D texture. Everything in front of the
 * slice is clipped away so the slice and the organs read together.
 */
const KIND = {
  organ: { roughness: 0.42, clearcoat: 0.6, opacity: 1 },
  bowel: { roughness: 0.5, clearcoat: 0.3, opacity: 0.3 },
  vessel: { roughness: 0.32, clearcoat: 0.8, opacity: 1 },
  bone: { roughness: 0.72, clearcoat: 0.0, opacity: 1 },
  muscle: { roughness: 0.66, clearcoat: 0.1, opacity: 0.85 },
  lung: { roughness: 0.5, clearcoat: 0.2, opacity: 0.35 },
};

const COLORS = {
  stomach: '#e58e80', liver: '#8a3328', spleen: '#6a2234', pancreas: '#e3b878', gallbladder: '#5d8a38',
  kidney_left: '#9a4434', kidney_right: '#9a4434', adrenals: '#d6a040', oesophagus: '#d98a7e', duodenum: '#e2ad9c',
  small_bowel: '#e8c2b3', colon: '#d9b29e', bladder: '#e2cc80', lungs: '#e6b5ba', heart: '#8c2828',
  aorta: '#c72e28', ivc: '#3b58a8', portal: '#4c6cc0', iliac_vessels: '#a6466a',
  spine: '#ebe5d6', ribs: '#ebe5d6', pelvis: '#ebe5d6', muscles: '#a3433a',
};

/** What the stomach's cryoablation has to respect: the stomach and the organs against or near its wall. */
export const ESSENTIAL = new Set(['stomach', 'oesophagus', 'liver', 'spleen', 'pancreas', 'duodenum', 'colon', 'aorta',
  'portal', 'kidney_left', 'heart', 'lungs']);

const sliceVS = /* glsl */ `
out vec3 vPos;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vPos = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const sliceFS = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uVol;
uniform mat4 uM;
uniform vec3 uShape;
in vec3 vPos;
out vec4 outColor;
void main() {
  vec3 v = (uM * vec4(vPos, 1.0)).xyz;
  vec3 uvw = (v + 0.5) / uShape;
  if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) discard;
  float g = texture(uVol, uvw).r;
  if (g < 0.02) discard; // air around the body and in the bowel
  outColor = vec4(vec3(g), 1.0);
}`;

/** The CT ships as one greyscale PNG of tiled slices; rebuild the x-fastest volume from it. */
async function loadMosaic(url, c) {
  const [nx, ny, nz] = c.scan.shape;
  const [cols] = c.scan.volume.tiles;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('CT volume did not load')); i.src = url; });
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, img.width, img.height).data;
  const out = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    const x0 = (k % cols) * nx, y0 = Math.floor(k / cols) * ny;
    for (let j = 0; j < ny; j++) {
      const row = ((y0 + j) * img.width + x0) * 4;
      const o = (k * ny + j) * nx;
      for (let i = 0; i < nx; i++) out[o + i] = px[row + i * 4];
    }
  }
  return out;
}

export class CTView {
  constructor(canvas) {
    this.canvas = canvas;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.setClearColor(0x000000, 0);
    r.localClippingEnabled = true;
    this.scene = new THREE.Scene();
    this.scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    const key = new THREE.DirectionalLight('#ffffff', 1.8); key.position.set(-400, 700, 900);
    this.scene.add(key, new THREE.HemisphereLight('#ffffff', '#d9dce0', 0.6));
    this.camera = new THREE.PerspectiveCamera(30, 1, 5, 8000);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
    this.meshes = new Map();
    this.ray = new THREE.Raycaster();
    this.paused = true;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointermove', (e) => this._hover(e));
    canvas.addEventListener('pointerleave', () => this.onHover?.(null));
    this._loop();
  }

  async open(id, base = './assets/cases/', onStep, blobs = {}) {
    this.clear();
    const dir = `${base}${encodeURIComponent(id)}/`;
    const at = (n) => blobs[`cases/${id}/${n}`] || dir + n;
    const c = (this.case = await fetch(dir + 'case.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('case.json not found'); return r.json(); }));
    onStep?.('meta');
    const [gltf, vol] = await Promise.all([new GLTFLoader().loadAsync(at('organs.glb')), loadMosaic(dir + c.scan.volume.file, c)]);
    onStep?.('mesh');

    const kinds = Object.fromEntries(c.structures.map((s) => [s.id, s.kind]));
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const kind = o.name === 'body' ? 'skin' : kinds[o.name] || 'organ';
      let mat;
      if (kind === 'skin') {
        mat = new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, side: THREE.DoubleSide, clipping: true,
          uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.common]),
          vertexShader: `#include <clipping_planes_pars_vertex>
            varying vec3 vN; varying vec3 vV;
            void main(){ vec4 mvPosition = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = -mvPosition.xyz;
              gl_Position = projectionMatrix*mvPosition;
              #include <clipping_planes_vertex>
            }`,
          fragmentShader: `#include <clipping_planes_pars_fragment>
            varying vec3 vN; varying vec3 vV;
            void main(){
              #include <clipping_planes_fragment>
              float e = 1.0-abs(dot(normalize(vN), normalize(vV)));
              gl_FragColor = vec4(0.06,0.08,0.11, smoothstep(0.75,0.97,e)*0.7 + 0.03*e); }`,
        });
      } else {
        const k = o.name === 'colon' ? { ...KIND.bowel, opacity: 0.16 } : KIND[kind] || KIND.organ;
        mat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color(COLORS[o.name] || o.material.color), roughness: k.roughness, clearcoat: k.clearcoat, clearcoatRoughness: 0.25,
          transparent: k.opacity < 1, opacity: k.opacity, depthWrite: k.opacity >= 1, side: THREE.DoubleSide,
        });
        if (o.name === 'stomach') { mat.emissive = new THREE.Color('#2c6be0'); mat.emissiveIntensity = 0.0; }
      }
      mat.clippingPlanes = [this.clip];
      const m = new THREE.Mesh(o.geometry, mat);
      m.name = o.name;
      m.userData = { kind, base: { opacity: mat.opacity ?? 1 }, user: kind === 'skin' || ESSENTIAL.has(o.name) };
      m.visible = m.userData.user;
      m.renderOrder = kind === 'skin' ? 5 : kind === 'bowel' || kind === 'lung' ? 2 : 1;
      this.meshes.set(o.name, m);
      this.root.add(m);
      if (o.name === 'stomach') {
        // seen through everything else, as on the home page
        const ghost = new THREE.Mesh(o.geometry, new THREE.ShaderMaterial({
          transparent: true, depthTest: false, depthWrite: false,
          vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = -mv.xyz; gl_Position = projectionMatrix*mv; }',
          fragmentShader: 'varying vec3 vN; varying vec3 vV; void main(){ float f = 1.0-abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(mix(vec3(0.9,0.56,0.5), vec3(0.17,0.42,0.9), smoothstep(0.3,0.95,f)), 0.22 + 0.55*f); }',
        }));
        ghost.renderOrder = 20;
        m.add(ghost);
      }
    });

    // CT volume as a 3D texture, sampled on the slice plane through app -> voxel coordinates
    const [nx, ny, nz] = c.scan.shape;
    const tex = new THREE.Data3DTexture(vol, nx, ny, nz);
    tex.format = THREE.RedFormat;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    const M = new THREE.Matrix4().fromArray(c.scan.appToVoxel.flat()).transpose();
    const lo = new THREE.Vector3(...c.scan.boxApp[0]).min(new THREE.Vector3(...c.scan.boxApp[1]));
    const hi = new THREE.Vector3(...c.scan.boxApp[0]).max(new THREE.Vector3(...c.scan.boxApp[1]));
    this.box = { lo, hi };
    this.slice = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, side: THREE.DoubleSide,
      uniforms: { uVol: { value: tex }, uM: { value: M }, uShape: { value: new THREE.Vector3(nx, ny, nz) } },
      vertexShader: sliceVS, fragmentShader: sliceFS,
    }));
    this.slice.renderOrder = 0;
    this.root.add(this.slice);
    this.tex = tex;

    // frame the scan
    const centre = lo.clone().add(hi).multiplyScalar(0.5);
    centre.y = (centre.y + 0) / 2; // lean toward the upper abdomen
    const size = hi.clone().sub(lo).length();
    this.controls.target.copy(centre);
    this.camera.position.copy(centre).add(new THREE.Vector3(-0.45, 0.35, 1).normalize().multiplyScalar(size * 1.9));
    this.camera.near = size / 50; this.camera.far = size * 20; this.camera.updateProjectionMatrix();
    this.controls.update();
    this.home = { target: centre.clone(), dist: this.camera.position.distanceTo(centre) };
    // default cuts, relative to the stomach (the app origin is its centre)
    const f = (ax, mm) => THREE.MathUtils.clamp((mm - lo.getComponent(ax)) / (hi.getComponent(ax) - lo.getComponent(ax)), 0.02, 0.98);
    this.defaults = { axial: f(1, -70), coronal: f(2, -45), sagittal: f(0, -40) };
    this.setPlane('coronal', this.defaults.coronal);
    this.paused = false;
    this.resize();
    onStep?.('done');
    return c;
  }

  clear() {
    for (const m of this.meshes.values()) { m.material.dispose(); this.root.remove(m); }
    this.meshes.clear();
    this.isolated = false;
    if (this.slice) { this.root.remove(this.slice); this.slice.material.dispose(); this.tex?.dispose(); this.slice = null; }
  }

  /** plane: axial | coronal | sagittal | off; f: 0..1 across the scan */
  setPlane(plane, f = this.f ?? 0.5) {
    this.plane = plane; this.f = f;
    if (!this.slice) return;
    const { lo, hi } = this.box;
    const on = plane !== 'off';
    this.slice.visible = on;
    for (const m of this.meshes.values()) m.material.clippingPlanes = on ? [this.clip] : [];
    if (!on) return;
    const ax = { axial: 1, coronal: 2, sagittal: 0 }[plane];
    const v = lo.getComponent(ax) + (hi.getComponent(ax) - lo.getComponent(ax)) * f;
    const n = new THREE.Vector3();
    // keep the side that faces the camera, so the organs stand in front of the slice
    const keepPositive = plane !== 'sagittal';
    n.setComponent(ax, keepPositive ? 1 : -1);
    this.clip.set(n, keepPositive ? -v : v);
    const s = this.slice;
    s.position.copy(lo).add(hi).multiplyScalar(0.5);
    s.position.setComponent(ax, v + 0.01);
    s.rotation.set(0, 0, 0);
    const d = hi.clone().sub(lo);
    if (plane === 'axial') { s.rotation.x = -Math.PI / 2; s.scale.set(d.x, d.z, 1); }
    if (plane === 'coronal') { s.scale.set(d.x, d.y, 1); }
    if (plane === 'sagittal') { s.rotation.y = Math.PI / 2; s.scale.set(d.z, d.y, 1); }
    this.sliceMm = v;
  }

  setVisible(id, on) {
    const m = this.meshes.get(id);
    if (!m) return;
    m.userData.user = on;
    m.visible = on && (!this.isolated || id === 'stomach');
  }

  /** Show the stomach alone, without the other organs and the body outline. */
  stomachOnly(on) {
    this.isolated = on;
    for (const [id, m] of this.meshes) {
      m.visible = (m.userData.user ?? true) && (!on || id === 'stomach');
    }
    this._frame(on ? 'stomach' : 'scan');
  }

  /** Move the camera to the stomach or back to the whole scan. */
  _frame(what) {
    const st = this.meshes.get('stomach');
    let target, dist;
    if (what === 'stomach' && st) {
      st.geometry.computeBoundingSphere();
      const bs = st.geometry.boundingSphere;
      target = bs.center.clone();
      dist = bs.radius * 3.6;
    } else {
      target = this.home.target.clone();
      dist = this.home.dist;
    }
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.fly = { t0: performance.now(), fromT: this.controls.target.clone(), toT: target, fromP: this.camera.position.clone(), toP: target.clone().addScaledVector(dir, dist) };
  }

  /** Voice "highlight the spleen": fade the rest, glide the camera to the organ and let it glow softly. null restores. */
  spotlight(id) {
    this.focus(id);
    const m = id && this.meshes.get(id);
    this._glow = m ? { id, t0: performance.now() } : null;
    if (!m) return;
    const bs = new THREE.Box3().setFromObject(m).getBoundingSphere(new THREE.Sphere()); // world space
    // keep the viewing side (the CT slice stays behind the organ) and let the stomach go see-through so it cannot hide it
    const st = this.meshes.get('stomach');
    if (st && id !== 'stomach') { st.material.transparent = true; st.material.opacity = 0.28; st.material.depthWrite = false; }
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = Math.max(220, bs.radius * 5);
    this.fly = { t0: performance.now(), fromT: this.controls.target.clone(), toT: bs.center.clone(), fromP: this.camera.position.clone(), toP: bs.center.clone().addScaledVector(dir, dist), dur: 1300 };
  }

  /** Fade everything but `id` (and the stomach) to show where it lies; null restores. */
  focus(id) {
    if (this._glow && this._glow.id !== id) this._glow = null;
    for (const [name, m] of this.meshes) {
      if (m.userData.kind === 'skin') continue;
      const keep = !id || name === id || name === 'stomach';
      const mat = m.material;
      mat.transparent = !keep || m.userData.base.opacity < 1;
      mat.opacity = keep ? m.userData.base.opacity : 0.08;
      mat.depthWrite = keep && m.userData.base.opacity >= 1;
      if (name === 'stomach') mat.emissiveIntensity = id ? 0.25 : 0;
      if (name === id && mat.emissive) { mat.emissive.set('#c8322b'); mat.emissiveIntensity = 0.25; } else if (name !== 'stomach' && mat.emissive) mat.emissiveIntensity = 0;
    }
  }

  _hover(e) {
    if (this.paused || !this.onHover) return;
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    const list = [...this.meshes.values()].filter((m) => m.visible && m.userData.kind !== 'skin' && m.material.opacity > 0.3);
    const hits = this.ray.intersectObjects(list, false).filter((h) => !this.slice?.visible || this.clip.distanceToPoint(h.point) >= 0);
    this.onHover(hits[0] ? { id: hits[0].object.name, x: e.clientX, y: e.clientY } : null);
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _loop() {
    const frame = () => {
      requestAnimationFrame(frame);
      if (this.paused || document.hidden) return;
      const now = performance.now();
      if (this._glow) {
        // fade in over 0.7 s, then breathe slowly
        const g = this._glow, age = (now - g.t0) / 1000, mat = this.meshes.get(g.id)?.material;
        const inK = Math.min(1, age / 0.7), e = inK * inK * (3 - 2 * inK);
        if (mat?.emissive) mat.emissiveIntensity = e * (0.22 + 0.3 * (0.5 - 0.5 * Math.cos(age * Math.PI * 2 / 1.8)));
      }
      if (this.fly) {
        const k = Math.min(1, (now - this.fly.t0) / (this.fly.dur || 900)), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        this.controls.target.lerpVectors(this.fly.fromT, this.fly.toT, e);
        this.camera.position.lerpVectors(this.fly.fromP, this.fly.toP, e);
        if (k >= 1) this.fly = null;
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    };
    requestAnimationFrame(frame);
  }
}
