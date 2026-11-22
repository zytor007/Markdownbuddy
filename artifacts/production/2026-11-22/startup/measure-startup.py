"""Measure Linux Tauri startup phases and observed source-file opens in an isolated desktop."""

import argparse
import base64
import ctypes
import json
import os
import select
import struct
import threading
import time
import urllib.request
from pathlib import Path

options = argparse.ArgumentParser(description=__doc__)
options.add_argument("document", type=Path)
options.add_argument("output", type=Path)
options.add_argument("--runs", type=int, default=4)
args = options.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
libc = ctypes.CDLL(None, use_errno=True)
document = args.document.resolve()
records = []


def request(method, route, data=None):
    payload = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:4444" + route,
        data=payload,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=90) as response:
        return json.load(response)["value"]


def observe(fd, start, stop, events):
    while not stop.is_set():
        if not select.select([fd], [], [], 0.05)[0]:
            continue
        data = os.read(fd, 65536)
        pos = 0
        while pos < len(data):
            _, mask, _, length = struct.unpack_from("iIII", data, pos)
            if mask & (0x20 | 0x10 | 0x8):
                events.append(
                    {
                        "event": "open" if mask & 0x20 else "close",
                        "ms": round(1000 * (time.monotonic() - start), 1),
                    }
                )
            pos += 16 + length


caps = {
    "webkitgtk:browserOptions": {
        "binary": "/usr/bin/markdownbuddy-desktop",
        "args": [str(document)],
    }
}
for run in range(1, args.runs + 1):
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if (
        fd < 0
        or libc.inotify_add_watch(fd, os.fsencode(document), 0x20 | 0x10 | 0x8) < 0
    ):
        raise OSError(ctypes.get_errno(), "inotify")
    stop = threading.Event()
    events = []
    start = time.monotonic()
    worker = threading.Thread(
        target=observe, args=(fd, start, stop, events), daemon=True
    )
    worker.start()
    session = None

    def elapsed():
        return round(1000 * (time.monotonic() - start), 1)

    try:
        session = request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})
        route = "/session/" + session["sessionId"]
        driver_ms = elapsed()

        def js(script):
            return request(
                "POST", route + "/execute/sync", {"script": script, "args": []}
            )

        while elapsed() < 90000:
            state = js("""const body=document.querySelector('.app-prose');
                return {ready:body?.textContent.includes('压测语料') &&
                    document.querySelector('.app-doc-scroll')?.scrollHeight>10000,
                    mode:document.querySelector('.app')?.dataset.mode,
                    shell:!!document.querySelector('header button')};""")
            if state.get("shell"):
                break
            time.sleep(0.015)
        shell_ms = elapsed()
        if state.get("mode") != "read":
            raise AssertionError(state)
        while not state.get("ready") and elapsed() < 90000:
            time.sleep(0.015)
            state = js(
                "return {ready:document.querySelector('.app-prose')?.textContent.includes('压测语料') && document.querySelector('.app-doc-scroll')?.scrollHeight>10000}"
            )
        if not state.get("ready"):
            raise TimeoutError("正文未显示")
        readable_ms = elapsed()
        view = js("""return {outline:document.querySelectorAll('.app-outline-item').length,
                   blocks:document.querySelector('.app-prose').children.length-2,
                   editor:!!document.querySelector('.cm-editor'),
                   navigation_ms:performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd};""")
        assert view["outline"] == 10000 and 0 < view["blocks"] < 60, view
        record = {
            "run": run,
            "driver_session_ms": driver_ms,
            "first_shell_probe_ms": shell_ms,
            "first_readable_probe_ms": readable_ms,
            **view,
            "file_events": events,
        }
        if run == 1:
            (args.output / "first-screen.png").write_bytes(
                base64.b64decode(request("GET", route + "/screenshot"))
            )
        print(json.dumps(record), flush=True)
        records.append(record)
    finally:
        stop.set()
        worker.join()
        os.close(fd)
        if session is not None:
            request("DELETE", route)
    (args.output / "startup.json").write_text(json.dumps(records, indent=2) + "\n")
