"""Terminate the installed app's highlighter during real work and verify its recovery.

Run against WebKitWebDriver on a private Openbox desktop. Use --eager for the
older build which creates its pool before the test can observe constructors.
"""
import argparse
import base64
import hashlib
import json
import time
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument("--eager", action="store_true")
parser.add_argument("--broken-retry", action="store_true", help="expect the legacy Worker error after retry")
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=False)
doc = out / "worker.md"

def padding(start):
    return "".join(f"## Section {i}\n\nOrdinary paragraph {i}.\n\n" for i in range(start, start + 100))

def code_line(name):
    return "~~~js\nconst " + name + " = 42;\n~~~\n\n"

doc.write_text("# Worker acceptance\n\nPlain opening paragraph.\n\n" + padding(0)
               + "## Fault site\n\n" + "".join(code_line(f"fault{i}") for i in range(4))
               + padding(100) + "## Recovered code\n\n" + code_line("resumed"))
def file_hash():
    return hashlib.sha256(doc.read_bytes()).hexdigest()

def request(method, route, data=None):
    body = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request("http://127.0.0.1:4444" + route, data=body, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)["value"]

def wait(check, description):
    end = time.monotonic() + 18
    while time.monotonic() < end:
        result = check()
        if result:
            return result
        time.sleep(0.04)
    raise AssertionError(description)

caps = {"webkitgtk:browserOptions": {"binary": "/usr/bin/markdownbuddy-desktop", "args": [str(doc)]}}
session = "/session/" + request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})["sessionId"]

def js(script, *values):
    return request("POST", session + "/execute/sync", {"script": script, "args": values})

def heading(label):
    js("Array.from(document.querySelectorAll('.app-outline-item')).find(el => el.textContent === arguments[0]).click()", label)

def screenshot(name):
    (out / name).write_bytes(base64.b64decode(request("GET", session + "/screenshot"), validate=True))

def highlighted(prefix):
    return js("""
        return Array.from(document.querySelectorAll('.app-prose code[data-highlight-state="rendered"]'))
          .filter(code => code.textContent.includes(arguments[0]) && code.querySelector('[data-scope="keyword"]'))
          .map(code => code.textContent.trim())
    """, prefix)

# Only this WebView is instrumented. Requests are posted to the native Worker
# before termination. The application's normal watchdog and fallback stay active.
instrument = """
  const NativeWorker = window.Worker;
  const state = window.workerProbe = {
    fault: true, created: 0, denied: 0, killed: 0, posted: [], replies: [], errors: [], firstPost: null,
    poolSize: Math.min(4, navigator.hardwareConcurrency || 1)
  };
  const original = NativeWorker.prototype.postMessage;
  const seen = new WeakSet();
  const ids = new Map();
  window.Worker = new Proxy(NativeWorker, {
    construct(target, args, newTarget) {
      if (!String(args[0]).includes('highlight.worker')) return Reflect.construct(target, args, newTarget);
      if (state.fault && state.killed > 0) {
        state.denied++;
        throw new DOMException('Diagnostic replacement failure', 'InvalidStateError');
      }
      const worker = Reflect.construct(target, args, newTarget);
      state.created++;
      return worker;
    }
  });
  NativeWorker.prototype.postMessage = function(message, ...rest) {
    if (message?.kind !== 'highlight') return original.call(this, message, ...rest);
    if (!seen.has(this)) {
      seen.add(this);
      this.addEventListener('error', e => state.errors.push({message:e.message,source:e.filename,line:e.lineno}));
      this.addEventListener('messageerror', () => state.errors.push({message:'messageerror'}));
      this.addEventListener('message', e => {
        if (e.data?.kind === 'highlight:ok') state.replies.push(ids.get(e.data.id));
      });
    }
    ids.set(message.id, message.source.trim());
    state.posted.push(message.source.trim());
    state.firstPost ??= performance.now();
    const result = original.call(this, message, ...rest);
    if (state.fault) {
      this.terminate();
      state.killed++;
    }
    return result;
  };
"""
record = {"before_sha256": file_hash()}
try:
    wait(lambda: js("return document.querySelector('.app-prose p')?.textContent === 'Plain opening paragraph.'"),
         "plain opening paragraph")
    assert js("return !document.querySelector('.app-prose pre')")
    js(instrument)
    heading("Fault site")
    wait(lambda: js("return window.workerProbe.killed > 0"), "native worker termination")
    wait(lambda: len(highlighted("const fault")) == 4, "all four blocks highlighted after termination")
    record["fallback_ms"] = js("return performance.now() - window.workerProbe.firstPost")
    record["fallback"] = js("return window.workerProbe")
    record["fallback_code"] = highlighted("const fault")
    state = record["fallback"]
    assert state["created"] == (0 if args.eager else state["poolSize"]), state
    assert state["killed"] == 4 and not state["replies"], state
    retry_selector = "button.app-status-action[data-tone=warning]"
    button = wait(lambda: js("return document.querySelector(arguments[0])", retry_selector), "visible retry button")
    record["retry_title"] = js("return document.querySelector(arguments[0]).title", retry_selector)
    screenshot("fallback.png")
    js("window.workerProbe.fault = false")
    request("POST", session + "/element/" + button["element-6066-11e4-a52e-4f735466cecf"] + "/click", {})
    wait(lambda: js("return !document.querySelector(arguments[0])", retry_selector), "retry clears warning")
    heading("Recovered code")
    wait(lambda: highlighted("const resumed"), "new code rendered")
    if args.broken_retry:
        wait(lambda: js("return window.workerProbe.errors.length > 0"), "legacy worker error")
        assert not js("return window.workerProbe.replies.includes('const resumed = 42;')")
    else:
        wait(lambda: js("return window.workerProbe.replies.includes('const resumed = 42;')"), "native worker reply")
        assert not js("return window.workerProbe.errors.length")
    record["recovered"] = js("return window.workerProbe")
    record["recovered_code"] = highlighted("const resumed")
    heading("Worker acceptance")
    wait(lambda: js("return document.querySelector('.app-prose p')?.textContent === 'Plain opening paragraph.'"),
         "document still readable")
    record["returned_to_start"] = True
    record["after_sha256"] = file_hash()
    assert record["before_sha256"] == record["after_sha256"]
    print(json.dumps(record), flush=True)
finally:
    record["last_observation"] = js("return window.workerProbe ?? null")
    (out / "result.json").write_text(json.dumps(record, indent=2) + "\n")
    request("DELETE", session)
