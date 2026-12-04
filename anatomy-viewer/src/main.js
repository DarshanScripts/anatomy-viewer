import { Engine, VIEWS } from './engine.js';
import { STAGES, STAGE_LABEL } from './device.js';

const $ = (s) => document.querySelector(s);
const engine = new Engine($('#viewport'));
window.cryostudio = engine; // handy for the console and for scripted checks

const VIEW_TAG = {
  anatomy: '',
  xray: 'Digitally reconstructed radiograph',
  cutaway: 'Cutaway · wall layers capped at the section',
  inside: 'Inside stomach · Illustrative lining',
};
const KIND_LABEL = { organ: 'Organs', vessel: 'Vessels', nerve: 'Nerves', context: 'Context', bone: 'Skeleton' };

// ---------------------------------------------------------------- views
for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => engine.setView(b.dataset.view));
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input,select,textarea')) return;
  const i = Number(e.key) - 1;
  if (VIEWS[i]) engine.setView(VIEWS[i]);
  if (e.key === 'Escape' && !$('#drawer').hidden) closeDrawer();
});
$('#btn-reset').addEventListener('click', () => engine.resetView());
for (const b of document.querySelectorAll('[data-inside]')) b.addEventListener('click', () => engine.insidePreset(b.dataset.inside));

engine.on((type, data) => {
  if (type === 'view') {
    for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === data));
    $('#view-tag').textContent = VIEW_TAG[data];
    $('#xray-tag').hidden = data !== 'xray';
    $('#g-section').hidden = data !== 'cutaway';
    $('#g-xray').hidden = data !== 'xray';
    $('#g-inside').hidden = data !== 'inside';
    $('#btn-reset').textContent = data === 'inside' ? 'Reset viewpoint' : 'Reset view';
    $('#strip-status').textContent = data === 'inside'
      ? 'Drag to look around · scroll or W/S to move through the lumen'
      : data === 'xray' ? 'Drag to rotate the C-arm · scroll to zoom' : 'Drag to orbit · scroll to zoom · click an organ to select';
  }
  if (type === 'loading') $('#load-state').hidden = !data;
  if (type === 'structures') renderStructures(data);
  if (type === 'select') renderSelection(data);
  if (type === 'hover') {
    const t = $('#hover-tip');
    if (!data) { t.hidden = true; return; }
    t.hidden = false; t.textContent = data.label;
    t.style.left = data.x + 14 + 'px'; t.style.top = data.y + 12 + 'px';
  }
  if (type === 'device') renderDevice(data);
  if (type === 'section') {
    $('#plane').value = data.plane; $('#pos').value = data.fraction; $('#flip').checked = data.flip;
    $('#o-pos').textContent = `${Math.round(data.fraction * 100)}%`;
  }
  if (type === 'cooling') renderCooling(data);
  if (type === 'frame') { placeLabel(); orient(); }
});

// ---------------------------------------------------------------- structures drawer
const drawer = $('#drawer');
function openDrawer() { drawer.hidden = false; $('#btn-structures').setAttribute('aria-expanded', 'true'); $('#struct-list button')?.focus(); }
function closeDrawer() { drawer.hidden = true; $('#btn-structures').setAttribute('aria-expanded', 'false'); $('#btn-structures').focus(); }
$('#btn-structures').addEventListener('click', () => (drawer.hidden ? openDrawer() : closeDrawer()));
$('#drawer-close').addEventListener('click', closeDrawer);

function renderStructures(list) {
  const ul = $('#struct-list');
  const sel = engine.selected;
  ul.replaceChildren();
  for (const kind of ['organ', 'vessel', 'nerve', 'context', 'bone']) {
    const items = list.filter((s) => s.kind === kind);
    if (!items.length) continue;
    const h = document.createElement('li'); h.className = 'kind'; h.textContent = KIND_LABEL[kind]; ul.append(h);
    for (const s of items) {
      const li = document.createElement('li');
      if (s.id === sel) li.className = 'sel';
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = s.visible; cb.setAttribute('aria-label', `Show ${s.label}`);
      cb.addEventListener('change', () => engine.setVisible(s.id, cb.checked));
      const b = document.createElement('button');
      b.textContent = s.label;
      b.addEventListener('click', () => engine.select(s.id));
      li.append(cb, b);
      ul.append(li);
    }
  }
  $('#btn-restore').hidden = !engine.isolated;
}
function renderSelection(sel) {
  renderStructures(engine.listStructures());
  const tools = $('#sel-tools');
  const known = sel && engine.structures.has(sel.id);
  tools.hidden = !known;
  $('#sel-label').hidden = !sel;
  if (!known) return;
  const s = engine.structures.get(sel.id);
  $('#sel-name').textContent = sel.label;
  $('#sel-src').textContent = sel.source;
  $('#opacity').value = s.opacity;
}
$('#opacity').addEventListener('input', (e) => engine.selected && engine.setOpacity(engine.selected, Number(e.target.value)));
$('#btn-focus').addEventListener('click', () => engine.selected && engine.focus(engine.selected));
$('#btn-isolate').addEventListener('click', () => engine.selected && engine.isolate(engine.selected));
$('#btn-restore').addEventListener('click', () => engine.restore());

