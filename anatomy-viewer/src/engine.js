import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { tissue, capMaterial, stencilWriter, shared } from './materials.js';
import { Stomach, STOMACH_BITS } from './stomach.js';
import { Nerves } from './nerves.js';
import { Device, STAGES } from './device.js';
import { XRay, MU } from './xray.js';

// Look and section group for every structure in the asset.
const LOOK = {
  oesophagus: { o: { color: '#c97c6c', color2: '#e1a090', backMucosa: true, veinAmount: 0.45, fibre: [0, 1, 0], fibreAmount: 0.04, roughness: 0.4, clearcoat: 0.9 }, cap: null },
  duodenum: { o: { color: '#d59b82', color2: '#ecc0a8', backMucosa: true, veinAmount: 0.55, roughness: 0.42, clearcoat: 0.85 }, cap: null },
  liver: { o: { color: '#6f2419', color2: '#8c3626', mottle: 0.55, bump: 0.035, bumpFreq: 0.3, veinAmount: 0.12, veinColor: '#4a120d', roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.07, sheen: 0.25 }, cap: 'liver' },
  gallbladder: { o: { color: '#566f2c', color2: '#839a3e', mottle: 0.5, bump: 0.03, veinAmount: 0.3, veinColor: '#3b4a1b', roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.05, backMucosa: true }, cap: null },
  spleen: { o: { color: '#5b1a2b', color2: '#7d2a3c', mottle: 0.45, bump: 0.03, roughness: 0.36, clearcoat: 0.95, clearcoatRoughness: 0.08 }, cap: 'spleen' },
  pancreas: { o: { color: '#d7a36f', color2: '#ebc493', mottle: 0.5, cellBump: 0.55, cellFreq: 0.32, bump: 0.08, veinAmount: 0.25, roughness: 0.55, clearcoat: 0.35 }, cap: 'soft' },
  diaphragm: { o: { color: '#a1402f', color2: '#c87862', mottle: 0.6, fibre: [1, 0, 0], fibreAmount: 0.12, bump: 0.05, roughness: 0.45, clearcoat: 0.7 }, cap: 'soft' },
  kidney_l: { o: { color: '#6d2c22', color2: '#8a4030', bump: 0.03, roughness: 0.35, clearcoat: 0.9 }, cap: 'soft' },
  kidney_r: { o: { color: '#6d2c22', color2: '#8a4030', bump: 0.03, roughness: 0.35, clearcoat: 0.9 }, cap: 'soft' },
  adrenal_l: { o: { color: '#cf8a3d', color2: '#e6ad5c', cellBump: 0.25, cellFreq: 0.5, roughness: 0.5 }, cap: 'soft' },
  adrenal_r: { o: { color: '#cf8a3d', color2: '#e6ad5c', cellBump: 0.25, cellFreq: 0.5, roughness: 0.5 }, cap: 'soft' },
  colon_t: { o: { color: '#d9a693', color2: '#ecc6b5', backMucosa: true, veinAmount: 0.55, roughness: 0.45, clearcoat: 0.8 }, cap: null },
  artery: { o: { color: '#b3241e', color2: '#d4483b', mottle: 0.25, bump: 0.02, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.06, sheen: 0.15 }, cap: null, hollow: true },
  vein: { o: { color: '#3b4279', color2: '#5a62a0', mottle: 0.25, bump: 0.02, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06 }, cap: null, hollow: true },
  nerve: { o: { color: '#efdda8', color2: '#fff3cf', mottle: 0.3, fibre: [0, 1, 0], fibreAmount: 0.02, bump: 0.01, roughness: 0.3, clearcoat: 0.8, sheen: 0.2 }, cap: null, hollow: true },
  skeleton: { o: { color: '#e4d6bb', color2: '#f3ead6', mottle: 0.45, bump: 0.12, bumpFreq: 0.35, roughness: 0.62, clearcoat: 0.1, sheen: 0 }, cap: 'bone' },
};
const CAP_BITS = { liver: 8, spleen: 16, soft: 32, bone: 128 };
const lookFor = (id, kind) => LOOK[id] ?? (kind === 'vessel' ? (id.startsWith('v_') || id === 'ivc' ? LOOK.vein : LOOK.artery) : kind === 'nerve' ? LOOK.nerve : kind === 'bone' ? LOOK.skeleton : LOOK.duodenum);

