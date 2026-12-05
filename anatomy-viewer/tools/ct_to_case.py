"""Turn one abdominal CT into a CryoStudio case: segmented organs, body outline, fat measures, slice volume.

  python tools/ct_to_case.py --ct scan.nii.gz [--seg seg.nii.gz] --id ct-001 --name "Abdominal CT 001"

Without --seg the organs are segmented with TotalSegmentator (pip install totalsegmentator; runs on the
CPU with --fast). Reads NIfTI with nibabel, meshes with scikit-image marching cubes, writes into
assets/cases/<id>/:

  organs.glb   one mesh per structure (app frame: mm, X patient left, Y superior, Z anterior,
               origin at the stomach's centre, as in assets/manifest.json)
  case.json    file fingerprint, scan geometry, organ volumes, stomach neighbours, fat at L3
  volume.png   the CT windowed to -160..240 HU, slices tiled in one greyscale PNG, for the slice planes
  preview.png  axial, coronal and sagittal views through the stomach

assets/cases/index.json lists every case with its file hash, so an uploaded file is matched in the browser.
"""
import argparse
import datetime
import hashlib
import json
import os
import subprocess
import sys
import tempfile

import nibabel as nib
import numpy as np
import trimesh
from scipy import ndimage
from skimage import measure

sys.path.insert(0, os.path.dirname(__file__))
from build_atlas_glb import GLB  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = os.path.join(HERE, "..", "assets", "cases")

# TotalSegmentator v2 "total" labels grouped into the structures the app shows
GROUPS = {
    "stomach": ("Stomach", [6], "organ", [0.86, 0.55, 0.52]),
    "liver": ("Liver", [5], "organ", [0.55, 0.2, 0.17]),
    "spleen": ("Spleen", [1], "organ", [0.45, 0.13, 0.2]),
    "pancreas": ("Pancreas", [7], "organ", [0.9, 0.74, 0.55]),
    "gallbladder": ("Gallbladder", [4], "organ", [0.36, 0.55, 0.25]),
    "kidney_left": ("Left kidney", [3], "organ", [0.6, 0.24, 0.2]),
    "kidney_right": ("Right kidney", [2], "organ", [0.6, 0.24, 0.2]),
    "adrenals": ("Adrenal glands", [8, 9], "organ", [0.85, 0.65, 0.3]),
    "oesophagus": ("Oesophagus", [15], "organ", [0.85, 0.55, 0.5]),
    "duodenum": ("Duodenum", [19], "bowel", [0.88, 0.63, 0.55]),
    "small_bowel": ("Small bowel", [18], "bowel", [0.9, 0.68, 0.6]),
    "colon": ("Colon", [20], "bowel", [0.82, 0.6, 0.5]),
    "bladder": ("Urinary bladder", [21], "organ", [0.85, 0.75, 0.45]),
    "lungs": ("Lung bases", [10, 11, 12, 13, 14], "lung", [0.85, 0.6, 0.62]),
    "heart": ("Heart", [51], "organ", [0.6, 0.15, 0.15]),
    "aorta": ("Aorta", [52], "vessel", [0.78, 0.12, 0.12]),
    "ivc": ("Inferior vena cava", [63], "vessel", [0.22, 0.27, 0.6]),
    "portal": ("Portal and splenic vein", [64], "vessel", [0.3, 0.35, 0.65]),
    "iliac_vessels": ("Iliac vessels", [65, 66, 67, 68], "vessel", [0.5, 0.2, 0.35]),
    "spine": ("Vertebrae", list(range(26, 51)), "bone", [0.92, 0.89, 0.82]),
    "ribs": ("Ribs and cartilage", list(range(92, 117)) + [117], "bone", [0.92, 0.89, 0.82]),
    "pelvis": ("Pelvis and femurs", [25, 75, 76, 77, 78], "bone", [0.92, 0.89, 0.82]),
    "muscles": ("Back, psoas and gluteal muscles", list(range(80, 91)), "muscle", [0.62, 0.2, 0.18]),
}
NEIGHBOURS = ["liver", "spleen", "pancreas", "aorta", "heart", "lungs", "kidney_left", "colon", "small_bowel", "duodenum"]
WINDOW = (-160.0, 240.0)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def segment(ct_path):
    out = tempfile.mkdtemp(prefix="cryo-seg-")
    seg = os.path.join(out, "seg.nii.gz")
    cmd = ["TotalSegmentator", "-i", ct_path, "-o", seg, "--ml", "--fast", "--device", "cpu"]
    print("running", " ".join(cmd))
    subprocess.run(cmd, check=True)
    return seg


