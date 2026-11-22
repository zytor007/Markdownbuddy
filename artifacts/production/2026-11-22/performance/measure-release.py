"""Time the installed build on the 10 MB acceptance document and inspect its outline."""

import argparse
import base64
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("document", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--binary", default="/usr/bin/markdownbuddy-desktop")
parser.add_argument("--endpoint", default="http://127.0.0.1:4444")
parser.add_argument("--runs", type=int, default=3)
parser.add_argument(
    "--scroll-script", type=Path, help="run the frame probe on the last opened document"
)
opt = parser.parse_args()
if opt.runs < 1:
    parser.error("--runs must be positive")
opt.output.mkdir(parents=True, exist_ok=True)


def request(method, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        opt.endpoint + path,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=90) as res:
        return json.load(res)["value"]


def js(script):
    return request("POST", prefix + "/execute/sync", {"script": script, "args": []})


def until(script):
    end = time.monotonic() + 80
    while time.monotonic() < end:
        if js(script):
            return
        time.sleep(0.05)
    raise TimeoutError(script)


caps = {
    "webkitgtk:browserOptions": {
        "binary": opt.binary,
        "args": [str(opt.document.absolute())],
    }
}
samples = []
for run in range(1, opt.runs + 1):
    start = time.monotonic()
    session = request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})
    prefix = "/session/" + session["sessionId"]
    try:
        until("return !!document.querySelector('header button')")
        js(
            "Array.from(document.querySelectorAll('header button')).find(b=>b.textContent.trim()==='Read').click()"
        )
        until(
            "return document.querySelector('.app-prose')?.textContent.includes('压测语料') && document.querySelector('.app-doc-scroll')?.scrollHeight>10000"
        )
        elapsed = round((time.monotonic() - start) * 1000, 1)
        headings = js("return document.querySelectorAll('.app-outline-item').length")
        blocks = js("return document.querySelector('.app-prose').children.length-2")
        assert headings == 10000 and 0 < blocks < 60, (headings, blocks)
        if opt.scroll_script and run == opt.runs:
            subprocess.run(
                [
                    sys.executable,
                    str(opt.scroll_script),
                    session["sessionId"],
                    str(opt.output / "scroll.json"),
                    "--endpoint",
                    opt.endpoint,
                ],
                check=True,
            )
        js("document.querySelectorAll('.app-outline-item')[9000].click()")
        until(
            "return Array.from(document.querySelectorAll('.app-prose h2')).some(h=>h.textContent.includes('9001'))"
        )
        if run == 1:
            png = base64.b64decode(request("GET", prefix + "/screenshot"))
            (opt.output / "outline-9001.png").write_bytes(png)
        sample = {
            "run": run,
            "open_to_readable_ms": elapsed,
            "outline_headings": headings,
            "initial_mounted_blocks": blocks,
            "jumped_to": 9001,
        }
        samples.append(sample)
        (opt.output / "open.json").write_text(json.dumps(samples, indent=2) + "\n")
        print(sample, flush=True)
    finally:
        request("DELETE", prefix)
