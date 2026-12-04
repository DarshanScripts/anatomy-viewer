import json
import struct

import numpy as np


class GLB:
    def __init__(self):
        self.bin = bytearray()
        self.j = {"asset": {"version": "2.0", "generator": "medtech-hack build_atlas.py"},
                  "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
                  "materials": [], "accessors": [], "bufferViews": [], "buffers": []}

    def _view(self, data, target):
        while len(self.bin) % 4:
            self.bin += b"\0"
        off = len(self.bin)
        self.bin += data
        bv = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            bv["target"] = target
        self.j["bufferViews"].append(bv)
        return len(self.j["bufferViews"]) - 1

    def acc(self, arr, kind, target=34962, minmax=False):
        arr = np.ascontiguousarray(arr)
        comp = {np.dtype("float32"): 5126, np.dtype("uint32"): 5125, np.dtype("uint16"): 5123}[arr.dtype]
        a = {"bufferView": self._view(arr.tobytes(), target), "componentType": comp,
             "count": int(arr.shape[0]), "type": kind}
        if minmax:
            a["min"] = arr.min(0).tolist()
            a["max"] = arr.max(0).tolist()
        self.j["accessors"].append(a)
        return len(self.j["accessors"]) - 1

    def add(self, name, verts, faces, color, normals=None, extra=None, group=None):
        attrs = {"POSITION": self.acc(verts.astype(np.float32), "VEC3", minmax=True)}
        if normals is not None:
            attrs["NORMAL"] = self.acc(normals.astype(np.float32), "VEC3")
        for k, v in (extra or {}).items():
            v = v.astype(np.float32)
            attrs[k] = self.acc(v, "SCALAR" if v.ndim == 1 else f"VEC{v.shape[1]}")
        idx = self.acc(faces.astype(np.uint32).ravel(), "SCALAR", target=34963)
        self.j["materials"].append({"name": name, "pbrMetallicRoughness": {
            "baseColorFactor": list(color) + [1], "metallicFactor": 0, "roughnessFactor": 0.6}})
        self.j["meshes"].append({"name": name, "primitives": [
            {"attributes": attrs, "indices": idx, "material": len(self.j["materials"]) - 1}]})
        node = {"name": name, "mesh": len(self.j["meshes"]) - 1}
        if group:
            node["extras"] = {"group": group}
        self.j["nodes"].append(node)
        self.j["scenes"][0]["nodes"].append(len(self.j["nodes"]) - 1)

    def add_points(self, name, verts, normals=None, color=(1, 1, 1)):
        """A POINTS primitive (glTF mode 0): a point cloud with optional normals."""
        attrs = {"POSITION": self.acc(verts.astype(np.float32), "VEC3", minmax=True)}
        if normals is not None:
            attrs["NORMAL"] = self.acc(normals.astype(np.float32), "VEC3")
        self.j["materials"].append({"name": name, "pbrMetallicRoughness": {"baseColorFactor": list(color) + [1]}})
        self.j["meshes"].append({"name": name, "primitives": [{"attributes": attrs, "mode": 0, "material": len(self.j["materials"]) - 1}]})
        self.j["nodes"].append({"name": name, "mesh": len(self.j["meshes"]) - 1})
        self.j["scenes"][0]["nodes"].append(len(self.j["nodes"]) - 1)

    def write(self, path):
        while len(self.bin) % 4:
            self.bin += b"\0"
        self.j["buffers"] = [{"byteLength": len(self.bin)}]
        js = json.dumps(self.j, separators=(",", ":")).encode()
        while len(js) % 4:
            js += b" "
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(self.bin)))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.bin), 0x004E4942) + bytes(self.bin))


