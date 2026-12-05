# CryoStudio

Gastric cryoablation planning from a patient's CT. Three pages, all static files with three.js vendored:

| Page | What it does |
|---|---|
| `index.html` (home) | A muscular body (436 BodyParts3D muscles) drawn as drifting red and blue particles, an obese outline (MakeHuman) as ink strokes, the stomach seen through the body, turning slowly. A leader line runs from the stomach to an inset where a catheter comes down the oesophagus and a balloon inflates in the fundus and cools to −40 °C. **Upload CT scan** (or drop a .nii.gz anywhere on the page). |
| `index.html#case=<id>` (CT case) | The anatomy segmented from that CT: 21 structures, the body outline from the same scan, and the scan itself as a coronal, axial or sagittal slice sampled from a 3D texture, with everything in front of it clipped away. Lists the stomach's neighbours by shortest distance and the fat at L3. |
| `simulation.html` | The balloon simulation (atlas stomach, catheter stages, freeze front, organ risk). Opened from a case with `?case=<id>`. |

## Run it

```bash
cd anatomy-viewer
python serve.py          # http://localhost:8080 ; start.bat does the same on Windows
```

`serve.py` is a plain static server plus one endpoint: when TotalSegmentator is installed it segments a CT that is not in
the library yet, so any abdominal NIfTI can be uploaded. Without it (or on any static host) only scans already turned
into cases open; the page says how to add one.

## Voice

Once a CT case is open, the CT page and the simulation have a **Talk** control at the bottom (hold it, or hold Space, and speak; release to send). The home page has none: voice starts with the patient's anatomy. It uses
OpenAI `gpt-realtime-2.1` over WebRTC with push-to-talk, as in PLAN.md section 4. The model changes the page only
through tools that drive the real UI, and answers only with what those tools return.

```bash
# once: put your key in .env next to serve.py or in the repo root (both are read and git-ignored), or export OPENAI_API_KEY
echo OPENAI_API_KEY=sk-... > .env
python serve.py            # prints "voice on, gpt-realtime-2.1"
```

`serve.py` relays the browser's SDP offer to `https://api.openai.com/v1/realtime/calls` (`POST /api/voice/session`),
so the key never reaches the browser. Each page then sends its own instructions and tools:

| Page | Say, for example | Tools |
|---|---|---|
| CT case | "What's next to the stomach?", "how close is the spleen?", "show the axial slice 20 mm lower", "highlight the liver", "show the bones", "turn left", "start freezing for three minutes" | `get_case_summary`, `distance_to_stomach`, `set_slice`, `focus_organ`, `show_structure`, `move_camera`, `reset_camera`, `start_freezing`, `open_simulation`, `go_home` |
| Simulation | "Which organs are at high risk?", "what gets too cold?", "how about the spleen?", "freeze", "stop freezing", "insert the catheter", "deploy the balloon", "zoom in", "make the high-risk organs red", "highlight the spleen in blue", "go to three minutes", "make the balloon 120 percent", "show the cutaway", "look inside at the fundus", "hide the liver" | `get_risk`, `organ_details`, `get_state`, `freeze`, `set_catheter`, `move_camera`, `highlight_organs`, `set_cooling`, `set_cooling_time`, `set_balloon_size`, `set_extra_reach`, `set_risk_tab`, `set_view`, `look_inside`, `set_section`, `show_organ`, `select_organ`, `reset_view`, `open_page` |

`start_freezing` on the CT page opens the simulation, which deploys the balloon, starts cooling and keeps the conversation going (it reconnects the microphone if it was already allowed and says what happened).

Tools can be run without speech from the browser console, e.g. `await cryoVoice.run('get_risk', { min_level: 'high' })`.
The code is `src/voice.js` (transport, push-to-talk, dock), `src/voice-sim.js` and `src/voice-site.js` (tools).

## From CT to anatomy

```bash
pip install -r tools/requirements.txt      # nibabel, scikit-image, scipy, trimesh, fast-simplification, matplotlib
pip install totalsegmentator               # optional: segments new scans (CPU, --fast, about 30 s for a small scan)
python tools/ct_to_case.py --ct scan.nii.gz --id my-case --name "Patient 014"
```

`tools/ct_to_case.py` reads the NIfTI with **nibabel**, segments it with **TotalSegmentator** (or takes `--seg`),
meshes each structure with **scikit-image** marching cubes (smoothed and decimated with trimesh), takes the body
outline from the CT's own air boundary, and writes `assets/cases/<id>/`:

