# Attribution and licences

## Anatomy meshes: BodyParts3D

`assets/stomach-region.glb` and `assets/xray-context.glb` are derived from **BodyParts3D**,
© The Database Center for Life Science (DBCLS), licensed under
[Creative Commons Attribution-Share Alike 2.1 Japan](https://creativecommons.org/licenses/by-sa/2.1/jp/deed.en).
Derivative assets and renders must keep this credit and stay under the same share-alike terms.

| Source | Version | Used for |
|---|---|---|
| [Kevin-Mattheus-Moerman/BodyParts3D](https://github.com/Kevin-Mattheus-Moerman/BodyParts3D) (STL mirror of DBCLS 20110915) | 3.0 | Base frame. Stomach, oesophagus, duodenum, liver, gallbladder, spleen, diaphragm, kidneys, aorta, IVC, coeliac trunk, left gastric, common hepatic and splenic arteries, splenic vein, ribs 5–12, T10–L2, sternum, lung lobes |
| [olivercase/body_parts_3d_api @ fd527e6](https://github.com/olivercase/body_parts_3d_api/tree/fd527e6f4daf732fd814314d9257df5877b844bc) (OBJ) | 4.3 | Pancreas, left and right vagus trunks, right gastric and both gastro-omental arteries, left gastric and portal veins, adrenal glands, transverse colon |

The 4.3 parts were moved into the 3.0 frame by blending translation-only ICP fits of eleven shared
neighbours. The fit residuals are in `assets/manifest.json` under `sources.registration`.

## Modifications made by `tools/build_atlas.py`

- Taubin smoothing, quadric decimation of large meshes, and two Loop subdivisions of the stomach.
- Openings cut at the cardia and pylorus, with oesophagus and duodenum trimmed to open into the stomach.
- **Illustrative, not image-derived:** gastric rugae, wall thickness and layer boundaries,
  the nerve fibre paths, and the balloon pocket. None of these are measured from a patient or the source data.

## Body: MakeHuman

`assets/human.glb` is built by `tools/build_human.py` from the MakeHuman 1.x base mesh and macro targets
([makehumancommunity/makehuman](https://github.com/makehumancommunity/makehuman)), released under CC0 1.0.
The abdominal-fat morph is our own illustrative addition.

## Code

- three.js r187 (MIT), vendored under `vendor/three/`. See `vendor/three/LICENSE`.
- Motion 15 (MIT), vendored under `vendor/motion/`.
- Rough.js 4.6 (MIT), vendored under `vendor/rough/`, draws the procedure notes.
- Host Grotesk and Mona Sans (SIL Open Font License 1.1), vendored under `vendor/fonts/` with their licences.
- The simplex noise in `src/glsl.js` is the Ashima Arts / Ian McEwan implementation (MIT).

## Experimental reference

The table in the Cryoablation panel reproduces six published means ± SD from Masuda et al.,
Europace 2024;26(Suppl 1):euae102.082 ([PubMed](https://pubmed.ncbi.nlm.nih.gov/38767127/)).
The study used porcine thigh muscle in a pulmonary-vein model. The table is not a gastric
temperature estimate or injury prediction, and it does not drive the animation.

## CT and segmentation

- CT `assets/ct/abdominal-ct-001.nii.gz` (case ct-001): the example CT from the TotalSegmentator repository
  (https://github.com/wasserth/TotalSegmentator, Apache 2.0; TotalSegmentator dataset, CC BY 4.0).
- Segmentation: TotalSegmentator 2 (Wasserthal et al., Radiology: Artificial Intelligence 2023), `total` task, `--fast`.
- Muscles on the home page: BodyParts3D 3.0, © The Database Center for Life Science, CC BY-SA 2.1 JP, via
  https://github.com/Kevin-Mattheus-Moerman/BodyParts3D.
