"""Run installed AppImage acceptance on an X11 desktop with AT-SPI and a disposable XDG profile."""
import argparse
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import threading
import time

args = argparse.ArgumentParser(description=__doc__)
args.add_argument("mode", choices=["install", "update"])
args.add_argument("assets", type=Path, help="local AppImage(s), updater tar.gz and signatures")
args.add_argument("scripts", type=Path, help="directory containing install.sh and uninstall.sh")
args.add_argument("output", type=Path, help="a new directory")
opts = args.parse_args()
assets, scripts, out = (p.resolve() for p in (opts.assets, opts.scripts, opts.output))
out.mkdir(parents=True)
for key, directory in [("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "share"), ("XDG_CACHE_HOME", "cache")]:
    os.environ[key] = str(out / directory)
    (out / directory).mkdir(mode=0o700)
os.environ["LANG"] = "C.UTF-8"
import gi
import pyatspi as ax
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk

def digest(path):
    with path.open("rb") as stream:
        h = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
        return h.hexdigest()

image_name = "MarkdownBuddy_0.1.0_amd64.AppImage"
old = assets / image_name
new = assets / image_name.replace("0.1.0", "0.1.1")
archive = new.with_suffix(".AppImage.tar.gz")
port = 57929
base = f"http://127.0.0.1:{port}"
signature_mode = "mismatch"
requests = []
expected_old = digest(old)
expected_new = digest(new) if opts.mode == "update" else None
report = {"mode": opts.mode, "machine": os.uname().machine, "fuse_device": Path("/dev/fuse").exists(),
          "extract_and_run": os.environ.get("APPIMAGE_EXTRACT_AND_RUN"), "old_sha256": expected_old,
          "new_sha256": expected_new, "steps": [], "requests": requests}

class Server(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        requests.append({"path": self.path, "signature": signature_mode})
        body = None
        payload = None
        if self.path == "/latest.json" and opts.mode == "update":
            sig = assets / ("mismatch.sig" if signature_mode == "mismatch" else archive.name + ".sig")
            body = json.dumps({"version": "v0.1.1", "pub_date": "2026-11-22T00:00:00Z", "platforms": {
                "linux-x86_64-appimage": {"url": base + "/" + archive.name, "signature": sig.read_text().strip()}
            }}).encode()
        elif self.path == "/release/SHA256SUMS":
            lines = [expected_old + "  " + image_name]
            icon = assets / "MarkdownBuddy.png"
            if icon.is_file():
                lines.append(digest(icon) + "  MarkdownBuddy.png")
            body = ("\n".join(lines) + "\n").encode()
        elif self.path == "/release/" + image_name:
            payload = old
        elif self.path == "/" + archive.name and opts.mode == "update":
            payload = archive
        elif self.path == "/release/MarkdownBuddy.png" and (assets / "MarkdownBuddy.png").is_file():
            payload = assets / "MarkdownBuddy.png"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body) if body is not None else payload.stat().st_size))
        self.end_headers()
        if body is None:
            with payload.open("rb") as source:
                shutil.copyfileobj(source, self.wfile)
        else:
            self.wfile.write(body)

stub = out / "mirror"
stub.mkdir()
curl = stub / "curl"
curl.write_text(
    "#!/usr/bin/python3\nimport os, sys\nargs = sys.argv[1:]\n"
    "prefix = 'https://github.com/zytor007/Markdownbuddy/releases/download/v0.1.0/'\n"
    "if not args[-1].startswith(prefix): sys.exit('unexpected URL')\n"
    f"args[-1] = '{base}/release/' + args[-1][len(prefix):]\n"
    "os.execv('/usr/bin/curl', ['curl', *args])\n"
)
curl.chmod(0o755)
bin_dir = out / "custom bin"
env = {**os.environ, "PATH": str(stub) + ":" + os.environ["PATH"], "MB_VERSION": "0.1.0",
       "MB_INSTALL_DIR": str(bin_dir), "MB_SKIP_VERIFY": "0", "MB_PURGE": "0"}
entry = bin_dir / "markdownbuddy"
image = out / "share/markdownbuddy/markdownbuddy.AppImage"
desktop = out / "share/applications/markdownbuddy.desktop"
doc = out / "Install check 中文.md"
marker = "Actual AppImage opened this document"
doc.write_bytes(("# Ubuntu x86_64\r\n\r\n" + marker + "\r\n\r\n安装后保留原始字节。\r\n").encode("utf-8-sig"))
report["markdown_sha256"] = digest(doc)

def run_script(name, log):
    with (out / log).open("wb") as capture:
        subprocess.run(["sh", scripts / name], env=env, stdout=capture, stderr=subprocess.STDOUT, check=True)

def nodes(root):
    if root is None:
        return
    try:
        if root.getState().contains(ax.STATE_SHOWING):
            yield root
        for child in root:
            yield from nodes(child)
    except (RuntimeError, NotImplementedError):
        return

