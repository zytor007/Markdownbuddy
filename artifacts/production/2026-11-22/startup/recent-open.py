"""Time real recent-file clicks in independent Linux WebView processes with a shared test profile."""

import argparse
import json
import time
import urllib.request
from contextlib import contextmanager
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("document", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--runs", type=int, default=5)
parser.add_argument("--expected-headings", type=int, default=10000, help="1000 for the 1 MB fixture")
opt = parser.parse_args()
document = opt.document.resolve()


def request(method, route, data=None):
    body = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:4444" + route,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=90) as response:
        return json.load(response)["value"]


@contextmanager
def application(files):
    caps = {
        "webkitgtk:browserOptions": {
            "binary": "/usr/bin/markdownbuddy-desktop",
            "args": files,
        }
    }
    route = (
        "/session/"
        + request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})[
            "sessionId"
        ]
    )
    try:
        yield route
    finally:
        request("DELETE", route)


def evaluate(route, script, *args):
    return request("POST", route + "/execute/sync", {"script": script, "args": args})


def wait(route, script):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        value = evaluate(route, script)
        if value:
            return value
        time.sleep(0.025)
    raise TimeoutError(script)


def close_to_recent(route):
    # Use the standard close-tab command. A single open tab has no visible tab strip.
    evaluate(
        route,
        "window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',ctrlKey:true,bubbles:true}))",
    )
    wait(route, "return !!document.querySelector('.app-recent-open')")
    time.sleep(0.6)


with application([str(document)]) as route:
    wait(
        route,
        "return document.querySelector('.app-prose')?.textContent.includes('压测语料')",
    )
    close_to_recent(route)

click_script = """
  const button = Array.from(document.querySelectorAll('.app-recent-open')).find(b=>b.title===arguments[0]);
  if (!button) throw new Error('Missing chosen recent file');
  button.addEventListener('click', e => {
    const start = performance.now();
    function check() {
      const prose=document.querySelector('.app-prose');
      if (prose?.textContent.includes('压测语料') && document.querySelector('.app-doc-scroll').scrollHeight>10000) {
        window.openResult = {click_to_readable_frame_ms: +(performance.now()-start).toFixed(1),
          trusted_click:e.isTrusted, mode:document.querySelector('.app').dataset.mode,
          editor:!!document.querySelector('.cm-editor'), headings:document.querySelectorAll('.app-outline-item').length};
      } else requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  }, {capture:true,once:true});
  return button;
"""
samples = []
for run in range(1, opt.runs + 1):
    with application([]) as route:
        wait(route, "return !!document.querySelector('.app-recent-open')")
        button = evaluate(route, click_script, str(document))[
            "element-6066-11e4-a52e-4f735466cecf"
        ]
        request("POST", route + "/element/" + button + "/click", {})
        sample = wait(route, "return window.openResult")
        assert (
            sample["headings"] == opt.expected_headings
            and sample["mode"] == "read"
            and sample["trusted_click"]
        ), sample
        samples.append({"run": run, **sample})
        print(samples[-1], flush=True)
        close_to_recent(route)
    opt.output.write_text(json.dumps(samples, indent=2) + "\n")
