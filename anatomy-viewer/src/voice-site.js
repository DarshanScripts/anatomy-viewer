import { createVoice, matchName, RULES, moveCamera, CAMERA_TOOL } from './voice.js';

/** Voice tools for the home page and the CT case page (both live in index.html). */
const s = (description, extra = {}) => ({ type: 'string', description, ...extra });
const n = (description, extra = {}) => ({ type: 'number', description, ...extra });
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function siteVoice(ui) {
  const needCase = () => (ui.currentCase() ? null : { ok: false, code: 'NO_CASE_OPEN', message: 'No CT case is open. Offer to open one with open_case.' });

  const tools = [
    {
      name: 'get_page',
      description: 'Where the researcher is: the home page or a CT case page, and which case is open.',
      parameters: obj(),
      run: async () => { const c = ui.currentCase(); return { ok: true, page: c ? 'ct-case' : 'home', case: c ? { id: c.id, name: c.name } : null }; },
    },
    {
      name: 'list_cases',
      description: 'List the CT cases that are segmented and can be opened.',
      parameters: obj(),
      run: async () => { const idx = await fetch('./assets/cases/index.json').then((r) => r.json()); return { ok: true, cases: idx.cases.map((c) => ({ id: c.id, name: c.name, slices: c.slices })) }; },
    },
    {
      name: 'open_case',
      description: 'Open a segmented CT case and show its 3D anatomy. Without an id, opens the most recent case.',
      parameters: obj({ id: s('Case id from list_cases; empty for the most recent.') }),
      run: async ({ id } = {}) => {
        const c = await ui.openCase(id || null);
        return c ? { ok: true, opened: c.name, structures: c.structures.length } : { ok: false, code: 'NOT_FOUND', message: 'That case could not be opened.' };
      },
    },
    {
      name: 'upload_ct',
      description: 'The researcher wants to upload a new CT scan.',
      parameters: obj(),
      run: async () => ({ ok: false, code: 'NEEDS_CLICK', message: 'Choosing a file needs a click: press Upload CT scan on the home page, or drop a NIfTI file onto it.' }),
    },
    {
      name: 'get_case_summary',
      description: 'Facts measured from the open CT: slices and spacing, stomach volume, the organs next to the stomach with their shortest distance from its wall, and fat at L3.',
      parameters: obj(),
      run: async () => {
        const miss = needCase(); if (miss) return miss;
        const c = ui.currentCase();
        return { ok: true, case: c.name, slices: c.scan.shape[2], sliceSpacingMm: c.scan.spacingMm[2], scanLengthMm: Math.round(c.scan.lengthMm),
          stomachVolumeMl: Math.round(c.stomach.volumeMl),
          nextToStomach: ui.neighbours().map((x) => ({ organ: x.label, shortestDistanceMm: x.minMm, touching: x.minMm < 0.5 })),
          fatAtL3: c.fat ? { waistCm: c.fat.waistCm, subcutaneousFatCm2: c.fat.subcutaneousFatCm2, visceralFatCm2: c.fat.visceralFatCm2 } : null,
          note: 'Distances are between organ surfaces in the CT, with 3 mm slices; "touching" means within one slice.' };
      },
    },
    {
      name: 'distance_to_stomach',
      description: 'Shortest distance between the stomach wall and one organ in the open CT. Highlights that organ.',
      parameters: obj({ organ: s('Organ name as spoken.') }, ['organ']),
      run: async ({ organ }) => {
        const miss = needCase(); if (miss) return miss;
        const m = matchName(organ, ui.neighbours().map((x) => ({ id: x.id, label: x.label })));
        if (!m) return { ok: false, code: 'NOT_MEASURED', message: `${organ} is not among the organs measured next to the stomach.` };
        const x = ui.neighbours().find((y) => y.id === m.id);
        ui.focus(m.id);
        return { ok: true, organ: x.label, shortestDistanceMm: x.minMm, touching: x.minMm < 0.5 };
      },
    },
    {
      name: 'focus_organ',
      description: 'Highlight one organ: the camera glides to it, it glows softly in red and everything else fades. Pass an empty name to show all again.',
      parameters: obj({ organ: s('Organ name, or empty.') }, ['organ']),
      run: async ({ organ }) => {
        const miss = needCase(); if (miss) return miss;
        if (!organ) { ui.focus(null); return { ok: true, focused: null }; }
        const m = matchName(organ, ui.structures());
        if (!m) return { ok: false, code: 'NOT_FOUND', message: `No structure called ${organ} in this CT.` };
        ui.focus(m.id);
        return { ok: true, focused: m.label };
      },
    },
    {
      name: 'show_structure',
      description: 'Show or hide a segmented structure, including the ones hidden by default (bones, muscles, small bowel, bladder) and the body outline.',
      parameters: obj({ structure: s('Structure name, or "body outline".'), visible: { type: 'boolean', description: 'true to show.' } }, ['structure', 'visible']),
      run: async ({ structure, visible }) => {
        const miss = needCase(); if (miss) return miss;
        const GROUPS = { bone: /^(bones?|skeleton)$/, muscle: /^muscles?$/, vessel: /^(vessels?|blood vessels)$/, bowel: /^(bowel|intestines?|guts?)$/ };
        const q = String(structure).toLowerCase().replace(/^the\s+/, '').trim();
        const kind = Object.keys(GROUPS).find((k) => GROUPS[k].test(q));
        if (kind) {
          const ids = ui.structures().filter((x) => x.kind === kind);
          for (const x of ids) ui.setVisible(x.id, visible);
          return { ok: true, structures: ids.map((x) => x.label), visible };
        }
        const items = [...ui.structures(), { id: 'body', label: 'body outline' }];
        const m = matchName(structure, items);
        if (!m) return { ok: false, code: 'NOT_FOUND', message: `No structure called ${structure} in this CT.` };
        ui.setVisible(m.id, visible);
        return { ok: true, structure: m.label, visible };
      },
    },
    {
      name: 'set_slice',
      description: 'Show the CT as a coronal, axial or sagittal slice, or turn it off. position_mm moves the slice (millimetres from the stomach centre: anterior, superior or patient left are positive).',
      parameters: obj({ plane: s('Plane.', { enum: ['coronal', 'axial', 'sagittal', 'off'] }), position_mm: n('Optional position in mm.') }, ['plane']),
      run: async ({ plane, position_mm }) => {
        const miss = needCase(); if (miss) return miss;
        const mm = ui.setSlice(plane, position_mm);
        return { ok: true, plane, positionMm: mm == null ? null : Math.round(mm) };
      },
    },
    {
      name: 'reset_camera',
      description: 'Frame the whole scan again.',
      parameters: obj(),
      run: async () => { const miss = needCase(); if (miss) return miss; ui.resetCamera(); return { ok: true }; },
    },
    {
      name: 'start_freezing',
      description: 'Freeze with the balloon for this case: opens the simulation, deploys the catheter and balloon in the fundus and starts cooling. Optional seconds jumps straight to that cooling time (0 to 360); optional balloon_size_percent (80 to 130).',
      parameters: obj({ seconds: n('Cooling time to show, 0 to 360.', { minimum: 0, maximum: 360 }), balloon_size_percent: n('80 to 130.', { minimum: 80, maximum: 130 }) }),
      run: async ({ seconds, balloon_size_percent } = {}) => ({ ok: true, opening: 'simulation', then: 'deploy the balloon and start cooling', navigate: ui.simulationUrl({ run: 'freeze', t: seconds, size: balloon_size_percent }) }),
    },
    {
      name: 'open_simulation',
      description: 'Open the balloon simulation for this case. deploy=true also deploys the catheter and balloon.',
      parameters: obj({ deploy: { type: 'boolean', description: 'Deploy on arrival.' } }),
      run: async ({ deploy } = {}) => ({ ok: true, opening: 'simulation', navigate: ui.simulationUrl({ run: deploy ? 'deploy' : null }) }),
    },
    {
      ...CAMERA_TOOL,
      run: async ({ yaw_deg = 0, pitch_deg = 0, zoom = 1 } = {}) => { const miss = needCase(); if (miss) return miss; await moveCamera(ui.camera(), ui.controls(), { yawDeg: yaw_deg, pitchDeg: pitch_deg, zoom }); return { ok: true }; },
    },
    {
      name: 'go_home',
      description: 'Back to the home page.',
      parameters: obj(),
      run: async () => { ui.goHome(); await wait(200); return { ok: true, page: 'home' }; },
    },
  ];

  const instructions = `You are the voice assistant in CryoStudio, a workspace for planning gastric cryoablation on a patient's CT. On the home page the researcher opens or uploads a CT; on the CT case page they see the organs segmented from that scan, the CT slices, and how close each organ lies to the stomach. The balloon simulation is a separate page (open_simulation); risk levels from cold and pressure exist only there.

${RULES}

Requests and tools
- "Open the case" or "show the CT": open_case.
- "What's next to the stomach?" or "which organs are closest?": get_case_summary, then name the closest two or three with their distance.
- "How close is the spleen?": distance_to_stomach.
- "Which organs are high risk?": on this page there is no balloon, so give the organs touching or within 5 mm of the stomach from get_case_summary, and offer to open the simulation for cold and pressure risk.
- "Show the axial slice", "move it up 20 millimetres", "hide the slice": set_slice.
- "Highlight the liver", "show the bones", "hide the body outline": focus_organ or show_structure.
- "Start freezing", "freeze the stomach", "cool for three minutes": start_freezing (seconds 180 for three minutes). Say you are opening the simulation to freeze.
- "Simulate the balloon" or "deploy the balloon": open_simulation (deploy true when they ask to deploy).
- "Turn left", "rotate", "zoom in", "look from above": move_camera. "Reset the view": reset_camera.
- "Upload a CT": upload_ct.`;

  return createVoice({ instructions, tools, pageName: 'CT', active: ui.active });
}
