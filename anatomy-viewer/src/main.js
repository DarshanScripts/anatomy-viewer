import { Engine } from './engine.js';
import { STAGES, STAGE_LABEL } from './device.js';
import { RAMP, levelOf } from './thermal.js';
import { Report } from './report.js';
import { simulationVoice } from './voice-sim.js';
import { Home } from './home.js';
import { loadScan } from './ct.js';
import { animate, ticker, segmented, toast } from './ui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtT = (t) => `${t < 0 ? '−' : ''}${Math.abs(Math.round(t))} °C`;
const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'P';
const bmiOf = (h, w) => w / ((h / 100) ** 2);
const bmiClass = (b) => (b < 18.5 ? 'Underweight' : b < 25 ? 'Healthy weight' : b < 30 ? 'Overweight' : b < 35 ? 'Obesity class I' : b < 40 ? 'Obesity class II' : 'Obesity class III');
const sexLabel = (s) => (s === 'female' ? 'Female' : 'Male');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

const home = new Home($('#home-canvas'));
const engine = new Engine($('#viewport'));
engine.paused = true;
window.cryostudio = engine;

// ================================================================== panes
// One panel, several panes. Leaving pane fades up and out, the next one rises in item by item.
const app = $('#app');
// the simulation opens straight into the workspace: no patient-figure page first
let pane = 'work';
function replay(root) {
  for (const el of $$('.rise', root)) { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; }
}
async function show(name) {
  if (name === pane) return;
  const from = $(`.pane[data-pane="${pane}"]`);
  const to = $(`.pane[data-pane="${name}"]`);
  pane = name;
  app.dataset.mode = name;
  if (from && !reduced) { from.classList.add('leaving'); await wait(180); }
  if (from) { from.hidden = true; from.classList.remove('leaving'); }
  to.hidden = false;
  to.scrollTop = 0;
  replay(to);
}
for (const b of $$('[data-to]')) b.addEventListener('click', () => show(b.dataset.to));

// ================================================================== cases
const CASE_001 = { id: 'ct-001', name: 'Abdominal CT 001', sex: 'male', age: 46, height: 166, weight: 110, ct: null, library: true };
const scans = new Map();
let cases = [];
try { cases = JSON.parse(localStorage.getItem('cryostudio.cases') || '[]'); } catch { cases = []; }
const save = () => { try { localStorage.setItem('cryostudio.cases', JSON.stringify(cases)); } catch { /* private mode */ } };
const caseById = (id) => (id === CASE_001.id ? CASE_001 : cases.find((x) => x.id === id));

function renderCases() {
  const all = [...cases].reverse().concat(CASE_001);
  $('#case-count').textContent = String(all.length);
  $('#case-list').innerHTML = all.map((c, k) => {
    const sub = [`${sexLabel(c.sex)}, ${c.age}`, c.ct || c.library ? 'CT attached' : 'No CT'].join(' · ');
    return `<button class="case rise" style="--i:${k + 2}" data-id="${esc(c.id)}"><span class="av">${esc(initials(c.name))}</span>
      <span><b>${esc(c.name)}</b><small>${esc(sub)}</small></span><span class="bmi-n">BMI ${bmiOf(c.height, c.weight).toFixed(1)}</span>
      <svg><use href="#i-chev"/></svg></button>`;
  }).join('');
}
$('#case-list').addEventListener('click', (e) => { const c = caseById(e.target.closest('.case')?.dataset.id); if (c) openCase(c); });
$('#case-list').addEventListener('pointerover', (e) => { const c = caseById(e.target.closest('.case')?.dataset.id); if (c) showFigure(c); });
$('#case-list').addEventListener('pointerleave', () => { if (pane === 'cases') showFigure(CASE_001); });

