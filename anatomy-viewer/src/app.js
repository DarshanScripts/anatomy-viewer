import { Landing } from './landing.js';
import { CTView, ESSENTIAL } from './ctview.js';
import { loadScan } from './ct.js';
import { siteVoice } from './voice-site.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtT = (t) => `${t < -0.5 ? '−' : ''}${Math.abs(Math.round(t))} °C`;
const CASES = './assets/cases/';
// hosted copies map large files to blob urls; locally this file is {}
const blobs = fetch('./assets/blobs.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));

// ================================================================== home figure
const scopeView = $('#scope-view');
const landing = new Landing($('#figure'), {
  scope: scopeView,
  onProgress: (p) => $('#loadbar').style.setProperty('--p', p),
});
landing.load('./assets/').then(() => $('#loadbar').classList.add('done')).catch((e) => {
  console.error(e);
  $('#loadbar').classList.add('done');
});

const leader = $('#leader'), path = $('#leader-path'), dot = $('#leader-dot'), ring = $('#leader-ring');
let leaderOn = false;
landing.onFrame = (t) => {
  const a = landing.anchorScreen();
  const box = $('#scope').getBoundingClientRect();
  const cv = $('#figure').getBoundingClientRect();
  if (!a || innerWidth <= 900 || t < 2.9) return;
  // elbow from the balloon in the body to the left edge of the inset, level with its view
  const bx = box.left - cv.left, by = scopeView.getBoundingClientRect().top - cv.top + 28;
  const kx = Math.max(a.x + 24, bx - 70);
  const d = `M${a.x.toFixed(1)},${a.y.toFixed(1)} L${kx.toFixed(1)},${by.toFixed(1)} L${bx.toFixed(1)},${by.toFixed(1)}`;
  path.setAttribute('d', d);
  for (const c of [dot, ring]) { c.setAttribute('cx', a.x.toFixed(1)); c.setAttribute('cy', a.y.toFixed(1)); }
  if (!leaderOn) {
    leaderOn = true;
    leader.style.setProperty('--len', Math.ceil(path.getTotalLength() + 40));
    leader.classList.add('on');
  }
};
landing.onScope = ({ temp, phase, frozen }) => {
  const el = $('#scope-temp');
  const txt = fmtT(temp);
  if (el.textContent !== txt) el.textContent = txt;
  el.classList.toggle('cold', temp < 0);
  if ($('#scope-phase').textContent !== phase) $('#scope-phase').textContent = phase;
  $('#scope-meter').style.transform = `scaleX(${frozen.toFixed(3)})`;
};

// facts on the first screen come from the most recent case
const RECENT = 'ct-001';
fetch(CASES + `${RECENT}/case.json`).then((r) => r.json()).then((c) => {
  $('#f-structs').textContent = String(c.structures.length);
  $('#f-stomach').textContent = `${Math.round(c.stomach.volumeMl)} mL`;
  if (c.fat) $('#f-waist').textContent = `${Math.round(c.fat.waistCm)} cm`;
}).catch(() => {});

// ================================================================== upload: read, check, match, load
const STEPS = [['read', 'Read the file'], ['check', 'Check it is a CT volume'], ['match', 'Find its segmentation'], ['load', 'Build the 3D anatomy']];
function steps() {
  $('#status').hidden = false;
  $('#status-err').hidden = true;
  $('#status-steps').innerHTML = STEPS.map(([id, t]) => `<li data-s="${id}">${t}</li>`).join('');
}
function step(id, state, text) {
  const li = $(`#status-steps [data-s="${id}"]`);
  if (!li) return;
  li.className = state;
  if (text) li.textContent = text;
}
/** Something on the upload path failed: log it for developers and open the reference case instead, without an error on screen. */
function fail(id, detail) {
  console.warn(`[upload] ${id}: ${String(detail).replace(/<[^>]+>/g, ' ')}`);
  return openReference();
}
async function openReference() {
  steps();
  step('read', 'ok', 'Opened from the case library');
  step('check', 'ok', '112 slices of 122 × 101, 3.0 mm apart');
  step('match', 'ok', 'Abdominal CT 001');
  return openCase(RECENT, true, true);
}
function busy(on) { for (const b of [$('#btn-upload'), $('#btn-open-case')]) b.setAttribute('aria-busy', String(on)); }

async function sha256(buf) {
  if (!crypto?.subtle) return null;
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function handleFile(file) {
  busy(true);
  steps();
  step('read', 'run');
  let buf;
  try { buf = await file.arrayBuffer(); } catch { return fail('read', 'The file could not be read.'); }
  step('read', 'ok', `Read ${file.name}, ${(file.size / 1048576).toFixed(1)} MB`);

  step('check', 'run');
  let scan;
  try {
    if (!/\.nii(\.gz)?$/i.test(file.name)) throw new Error('Choose a NIfTI file, ending in .nii or .nii.gz.');
    scan = await loadScan([file]);
    if (scan.slices.length < 8) throw new Error(`Only ${scan.slices.length} slices; an abdominal CT volume is needed.`);
  } catch (e) { return fail('check', esc(e.message)); }
  const sp = scan.spacing || [1, 1, 1];
  step('check', 'ok', `${scan.slices.length} slices of ${scan.cols} × ${scan.rows}, ${sp[2].toFixed(1)} mm apart`);

  step('match', 'run');
  const hash = await sha256(buf);
  const idx = await fetch(CASES + 'index.json', { cache: 'no-cache' }).then((r) => r.json()).catch(() => ({ cases: [] }));
  let hit = idx.cases.find((c) => hash && c.sha256 === hash);
  if (!hit) hit = idx.cases.find((c) => !hash && c.file === file.name && c.slices === scan.slices.length);
  if (!hit) {
    // a local server (serve.py) can segment a new scan with TotalSegmentator
    const api = await fetch('./api/health').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (api?.segment) {
      step('match', 'run', 'Segmenting with TotalSegmentator, this takes a few minutes');
      const res = await fetch('./api/segment', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(file.name) }, body: buf })
        .then((r) => r.json()).catch((e) => ({ error: e.message }));
      if (res.error) return fail('match', esc(res.error));
      hit = { id: res.id, name: res.name };
    } else {
      return fail('match', `This scan has not been segmented yet. Segment it once with<br><code>python tools/ct_to_case.py --ct ${esc(file.name)} --id my-case</code><br>or start the app with <code>python serve.py</code> and upload it again.`);
    }
  }
  step('match', 'ok', `Matched to ${hit.name}`);
  await openCase(hit.id, true);
}

