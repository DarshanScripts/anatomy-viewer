"""Build the stomach-region anatomy asset used by anatomy-viewer.

Sources (both CC BY-SA 2.1 JP, BodyParts3D, DBCLS):
  * BodyParts3D 3.0 (20110915) STL mirror: github.com/Kevin-Mattheus-Moerman/BodyParts3D
    -> main organs, skeleton and the vessels that exist in 3.0. This is the base frame.
  * BodyParts3D 4.3 OBJ mirror: github.com/olivercase/body_parts_3d_api @ fd527e6
    -> pancreas, vagus trunks, gastro-epiploic / right gastric arteries, adrenals, colon,
       portal vein. Registered into the 3.0 frame by blending per-organ rigid ICP fits
       of shared neighbours (stomach, duodenum, spleen, aorta, splenic vein, ...).

Output (app frame, millimetres, Y up):
  X = BP3D x  (patient left  = +X)
  Y = BP3D z  (superior      = +Y)
  Z = -BP3D y (anterior      = +Z)
  then translated so the origin is ORIGIN_BP3D (recorded in the manifest).

Run:  python3 build_atlas.py raw ../assets
raw must contain bp30/<FMA>.stl and bp43/<FJ..>.obj (run fetch_sources.sh first).
"""
import glob
import json
import math
import os
import struct
import sys

import fast_simplification
import numpy as np
import scipy.sparse as sp
import trimesh
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree

RAW = sys.argv[1] if len(sys.argv) > 1 else "raw"
OUT = sys.argv[2] if len(sys.argv) > 2 else "out"
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)

# ---------------------------------------------------------------- catalogue
# id, label, group, source, file key, target faces (None = keep), taubin iterations
CATALOGUE = [
    ("stomach", "Stomach", "organ", "30", "FMA7148", None, 6),
    ("oesophagus", "Oesophagus", "organ", "30", "FMA7131", None, 8),
    ("duodenum", "Duodenum", "organ", "30", "FMA7206", None, 6),
    ("liver", "Liver", "organ", "30", "FMA7197", None, 6),
    ("gallbladder", "Gallbladder", "organ", "30", "FMA7202", 6000, 6),
    ("spleen", "Spleen", "organ", "30", "FMA7196", None, 6),
    ("pancreas", "Pancreas", "organ", "43", "FMA63120", None, 4),
    ("diaphragm", "Diaphragm", "organ", "30", "FMA13295", 24000, 4),
    ("kidney_l", "Left kidney", "context", "30", "FMA7205", 8000, 4),
    ("kidney_r", "Right kidney", "context", "30", "FMA7204", 8000, 4),
    ("adrenal_l", "Left adrenal gland", "context", "43", "FMA15630", 3000, 4),
    ("adrenal_r", "Right adrenal gland", "context", "43", "FMA15629", 3000, 4),
    ("colon_t", "Transverse colon", "context", "43", "FMA14546", None, 4),
    ("aorta", "Aorta", "vessel", "30", "FMA3784", 8000, 3),
    ("ivc", "Inferior vena cava", "vessel", "30", "FMA10951", 5000, 3),
    ("coeliac", "Coeliac trunk", "vessel", "30", "FMA50737", None, 3),
    ("a_gastric_l", "Left gastric artery", "vessel", "30", "FMA14768", None, 3),
    ("a_hepatic", "Common hepatic artery", "vessel", "30", "FMA14771", None, 3),
    ("a_splenic", "Splenic artery", "vessel", "30", "FMA14773", None, 3),
    ("v_splenic", "Splenic vein", "vessel", "30", "FMA14331", None, 3),
    ("a_gastric_r", "Right gastric artery", "vessel", "43", "FMA14776", None, 2),
    ("a_gastroepiploic_l", "Left gastro-omental artery", "vessel", "43", "FMA14796", None, 2),
    ("a_gastroepiploic_r", "Right gastro-omental artery", "vessel", "43", "FMA14781", None, 2),
    ("v_gastric_l", "Left gastric vein", "vessel", "43", "FMA15399", None, 2),
    ("v_portal", "Portal vein", "vessel", "43", "FMA71904", None, 2),
    ("vagus_l", "Left vagus / anterior vagal trunk", "nerve", "43", "FMA18157", 9000, 2),
    ("vagus_r", "Right vagus / posterior vagal trunk", "nerve", "43", "FMA18151", 9000, 2),
]
BONES = [
    ("FMA10037", "T10 vertebra"), ("FMA10059", "T11 vertebra"), ("FMA10081", "T12 vertebra"),
    ("FMA13072", "L1 vertebra"), ("FMA13073", "L2 vertebra"),
    ("FMA8229", "Right 7th rib"), ("FMA8256", "Left 7th rib"), ("FMA8283", "Right 8th rib"),
    ("FMA8310", "Left 8th rib"), ("FMA8364", "Right 9th rib"), ("FMA8391", "Left 9th rib"),
    ("FMA8445", "Right 10th rib"), ("FMA8472", "Left 10th rib"), ("FMA8531", "Right 11th rib"),
    ("FMA8532", "Left 11th rib"), ("FMA8533", "Right 12th rib"), ("FMA8534", "Left 12th rib"),
]
# 3.0 <-> 4.3 shared structures used as registration anchors
ANCHORS = ["FMA7148", "FMA7131", "FMA7206", "FMA7196", "FMA3784", "FMA14331", "FMA14773",
           "FMA7205", "FMA7204", "FMA10081", "FMA13072"]


