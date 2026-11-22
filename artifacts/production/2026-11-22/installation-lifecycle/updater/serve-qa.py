"""Serve the archived QA update at the loopback endpoint embedded in both apps."""
import argparse
import hashlib
import http.server
import json
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("signature", choices=("valid", "missing", "mismatch"))
    choice = parser.parse_args().signature
    inventory = json.loads((HERE / "packages.json").read_text())
    files = {}
    for name, entry in inventory["packages"].items():
        data = (ROOT / entry["workspace_path"]).read_bytes()
        if hashlib.sha256(data).hexdigest() != entry["sha256"]:
            raise ValueError(f"QA artifact checksum mismatch for {name}")
        files[name] = data
    asset = "MarkdownBuddy_0.1.1_aarch64-apple-darwin.tar.gz"
    endpoint = urlsplit(inventory["endpoint"])
    signature = asset + ".sig" if choice == "valid" else choice + ".sig"
    manifest = {"version": "v0.1.1", "pub_date": "2026-11-22T00:00:00Z", "platforms": {
        "darwin-aarch64-app": {
            "url": f"http://127.0.0.1:{endpoint.port}/{asset}",
            "signature": files[signature].decode().strip(),
        }
    }}
    routes = {endpoint.path: json.dumps(manifest).encode(), "/" + asset: files[asset]}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = routes.get(self.path)
            if body is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with http.server.ThreadingHTTPServer(("127.0.0.1", endpoint.port), Handler) as server:
        print(f"Serving the {choice} QA signature at {inventory['endpoint']}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
