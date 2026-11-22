"""Measure 60 animation-frame intervals for each scroll pattern in the open Tauri window."""
import argparse, json, math, statistics, time, urllib.request
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('session', help='an open WebKitWebDriver session in MarkdownBuddy reading mode')
parser.add_argument('output', type=Path)
parser.add_argument('--endpoint', default='http://127.0.0.1:4444')
options = parser.parse_args()
out = options.output

def js(script, *args):
    url = f'{options.endpoint}/session/{options.session}/execute/sync'
    payload = json.dumps({'script': script, 'args': args}).encode()
    request = urllib.request.Request(url, data=payload, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)['value']

def until(script, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = js(script)
        if result:
            return result
        time.sleep(0.1)
    raise TimeoutError(script)

until("return !!document.querySelector('.app-doc-scroll')",30)
runs=[]
for rep in range(3):
    for pattern in ['idle','wheel','jump']:
        js("""
        const p=document.querySelector('.app-doc-scroll'),mode=arguments[0],n=60;
        p.scrollTop=0;window.scrollSample=null;
        let prev;const ds=[];
        function tick(t){
          if(prev!==undefined)ds.push(t-prev);prev=t;
          if(ds.length===n){window.scrollSample=ds;return}
          if(mode==='wheel')p.scrollTop+=48;
          if(mode==='jump')p.scrollTop=(p.scrollHeight-p.clientHeight)*(ds.length+1)/n;
          requestAnimationFrame(tick);
        }
        setTimeout(()=>requestAnimationFrame(tick),350);
        """,pattern)
        samples=until("return window.scrollSample",110)
        runs.append({'run':rep+1,'pattern':pattern,'frames_ms':[round(x,2) for x in samples],
            'p95_ms':round(sorted(samples)[math.ceil(.95*len(samples))-1],2),'fps':round(1000/statistics.mean(samples),2)})
        out.write_text(json.dumps(runs,indent=2))
        print(rep+1,pattern,runs[-1]['p95_ms'],runs[-1]['fps'],flush=True)