// ================================================================== figure on the right
function showFigure(p) {
  const b = bmiOf(p.height, p.weight);
  if (!Number.isFinite(b)) return;
  home.setPatient({ sex: p.sex, bmi: b });
  $('#s-title').textContent = p.name || 'New patient';
  $('#s-bmi').textContent = `BMI ${b.toFixed(1)}`;
  $('#foot-a').textContent = `${p.name || 'New patient'} on screen`;
}
const callout = $('#callout');
home.onFrame = () => {
  const p = home.calloutScreen();
  const on = p && home.organsShown > 0.95 && pane !== 'work';
  callout.hidden = !on;
  if (on) callout.style.transform = `translate(${p.x}px, ${p.y}px)`;
};
renderCases();
showFigure(CASE_001);
// open the workspace at once, for the CT case in ?case=<id> (the most recent case by default)
const fromCase = new URLSearchParams(location.search).get('case') || 'ct-001';
const back = `./#case=${encodeURIComponent(fromCase)}`;
const report = new Report($('#report'));
fetch(`./assets/cases/${encodeURIComponent(fromCase)}/case.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((c) => {
  const p = { ...CASE_001, id: fromCase, name: c?.name || CASE_001.name, library: true };
  openCase(p, true);
  // height and weight are not in a CT: show what the scan does say
  $('.bmi-chip').hidden = true;
  $('#s-bmi').hidden = true;
  if (c) {
    $('#w-meta').textContent = `CT, ${c.scan.shape[2]} slices${c.fat ? `, waist ${Math.round(c.fat.waistCm)} cm at L3` : ''}`;
    $('#foot-b').textContent = `Organs from ${c.segmentation}`;
  }
});

$('#btn-open-case').addEventListener('click', () => openCase(CASE_001));
$('#btn-new').addEventListener('click', () => openNew());
$('#btn-cases').addEventListener('click', () => (pane === 'work' ? goHome('cases') : show(pane === 'cases' ? 'home' : 'cases')));
$('#logo').addEventListener('click', () => { location.href = './'; });
$('#drop-home').addEventListener('change', async (e) => {
  const s = await ingest(e.target.files);
  e.target.value = '';
  if (!s) return;
  await openNew(1);
  draft.scan = s;
  showFile(s);
});

// ================================================================== new case
const draft = { scan: null };
let step = 0;
const form = $('#newcase');
const sexSeg = segmented($('.seg[data-name="sex"]'), () => updateBmi());
async function openNew(at = 0) {
  resetDraft();
  setStep(at, true);
  await show('new');
  updateBmi();
  if (at === 0) setTimeout(() => form.name.focus({ preventScroll: true }), 450);
}
function resetDraft() { form.reset(); sexSeg.set('male'); draft.scan = null; showFile(null); $('#ct-err').hidden = true; }
$('#nc-back').addEventListener('click', () => (step > 0 ? setStep(step - 1) : (show('home'), showFigure(CASE_001))));
function setStep(i, silent = false) {
  step = i;
  for (const s of $$('.step', form)) s.hidden = Number(s.dataset.step) !== i;
  $$('.progress i').forEach((el, k) => el.classList.toggle('on', k <= i));
  $('#step-of').textContent = `Step ${i + 1} of 3`;
  if (i === 2) fillReview();
  if (!silent) replay($(`.step[data-step="${i}"]`));
}
function readPatient() {
  const f = new FormData(form);
  return { name: String(f.get('name') || '').trim(), sex: sexSeg.value() || 'male', age: Number(f.get('age')) || 46,
    height: Number(f.get('height')) || 166, weight: Number(f.get('weight')) || 110 };
}
function updateBmi() {
  const p = readPatient();
  const b = bmiOf(p.height, p.weight);
  if (!Number.isFinite(b)) return;
  ticker($('#bmi-val'), b, { decimals: 1 });
  $('#bmi-class').textContent = bmiClass(b);
  showFigure(p);
}
form.addEventListener('input', updateBmi);
form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (step !== 0) return;
  if (!readPatient().name) { form.name.focus(); animate(form.name, { x: [0, -6, 6, -3, 0] }, { duration: 0.32 }); return; }
  setStep(1);
});

const drop = $('#drop-sheet');
const attach = async (files) => { const s = await ingest(files); if (s) { draft.scan = s; showFile(s); } };
drop.querySelector('input').addEventListener('change', (e) => attach(e.target.files));
$('#folder-sheet').addEventListener('change', (e) => attach(e.target.files));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); attach(e.dataTransfer.files); });
function showFile(s) {
  drop.hidden = !!s;
  $('#folder-link').hidden = !!s;
  $('#ct-file').hidden = !s;
  $('#ct-next').firstChild.textContent = s ? 'Continue' : 'Skip';
  if (!s) return;
  $('#ct-file-name').textContent = s.name;
  $('#ct-file-meta').textContent = `${s.kind}, ${s.slices.length} slices, ${s.cols} × ${s.rows} px`;
}
$('#ct-file-remove').addEventListener('click', () => { draft.scan = null; showFile(null); });
$('#ct-next').addEventListener('click', () => setStep(2));

function fillReview() {
  const p = readPatient();
  const b = bmiOf(p.height, p.weight);
  const rows = [['Patient', p.name || 'Unnamed'], ['Sex and age', `${sexLabel(p.sex)}, ${p.age}`], ['Height and weight', `${p.height} cm, ${p.weight} kg`],
    ['BMI', `${b.toFixed(1)}, ${bmiClass(b).toLowerCase()}`], ['CT', draft.scan ? `${draft.scan.name}, ${draft.scan.slices.length} slices` : 'None'], ['Procedure', 'Fundic cryoablation']];
  $('#review').innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
}
$('#btn-start').addEventListener('click', () => {
  const p = readPatient();
  const c = { id: `c${Date.now().toString(36)}`, ...p, ct: draft.scan ? { name: draft.scan.name, kind: draft.scan.kind, slices: draft.scan.slices.length } : null, created: Date.now() };
  if (draft.scan) scans.set(c.id, draft.scan);
  cases.push(c);
  save();
  renderCases();
  openCase(c);
});

async function ingest(files) {
  $('#ct-err').hidden = true;
  try {
    const s = await loadScan(files);
    toast(`${s.kind} read, ${s.slices.length} slices`);
    return s;
  } catch (e) {
    $('#ct-err').textContent = e.message;
    $('#ct-err').hidden = false;
    toast(e.message);
    return null;
  }
}

// ================================================================== home <-> workspace
let current = null;
async function openCase(c, instant = false) {
  current = c;
  showFigure(c);
  callout.hidden = true;
  const panelOut = show('work');
  fillPatient(c);
  if (instant) {
    $('#viewport').hidden = false;
    engine.paused = false;
    engine.resize();
    $('#foot-a').textContent = `${c.name}, workspace`;
    return panelOut;
  }
  await home.dive();
  // the figure dissolves into the full anatomy inside the same screen
  const vp = $('#viewport');
  vp.hidden = false;
  engine.paused = false;
  engine.resize();
  $('#btn-reset').hidden = false;
  $('#s-hint').textContent = 'Drag to orbit, scroll to zoom';
  $('#foot-a').textContent = `${c.name}, workspace`;
  $('#foot-b').textContent = c.ct ? `CT ${c.ct.name}, ${c.ct.slices} slices` : 'No CT attached';
  animate(vp, { opacity: [0, 1] }, { duration: 0.5 });
  await animate($('#home-canvas'), { opacity: [1, 0] }, { duration: 0.45 }).finished;
  home.paused = true;
  await panelOut;
}
async function goHome(to = 'home') {
  engine.paused = true;
  home.reset();
  home.paused = false;
  showFigure(CASE_001);
  $('#btn-reset').hidden = true;
  $('#s-hint').textContent = 'Drag to turn';
  $('#foot-b').textContent = 'BodyParts3D atlas, MakeHuman body';
  animate($('#home-canvas'), { opacity: [0, 1] }, { duration: 0.45 });
  animate($('#viewport'), { opacity: [1, 0] }, { duration: 0.3 }).finished.then(() => { if (pane !== 'work') $('#viewport').hidden = true; });
  await show(to);
}
$('#btn-home').addEventListener('click', () => { location.href = back; });

function fillPatient(c) {
  const b = bmiOf(c.height, c.weight);
  $('#w-name').textContent = c.name;
  $('#w-avatar').textContent = initials(c.name);
  $('#w-meta').textContent = `${sexLabel(c.sex)}, ${c.age} · ${c.height} cm · ${c.weight} kg`;
  ticker($('#w-bmi'), b, { decimals: 1 });
}

// ================================================================== workspace: views
const UI_VIEWS = ['anatomy', 'cutaway', 'inside'];
const viewSeg = segmented($('#seg-view'), (v) => engine.setView(v));
const insideSeg = segmented($('#seg-inside'), (v) => engine.insidePreset(v));
$('#btn-reset').addEventListener('click', () => engine.resetView());
window.addEventListener('keydown', (e) => {
  if (pane !== 'work' || e.target.closest('input,select,textarea')) return;
  const v = UI_VIEWS[Number(e.key) - 1];
  if (v) { engine.setView(v); viewSeg.set(v); }
});

// range inputs paint their filled part through --p
const fill = (el) => { const min = Number(el.min) || 0, max = Number(el.max) || 1; el.style.setProperty('--p', `${((Number(el.value) - min) / (max - min)) * 100}%`); };
for (const r of $$('input[type=range]')) { fill(r); r.addEventListener('input', () => fill(r)); }

// ================================================================== catheter
const steps = $('#steps');
for (const s of STAGES) { const li = document.createElement('li'); li.dataset.stage = s; li.title = STAGE_LABEL[s]; steps.append(li); }
$('#btn-deploy').addEventListener('click', () => engine.deviceTo('deployed'));
$('#btn-withdraw').addEventListener('click', () => engine.deviceTo('withdrawn'));
$('#btn-pause').addEventListener('click', () => (engine.device.status().paused ? engine.device.resume() : engine.device.pause()));
$('#btn-next').addEventListener('click', () => engine.device.next());
$('#btn-stop').addEventListener('click', () => engine.device.stop());
function renderDevice(s) {
  const cur = STAGES.indexOf(s.stage);
  for (const li of steps.children) {
    const i = STAGES.indexOf(li.dataset.stage);
    li.className = s.playing && li.dataset.stage === s.step ? 'run' : i === cur ? 'cur' : i < cur ? 'done' : '';
  }
  $('#stage-name').textContent = s.playing ? `${STAGE_LABEL[s.step]}${s.paused ? ', paused' : ''}` : STAGE_LABEL[s.stage];
  $('#play').hidden = !s.playing;
  $('#btn-pause').textContent = s.paused ? 'Resume' : 'Pause';
  $('#btn-deploy').hidden = s.playing || s.stage === 'deployed';
  $('#btn-withdraw').hidden = s.playing || s.stage === 'withdrawn';
  $('#s-cool').classList.toggle('off', s.stage !== 'deployed' || s.playing);
}

// ================================================================== cooling
$('#btn-cool').addEventListener('click', () => (engine.cool.active ? engine.stopCooling() : engine.startCooling()));
$('#time').addEventListener('input', (e) => engine.setCoolTime(Number(e.target.value)));
let sizeRaf = 0;
$('#bsize').addEventListener('input', (e) => {
  const k = Number(e.target.value);
  $('#o-bsize').textContent = `${Math.round(k * 100)} %`;
  cancelAnimationFrame(sizeRaf);
  sizeRaf = requestAnimationFrame(() => { engine.setBalloonSize(k); report.set({ size: k }); });
});
$('#reach').addEventListener('input', (e) => engine.setOvershoot(Number(e.target.value)));
function renderCooling(c) {
  $('#btn-cool').textContent = c.active ? 'Stop cooling' : 'Start cooling';
  if (document.activeElement !== $('#time')) { $('#time').value = c.t; fill($('#time')); }
  $('#o-time').textContent = `${Math.round(c.t)} s`;
  $('#eq-temp').textContent = `Equator ${fmtT(c.equatorT)}`;
  if (document.activeElement !== $('#reach')) { $('#reach').value = c.overshoot; fill($('#reach')); }
  $('#o-reach').textContent = `${c.overshoot} mm`;
}

// ================================================================== risk
let riskMode = 'both';
segmented($('#seg-risk'), (v) => { riskMode = v; engine.setRiskMode(v); report.set({ mode: v }); renderHead(); if (engine.riskRows) renderRisk({ rows: engine.riskRows, nerves: engine._nerveStats }); });
let selectedRow = null;
let lastOrder = '';
const LEVEL = ['None', 'Low', 'Moderate', 'High', 'Severe'];
// the table shows only what the selected tab is about: cold -> temperature, pressure -> compression
const COLS = {
  both: [['Coldest', (r) => (r.minT < 36.5 ? fmtT(r.minT) : '–')], ['Pressure', (r) => (levelOf(r.pressure) ? LEVEL[levelOf(r.pressure)] : '–')]],
  cold: [['Distance', (r) => `${r.dist.toFixed(1)} mm`], ['Coldest', (r) => (r.minT < 36.5 ? fmtT(r.minT) : '–')]],
  pressure: [['Distance', (r) => `${r.dist.toFixed(1)} mm`], ['Pressure', (r) => (levelOf(r.pressure) ? LEVEL[levelOf(r.pressure)] : '–')]],
  off: [['Distance', (r) => `${r.dist.toFixed(1)} mm`]],
};
const scoreOf = (r) => (riskMode === 'cold' ? r.cold : riskMode === 'pressure' ? r.pressure : riskMode === 'off' ? 0 : Math.max(r.cold, r.pressure));
function renderHead() {
  if (!$('#risk-head')) return;
  $('#risk-head').innerHTML = `<tr><th></th><th>Structure</th>${COLS[riskMode].map(([h]) => `<th class="n">${h}</th>`).join('')}</tr>`;
}
renderHead();
function renderRisk({ rows, nerves }) {
  const shown = rows.filter((r) => r.dist < 35 || r.level > 0).sort((a, b) => scoreOf(b) - scoreOf(a) || a.dist - b.dist).slice(0, 8);
  const order = shown.map((r) => r.id).join() + riskMode;
  const fresh = order !== lastOrder;
  lastOrder = order;
  if ($('#risk-rows')) $('#risk-rows').innerHTML = shown.map((r, k) => {
    const lv = levelOf(scoreOf(r));
    return `<tr data-id="${esc(r.id)}" class="${r.id === selectedRow ? 'sel' : ''}${fresh ? ' rise' : ''}" style="--i:${k * 0.5}">
    <td><span class="dot" style="${lv ? `background:${RAMP[lv - 1]}` : ''}" title="${LEVEL[lv]}"></span></td>
    <td>${esc(r.label)}</td>${COLS[riskMode].map(([, f]) => `<td class="n">${f(r)}</td>`).join('')}</tr>`;
  }).join('');
  const m = nerves?.myenteric, s = nerves?.serosa;
  const pct = m && s && (m[1] + s[1]) ? Math.round((100 * (m[0] + s[0])) / (m[1] + s[1])) : null;
  $('#nerves').textContent = ''; // shown once, in Key figures
  report.set({ rows, nerves, selected: selectedRow });
}
$('#risk-rows')?.addEventListener('click', (e) => {
  const tr = e.target.closest('tr');
  if (!tr) return;
  select(tr.dataset.id);
});

// ================================================================== section
const sec = () => engine.setSection({ plane: $('#plane').value, fraction: Number($('#pos').value) });
$('#plane').addEventListener('change', sec);
$('#pos').addEventListener('input', sec);
function renderSection(s) {
  $('#plane').value = s.plane;
  $('#pos').value = s.fraction;
  fill($('#pos'));
  $('#o-pos').textContent = s.plane === 'balloon' ? `${Math.round((s.fraction - 0.5) * 60)} mm` : `${Math.round(s.fraction * 100)} %`;
}

// ================================================================== organs
function renderOrgans(list) {
  $('#organ-list').innerHTML = list.filter((s) => s.id !== 'stomach')
    .map((s) => `<li><label><input type="checkbox" data-id="${esc(s.id)}" ${s.visible ? 'checked' : ''}>${esc(s.label.replace(/ \/ .*/, ''))}</label></li>`).join('');
}
$('#organ-list').addEventListener('change', (e) => { if (e.target.dataset.id) engine.setVisible(e.target.dataset.id, e.target.checked); });

// ================================================================== risk markers
// Each structure at risk gets a dashed ring at its point nearest the balloon, sized and coloured by its level.
// Hover or focus shows the organ, its coldest temperature, the pressure on it and how far it is pressed in.
const pinLayer = $('#pins');
const pinEls = new Map();
const card = $('#risk-card');
// a solid point in the risk colour (no ring), a little larger for higher risk
const ringSvg = (lv) => `<svg viewBox="-34 -34 68 68" aria-hidden="true"><circle class="halo" r="${11 + lv}"/><circle class="core" r="${4.5 + lv * 0.6}"/></svg>`;
// at most three rings, Moderate or worse, never on top of each other: the table and the panel list the rest
function visiblePins() {
  const kept = [];
  const must = (p) => p.id === selectedRow || engine.highlights.has(p.id);
  const all = engine.pinScreens().filter((p) => p.level >= 2 || must(p)).sort((a, b) => must(b) - must(a) || b.level - a.level);
  for (const p of all) {
    if (kept.length >= 3 && !must(p)) continue;
    if (kept.some((k) => Math.hypot(k.x - p.x, k.y - p.y) < 46) && !must(p)) continue;
    kept.push(p);
  }
  return kept;
}
function cardFor(id, x, y) {
  const r = engine.riskRows?.find((q) => q.id === id);
  if (!r) { card.hidden = true; return; }
  const lv = levelOf(scoreOf(r));
  card.innerHTML = `<b>${esc(r.label.replace(/ \/ .*/, ''))}</b><em style="--c:${lv ? RAMP[lv - 1] : '#c9ccd1'}">${LEVEL[lv]}</em>
    <dl><dt>Coldest</dt><dd>${r.minT < 36.5 ? fmtT(r.minT) : 'Body temperature'}</dd>
    <dt>Pressure</dt><dd>${LEVEL[levelOf(r.pressure)]}${r.dentMm > 0.05 ? `, pressed in ${r.dentMm.toFixed(1)} mm` : ''}</dd>
    <dt>From the equator</dt><dd>${r.dist.toFixed(1)} mm</dd></dl>`;
  card.hidden = false;
  const W = pinLayer.clientWidth;
  card.style.left = `${x + 300 < W ? x + 44 : x - 316}px`;
  card.style.top = `${Math.max(8, y - 20)}px`;
}
function renderPins() {
  const seen = new Set();
  for (const p of visiblePins()) {
    seen.add(p.id);
    let el = pinEls.get(p.id);
    if (!el) {
      el = document.createElement('button');
      el.className = 'pin';
      el.type = 'button';
      el.addEventListener('click', () => select(p.id));
      el.addEventListener('pointerenter', () => { el.dataset.hover = '1'; });
      el.addEventListener('pointerleave', () => { delete el.dataset.hover; card.hidden = true; });
      el.addEventListener('focus', () => { el.dataset.hover = '1'; });
      el.addEventListener('blur', () => { delete el.dataset.hover; card.hidden = true; });
      pinLayer.append(el);
      pinEls.set(p.id, el);
    }
    if (el.dataset.level !== String(p.level)) { el.dataset.level = String(p.level); el.innerHTML = ringSvg(p.level); }
    el.style.setProperty('--c', RAMP[p.level - 1]);
    el.style.transform = `translate(${p.x}px, ${p.y}px)`;
    el.setAttribute('aria-label', p.text);
    el.classList.toggle('on', p.id === selectedRow);
    const hl = engine.highlights.get(p.id);
    el.classList.toggle('hl', !!hl);
    if (hl) el.style.setProperty('--hl', '#' + hl.c.getHexString());
    if (el.dataset.hover) cardFor(p.id, p.x, p.y);
  }
  for (const [id, el] of pinEls) if (!seen.has(id)) { if (el.dataset.hover) card.hidden = true; el.remove(); pinEls.delete(id); }
}
function select(id, exact = false) {
  selectedRow = exact ? id : selectedRow === id ? null : id;
  engine.showWitness(selectedRow);
  if (engine.riskRows) renderRisk({ rows: engine.riskRows, nerves: engine._nerveStats });
}
$('#report').addEventListener('click', (e) => { const b = e.target.closest('.r-row'); if (b) select(b.dataset.id); });
function place(el, p) {
  if (!p) { el.hidden = true; return; }
  el.hidden = false; el.textContent = p.text;
  el.style.left = `${p.x}px`; el.style.top = `${p.y}px`;
}

engine.on((type, data) => {
  if (type === 'view') {
    viewSeg.set(data);
    $('#s-section').hidden = data !== 'cutaway';
    $('#s-inside').hidden = data !== 'inside';
  }
  if (type === 'inside') insideSeg.set(data);
  if (type === 'loading') $('#load-state').hidden = !data;
  if (type === 'structures') renderOrgans(data);
  if (type === 'device') { renderDevice(data); report.set({ device: data }); }
  if (type === 'cooling') { renderCooling(data); report.set({ cooling: data }); }
  if (type === 'risk') renderRisk(data);
  if (type === 'highlight') { report.set({ highlights: data }); if (engine.riskRows) renderRisk({ rows: engine.riskRows, nerves: engine._nerveStats }); }
  if (type === 'section') renderSection(data);
  if (type === 'hover') {
    const t = $('#hover-tip');
    if (!data) { t.hidden = true; return; }
    t.hidden = false; t.textContent = data.label;
    t.style.left = `${data.x + 14}px`; t.style.top = `${data.y + 12}px`;
  }
  if (type === 'frame') { place($('#sel-label'), engine.labelScreen()); place($('#witness-label'), engine.witnessScreen()); renderPins(); }
});

// ================================================================== agent surface
// A small, stable API so a voice or chat agent can drive the page and read what it shows.
window.cryoUI = {
  setView: (v) => { engine.setView(v); viewSeg.set(v); },
  deploy: () => engine.deviceTo('deployed'),
  withdraw: () => engine.deviceTo('withdrawn'),
  cool: (on = true) => (on ? engine.startCooling() : engine.stopCooling()),
  setCoolTime: (s) => engine.setCoolTime(s),
  setBalloonSize: (k) => { $('#bsize').value = String(k); $('#bsize').dispatchEvent(new Event('input')); },
  setRiskMode: (m) => $(`#seg-risk button[data-risk="${m}"]`)?.click(),
  select: (id) => select(id),
  summary: () => report.summary(),
  rows: () => engine.riskRows ?? [],
  highlight: (ids, color) => engine.highlight(ids, color),
  clearHighlights: (ids) => engine.clearHighlights(ids),
};

