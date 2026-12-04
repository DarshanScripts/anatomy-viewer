"""X-ray-only context meshes (lung lobes, sternum, upper ribs, costal cartilage) in the same app frame.
Run after build_atlas.py:  python3 build_xray_context.py <raw_dir> <out_dir>"""
import json, os, sys
import numpy as np, trimesh, fast_simplification
sys.argv += [] ; RAW, OUT = sys.argv[1], sys.argv[2]
sys.path.insert(0, os.path.dirname(__file__))
man = json.load(open(os.path.join(OUT, "manifest.json")))
O = np.array(man["frame"]["originBp3dMm"])
from build_atlas_glb import GLB  # noqa: E402
PARTS = {"lungs": ["FMA7337", "FMA7371", "FMA7383", "FMA7333", "FMA7370"],
         "thorax_bones": ["FMA7487", "FMA7488", "FMA8248", "FMA8275", "FMA8066", "FMA8093", "FMA8175", "FMA8202"]}
glb = GLB()
for name, keys in PARTS.items():
    vs, fs, off = [], [], 0
    for k in keys:
        m = trimesh.load(os.path.join(RAW, "bp30", k + ".stl"), force="mesh", process=True)
        m.merge_vertices()
        tgt = 6000 if name == "lungs" else 3000
        if len(m.faces) > tgt:
            v, f = fast_simplification.simplify(m.vertices.astype(np.float32), m.faces.astype(np.int32), 1 - tgt / len(m.faces))
            m = trimesh.Trimesh(v, f, process=True)
        v = m.vertices - O
        v = np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1)
        vs.append(v); fs.append(m.faces + off); off += len(v)
    v = np.concatenate(vs); f = np.concatenate(fs)
    glb.add(name, v, f, (0.8, 0.8, 0.8), normals=trimesh.Trimesh(v, f, process=False).vertex_normals, group="xray")
glb.write(os.path.join(OUT, "xray-context.glb"))
print("xray-context", os.path.getsize(os.path.join(OUT, "xray-context.glb")) // 1024, "KB")
