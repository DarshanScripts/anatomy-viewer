/**
 * Voice control for every CryoStudio page: OpenAI Realtime (gpt-realtime-2.1) over WebRTC with
 * push-to-talk. The page supplies its instructions and tools; each tool runs against the live page,
 * and the model may only report what the tools return.
 *
 * Push-to-talk follows the Realtime guide: on press clear the input buffer, cancel any reply in
 * progress and enable the mic; on release disable the mic, commit and ask for a response.
 * The browser never sees the API key: serve.py relays the SDP offer (POST /api/voice/session).
 */
const ENDPOINT = './api/voice/session';
const STATES = {
  idle: 'Hold to talk, or hold Space',
  connecting: 'Connecting…',
  listening: 'Listening…',
  working: 'Working…',
  speaking: 'Speaking…',
  unavailable: 'Voice unavailable',
};

export function createVoice({ instructions, tools, pageName, active = () => true }) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const dock = document.createElement('div');
  dock.className = 'voice';
  dock.setAttribute('role', 'region');
  dock.setAttribute('aria-label', 'Voice control');
  dock.innerHTML = `
    <button class="voice-btn" type="button" aria-pressed="false" aria-describedby="voice-status">
      <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="2.5" width="6" height="10" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      <span class="voice-label">Talk</span>
    </button>
    <div class="voice-text"><span class="voice-status" id="voice-status" aria-live="polite">${STATES.idle}</span><div class="voice-said" role="region" aria-label="Last reply" hidden></div></div>
    <button class="voice-retry" type="button" hidden>Retry voice</button>`;
  document.body.append(dock);
  const syncActive = () => { dock.hidden = !active(); if (dock.hidden && talking) end(); };
  const btn = dock.querySelector('.voice-btn');
  const statusEl = dock.querySelector('.voice-status');
  const saidEl = dock.querySelector('.voice-said');
  const retry = dock.querySelector('.voice-retry');

  let pc = null, dc = null, track = null, audio = null, ready = null;
  let talking = false, responding = false, pending = 0, state = 'idle';
  let press = 0, holdingSpace = false;
  syncActive();
  const seenCalls = new Set();
  let navigateAfter = null;

  function setState(s, text) {
    state = s;
    dock.dataset.state = s;
    statusEl.textContent = text ?? STATES[s];
    btn.setAttribute('aria-pressed', String(s === 'listening'));
    btn.querySelector('.voice-label').textContent = s === 'listening' ? 'Release' : 'Talk';
    retry.hidden = s !== 'unavailable';
  }
  // the reply scrolls once it runs past three lines; edge fades show there is more above or below
  const edges = () => {
    const { scrollTop: t, scrollHeight: h, clientHeight: c } = saidEl;
    const over = h - c > 1;
    saidEl.classList.toggle('more-up', over && t > 1);
    saidEl.classList.toggle('more-down', over && t < h - c - 1);
    saidEl.tabIndex = over ? 0 : -1; // reachable by keyboard only when there is something to scroll
  };
  saidEl.addEventListener('scroll', edges, { passive: true });
  function say(text) {
    if (!text) { saidEl.hidden = true; return; }
    saidEl.textContent = text;
    saidEl.hidden = false;
    saidEl.scrollTop = 0;
    edges();
  }
  const log = []; // last events sent, for tests
  const send = (ev) => { log.push(ev); if (log.length > 60) log.shift(); if (dc?.readyState === 'open') dc.send(JSON.stringify(ev)); };

  async function connect() {
    if (ready) return ready;
    setState('connecting');
    ready = (async () => {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (e) {
        throw new Error(e?.name === 'NotAllowedError' ? 'Microphone access is blocked. Allow it for this page, then press Retry voice.' : 'No microphone could be started. Connect one, then press Retry voice.');
      }
      track = stream.getAudioTracks()[0];
      track.enabled = false;
      pc = new RTCPeerConnection();
      audio = new Audio();
      audio.autoplay = true;
      pc.ontrack = (e) => { audio.srcObject = e.streams[0]; };
      pc.addTrack(track, stream);
      dc = pc.createDataChannel('oai-events');
      dc.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch { /* ignore malformed */ } };
      let timer = 0;
      const opened = new Promise((res, rej) => {
        dc.onopen = () => { clearTimeout(timer); res(); };
        timer = setTimeout(() => rej(new Error('The voice service did not answer. Press Retry voice.')), 15000);
      });
      opened.catch(() => {}); // a failure before the channel opens is reported once, below
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const res = await fetch(ENDPOINT, { method: 'POST', body: offer.sdp, headers: { 'Content-Type': 'application/sdp' } }).catch(() => null);
      if (!res) { clearTimeout(timer); throw new Error('The voice service is not running. Start the app with python serve.py.'); }
      if (!res.ok) {
        clearTimeout(timer);
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || (res.status === 404 || res.status === 501 ? 'An older copy of the server is answering on this port. Restart it: close every serve.py window, then run python serve.py again (or start.bat).' : `The voice service returned ${res.status}.`));
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
      await opened;
      // this page's tools and instructions; turn detection off for push-to-talk
      send({ type: 'session.update', session: {
        type: 'realtime', instructions,
        tools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters })),
        tool_choice: 'auto',
        audio: { input: { turn_detection: null, transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' } } },
      } });
      pc.onconnectionstatechange = () => { if (['failed', 'disconnected', 'closed'].includes(pc?.connectionState)) fail('The voice connection dropped. Press Retry voice.'); };
    })();
    try { await ready; setState('idle'); } catch (e) { fail(e.message); throw e; }
    return ready;
  }

  function fail(message) {
    teardown();
    setState('unavailable', message);
  }
  function teardown() {
    try { dc?.close(); } catch { /* closed */ }
    try { pc?.close(); } catch { /* closed */ }
    track?.stop();
    pc = dc = track = null; ready = null; talking = false; responding = false;
  }

  async function begin() {
    if (talking) return;
    const request = ++press;
    try { await connect(); } catch { return; }
    if (request !== press || !active()) return;
    talking = true;
    if (responding) { send({ type: 'response.cancel' }); send({ type: 'output_audio_buffer.clear' }); }
    send({ type: 'input_audio_buffer.clear' });
    track.enabled = true;
    say('');
    setState('listening');
  }
  function end() {
    press++;
    if (!talking) return;
    talking = false;
    track.enabled = false;
    send({ type: 'input_audio_buffer.commit' });
    send({ type: 'response.create' });
    setState('working');
  }

  async function runTool(call) {
    const tool = byName.get(call.name);
    let out;
    try {
      const args = call.arguments ? JSON.parse(call.arguments) : {};
      out = tool ? await tool.run(args) : { ok: false, code: 'UNKNOWN_TOOL', message: `No tool ${call.name} on the ${pageName} page.` };
    } catch (e) {
      out = { ok: false, code: 'FAILED', message: e?.message || 'The action did not complete.' };
    }
    if (out?.navigate) { navigateAfter = out.navigate; delete out.navigate; }
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(out ?? { ok: true }) } });
    return out;
  }

  async function onEvent(ev) {
    switch (ev.type) {
      case 'response.created': responding = true; if (!talking) setState('working'); break;
      case 'output_audio_buffer.started': if (!talking) setState('speaking'); break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared': if (!talking && pending === 0) { setState('idle'); go(); } break;
      case 'conversation.item.input_audio_transcription.completed': if (ev.transcript) say(`“${ev.transcript.trim()}”`); break;
      case 'response.output_audio_transcript.done': if (ev.transcript) say(ev.transcript.trim()); break;
      case 'response.done': {
        responding = false;
        const calls = (ev.response?.output || []).filter((o) => o.type === 'function_call' && !seenCalls.has(o.call_id));
        if (calls.length) {
          pending += calls.length;
          setState('working');
          for (const c of calls) { seenCalls.add(c.call_id); await runTool(c); pending--; }
          send({ type: 'response.create' }); // speak once the batch has settled
        } else if (ev.response?.status !== 'completed' && !talking) {
          setState('idle');
        } else if (!talking && state !== 'speaking') {
          setTimeout(() => { if (state === 'working') { setState('idle'); go(); } }, 600);
        }
        break;
      }
      case 'error':
        if (!['response_cancel_not_active', 'input_audio_buffer_commit_empty'].includes(ev.error?.code)) {
          setState('idle', ev.error?.message ? `Voice: ${ev.error.message}` : STATES.idle);
        }
        break;
      default: break;
    }
  }
  function go() { if (navigateAfter) { const u = navigateAfter; navigateAfter = null; location.href = u; } }

  // hold the button (or Space) to talk; a quick click toggles for keyboard and touch users
  let downAt = 0, startedHere = false;
  btn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    downAt = performance.now();
    btn.setPointerCapture(e.pointerId);
    if (talking) { startedHere = false; end(); } else { startedHere = true; begin(); }
  });
  btn.addEventListener('pointerup', () => {
    if (startedHere && performance.now() - downAt > 350) end();
    startedHere = false;
  });
  btn.addEventListener('pointercancel', () => {
    if (startedHere) end();
    startedHere = false;
  });
  btn.addEventListener('click', (e) => { if (e.detail === 0) { if (talking) end(); else begin(); } }); // keyboard activation toggles
  const typing = (t) => t.closest?.('input, textarea, select, [contenteditable="true"]');
  addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || !active() || typing(e.target) || e.target.closest?.('button')) return;
    e.preventDefault();
    holdingSpace = true;
    begin();
  });
  addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || !holdingSpace) return;
    e.preventDefault();
    holdingSpace = false;
    end();
  });
  retry.addEventListener('click', () => { setState('idle'); begin(); });

  fetch('./api/health').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((h) => {
    if (!h) { setState('unavailable', 'Voice runs when the app is started with python serve.py on this computer.'); retry.hidden = true; }
    else if (!h.voiceRoute) { setState('unavailable', 'An older copy of the server is answering on this port. Restart it: close every serve.py window, then run python serve.py again (or start.bat).'); }
    else if (h.voice === false) { setState('unavailable', 'Voice needs an OpenAI key: set OPENAI_API_KEY and restart serve.py.'); retry.hidden = true; }
  });

  // run a tool without speech (tests, and the agent console)
  /** Connect quietly (after a voice-driven page change, when the microphone is already allowed). */
  async function resume() {
    try {
      const p = await navigator.permissions?.query({ name: 'microphone' });
      if (p && p.state !== 'granted') return false;
      await connect();
      return true;
    } catch { setState('idle'); return false; }
  }
  /** Have the assistant say something about what the page just did. */
  function announce(text) {
    if (dc?.readyState !== 'open') return;
    send({ type: 'response.create', response: { instructions: `${text} Say it in one short sentence.` } });
  }

  return { syncActive, resume, announce, run: (name, args = {}) => runTool({ name, call_id: `local-${Math.random().toString(36).slice(2)}`, arguments: JSON.stringify(args) }), tools: byName, begin, end, go, _event: (ev) => onEvent(ev), _sent: log };
}

