"""Build the muscular body for the home page from BodyParts3D 3.0 (CC BY-SA 2.1 JP).

Every skeletal muscle under "muscular system" (FMA72954) is loaded, decimated and merged into one
mesh, then sampled into a point cloud for the particle layer. Coordinates go to the app frame
recorded in assets/manifest.json (app = (x - ox, z - oz, -(y - oy)), millimetres).

  python tools/build_muscles.py --raw ~/raw/muscle --list muscles.json

Writes assets/muscles.glb: the merged surface ("muscles") and a point cloud sampled on it
("muscle-points", a glTF POINTS primitive with normals).
"""
import argparse
import json
import os
import re
import sys

import fast_simplification
import numpy as np
import trimesh

sys.path.insert(0, os.path.dirname(__file__))
from build_atlas_glb import GLB  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--raw", required=True, help="folder with FMA*.stl muscle files")
ap.add_argument("--list", required=True, help="json {FMA id: name}")
ap.add_argument("--keep", type=float, default=0.012, help="fraction of faces kept per muscle")
ap.add_argument("--points", type=int, default=90000)
args = ap.parse_args()

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "..", "assets")
frame = json.load(open(os.path.join(ASSETS, "manifest.json")))["frame"]
O = np.array(frame["originBp3dMm"])

# visceral and cardiac "muscles" are not part of the skeletal muscle body
SKIP = re.compile(r"papillary|ventric|septum|colon|rectum|anal|sphincter|bladder|uter|detrusor|pharyn|laryn|"
                  r"tongue|oesoph|esoph|stomach|intestin|cremaster|dartos", re.I)

names = json.load(open(args.list))
V, F, off = [], [], 0
used = 0
for fid, name in sorted(names.items()):
    if SKIP.search(name):
        continue
    p = os.path.join(args.raw, f"{fid}.stl")
    if not os.path.exists(p):
        continue
    m = trimesh.load(p, process=True)
    if len(m.faces) < 50:
        continue
    keep = max(args.keep, 120 / len(m.faces))
    v, f = fast_simplification.simplify(m.vertices.astype(np.float32), m.faces.astype(np.int64), 1 - min(keep, 0.9))
    if len(f) < 8:
        continue
    V.append(v)
    F.append(f + off)
    off += len(v)
    used += 1

V = np.concatenate(V).astype(np.float64)
F = np.concatenate(F)
app = np.stack([V[:, 0] - O[0], V[:, 2] - O[2], -(V[:, 1] - O[1])], 1)
mesh = trimesh.Trimesh(app, F, process=True)
mesh.fix_normals()
print("muscles", used, "faces", len(mesh.faces), "verts", len(mesh.vertices),
      "bounds", np.round(mesh.bounds, 1).tolist())

glb = GLB()
glb.add("muscles", mesh.vertices, mesh.faces, [0.62, 0.16, 0.15], normals=mesh.vertex_normals, group="body")
# area-weighted surface samples for the particle layer, normals from their faces
pts, fi = trimesh.sample.sample_surface_even(mesh, args.points, seed=7)
if len(pts) < args.points * 0.8:
    pts, fi = trimesh.sample.sample_surface(mesh, args.points, seed=7)
glb.add_points("muscle-points", pts, mesh.face_normals[fi], color=(0.78, 0.2, 0.17))
glb.write(os.path.join(ASSETS, "muscles.glb"))
print("points", len(pts), "glb", os.path.getsize(os.path.join(ASSETS, "muscles.glb")) // 1024, "KB")
