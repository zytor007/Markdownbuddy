"""WebKitGTK production search timings and last-result assertions on the scroll corpus."""

import time
from linux_webkit import reading_session, write_json

QUERIES = [
    *(("不存在" + suffix, 0) for suffix in "甲乙丙丁戊"),
    *((f"第 {section} 节", 4) for section in (10000, 9998, 9997, 9996, 9995)),
    ("第", 50000),
    ("not_a_section", 0),
    ("SECTION_10000()", 1),
    ("列表项 a-10000", 1),
    ("不存在ABC", 0),
]

PROBE = """
const input=document.querySelector('.app-find-input'), count=document.querySelector('.app-find-count');
input.addEventListener('input', event => {
    const start=performance.now();
    const row=window.measurement={query:event.target.value};
    requestAnimationFrame(()=>{ row.frame=performance.now()-start; });
    // Do not accept the previous count (particularly two consecutive misses).
    const observer=new MutationObserver(records=>{
        if(count.getAttribute('aria-busy')==='true')row.busy=true;
        if(!row.busy || count.getAttribute('aria-busy')!=='false')return;
        row.full=performance.now()-start;
        row.label=count.textContent;
        const first=document.querySelector('.app-find-item[aria-selected=true]');
        row.total=Number(first?.getAttribute('aria-setsize')??0);
        row.hitNodes=document.querySelectorAll('.app-find-item').length;
        observer.disconnect();
    });
    observer.observe(count,{attributes:true,subtree:true,characterData:true,childList:true});
},true);
"""
TAIL = """
const item=document.querySelector('.app-find-item[aria-selected=true]');
if(!item)return null;
const rect=item.getBoundingClientRect(), label=document.querySelector('.app-find-count').textContent;
const current=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
const highlight=globalThis.CSS?.highlights?.get('mb-find-current');
const target=highlight?.values().next().value ?? document.querySelector('.app-prose [data-find-current]');
const box=target?.getBoundingClientRect(), root=document.querySelector('.app-doc-scroll').getBoundingClientRect();
return {position:Number(item.getAttribute('aria-posinset')),total:Number(item.getAttribute('aria-setsize')),
    visible:!!current&&item.contains(current),label,text:item.innerText,match:item.querySelector('.app-find-hit')?.innerText,
    bodyVisible:!!box&&box.bottom>root.top&&box.top<root.bottom&&box.right>root.left&&box.left<root.right};
"""

with reading_session() as (d, report):
    report["queries"] = []
    d.chord("\ue009", "f")
    d.wait("return !!document.querySelector('.app-find-input')")
    d.js(PROBE)
    failures = []
    for query, expected in QUERIES:
        d.record(stage=query)
        d.js(
            """
            const input=document.querySelector('.app-find-input');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,arguments[0]);
            input.dispatchEvent(new Event('input',{bubbles:true}));
        """,
            query,
        )
        row = d.wait(
            """const r=window.measurement;
            return r?.query===arguments[0] && Number.isFinite(r.full) && Number.isFinite(r.frame) && r""",
            query,
        )
        row.update(expected=expected, last=None)
        report["queries"].append(row)
        write_json(d.out / "find.json", report)
        if row["total"]:
            if expected == 50000:
                d.snap("find-first.png")
            d.chord("\ue008", "\ue007")
            for _ in range(30):
                tail = d.js(TAIL)
                if (
                    tail
                    and tail["position"] == row["total"]
                    and tail["visible"]
                    and tail["bodyVisible"]
                ):
                    break
                time.sleep(0.08)
            row["last"] = tail
            if expected == 50000:
                d.snap("find-tail.png")
            valid = (
                tail
                and tail["position"] == tail["total"] == expected
                and tail["visible"]
                and tail["bodyVisible"]
                and (tail["match"] or "").lower() == query.lower()
            )
        else:
            valid = row["hitNodes"] == 0 and row["label"] == "No matches"
        row["ok"] = bool(row["total"] == expected and valid)
        if not row["ok"]:
            failures.append(query)
            d.snap(f"failure-{len(report['queries'])}.png")
        print(row, flush=True)
        write_json(d.out / "find.json", report)
        time.sleep(0.15)
    assert not failures, failures
