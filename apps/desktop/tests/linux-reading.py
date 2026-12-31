"""Run under a private xvfb-run display as for linux-native-memory.py."""

import time
from linux_webkit import reading_session, write_json

with reading_session() as (driver, summary):
    out, js, wait, snap = driver.out, driver.js, driver.wait, driver.snap
    summary["body"] = js(
        'return document.querySelector(".app-prose").innerText.slice(0,120)'
    )
    summary["runs"] = []
    time.sleep(1)
    snap("start.png")
    summary["DOM"] = js(
        "return {total:document.querySelectorAll('*').length,outline:document.querySelectorAll('.app-outline-item').length,body:document.querySelectorAll('.app-prose *').length,resources:performance.getEntriesByType('resource').map(x=>x.name.split('/').pop())}"
    )
    print(summary["DOM"])

    for i in range(3):
        for mode in ["wheel", "jump"]:
            label = f"{mode}-{i+1}"
            driver.record(stage=label)
            js("document.querySelector('.app-doc-scroll').scrollTop=0")
            wait(
                "return document.querySelector('.app-prose').innerText.includes('第 1 节')"
            )
            time.sleep(0.25)
            snap(label + "-start.png")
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
            assert len(s["times"]) == 180 and s["top"] > 1000 and s["count"] > 2
            s.update(
                mode=mode,
                run=i + 1,
                slowest=max(s["times"]),
                fps=round(1000 * len(s["times"]) / sum(s["times"]), 2),
                p95=round(sorted(s["times"])[170], 2),
            )
            print(mode, s["top"], s["fps"], s["p95"], flush=True)
            summary["runs"].append(s)
            write_json(out / "scroll.json", summary)
            time.sleep(0.2)
            snap(label + "-end.png")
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
    write_json(out / "scroll.json", summary)
    driver.record(below55=sum(r["fps"] < 55 for r in summary["runs"]))