- `organs.glb`: one mesh per structure, in the app frame (mm; X patient left, Y superior, Z anterior; origin at the stomach's centre)
- `case.json`: file SHA-256, scan geometry and the app-to-voxel matrix, organ volumes, the stomach's neighbours by shortest distance, waist and subcutaneous and visceral fat at L3
- `volume.png`: the CT windowed to −160…240 HU and masked to the body, its slices tiled in one greyscale PNG, rebuilt into a 3D texture for the slice planes
- `preview.png`: axial, coronal and sagittal views through the stomach (matplotlib)

`assets/cases/index.json` lists every case with its file hash; an upload is hashed in the browser (SHA-256) and matched against it.

**Case `ct-001`** (`assets/ct/abdominal-ct-001.nii.gz`, case data in `assets/cases/ct-001/`) is TotalSegmentator's example abdominal CT (122 × 101 × 112, 3 mm),
segmented with TotalSegmentator 2 `--fast`. It covers T11 to the hips, so only the lower part of the stomach is in the
scan; the fundus, where the balloon sits, is above its top slice. A scan of the whole upper abdomen gives the full stomach.

**The muscular body** is built with `python tools/build_muscles.py --raw <folder of FMA*.stl> --list muscles.json`
from every leaf under "muscular system" (FMA72954) in BodyParts3D 3.0, merged and decimated, and
sampled into 150 000 surface points with normals; both go into `assets/muscles.glb` (the points as a glTF POINTS primitive).

## Using the simulation (simulation.html)

One panel on the left, top to bottom:

- **Case and view:** back to Cases, the case name, Anatomy · Cutaway · Inside.
- **Patient:** BMI, weight and obesity class from the entered data, and the attached CT.

- **View:** Anatomy · Cutaway · Inside (keys 1–3). The X-ray renderer is still in the engine (`setView('xray')`) but is left out of the UI for now.
- **Catheter:** Deploy runs the stages `withdrawn → inserted → anchorInflated → seated → deployed`: the shaft passes the cardia, the anchor balloon inflates and seats at the junction, and the cryoballoon inflates obliquely in the proximal stomach. Pause, Next and Stop appear while it plays.
- **Cooling:** Start cooling, or scrub **Time** (0–360 s). **Reach +** (0–10 mm) asks "what if the freezing zone goes further than the reference?". The equator surface temperature is shown, plus the share of nerve fibres that reached −25 °C.
- **Risk:** Both · Cold · Pressure · Off. Organs are coloured on a Low → Severe ramp where they are at risk. The table lists each nearby structure with its distance to the balloon equator and its lowest temperature; clicking a row (or a pin in the viewport) draws the shortest line from the equator to that structure.
- **Section** (Cutaway): a plane through the balloon axis by default, or coronal, sagittal or axial, with an offset.
- **Organs:** visibility of every structure.

### Balloon and temperature model (illustrative)

- The cryoballoon is a conforming membrane: in every direction from its centre its radius is the smaller of an inflating ellipsoid and the lumen wall (+2 mm indentation). Its equator, about 4 cm from the oesophageal entrance, lies against the wall all round, as on the Sedivention reference slide.
- Tissue temperature at distance *d* from the membrane follows the reference curve measured at the equator (180 s: −40 °C at 2 mm, −33 °C at 4 mm, ~0 °C at 5–6 mm; 360 s: −45 / −40 / −7 °C), weaker away from the equator. Nerves count as ablated at ≤ −25 °C.
- **Cold risk** = how cold a structure gets (10 °C → none, −25 °C or colder → severe).
- **Pressure risk** = how far the inflating balloon pushes the stomach wall into a neighbour beyond the gap that already exists (≥ 5 mm compression → severe; approaching within 5 mm → low).
- The balloon itself is coloured by its surface temperature: deepest blue and most opaque at the equator.

## Anatomy source and processing

All anatomy is **BodyParts3D** (© DBCLS, CC BY-SA 2.1 JP). See `ATTRIBUTION.md`.

- BodyParts3D **3.0** is the base frame. It is about five times denser than 4.3, and every mesh is watertight.
- From **4.3** come the pancreas, the vagus trunks, the curvature arteries (right gastric, gastro-omental), the portal and left gastric veins, the adrenals and the colon. They are registered into the 3.0 frame by blending translation-only ICP fits of 11 shared neighbours. Residual RMS is 0.8–6 mm, as listed in `manifest.json`.
- Stomach: two Loop subdivisions (75k vertices), openings at the cardia and pylorus, and a smoothed normal field.
  The build adds per-vertex fields: position along the stomach, a fundus weight, distance from the lesser curvature,
  and wall thickness. Thickness runs from about 2.8 mm in the fundus to 6 mm in the antrum.
- **Rugae:** ridges that run parallel to the lesser curvature (geodesic distance on the surface), meander under noise,
  and are strongest on the greater-curvature side of the body. They flatten in the fundus and near both openings.
- **Nerve fibres:** vagal branches traced across the serosa from the lesser curvature, plus an intramural network at
  myenteric depth in the fundus and upper body.
- **Balloon pocket:** the largest inscribed point of the closed lumen near the cardia.

Frame: millimetres, `X = patient left, Y = superior, Z = anterior`, with the origin at the stomach
bounding-box centre. `manifest.json → frame` gives the transform back to BodyParts3D coordinates.

Rebuild the assets (needs Python 3.10+, about 3 minutes):

```bash
cd anatomy-viewer/tools
pip install -r requirements.txt
./fetch_sources.sh                          # ~60 MB into tools/raw
python build_atlas.py raw ../assets
python build_xray_context.py raw ../assets
```

## Anatomy libraries considered

| Library | Licence | Verdict |
|---|---|---|
| [BodyParts3D 3.0 STL mirror](https://github.com/Kevin-Mattheus-Moerman/BodyParts3D) | CC BY-SA 2.1 JP | **Used as the base.** CT-derived, consistent frame, dense and watertight. |
| [BodyParts3D 4.3 OBJ](https://github.com/olivercase/body_parts_3d_api) | CC BY-SA 2.1 JP | **Used for missing parts** (pancreas, vagus, curvature vessels). Same dataset family as PLAN.md's atlas. |
| [Z-Anatomy](https://github.com/Z-Anatomy/The-blend) | CC BY-SA 4.0 | A polished Blender atlas built on BodyParts3D. Worth a look if the team wants hand-cleaned meshes. It needs Blender export, and share-alike still applies. |
| [HRA 3D Reference Object Library](https://github.com/hubmapconsortium/ccf-3d-reference-object-library) | CC BY 4.0 | Illustrator-made and expert-reviewed, but its abdominal set has liver, spleen, pancreas and gallbladder only, with **no stomach**. |
| [Open Anatomy Explorer](https://github.com/biocat-ugent/Open-Anatomy-Explorer), [Vanatome](https://github.com/vixotic/Vanatome), [Human Atlas](https://github.com/ashemag/human-atlas) | various | Viewers rather than mesh sources. None gives an inside-lumen view, a section with wall layers, or a device rig. |
| AbdomenAtlas / TotalSegmentator CT meshes | various | The future path for a patient-like lumen, as PLAN.md §1 notes. Stomach labels are single masks, with no separate mucosa. |

## Engine API (for the voice and evidence integration)

`window.cryostudio` is the `Engine` instance. The calls map onto the PLAN.md §4 commands:

| PLAN.md command | Engine call |
|---|---|
| `set_view` | `setView('anatomy' \| 'cutaway' \| 'inside')` (and `'xray'`, not in the UI). PLAN.md's `overview` is `anatomy` here. |
| `set_camera` | `focus(id)`, `resetView()`, `insidePreset('cardia' \| 'fundus' \| 'antrum')` |
| `select_structure` | `select(id \| null)` |
| `set_anatomy` | `setVisible(id, bool)`, `setOpacity(id, 0..1)`, `isolate(id)`, `restore()` |
| `set_section` | `setSection({ plane: 'balloon' \| 'coronal' \| 'sagittal' \| 'axial', fraction })` |
| `set_device` | `deviceTo(stage)` |
| `control_playback` | `device.pause() / resume() / next() / stop()` |
| — | `startCooling()`, `stopCooling()`, `setCoolTime(s)`, `setOvershoot(mm)`, `resetLesion()`, `coolingState()` |
| — | `setRiskMode('both' \| 'cold' \| 'pressure' \| 'off')`, `riskRows`, `showWitness(id)` |
| capture | `snapshot()` returns a PNG data URL of the current frame |

Structure IDs are listed in `assets/manifest.json → structures`.

## What is illustrative

The organ shapes and positions come from BodyParts3D, which is one male body. Everything else
is a constructed illustration, not a measurement:
- wall thickness, layer boundaries and rugae
- nerve fibre paths
- device dimensions and placement
- X-ray attenuation values
- the freeze-front growth `D(t) = Dmax·(1 − e^(−t/35 s))`

The freeze front is not a thermal model and makes no injury prediction. The "Experimental
reference" table is published porcine thigh-muscle data and does not drive the animation.
