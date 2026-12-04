"""Obese body surface for the home screen.

BodyParts3D 3.0 skin (FMA7163, (c) DBCLS, CC BY-SA 2.1 JP) decimated, then pushed outward along its
normals by an illustrative subcutaneous-fat field: heaviest over the lower abdomen and flanks, then
chest, hips and thighs, thin on the limbs, face and hands. Written in the same app frame as
stomach-region.glb (manifest.frame).

Run:  python3 build_body.py raw ../assets
"""
import json, os, sys
import numpy as np, trimesh, fast_simplification
sys.path.insert(0, os.path.dirname(__file__))
from build_atlas_glb import GLB  # noqa: E402

RAW, OUT = sys.argv[1], sys.argv[2]
O = np.array(json.load(open(os.path.join(OUT, "manifest.json")))["frame"]["originBp3dMm"])
m = trimesh.load(os.path.join(RAW, "bp30", "FMA7163.stl"), force="mesh", process=True)
# The atlas skin carries interior surfaces; rebuild a clean outer envelope from a filled voxel grid.
from scipy import ndimage
from skimage import measure
PITCH = 5.0
vox = m.voxelized(PITCH)
grid = ndimage.binary_closing(np.pad(vox.matrix, 6), iterations=5)[6:-6, 6:-6, 6:-6]
for k in range(grid.shape[2]):                     # solid axial cross-sections, whatever the openings
    grid[:, :, k] = ndimage.binary_fill_holes(grid[:, :, k])
grid = ndimage.binary_fill_holes(grid)
grid = np.pad(grid, 2)
verts, faces, _, _ = measure.marching_cubes(grid.astype(np.float32), 0.5)
verts = (verts - 2) * PITCH + vox.transform[:3, 3]
m = trimesh.Trimesh(verts, faces[:, ::-1], process=True)
if m.volume < 0:
    m.invert()
trimesh.smoothing.filter_taubin(m, iterations=25)
v, f = fast_simplification.simplify(m.vertices.astype(np.float32), m.faces.astype(np.int32), 1 - 70000 / len(m.faces))
m = trimesh.Trimesh(v, f, process=True)
parts = sorted(m.split(only_watertight=False), key=lambda p: p.area, reverse=True)
main = parts[0]
# keep separate limbs, drop cavity surfaces that sit inside the main envelope
keep = [main] + [p for p in parts[1:] if p.area > main.area * 0.01 and not main.contains(p.vertices[::max(1, len(p.vertices) // 50)]).mean() > 0.5]
m = trimesh.util.concatenate(keep)
print("kept parts", len(keep), "of", len(parts))
print("envelope", len(m.vertices), "verts, watertight", m.is_watertight)

V = m.vertices.copy()
N = m.vertex_normals.copy()
x, y, z = V[:, 0], V[:, 1], V[:, 2]
front = np.clip(-N[:, 1], 0, 1)          # BP3D -y is anterior
back = np.clip(N[:, 1], 0, 1)
side = np.clip(np.abs(N[:, 0]), 0, 1)
g = lambda a, c, s: np.exp(-((a - c) / s) ** 2)
torso = np.clip((190 - np.abs(x)) / 40, 0, 1) * np.clip((z - 780) / 60, 0, 1) * np.clip((1470 - z) / 60, 0, 1)
fat = 6.0 + torso * (16 + 85 * front * g(z, 1010, 150) * g(x, 0, 160) + 52 * side * g(z, 1000, 170)
                     + 20 * front * g(z, 1260, 80) + 26 * back * g(z, 900, 90) + 12 * back * g(z, 1100, 150))
thigh = np.clip((z - 430) / 80, 0, 1) * np.clip((860 - z) / 80, 0, 1) * np.clip((230 - np.abs(x)) / 40, 0, 1)
arm = np.clip((np.abs(x) - 175) / 25, 0, 1) * np.clip((z - 950) / 80, 0, 1)
neck = g(z, 1490, 45) * np.clip((80 - np.abs(x)) / 30, 0, 1)
head = np.clip((z - 1520) / 40, 0, 1)
fat += 22 * thigh + 10 * arm + 12 * neck - 3 * head
fat *= np.clip((z - 120) / 200, 0.15, 1)  # feet and ankles stay slim
m.vertices = V + N * fat[:, None]
trimesh.smoothing.filter_taubin(m, iterations=10)

va = m.vertices - O
va = np.stack([va[:, 0], va[:, 2], -va[:, 1]], 1)
mm = trimesh.Trimesh(va, m.faces, process=False)
glb = GLB()
glb.add("body", va, m.faces, (0.85, 0.75, 0.7), normals=mm.vertex_normals, group="body",
        extra={"_FAT": fat.astype(np.float32)})
glb.write(os.path.join(OUT, "body.glb"))
print("body", len(va), "verts", len(m.faces), "faces; fat mm min/max", round(float(fat.min()), 1), round(float(fat.max()), 1),
      "; size", os.path.getsize(os.path.join(OUT, "body.glb")) // 1024, "KB; bbox", np.round(mm.bounds, 0).tolist())
