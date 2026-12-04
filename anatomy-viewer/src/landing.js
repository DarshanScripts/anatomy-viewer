import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { NOISE } from './glsl.js';

/**
 * Home figure. One WebGL context draws two views:
 *  1. the muscular body (BodyParts3D, 436 muscles) as a drifting red and blue point cloud, a depth-only
 *     copy of the muscle surface hiding the far side, the obese silhouette (MakeHuman) as ink strokes and
 *     the stomach shown through the body; the group turns slowly about the vertical axis;
 *  2. a scissored inset: the stomach cut open, a catheter coming down the oesophagus, the balloon
 *     inflating in the fundus and cooling, on a loop.
 */
const RED = new THREE.Color('#c8322b');
const BLUE = new THREE.Color('#2c6be0');

const pointsVS = /* glsl */ `
attribute vec3 aNormal;
attribute vec3 aFrom;
attribute float aSeed;
uniform float uTime, uBuild, uSize, uPR, uScale;
uniform vec3 uCold, uRed, uBlue;
varying vec3 vColor;
varying float vAlpha;
${NOISE}
void main() {
  float k = clamp(uBuild * 1.7 - aSeed * 0.7, 0.0, 1.0);
  k = 1.0 - pow(1.0 - k, 3.0);
  float t = uTime;
  float n = snoise(position * 0.011 + vec3(0.0, t * 0.16, 0.0));
  vec3 p = position + aNormal * (1.6 + 3.2 * n);
  p += 1.6 * vec3(snoise(position * 0.021 + vec3(t * 0.3)), snoise(position * 0.021 + vec3(11.0 + t * 0.3)), snoise(position * 0.021 + vec3(23.0 + t * 0.3)));
  p = mix(aFrom, p, k);
  float field = snoise(position * 0.0042 + vec3(0.0, -t * 0.21, t * 0.05));
  float cold = smoothstep(190.0, 30.0, distance(position, uCold));
  float bands = smoothstep(0.0, 0.42, field) * (0.65 + 0.35 * snoise(position * 0.03 + vec3(t * 0.4)));
  float blue = clamp(bands * 0.9 + cold * 0.95, 0.0, 1.0);
  vColor = mix(uRed, uBlue, blue);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float s = 0.7 + 0.6 * fract(aSeed * 7.31);
  gl_PointSize = uSize * uPR * s * uScale / -mv.z;
  vAlpha = k * (0.62 + 0.38 * fract(aSeed * 13.7)) * (0.8 + 0.2 * sin(t * 1.7 + aSeed * 40.0));
}`;
const pointsFS = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = dot(c, c);
  if (d > 0.25) discard;
  gl_FragColor = vec4(vColor, vAlpha * smoothstep(0.25, 0.12, d));
}`;

export class Landing {
  constructor(canvas, { scope, onProgress } = {}) {
    this.canvas = canvas;
    this.scopeEl = scope;
    this.onProgress = onProgress;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.setClearColor(0x000000, 0);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.autoClear = false;
    r.localClippingEnabled = true;

    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(20, 1, 50, 20000);
    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);
    this.uniforms = {
      uTime: { value: 0 }, uBuild: { value: this.reduced ? 1 : 0 }, uSize: { value: 3.0 }, uPR: { value: r.getPixelRatio() },
      uScale: { value: 5200 }, uCold: { value: new THREE.Vector3() }, uRed: { value: RED }, uBlue: { value: BLUE },
    };
    this.yaw = -0.5;
    this.spin = this.reduced ? 0 : 0.11; // rad/s
    this.paused = false;
    this.anchor = new THREE.Vector3();
    this.t0 = performance.now();
    this._drag();
    new ResizeObserver(() => this.resize()).observe(canvas);
    document.addEventListener('visibilitychange', () => { this.hidden = document.hidden; });
  }

  _drag() {
    let down = null;
    this.canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, yaw: this.yaw }; this.canvas.setPointerCapture(e.pointerId); this.canvas.classList.add('grab'); });
    this.canvas.addEventListener('pointermove', (e) => { if (down) this.yaw = down.yaw + (e.clientX - down.x) * 0.008; });
    const up = () => { down = null; this.canvas.classList.remove('grab'); };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
  }

  async load(base = './assets/') {
    const loader = new GLTFLoader();
    const map = await fetch(base + 'blobs.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const url = (n) => (typeof map[n] === 'string' && map[n].startsWith('/_blob/') ? map[n] : base + n);
    let done = 0;
    const tick = (x) => { done++; this.onProgress?.(done / 4); return x; };
    const [man, muscles, human, region] = await Promise.all([
      fetch(base + 'manifest.json').then((r) => r.json()).then(tick),
      loader.loadAsync(url('muscles.glb')).then(tick),
      loader.loadAsync(url('human.glb')).then(tick),
      loader.loadAsync(url('stomach-region.glb')).then(tick),
    ]);
    this.man = man;
    const B = man.landmarks.balloon;
    this.uniforms.uCold.value.set(...B.center);

    // ---------------------------------------------------------------- muscle points
    // muscles.glb holds the merged surface and a point cloud sampled on it (glTF POINTS with normals)
    let mg = null, cloud = null;
    muscles.scene.traverse((o) => { if (o.isPoints) cloud = o.geometry; else if (o.isMesh) mg = o.geometry; });
    const pos = cloud.attributes.position.array, nrm = cloud.attributes.normal.array;
    const n = pos.length / 3;
    const from = new Float32Array(n * 3), seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // scattered start: a loose cylinder of dust around the body
      const a = Math.random() * Math.PI * 2, rr = 280 + Math.random() * 520;
      from[i * 3] = Math.cos(a) * rr; from[i * 3 + 1] = pos[i * 3 + 1] + (Math.random() - 0.5) * 500; from[i * 3 + 2] = Math.sin(a) * rr;
      seed[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aNormal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('aFrom', new THREE.BufferAttribute(from, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      vertexShader: pointsVS, fragmentShader: pointsFS, uniforms: this.uniforms, transparent: true, depthWrite: false,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;

    // the muscle surface, depth only: points on the far side of the body are hidden
    this.occluder = new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
    this.occluder.renderOrder = 1;
    // a faint wash on the same surface so the muscle form reads between the points
    this.wash = new THREE.Mesh(mg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uBuild: this.uniforms.uBuild },
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = -mv.xyz; gl_Position = projectionMatrix*mv; }',
      fragmentShader: 'uniform float uBuild; varying vec3 vN; varying vec3 vV; void main(){ float f = 1.0-abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(0.78,0.24,0.2, (0.05 + 0.16*pow(f,2.0)) * clamp(uBuild*1.4-0.4,0.,1.)); }',
    }));
    this.wash.renderOrder = 3;

    // ---------------------------------------------------------------- obese silhouette
    let hm = null;
    human.scene.traverse((o) => { if (o.isMesh) hm = o; });
    this.uOutline = { value: this.reduced ? 1 : 0 };
    const skin = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uFade: this.uOutline },
      vertexShader: `
        #include <common>
        #include <morphtarget_pars_vertex>
        varying vec3 vN; varying vec3 vV;
        void main() {
          #include <beginnormal_vertex>
          #include <morphnormal_vertex>
          #include <begin_vertex>
          #include <morphtarget_vertex>
          vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
          vN = normalize(normalMatrix * objectNormal); vV = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uFade; varying vec3 vN; varying vec3 vV;
        void main() {
          float e = 1.0 - abs(dot(normalize(vN), normalize(vV)));
          float line = smoothstep(0.78, 0.97, e);
          gl_FragColor = vec4(0.06, 0.08, 0.11, (line * 0.75 + 0.02 * e) * uFade);
        }`,
    });
    this.body = new THREE.Mesh(hm.geometry, skin);
    this.body.morphTargetInfluences = [0, 1.45, 0, 0.9];
    this.body.renderOrder = 4;

    // ---------------------------------------------------------------- stomach seen through the body
    const nodes = {};
    region.scene.traverse((o) => { if (o.isMesh) nodes[o.name] = o; });
    this.uStomach = { value: this.reduced ? 1 : 0 };
    this.stomach = new THREE.Mesh(nodes.stomach.geometry, new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      uniforms: { uFade: this.uStomach, uTime: this.uniforms.uTime },
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = -mv.xyz; gl_Position = projectionMatrix*mv; }',
      fragmentShader: `uniform float uFade, uTime; varying vec3 vN; varying vec3 vV;
        void main(){ float f = 1.0-abs(dot(normalize(vN), normalize(vV)));
          vec3 core = vec3(0.93,0.62,0.58); vec3 rim = vec3(0.17,0.42,0.9);
          float pulse = 0.5+0.5*sin(uTime*2.2);
          gl_FragColor = vec4(mix(core, rim, smoothstep(0.35,0.95,f)), (0.55 + 0.4*f + 0.05*pulse) * uFade); }`,
    }));
    this.stomach.renderOrder = 5;
    this.anchor.set(...B.center);

    this.pivot.add(this.occluder, this.points, this.wash, this.body, this.stomach);
    this._buildScope(nodes, man);
    this.resize();
    this.t0 = performance.now();
    this._loop();
  }

  // ---------------------------------------------------------------- inset: catheter and balloon
  _buildScope(nodes, man) {
    const B = man.landmarks.balloon;
    const S = (this.scope = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(30, 1, 5, 3000) });
    S.scene.add(new THREE.HemisphereLight('#ffffff', '#c9c2bb', 1.6));
    const key = new THREE.DirectionalLight('#ffffff', 2.2); key.position.set(-200, 300, 400); S.scene.add(key);
    const c = new THREE.Vector3(...B.center);
    const axis = new THREE.Vector3(...B.axis).normalize();
    // cut plane: keep the half away from the camera so the inside shows
    const view = new THREE.Vector3(0.15, 0.25, 1).normalize();
    const plane = new THREE.Plane(view.clone().negate(), view.dot(c) + 4);
    const wall = (color, side) => new THREE.MeshStandardMaterial({ color, roughness: 0.62, side, clippingPlanes: [plane] });
    for (const name of ['stomach', 'oesophagus']) {
      if (!nodes[name]) continue;
      S.scene.add(new THREE.Mesh(nodes[name].geometry, wall('#e7a79c', THREE.FrontSide)));
      S.scene.add(new THREE.Mesh(nodes[name].geometry, wall('#f0c3b8', THREE.BackSide)));
      // the removed front half as a ghost, so the whole organ still reads
      const ghost = new THREE.Mesh(nodes[name].geometry, new THREE.MeshBasicMaterial({ color: '#c8322b', transparent: true, opacity: 0.07, depthWrite: false }));
      ghost.renderOrder = 3;
      S.scene.add(ghost);
      const edge = new THREE.Mesh(nodes[name].geometry, new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = -mv.xyz; gl_Position = projectionMatrix*mv; }',
        fragmentShader: 'varying vec3 vN; varying vec3 vV; void main(){ float e = 1.0-abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(0.55,0.16,0.14, smoothstep(0.7,0.98,e)*0.6); }',
      }));
      edge.renderOrder = 4;
      S.scene.add(edge);
    }
    // catheter path: down the oesophagus, through the cardia, to the balloon
    const line = man.landmarks.oesophagusCenterline.map((p) => new THREE.Vector3(...p)).filter((p) => p.y < c.y + 170);
    const gej = new THREE.Vector3(...man.landmarks.gej);
    const tip = c.clone().addScaledVector(axis, 26);
    const path = new THREE.CatmullRomCurve3([...line.filter((_, i) => i % 3 === 0), gej, c.clone().addScaledVector(axis, -10), tip], false, 'centripetal');
    S.tube = new THREE.Mesh(new THREE.TubeGeometry(path, 220, 2.1, 10), new THREE.MeshStandardMaterial({ color: '#2a3038', roughness: 0.35, metalness: 0.1 }));
    S.tubeCount = S.tube.geometry.index.count;
    S.scene.add(S.tube);
    S.path = path;
    // balloon and the ice that grows on the wall around it
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    S.balloon = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.MeshPhysicalMaterial({ color: '#f4f6f8', roughness: 0.12, clearcoat: 1, transmission: 0, transparent: true, opacity: 0.8 }));
    S.balloon.position.copy(c); S.balloon.quaternion.copy(q);
    S.ice = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.MeshPhysicalMaterial({ color: '#7fb4ff', roughness: 0.3, transparent: true, opacity: 0, depthWrite: false }));
    S.ice.position.copy(c); S.ice.quaternion.copy(q);
    S.scene.add(S.ice, S.balloon);
    S.semi = { r: 22, a: 17 };
    S.target = c.clone().lerp(new THREE.Vector3(...man.landmarks.pylorus), 0.28);
    S.camera.position.copy(S.target).addScaledVector(view, 420);
    S.camera.lookAt(S.target);
  }

  _scopeFrame(t) {
    // 10 s loop: advance 0-2.6, inflate 2.6-3.8, cool 3.8-8.4, thaw 8.4-10
    const S = this.scope;
    const L = 10, u = this.reduced ? 6.5 : t % L;
    const ease = (x) => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };
    const adv = ease(u / 2.6), inf = ease((u - 2.6) / 1.2), cool = ease((u - 3.8) / 4.6), thaw = ease((u - 8.4) / 1.6);
    S.tube.geometry.setDrawRange(0, Math.max(6, Math.floor((S.tubeCount * adv) / 6) * 6));
    const s = Math.max(0.001, inf * (1 - thaw * 0.9));
    S.balloon.visible = adv > 0.98;
    S.balloon.scale.set(S.semi.r * s, S.semi.a * s, S.semi.r * s);
    const bc = new THREE.Color('#f4f6f8').lerp(new THREE.Color('#9cc5ff'), cool * (1 - thaw));
    S.balloon.material.color.copy(bc);
    const ice = cool * (1 - thaw);
    S.ice.scale.set(S.semi.r * (1 + 0.42 * ice) * s, S.semi.a * (1 + 0.55 * ice) * s, S.semi.r * (1 + 0.42 * ice) * s);
    S.ice.material.opacity = 0.32 * ice;
    const temp = 37 - (37 + 40) * cool + (37 + 40) * cool * thaw;
    const phase = u < 2.6 ? 'Advancing catheter' : u < 3.8 ? 'Inflating balloon' : u < 8.4 ? 'Cooling the fundus' : 'Thawing';
    this.onScope?.({ temp, phase, frozen: ice });
  }

  resize() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // the figure sits right of centre on wide screens, centred on narrow ones
    const shift = w > 900 ? w * 0.13 : 0;
    this.camera.setViewOffset(w, h, -shift, 0, w, h);
    this.camera.updateProjectionMatrix();
    const fit = 1780 / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.dist = Math.max(fit / 0.9, fit / 0.9 / Math.min(1, this.camera.aspect / 0.62));
    this.uniforms.uScale.value = h * 2.6;
  }

  /** Screen position (CSS px, relative to the canvas) of the balloon in the body. */
  anchorScreen() {
    if (!this.man) return null;
    const p = this.anchor.clone().applyMatrix4(this.pivot.matrixWorld).project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this.canvas.clientWidth, y: (-p.y * 0.5 + 0.5) * this.canvas.clientHeight, front: p.z < 1 };
  }

  _loop() {
    let last = performance.now();
    const frame = (now) => {
      requestAnimationFrame(frame);
      if (this.paused || this.hidden) { last = now; return; }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = (now - this.t0) / 1000;
      this.uniforms.uTime.value = t;
      if (!this.reduced) {
        this.uniforms.uBuild.value = Math.min(1, t / 2.4);
        this.uOutline.value = Math.min(1, Math.max(0, (t - 1.4) / 1.0));
        this.uStomach.value = Math.min(1, Math.max(0, (t - 2.0) / 0.8));
        this.yaw += this.spin * dt;
      }
      this.pivot.rotation.y = this.yaw;
      this.camera.position.set(0, -260, this.dist);
      this.camera.lookAt(0, -300, 0);

      const r = this.renderer;
      const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
      r.setScissorTest(false);
      r.setViewport(0, 0, W, H);
      r.clear();
      r.render(this.scene, this.camera);

      const box = this.scopeEl?.getBoundingClientRect();
      const cb = this.canvas.getBoundingClientRect();
      if (box && box.width > 20 && this.scope) {
        this._scopeFrame(t);
        const x = box.left - cb.left, y = cb.bottom - box.bottom;
        this.scope.camera.aspect = box.width / box.height;
        this.scope.camera.updateProjectionMatrix();
        r.setScissorTest(true);
        r.setScissor(x, y, box.width, box.height);
        r.setViewport(x, y, box.width, box.height);
        r.setClearColor(0xfbfbfc, 1);
        r.clear(true, true, false);
        r.setClearColor(0x000000, 0);
        r.render(this.scope.scene, this.scope.camera);
        r.setScissorTest(false);
      }
      this.onFrame?.(t);
    };
    requestAnimationFrame(frame);
  }
}
