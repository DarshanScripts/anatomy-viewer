import * as THREE from 'three';
import { RadiusField, tref, latFactor } from './thermal.js';
import { shared } from './materials.js';

export const STAGES = ['withdrawn', 'inserted', 'anchorInflated', 'seated', 'deployed'];
export const STAGE_LABEL = {
  withdrawn: 'Withdrawn', inserted: 'Inserted', anchorInflated: 'Anchor', seated: 'Seated', deployed: 'Deployed',
};
const DURATION = { inserted: 1600, anchorInflated: 950, seated: 850, deployed: 1500 };
const HOLD = { anchorInflated: 350, seated: 350 };
const SHAFT_R = 1.9;
const SEAT_PULLBACK = 6;
const ease = (x) => { const t = Math.min(1, Math.max(0, x)); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Illustrative dual-balloon cryocatheter. One arc-length path: oesophageal centreline -> cardia ->
 * anchor balloon at the junction -> oblique cryoballoon in the proximal stomach. The cryoballoon is a
 * conforming membrane (see RadiusField); its equator is the coldest band.
 */
export class Device {
  constructor(lm, stomach) {
    this.stomach = stomach;
    this.group = new THREE.Group();
    this.group.name = 'device';
    const B = lm.balloon;
    this.anchorR = B.anchorRadiusMm;
    this.field = new RadiusField(B.wallTable, B.semiAxesMm);
    this.center = new THREE.Vector3(...B.center);
    this.axis = new THREE.Vector3(...B.axis).normalize();
    this.quat = new THREE.Quaternion().setFromUnitVectors(UP, this.axis);
    this.invR = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(this.quat.clone().invert()));
    this.semi = B.semiAxesMm;
    this._buildPath(lm, stomach);
    this._buildMeshes();
    this.stage = 'withdrawn';
    this.state = { tip: 0, anchor: 0, cryo: 0 };
    this.surfaceT = 37; // equator surface temperature, set by the engine while cooling
    this.playing = null;
    this.listeners = new Set();
    this.apply();
  }

  _buildPath(lm, stomach) {
    const gej = new THREE.Vector3(...lm.gej);
    const n = new THREE.Vector3();
    const P = stomach.P, N = stomach.N;
    for (let i = 0; i < stomach.n; i++) {
      const dx = P[i * 3] - gej.x, dy = P[i * 3 + 1] - gej.y, dz = P[i * 3 + 2] - gej.z;
      if (dx * dx + dy * dy + dz * dz < 18 * 18) n.add(new THREE.Vector3(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]));
    }
    this.inward = n.normalize().negate();
    this.gej = gej;
    const oes = lm.oesophagusCenterline.map((p) => new THREE.Vector3(...p)).filter((p) => p.y > gej.y + 4 && p.y < gej.y + 110);
    oes.sort((a, b) => b.y - a.y);
    const sm = oes.map((p, i) => {
      const a = oes[Math.max(0, i - 1)], b = oes[Math.min(oes.length - 1, i + 1)];
      return p.clone().multiplyScalar(0.5).addScaledVector(a, 0.25).addScaledVector(b, 0.25);
    });
    const anchorC = new THREE.Vector3(...lm.balloonPocket.anchor);
    const a = this.semi.axial;
    const c = this.center, ax = this.axis;
    const tip = c.clone().addScaledVector(ax, a + 6);
    const pts = [...sm, gej.clone().addScaledVector(this.inward, -2), gej.clone(), anchorC.clone(),
      c.clone().addScaledVector(ax, -a), c.clone(), tip.clone(), tip.clone().addScaledVector(ax, SEAT_PULLBACK + 4)];
    this.path = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    this.length = this.path.getLength();
    const sAt = (p) => {
      let best = 0, bd = Infinity;
      for (let i = 0; i <= 600; i++) {
        const d = this.path.getPointAt(i / 600).distanceToSquared(p);
        if (d < bd) { bd = d; best = i / 600; }
      }
      return best * this.length;
    };
    this.sTipFinal = sAt(tip);
    this.sAnchorFinal = sAt(anchorC);
    this.sCryoFinal = sAt(c);
    this.sTipInserted = this.sTipFinal + SEAT_PULLBACK;
  }

  _buildMeshes() {
    const SEG = 600, RAD = 18;
    this.SEG = SEG; this.RAD = RAD;
    const geo = new THREE.TubeGeometry(this.path, SEG, SHAFT_R, RAD, false);
    const along = new Float32Array(geo.attributes.position.count);
    for (let s = 0; s <= SEG; s++) for (let r = 0; r <= RAD; r++) along[s * (RAD + 1) + r] = (s / SEG) * this.length;
    geo.setAttribute('along', new THREE.BufferAttribute(along, 1));
    const shaftMat = new THREE.MeshPhysicalMaterial({ color: '#dfe8ef', roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 });
    this.uTip = { value: 0 };
    shaftMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTip = this.uTip;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float along; varying float vAlong;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = along;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAlong; uniform float uTip;')
        .replace('#include <color_fragment>', `#include <color_fragment>
{ float d = uTip - vAlong; float band = step(fract(d / 10.0), 0.07) * step(4.0, d);
  float tick = step(fract(d / 50.0), 0.03) * step(4.0, d);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.08, 0.12, 0.16), max(band, tick)); }`);
    };
    this.shaft = new THREE.Mesh(geo, shaftMat);
    this.tipMesh = new THREE.Mesh(new THREE.SphereGeometry(SHAFT_R * 1.05, 24, 16),
      new THREE.MeshPhysicalMaterial({ color: '#2b3640', roughness: 0.3, clearcoat: 1 }));

    // conforming cryoballoon, coloured per vertex by its surface temperature
    this.cryoGeo = new THREE.SphereGeometry(1, 96, 64);
    this.unit = this.cryoGeo.attributes.position.array.slice();
    this.cryoGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.cryoGeo.attributes.position.count * 4), 4));
    this.cryoMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05, transparent: true,
      depthWrite: false, side: THREE.DoubleSide, specularIntensity: 1,
    });
    this.cryoMat.onBeforeCompile = (sh) => {
      // a slow glow that rises and dims (about 3 s a cycle) so the transparent balloon is easy to find
      sh.uniforms.uTime = shared.uTime;
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <opaque_fragment>', `{ float fres = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.5);
  float pulse = 0.5 + 0.5 * sin(uTime * 2.1);
  diffuseColor.a = clamp(diffuseColor.a + 0.35 * fres + 0.12 * pulse, 0.0, 1.0);
  outgoingLight += vec3(0.6, 0.8, 1.0) * 0.25 * fres;
  outgoingLight = mix(outgoingLight, vec3(0.25, 0.55, 1.0), (0.12 + 0.22 * pulse) * (0.4 + 0.6 * fres)); }
