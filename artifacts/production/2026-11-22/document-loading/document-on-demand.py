"""Open a document from the empty installed WebView, then save a standalone HTML file."""
import base64
import hashlib
from html.parser import HTMLParser
import json
from pathlib import Path
import subprocess
import sys
import time
import urllib.request

out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=False)
doc = out / "live-modules.md"
doc.write_text(r"""# Arithmetic

接口验收与保存。

Inline $a^2+b^2$.

$$
\frac{1}{2}
$$

~~~js
const rendered = 42;
~~~

~~~mermaid
flowchart LR
  Input --> Result
~~~
""")
saved = out / "reading.html"
def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()
def req(method, route, args=None):
    data = None if args is None else json.dumps(args).encode()
    request = urllib.request.Request("http://127.0.0.1:4444"+route, method=method, data=data,
                                     headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(request, timeout=35) as res:
        return json.load(res)["value"]
def until(check, label):
    limit = time.monotonic()+18
    while time.monotonic() < limit:
        result = check()
        if result: return result
        time.sleep(.07)
    raise AssertionError(label)
def launch(files):
    return "/session/"+req("POST", "/session", {"capabilities":{"alwaysMatch":{
        "webkitgtk:browserOptions":{"binary":"/usr/bin/markdownbuddy-desktop","args":files}}}})["sessionId"]
session = launch([str(doc)])
def js(code, *args):
    return req("POST",session+"/execute/sync",{"script":code,"args":args})
def click(selector):
    el = until(lambda:js("return document.querySelector(arguments[0])",selector),selector)
    req("POST",session+"/element/"+el["element-6066-11e4-a52e-4f735466cecf"]+"/click",{})
def choose(title, path):
    def x(*args):
        return subprocess.run(["xdotool",*args], text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL).stdout.strip()
    until(lambda: x("getactivewindow","getwindowname") in title, "native dialog "+str(title))
    time.sleep(.35)
    x("key","ctrl+l")
    time.sleep(.1)
    x("key","ctrl+a")
    x("type",str(path))
    time.sleep(.35)
    x("key","Return")
    until(lambda: x("getactivewindow","getwindowname") not in title,"dialog closed")
def resources():
    return js("""return [...new Set([...document.querySelectorAll('script[src],link[rel=modulepreload]')]
       .map(e=>new URL(e.src || e.href).pathname.split('/').pop()).filter(n=>n.endsWith('.js')))].sort()""")
def shot(filename):
    (out/filename).write_bytes(base64.b64decode(req("GET",session+"/screenshot"), validate=True))
def has(files,prefix):
    return any(name.startswith(prefix+"-") for name in files)

class ExportedMath(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rendered_count = 0
    def handle_starttag(self, tag, attrs):
        if dict(attrs).get("data-math-state") == "rendered":
            self.rendered_count += 1

record = {"source_sha256":sha(doc)}
try:
    until(lambda:js("return document.querySelector('.app-prose h1')?.textContent === 'Arithmetic'"),"seed file")
    js("window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',ctrlKey:true,bubbles:true}))")
    until(lambda:js("return document.querySelector('.app-recent-open')"),"recent list")
    req("DELETE",session)
    session = launch([])
    until(lambda:js("return document.querySelector('.app-recent-open')"),"welcome")
    record["welcome_scripts"] = resources()
    assert has(record["welcome_scripts"], "index")
    assert not any(has(record["welcome_scripts"], name) for name in ("math","EditorPane","DocumentBody","DocumentNotices","html"))
    click(".app-recent-open")
    until(lambda:js("return document.querySelector('.app-prose h1')?.textContent === 'Arithmetic'"),"heading")
    until(lambda:js("return document.querySelectorAll('.app-prose [data-math-state=rendered]').length === 2"),"both formulas")
    until(lambda:js("return document.querySelector('[data-highlight-state=rendered] [data-scope=keyword]')?.textContent === 'const'"),"worker code")
    until(lambda:js("return document.querySelector('[data-graph-state=rendered] svg')"),"Mermaid SVG")
    record["reading_scripts"] = resources()
    for part in ("math","EditorPane","DocumentBody","DocumentNotices"):
        assert has(record["reading_scripts"],part), (part,record["reading_scripts"])
    assert not has(record["reading_scripts"],"html")
    record["rendered"] = js("""return {title:document.querySelector('.app-prose h1').textContent,
       math:document.querySelectorAll('.app-prose [data-math-state=rendered]').length,
       diagram:!!document.querySelector('[data-graph-state=rendered] svg'),
       code:document.querySelector('[data-highlight-state=rendered]').textContent,
       filename:document.getElementById('mb:current-file').textContent}""")
    shot("reading.png")
    click('button[aria-label="Export document"]')
    until(lambda:js("return document.querySelector('#export-title')"),"export dialog")
    js("Array.from(document.querySelectorAll('#app-export-dialog button')).find(b=>b.textContent.trim()==='HTML').click()")
    click("#app-export-dialog button.app-button--primary")
    choose(("Save File","Save"),saved)
    until(lambda:saved.exists() and saved.stat().st_size>50_000,"HTML output")
    until(lambda:js("return document.querySelector('.app-export-complete, .app-export-result') || document.querySelector('#app-export-dialog')?.textContent.includes('Open file')"),"completion")
    record["export_scripts"] = resources()
    assert has(record["export_scripts"],"html")
    export = saved.read_text()
    parser = ExportedMath()
    parser.feed(export)
    assert parser.rendered_count == 2
    assert "接口验收与保存" in export and "const rendered = 42;" in export and "flowchart LR" in export
    record["export"] = {"bytes":saved.stat().st_size,"sha256":sha(saved),"rendered_math":parser.rendered_count}
    record["after_sha256"] = sha(doc)
    assert record["after_sha256"] == record["source_sha256"]
    shot("export.png")
    print(json.dumps(record,ensure_ascii=False),flush=True)
finally:
    try:
        record["last_state"] = js("""return {title:document.title, buttons:[...document.querySelectorAll('#app-export-dialog button')].map(b=>b.textContent.trim()),
         math:document.querySelectorAll('[data-math-state=rendered]').length, graph:document.querySelector('[data-graph-state]')?.getAttribute('data-graph-state')}""")
    finally:
        (out/"result.json").write_text(json.dumps(record,indent=2,ensure_ascii=False)+"\n")
        req("DELETE",session)
