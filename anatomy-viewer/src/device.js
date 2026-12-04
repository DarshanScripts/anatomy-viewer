import * as THREE from 'three';
import { shared } from './materials.js';

export const STAGES = ['withdrawn', 'inserted', 'anchorInflated', 'seated', 'deployed'];
export const STAGE_LABEL = {
  withdrawn: 'Withdrawn', inserted: 'Inserted', anchorInflated: 'Anchor inflated', seated: 'Seated', deployed: 'Deployed',
};
const DURATION = { inserted: 1600, anchorInflated: 950, seated: 850, deployed: 1250 };
const HOLD = { anchorInflated: 350, seated: 350, deployed: 0, inserted: 0 };

const SHAFT_R = 1.9;          // ~11.5 Fr, illustrative
const ANCHOR_R = 7.5;         // inflated positioning balloon radius
const SEAT_PULLBACK = 5;      // mm pulled back to seat the anchor against the cardia
export const BALLOON = { radial: 20, axial: 24, contact: 3.0 }; // illustrative profile, mm
const ease = (x) => { const t = Math.min(1, Math.max(0, x)); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };

/**
 * Illustrative dual-balloon cryocatheter on one authored arc-length path:
 * oesophageal centreline -> gastro-oesophageal junction -> oblique distal span into the fundus.
 */
export class Device {
  constructor(landmarks, stomach) {
    this.stomach = stomach;
    this.group = new THREE.Group();
    this.group.name = 'device';
    this._buildPath(landmarks, stomach);
    this._buildMeshes();
    this.stage = 'withdrawn';
    this.state = { tip: 0, anchor: 0, cryo: 0 }; // tip = arc length of tip, anchor/cryo = inflation 0..1
    this.playing = null;
    this.listeners = new Set();
    this.apply();
  }

  _buildPath(lm, stomach) {
    const gej = new THREE.Vector3(...lm.gej);
    // inward direction at the cardia = minus the mean outward normal around the opening
    const n = new THREE.Vector3();
    const P = stomach.P, N = stomach.N;
    for (let i = 0; i < stomach.n; i++) {
      const dx = P[i * 3] - gej.x, dy = P[i * 3 + 1] - gej.y, dz = P[i * 3 + 2] - gej.z;
      if (dx * dx + dy * dy + dz * dz < 18 * 18) n.add(new THREE.Vector3(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]));
    }
    const inward = n.normalize().negate();
    this.gej = gej;
    this.inward = inward;

    // oesophageal centreline from ~110 mm above the junction down to the junction
    const oes = lm.oesophagusCenterline.map((p) => new THREE.Vector3(...p)).filter((p) => p.y > gej.y + 4 && p.y < gej.y + 110);
    oes.sort((a, b) => b.y - a.y);
    // smooth the slice centroids
    const sm = oes.map((p, i) => {
      const a = oes[Math.max(0, i - 1)], b = oes[Math.min(oes.length - 1, i + 1)];
      return p.clone().multiplyScalar(0.5).add(a.clone().multiplyScalar(0.25)).add(b.clone().multiplyScalar(0.25));
    });

