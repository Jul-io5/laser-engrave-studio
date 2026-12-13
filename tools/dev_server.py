"""Local test server (NOT part of the website). Serves the site folder and lets
test pages upload exported files to tools/out/ so they can be checked with Python."""
import http.server, os, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tools" / "out"
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
    def do_POST(self):
        if not self.path.startswith("/__upload/"):
            self.send_error(404); return
        name = os.path.basename(self.path[len("/__upload/"):])
        OUT.mkdir(exist_ok=True)
        n = int(self.headers.get("Content-Length", 0))
        (OUT / name).write_bytes(self.rfile.read(n))
        self.send_response(200); self.end_headers(); self.wfile.write(b"ok")
    def log_message(self, *a): pass
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
http.server.ThreadingHTTPServer(("0.0.0.0", port), H).serve_forever()
