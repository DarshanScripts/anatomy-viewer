"""Serve CryoStudio on http://localhost:8080 and segment uploaded CTs that are not in the library yet.

  python serve.py [port]

GET  /api/health   -> {"segment": true|false}  (true when TotalSegmentator is installed)
POST /api/segment  body: the .nii/.nii.gz file, header X-Filename
                   -> {"id": ..., "name": ...} once tools/ct_to_case.py has built assets/cases/<id>/
"""
import hashlib
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
CAN_SEGMENT = shutil.which("TotalSegmentator") is not None


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/health"):
            return self._json(200, {"segment": CAN_SEGMENT})
        return super().do_GET()

    def do_POST(self):
        if not self.path.startswith("/api/segment"):
            return self._json(404, {"error": "Not found."})
        if not CAN_SEGMENT:
            return self._json(400, {"error": "TotalSegmentator is not installed: pip install totalsegmentator"})
        n = int(self.headers.get("Content-Length", 0))
        if n <= 0 or n > 2_000_000_000:
            return self._json(400, {"error": "No file received."})
        data = self.rfile.read(n)
        name = os.path.basename(urllib.parse.unquote(self.headers.get("X-Filename", "scan.nii.gz")))
        if not name.lower().endswith((".nii", ".nii.gz")):
            return self._json(400, {"error": "Send a NIfTI file (.nii or .nii.gz)."})
        cid = "ct-" + hashlib.sha256(data).hexdigest()[:10]
        tmp = tempfile.mkdtemp(prefix="cryo-up-")
        path = os.path.join(tmp, name)
        with open(path, "wb") as f:
            f.write(data)
        label = name.replace(".nii.gz", "").replace(".nii", "")
        cmd = [sys.executable, os.path.join(ROOT, "tools", "ct_to_case.py"), "--ct", path, "--id", cid, "--name", label]
        print("segmenting", name, "->", cid)
        res = subprocess.run(cmd, capture_output=True, text=True)
        shutil.rmtree(tmp, ignore_errors=True)
        if res.returncode != 0:
            tail = (res.stderr or res.stdout).strip().splitlines()[-1:] or ["segmentation failed"]
            return self._json(500, {"error": tail[0]})
        return self._json(200, {"id": cid, "name": label})


if __name__ == "__main__":
    print(f"CryoStudio on http://localhost:{PORT}  (segmentation {'on' if CAN_SEGMENT else 'off: pip install totalsegmentator'})")
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