    // cryoballoon: centre at the largest pocket of the proximal stomach, axis from the anchor
    // toward it (oblique), then size fitted for ~3 mm wall contact.
    const pocket = lm.balloonPocket;
    const anchorC = gej.clone().addScaledVector(inward, ANCHOR_R + 1.0);
    const pc = new THREE.Vector3(...pocket.center);
    const axis = pc.clone().sub(anchorC).normalize().add(stomach.fundusCenter.clone().sub(anchorC).normalize()).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    const invR = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q.clone().invert()));
    // fixed illustrative profile (semi-axes, mm): 40 mm diameter, 48 mm long; slide along the axis to contact
    const axes = new THREE.Vector3(BALLOON.radial, BALLOON.axial, BALLOON.radial);
    const aFull = axes.y;
    const center = new THREE.Vector3();
    const at = (t) => center.copy(anchorC).addScaledVector(axis, ANCHOR_R + 3 + aFull + t);
    let lo = 0, hi = 90;
    if (stomach.maxPenetration(at(0), invR, axes) > BALLOON.contact) hi = 0;
    for (let it = 0; it < 24 && hi > 0; it++) {
      const t = (lo + hi) / 2;
      if (stomach.maxPenetration(at(t), invR, axes) > BALLOON.contact) hi = t; else lo = t;
    }
    at(lo);
    this.balloon = { axes, center: center.clone(), axis, quat: q, invR, aFull, pocket };

    const tipFinal = center.clone().addScaledVector(axis, aFull + 6);
    const pts = [...sm, gej.clone().addScaledVector(inward, -2), gej.clone(), anchorC.clone(),
      center.clone().addScaledVector(axis, -aFull), center.clone(), tipFinal.clone(),
      tipFinal.clone().addScaledVector(axis, SEAT_PULLBACK + 4)];
    this.path = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    this.length = this.path.getLength();
    this.lengths = this.path.getLengths(2000);
    const sAt = (p) => {
      let best = 0, bd = Infinity;
      for (let i = 0; i <= 400; i++) {
        const d = this.path.getPointAt(i / 400).distanceToSquared(p);
        if (d < bd) { bd = d; best = i / 400; }
      }
      return best * this.length;
    };
    this.sGej = sAt(gej);
    this.sTipFinal = sAt(tipFinal);
    this.sAnchorFinal = sAt(anchorC);
    this.sCryoFinal = sAt(center);
    this.sTipInserted = this.sTipFinal + SEAT_PULLBACK;
  }

  _buildMeshes() {
    const SEG = 600, RAD = 18;
    this.SEG = SEG; this.RAD = RAD;
    const geo = new THREE.TubeGeometry(this.path, SEG, SHAFT_R, RAD, false);
    const along = new Float32Array(geo.attributes.position.count);
    for (let s = 0; s <= SEG; s++) for (let r = 0; r <= RAD; r++) along[s * (RAD + 1) + r] = (s / SEG) * this.length;
    geo.setAttribute('along', new THREE.BufferAttribute(along, 1));
    const shaftMat = new THREE.MeshPhysicalMaterial({ color: '#dfe8ef', roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08, sheen: 0.2 });
    this.uTip = { value: 0 };
    shaftMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTip = this.uTip;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float along; varying float vAlong;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlong = along;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAlong; uniform float uTip;')
        .replace('#include <color_fragment>', `#include <color_fragment>
{ float d = uTip - vAlong; float band = step(fract(d / 10.0), 0.07) * step(4.0, d) * step(d, 80.0);
  float tick = step(fract(d / 50.0), 0.03) * step(4.0, d);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.08, 0.12, 0.16), max(band, tick)); }`);
    };
    this.shaft = new THREE.Mesh(geo, shaftMat);
    this.shaft.userData.structure = 'device';
    this.tipMesh = new THREE.Mesh(new THREE.SphereGeometry(SHAFT_R * 1.05, 24, 16),
      new THREE.MeshPhysicalMaterial({ color: '#2b3640', roughness: 0.3, clearcoat: 1 }));
    this.tipMesh.userData.structure = 'device';

    // cryoballoon: thin translucent membrane; frost builds while cooling
    this.cryoMat = new THREE.MeshPhysicalMaterial({
      color: '#d8ecff', roughness: 0.08, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04,
      transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide, ior: 1.45, specularIntensity: 1,
    });
    this.uFrost = { value: 0 };
    this.cryoMat.onBeforeCompile = (sh) => {
      sh.uniforms.uFrost = this.uFrost;
      sh.uniforms.uTime = shared.uTime;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLP;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLP = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vLP; uniform float uFrost; uniform float uTime;
float h3(vec3 p){ p = fract(p*0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
{ float n = h3(floor(vLP * 120.0));
  float fr = uFrost * (0.75 + 0.25 * n);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.97, 1.0), fr);
  diffuseColor.a = mix(diffuseColor.a, 0.92, fr);
  // fold lines of the membrane when not fully inflated are hinted by the equator shader in JS
}`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.55, uFrost);')
        .replace('#include <opaque_fragment>', `{ float fres = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.5);
  diffuseColor.a = clamp(diffuseColor.a + 0.55 * fres * (1.0 - uFrost), 0.0, 1.0);
  outgoingLight += vec3(0.55, 0.78, 1.0) * 0.35 * fres * (1.0 - uFrost); }
