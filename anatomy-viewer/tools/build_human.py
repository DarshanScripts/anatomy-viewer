"""Sculpted human for the home and new-case screens (MakeHuman 1.x assets, CC0 1.0).

base.obj + macro targets: caucasian, middle age (46 y: 68 % young / 32 % old), average muscle.
GLB morph targets: 0 = female (vs male), 1 = male heavy (max weight), 2 = female heavy.
Scaled to the atlas height and aligned so the BodyParts3D organs sit inside the trunk.

Run:  python3 build_human.py raw/mh ../assets
"""
import json, os, sys
import numpy as np, trimesh

MH, OUT = sys.argv[1], sys.argv[2]
sys.path.insert(0, os.path.dirname(__file__))
from build_atlas_glb import GLB  # noqa: E402

# ---- base mesh: keep the 'body' group only
V, F, group = [], [], None
for line in open(os.path.join(MH, "base.obj")):
    if line.startswith("v "):
        V.append([float(x) for x in line.split()[1:4]])
    elif line.startswith("g "):
        group = line.split()[1].strip()
    elif line.startswith("f ") and group == "body":
        idx = [int(t.split("/")[0]) - 1 for t in line.split()[1:]]
        for k in range(1, len(idx) - 1):
            F.append([idx[0], idx[k], idx[k + 1]])
V = np.array(V)
F = np.array(F)


def target(name):
    d = np.zeros_like(V)
    p = os.path.join(MH, name + ".target")
    for line in open(p):
        if line[:1].isdigit():
            i, x, y, z = line.split()
            d[int(i)] = [float(x), float(y), float(z)]
    return d


YO, OL = 0.68, 0.32
male = V + YO * target("caucasian-male-young") + OL * target("caucasian-male-old")
female = V + YO * target("caucasian-female-young") + OL * target("caucasian-female-old")
male_heavy = male + YO * target("universal-male-young-averagemuscle-maxweight") + OL * target("universal-male-old-averagemuscle-maxweight")
female_heavy = female + YO * target("universal-female-young-averagemuscle-maxweight") + OL * target("universal-female-old-averagemuscle-maxweight")

used = np.unique(F)
remap = -np.ones(len(V), int)
remap[used] = np.arange(len(used))
F2 = remap[F]
shapes = [s[used] * 100.0 for s in (male, female, male_heavy, female_heavy)]  # dm -> mm


def subdiv(P):
    v, f = trimesh.remesh.subdivide_loop(P, F2, iterations=1)
    return v, f


sub = [subdiv(s) for s in shapes]
Fs = sub[0][1]
S = [s[0] for s in sub]

# ---- align with the atlas: same height, organs inside the trunk
man = json.load(open(os.path.join(OUT, "manifest.json")))
O = np.array(man["frame"]["originBp3dMm"])
skin = trimesh.load(sys.argv[3] if len(sys.argv) > 3 else os.path.join(os.path.dirname(OUT), "..", "out", "skin_dec.ply"))
sv = skin.vertices - O
sv = np.stack([sv[:, 0], sv[:, 2], -sv[:, 1]], 1)
h_atlas = sv[:, 1].max() - sv[:, 1].min()
m0 = S[0]
scale = h_atlas / (m0[:, 1].max() - m0[:, 1].min())
S = [s * scale for s in S]
m0 = S[0]
dy = sv[:, 1].min() - m0[:, 1].min()
# trunk slice at stomach height, arms excluded
mb = m0[(np.abs(m0[:, 1] - (0 - dy)) < 40) & (np.abs(m0[:, 0]) < 160)]
ab = sv[(np.abs(sv[:, 1]) < 40) & (np.abs(sv[:, 0]) < 160)]
dx = -(m0[:, 0].min() + m0[:, 0].max()) / 2   # the atlas trunk is centred on x = 0
dz = (ab[:, 2].min() + ab[:, 2].max()) / 2 - (mb[:, 2].min() + mb[:, 2].max()) / 2
S = [s + np.array([dx, dy, dz]) for s in S]


def normals(P):
    return trimesh.Trimesh(P, Fs, process=False).vertex_normals


base, Nb = S[0], normals(S[0])
# abdominal adiposity morph (illustrative): belly apron, flanks, chest, hips, along the surface normals
x, y, z = base[:, 0], base[:, 1], base[:, 2]
front = np.clip(Nb[:, 2], 0, 1); side = np.clip(np.abs(Nb[:, 0]), 0, 1); back = np.clip(-Nb[:, 2], 0, 1)
g = lambda a, c, s: np.exp(-((a - c) / s) ** 2)
trunk = np.clip((175 - np.abs(x)) / 35, 0, 1)
fat = trunk * (95 * front * g(y, -170, 150) * g(x, 0, 150) + 48 * side * g(y, -150, 170) + 26 * front * g(y, 110, 90)
               + 30 * back * g(y, -280, 110) + 14 * back * g(y, -60, 160)) + 18 * g(y, -520, 140) * np.clip((230 - np.abs(x)) / 40, 0, 1)
fat += 10 * np.clip((np.abs(x) - 170) / 30, 0, 1) * np.clip((y + 100) / 120, 0, 1) * np.clip((400 - y) / 80, 0, 1)  # upper arms
belly = base + Nb * fat[:, None]
morphs = [(S[1] - S[0], normals(S[1]) - Nb), (S[2] - S[0], normals(S[2]) - Nb), (S[3] - S[1], normals(S[3]) - normals(S[1])),
          (belly - base, normals(belly) - Nb)]

glb = GLB()
glb.add("human", base, Fs, (0.9, 0.9, 0.92), normals=Nb, group="body")
prim = glb.j["meshes"][-1]["primitives"][0]
prim["targets"] = []
for dp, dn in morphs:
    prim["targets"].append({"POSITION": glb.acc(dp.astype(np.float32), "VEC3", minmax=True),
                            "NORMAL": glb.acc(dn.astype(np.float32), "VEC3")})
glb.j["meshes"][-1]["weights"] = [0, 0.8, 0, 0.8]
glb.j["meshes"][-1]["extras"] = {"targetNames": ["female", "maleHeavy", "femaleHeavy", "abdominalFat"]}
glb.write(os.path.join(OUT, "human.glb"))
print("human", len(base), "verts", len(Fs), "faces; scale", round(scale, 1), "shift", np.round([dx, dy, dz], 1),
      os.path.getsize(os.path.join(OUT, "human.glb")) // 1024, "KB; bbox", np.round([base.min(0), base.max(0)], 0).tolist())
