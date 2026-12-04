import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

THREE.Cache.enabled = true; // the workspace loads the same files

const ORGANS = {
  stomach: '#e59a86', liver: '#8a3a2d', spleen: '#7a2c42', pancreas: '#e3b27c', oesophagus: '#d9907f', duodenum: '#e4a790',
  gallbladder: '#6f8b3a', aorta: '#c4453b', ivc: '#4f5aa0', skeleton: '#d9d4c8', kidney_l: '#8a3d2e', kidney_r: '#8a3d2e',
};

/**
 * Home figure: the patient's body drawn as a clean outline only (fully transparent inside), with the
 * atlas organs shown clearly within it. The outline follows sex and BMI through morph targets.
 */
export class Home {
  constructor(canvas) {
    this.canvas = canvas;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.setClearColor(0x000000, 0);
    this.renderer = r;
    this.scene = new THREE.Scene();
    this.scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.8;
    const key = new THREE.DirectionalLight('#ffffff', 2.0); key.position.set(-500, 900, 900);
    const fill = new THREE.DirectionalLight('#ffffff', 0.8); fill.position.set(600, 200, -700);
    this.scene.add(key, fill, new THREE.HemisphereLight('#ffffff', '#e8e8ea', 0.7));
    this.camera = new THREE.PerspectiveCamera(24, 1, 10, 9000);
    this.pivot = new THREE.Group();
    this.scene.add(this.pivot);
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.yaw = -0.35; this.yawGoal = -0.35;
    this.morph = [0, 1.25, 0, 0.78];
    this.morphGoal = [...this.morph];
    this.t0 = performance.now();
    this._drag();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
  }

  _drag() {
    let down = null;
    this.canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, yaw: this.yawGoal }; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('pointermove', (e) => { if (down) this.yawGoal = down.yaw + (e.clientX - down.x) * 0.008; });
    this.canvas.addEventListener('pointerup', () => { down = null; });
  }

  async load(base = './assets/') {
    const loader = new GLTFLoader();
    const map = await fetch(base + 'blobs.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const url = (n) => (typeof map[n] === 'string' && map[n].startsWith('/_blob/') ? map[n] : base + n);
    const human = await loader.loadAsync(url('human.glb'));
    let mesh = null;
    human.scene.traverse((o) => { if (o.isMesh) mesh = o; });
    // outline-only skin: transparent body, a thin silhouette line where the surface turns away
    this.skin = new THREE.MeshStandardMaterial({ color: '#000000', transparent: true, depthWrite: false });
    this.uFade = { value: 0 };
    this.skin.onBeforeCompile = (sh) => {
      sh.uniforms.uFade = this.uFade;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uFade;')
        .replace('#include <opaque_fragment>', `
          float edge = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition)));
          float line = smoothstep(0.72, 0.96, edge);
          float wash = 0.035 * smoothstep(0.2, 0.9, edge);
          gl_FragColor = vec4(vec3(0.07, 0.09, 0.12), (line * 0.55 + wash) * uFade);`);
    };
    this.body = new THREE.Mesh(mesh.geometry, this.skin);
    this.body.morphTargetInfluences = [...this.morph];
    this.body.renderOrder = 10;
    this.pivot.add(this.body);
    this.resize();
    this._loop();

    const [region, man] = await Promise.all([loader.loadAsync(url('stomach-region.glb')), fetch(base + 'manifest.json').then((r) => r.json())]);
    this.organs = [];
    region.scene.traverse((o) => {
      if (!o.isMesh || !ORGANS[o.name]) return;
      const m = new THREE.MeshPhysicalMaterial({ color: ORGANS[o.name], roughness: 0.42, clearcoat: 0.8, clearcoatRoughness: 0.2, transparent: true, opacity: 0 });
      const om = new THREE.Mesh(o.geometry, m);
      om.userData.alpha = o.name === 'skeleton' ? 0.5 : 1;
      this.organs.push(om);
      this.pivot.add(om);
    });
    const B = man.landmarks.balloon;
    this.balloon = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), new THREE.MeshPhysicalMaterial({
      color: '#9cc8f5', roughness: 0.15, clearcoat: 1, transparent: true, opacity: 0 }));
    this.balloon.scale.set(19, 22, 19);
    this.balloon.position.set(...B.center);
    this.balloon.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...B.axis));
    this.balloon.userData.alpha = 0.85;
    this.organs.push(this.balloon);
    this.pivot.add(this.balloon);
    this.fundus = new THREE.Vector3(...B.center);
    this.organsT0 = performance.now();
  }

  resize() {
    const el = this.canvas.parentElement;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setPatient({ sex = 'male', bmi = 40 } = {}) {
    const h = THREE.MathUtils.clamp((bmi - 22) / 23, 0, 1);
    const f = sex === 'female' ? 1 : 0;
    this.morphGoal = [f, 1.6 * h * (1 - f), 1.6 * h * f, h];
  }

  dive() {
    return new Promise((res) => {
      if (this.reduced || !this.fundus) { res(); return; }
      this.diving = { t0: performance.now(), res };
    });
  }
  reset() { this.diving = null; }

  /** Fundus callout position relative to the canvas. */
  calloutScreen() {
    if (!this.fundus || this.diving) return null;
    const p = this.fundus.clone().applyMatrix4(this.pivot.matrixWorld).project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this.canvas.clientWidth, y: (-p.y * 0.5 + 0.5) * this.canvas.clientHeight };
  }

  _loop() {
    const tick = (now) => {
      requestAnimationFrame(tick);
      if (this.paused) return;
      const t = (now - this.t0) / 1000;
      const k = (x) => 1 - Math.pow(1 - Math.min(Math.max(x, 0), 1), 3);
      this.uFade.value = this.reduced ? 1 : k(t / 1.2);
      if (this.organs) {
        const oa = this.reduced ? 1 : k((now - this.organsT0) / 800);
        this.organsShown = oa;
        for (const o of this.organs) {
          const a = oa * o.userData.alpha;
          o.material.opacity = a;
          o.material.transparent = a < 0.999;
          o.material.depthWrite = a >= 0.999;
        }
      }
      for (let i = 0; i < 4; i++) this.morph[i] += (this.morphGoal[i] - this.morph[i]) * (this.reduced ? 1 : 0.08);
      this.body.morphTargetInfluences.splice(0, 4, ...this.morph);
      this.yaw += (this.yawGoal - this.yaw) * 0.1;
      this.pivot.rotation.y = this.yaw;
      const target = new THREE.Vector3(0, -110, 0);
      const pos = new THREE.Vector3(0, -90, 3050);
      if (this.diving) {
        const d = Math.min(1, (now - this.diving.t0) / 1100);
        const e = d * d * (3 - 2 * d);
        const goal = this.fundus.clone().applyMatrix4(this.pivot.matrixWorld);
        this.camera.position.lerpVectors(pos, goal.clone().add(new THREE.Vector3(0, 30, 420)), e);
        this.camera.lookAt(target.clone().lerp(goal, e));
        if (d >= 1 && this.diving.res) { const r = this.diving.res; this.diving.res = null; r(); }
      } else {
        this.camera.position.copy(pos);
        this.camera.lookAt(target);
      }
      this.renderer.render(this.scene, this.camera);
      this.onFrame?.();
    };
    requestAnimationFrame(tick);
  }
}
