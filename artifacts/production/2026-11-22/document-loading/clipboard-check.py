"""Check code and table copy through the installed WebView and the X11 clipboard."""
import base64
import hashlib
import json
import sys
import time
import urllib.request
from pathlib import Path

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, Gtk

out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=False)
code = "".join(f'const n{i:02} = "中{i:02}";\n' for i in range(35))
table = "| Name | Value |\n| --- | ---: |\n| Zeta | 2 |\n| Alpha | 1 |\n"
doc = out / "clipboard.md"
doc.write_text("# Clipboard check\n\n~~~js\n" + code + "~~~\n\n" + table)
digest = lambda: hashlib.sha256(doc.read_bytes()).hexdigest()
record = {"before_sha256": digest(), "copies": {}}
def request(method, url, data=None):
    payload = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request("http://127.0.0.1:4444" + url, data=payload, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.load(res)["value"]
def wait(predicate):
    until = time.monotonic() + 12
    while time.monotonic() < until:
        value = predicate()
        if value: return value
        time.sleep(.04)
    raise AssertionError("WebView state did not appear")

caps = {"webkitgtk:browserOptions": {"binary": "/usr/bin/markdownbuddy-desktop", "args": [str(doc)]}}
session = "/session/" + request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})["sessionId"]
def js(script, *args):
    return request("POST", session + "/execute/sync", {"script": script, "args": args})
def click(selector):
    el = wait(lambda: js("return document.querySelector(arguments[0])", selector))
    elid = el["element-6066-11e4-a52e-4f735466cecf"]
    request("POST", session + "/element/" + elid + "/click", {})
def screenshot(name):
    (out / name).write_bytes(base64.b64decode(request("GET", session + "/screenshot"), validate=True))
try:
    wait(lambda: js("return document.querySelector('pre[data-code-fold=collapsed] code[data-highlight-state=rendered]')"))
    record["webview"] = js("""return {origin:location.origin, secure:window.isSecureContext,
      writeText:typeof navigator.clipboard?.writeText, codeButtons:document.querySelectorAll('[data-code-copy]').length,
      tableButtons:document.querySelectorAll('[data-table-copy]').length}""")
    available = record["webview"]["writeText"] == "function"
    assert record["webview"]["codeButtons"] == int(available)
    assert record["webview"]["tableButtons"] == (3 if available else 0)
    if available:
        clip = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
        def copied(name, selector, state_attr, expected):
            click(selector)
            wait(lambda: js("return document.querySelector(arguments[0])?.getAttribute(arguments[1]) === 'done'", selector, state_attr))
            target = clip.wait_for_contents(Gdk.Atom.intern("UTF8_STRING", False))
            assert target is not None, name
            value = bytes(target.get_data()).decode("utf-8")
            record["copies"][name] = {"bytes":len(value.encode()),"text":value}
            assert value == expected, (name, repr(value[-100:]), repr(expected[-100:]))
        copied("code", "[data-code-copy]", "data-code-copy", code)
        click("th button[data-table-sort]")
        wait(lambda: js("return document.querySelector('tbody tr td')?.textContent === 'Alpha'"))
        record["onscreen_first_row"] = "Alpha"
        click("[data-table-menu-toggle]")
        expected = {"tsv":"Name\tValue\nZeta\t2\nAlpha\t1\n",
                    "csv":"Name,Value\r\nZeta,2\r\nAlpha,1\r\n", "markdown":table}
        for name, value in expected.items():
            copied(name, f'[data-table-copy-format="{name}"]', "data-table-copy", value)
    screenshot("clipboard.png")
    record["after_sha256"] = digest()
    assert record["before_sha256"] == record["after_sha256"]
    print(json.dumps(record, ensure_ascii=False),flush=True)
finally:
    (out/"result.json").write_text(json.dumps(record, ensure_ascii=False,indent=2)+"\n")
    request("DELETE", session)