/** Find a structure by spoken name: exact id, exact label, then partial matches. */
export function matchName(query, items) {
  if (!query) return null;
  const q = String(query).toLowerCase().replace(/^the\s+/, '').trim();
  const norm = (s) => String(s).toLowerCase();
  return items.find((i) => norm(i.id) === q) || items.find((i) => norm(i.label) === q)
    || items.find((i) => norm(i.label).startsWith(q)) || items.find((i) => norm(i.label).includes(q))
    || items.find((i) => q.includes(norm(i.label).split(/[ /,]/)[0])) || null;
}

export const RULES = `How you work
- Change the page only through your tools, and describe only changes a tool made.
- Read numbers only from tool results. Never estimate or invent a value. If a tool says something is unavailable, say so.
- Wait for each tool result, then reply in one or two short factual sentences. No filler, no lists read aloud unless asked.
- Give units: millimetres, degrees Celsius, seconds, millilitres.
- Always speak English, even when a transcript looks like another language, unless the user asks for another language.
- This is a research and planning workspace. Patient-specific treatment decisions and clinical predictions are outside it; say so briefly if asked.`;

/** Turn the camera about its target (degrees) and zoom (factor > 1 moves closer), over 0.6 s. */
export function moveCamera(camera, controls, { yawDeg = 0, pitchDeg = 0, zoom = 1 } = {}) {
  return new Promise((done) => {
    const T = controls.target.clone();
    const off = camera.position.clone().sub(T);
    const r0 = off.length(), yaw0 = Math.atan2(off.x, off.z), pitch0 = Math.asin(Math.max(-1, Math.min(1, off.y / r0)));
    const r1 = r0 / Math.max(0.2, zoom), yaw1 = yaw0 + (yawDeg * Math.PI) / 180;
    const pitch1 = Math.max(-1.45, Math.min(1.45, pitch0 + (pitchDeg * Math.PI) / 180));
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 600), e = 1 - Math.pow(1 - k, 3);
      const r = r0 + (r1 - r0) * e, y = yaw0 + (yaw1 - yaw0) * e, p = pitch0 + (pitch1 - pitch0) * e;
      camera.position.set(T.x + r * Math.cos(p) * Math.sin(y), T.y + r * Math.sin(p), T.z + r * Math.cos(p) * Math.cos(y));
      camera.lookAt(T);
      controls.update?.();
      if (k < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
}

export const CAMERA_TOOL = {
  name: 'move_camera',
  description: 'Turn or zoom the 3D view: yaw_deg turns left (negative) or right (positive), pitch_deg tilts down (negative) or up (positive), zoom > 1 moves closer and < 1 further away. "Turn around" is yaw 180.',
  parameters: { type: 'object', properties: { yaw_deg: { type: 'number' }, pitch_deg: { type: 'number' }, zoom: { type: 'number', minimum: 0.25, maximum: 4 } }, required: [], additionalProperties: false },
};