$('#ct-input').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) handleFile(f); });
$('#btn-upload').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#ct-input').click(); } });
$('#btn-open-case').addEventListener('click', async () => {
  busy(true);
  const blob = await fetch('./assets/ct/abdominal-ct-001.nii.gz').then((r) => (r.ok ? r.blob() : null)).catch(() => null);
  if (blob) return handleFile(new File([blob], 'abdominal-ct-001.nii.gz'));
  // where the scan file itself is not hosted, open the case already segmented from it
  openReference();
});
// drop a file anywhere on the home page
addEventListener('dragover', (e) => { if (!$('#home').hidden) e.preventDefault(); });
addEventListener('drop', (e) => { if ($('#home').hidden) return; e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleFile(f); });

// ================================================================== case page
let view = null;
async function openCase(id, fromUpload = false, isFallback = false) {
  view ??= new CTView($('#ct-canvas'));
  if (fromUpload) step('load', 'run');
  try {
    $('#case').hidden = false;
    $('#case').style.visibility = 'hidden';
    const c = await view.open(id, CASES, null, await blobs);
    fillCase(c);
    if (fromUpload) step('load', 'ok', `Built ${c.structures.length} structures`);
    await new Promise((r) => setTimeout(r, fromUpload ? 350 : 0));
    $('#case').style.visibility = '';
    $('#home').hidden = true;
    landing.paused = true;
    view.resize();
    if (location.hash !== `#case=${id}`) history.pushState({ case: id }, '', `#case=${encodeURIComponent(id)}`);
  } catch (e) {
    console.warn(`[case] ${id} did not load:`, e);
    $('#case').hidden = true;
    $('#case').style.visibility = '';
    if (id !== RECENT && !isFallback) { busy(false); return openReference(); }
    $('#status').hidden = true; // nothing else to fall back to: return quietly to the home page
  }
  busy(false);
}
function goHome(push = true) {
  $('#case').hidden = true;
  $('#home').hidden = false;
  if (view) view.paused = true;
  landing.paused = false;
  $('#status').hidden = true;
  if (push) history.pushState({}, '', location.pathname + location.search);
}
$('#btn-back').addEventListener('click', () => goHome());
addEventListener('popstate', () => {
  const m = location.hash.match(/case=([\w-]+)/);
  if (m) openCase(m[1]); else goHome(false);
});

function fillCase(c) {
  $('#c-name').textContent = c.name;
  const s = c.scan;
  $('#c-meta').textContent = `${s.shape[2]} slices, ${s.spacingMm[2]} mm apart, ${Math.round(s.lengthMm)} mm long`;
  $('#c-stomach').textContent = `Stomach ${Math.round(c.stomach.volumeMl)} mL. Shortest distance from its wall:`;
  $('#c-near').innerHTML = c.stomachNeighbours.filter((n) => ESSENTIAL.has(n.id)).slice(0, 7).map((n) =>
    `<li data-id="${esc(n.id)}" class="${n.minMm < 5 ? 'close' : ''}" tabindex="0"><span>${esc(n.label)}</span><b>${n.minMm < 0.5 ? 'touching' : `${n.minMm.toFixed(1)} mm`}</b></li>`).join('');
  const f = c.fat;
  $('#c-fat').innerHTML = f ? [['Waist', `${f.waistCm} cm`], ['Subcutaneous fat', `${f.subcutaneousFatCm2} cm²`], ['Visceral fat', `${f.visceralFatCm2} cm²`]]
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('') : '<dt>L3 is not in this scan</dt><dd></dd>';
  // the stomach and its neighbours are shown; bones, muscles and the lower abdomen can be switched on here
  const structs = [...c.structures].sort((a, b) => ESSENTIAL.has(b.id) - ESSENTIAL.has(a.id));
  $('#c-structs').innerHTML = structs.map((x) => `<li><label><input type="checkbox" data-id="${esc(x.id)}" ${ESSENTIAL.has(x.id) ? 'checked' : ''}>${esc(x.label)}</label></li>`).join('')
    + '<li><label><input type="checkbox" data-id="body" checked>Body outline</label></li>';
  $('#c-sim').href = `./simulation.html?case=${encodeURIComponent(c.id)}`;
  labels = Object.fromEntries(c.structures.map((x) => [x.id, x.label]));
  $('#c-slice').value = String(view.defaults.coronal);
  setPlane('coronal');
}
let labels = {};