function placeLabel() {
  const el = $('#sel-label');
  const p = engine.labelScreen();
  if (!p) { el.hidden = true; return; }
  el.hidden = false; el.textContent = p.text;
  el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
}
let lastOrient = '';
function orient() {
  if (!engine.camera) return;
  const d = engine.camera.getWorldDirection(engine.camera.position.clone()).negate();
  const lr = d.x > 0.35 ? 'patient left side' : d.x < -0.35 ? 'patient right side' : '';
  const ap = d.z > 0.35 ? 'anterior' : d.z < -0.35 ? 'posterior' : '';
  const si = d.y > 0.5 ? 'superior' : d.y < -0.5 ? 'inferior' : '';
  const txt = 'Viewing from ' + ([ap, lr, si].filter(Boolean).join(', ') || 'oblique') + '\n↑ superior';
  if (txt !== lastOrient) { $('#orient').textContent = txt; lastOrient = txt; }
}

// ---------------------------------------------------------------- device
const stagesEl = $('#stages');
for (const s of STAGES) { const li = document.createElement('li'); li.dataset.stage = s; li.textContent = STAGE_LABEL[s]; stagesEl.append(li); }
$('#btn-deploy').addEventListener('click', () => engine.deviceTo('deployed'));
$('#btn-withdraw').addEventListener('click', () => engine.deviceTo('withdrawn'));
$('#btn-pause').addEventListener('click', () => (engine.device.status().paused ? engine.device.resume() : engine.device.pause()));
$('#btn-next').addEventListener('click', () => engine.device.next());
$('#btn-stop').addEventListener('click', () => engine.device.stop());

function renderDevice(s) {
  const cur = STAGES.indexOf(s.stage);
  for (const li of stagesEl.children) {
    const i = STAGES.indexOf(li.dataset.stage);
    li.className = i === cur ? 'cur' : i < cur ? 'done' : '';
    if (s.playing && li.dataset.stage === s.step) li.className = 'run';
  }
  $('#btn-deploy').hidden = s.stage === 'deployed' && !s.playing;
  $('#btn-deploy').disabled = s.playing;
  $('#btn-withdraw').hidden = s.stage === 'withdrawn' && !s.playing;
  $('#btn-withdraw').disabled = s.playing;
  $('#strip-play').hidden = !s.playing;
  $('#btn-pause').textContent = s.paused ? 'Resume' : 'Pause';
  const deployed = s.stage === 'deployed' && !s.playing;
  $('#btn-cool').disabled = !deployed;
  $('#cool-hint').textContent = deployed ? 'Cryogen cools the balloon; the freeze front grows into the fundic wall.' : 'Deploy the balloon to start cooling.';
  if (s.playing) $('#strip-status').textContent = `Device: ${STAGE_LABEL[s.step] ?? ''}${s.paused ? ' (paused)' : '…'}`;
  else if (engine.view !== 'inside') $('#strip-status').textContent = `Device: ${STAGE_LABEL[s.stage]}`;
}

// ---------------------------------------------------------------- cooling
$('#btn-cool').addEventListener('click', () => (engine.cool.active ? engine.stopCooling() : engine.startCooling()));
$('#btn-lesion-reset').addEventListener('click', () => engine.resetLesion());
$('#depth').addEventListener('input', (e) => { engine.setCooling({ maxDepth: Number(e.target.value) }); $('#o-depth').textContent = `${Number(e.target.value).toFixed(1)} mm`; });
$('#speed').addEventListener('input', (e) => { engine.setCooling({ speed: Number(e.target.value) }); $('#o-speed').textContent = `×${e.target.value}`; });
const pct = (a) => (a && a[1] ? `${Math.round((100 * a[0]) / a[1])} %` : '–');
function renderCooling(c) {
  $('#btn-cool').textContent = c.active ? 'Stop cooling' : 'Start cooling';
  $('#btn-lesion-reset').disabled = c.lesion <= 0 || c.active;
  $('#r-time').textContent = `${Math.round(c.t)} s`;
  $('#r-front').textContent = c.depth > 0.01 ? `${c.depth.toFixed(1)} mm` : '–';
  $('#r-lesion').textContent = c.lesion > 0.01 ? `${c.lesion.toFixed(1)} mm` : '–';
  $('#r-ser').textContent = pct(c.nerves?.serosa);
  $('#r-myn').textContent = pct(c.nerves?.myenteric);
}

// ---------------------------------------------------------------- section, radiograph, display
const sec = () => engine.setSection({ plane: $('#plane').value, fraction: Number($('#pos').value), flip: $('#flip').checked });
$('#plane').addEventListener('change', sec);
$('#pos').addEventListener('input', (e) => { $('#o-pos').textContent = `${Math.round(e.target.value * 100)}%`; sec(); });
$('#flip').addEventListener('change', sec);
$('#contrast').addEventListener('change', (e) => engine.setXray({ contrast: e.target.value }));
$('#x-thorax').addEventListener('change', (e) => engine.setXray({ thorax: e.target.checked }));
$('#x-bones').addEventListener('change', (e) => engine.setXray({ bones: e.target.checked }));
$('#d-nerves').addEventListener('change', (e) => engine.setDisplay({ serosalNerves: e.target.checked }));
$('#d-plexus').addEventListener('change', (e) => engine.setDisplay({ plexus: e.target.checked }));
$('#d-see').addEventListener('change', (e) => engine.setDisplay({ seeThrough: e.target.checked }));

$('#btn-shot').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = engine.snapshot();
  a.download = `cryostudio-${engine.view}.png`;
  a.click();
});

engine.load('./assets/').then(() => {
  engine.setXray({});
  renderDevice(engine.device.status());
  renderCooling(engine.coolingState());
}).catch((err) => {
  console.error(err);
  const st = $('#load-state');
  st.hidden = false;
  st.innerHTML = 'Anatomy failed to load. <button id="retry">Retry</button>';
  $('#retry').addEventListener('click', () => location.reload());
});