#include <opaque_fragment>`);
    };
    this.cryo = new THREE.Mesh(this.cryoGeo, this.cryoMat);
    this.cryo.renderOrder = 6;
    // halo: the same membrane pushed out a little, a blue rim that swells and fades
    this.glow = new THREE.Mesh(this.cryoGeo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.BackSide,
      uniforms: { uTime: shared.uTime },
      vertexShader: `uniform float uTime; varying vec3 vN; varying vec3 vV;
        void main(){ float pulse = 0.5 + 0.5 * sin(uTime * 2.1);
          vec4 mv = modelViewMatrix * vec4(position * (1.0 + 0.09 + 0.07 * pulse), 1.0);
          vN = normalize(normalMatrix * normal); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uTime; varying vec3 vN; varying vec3 vV;
        void main(){ float pulse = 0.5 + 0.5 * sin(uTime * 2.1);
          float f = 1.0 - abs(dot(normalize(vN), normalize(vV)));
          gl_FragColor = vec4(0.2, 0.5, 1.0, pow(f, 1.6) * (0.2 + 0.5 * pulse)); }`,
    }));
    this.glow.renderOrder = 7;
    this.cryo.add(this.glow);
    this.equator = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: '#0b3d91' }));
    this.equator.renderOrder = 7;
    this.anchorMat = new THREE.MeshPhysicalMaterial({
      color: '#cfe6f2', roughness: 0.1, clearcoat: 1, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide,
    });
    this.anchor = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this.anchorMat);
    this.anchor.renderOrder = 6;
    const bandMat = new THREE.MeshStandardMaterial({ color: '#9aa4ad', metalness: 0.9, roughness: 0.3 });
    this.bands = [0, 1, 2].map(() => new THREE.Mesh(new THREE.CylinderGeometry(SHAFT_R * 1.12, SHAFT_R * 1.12, 2.2, 20), bandMat));
    for (const m of [this.shaft, this.tipMesh, this.cryo, this.anchor, ...this.bands]) m.userData.structure = 'device';
    this.group.add(this.shaft, this.tipMesh, this.cryo, this.equator, this.anchor, ...this.bands);
  }

  frameAt(s) {
    const u = THREE.MathUtils.clamp(s / this.length, 0, 1);
    return { p: this.path.getPointAt(u), t: this.path.getTangentAt(u) };
  }

  /** Balloon size relative to the reference (0.8 .. 1.3); the wall is pushed out as it grows. */
  setSize(k) {
    this.field.size = THREE.MathUtils.clamp(k, 0.8, 1.3);
    this._shapeKey = null;
    this.apply();
    this.emit?.();
  }

  /** Membrane radius in a local direction for the current inflation (conforms only when seated). */
  radius(x, y, z) {
    const e = ease(this.state.cryo);
    return this.field.radiusAt(x, y, z, e, this.state.tip <= this.sTipFinal + 0.5);
  }

  apply() {
    const { tip, anchor, cryo } = this.state;
    const visible = tip > 0.5;
    this.group.visible = visible;
    this.uTip.value = tip;
    this.shaft.geometry.setDrawRange(0, Math.min(this.SEG, Math.ceil((tip / this.length) * this.SEG)) * this.RAD * 6);
    this.tipMesh.position.copy(this.frameAt(tip).p);
    const offset = tip - this.sTipFinal;

    const af = this.frameAt(this.sAnchorFinal + offset);
    const ar = THREE.MathUtils.lerp(SHAFT_R * 1.25, this.anchorR, anchor);
    this.anchor.position.copy(af.p);
    this.anchor.quaternion.setFromUnitVectors(UP, af.t);
    this.anchor.scale.set(ar, THREE.MathUtils.lerp(4, this.anchorR * 0.9, anchor), ar);
    this.anchor.visible = visible && tip > this.sAnchorFinal - this.sTipFinal + 6;

    const cf = this.frameAt(this.sCryoFinal + offset);
    this.cryo.position.copy(cf.p);
    this.cryo.quaternion.copy(this.quat);
    this.cryo.visible = visible;
    const sk = `${cryo.toFixed(4)}|${tip > this.sTipFinal + 0.5}|${this.field.size.toFixed(3)}`;
    if (this._shapeKey !== sk) {
      this._shapeKey = sk;
      this._reshape();
    }
    this.equator.position.copy(this.cryo.position);
    this.equator.quaternion.copy(this.quat);
    this.equator.visible = visible && cryo > 0.95;
    this.recolor();

    const a = this.semi.axial * (0.86 + 0.14 * ease(cryo));
    const b0 = this.frameAt(this.sCryoFinal + offset - a), b1 = this.frameAt(this.sCryoFinal + offset + a);
    [b0, b1, af].forEach((f, i) => {
      this.bands[i].position.copy(f.p);
      this.bands[i].quaternion.setFromUnitVectors(UP, f.t);
      this.bands[i].visible = visible;
    });
  }

  _reshape() {
    const pos = this.cryoGeo.attributes.position.array, u = this.unit;
    for (let i = 0; i < pos.length; i += 3) {
      const r = this.radius(u[i], u[i + 1], u[i + 2]);
      pos[i] = u[i] * r; pos[i + 1] = u[i + 1] * r; pos[i + 2] = u[i + 2] * r;
    }
    this.cryoGeo.attributes.position.needsUpdate = true;
    this.cryoGeo.computeVertexNormals();
    this.cryoGeo.computeBoundingSphere();
    // equator ring = the vertex row at latitude 0 (heightSegments is even)
    const W = 96, row = 32;
    const ring = [];
    for (let i = 0; i < W; i++) {
      const k = (row * (W + 1) + i) * 3;
      ring.push(new THREE.Vector3(pos[k], pos[k + 1], pos[k + 2]).multiplyScalar(1.004));
    }
    this.equator.geometry.dispose();
    this.equator.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ring, true), 192, 0.55, 8, true);
  }

  /** Vertex colours from the membrane temperature: equator coldest, poles less; colder = more opaque. */
  recolor() {
    const col = this.cryoGeo.attributes.color.array, u = this.unit;
    const Te = this.surfaceT;
    const warm = new THREE.Color('#e8f2f8'), cool = new THREE.Color('#7cc4ee'), cold = new THREE.Color('#1f6fd1'), deep = new THREE.Color('#0b2f86');
    const c = new THREE.Color();
    for (let i = 0, v = 0; i < u.length; i += 3, v += 4) {
      const lat = Math.asin(Math.max(-1, Math.min(1, u[i + 1])));
      const T = 37 + (Te - 37) * latFactor(lat);
      const s = Math.min(Math.max((37 - T) / 100, 0), 1); // 37 C -> 0, -63 C -> 1
      if (s < 0.35) c.copy(warm).lerp(cool, s / 0.35);
      else if (s < 0.7) c.copy(cool).lerp(cold, (s - 0.35) / 0.35);
      else c.copy(cold).lerp(deep, (s - 0.7) / 0.3);
      col[v] = c.r; col[v + 1] = c.g; col[v + 2] = c.b;
      col[v + 3] = 0.22 + 0.6 * s;
    }
    this.cryoGeo.attributes.color.needsUpdate = true;
    this.equator.material.color.copy(Te < 30 ? deep : cold);
  }

  /** Balloon pose for wall indentation (null while folded). */
  contact() {
    if (this.state.cryo < 0.02) return null;
    return { c: this.cryo.position.clone(), invR: this.invR, radius: (x, y, z) => this.radius(x, y, z), key: this._shapeKey + this.cryo.position.toArray().map((v) => v.toFixed(2)).join() };
  }

  /** World-space points on the equator band of the fully deployed balloon (for distances). */
  equatorBand(degrees = 7) {
    const pts = [];
    const e = this.invR, q = this.quat;
    for (let lat = -degrees; lat <= degrees; lat += 1.75) {
      const la = (lat * Math.PI) / 180;
      for (let i = 0; i < 96; i++) {
        const lo = (i / 96) * 2 * Math.PI - Math.PI;
        const x = Math.cos(la) * Math.cos(lo), y = Math.sin(la), z = Math.cos(la) * Math.sin(lo);
        const r = this.field.radiusAt(x, y, z, 1, true);
        pts.push(new THREE.Vector3(x * r, y * r, z * r).applyQuaternion(q).add(this.center));
      }
    }
    return pts;
  }

  equatorSurfaceT(t) { return tref(0, t); }

  // ------------------------------------------------------------ staged playback
  targetState(stage) {
    switch (stage) {
      case 'withdrawn': return { tip: 0, anchor: 0, cryo: 0 };
      case 'inserted': return { tip: this.sTipInserted, anchor: 0, cryo: 0 };
      case 'anchorInflated': return { tip: this.sTipInserted, anchor: 1, cryo: 0 };
      case 'seated': return { tip: this.sTipFinal, anchor: 1, cryo: 0 };
      case 'deployed': return { tip: this.sTipFinal, anchor: 1, cryo: 1 };
    }
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(this.status()); }
  status() {
    return { stage: this.stage, playing: !!this.playing, paused: !!this.playing?.paused, step: this.playing?.steps[this.playing.i] ?? null };
  }
  goTo(target, { reducedMotion = false } = {}) {
    const from = STAGES.indexOf(this.stage), to = STAGES.indexOf(target);
    if (from === to) return;
    const steps = [];
    if (to > from) for (let i = from + 1; i <= to; i++) steps.push(STAGES[i]);
    else for (let i = from - 1; i >= to; i--) steps.push(STAGES[i]);
    this.playing = { steps, i: 0, t0: performance.now(), start: { ...this.state }, paused: false, reducedMotion, reverse: to < from };
    this.emit();
  }
  pause() { if (this.playing && !this.playing.paused) { this.playing.paused = true; this.playing.pausedAt = performance.now(); this.emit(); } }
  resume() { if (this.playing?.paused) { this.playing.t0 += performance.now() - this.playing.pausedAt; this.playing.paused = false; this.emit(); } }
  next() {
    const p = this.playing;
    if (!p) return;
    Object.assign(this.state, this.targetState(p.steps[p.i]));
    this.stage = p.steps[p.i];
    p.i++;
    if (p.i >= p.steps.length) this.playing = null;
    else { p.t0 = performance.now(); p.start = { ...this.state }; p.paused = true; p.pausedAt = p.t0; }
    this.apply();
    this.emit();
  }
  stop() {
    if (!this.playing) return;
    Object.assign(this.state, this.targetState(this.stage));
    this.playing = null;
    this.apply();
    this.emit();
  }
  update(now) {
    const p = this.playing;
    if (!p || p.paused) return false;
    const step = p.steps[p.i];
    const dur = p.reducedMotion ? 1 : (p.reverse ? 700 : DURATION[step] ?? 800);
    const hold = p.reducedMotion || p.reverse ? 0 : HOLD[step] ?? 0;
    const t = THREE.MathUtils.clamp((now - p.t0) / dur, 0, 1);
    const goal = this.targetState(step);
    const k = ease(t);
    for (const key of ['tip', 'anchor', 'cryo']) this.state[key] = THREE.MathUtils.lerp(p.start[key], goal[key], k);
    this.apply();
    if (t >= 1 && now - p.t0 >= dur + hold) {
      this.stage = step;
      p.i++;
      if (p.i >= p.steps.length) this.playing = null;
      else { p.t0 = now; p.start = { ...this.state }; }
      this.emit();
    }
    return true;
  }
}