def load30(fma):
    m = trimesh.load(os.path.join(RAW, "bp30", fma + ".stl"), force="mesh", process=True)
    m.merge_vertices()
    return m


def load43(fma):
    files = sorted(glob.glob(os.path.join(RAW, "bp43", f"*_{fma}_*.obj")))
    m = trimesh.load(files[0], force="mesh", process=True)  # duplicates share a BP id; keep one
    m.merge_vertices()
    return m


# ---------------------------------------------------------------- registration 4.3 -> 3.0
def icp_fit(src, dst):
    """Translation-only ICP (robust for thin vessels and revised organ shapes)."""
    pts = src.sample(4000, return_index=False)
    t = dst.vertices.mean(0) - src.vertices.mean(0)
    for _ in range(40):
        cp, d, _ = dst.nearest.on_surface(pts + t)
        keep = d < np.percentile(d, 90)
        step = (cp - (pts + t))[keep].mean(0)
        t = t + step
        if np.linalg.norm(step) < 0.01:
            break
    _, d, _ = dst.nearest.on_surface(pts + t)
    T = np.eye(4)
    T[:3, 3] = t
    return T, float(np.mean(d ** 2))


print("registering 4.3 -> 3.0 ...")
anchor_fits = []
for fma in ANCHORS:
    a43, a30 = load43(fma), load30(fma)
    T, cost = icp_fit(a43, a30)
    anchor_fits.append((fma, a43, T))
    print(f"  {fma:9s} rms={math.sqrt(cost):5.2f} mm  t={np.round(T[:3, 3], 1)}")


def register(mesh43):
    v = mesh43.vertices
    acc = np.zeros_like(v)
    wsum = np.zeros(len(v))
    for _, a43, T in anchor_fits:
        d = np.abs(trimesh.proximity.signed_distance(a43, v)) if a43.is_watertight else \
            a43.nearest.on_surface(v)[1]
        w = 1.0 / (d + 8.0) ** 3
        acc += w[:, None] * trimesh.transform_points(v, T)
        wsum += w
    out = mesh43.copy()
    out.vertices = acc / wsum[:, None]
    return out


# ---------------------------------------------------------------- frame
def to_app(v):
    return np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1)


def taubin(m, it):
    if it:
        trimesh.smoothing.filter_taubin(m, lamb=0.5, nu=-0.53, iterations=it)
    return m


def decimate(m, target):
    if target and len(m.faces) > target:
        v, f = fast_simplification.simplify(m.vertices.astype(np.float32), m.faces.astype(np.int32),
                                            1.0 - target / len(m.faces))
        m = trimesh.Trimesh(v, f, process=True)
    return m


import pickle
CACHE = os.path.join(RAW, "_organs.pkl")  # speeds up re-runs; delete to rebuild from the sources
if os.path.exists(CACHE):
    meshes, bones = pickle.load(open(CACHE, "rb"))
    meshes = {k: trimesh.Trimesh(np.array(m.vertices), np.array(m.faces), process=False) for k, m in meshes.items()}
    bones = {k: (lab, trimesh.Trimesh(np.array(m.vertices), np.array(m.faces), process=False)) for k, (lab, m) in bones.items()}
    CATALOGUE_TODO = []
else:
    meshes, bones = {}, {}
    CATALOGUE_TODO = CATALOGUE
for cid, label, group, src, key, target, smooth in CATALOGUE_TODO:
    m = load30(key) if src == "30" else register(load43(key))
    m = decimate(m, target)
    m = taubin(m, smooth)
    meshes[cid] = m
for key, label in (BONES if CATALOGUE_TODO else []):
    m = taubin(decimate(load30(key), 5000), 2)
    bones[key] = (label, m)