#include <opaque_fragment>`);
    };
    this.cryo = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), this.cryoMat);
    this.cryo.renderOrder = 6;
    this.cryo.userData.structure = 'device';
    this.equator = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 8, 160),
      new THREE.MeshPhysicalMaterial({ color: '#1f8fb8', roughness: 0.3, emissive: '#0b5f80', emissiveIntensity: 0.4 }));
    this.equator.rotation.x = Math.PI / 2;
    this.cryo.add(this.equator);
    this.anchorMat = new THREE.MeshPhysicalMaterial({
      color: '#bfe2f2', roughness: 0.1, clearcoat: 1, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide,
    });
    this.anchor = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this.anchorMat);
    this.anchor.renderOrder = 6;
    this.anchor.userData.structure = 'device';
    // radiopaque marker bands at both cryoballoon collars and the anchor
    const bandMat = new THREE.MeshStandardMaterial({ color: '#9aa4ad', metalness: 0.9, roughness: 0.3 });
    this.bands = [0, 1, 2].map(() => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(SHAFT_R * 1.12, SHAFT_R * 1.12, 2.2, 20), bandMat);
      m.userData.structure = 'device';
      m.userData.radiopaque = true;
      return m;
    });
    this.group.add(this.shaft, this.tipMesh, this.cryo, this.anchor, ...this.bands);
  }

  frameAt(s) {
    const u = THREE.MathUtils.clamp(s / this.length, 0, 1);
    return { p: this.path.getPointAt(u), t: this.path.getTangentAt(u) };
  }

  // Place every part from the current state (tip arc length + inflations).
  apply() {
    const { tip, anchor, cryo } = this.state;
    const visible = tip > 0.5;
    this.group.visible = visible;
    this.uTip.value = tip;
    const segs = Math.min(this.SEG, Math.ceil((tip / this.length) * this.SEG));
    this.shaft.geometry.setDrawRange(0, segs * this.RAD * 6);
    const tf = this.frameAt(tip);
    this.tipMesh.position.copy(tf.p);

    const offset = tip - this.sTipFinal; // rig travels with the tip
    // anchor
    const af = this.frameAt(this.sAnchorFinal + offset);
    const ar = THREE.MathUtils.lerp(SHAFT_R * 1.25, ANCHOR_R, anchor);
    this.anchor.position.copy(af.p);
    this.anchor.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), af.t);
    this.anchor.scale.set(ar, THREE.MathUtils.lerp(4, ANCHOR_R * 0.9, anchor), ar);
    this.anchor.visible = visible && tip > this.sAnchorFinal - this.sTipFinal + 6;

    // cryoballoon: distal collar fixed, grows proximally and radially
    const B = this.balloon;
    const a = THREE.MathUtils.lerp(B.aFull * 0.86, B.aFull, cryo);
    const r = THREE.MathUtils.lerp(SHAFT_R * 1.35, B.axes.x, ease(cryo));
    const distal = this.sCryoFinal + B.aFull + offset;
    const cf = this.frameAt(distal - a);
    this.cryo.position.copy(cf.p);
    this.cryo.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), cf.t);
    this.cryo.scale.set(r, a, r);
    this.cryo.visible = visible;
    this.equator.visible = cryo > 0.98;
    const ringScale = 1 / Math.max(r, 1e-3);
    this.equator.material.opacity = 1;
    this.equator.scale.set(1, 1, 1 + 0 * ringScale);

    // collars & anchor bands
    const b0 = this.frameAt(distal - 2 * a), b1 = this.frameAt(distal), b2 = af;
    [b0, b1, b2].forEach((f, i) => {
      this.bands[i].position.copy(f.p);
      this.bands[i].quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), f.t);
      this.bands[i].visible = visible;
    });

    // shared uniforms for the tissue field (only meaningful when deployed)
    shared.uBalloonOn.value = cryo > 0.98 ? 1 : 0;
    if (cryo > 0.98 || shared.uLesionDepth.value === 0) {
      shared.uBalloonC.value.copy(this.cryo.position);
      const inv = this.cryo.quaternion.clone().invert();
      shared.uBalloonInvR.value.setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(inv));
      shared.uBalloonAxes.value.set(r, a, r);
    }
  }

  // balloon description used to indent the wall
  contact() {
    if (this.state.cryo < 0.02) return null;
    const inv = this.cryo.quaternion.clone().invert();
    return {
      c: this.cryo.position.clone(),
      invR: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(inv)),
      axes: this.cryo.scale.clone(),
    };
  }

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

  /** Travel stage by stage to `target`; forward or reverse. */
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

  /** Advance the timeline; returns true when the device moved this frame. */
  update(now) {
    const p = this.playing;
    if (!p || p.paused) return false;
    const step = p.steps[p.i];
    const dur = p.reducedMotion ? 1 : (p.reverse ? 700 : DURATION[step] ?? 800);
    const hold = p.reducedMotion ? 0 : (p.reverse ? 0 : HOLD[step] ?? 0);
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
