import rough from '../vendor/rough/rough.esm.js';
import { RAMP, levelOf } from './thermal.js';

/**
 * Right-hand panel: the key figures of the current state and the structures at risk, sketched with
 * Rough.js. Everything shown is also returned by `summary()`, so an agent can read it without the DOM.
 */
const LEVEL = ['None', 'Low', 'Moderate', 'High', 'Severe'];
const fmtT = (t) => `${t < -0.5 ? '−' : ''}${Math.abs(Math.round(t))} °C`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (l) => l.replace(/ \/ .*/, '');

export class Report {
  constructor(root) {
    this.root = root;
    this.state = { cooling: null, rows: [], nerves: null, mode: 'both', size: 1 };
    this.pending = false;
    new ResizeObserver(() => this.schedule()).observe(root);
  }

  set(part) { Object.assign(this.state, part); this.schedule(); }

  schedule() {
    if (this.pending) return;
    this.pending = true;
    setTimeout(() => { this.pending = false; this.draw(); }, 200);
  }

  scoreOf(r) {
    const m = this.state.mode;
    return m === 'cold' ? r.cold : m === 'pressure' ? r.pressure : m === 'off' ? 0 : Math.max(r.cold, r.pressure);
  }

  summary() {
    const { cooling: c, rows, nerves, size } = this.state;
    const m = nerves?.myenteric, s = nerves?.serosa;
    const nervesPct = m && s && (m[1] + s[1]) ? Math.round((100 * (m[0] + s[0])) / (m[1] + s[1])) : 0;
    const nearest = [...rows].sort((a, b) => a.dist - b.dist)[0] ?? null;
    const dent = rows.reduce((x, r) => Math.max(x, r.dentMm || 0), 0);
    const atRisk = rows.filter((r) => levelOf(this.scoreOf(r)) > 0).sort((a, b) => this.scoreOf(b) - this.scoreOf(a))
      .map((r) => ({ id: r.id, label: short(r.label), level: LEVEL[levelOf(this.scoreOf(r))], distanceMm: +r.dist.toFixed(1),
        coldestC: Math.round(r.minT), pressure: LEVEL[levelOf(r.pressure)], indentMm: +(r.dentMm || 0).toFixed(1) }));
    return { equatorC: c ? Math.round(c.equatorT) : 37, coolingS: c ? Math.round(c.t) : 0, nervesPct, balloonSizePct: Math.round(size * 100),
      nearest: nearest && { label: short(nearest.label), distanceMm: +nearest.dist.toFixed(1) }, maxIndentMm: +dent.toFixed(1), atRisk };
  }

  draw() {
    const S = this.summary();
    const figs = [
      ['Equator', fmtT(S.equatorC), S.equatorC < 0],
      ['Nerves ablated', `${S.nervesPct} %`],
      ['Nearest organ', S.nearest ? `${S.nearest.label}` : '–', false, S.nearest ? `${S.nearest.distanceMm} mm away` : ''],
      ['Wall pressed in', S.maxIndentMm > 0.05 ? `${S.maxIndentMm} mm` : 'None'],
    ];
    const host = this.root.querySelector('#r-figs');
    host.innerHTML = figs.map(([k, v, cold, sub], i) => `<div class="r-fig"><svg data-i="${i}"></svg><span>${esc(k)}</span><b class="${cold ? 'cold' : ''}">${esc(v)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`).join('');
    for (const el of host.querySelectorAll('svg')) {
      const w = el.parentElement.clientWidth || 120, h = el.parentElement.clientHeight || 60;
      el.setAttribute('viewBox', `0 0 ${w} ${h}`);
      el.append(rough.svg(el).rectangle(1.5, 1.5, w - 3, h - 3, { seed: 60 + Number(el.dataset.i), roughness: 0.9, bowing: 0.8, stroke: '#b9bdc3' }));
    }

    const risk = this.root.querySelector('#r-risk');
    if (this.state.mode === 'off') { risk.innerHTML = '<p class="r-empty">Risk display is off.</p>'; return; }
    if (!S.atRisk.length) { risk.innerHTML = '<p class="r-empty">No structure at risk. Deploy the balloon and start cooling.</p>'; return; }
    const m = this.state.mode;
    risk.innerHTML = S.atRisk.slice(0, 6).map((r, i) => {
      const detail = m === 'cold' ? fmtT(r.coldestC) : m === 'pressure' ? (r.indentMm ? `pressed ${r.indentMm} mm` : r.pressure) : `${fmtT(r.coldestC)}, ${r.pressure.toLowerCase()} pressure`;
      const hl = this.state.highlights?.find((h) => h.id === r.id);
      return `<button class="r-row${r.id === this.state.selected ? ' sel' : ''}${hl ? ' hl' : ''}"${hl ? ` style="--hl:${hl.color}"` : ''} data-id="${esc(r.id)}" type="button" aria-pressed="${r.id === this.state.selected}"><span>${esc(r.label)}</span><em>${esc(r.level)}</em><small>${esc(detail)}, ${r.distanceMm} mm</small><svg data-i="${i}"></svg></button>`;
    }).join('');
    for (const el of risk.querySelectorAll('svg')) {
      const r = S.atRisk[Number(el.dataset.i)];
      const row = this.state.rows.find((x) => x.id === r.id);
      const sc = Math.min(1, this.scoreOf(row)), lv = levelOf(sc);
      const w = el.parentElement.clientWidth || 240;
      el.setAttribute('viewBox', `0 0 ${w} 14`);
      const rc = rough.svg(el);
      el.append(rc.rectangle(1, 2, w - 2, 10, { seed: 80 + Number(el.dataset.i), roughness: 0.8, stroke: '#c9ccd1' }));
      el.append(rc.rectangle(1, 2, Math.max(6, (w - 2) * sc), 10, { seed: 90 + Number(el.dataset.i), roughness: 0.8, stroke: 'none', fill: RAMP[lv - 1], fillStyle: 'zigzag', hachureGap: 3, fillWeight: 1.4 }));
    }
  }
}