# vagus trunks: keep only the abdominal / lower thoracic part
for vid in ("vagus_l", "vagus_r"):
    m = meshes[vid]
    top = meshes["stomach"].bounds[1][2] + 140
    keep = m.triangles_center[:, 2] < top
    m.update_faces(keep)
    m.remove_unreferenced_vertices()

# ---------------------------------------------------------------- penetration fix for registered organs
def push_out(m, blockers, margin=0.8, iters=3):
    for _ in range(iters):
        moved = 0
        for b in blockers:
            sd = trimesh.proximity.signed_distance(b, m.vertices)  # + inside
            inside = sd > -margin
            if not inside.any():
                continue
            cp, _, tri = b.nearest.on_surface(m.vertices[inside])
            n = b.face_normals[tri]
            m.vertices[inside] = cp + n * margin
            moved += int(inside.sum())
        trimesh.smoothing.filter_laplacian(m, lamb=0.3, iterations=2)
        if not moved:
            break
    return m


def push_out_smooth(m, blocker, margin, iters=5, smooth=25):
    """Move a mesh out of `blocker` with a smoothed displacement field (tubes shift, not flatten)."""
    E = m.edges_unique
    Am = sp.coo_matrix((np.ones(len(E) * 2), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])),
                       shape=(len(m.vertices),) * 2).tocsr()
    dg = np.asarray(Am.sum(1)).ravel() + 1
    for _ in range(iters):
        sd = trimesh.proximity.signed_distance(blocker, m.vertices)  # + inside
        need = np.maximum(sd + margin, 0)
        if need.max() < 0.05:
            break
        _, _, tri = blocker.nearest.on_surface(m.vertices)
        d = blocker.face_normals[tri] * need[:, None]
        for _ in range(smooth):
            d = (Am @ d + d) / dg[:, None]
            # never let smoothing reduce the push a penetrating vertex needs
            L = np.linalg.norm(d, axis=1, keepdims=True) + 1e-9
            d = np.where(need[:, None] > 0, d * np.maximum(L, need[:, None]) / L, d)
        m.vertices = m.vertices + d
    return m


for cid, margin in (("spleen", 1.0), ("a_gastroepiploic_l", 2.5), ("a_gastroepiploic_r", 2.5), ("a_gastric_r", 2.5),
                    ("a_gastric_l", 2.0), ("v_gastric_l", 2.0), ("vagus_r", 1.5), ("vagus_l", 1.5)):
    push_out_smooth(meshes[cid], meshes["stomach"], margin)

for cid in (("pancreas", "colon_t", "adrenal_l", "adrenal_r") if CATALOGUE_TODO else ()):
    blockers = [meshes[k] for k in ("stomach", "duodenum", "kidney_l", "kidney_r", "spleen", "liver")
                if k != cid and meshes[k].is_watertight]
    push_out(meshes[cid], blockers)
for cid, m in meshes.items():
    if not m.is_watertight:
        trimesh.repair.fill_holes(m)
if CATALOGUE_TODO:
    pickle.dump((meshes, bones), open(CACHE, "wb"))
print("watertight:", {k: m.is_watertight for k, m in meshes.items()})

# ---------------------------------------------------------------- landmarks (BP3D frame)
stom = meshes["stomach"]
oes = meshes["oesophagus"]
duo = meshes["duodenum"]


def centerline(m, z0, z1, step):
    pts = []
    for z in np.arange(z1, z0, -step):
        sec = m.section(plane_origin=[0, 0, z], plane_normal=[0, 0, 1])
        if sec is None:
            continue
        loops = sec.discrete
        if not loops:
            continue
        big = max(loops, key=lambda l: len(l))
        pts.append(big.mean(0))
    return np.array(pts)


oes_line = centerline(oes, oes.bounds[0][2], oes.bounds[1][2] - 2, 4.0)
inside_oes = stom.contains(oes_line)
first_in = int(np.argmax(inside_oes)) if inside_oes.any() else len(oes_line) - 1
gej = oes_line[max(first_in - 1, 0)]
cp, _, _ = stom.nearest.on_surface(gej[None])
gej = cp[0]
# pylorus: closest pair stomach <-> duodenum near the duodenal bulb
dcp, dd, _ = stom.nearest.on_surface(duo.vertices)
k = int(np.argmin(dd))
pylorus = (dcp[k] + duo.vertices[k]) / 2
cp, _, _ = stom.nearest.on_surface(pylorus[None])
pylorus = cp[0]
print("GEJ", np.round(gej, 1), "pylorus", np.round(pylorus, 1))