const HIDDEN_BY_DEFAULT = new Set(['diaphragm', 'skeleton', 'kidney_l', 'kidney_r', 'adrenal_l', 'adrenal_r', 'colon_t']);
const ORDER = ['stomach', 'oesophagus', 'duodenum', 'liver', 'gallbladder', 'spleen', 'pancreas', 'diaphragm', 'colon_t',
  'kidney_l', 'kidney_r', 'adrenal_l', 'adrenal_r', 'aorta', 'ivc', 'coeliac', 'a_gastric_l', 'a_gastric_r', 'a_gastroepiploic_l',
  'a_gastroepiploic_r', 'a_hepatic', 'a_splenic', 'v_splenic', 'v_gastric_l', 'v_portal', 'vagus_l', 'vagus_r', 'skeleton'];

export const VIEWS = ['anatomy', 'xray', 'cutaway', 'inside'];

export class Engine {
  constructor(container) {
    this.container = container;
    this.listeners = new Set();
    this.view = 'anatomy';
    this.structures = new Map();
    this.selected = null;
    this.section = { plane: 'coronal', fraction: 0.5, flip: false };
    this.xraySettings = { contrast: 'barium', thorax: true, bones: true };
    this.display = { serosalNerves: true, plexus: false, seeThrough: false, labels: true };
    this.cool = { active: false, t: 0, maxDepth: 2.5, tau: 35, speed: 6, thaw: 0, frost: 0 };
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const r = new THREE.WebGLRenderer({ antialias: true, stencil: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.localClippingEnabled = true;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.setClearColor(0x000000, 0);
    container.appendChild(r.domElement);
    this.renderer = r;

    this.scene = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 4000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.addEventListener('start', () => { this.tween = null; });

    // lighting: warm key, cool rim, soft fill; an endoscope spot follows the camera inside
    this.lights = new THREE.Group();
    const key = new THREE.DirectionalLight('#fff1e0', 2.2); key.position.set(-180, 260, 320);
    const rim = new THREE.DirectionalLight('#cfe3ff', 1.3); rim.position.set(260, 120, -300);
    const fill = new THREE.HemisphereLight('#fff6ee', '#3a2420', 0.55);
    this.lights.add(key, rim, fill);
    this.scene.add(this.lights);
    this.scope = new THREE.SpotLight('#fff4e6', 1500, 320, 0.95, 0.6, 2);
    this.scope.visible = false;
    this.scopeFill = new THREE.PointLight('#ffd9c8', 160, 160, 2);
    this.scopeFill.visible = false;
    this.camera.add(this.scope, this.scope.target, this.scopeFill);
    this.scope.position.set(4, -3, 0);
    this.scope.target.position.set(0, 0, -50);
    this.scene.add(this.camera);

    this.plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1e6);
    this.planes = [this.plane];
    this.capGroup = new THREE.Group();
    this.scene.add(this.capGroup);

    this.xray = new XRay(r);
    this.raycaster = new THREE.Raycaster();
    this.pointer = { down: null };
    this._bindPointer();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    // inside view post: barrel distortion + scope vignette
    this.insideRT = new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType });
    this.insideRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this.post = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: this.insideRT.texture }, uAspect: { value: 1 }, uTime: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy,0.,1.); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform float uAspect, uTime; varying vec2 vUv;
        float rnd(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + uTime) * 43758.5453); }
        void main(){
          vec2 c = vUv - 0.5; c.x *= uAspect;
          float r2 = dot(c, c);
          vec2 d = c * (1.0 - 0.22 * r2);
          d.x /= uAspect;
          vec2 uv = d + 0.5;
          vec3 col;
          col.r = texture2D(tDiffuse, 0.5 + (uv - 0.5) * 1.004).r;
          col.g = texture2D(tDiffuse, uv).g;
          col.b = texture2D(tDiffuse, 0.5 + (uv - 0.5) * 0.996).b;
          float rr = length(c) / 0.5;
          float mask = 1.0 - smoothstep(0.92, 1.0, rr / max(uAspect, 1.0) * 1.0);
          col *= mix(0.15, 1.0, 1.0 - smoothstep(0.55, 1.05, rr / max(uAspect,1.0)));
          col += (rnd(vUv * 513.0) - 0.5) * 0.02;
          col *= 1.15;
          col = clamp((col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14), 0.0, 1.0); // ACES fit
          col = pow(max(col, 0.0), vec3(1.0 / 2.2));
          gl_FragColor = vec4(col * mask, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    }));
    this.postScene = new THREE.Scene();
    this.postScene.add(this.post);
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.inside = { yaw: 0, pitch: 0, pos: new THREE.Vector3() };
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, data) { for (const fn of this.listeners) fn(type, data); }

  async load(base = './assets/') {
    this.emit('loading', true);
    const [manifest, gltf, ctx] = await Promise.all([
      fetch(base + 'manifest.json').then((r) => { if (!r.ok) throw new Error('manifest'); return r.json(); }),
      new GLTFLoader().loadAsync(base + 'stomach-region.glb'),
      new GLTFLoader().loadAsync(base + 'xray-context.glb').catch(() => null),
    ]);
    this.manifest = manifest;
    const byId = Object.fromEntries(manifest.structures.map((s) => [s.id, s]));
    const nodes = {};
    gltf.scene.traverse((o) => { if (o.isMesh) nodes[o.name] = o; });

    // stomach
    this.stomach = new Stomach(nodes.stomach, this.planes);
    this.scene.add(this.stomach.group);
    this._register('stomach', byId.stomach, [this.stomach.outer, this.stomach.inner, this.stomach.rim], this.stomach.writers);

    // other structures
    for (const id of ORDER) {
      if (id === 'stomach' || !nodes[id]) continue;
      const info = byId[id];
      const look = lookFor(id, info.kind);
      const mat = tissue({ ...look.o, clippingPlanes: this.planes, side: look.o.backMucosa || look.hollow ? THREE.DoubleSide : THREE.FrontSide, freeze: id === 'oesophagus' });
      const geo = nodes[id].geometry;
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = id;
      mesh.userData.structure = id;
      mesh.renderOrder = 3;
      this.scene.add(mesh);
      const writers = [];
      if (look.cap) {
        const w = new THREE.Mesh(geo, stencilWriter(CAP_BITS[look.cap], this.planes));
        w.renderOrder = 1;
        w.visible = false;
        this.scene.add(w);
        writers.push(w);
      }
      this._register(id, info, [mesh], writers);
    }

    // caps for every section group
    const caps = [['muscle', STOMACH_BITS.muscle], ['submucosa', STOMACH_BITS.submucosa], ['mucosa', STOMACH_BITS.mucosa],
      ...Object.entries(CAP_BITS)];
    for (const [kind, bit] of caps) {
      const cap = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), capMaterial(kind, bit));
      cap.renderOrder = 2;
      cap.frustumCulled = false;
      this.capGroup.add(cap);
    }
    this.capGroup.visible = false;

    // illustrative nerve fibres + device
    this.nerves = new Nerves(manifest.nerves, this.stomach, this.planes);
    this.scene.add(this.nerves.group);
    this.device = new Device(manifest.landmarks, this.stomach);
    this.device.cryoMat.clippingPlanes = this.planes;   // section the balloons with the wall
    this.device.anchorMat.clippingPlanes = this.planes;
    this.scene.add(this.device.group);
    this.device.onChange((s) => {
      if (s.stage !== 'deployed' && !s.playing) this.stopCooling(true);
      if (s.stage === 'deployed' && !s.playing) this.sectionThroughBalloon();
      this.emit('device', s);
    });

    this._buildXray(ctx);
    this.center = this.stomach.box.getCenter(new THREE.Vector3());
    this._applyVisibility();
    this.setView('anatomy', { instant: true });
    this.resize();
    this.emit('loading', false);
    this.emit('structures', this.listStructures());
    this._loop();
  }

  _register(id, info, meshes, writers) {
    this.structures.set(id, {
      id, label: info?.label ?? id, kind: info?.kind ?? 'organ', source: info?.source ?? '',
      meshes, writers, visible: !HIDDEN_BY_DEFAULT.has(id), opacity: 1,
    });
  }

  _buildXray(ctx) {
    const X = this.xray;
    // body envelope from the rib cage
    const sk = this.structures.get('skeleton').meshes[0];
    const bb = new THREE.Box3().setFromObject(sk);
    const c = bb.getCenter(new THREE.Vector3()), s = bb.getSize(new THREE.Vector3());
    const body = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 48));
    body.scale.set(s.x / 2 + 22, 520, s.z / 2 + 26);
    body.position.set(c.x, c.y, c.z + 6);
    X.add(body, MU.body, { follow: false });
    X.add(sk, MU.bone, { follow: false });
    this.xBones = X.links[X.links.length - 1];
    if (ctx) {
      ctx.scene.traverse((o) => {
        if (!o.isMesh) return;
        const l = X.add(o, o.name === 'lungs' ? MU.lung : MU.bone, { follow: false });
        l.thorax = true;
      });
    }
    for (const [id, st] of this.structures) {
      if (id === 'skeleton' || id === 'stomach' || st.kind === 'nerve') continue;
      X.add(st.meshes[0], id === 'liver' ? MU.liver : st.kind === 'vessel' ? MU.soft * 2 : MU.soft);
    }
    const lumen = new THREE.Mesh(this.stomach.lumenGeo);
    this.xLumen = X.add(lumen, MU.barium, { follow: false });
    const d = this.device;
    X.add(d.shaft, MU.shaft);
    X.add(d.tipMesh, MU.marker);
    d.bands.forEach((b) => X.add(b, MU.marker));
    this.xCryo = X.add(d.cryo, MU.air - MU.barium);
    this.xAnchor = X.add(d.anchor, MU.air - MU.barium);
  }

  setXray(opts) {
    Object.assign(this.xraySettings, opts);
    const lumenMu = this.xraySettings.contrast === 'barium' ? MU.barium : this.xraySettings.contrast === 'air' ? MU.air : 0;
    this.xLumen.drr.material.uniforms.uDensity.value = lumenMu * this.stomach.lumenSign();
    this.xCryo.drr.material.uniforms.uDensity.value = MU.air - lumenMu;
    this.xAnchor.drr.material.uniforms.uDensity.value = MU.air - lumenMu;
    for (const l of this.xray.links) if (l.thorax) l.drr.visible = this.xraySettings.thorax;
    this.xBones.drr.visible = this.xraySettings.bones;
  }

  listStructures() {
    return [...this.structures.values()].map(({ id, label, kind, visible, opacity, source }) => ({ id, label, kind, visible, opacity, source }));
  }

  // ------------------------------------------------------------ anatomy layers
  setVisible(id, visible) { const s = this.structures.get(id); if (!s) return; s.visible = visible; this._applyVisibility(); this.emit('structures', this.listStructures()); }
  setOpacity(id, opacity) { const s = this.structures.get(id); if (!s) return; s.opacity = opacity; this._applyVisibility(); this.emit('structures', this.listStructures()); }
  isolate(id) {
    this._beforeIsolate ??= new Map([...this.structures].map(([k, s]) => [k, s.visible]));
    for (const [k, s] of this.structures) s.visible = k === id;
    this._applyVisibility(); this.emit('structures', this.listStructures());
  }
  restore() {
    if (!this._beforeIsolate) return;
    for (const [k, v] of this._beforeIsolate) this.structures.get(k).visible = v;
    this._beforeIsolate = null;
    this._applyVisibility(); this.emit('structures', this.listStructures());
  }
  get isolated() { return !!this._beforeIsolate; }

  setDisplay(opts) { Object.assign(this.display, opts); this._applyVisibility(); }

  _applyVisibility() {
    const v = this.view;
    const cut = v === 'cutaway';
    for (const [id, s] of this.structures) {
      const show = s.visible && (v !== 'inside' || id === 'stomach' || id === 'oesophagus' || id === 'duodenum');
      for (const m of s.meshes) {
        if (id === 'stomach') continue;
        m.visible = show;
        const op = s.opacity;
        m.material.transparent = op < 0.999;
        m.material.opacity = op;
        m.material.depthWrite = op >= 0.999;
      }
      for (const w of s.writers) w.visible = cut && s.visible && s.opacity > 0.5;
    }
    const st = this.structures.get('stomach');
    if (this.stomach) {
      this.stomach.setMode(v, { seeThrough: this.display.seeThrough && v === 'anatomy' });
      this.stomach.group.visible = st.visible;
      if (st.opacity < 0.999 && v === 'anatomy') {
        this.stomach.serosaMat.transparent = true; this.stomach.serosaMat.opacity = Math.min(this.stomach.serosaMat.opacity, st.opacity);
        this.stomach.serosaMat.depthWrite = false;
      }
      for (const w of this.stomach.writers) w.visible = cut && st.visible;
    }
    if (this.nerves) {
      const showN = v !== 'inside' && v !== 'xray';
      this.nerves.setLayers({ serosa: showN && this.display.serosalNerves, myenteric: showN && (this.display.plexus || (this.display.seeThrough && v === 'anatomy')) });
      this.nerves.group.visible = st.visible;
    }
    this.capGroup.visible = cut;
  }

  // ------------------------------------------------------------ views & cameras
  setView(view, { instant = false } = {}) {
    if (!VIEWS.includes(view)) return;
    const prev = this.view;
    if (prev !== 'inside' && view === 'inside') this._outsidePose = { p: this.camera.position.clone(), t: this.controls.target.clone() };
    this.view = view;
    const inside = view === 'inside';
    this.controls.enabled = !inside;
    this.lights.visible = !inside;
    this.scope.visible = this.scopeFill.visible = inside;
    this.scene.environmentIntensity = inside ? 0.06 : 0.55;
    this.camera.fov = inside ? 88 : view === 'xray' ? 28 : 32;
    this.camera.near = inside ? 0.4 : 2;
    this.camera.far = inside ? 170 : 4000;
    this.camera.updateProjectionMatrix();
    this._updatePlane();
    this._applyVisibility();
    if (inside) this.insidePreset('cardia', { instant });
    else if (prev === 'inside' && this._outsidePose && view !== 'xray') this._tweenTo(this._outsidePose.p, this._outsidePose.t, instant);
    else this.resetView(instant);
    this.emit('view', view);
  }

  resetView(instant = false) {
    if (this.view === 'inside') return this.insidePreset('cardia', { instant });
    const c = this.center.clone();
    const presets = {
      anatomy: { dir: new THREE.Vector3(0.95, 0.32, 0.7), dist: 520, t: c.clone().add(new THREE.Vector3(-14, -8, 0)) },
      xray: { dir: new THREE.Vector3(0, 0, 1), dist: 640, t: c.clone().add(new THREE.Vector3(-20, 25, 0)) },
      cutaway: { dir: new THREE.Vector3(0.1, 0.16, 1), dist: 430, t: c.clone().add(new THREE.Vector3(-10, 0, 0)) },
    };
    const p = presets[this.view];
    this._tweenTo(p.t.clone().addScaledVector(p.dir.normalize(), p.dist), p.t, instant);
  }

  _tweenTo(pos, target, instant) {
    if (instant || this.reducedMotion) {
      this.camera.position.copy(pos); this.controls.target.copy(target); this.controls.update(); this.tween = null; return;
    }
    this.tween = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos.clone(), t1: target.clone(), start: performance.now(), dur: 1000 };
  }

  focus(id) {
    const s = this.structures.get(id);
    if (!s || this.view === 'inside') return;
    const box = new THREE.Box3();
    for (const m of s.meshes) if (m.geometry) box.expandByObject(m);
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this._tweenTo(c.clone().addScaledVector(dir, Math.max(80, r * 2.6)), c, false);
  }

  insidePreset(name, { instant = false } = {}) {
    const st = this.stomach;
    const cl = st.centerline;
    const at = (f) => cl[Math.min(cl.length - 1, Math.max(0, Math.round(f * (cl.length - 1))))].clone();
    const gej = this.device.gej.clone().addScaledVector(this.device.inward, 4);
    let pos; let look;
    if (name === 'cardia') { pos = at(0.5); look = st.fundusCenter.clone().lerp(gej, 0.55); }
    else if (name === 'fundus') { pos = at(0.32); look = st.fundusCenter.clone(); }
    else { pos = at(0.52); look = new THREE.Vector3(...this.manifest.landmarks.pylorus); }
    const d = this.device;
    if (d.state.cryo > 0.3) {
      const B = d.balloon;
      const inBalloon = (p, m) => {
        const q = p.clone().sub(B.center).applyMatrix3(B.invR);
        return Math.hypot(q.x / (B.axes.x + m), q.y / (B.axes.y + m), q.z / (B.axes.z + m)) < 1;
      };
      if (name !== 'antrum') {
        const patch = this.stomach.contactPatch(B.center, B.invR, B.axes);
        look = patch ? patch.point.clone().lerp(B.center, 0.25) : B.center.clone();
        // nearest centreline station that clears the balloon by 10 mm
        const ok = cl.filter((p) => !inBalloon(p, 10));
        ok.sort((a, b2) => a.distanceTo(look) - b2.distanceTo(look));
        if (ok.length) pos = ok[Math.min(ok.length - 1, name === 'fundus' ? 0 : 2)].clone();
      }
    }
    const dir = look.clone().sub(pos).normalize();
    this.inside.pos.copy(pos);
    this.inside.yaw = Math.atan2(dir.x, dir.z);
    this.inside.pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    this.inside.target = { pos: pos.clone(), yaw: this.inside.yaw, pitch: this.inside.pitch };
    if (instant || this.reducedMotion) this._applyInside();
    else this.inside.anim = { from: { pos: this.camera.position.clone(), q: this.camera.quaternion.clone() }, start: performance.now(), dur: 900 };
    this.emit('inside', name);
  }

  _insideDir() {
    const { yaw, pitch } = this.inside;
    return new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
  }
  _applyInside() {
    this.camera.position.copy(this.inside.pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.inside.pos.clone().add(this._insideDir()));
  }
  _moveInside(dist) {
    const dir = this._insideDir();
    this.raycaster.set(this.inside.pos, dir.clone().multiplyScalar(Math.sign(dist) || 1));
    this.raycaster.far = Math.abs(dist) + 6;
    const hit = this.raycaster.intersectObject(this.stomach.inner, false)[0];
    this.raycaster.far = Infinity;
    const allowed = hit ? Math.max(0, hit.distance - 6) : Math.abs(dist);
    this.inside.pos.addScaledVector(dir, Math.sign(dist) * Math.min(Math.abs(dist), allowed));
    this._applyInside();
  }

  // ------------------------------------------------------------ section plane
  setSection(opts) { Object.assign(this.section, opts); this._updatePlane(); this.emit('section', this.section); }
  _updatePlane() {
    const on = this.view === 'cutaway';
    if (!this.stomach) return;
    const box = this.stomach.box;
    const { plane, fraction, flip } = this.section;
    const ax = plane === 'coronal' ? 'z' : plane === 'sagittal' ? 'x' : 'y';
    const n = new THREE.Vector3(); n[ax] = -1;
    if (flip) n.negate();
    const v = THREE.MathUtils.lerp(box.min[ax], box.max[ax], fraction);
    const pt = new THREE.Vector3(); pt[ax] = v;
    this.plane.setFromNormalAndCoplanarPoint(n, pt);
    if (!on) this.plane.constant = 1e6;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    const c = this.center ?? box.getCenter(new THREE.Vector3());
    const onPlane = this.plane.projectPoint(c, new THREE.Vector3());
    for (const cap of this.capGroup.children) { cap.position.copy(onPlane); cap.quaternion.copy(q); }
  }

  // ------------------------------------------------------------ device & cooling
  deviceTo(stage) {
    this.device.goTo(stage, { reducedMotion: this.reducedMotion });
    if (this.view === 'anatomy' && stage !== 'withdrawn') this.setView('cutaway');
  }
  // Section through the balloon centre, oriented so the plane also cuts the wall-contact patch
  // (that is where the ice ball forms).
  sectionThroughBalloon() {
    const b = this.stomach.box, B = this.device.balloon;
    const patch = this.stomach.contactPatch(B.center, B.invR, B.axes);
    const dir = patch ? patch.point.clone().sub(B.center).normalize() : new THREE.Vector3(0, 1, 0);
    const opts = [['coronal', 'z'], ['sagittal', 'x'], ['axial', 'y']];
    // the plane normal should be as perpendicular as possible to the contact direction (coronal preferred)
    const [plane, ax] = opts.reduce((best, o) => (Math.abs(dir[o[1]]) + (o[0] === 'coronal' ? -0.15 : 0) < Math.abs(dir[best[1]]) + (best[0] === 'coronal' ? -0.15 : 0) ? o : best));
    const mid = patch ? B.center.clone().lerp(patch.point, 0.5) : B.center;
    const fraction = THREE.MathUtils.clamp((mid[ax] - b.min[ax]) / (b.max[ax] - b.min[ax]), 0.02, 0.98);
    this.contactPoint = patch?.point ?? null;
    this.setSection({ plane, fraction: Math.round(fraction * 100) / 100, flip: false });
  }
  startCooling() {
    if (this.device.stage !== 'deployed' || this.device.playing) return false;
    this.cool.active = true;
    this.cool.thaw = 0;
    shared.uCooling.value = 1;
    this.emit('cooling', this.coolingState());
    return true;
  }
  stopCooling(silent = false) {
    if (!this.cool.active && !silent) return;
    const was = this.cool.active;
    this.cool.active = false;
    if (was) this.cool.thaw = 1;
    this.emit('cooling', this.coolingState());
  }
  resetLesion() {
    this.stopCooling(true);
    this.cool.t = 0; this.cool.frost = 0; this.cool.thaw = 0;
    shared.uFreezeDepth.value = 0; shared.uLesionDepth.value = 0; shared.uCooling.value = 0;
    this.device.uFrost.value = 0;
    this.device.apply();
    this.emit('cooling', this.coolingState());
  }
  setCooling(opts) { Object.assign(this.cool, opts); this.emit('cooling', this.coolingState()); }
  coolingState() {
    const st = this.nerves ? this.nerves.stats() : null;
    return { active: this.cool.active, t: this.cool.t, depth: shared.uFreezeDepth.value, lesion: shared.uLesionDepth.value,
      maxDepth: this.cool.maxDepth, speed: this.cool.speed, nerves: st };
  }

  _stepCooling(dt) {
    const c = this.cool;
    if (c.active) {
      c.t += dt * c.speed;
      const D = c.maxDepth * (1 - Math.exp(-c.t / c.tau));
      shared.uFreezeDepth.value = D;
      shared.uLesionDepth.value = Math.max(shared.uLesionDepth.value, D);
      c.frost = Math.min(1, c.frost + dt * c.speed / 25);
      shared.uCooling.value = 1;
    } else if (c.thaw > 0) {
      c.thaw = Math.max(0, c.thaw - dt / 3.5);
      shared.uFreezeDepth.value *= Math.pow(0.25, dt);
      c.frost = Math.max(0, c.frost - dt / 3);
      if (c.thaw === 0) { shared.uFreezeDepth.value = 0; shared.uCooling.value = 0; c.t = 0; }
    } else return false;
    this.device.uFrost.value = c.frost;
    return true;
  }

  // ------------------------------------------------------------ picking
  _bindPointer() {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => {
      this.pointer.down = { x: e.clientX, y: e.clientY, yaw: this.inside.yaw, pitch: this.inside.pitch };
      if (this.view === 'inside') el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      const d = this.pointer.down;
      if (this.view === 'inside' && d) {
        this.inside.yaw = d.yaw - (e.clientX - d.x) * 0.004;
        this.inside.pitch = THREE.MathUtils.clamp(d.pitch + (e.clientY - d.y) * 0.004, -1.45, 1.45);
        this.inside.anim = null;
        this._applyInside();
      } else if (!d) this._hover(e);
    });
    el.addEventListener('pointerup', (e) => {
      const d = this.pointer.down;
      this.pointer.down = null;
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) this._pick(e);
    });
    el.addEventListener('wheel', (e) => {
      if (this.view !== 'inside') return;
      e.preventDefault();
      this._moveInside(-e.deltaY * 0.06);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (this.view !== 'inside' || e.target.closest('input,select,textarea')) return;
      if (e.key === 'w' || e.key === 'ArrowUp') this._moveInside(4);
      if (e.key === 's' || e.key === 'ArrowDown') this._moveInside(-4);
    });
  }

  _cast(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const objs = [];
    this.scene.traverseVisible((o) => { if (o.isMesh && o.userData.structure && o.renderOrder >= 3) objs.push(o); });
    if (this.view !== 'xray') for (const o of this.device.group.children) if (o.visible) objs.push(o);
    const hits = this.raycaster.intersectObjects(objs, false);
    return hits.find((h) => this.view !== 'cutaway' || this.plane.distanceToPoint(h.point) >= 0) ?? null;
  }
  _hover(e) {
    if (this.view === 'xray') return;
    const h = this._cast(e);
    this.emit('hover', h ? { id: h.object.userData.structure, label: this._labelOf(h.object.userData.structure), x: e.clientX, y: e.clientY } : null);
  }
  _pick(e) {
    if (this.view === 'xray') return;
    const h = this._cast(e);
    this.select(h ? h.object.userData.structure : null, h?.point);
  }
  _labelOf(id) {
    if (id === 'device') return 'Cryocatheter (illustrative)';
    if (id === 'nerves') return 'Gastric nerve fibres (illustrative)';
    return this.structures.get(id)?.label ?? id;
  }
  select(id, point) {
    if (this.selected && this.structures.has(this.selected)) {
      for (const m of this.structures.get(this.selected).meshes) { m.material.emissive?.set(0x000000); }
    }
    this.selected = id;
    this.selPoint = point?.clone() ?? null;
    if (id && this.structures.has(id)) {
      for (const m of this.structures.get(id).meshes) m.material.emissive?.set('#2a1a10');
      if (!this.selPoint) {
        const box = new THREE.Box3().setFromObject(this.structures.get(id).meshes[0]);
        this.selPoint = box.getCenter(new THREE.Vector3());
      }
    }
    this.emit('select', id ? { id, label: this._labelOf(id), source: this.structures.get(id)?.source ?? '' } : null);
  }
  labelScreen() {
    if (!this.selected || !this.selPoint) return null;
    const p = this.selPoint.clone().project(this.camera);
    if (p.z > 1) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height, text: this._labelOf(this.selected) };
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    this.xray.setSize(Math.round(w * pr), Math.round(h * pr));
    this.insideRT.setSize(Math.round(w * pr), Math.round(h * pr));
    this.post.material.uniforms.uAspect.value = w / h;
  }

  // ------------------------------------------------------------ frame loop
  _loop() {
    let last = performance.now();
    let lastContact = '';
    const tick = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      shared.uTime.value = now / 1000;
      if (this.tween) {
        const t = THREE.MathUtils.clamp((now - this.tween.start) / this.tween.dur, 0, 1);
        const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        this.camera.position.lerpVectors(this.tween.p0, this.tween.p1, k);
        this.controls.target.lerpVectors(this.tween.t0, this.tween.t1, k);
        if (t >= 1) this.tween = null;
      }
      if (this.view === 'inside' && this.inside.anim) {
        const a = this.inside.anim;
        const t = THREE.MathUtils.clamp((now - a.start) / a.dur, 0, 1);
        const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        this._applyInside();
        const qT = this.camera.quaternion.clone();
        this.camera.position.lerpVectors(a.from.pos, this.inside.pos, k);
        this.camera.quaternion.slerpQuaternions(a.from.q, qT, k);
        if (t >= 1) this.inside.anim = null;
      }
      if (this.view !== 'inside') this.controls.update();
      const moved = this.device.update(now);
      const c = this.device.contact();
      const key = c ? `${c.c.x.toFixed(2)},${c.c.y.toFixed(2)},${c.c.z.toFixed(2)},${c.axes.x.toFixed(2)},${c.axes.y.toFixed(2)}` : 'none';
      if (key !== lastContact) {
        this.stomach.deform(c);
        this.nerves.followWall();
        lastContact = key;
      }
      if (this._stepCooling(dt) || moved) {
        this._coolEmit = (this._coolEmit ?? 0) + dt;
        if (this._coolEmit > 0.15) { this._coolEmit = 0; this.emit('cooling', this.coolingState()); }
      }
      this.render(now);
      this.emit('frame');
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  render(now = performance.now()) {
    const r = this.renderer;
    if (this.view === 'xray') {
      this.xray.render(this.camera, now / 1000);
    } else if (this.view === 'inside') {
      r.setRenderTarget(this.insideRT);
      r.setClearColor(0x050202, 1);
      r.toneMapping = THREE.NoToneMapping;
      r.clear();
      r.render(this.scene, this.camera);
      r.setRenderTarget(null);
      r.setClearColor(0x000000, 0);
      this.post.material.uniforms.uTime.value = (now / 1000) % 100;
      r.render(this.postScene, this.postCam);
      r.toneMapping = THREE.ACESFilmicToneMapping;
    } else {
      r.render(this.scene, this.camera);
    }
  }

  snapshot() {
    this.render();
    return this.renderer.domElement.toDataURL('image/png');
  }
}

export { STAGES };
