// Small animation kit on Motion (vendored UMD build, window.Motion).
// Patterns after Animate UI / Magic UI: blur-in text, spring stagger, number ticker, sliding tab pill.
const M = window.Motion;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = [0.22, 1, 0.36, 1];

export function animate(el, kf, opts = {}) {
  if (!M || reduced) {
    for (const [k, v] of Object.entries(kf)) {
      const last = Array.isArray(v) ? v[v.length - 1] : v;
      for (const e of [].concat(el)) {
        if (k === 'y' || k === 'x' || k === 'scale') e.style.transform = '';
        else e.style[k] = typeof last === 'number' && k !== 'opacity' ? `${last}px` : last;
      }
    }
    return { finished: Promise.resolve() };
  }
  return M.animate(el, kf, { ease: EASE, ...opts });
}

/** Split a heading into words and blur them in one after another. */
export function blurText(el, delay = 0) {
  const words = el.textContent.split(/(\s+)/);
  el.innerHTML = words.map((w) => (/\s+/.test(w) ? w : `<span class="w">${w.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</span>`)).join('');
  const spans = el.querySelectorAll('.w');
  if (!M || reduced) return;
  for (const s of spans) s.style.opacity = '0';
  M.animate(spans, { opacity: [0, 1], filter: ['blur(10px)', 'blur(0px)'], y: [14, 0] },
    { duration: 0.8, delay: M.stagger(0.07, { startDelay: delay }), ease: EASE });
}

/** Spring-rise a set of elements in sequence. */
export function rise(els, delay = 0, distance = 16) {
  els = [...els];
  if (!M || reduced || !els.length) return;
  for (const e of els) e.style.opacity = '0';
  M.animate(els, { opacity: [0, 1], y: [distance, 0], scale: [0.985, 1] },
    { delay: M.stagger(0.06, { startDelay: delay }), type: 'spring', stiffness: 240, damping: 26 });
}

/** Count a number toward `to` (Magic UI number-ticker). */
export function ticker(el, to, { decimals = 0, suffix = '' } = {}) {
  const from = Number(el.dataset.v ?? to);
  el.dataset.v = String(to);
  const fmt = (v) => `${v.toFixed(decimals)}${suffix}`;
  if (!M || reduced || !Number.isFinite(from) || from === to) { el.textContent = fmt(to); return; }
  M.animate(from, to, { duration: 0.6, ease: EASE, onUpdate: (v) => { el.textContent = fmt(v); } });
}

/** A segmented control whose white pill slides to the pressed button. */
export function segmented(seg, onChange) {
  const pill = document.createElement('span');
  pill.className = 'pill-bg';
  seg.prepend(pill);
  const place = (instant) => {
    const b = seg.querySelector('button[aria-pressed="true"]');
    if (!b) return;
    const x = b.offsetLeft, w = b.offsetWidth;
    if (instant || !M || reduced || !pill.dataset.ready) { pill.style.transform = `translateX(${x}px)`; pill.style.width = `${w}px`; pill.dataset.ready = '1'; return; }
    M.animate(pill, { x, width: w }, { type: 'spring', stiffness: 380, damping: 32 });
  };
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.getAttribute('aria-pressed') === 'true') return;
    for (const x of seg.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    place(false);
    onChange?.(b.dataset.v ?? b.dataset.view ?? b.dataset.risk ?? b.dataset.win ?? b.dataset.inside, b);
  });
  new ResizeObserver(() => place(true)).observe(seg);
  requestAnimationFrame(() => place(true));
  return {
    set(value) {
      for (const x of seg.querySelectorAll('button')) {
        const v = x.dataset.v ?? x.dataset.view ?? x.dataset.risk ?? x.dataset.win ?? x.dataset.inside;
        x.setAttribute('aria-pressed', String(v === value));
      }
      place(false);
    },
    value() { const b = seg.querySelector('button[aria-pressed="true"]'); return b?.dataset.v; },
  };
}

export function toast(text) {
  const host = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  host.append(t);
  animate(t, { opacity: [0, 1], y: [12, 0] }, { duration: 0.35 });
  setTimeout(() => animate(t, { opacity: [1, 0], y: [0, 8] }, { duration: 0.3 }).finished.then(() => t.remove()), 2600);
}