ORIGIN_BP3D = np.round(stom.bounds.mean(0), 1)


def app(v):
    return to_app(np.asarray(v, float) - ORIGIN_BP3D)


# trim oesophagus / duodenum parts inside the stomach so their lumens open into it
for cid in ("oesophagus", "duodenum"):
    m = meshes[cid]
    inside = stom.contains(m.triangles_center)
    m.update_faces(~inside)
    m.remove_unreferenced_vertices()

# ---------------------------------------------------------------- stomach base surface (high res)
base = stom.copy()
base = base.subdivide_loop(iterations=2)
taubin(base, 4)
V = base.vertices.copy()
F = base.faces.copy()
print("stomach base", len(V), "verts", len(F), "faces")

# openings: remove faces near the GEJ and the pylorus
R_CARDIA, R_PYLORUS = 9.5, 5.5
fc = V[F].mean(1)
cut = (np.linalg.norm(fc - gej, axis=1) < R_CARDIA) | (np.linalg.norm(fc - pylorus, axis=1) < R_PYLORUS)
F = F[~cut]
used = np.unique(F)
remap = -np.ones(len(V), int)
remap[used] = np.arange(len(used))
V = V[used]
F = remap[F]
base = trimesh.Trimesh(V, F, process=False)

# smoothed outward normals
N = base.vertex_normals.copy()
adj = base.vertex_adjacency_graph
A = sp.coo_matrix(trimesh.graph.edges_to_coo(base.edges_unique, data=np.ones(len(base.edges_unique))))
A = (A + A.T).tocsr()
deg = np.asarray(A.sum(1)).ravel()
for _ in range(12):
    N = (A @ N + N) / (deg[:, None] + 1)
    N /= np.linalg.norm(N, axis=1, keepdims=True)

# geodesic-ish fields on the edge graph
E = base.edges_unique
L = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1)
G = sp.coo_matrix((np.r_[L, L], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(len(V),) * 2).tocsr()
boundary = trimesh.grouping.group_rows(base.edges_sorted, require_count=1)
bverts = np.unique(base.edges_sorted[boundary])
cardia_rim = bverts[np.linalg.norm(V[bverts] - gej, axis=1) < R_CARDIA + 4]
pylorus_rim = bverts[np.linalg.norm(V[bverts] - pylorus, axis=1) < R_PYLORUS + 4]
d_c = dijkstra(G, indices=cardia_rim, min_only=True)
d_p = dijkstra(G, indices=pylorus_rim, min_only=True)
s_along = d_c / (d_c + d_p)

# lesser curvature = shortest surface path from cardia rim to pylorus rim
dist, pred, _src = dijkstra(G, indices=cardia_rim, min_only=True, return_predecessors=True)
end = pylorus_rim[np.argmin(dist[pylorus_rim])]
path = [end]
while pred[path[-1]] >= 0:
    path.append(pred[path[-1]])
lesser = np.array(path[::-1])
d_l = dijkstra(G, indices=lesser, min_only=True)
print("lesser curvature path", len(lesser), "verts; max distance to it", round(float(d_l.max()), 1))

# which side (anterior / posterior) of the lesser curvature each vertex lies on
lc_pts = V[lesser]
tree = cKDTree(lc_pts)
_, nn = tree.query(V)
side = np.sign(-(V[:, 1] - lc_pts[nn, 1]) + 1e-6)  # BP3D -y is anterior

# fundus: above the cardia and lateral (patient left) of it
up = V[:, 2] - gej[2]
fundus = np.clip((up + 8) / 22, 0, 1) * np.clip((V[:, 0] - gej[0] + 6) / 18, 0, 1)


# value noise in 3-D (deterministic) for fold meander
def vnoise(p, freq, seed):
    q = p * freq
    i = np.floor(q).astype(int)
    f = q - i
    f = f * f * (3 - 2 * f)

    def h(ix, iy, iz):
        n = (ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791) ^ (seed * 2654435761)
        n = (n ^ (n >> 13)) * 1274126177
        return ((n & 0xFFFF) / 65535.0) * 2 - 1

    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                out = out + w * h(i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz)
    return out


def fbm(p, freq, seed, octaves=3):
    s, a, t = 0, 1, 0
    for o in range(octaves):
        s += a * vnoise(p, freq * 2 ** o, seed + o)
        t += a
        a *= 0.5
    return s / t


# gastric rugae: ridges running parallel to the lesser curvature, meandering, strongest on the
# greater-curvature side of the body, flatter in fundus, antrum and at both openings.
SPACING = 8.5
warp = 0.55 * fbm(V, 0.035, 11) + 0.25 * fbm(V, 0.09, 23)
phase = d_l / SPACING + warp + 0.15 * side
ridge = (0.5 + 0.5 * np.cos(2 * np.pi * phase)) ** 3
breakup = np.clip(0.65 + 0.9 * fbm(V, 0.06, 41), 0, 1)  # folds merge / fade
body = np.clip((s_along - 0.06) / 0.12, 0, 1) * np.clip((0.93 - s_along) / 0.2, 0, 1)
gc = np.clip((d_l - 6) / 45, 0, 1)
amp = 3.6 * body * (0.35 + 0.65 * gc) * (1 - 0.55 * fundus)
rim_fade = np.clip(np.minimum(d_c, d_p) / 10, 0, 1)
rugae = amp * ridge * breakup * rim_fade
rugae += 0.45 * rim_fade * (0.5 + 0.5 * fbm(V, 0.25, 77))  # mucosal mounds / areae

# wall thickness (mm): fundus thinner, antrum thicker
thick = 3.4 + 1.2 * np.clip(s_along / 0.5, 0, 1) + 1.6 * np.clip((s_along - 0.6) / 0.35, 0, 1) - 0.6 * fundus

# ---------------------------------------------------------------- keep the offset shells un-folded
# Where the inward offset (thickness + rugae) exceeds the local radius of curvature, the lumen
# surface folds over itself. Shrink rugae, then thickness, on vertices of flipped faces until none remain.
def face_normals(P):
    n = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]])
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


