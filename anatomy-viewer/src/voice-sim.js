import { createVoice, matchName, RULES, moveCamera, CAMERA_TOOL } from './voice.js';
import { levelOf } from './thermal.js';

/**
 * Voice tools for the balloon simulation. Every tool acts on the live engine and returns what the page
 * now shows; risk answers come from the same rows as the panel and the rings.
 */
const LEVEL = ['none', 'low', 'moderate', 'high', 'severe'];
const HL = { red: '#e5322d', orange: '#f08a24', yellow: '#e8b923', green: '#2fa866', blue: '#2c6be0', purple: '#8e4fd6' };
const LEVEL_OF_NAME = { low: 1, moderate: 2, high: 3, severe: 4 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = (n = 3) => new Promise((r) => { const f = () => (--n ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); });
const r1 = (x) => Math.round(x * 10) / 10;
const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const n = (description, extra = {}) => ({ type: 'number', description, ...extra });
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function askForValue(message) {
  return { ok: false, code: 'OUT_OF_RANGE', message };
}

export function simulationVoice(ui) {
  const { engine } = ui;
  const deployed = () => engine.device.status().stage === 'deployed' && !engine.device.status().playing;
  const organs = () => {
    const rows = engine.riskRows ?? [];
    const list = engine.listStructures().map((x) => ({ id: x.id, label: x.label.replace(/ \/ .*/, '') }));
    for (const r of rows) if (!list.some((x) => x.id === r.id)) list.push({ id: r.id, label: r.label });
    return list;
  };
  const scoreFor = (r, type) => (type === 'cold' ? r.cold : type === 'pressure' ? r.pressure : Math.max(r.cold, r.pressure));
  const describe = (r, type) => ({
    organ: r.label.replace(/ \/ .*/, ''), id: r.id, risk: LEVEL[levelOf(scoreFor(r, type))],
    coldestC: r.minT < 36.5 ? Math.round(r.minT) : 37, pressure: LEVEL[levelOf(r.pressure)],
    pressedInMm: r1(r.dentMm || 0), distanceFromEquatorMm: r1(r.dist),
  });
  async function settle(target, timeout = 30000) {
    const t0 = performance.now();
    while (performance.now() - t0 < timeout) {
      const st = engine.device.status();
      if (!st.playing && st.stage === target) return true;
      await wait(150);
    }
    return false;
  }
  const notDeployed = { ok: false, code: 'NOT_DEPLOYED', message: 'The balloon is not deployed, so there is no cold or pressure yet. Offer to deploy it.' };

  const tools = [
    {
      name: 'get_state',
      description: 'Read what the simulation shows now: view, catheter stage, cooling time and equator temperature, balloon size, risk tab, nerves ablated, nearest organ and how far the wall is pressed in.',
      parameters: obj(),
      run: async () => {
        const st = engine.device.status(), c = engine.coolingState(), sum = ui.report.summary();
        return { ok: true, view: engine.view, catheter: st.playing ? `moving to ${st.step}` : st.stage, cooling: { on: c.active, timeS: Math.round(c.t), equatorC: Math.round(c.equatorT), thawing: c.thawing },
          balloonSizePercent: Math.round(engine.balloonSize * 100), extraReachMm: c.overshoot, riskTab: ui.getRiskMode(), nervesAblatedPercent: sum.nervesPct,
          nearestOrgan: sum.nearest, wallPressedInMm: sum.maxIndentMm, case: ui.caseName };
      },
    },
    {
      name: 'get_risk',
      description: 'List the organs at risk from the balloon, highest first, with risk level, coldest temperature, pressure and how far each is pressed in. min_level filters (e.g. "high" returns high and severe). type picks cold, pressure or both and switches the risk tab to match. The top organ is selected on screen.',
      parameters: obj({ min_level: s('Lowest level to include.', { enum: ['low', 'moderate', 'high', 'severe'] }), type: s('Which risk.', { enum: ['both', 'cold', 'pressure'] }) }),
      run: async ({ min_level = 'low', type } = {}) => {
        if (!deployed()) return notDeployed;
        if (type && type !== ui.getRiskMode()) { ui.setRiskMode(type); await frames(4); }
        const t = type || (ui.getRiskMode() === 'off' ? 'both' : ui.getRiskMode());
        const min = LEVEL_OF_NAME[min_level] ?? 1;
        const rows = (engine.riskRows ?? []).filter((r) => levelOf(scoreFor(r, t)) >= min).sort((a, b) => scoreFor(b, t) - scoreFor(a, t));
        if (rows[0]) ui.select(rows[0].id, true);
        const c = engine.coolingState();
        return { ok: true, type: t, minLevel: min_level, coolingTimeS: Math.round(c.t), balloonSizePercent: Math.round(engine.balloonSize * 100),
          organs: rows.map((r) => describe(r, t)), note: rows.length ? undefined : `No organ is at ${min_level} risk or above right now.` };
      },
    },
    {
      name: 'organ_details',
      description: 'Risk details for one organ by name (for example "spleen" or "aorta"): risk level, coldest temperature, pressure, how far it is pressed in and its distance from the balloon equator. Selects it on screen.',
      parameters: obj({ organ: s('Organ name as spoken.') }, ['organ']),
      run: async ({ organ }) => {
        if (!deployed()) return notDeployed;
        const m = matchName(organ, (engine.riskRows ?? []).map((r) => ({ id: r.id, label: r.label })));
        if (!m) return { ok: false, code: 'NOT_ASSESSED', message: `${organ} is not among the assessed structures near the balloon.` };
        const r = engine.riskRows.find((x) => x.id === m.id);
        ui.select(r.id, true);
        return { ok: true, ...describe(r, ui.getRiskMode() === 'off' ? 'both' : ui.getRiskMode()) };
      },
    },
    {
      name: 'select_organ',
      description: 'Select an organ on screen (shows its ring and the distance line to the balloon), or pass an empty name to clear the selection.',
      parameters: obj({ organ: s('Organ name, or empty to clear.') }, ['organ']),
      run: async ({ organ }) => {
        if (!organ) { ui.select(null, true); return { ok: true, selected: null }; }
        const m = matchName(organ, organs());
        if (!m) return { ok: false, code: 'NOT_FOUND', message: `No structure called ${organ}.` };
        ui.select(m.id, true);
        return { ok: true, selected: m.label };
      },
    },
    {
      name: 'set_view',
      description: 'Switch the 3D view: anatomy (whole region), cutaway (sliced open through the balloon) or inside (camera inside the stomach).',
      parameters: obj({ view: s('View.', { enum: ['anatomy', 'cutaway', 'inside'] }) }, ['view']),
      run: async ({ view }) => { ui.setView(view); await wait(600); return { ok: true, view }; },
    },
    {
      name: 'look_inside',
      description: 'Inside view, looking at one region of the stomach.',
      parameters: obj({ region: s('Region.', { enum: ['cardia', 'fundus', 'antrum'] }) }, ['region']),
      run: async ({ region }) => { ui.setView('inside'); await wait(300); ui.setInside(region); await wait(600); return { ok: true, view: 'inside', region }; },
    },
    {
      name: 'set_section',
      description: 'Cutaway section plane and position. offset is 0..1 across the region (0.5 is the middle).',
      parameters: obj({ plane: s('Plane.', { enum: ['balloon', 'coronal', 'sagittal', 'axial'] }), offset: n('0 to 1; 0.5 when not given.', { minimum: 0, maximum: 1 }) }, ['plane']),
      run: async ({ plane, offset = 0.5 }) => {
        if (engine.view !== 'cutaway') { ui.setView('cutaway'); await wait(400); }
        engine.setSection({ plane, fraction: Math.min(1, Math.max(0, offset)) });
        return { ok: true, view: 'cutaway', plane, offset };
      },
    },
    {
      name: 'freeze',
      description: 'Freeze in one step: deploys the catheter and balloon if needed, sets the balloon size if given, then starts cooling, or jumps to a cooling time if seconds is given (0 to 360).',
      parameters: obj({ seconds: n('Cooling time to show, 0 to 360.', { minimum: 0, maximum: 360 }), balloon_size_percent: n('80 to 130.', { minimum: 80, maximum: 130 }) }),
      run: async ({ seconds, balloon_size_percent } = {}) => {
        if (seconds !== undefined && !inRange(seconds, 0, 360)) return askForValue('Cooling time must be 0–360 seconds.');
        if (balloon_size_percent !== undefined && !inRange(balloon_size_percent, 80, 130)) {
          return askForValue('Use 80–130 percent of the reference balloon size.');
        }
        const result = await ui.freeze({ seconds, size: balloon_size_percent });
        return { ok: result.done, ...result };
      },
    },
    {
      name: 'set_catheter',
      description: 'Move the catheter to a stage, playing each step: inserted (through the oesophagus), anchorInflated (anchor balloon open), seated (at the cardia), deployed (cryoballoon open in the fundus) or withdrawn. Returns when it has settled.',
      parameters: obj({ stage: s('Target.', { enum: ['inserted', 'anchorInflated', 'seated', 'deployed', 'withdrawn'] }) }, ['stage']),
      run: async ({ stage }) => {
        engine.deviceTo(stage);
        const ok = await settle(stage);
        return ok ? { ok: true, catheter: stage } : { ok: false, code: 'CANCELED', message: `The catheter did not reach ${stage}; it was paused or stopped.` };
      },
    },
    {
      name: 'control_playback',
      description: 'Pause, resume, skip to the next step, or stop the catheter animation.',
      parameters: obj({ action: s('Action.', { enum: ['pause', 'resume', 'next', 'stop'] }) }, ['action']),
      run: async ({ action }) => { engine.device[action](); await wait(200); const st = engine.device.status(); return { ok: true, action, catheter: st.playing ? `moving to ${st.step}${st.paused ? ', paused' : ''}` : st.stage }; },
    },
    {
      name: 'set_cooling',
      description: 'Start or stop cooling the balloon. Needs a deployed balloon.',
      parameters: obj({ on: { type: 'boolean', description: 'true to start, false to stop.' } }, ['on']),
      run: async ({ on }) => {
        if (!deployed()) return notDeployed;
        on ? engine.startCooling() : engine.stopCooling();
        await wait(300);
        const c = engine.coolingState();
        return { ok: true, cooling: c.active, timeS: Math.round(c.t), equatorC: Math.round(c.equatorT) };
      },
    },
    {
      name: 'set_cooling_time',
      description: 'Jump the freeze to a time from 0 to 360 seconds and show the cold spread at that moment.',
      parameters: obj({ seconds: n('0 to 360.', { minimum: 0, maximum: 360 }) }, ['seconds']),
      run: async ({ seconds }) => {
        if (!deployed()) return notDeployed;
        if (!inRange(seconds, 0, 360)) return askForValue('Cooling time must be 0–360 seconds.');
        engine.setCoolTime(seconds);
        await frames(4);
        const c = engine.coolingState();
        return { ok: true, timeS: Math.round(c.t), equatorC: Math.round(c.equatorT) };
      },
    },
    {
      name: 'set_balloon_size',
      description: 'Balloon size from 80 to 130 percent of the reference. Larger balloons stretch the stomach wall and press nearby organs in.',
      parameters: obj({ percent: n('80 to 130.', { minimum: 80, maximum: 130 }) }, ['percent']),
      run: async ({ percent }) => {
        if (!deployed()) return notDeployed;
        if (!inRange(percent, 80, 130)) return askForValue('Use 80–130 percent of the reference balloon size.');
        ui.setBalloonSize(percent / 100);
        await frames(6);
        return { ok: true, balloonSizePercent: Math.round(engine.balloonSize * 100), wallPressedInMm: ui.report.summary().maxIndentMm };
      },
    },
    {
      name: 'set_extra_reach',
      description: 'Show what lies within an extra 0 to 10 mm beyond the frozen zone.',
      parameters: obj({ mm: n('0 to 10 in 0.5 steps.', { minimum: 0, maximum: 10 }) }, ['mm']),
      run: async ({ mm }) => {
        if (!inRange(mm, 0, 10)) return askForValue('Extra cooling reach must be 0–10 mm.');
        engine.setOvershoot(Math.round(mm * 2) / 2);
        await frames(3);
        return { ok: true, extraReachMm: engine.coolingState().overshoot };
      },
    },
    {
      name: 'set_risk_tab',
      description: 'Which risk the rings, organ colours and list show: both, cold, pressure or off.',
      parameters: obj({ type: s('Risk shown.', { enum: ['both', 'cold', 'pressure', 'off'] }) }, ['type']),
      run: async ({ type }) => { ui.setRiskMode(type); return { ok: true, riskTab: type }; },
    },
    {
      name: 'show_organ',
      description: 'Show or hide an organ, or isolate one (hide all others). Use restore to bring everything back.',
      parameters: obj({ organ: s('Organ name; ignored for restore.'), action: s('What to do.', { enum: ['show', 'hide', 'isolate', 'restore'] }) }, ['action']),
      run: async ({ organ, action }) => {
        if (action === 'restore') { engine.restore(); return { ok: true, action }; }
        const m = matchName(organ, engine.listStructures().map((x) => ({ id: x.id, label: x.label })));
        if (!m) return { ok: false, code: 'NOT_FOUND', message: `No structure called ${organ}.` };
        if (action === 'isolate') engine.isolate(m.id); else engine.setVisible(m.id, action === 'show');
        return { ok: true, action, organ: m.label.replace(/ \/ .*/, '') };
      },
    },
    {
      name: 'highlight_organs',
      description: 'Highlight organs in a colour on the page: the camera glides to them, they are tinted and glow softly in the 3D view, and its risk row and ring are outlined in that colour. Name organs, or pick a group from the current risk (at_risk = moderate or worse, high_risk, severe_risk). action clear removes highlights (all of them when no organs are named).',
      parameters: obj({
        organs: { type: 'array', items: s('Organ name.'), description: 'Organs to highlight or clear.' },
        group: s('Instead of names: organs from the current risk table.', { enum: ['at_risk', 'high_risk', 'severe_risk'] }),
        risk_type: s('Which risk the group uses; defaults to the open risk tab.', { enum: ['cold', 'pressure', 'both'] }),
        color: s('Highlight colour, default red.', { enum: Object.keys(HL) }),
        action: s('highlight (default) or clear.', { enum: ['highlight', 'clear'] }),
      }),
      run: async ({ organs: names = [], group, risk_type, color = 'red', action = 'highlight' } = {}) => {
        const pick = [], missing = [];
        for (const q of names) { const m = matchName(q, organs()); if (m) pick.push(m.id); else missing.push(q); }
        if (group) {
          const t = risk_type || (ui.getRiskMode() === 'off' ? 'both' : ui.getRiskMode());
          const min = { at_risk: 2, high_risk: 3, severe_risk: 4 }[group];
          for (const r of engine.riskRows ?? []) if (levelOf(scoreFor(r, t)) >= min) pick.push(r.id);
          if (!pick.length && !names.length) return { ok: true, highlighted: [], message: `No organ is ${group.replace('_', ' ')} for ${t} right now${deployed() ? '' : '; the balloon is not deployed'}.` };
        }
        const label = (id) => organs().find((o) => o.id === id)?.label ?? id;
        if (action === 'clear') {
          engine.clearHighlights(pick.length ? pick : undefined);
          return { ok: true, cleared: pick.length ? pick.map(label) : 'all', stillHighlighted: engine.highlightList().map((h) => h.label.replace(/ \/ .*/, '')) };
        }
        if (!pick.length) return { ok: false, code: 'NOT_FOUND', message: `No organ called ${missing.join(', ')}.` };
        const done = engine.highlight([...new Set(pick)], HL[color]);
        await frames(2);
        return { ok: true, highlighted: done.map(label), color, notFound: missing,
          shown: `The view moved to them; they glow ${color} in 3D and their risk rows and points are marked ${color}.` };
      },
    },
    {
      ...CAMERA_TOOL,
      run: async ({ yaw_deg = 0, pitch_deg = 0, zoom = 1 } = {}) => { await moveCamera(engine.camera, engine.controls, { yawDeg: yaw_deg, pitchDeg: pitch_deg, zoom }); return { ok: true }; },
    },
    {
      name: 'reset_view',
      description: 'Reset the camera to the default framing of the current view.',
      parameters: obj(),
      run: async () => { engine.resetView(); return { ok: true }; },
    },
    {
      name: 'open_page',
      description: 'Leave the simulation: the CT anatomy page of this case, or the home page.',
      parameters: obj({ page: s('Page.', { enum: ['ct', 'home'] }) }, ['page']),
      run: async ({ page }) => ({ ok: true, opening: page, navigate: page === 'home' ? './' : ui.backUrl }),
    },
  ];

  const instructions = `You are the voice assistant in CryoStudio's balloon simulation for ${ui.caseName}. A researcher talks to you while the page stays usable with mouse and keyboard. The simulation places a cryoballoon in the gastric fundus, cools it (to about -40 °C at the equator) and shows which nearby organs the cold and the wall pressure reach.

${RULES}

Requests and tools
- "Which organs are at high risk?" or "what's dangerous": get_risk with min_level "high". Name the organs and their level; add the coldest temperature or pressure if short. If none, say so.
- "Which organs get too cold?" get_risk with type "cold". "What is being pressed?" get_risk with type "pressure".
- "How about the spleen?" organ_details.
- "Freeze", "start freezing", "cool the stomach": freeze (it deploys first when needed). "Freeze for three minutes": freeze with seconds 180. "Stop freezing": set_cooling false.
- "Deploy the balloon" set_catheter deployed; "insert the catheter", "inflate the anchor", "seat it" use the matching stage. "Pause", "resume", "next step": control_playback.
- "Go to three minutes": set_cooling_time 180.
- "Turn left", "rotate around", "zoom in", "look from below": move_camera.
- "Highlight the liver", "make the spleen red", "mark the high-risk organs", "show the pressure risks in red": highlight_organs (a group with risk_type for risk requests). "Remove the highlight": highlight_organs with action clear.
- Risk colours on the page: yellow low, orange moderate, red high, dark red severe. Describe the page only from what tools return; never guess how something looks or say "if".
- Balloon size uses 80–130 percent of the reference size. Extra cooling reach uses 0–10 mm. For an unsupported dimension such as a 500 mm balloon, explain the available settings and ask which setting and value the user means before using a tool. Never reinterpret the unit or clamp an explicit value. If asked to make the balloon bigger without a number, use get_state and increase the size by up to 10 percentage points within range.
- "Show the cutaway", "look inside at the fundus", "hide the liver", "reset the view" use the matching tool.
- "Where are we?" or "summarise": get_state, then one or two sentences.
- If a tool returns NOT_DEPLOYED, say the balloon must be deployed first and offer to do it.`;

  return createVoice({ instructions, tools, pageName: 'simulation' });
}