// voice: the same actions, spoken (see voice-sim.js)
window.cryoVoice = simulationVoice({
  engine, report, backUrl: back,
  get caseName() { return $('#w-name').textContent || 'this case'; },
  getRiskMode: () => riskMode,
  setRiskMode: (m) => $(`#seg-risk button[data-risk="${m}"]`)?.click(),
  select: (id, exact) => select(id, exact),
  setView: (v) => window.cryoUI.setView(v),
  setInside: (r) => { engine.insidePreset(r); insideSeg.set(r); },
  setBalloonSize: (k) => window.cryoUI.setBalloonSize(k),
  freeze: (o) => freeze(o),
});

/** Deploy if needed, size the balloon, then cool (or jump to a cooling time). Used by voice and by ?run=freeze. */
async function freeze({ seconds, size } = {}) {
  const settled = async (stage) => {
    for (let i = 0; i < 240; i++) { const st = engine.device.status(); if (!st.playing && st.stage === stage) return true; await new Promise((r) => setTimeout(r, 150)); }
    return false;
  };
  if (engine.device.status().stage !== 'deployed') { engine.deviceTo('deployed'); if (!(await settled('deployed'))) return { done: false, message: 'The catheter did not reach the deployed stage.' }; }
  if (size) window.cryoUI.setBalloonSize(Math.min(130, Math.max(80, size)) / 100);
  if (seconds != null) engine.setCoolTime(Math.min(360, Math.max(0, seconds))); else if (!engine.cool.active) engine.startCooling();
  await new Promise((r) => setTimeout(r, 300));
  const c = engine.coolingState();
  return { done: true, catheter: 'deployed', balloonSizePercent: Math.round(engine.balloonSize * 100), cooling: c.active, timeS: Math.round(c.t), equatorC: Math.round(c.equatorT) };
}

