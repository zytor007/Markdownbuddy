import base64, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
out = Path('/tmp/mb-qa1213')
binary='/mb1213/target/release/markdownbuddy-desktop'
def members(pid):
    yield pid
    for path in Path(f'/proc/{pid}/task').glob('*/children'):
        try:
            for child in path.read_text().split(): yield from members(int(child))
        except FileNotFoundError: pass
def measure(pid):
    data={}
    for p in set(members(pid)):
        folder=Path('/proc')/str(p)
        try:
            detail={'name':(folder/'comm').read_text().strip()}
            for row in (folder/'smaps_rollup').read_text().splitlines():
                if row.startswith(('Rss:', 'Pss:', 'Private_Clean:', 'Private_Dirty:')):detail[row.split(':')[0]]=int(row.split()[1])
            data[p]=detail
        except FileNotFoundError:pass
    return {'processes':data,'total_pss_kib':sum(p['Pss'] for p in data.values())}
if sys.argv[1]=='idle':
    idle=[]
    for i in range(5):
        with tempfile.TemporaryDirectory() as folder:
            env=dict(os.environ,XDG_CONFIG_HOME=folder+'/config',XDG_DATA_HOME=folder+'/data',XDG_CACHE_HOME=folder+'/cache')
            app=subprocess.Popen([binary],env=env)
            try:
                time.sleep(10)
                result=measure(app.pid)
                print(result,flush=True)
                assert len(result['processes'])>=3
                idle.append(result)
                (out/'idle.json').write_text(json.dumps(idle,indent=2)+'\n')
            finally:
                app.terminate(); app.wait()
    sys.exit()
def request(method, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    req=urllib.request.Request('http://127.0.0.1:45917'+path,data=body,method=method,headers={'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req,timeout=45) as response: return json.load(response)['value']
    except urllib.error.HTTPError as e:print(e.read());raise
caps={'webkitgtk:browserOptions':{'binary':binary,'args':[str(out/'long.md')]}}
route='/session/'+request('POST','/session',{'capabilities':{'alwaysMatch':caps}})['sessionId']
def js(script,*args): return request('POST',route+'/execute/sync',{'script':script,'args':args})
def wait(script):
    for _ in range(160):
        r=js(script)
        if r:return r
        time.sleep(.15)
    raise RuntimeError(js('return document.body.innerText.slice(0,400)'))
def snap(name): (out/name).write_bytes(base64.b64decode(request('GET',route+'/screenshot')))
try:
    wait('return document.querySelectorAll(".app-outline-item").length >= 10000 && !!document.querySelector(".app-doc-scroll:not(.app-reading-start) .app-prose p")')
    summary={'ua':js('return navigator.userAgent'),'sha256':hashlib.sha256((out/'long.md').read_bytes()).hexdigest(),'body':js('return document.querySelector(".app-prose").innerText.slice(0,120)'),'runs':[]}
    time.sleep(1)
    results={}
    for variant in ['idle','normal','skipReveal','hideOutline','disableAuto','normal']:
        js("""
            const nav=document.querySelector('.app-outline');
            if(!window.prev)window.prev=Element.prototype.scrollIntoView;
            Element.prototype.scrollIntoView=arguments[0]==='skipReveal'?function(){}:window.prev;
            nav.style.display=arguments[0]==='hideOutline'?'none':'';
            for(const el of nav.querySelectorAll('.app-outline-group'))el.style.contentVisibility=arguments[0]==='disableAuto'?'visible':'';
            document.querySelector('.app-doc-scroll').scrollTop=0;""",variant)
        time.sleep(.7)
        for mode in ['wheel','jump'] if variant!='idle' else ['idle']:
            js("""window.result=null;const root=document.querySelector('.app-doc-scroll'), mode=arguments[0],times=[];
            let previous; function move(now){
              if(previous!==undefined)times.push(now-previous);
              if(times.length==60){window.result={times,top:root.scrollTop};return}
              previous=now;
              if(mode==='wheel')root.scrollTop+=48;
              if(mode==='jump')root.scrollTop=(root.scrollHeight-root.clientHeight)*(times.length+1)/60;
              requestAnimationFrame(move);
            }
            requestAnimationFrame(move);""",mode)
            s=wait('return window.result')
            print(variant,mode,round(60000/sum(s['times']),1),sorted(s['times'])[56],s['top'],flush=True)
            results.setdefault(variant,[]).append(s)
    (out/'diagnostic.json').write_text(json.dumps(results)+'\n')
finally:request('DELETE',route)
