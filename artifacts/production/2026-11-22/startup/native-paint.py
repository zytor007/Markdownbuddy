"""Time a Linux launch against the known 10 MB first page or the empty welcome screen.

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
parser.add_argument("document", type=Path, nargs="?", help="omit to measure an empty launch and idle memory")
parser.add_argument("reference", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--runs", type=int, default=5)
parser.add_argument("--control-binary", type=Path, help="same Tauri build with only the runtime control HTML")
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
root = Gdk.get_default_root_window()
reference = GdkPixbuf.Pixbuf.new_from_file(str(args.reference))
assert (root.get_width(), root.get_height()) == (1440, 1024)
assert (reference.get_width(), reference.get_height()) == (1440, 1024)
command = ["/usr/bin/markdownbuddy-desktop"]
areas = {"toolbar": (170, 128, 120, 24)}
if args.control_binary:
    if args.document is not None:
        parser.error("the runtime control takes no document")
    command = [str(args.control_binary.resolve())]
    areas = {"control_text": (164, 122, 210, 55)}
elif args.document is None:
    areas.update(welcome=(584, 417, 275, 54), open_button=(543, 571, 207, 33))
else:
    document = args.document.resolve()
    assert hashlib.sha256(document.read_bytes()).hexdigest() == (
        "f43bac0e6c9ef2cff85e37bfe5435117508610513b464f03a3d321414dd49f61"
    )
    command.append(str(document))
    areas["body"] = (516, 252, 320, 76)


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


def process_memory(pid):
    """Sample PSS once per process, including descendants forked by any thread."""
    pending = [pid]
    processes = {}
    while pending:
        current = pending.pop()
        if current in processes:
            continue
        proc = Path("/proc", str(current))
        try:
            values = {}
            for line in (proc / "smaps_rollup").read_text().splitlines():
                key, _, raw = line.partition(":")
                if key in ("Rss", "Pss", "Private_Clean", "Private_Dirty"):
                    values[key] = int(raw.split()[0])
            processes[current] = {"name": (proc / "comm").read_text().strip(), **values}
            for children in (proc / "task").glob("*/children"):
                pending.extend(map(int, children.read_text().split()))
        except FileNotFoundError:
            continue  # A worker can exit between the directory lookup and the read.
    assert pid in processes and any(p["name"].startswith("WebKitWeb") for p in processes.values())
    return {"processes": processes, "total_pss_kib": sum(p["Pss"] for p in processes.values())}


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
            process = subprocess.Popen(command, env=env, stdout=log, stderr=log)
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
                record = {"run": run}
                if args.control_binary:
                    record["control_text_ms"] = observed["control_text"]
                else:
                    record["toolbar_ms"] = observed["toolbar"]
                if args.document is None:
                    if not args.control_binary:
                        record["welcome_ms"] = max(observed.values())
                    time.sleep(10)
                    record["idle_10s"] = process_memory(process.pid)
                else:
                    record["document_ms"] = observed["body"]
            finally:
                process.terminate()
                process.wait(timeout=10)
        records.append(record)
        print(records[-1], flush=True)
        (args.output / "native-paint.json").write_text(json.dumps(records, indent=2) + "\n")
        time.sleep(0.25)
