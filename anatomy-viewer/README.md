# CryoStudio stomach anatomy viewer

A standalone Three.js workspace for the upper abdomen around the stomach. It shows the stomach
in four views and simulates an illustrative dual-balloon cryocatheter. A shaft passes down the
oesophagus through the cardia, an anchor balloon seats at the junction, and a cryoballoon
inflates against the fundic wall. The balloon then cools, and a freeze front grows through the
wall and ablates the nerve fibres it reaches.

Everything runs locally with no network: three.js is vendored and the anatomy ships in `assets/`.

## Run it

The page uses ES modules, so serve the folder over HTTP. Opening `index.html` from disk does not work.

```bash
cd anatomy-viewer
python -m http.server 8080        # or: npx serve .
# open http://localhost:8080
```

## Views

| View | What it shows | How |
|---|---|---|
| **Anatomy** `1` | Stomach, oesophagus, duodenum, liver, gallbladder, spleen, pancreas, coeliac vessels, vagus trunks. Diaphragm, kidneys, adrenals, colon and skeleton are in Structures. | Procedural PBR tissue shaders (wet clearcoat, sheen, bump, serosal vessels), image-based light plus key and rim lights |
| **X-ray** `2` | AP radiograph with barium (or air) in the stomach, ribs, spine, lung bases, and the radiopaque catheter and markers. Drag to rotate the C-arm. | A real digitally reconstructed radiograph. Each closed mesh adds `±distance × attenuation` per pixel into a float buffer, so every pixel holds the attenuation summed along its ray. The composite adds film response, unsharp mask, grain and vignette. |
| **Cutaway** `3` | A section plane (coronal, sagittal or axial, with position and flip). The gastric wall is capped in three layers: muscularis, submucosa, and mucosa with rugae. While cooling, the ice ball and isotherm rings show in the section. | Stencil parity caps, one bit per layer or organ group. Hollow structures (oesophagus, duodenum, vessels) are drawn cut open. |
| **Inside stomach** `4` | Endoscopic view of the folded lining. Presets: Cardia and fundus, Fundus, Antrum to pylorus. Drag to look around, scroll or W/S to move. | Lumen-side shell, camera-mounted scope light, barrel distortion and scope vignette. Movement is ray-clamped so the camera stays inside the lumen. |

Device stages follow PLAN.md: `withdrawn → inserted → anchorInflated → seated → deployed`, with
Pause, Next and Stop. Deploying from Anatomy switches to Cutaway and moves the section plane
through the balloon centre. Then **Start cooling** runs the freeze. The readout shows the
freeze-front depth, the lesion depth, and the share of serosal and intramural fibre length inside the
zone. **Stop cooling** thaws the tissue and leaves a blanched lesion with a hyperaemic margin.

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
| `set_view` | `setView('anatomy' \| 'xray' \| 'cutaway' \| 'inside')`. PLAN.md's `overview` is `anatomy` here; `xray` is new. |
| `set_camera` | `focus(id)`, `resetView()`, `insidePreset('cardia' \| 'fundus' \| 'antrum')` |
| `select_structure` | `select(id \| null)` |
| `set_anatomy` | `setVisible(id, bool)`, `setOpacity(id, 0..1)`, `isolate(id)`, `restore()` |
| `set_section` | `setSection({ plane, fraction, flip })` |
| `set_device` | `deviceTo(stage)` |
| `control_playback` | `device.pause() / resume() / next() / stop()` |
| — | `startCooling()`, `stopCooling()`, `resetLesion()`, `setCooling({ maxDepth, speed })`, `coolingState()` |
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
