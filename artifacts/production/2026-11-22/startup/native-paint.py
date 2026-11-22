"""Time a direct Linux process launch against pixels of the known 10 MB first page.

Run on a dedicated 1440 × 1024 Xvfb display with the default window geometry
and Openbox. Supply the reference screenshot from the same desktop.
"""

import argparse
import hashlib
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

import gi

gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GdkPixbuf

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("document", type=Path)
parser.add_argument("reference", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--runs", type=int, default=5)
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
root = Gdk.get_default_root_window()
reference = GdkPixbuf.Pixbuf.new_from_file(str(args.reference))
assert (root.get_width(), root.get_height()) == (1440, 1024)
assert (reference.get_width(), reference.get_height()) == (1440, 1024)
document = args.document.resolve()
assert hashlib.sha256(document.read_bytes()).hexdigest() == (
    "f43bac0e6c9ef2cff85e37bfe5435117508610513b464f03a3d321414dd49f61"
)
areas = {"toolbar": (170, 128, 120, 24), "body": (516, 252, 320, 76)}


def rgb(pixbuf):
    assert pixbuf.get_n_channels() in (3, 4)
    raw = pixbuf.get_pixels()
    width = pixbuf.get_width()
    channels = pixbuf.get_n_channels()
    stride = pixbuf.get_rowstride()
    # Normalize row padding and any alpha channel before comparing screen pixels.
    if channels == 3:
        return b"".join(raw[y * stride : y * stride + 3 * width] for y in range(pixbuf.get_height()))
    return b"".join(
        raw[y * stride + x * 4 : y * stride + x * 4 + 3]
        for y in range(pixbuf.get_height())
        for x in range(width)
    )


def screen(area):
    return rgb(Gdk.pixbuf_get_from_window(root, *area))


expected = {name: rgb(reference.new_subpixbuf(*area)) for name, area in areas.items()}
assert all(len(set(value)) > 30 for value in expected.values())
records = []
for run in range(1, args.runs + 1):
    assert all(screen(area) != expected[name] for name, area in areas.items())
    with tempfile.TemporaryDirectory(dir=args.output) as profile:
        env = {**os.environ, "WEBKIT_DISABLE_DMABUF_RENDERER": "1", "LANG": "C.UTF-8"}
        env.pop("TAURI_WEBVIEW_AUTOMATION", None)
        for variable in ("XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"):
            directory = Path(profile, variable)
            directory.mkdir(mode=0o700)
            env[variable] = str(directory)
        with (args.output / f"launch-{run}.log").open("wb") as log:
            start = time.monotonic()
            process = subprocess.Popen(
                ["/usr/bin/markdownbuddy-desktop", document], env=env, stdout=log, stderr=log
            )
            observed = {}
            try:
                while time.monotonic() - start < 12 and process.poll() is None:
                    for name, area in areas.items():
                        if name not in observed and screen(area) == expected[name]:
                            observed[name] = round((time.monotonic() - start) * 1000, 1)
                    if len(observed) == len(areas):
                        break
                    time.sleep(0.012)
                if len(observed) != len(areas):
                    raise RuntimeError(f"Missing first screen on run {run}: {observed}")
                if run == 1:
                    capture = Gdk.pixbuf_get_from_window(root, 0, 0, root.get_width(), root.get_height())
                    capture.savev(str(args.output / "native-first-screen.png"), "png", [], [])
            finally:
                process.terminate()
                process.wait(timeout=10)
        records.append({"run": run, "toolbar_ms": observed["toolbar"], "document_ms": observed["body"]})
        print(records[-1], flush=True)
        (args.output / "native-paint.json").write_text(json.dumps(records, indent=2) + "\n")
        time.sleep(0.25)