const arrival = new URLSearchParams(location.search);
engine.load('./assets/').then(async () => {
  engine.setXray({});
  engine.setRiskMode('both');
  renderDevice(engine.device.status());
  renderCooling(engine.coolingState());
  report.set({ device: engine.device.status(), cooling: engine.coolingState() });
  // arriving from the CT page by voice: keep the conversation going and carry out what was asked there
  if (arrival.get('voice') === '1') window.cryoVoice.resume();
  const run = arrival.get('run');
  if (run === 'deploy' || run === 'freeze') {
    if (engine.view === 'anatomy') window.cryoUI.setView('cutaway');
    if (run === 'deploy') { engine.deviceTo('deployed'); } else {
      const r = await freeze({ seconds: arrival.has('t') ? Number(arrival.get('t')) : undefined, size: arrival.has('size') ? Number(arrival.get('size')) : undefined });
      window.cryoVoice.announce(r.done ? `The balloon is deployed in the fundus and ${r.cooling ? 'cooling has started' : `the freeze is shown at ${r.timeS} seconds`}; the equator is at ${r.equatorC} degrees Celsius.` : r.message);
    }
    history.replaceState(null, '', `${location.pathname}?case=${encodeURIComponent(fromCase)}`);
  }
}).catch((err) => {
  console.error(err);
  const st = $('#load-state');
  st.hidden = false;
  st.textContent = 'The anatomy did not load. ';
  const b = document.createElement('button');
  b.className = 'btn quiet sm';
  b.textContent = 'Reload';
  b.addEventListener('click', () => location.reload());
  st.append(b);
});