def mesh_of(mask, affine, to_app, sigma=1.0, keep=0.5):
    """Smooth marching-cubes surface of a boolean mask, in app coordinates."""
    if mask.sum() < 8:
        return None
    pad = np.pad(mask.astype(np.float32), 2)
    sm = ndimage.gaussian_filter(pad, sigma)
    if sm.max() < 0.5:
        return None
    v, f, _, _ = measure.marching_cubes(sm, 0.5)
    v -= 2
    world = nib.affines.apply_affine(affine, v)
    m = trimesh.Trimesh(to_app(world), f, process=True)
    trimesh.smoothing.filter_taubin(m, iterations=12)
    if keep < 1 and len(m.faces) > 3000:
        import fast_simplification
        vv, ff = fast_simplification.simplify(m.vertices.astype(np.float32), m.faces.astype(np.int64), 1 - keep)
        m = trimesh.Trimesh(vv, ff, process=True)
    m.fix_normals()
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ct", required=True)
    ap.add_argument("--seg")
    ap.add_argument("--id", required=True)
    ap.add_argument("--name", default="CT case")
    args = ap.parse_args()

    out = os.path.join(CASES, args.id)
    os.makedirs(out, exist_ok=True)
    ct_img = nib.as_closest_canonical(nib.load(args.ct))
    seg_img = nib.as_closest_canonical(nib.load(args.seg or segment(args.ct)))
    ct = np.asanyarray(ct_img.dataobj).astype(np.float32)
    seg = np.asanyarray(seg_img.dataobj).astype(np.int16)
    if seg.shape != ct.shape:
        raise SystemExit(f"segmentation {seg.shape} does not match CT {ct.shape}")
    A = ct_img.affine
    zooms = np.array(ct_img.header.get_zooms()[:3], float)
    vox_ml = float(np.prod(zooms)) / 1000.0

    stomach = seg == 6
    if stomach.sum() == 0:
        raise SystemExit("no stomach found in this scan")
    centre_world = nib.affines.apply_affine(A, np.argwhere(stomach).mean(0))

    def to_app(w):  # RAS+ world (x to the patient's right) -> app (X patient left, Y superior, Z anterior)
        d = np.asarray(w, float) - centre_world
        return np.stack([-d[:, 0], d[:, 2], d[:, 1]], 1)

    # ---------------------------------------------------------------- structures
    glb = GLB()
    structures, meshes = [], {}
    for sid, (label, ids, kind, col) in GROUPS.items():
        mask = np.isin(seg, ids)
        n = int(mask.sum())
        if n < 20:
            continue
        m = mesh_of(mask, A, to_app, sigma=1.1 if kind != "bone" else 0.8, keep=0.3 if kind in ("bone", "muscle") else 0.55 if kind == "bowel" else 0.8)
        if m is None:
            continue
        meshes[sid] = m
        glb.add(sid, m.vertices, m.faces, col, normals=m.vertex_normals, group=kind)
        structures.append({"id": sid, "label": label, "kind": kind, "volumeMl": round(n * vox_ml, 1)})

    # body outline from the CT itself (air threshold, largest component, holes filled per slice)
    body = ct > -350
    lab, nl = ndimage.label(body)
    if nl:
        body = lab == (np.argmax(np.bincount(lab.ravel())[1:]) + 1)
    for k in range(body.shape[2]):
        body[:, :, k] = ndimage.binary_fill_holes(body[:, :, k])
    skin = mesh_of(body, A, to_app, sigma=1.4, keep=0.35)
    if skin is not None:
        glb.add("body", skin.vertices, skin.faces, [0.9, 0.88, 0.85], normals=skin.vertex_normals, group="skin")
    glb.write(os.path.join(out, "organs.glb"))

    # ---------------------------------------------------------------- measures
    sm = meshes["stomach"]
    near = []
    for sid in NEIGHBOURS:
        if sid in meshes:
            d = trimesh.proximity.ProximityQuery(meshes[sid]).signed_distance(sm.vertices[:: max(1, len(sm.vertices) // 3000)])
            near.append({"id": sid, "label": GROUPS[sid][0], "minMm": round(float(max(0.0, -d.max())), 1)})
    near.sort(key=lambda x: x["minMm"])

    # fat at the level of L3 (label 29), the usual body-composition slice
    fat = None
    l3 = np.argwhere(seg == 29)
    if len(l3):
        k = int(round(l3[:, 2].mean()))
        sl, bd = ct[:, :, k], body[:, :, k]
        fat_px = (sl >= -190) & (sl <= -30) & bd
        # subcutaneous fat is the fat ring that reaches the skin; the rest lies inside the wall
        band = bd & ~ndimage.binary_erosion(bd, iterations=3)
        lab2, _ = ndimage.label(ndimage.binary_opening(fat_px, iterations=1))
        ring = np.isin(lab2, np.unique(lab2[band & (lab2 > 0)]))
        sub = fat_px & ring
        px = zooms[0] * zooms[1] / 100.0  # cm^2
        perim = measure.perimeter(bd) * zooms[0] / 10.0
        fat = {"level": "L3", "slice": k, "totalFatCm2": round(float(fat_px.sum() * px), 1),
               "visceralFatCm2": round(float((fat_px & ~sub).sum() * px), 1),
               "subcutaneousFatCm2": round(float(sub.sum() * px), 1),
               "waistCm": round(float(perim), 1)}

    # ---------------------------------------------------------------- slice volume for the browser
    lo, hi = WINDOW
    vol = np.clip((ct - lo) / (hi - lo) * 255, 0, 255).astype(np.uint8)
    vol[~ndimage.binary_dilation(body, iterations=1)] = 0  # drop the table and anything outside the patient
    # slices tiled into one greyscale PNG: tile k holds slice k, image x = voxel i, image y = voxel j
    nx, ny, nz = vol.shape
    cols = int(np.ceil(np.sqrt(nz)))
    rows = int(np.ceil(nz / cols))
    mosaic = np.zeros((rows * ny, cols * nx), np.uint8)
    for k in range(nz):
        r0, c0 = (k // cols) * ny, (k % cols) * nx
        mosaic[r0:r0 + ny, c0:c0 + nx] = vol[:, :, k].T
    from PIL import Image
    Image.fromarray(mosaic, "L").save(os.path.join(out, "volume.png"), optimize=True)
    stale = os.path.join(out, "volume.bin")
    if os.path.exists(stale):
        os.remove(stale)
    P = np.array([[-1, 0, 0], [0, 0, 1], [0, 1, 0]], float)  # app -> world direction
    app2world = np.eye(4)
    app2world[:3, :3] = P
    app2world[:3, 3] = centre_world
    app2vox = np.linalg.inv(A) @ app2world
    corners = np.array([[0, 0, 0], np.array(ct.shape) - 1], float)
    box = to_app(nib.affines.apply_affine(A, corners))

    # ---------------------------------------------------------------- preview (matplotlib)
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        c = np.round(np.argwhere(stomach).mean(0)).astype(int)
        fig, ax = plt.subplots(1, 3, figsize=(12, 4.2), dpi=110, facecolor="#0f1012")
        # radiological convention: the patient's right on the left of the image
        views = [(ct[::-1, :, c[2]].T, stomach[::-1, :, c[2]].T, zooms[1] / zooms[0], "Axial"),
                 (ct[::-1, c[1], :].T, stomach[::-1, c[1], :].T, zooms[2] / zooms[0], "Coronal"),
                 (ct[c[0], ::-1, :].T, stomach[c[0], ::-1, :].T, zooms[2] / zooms[1], "Sagittal")]
        for a, (img, msk, asp, t) in zip(ax, views):
            a.imshow(img, cmap="gray", vmin=lo, vmax=hi, origin="lower", aspect=asp)
            a.contour(msk, levels=[0.5], colors=["#5aa9ff"], linewidths=1.2, origin="lower")
            a.set_title(t, color="#ddd", fontsize=10)
            a.axis("off")
        fig.tight_layout()
        fig.savefig(os.path.join(out, "preview.png"), facecolor=fig.get_facecolor())
        plt.close(fig)
    except ImportError:
        pass

    case = {
        "id": args.id, "name": args.name, "created": datetime.date.today().isoformat(),
        "file": {"name": os.path.basename(args.ct), "sha256": sha256(args.ct), "bytes": os.path.getsize(args.ct)},
        "scan": {"shape": list(map(int, ct.shape)), "spacingMm": [round(float(z), 3) for z in zooms],
                 "lengthMm": round(float(ct.shape[2] * zooms[2]), 1), "window": list(WINDOW),
                 "boxApp": np.round(box, 1).tolist(),
                 "appToVoxel": np.round(app2vox, 6).tolist(), "volume": {"file": "volume.png", "tiles": [cols, rows],
                            "note": "greyscale mosaic, tile k = slice k, x = voxel i, y = voxel j"}},
        "frame": {"units": "mm", "axes": "X=patient left, Y=superior, Z=anterior", "origin": "stomach centre",
                  "originWorldRas": np.round(centre_world, 2).tolist()},
        "segmentation": "TotalSegmentator v2 (total, 3 mm)",
        "structures": structures, "stomachNeighbours": near, "fat": fat,
        "stomach": {"volumeMl": next(s["volumeMl"] for s in structures if s["id"] == "stomach"),
                    "extentMm": np.round(sm.extents, 1).tolist()},
    }
    json.dump(case, open(os.path.join(out, "case.json"), "w"), indent=1)

    idx_path = os.path.join(CASES, "index.json")
    idx = json.load(open(idx_path)) if os.path.exists(idx_path) else {"cases": []}
    idx["cases"] = [c for c in idx["cases"] if c["id"] != args.id] + [
        {"id": args.id, "name": args.name, "sha256": case["file"]["sha256"], "file": case["file"]["name"],
         "slices": int(ct.shape[2])}]
    json.dump(idx, open(idx_path, "w"), indent=1)
    print(json.dumps({k: case[k] for k in ("stomach", "fat", "stomachNeighbours")}, indent=1))
    print("wrote", out, sorted(os.listdir(out)))


if __name__ == "__main__":
    main()
