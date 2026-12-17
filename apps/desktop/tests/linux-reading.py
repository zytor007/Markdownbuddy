"""Run 180-frame local and long jumps on a release WebKitGTK QA binary.
OUT must be an isolated directory containing long.md from makeTenMbDocument().
Use BINARY and MB_DRIVER_PORT as in linux-native-memory.py.
"""

import base64, hashlib, json, os, time, urllib.request
from pathlib import Path

out = Path(os.environ["OUT"])
binary = os.environ["BINARY"]


def request(method, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:" + os.environ.get("MB_DRIVER_PORT", "46316") + "" + path,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as response:
            return json.load(response)["value"]
    except urllib.error.HTTPError as e:
        print(e.read())
        raise


caps = {"webkitgtk:browserOptions": {"binary": binary, "args": [str(out / "long.md")]}}
route = (
    "/session/"
    + request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})["sessionId"]
)


def js(script, *args):
    return request("POST", route + "/execute/sync", {"script": script, "args": args})


def wait(script):
    for _ in range(160):
        r = js(script)
        if r:
            return r
        time.sleep(0.15)
    raise RuntimeError(js("return document.body.innerText.slice(0,400)"))


def snap(name):
    (out / name).write_bytes(base64.b64decode(request("GET", route + "/screenshot")))


try:
    wait(
        'return (Number(document.querySelector(".app-outline-list")?.dataset.count) || document.querySelectorAll(".app-outline-item").length) === 10000 && !!document.querySelector(".app-doc-scroll:not(.app-reading-start) .app-prose p")'
    )
    summary = {
        "ua": js("return navigator.userAgent"),
        "sha256": hashlib.sha256((out / "long.md").read_bytes()).hexdigest(),
        "body": js(
            'return document.querySelector(".app-prose").innerText.slice(0,120)'
        ),
        "runs": [],
    }
    time.sleep(1)
    snap("start.png")
    summary["DOM"] = js(
        "return {total:document.querySelectorAll('*').length,outline:document.querySelectorAll('.app-outline-item').length,body:document.querySelectorAll('.app-prose *').length,resources:performance.getEntriesByType('resource').map(x=>x.name.split('/').pop())}"
    )
    print(summary["DOM"])

    for i in range(int(os.getenv("CYCLES", "3"))):
        for mode in ["wheel", "jump"]:
            js(
                """const root=document.querySelector('.app-doc-scroll:not(.app-reading-start)'), mode=arguments[0];
              window.result=null; root.scrollTop=0;
              const times=[];let previous, frame=0;
              function move(now) {
                if(previous!==undefined)times.push(now-previous);
                if(times.length==180){window.result={top:root.scrollTop, times, count:root.querySelector('.app-prose').childElementCount};return}
                previous=now;
                frame++;
                root.scrollTop=mode==='wheel'?root.scrollTop+32:(root.scrollHeight-root.clientHeight)*frame/180;
                requestAnimationFrame(move);
              }
              requestAnimationFrame(()=>requestAnimationFrame(move));""",
                mode,
            )
            s = wait("return window.result")
            assert s["top"] > 1000 and s["count"] > 2
            s.update(
                mode=mode,
                fps=round(1000 * len(s["times"]) / sum(s["times"]), 2),
                p95=round(sorted(s["times"])[170], 2),
            )
            print(mode, s["top"], s["fps"], s["p95"], flush=True)
            summary["runs"].append(s)
    js("document.querySelector('.app-outline-item[data-index=\"9999\"]').click()")
    time.sleep(1)
    summary["last"] = js(
        'return [document.querySelector(".app-outline [aria-current]")?.innerText,document.querySelector(".app-prose").innerText.slice(-160)]'
    )
    print(summary["last"])
    snap("end.png")
    assert "10000" in summary["last"][0] and "10000" in summary["last"][1]
    js("""
    const root=document.querySelector('.app-doc-scroll:not(.app-reading-start)'),body=root.querySelector('.app-prose');
    window.prof=null;let start=performance.now(), step=0;
    const p={frames:[],add:0,remove:0,rect:0,rectTime:0,rafTime:0,maxNodes:0};
    const ro=new MutationObserver(events=>{for(const e of events){p.add+=e.addedNodes.length;p.remove+=e.removedNodes.length}});
    ro.observe(body,{childList:true,subtree:true});
    const rect=Element.prototype.getBoundingClientRect,frame=window.requestAnimationFrame.bind(window);
    Element.prototype.getBoundingClientRect=function(){const t=performance.now();const r=rect.call(this); p.rectTime+=performance.now()-t;p.rect++;return r};
    window.requestAnimationFrame=fn=>frame(t=>{const a=performance.now();fn(t);p.rafTime+=performance.now()-a});
    function jump(t){if(step===90){ro.disconnect();Element.prototype.getBoundingClientRect=rect;window.requestAnimationFrame=frame;window.prof=p;return}
    p.frames.push(t-start);start=t;p.maxNodes=Math.max(p.maxNodes,body.querySelectorAll('*').length);
    root.scrollTop=(root.scrollHeight-root.clientHeight)*(step++/90);frame(jump)}
    frame(jump)""")
    summary["instrumented90"] = wait("return window.prof")
    (out / "scroll.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    )
finally:
    request("DELETE", route)