base_fn = face_normals(V)
for it in range(25):
    P = V - N * (thick + rugae)[:, None]
    flipped = np.einsum("ij,ij->i", face_normals(P), base_fn) < -0.05
    if not flipped.any():
        break
    bv = np.unique(F[flipped])
    ring = np.unique(np.concatenate([bv, A[bv].nonzero()[1]]))
    rugae[ring] *= 0.7
    low = ring[rugae[ring] < 0.4]
    thick[low] = np.maximum(thick[low] * 0.92, 1.4)
print("fold repair iterations", it + 1, "inverted faces left:",
      int((np.einsum("ij,ij->i", face_normals(V - N * (thick + rugae)[:, None]), base_fn) < -0.05).sum()),
      "rugae mean/max", round(float(rugae.mean()), 2), round(float(rugae.max()), 2))

# ---------------------------------------------------------------- balloon pocket (proximal stomach)
# Closed lumen = lumen-side surface (same formula as the viewer) with the two openings filled.
inner_v = V - N * (thick + rugae)[:, None]
lumen = trimesh.Trimesh(inner_v, F, process=False)
_lv, _lf = fast_simplification.simplify(lumen.vertices.astype(np.float32), lumen.faces.astype(np.int32), 1 - 12000 / len(lumen.faces))
lumen = trimesh.Trimesh(_lv, _lf, process=True)
trimesh.repair.fill_holes(lumen)
near_c = np.linalg.norm(V - gej, axis=1) < 18
inward = -N[near_c].mean(0)
inward /= np.linalg.norm(inward)
anchor_pt = gej + inward * 8.5
fundus_c = inner_v[fundus > 0.75].mean(0)
g = np.arange(-72, 73, 4.0)
cand = np.stack(np.meshgrid(g, g, g, indexing="ij"), -1).reshape(-1, 3)
cand = cand[np.linalg.norm(cand, axis=1) <= 72] + anchor_pt
lo, hi = lumen.bounds
cand = cand[np.all((cand > lo) & (cand < hi), axis=1)]
inside = np.concatenate([lumen.contains(c) for c in np.array_split(cand, max(1, len(cand) // 2000))])
cand = cand[inside]
clr = np.concatenate([lumen.nearest.on_surface(c)[1] for c in np.array_split(cand, max(1, len(cand) // 2000))])
toward = (fundus_c - anchor_pt) / np.linalg.norm(fundus_c - anchor_pt)
dirs = (cand - anchor_pt) / (np.linalg.norm(cand - anchor_pt, axis=1, keepdims=True) + 1e-9)
score = clr - 0.12 * np.linalg.norm(cand - anchor_pt, axis=1) + 0.08 * (dirs @ toward) * clr
k = int(np.argmax(score))
pocket, pocket_clr = cand[k], float(clr[k])
print("lumen watertight", lumen.is_watertight, "pocket", np.round(pocket, 1), "clearance", round(pocket_clr, 1),
      "dist from anchor", round(float(np.linalg.norm(pocket - anchor_pt)), 1))

# ---------------------------------------------------------------- conforming cryoballoon (reference pose)
# Matches the reference slide: the shaft enters through the cardia, a small anchor balloon seats at the
# junction, and the cryoballoon lies obliquely in the proximal stomach with its equator (the cold line)
# about 4 cm from the oesophageal entrance. The balloon conforms to the lumen, so for each direction from
# its centre we store the distance to the lumen wall; the viewer takes min(ellipsoid, wall + indent).
BAL_A, BAL_R, ANCHOR_RAD = 21.0, 36.0, 7.5
lumen_app = trimesh.Trimesh(app(lumen.vertices), lumen.faces, process=False)
anchor_app = app(anchor_pt[None])[0]
axis_app = app(pocket[None])[0] - anchor_app
axis_app /= np.linalg.norm(axis_app)
center_app = anchor_app + axis_app * (ANCHOR_RAD + 1.5 + BAL_A)


def quat_from_y(v):
    """Rotation matrix equal to THREE.Quaternion.setFromUnitVectors((0,1,0), v)."""
    y = np.array([0.0, 1.0, 0.0])
    c = float(np.dot(y, v))
    k = np.cross(y, v)
    s_ = np.linalg.norm(k)
    if s_ < 1e-8:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    k /= s_
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    ang = math.atan2(s_, c)
    return np.eye(3) + math.sin(ang) * K + (1 - math.cos(ang)) * K @ K


Rb = quat_from_y(axis_app)
NLAT, NLON = 33, 64
lat = ((np.arange(NLAT) + 0.5) / NLAT) * math.pi - math.pi / 2
lon = ((np.arange(NLON) + 0.5) / NLON) * 2 * math.pi - math.pi
LA, LO = np.meshgrid(lat, lon, indexing="ij")
local = np.stack([np.cos(LA) * np.cos(LO), np.sin(LA), np.cos(LA) * np.sin(LO)], -1).reshape(-1, 3)
dirs = local @ Rb.T
locs, ray_i, _ = lumen_app.ray.intersects_location(np.repeat(center_app[None], len(dirs), 0), dirs, multiple_hits=True)
wall = np.full(len(dirs), 60.0)
if len(locs):
    dist = np.linalg.norm(locs - center_app, axis=1)
    for r_, d_ in zip(ray_i, dist):
        if d_ > 0.5 and d_ < wall[r_]:
            wall[r_] = d_
wall = wall.reshape(NLAT, NLON)
# light smoothing so the membrane does not follow single rugal crests
for _ in range(2):
    wall = 0.5 * wall + 0.125 * (np.roll(wall, 1, 1) + np.roll(wall, -1, 1) + np.vstack([wall[:1], wall[:-1]]) + np.vstack([wall[1:], wall[-1:]]))
eq = wall[NLAT // 2]
print("balloon centre", np.round(center_app, 1), "inside lumen", bool(lumen_app.contains(center_app[None])[0]),
      "equator wall distance min/median/max", round(float(eq.min()), 1), round(float(np.median(eq)), 1), round(float(eq.max()), 1))

# ---------------------------------------------------------------- illustrative nerve fibres
# Paths traced on the serosal surface along +grad(d_l) (from lesser toward greater curvature)
# plus a myenteric-depth network in the fundus/upper body. Each point keeps the index of its
# nearest base vertex so the viewer can follow wall deformation.
base_tree = cKDTree(V)
face_tree_mesh = base


def grad_field(scalar):
    g = np.zeros_like(V)
    tri = V[F]
    sv = scalar[F]
    e1 = tri[:, 1] - tri[:, 0]
    e2 = tri[:, 2] - tri[:, 0]
    n = np.cross(e1, e2)
    area2 = np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    n = n / area2
    gf = (np.cross(n, tri[:, 2] - tri[:, 1]) * sv[:, 0:1] + np.cross(n, tri[:, 0] - tri[:, 2]) * sv[:, 1:2]
          + np.cross(n, tri[:, 1] - tri[:, 0]) * sv[:, 2:3]) / area2
    np.add.at(g, F.ravel(), np.repeat(gf, 3, axis=0))
    g /= np.linalg.norm(g, axis=1, keepdims=True) + 1e-9
    return g


gdl = grad_field(d_l)


def trace(start, steps, step_len, wander, seed, direction=1.0, mix=None):
    r = np.random.default_rng(seed)
    p = start.copy()
    pts = [p.copy()]
    heading = None
    for _ in range(steps):
        _, i = base_tree.query(p)
        d = gdl[i] * direction
        if mix is not None:
            d = d + mix
        t = d - N[i] * np.dot(d, N[i])
        t /= np.linalg.norm(t) + 1e-9
        if heading is not None:
            t = 0.6 * heading + 0.4 * t
        jitter = r.normal(size=3) * wander
        jitter -= N[i] * np.dot(jitter, N[i])
        t = t + jitter
        t /= np.linalg.norm(t) + 1e-9
        heading = t
        p = p + t * step_len
        cp, _, _ = face_tree_mesh.nearest.on_surface(p[None])
        p = cp[0]
        if np.linalg.norm(p - gej) < R_CARDIA or np.linalg.norm(p - pylorus) < R_PYLORUS + 3:
            break
        pts.append(p.copy())
    return np.array(pts)


fibres = []
# serosal branches (nerves of Latarjet & fundic branches), both walls
for k, li in enumerate(lesser[6:-12:9]):
    for sd in (1, -1):
        start = V[li] + 0.0
        mix = np.array([0, 0, 0.0])
        if s_along[li] < 0.25:
            mix = np.array([0.35, 0, 0.45])  # fundic branches climb toward the fundus
        pts = trace(start, int(rng.integers(14, 30)), 2.6, 0.35, 1000 + k * 2 + (sd > 0), 1.0,
                    mix + np.array([0, sd * 0.9, 0]))
        if len(pts) > 4:
            fibres.append({"layer": "serosa", "pts": pts, "r": 0.55})
            # one side branch
            j = len(pts) // 2
            br = trace(pts[j], int(rng.integers(6, 14)), 2.4, 0.6, 5000 + k * 7 + (sd > 0), 1.0,
                       np.array([0, sd * 0.4, 0]) + rng.normal(size=3) * 0.8)
            if len(br) > 3:
                fibres.append({"layer": "serosa", "pts": br, "r": 0.4})
# anterior / posterior vagal trunks along the lesser curvature
for sd in (1, -1):
    lc = V[lesser[::3]]
    off = []
    for p in lc:
        _, i = base_tree.query(p)
        side_dir = np.cross(N[i], gdl[i])
        q = p + np.array([0, -sd * 5.5, 0]) + N[i] * 0.6
        cp, _, _ = face_tree_mesh.nearest.on_surface(q[None])
        off.append(cp[0])
    fibres.append({"layer": "serosa", "pts": np.array(off[: int(len(off) * 0.8)]), "r": 0.8})
# intramural (myenteric) network in fundus + upper body
cand = np.where((fundus > 0.3) | ((s_along < 0.35) & (d_l > 15)))[0]
for k in range(70):
    i = int(rng.choice(cand))
    mix = rng.normal(size=3) * 1.5
    pts = trace(V[i], int(rng.integers(8, 20)), 2.2, 0.9, 9000 + k, float(rng.choice([-1, 1])), mix)
    if len(pts) > 3:
        fibres.append({"layer": "myenteric", "pts": pts, "r": 0.28})
print("nerve fibres", len(fibres))

from build_atlas_glb import GLB  # noqa: E402

COLORS = {
    "stomach": (0.80, 0.48, 0.42), "oesophagus": (0.78, 0.47, 0.43), "duodenum": (0.82, 0.58, 0.47),
    "liver": (0.45, 0.16, 0.12), "gallbladder": (0.28, 0.42, 0.20), "spleen": (0.40, 0.13, 0.20),
    "pancreas": (0.86, 0.66, 0.47), "diaphragm": (0.66, 0.24, 0.20), "kidney_l": (0.47, 0.18, 0.14),
    "kidney_r": (0.47, 0.18, 0.14), "adrenal_l": (0.86, 0.62, 0.30), "adrenal_r": (0.86, 0.62, 0.30),
    "colon_t": (0.80, 0.60, 0.52), "vessel_a": (0.70, 0.08, 0.07), "vessel_v": (0.17, 0.22, 0.48),
    "nerve": (0.95, 0.86, 0.55), "bone": (0.90, 0.86, 0.76),
}

glb = GLB()
manifest = {"frame": {"units": "mm", "axes": "X=patient left, Y=superior, Z=anterior",
                      "originBp3dMm": ORIGIN_BP3D.tolist(),
                      "fromBp3d": "app = (x - ox, z - oz, -(y - oy))"},
            "structures": [], "landmarks": {}, "nerves": [], "sources": {}}

flip = np.array([0, 2, 1])
wall_tree = cKDTree(app(V))  # serosal stomach surface, for the pressure-risk gap  # (x,z,-y) is a proper rotation, winding stays valid
for cid, label, group, src, key, target, smooth in CATALOGUE:
    m = meshes[cid]
    if cid == "stomach":
        continue
    col = COLORS.get(cid) or (COLORS["vessel_v"] if cid.startswith(("v_", "ivc")) else
                              COLORS["nerve"] if group == "nerve" else COLORS["vessel_a"])
    va = app(m.vertices)
    mm = trimesh.Trimesh(va, m.faces, process=False)
    gap, near = wall_tree.query(va, distance_upper_bound=40.0)
    near = np.where(np.isfinite(gap), near, -1).astype(np.float32)
    gap = np.where(np.isfinite(gap), gap, 99.0).astype(np.float32)
    glb.add(cid, va, m.faces, col, normals=mm.vertex_normals, group=group, extra={"_NEAR": near, "_GAP": gap})
    manifest["structures"].append({"id": cid, "label": label, "kind": group,
                                   "source": f"BodyParts3D {'3.0' if src == '30' else '4.3'} {key}"})

# stomach: high-res base surface + per-vertex fields for the viewer
Va = app(V)
Na = to_app(N)
glb.add("stomach", Va, F, COLORS["stomach"], normals=Na, group="organ", extra={
    "_RUGAE": rugae, "_THICK": thick,
    "_FIELDS": np.stack([s_along, fundus, np.clip(d_l / max(d_l.max(), 1), 0, 1), side], 1)})
manifest["structures"].insert(0, {"id": "stomach", "label": "Stomach", "kind": "organ",
                                  "source": "BodyParts3D 3.0 FMA7148 (Loop x2, openings, rugae field)"})

bv, bf = [], []
off = 0
for key, (label, m) in bones.items():
    bv.append(app(m.vertices))
    bf.append(m.faces + off)
    off += len(m.vertices)
bv = np.concatenate(bv)
bf = np.concatenate(bf)
glb.add("skeleton", bv, bf, COLORS["bone"], normals=trimesh.Trimesh(bv, bf, process=False).vertex_normals,
        group="bone")
manifest["structures"].append({"id": "skeleton", "label": "Lower ribs and T10-L2", "kind": "bone",
                               "source": "BodyParts3D 3.0 " + " ".join(BONES[i][0] for i in range(len(BONES)))})

glb.write(os.path.join(OUT, "stomach-region.glb"))

manifest["landmarks"] = {
    "gej": app(gej[None])[0].round(2).tolist(),
    "pylorus": app(pylorus[None])[0].round(2).tolist(),
    "cardiaRadiusMm": R_CARDIA,
    "balloon": {"center": center_app.round(2).tolist(), "axis": axis_app.round(5).tolist(),
                "semiAxesMm": {"radial": BAL_R, "axial": BAL_A}, "anchorRadiusMm": ANCHOR_RAD,
                "wallTable": {"nLat": NLAT, "nLon": NLON, "mm": wall.round(2).ravel().tolist(),
                              "layout": "row-major [lat][lon]; lat=asin(y), lon=atan2(z,x) in the balloon frame (y = axis)"}},
    "balloonPocket": {"center": app(pocket[None])[0].round(2).tolist(), "clearanceMm": round(pocket_clr, 2),
                      "anchor": app(anchor_pt[None])[0].round(2).tolist(),
                      "inward": to_app(inward[None])[0].round(4).tolist()},
    "oesophagusCenterline": app(oes_line).round(2).tolist(),
    "lesserCurvature": app(V[lesser[::4]]).round(2).tolist(),
}
for f in fibres:
    _, idx = base_tree.query(f["pts"])
    manifest["nerves"].append({"layer": f["layer"], "r": f["r"],
                               "pts": app(f["pts"]).round(2).tolist(), "vi": idx.tolist()})
manifest["sources"] = {
    "BodyParts3D 3.0": "https://github.com/Kevin-Mattheus-Moerman/BodyParts3D (STL of DBCLS BodyParts3D 20110915)",
    "BodyParts3D 4.3": "https://github.com/olivercase/body_parts_3d_api/tree/fd527e6f4daf732fd814314d9257df5877b844bc",
    "license": "BodyParts3D, (c) The Database Center for Life Science, licensed under CC Attribution-Share Alike 2.1 Japan",
    "registration": [{"anchor": a, "translationMm": np.round(T[:3, 3], 2).tolist()} for a, _, T in anchor_fits],
}
with open(os.path.join(OUT, "manifest.json"), "w") as f:
    json.dump(manifest, f, separators=(",", ":"))
print("wrote", os.path.getsize(os.path.join(OUT, "stomach-region.glb")) // 1024, "KB glb,",
      os.path.getsize(os.path.join(OUT, "manifest.json")) // 1024, "KB manifest")