def lookup(text, activate=False):
    for el in nodes(ax.Registry.getDesktop(0)):
        try:
            label = el.name or ""
            if not activate:
                try:
                    label += " " + el.queryText().getText(0, -1)
                except (NotImplementedError, RuntimeError):
                    pass
            if text not in label:
                continue
            if not activate:
                return label.strip()
            if "button" in el.getRoleName() and el.queryAction().doAction(0):
                return True
        except (RuntimeError, NotImplementedError):
            continue

def snap(name):
    window = Gdk.get_default_root_window()
    Gdk.pixbuf_get_from_window(window, 0, 0, window.get_width(), window.get_height()).savev(str(out / (name + ".png")), "png", [], [])

def wait(fn, description, timeout=65):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = fn()
        if result:
            return result
        time.sleep(.15)
    snap("failure")
    raise RuntimeError("timed out waiting for " + description)

def click(text):
    wait(lambda: lookup(text, True), text)

def shown(text, name):
    label = wait(lambda: lookup(text), text)
    time.sleep(.25)
    snap(name)
    return label

def processes():
    matches = []
    config = os.fsencode("XDG_CONFIG_HOME=" + os.environ["XDG_CONFIG_HOME"])
    windows = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "."],
                             capture_output=True, text=True).stdout.splitlines()
    for window in windows:
        owner = subprocess.run(["xdotool", "getwindowpid", window], capture_output=True, text=True).stdout.strip()
        if not owner.isdecimal():
            continue
        pid = Path("/proc") / owner
        try:
            status = (pid / "status").read_text().splitlines()
            if any(line.startswith("State:") and "zombie" in line for line in status):
                continue
            if config in (pid / "environ").read_bytes().split(b"\x00"):
                matches.append(int(pid.name))
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
    return matches

def stop():
    for pid in processes():
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    wait(lambda: not processes(), "desktop shutdown", 12)

server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Server)
threading.Thread(target=server.serve_forever, daemon=True).start()
with (out / "app.log").open("wb") as app_log:
    try:
        run_script("install.sh", "install.log")
        assert entry.resolve() == image and digest(image) == expected_old
        icon_source = assets / "MarkdownBuddy.png"
        if icon_source.is_file():
            installed_icon = out / "share/icons/hicolor/512x512/apps/markdownbuddy.png"
            assert digest(installed_icon) == digest(icon_source)
            report["desktop_icon_sha256"] = digest(installed_icon)
        assert "Checksum verified" in (out / "install.log").read_text()
        subprocess.run(["gio", "launch", desktop, doc], stdout=app_log, stderr=app_log, check=True)
        shown(marker, "first-open")
        session = next((out / "config").glob("*/session.json"))
        assert str(doc) in session.read_text()
        first_pids = processes()
        assert first_pids, "could not identify running application"
        mount = [s.split(" - ")[-1].split()[:2] for s in Path("/proc/self/mountinfo").read_text().splitlines() if "/.mount_" in s]
        report["steps"].append({"action": "desktop launch", "pids": first_pids, "mounts": mount, "visible": marker})
        if opts.mode == "update":
            click("Reading settings")
            click("Check for updates")
            click("Download and install")
            error = shown("Update failed", "refused-signature")
            assert "0.1.0" in error and "0.1.1" in error and digest(image) == expected_old, error
            report["steps"].append({"action": "reject wrong signed version", "message": error, "image": digest(image)})
            signature_mode = "valid"
            click("Check for updates")
            click("Download and install")
            message = shown("Update installed", "installed")
            assert digest(image) == expected_new
            report["steps"].append({"action": "apply signed archive", "message": message, "image": digest(image)})
            click("Restart application")
            new_pids = wait(lambda: [p for p in processes() if p not in first_pids], "updated process")
            shown(marker, "restarted")
            click("Reading settings")
            click("Check for updates")
            current = shown("up to date", "current")
            report["steps"].append({"action": "restart", "pids": new_pids, "visible": marker, "version_check": current})
            stop()
            previous_session = digest(session)
            run_script("install.sh", "rollback.log")
            assert digest(session) == previous_session and digest(image) == expected_old
            subprocess.Popen([entry], stdout=app_log, stderr=app_log, start_new_session=True)
            shown(marker, "rollback-document")
            click("Reading settings")
            click("Check for updates")
            offer = shown("0.1.1 is available", "rollback-offer")
            report["steps"].append({"action": "rollback", "image": digest(image), "session_during_reinstall": previous_session, "offer": offer})
        stop()
        before = digest(session)
        run_script("uninstall.sh", "uninstall.log")
        assert not image.exists() and not desktop.exists() and not entry.is_symlink()
        if icon_source.is_file():
            assert not installed_icon.exists()
        assert before == digest(session) and digest(doc) == report["markdown_sha256"] and str(doc) in session.read_text()
        report["steps"].append({"action": "uninstall", "preserved_session_sha256": before, "preserved_markdown_sha256": digest(doc)})
        (out / "result.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
        print(json.dumps(report, ensure_ascii=False), flush=True)
    finally:
        stop()
        server.shutdown()
        server.server_close()
