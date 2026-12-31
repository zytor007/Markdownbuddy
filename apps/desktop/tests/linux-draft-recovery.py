"""Native reload and explicit save using a generated UTF-8 BOM / CRLF file.
This is a separate recovery test. Never reload the memory benchmark.
"""

import time
from linux_webkit import Driver, sha, write_json

d = Driver()
doc = d.out / "recovery.md"
base = b"\xef\xbb\xbf" + ("# RECOVERY\r\n\r\n" + "原文 🪶 UTF-8\r\n" * 25000).encode()
doc.write_bytes(base)
before = sha(doc)
with d.session([str(doc)]):
    d.wait("return !!document.querySelector('.app-prose p')")
    d.js("""
        window.stored={tails:0, snapshots:0};
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            if(this.name==='drafts'){
                const type=Array.isArray(value.steps)?'tails':'snapshots';
                this.transaction.addEventListener('complete',()=>stored[type]++,{once:true});
            }
            return put.call(this,value,...args);
        };
        document.querySelectorAll('.app-mode-switch button')[2].click()
    """)
    d.wait("return !!document.querySelector('.cm-content')")
    d.js("document.querySelector('.cm-content').focus()")
    ctrl = "\ue009"
    d.chord(ctrl, "\ue011")
    for key in "abc":
        d.chord(key)
    d.wait("return document.querySelector('.cm-line')?.textContent==='abc# RECOVERY'")
    d.wait("return stored.tails>=3")
    stored = d.js("return stored")
    assert sha(doc) == before and stored["snapshots"] == 0, stored
    d.record(stored=stored, before=before)
    d.request("POST", "/refresh", {})
    d.wait("return !!document.querySelector('.draft-banner .app-button--primary')")
    d.snap("offer.png")
    assert sha(doc) == before
    d.js("document.querySelector('.draft-banner .app-button--primary').click()")
    d.wait("return document.querySelector('.cm-line')?.textContent==='abc# RECOVERY'")
    assert sha(doc) == before
    d.snap("restored.png")
    d.js("document.querySelector('.workspace-save').click()")
    expected = base[:3] + b"abc" + base[3:]
    end = time.monotonic() + 15
    while doc.read_bytes() != expected and time.monotonic() < end:
        time.sleep(0.1)
    assert doc.read_bytes() == expected
    d.record(after=sha(doc), exactBytes=True, bytes=len(expected))
    print("recovered", stored, before, sha(doc))
