"""Observe whether an installed Debian app can show a paragraph during a slow font scan.

Run as a regular user under xvfb-run and dbus-run-session on an isolated desktop.
Pass --baseline when checking an older build that is expected to block.
"""

import argparse
import base64
import json
import os
import subprocess
import time
import urllib.request
from pathlib import Path


def request(method, path, data=None):
    body = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:4444" + path,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)["value"]


def wait_for(check, description):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.02)
    raise RuntimeError(description)


def driver_ready():
    try:
        return request("GET", "/status")["ready"]
    except OSError:
        return False


def run(directory, expect_blocked):
    directory.mkdir(parents=True, exist_ok=False)
    env = {**os.environ, "TAURI_WEBVIEW_AUTOMATION": "true",
           "LANG": "C.UTF-8", "WEBKIT_DISABLE_DMABUF_RENDERER": "1"}
    for key in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"):
        profile = directory / key
        profile.mkdir(mode=0o700)
        env[key] = str(profile)
    bin_dir = directory / "bin"
    bin_dir.mkdir()
    wrapper = bin_dir / "fc-list"
    # Only delay the application's Chinese-font query. GTK can run other queries.
    wrapper.write_text("""#!/usr/bin/python3
import os
import subprocess
import sys
import time
from pathlib import Path

command = ["/usr/bin/fc-list", *sys.argv[1:]]
if sys.argv[1:] != [":lang=zh"]:
    os.execv(command[0], command)
root = Path(os.environ["MB_FONT_TEST"])
(root / "entered").write_text(str(time.monotonic()))
time.sleep(4)
result = subprocess.run(command)
(root / "completed").write_text(str(time.monotonic()))
sys.exit(result.returncode)
""")
    wrapper.chmod(0o755)
    env.update(PATH=str(bin_dir) + ":" + env["PATH"], MB_FONT_TEST=str(directory))
    document = directory / "font-open.md"
    document.write_text("# Font probe acceptance\n\nReadable while scanning fonts.\n")
    with (directory / "driver.log").open("wb") as log:
        wm = subprocess.Popen(["openbox"], stdout=log, stderr=log, env=env)
        driver = subprocess.Popen(["WebKitWebDriver", "--port=4444"], stdout=log, stderr=log, env=env)
        session = None
        try:
            wait_for(driver_ready, "WebKitWebDriver did not start")
            options = {"binary": "/usr/bin/markdownbuddy-desktop", "args": [str(document)]}
            caps = {"alwaysMatch": {"webkitgtk:browserOptions": options}}
            start = time.monotonic()
            session = "/session/" + request("POST", "/session", {"capabilities": caps})["sessionId"]
            # Hit-test the visible paragraph inside the window, then take a screenshot.
            script = """
                const p = document.querySelector('.app-prose p');
                if (p?.textContent !== 'Readable while scanning fonts.') return false;
                const r = p.getBoundingClientRect();
                return r.height > 0 && p.contains(document.elementFromPoint(r.left + 2, r.top + r.height / 2));
            """
            wait_for(lambda: request("POST", session + "/execute/sync", {"script": script, "args": []}),
                     "The paragraph never became visible")
            visible = time.monotonic()
            screenshot = request("GET", session + "/screenshot")
            (directory / "document.png").write_bytes(base64.b64decode(screenshot, validate=True))
            wait_for(lambda: (directory / "completed").exists(), "The font probe never completed")
            entered = float((directory / "entered").read_text())
            completed = float((directory / "completed").read_text())
            record = {
                "probe_enter_ms": round((entered - start) * 1000, 1),
                "probe_complete_ms": round((completed - start) * 1000, 1),
                "document_readable_ms": round((visible - start) * 1000, 1),
                "document_readable_during_probe": entered <= visible < completed,
            }
            (directory / "result.json").write_text(json.dumps(record, indent=2) + "\n")
            print(json.dumps(record), flush=True)
            assert completed - entered >= 4
            assert record["document_readable_during_probe"] == (not expect_blocked), record
        finally:
            try:
                if session:
                    request("DELETE", session)
            finally:
                for process in (driver, wm):
                    process.terminate()
                    process.wait(timeout=5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new output directory")
    parser.add_argument("--baseline", action="store_true", help="expect the old blocking behavior")
    args = parser.parse_args()
    run(args.output.resolve(), args.baseline)