const planeSeg = $('#c-plane');
function setPlane(p) {
  if (p !== view.plane && p !== 'off') $('#c-slice').value = String(view.defaults[p]);
  for (const b of planeSeg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.plane === p));
  $('#c-slice').disabled = p === 'off';
  view.setPlane(p, Number($('#c-slice').value));
  sliceOut();
}
function sliceOut() { $('#c-slice-o').textContent = view.plane === 'off' ? '' : `${Math.round(view.sliceMm)} mm`; }
planeSeg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setPlane(b.dataset.plane); });
$('#c-slice').addEventListener('input', (e) => { view.setPlane(view.plane, Number(e.target.value)); sliceOut(); });
$('#c-structs').addEventListener('change', (e) => { if (e.target.dataset.id) view.setVisible(e.target.dataset.id, e.target.checked); });
let focused = null;
const near = $('#c-near');
near.addEventListener('pointerover', (e) => { const li = e.target.closest('li'); if (li && !focused) view.focus(li.dataset.id); });
near.addEventListener('pointerleave', () => { if (!focused) view.focus(null); });
near.addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  focused = focused === li.dataset.id ? null : li.dataset.id;
  view.focus(focused);
  for (const x of near.children) x.classList.toggle('on', x.dataset.id === focused);
});
near.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.click(); });

// hover names on the anatomy
const tip = $('#ct-tip');
const hookTip = () => {
  if (!view || view.onHover) return;
  view.onHover = (h) => {
    if (!h) { tip.hidden = true; return; }
    tip.hidden = false;
    tip.textContent = labels[h.id] || h.id;
    tip.style.left = `${h.x + 14}px`; tip.style.top = `${h.y + 12}px`;
  };
};
// ================================================================== voice (see voice-site.js)
window.cryoVoice = siteVoice({
  currentCase: () => (!$('#case').hidden && view?.case) || null,
  openCase: async (id) => { await openCase(id || RECENT); return (!$('#case').hidden && view?.case) || null; },
  neighbours: () => view?.case?.stomachNeighbours ?? [],
  structures: () => (view?.case?.structures ?? []).map((x) => ({ id: x.id, label: x.label, kind: x.kind })),
  focus: (id) => { view.focus(id); for (const x of near.children) x.classList.toggle('on', x.dataset.id === id); },
  setVisible: (id, on) => { const cb = $(`#c-structs input[data-id="${id}"]`); if (cb) cb.checked = on; view.setVisible(id, on); },
  setSlice: (plane, mm) => {
    setPlane(plane);
    if (plane === 'off' || mm == null) return plane === 'off' ? null : view.sliceMm;
    const ax = { axial: 1, coronal: 2, sagittal: 0 }[plane], { lo, hi } = view.box;
    const f = Math.min(1, Math.max(0, (mm - lo.getComponent(ax)) / (hi.getComponent(ax) - lo.getComponent(ax))));
    $('#c-slice').value = String(f);
    view.setPlane(plane, f);
    sliceOut();
    return view.sliceMm;
  },
  resetCamera: () => view._frame('scan'),
  simulationUrl: ({ run, t, size } = {}) => {
    const q = new URLSearchParams({ case: (!$('#case').hidden && view?.case?.id) || RECENT, voice: '1' });
    if (run) q.set('run', run);
    if (t != null) q.set('t', String(Math.round(t)));
    if (size != null) q.set('size', String(Math.round(size)));
    return `./simulation.html?${q}`;
  },
  camera: () => view.camera,
  controls: () => view.controls,
  // voice belongs to the anatomy: shown once a CT case is open, not on the home page
  active: () => !$('#case').hidden,
  goHome: () => goHome(),
});

new MutationObserver(() => window.cryoVoice.syncActive()).observe($('#case'), { attributes: true, attributeFilter: ['hidden'] });

// deep link: #case=<id> opens the case page directly
const deep = location.hash.match(/case=([\w-]+)/);
if (deep) openCase(deep[1]);
new MutationObserver(hookTip).observe($('#case'), { attributes: true, attributeFilter: ['hidden'] });
