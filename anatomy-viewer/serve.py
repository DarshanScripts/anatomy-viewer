"""Serve CryoStudio on http://localhost:8080: the pages, CT segmentation and the voice session.

  python serve.py [port]

GET  /api/health         -> {"segment": bool, "voice": bool}
POST /api/segment        body: the .nii/.nii.gz file, header X-Filename
                         -> {"id": ..., "name": ...} once tools/ct_to_case.py has built assets/cases/<id>/
POST /api/voice/session  body: the browser's WebRTC SDP offer (Content-Type: application/sdp)
                         -> the SDP answer from OpenAI Realtime. The API key stays here.

Voice needs an OpenAI key: set OPENAI_API_KEY in the environment, or put OPENAI_API_KEY=... in a .env
file next to this script or in the repository root (never commit it). OPENAI_REALTIME_MODEL overrides the model (gpt-realtime-2.1).
"""
import hashlib
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
CAN_SEGMENT = shutil.which("TotalSegmentator") is not None


def _env_file():
    """KEY=value lines from .env next to this script or in the repository root (the closer one wins)."""
    out = {}
    for path in (os.path.join(ROOT, "..", ".env"), os.path.join(ROOT, ".env")):
        if os.path.exists(path):
            for line in open(path, encoding="utf-8-sig"):
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    out[k.strip()] = v.strip().strip('"').strip("'")
    return out


ENV = {**_env_file(), **os.environ}
OPENAI_KEY = ENV.get("OPENAI_API_KEY", "")
REALTIME_MODEL = ENV.get("OPENAI_REALTIME_MODEL", "gpt-realtime-2.1")
# server-owned session: model, voice and push-to-talk. Each page sends its own instructions and tools.
SESSION = {
    "type": "realtime",
    "model": REALTIME_MODEL,
    "instructions": "You are the voice assistant in CryoStudio. Use only your tools and report only what they return.",
    "audio": {"input": {"turn_detection": None}, "output": {"voice": "marin"}},
}
STATIC_DIRECTORIES = {"assets", "src", "vendor"}
STATIC_FILES = {"index.html", "simulation.html", "logo.svg"}


class Server(http.server.ThreadingHTTPServer):
    # On Windows, SO_REUSEADDR lets a second server bind the same port while the first keeps answering,
    # so a restarted serve.py would sit behind the old one. Take the port exclusively instead.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def end_headers(self):
        # always revalidate, so an edited page or case list is never served stale from the browser cache
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_head(self):
        root = Path(ROOT).resolve()
        target = Path(self.translate_path(self.path)).resolve()
        if target == root:
            return super().send_head()
        if target.is_relative_to(root):
            parts = target.relative_to(root).parts
            if (parts[0] in STATIC_DIRECTORIES or target.parent == root and target.name in STATIC_FILES):
                if target.is_file() and all(not part.startswith(".") for part in parts):
                    return super().send_head()
        self.send_error(404)
        return None

    def do_GET(self):
        if self.path.startswith("/api/health"):
            return self._json(200, {"segment": CAN_SEGMENT, "voice": bool(OPENAI_KEY), "voiceRoute": True})
        return super().do_GET()

    def _err(self, status, code, message, retryable=False):
        return self._json(status, {"code": code, "message": message, "retryable": retryable})

    def voice_session(self):
        origin = self.headers.get("Origin", "")
        origins = {f"http://{host}:{self.server.server_port}" for host in ("localhost", "127.0.0.1")}
        if origin and origin not in origins:
            return self._err(403, "origin", "Voice is only available on this computer.")
        if not OPENAI_KEY:
            return self._err(503, "no_key", "Voice needs an OpenAI key: set OPENAI_API_KEY and restart serve.py.")
        if not self.headers.get("Content-Type", "").startswith("application/sdp"):
            return self._err(415, "content_type", "Send the SDP offer as application/sdp.")
        n = int(self.headers.get("Content-Length", 0))
        if n <= 0 or n > 200_000:
            return self._err(400, "malformed", "The SDP offer is missing or too large.")
        sdp = self.rfile.read(n).decode("utf-8", "replace")
        if not sdp.startswith("v="):
            return self._err(400, "malformed", "That is not an SDP offer.")
        boundary = uuid.uuid4().hex
        parts = [("sdp", sdp, "application/sdp"), ("session", json.dumps(SESSION), "application/json")]
        body = b"".join(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\nContent-Type: {ct}\r\n\r\n'.encode() + v.encode() + b"\r\n"
            for k, v, ct in parts) + f"--{boundary}--\r\n".encode()
        req = urllib.request.Request("https://api.openai.com/v1/realtime/calls", data=body, method="POST", headers={
            "Authorization": f"Bearer {OPENAI_KEY}", "Content-Type": f"multipart/form-data; boundary={boundary}"})
        try:
            with urllib.request.urlopen(req, timeout=20) as res:
                answer = res.read()
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:300]
            print("voice session failed:", e.code, detail)
            if e.code == 429:
                return self._err(429, "rate_limit", "The voice service is busy. Try again in a moment.", True)
            if e.code in (401, 403, 404):
                return self._err(503, "no_access", f"The OpenAI key cannot use {REALTIME_MODEL}. Check the key and model access.")
            return self._err(502, "upstream", "The voice service failed. Try again.", True)
        except (urllib.error.URLError, TimeoutError) as e:
            print("voice session failed:", e)
            return self._err(502, "network", "The voice service could not be reached. Check the internet connection.", True)
        self.send_response(200)
        self.send_header("Content-Type", "application/sdp")
        self.send_header("Content-Length", str(len(answer)))
        self.end_headers()
        self.wfile.write(answer)

    def do_POST(self):
        if self.path.startswith("/api/voice/session"):
            return self.voice_session()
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
    print(f"CryoStudio on http://localhost:{PORT}")
    print(f"  segmentation {'on' if CAN_SEGMENT else 'off (pip install totalsegmentator)'}")
    print(f"  voice        {'on, ' + REALTIME_MODEL if OPENAI_KEY else 'off (set OPENAI_API_KEY or add it to .env)'}")
    try:
        Server(("127.0.0.1", PORT), Handler).serve_forever()
    except OSError as e:
        print(f"\nPort {PORT} is already in use, most likely by an older serve.py that is still running ({e}).")
        print("Close that window, or on Windows run:  netstat -ano | findstr :%d   then   taskkill /PID <number> /F" % PORT)
        print("and start this again.")
        sys.exit(1)
