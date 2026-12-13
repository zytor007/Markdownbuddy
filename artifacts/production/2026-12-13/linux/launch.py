"""Measure cold native launches to first paragraph in DOM and full outline."""
import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

binary = '/mb1213/target/release/markdownbuddy-desktop'
document = Path('long.md').absolute()
results = []

def request(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url + path, method=method, data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=45) as response:
        return json.load(response)['value']

for run in range(5):
    with tempfile.TemporaryDirectory() as profile, socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
        sock.close()
        url = f'http://127.0.0.1:{port}'
        env = dict(os.environ, XDG_CONFIG_HOME=profile+'/config', XDG_CACHE_HOME=profile+'/cache', XDG_DATA_HOME=profile+'/data')
        driver = subprocess.Popen(['WebKitWebDriver', f'--port={port}'], env=env)
        try:
            for _ in range(100):
                try:
                    if request('GET', '/status')['ready']:
                        break
                except OSError:
                    pass
                time.sleep(0.05)
            caps = {'webkitgtk:browserOptions':{'binary':binary, 'args':[str(document)]}}
            start = time.monotonic()
            prefix = '/session/' + request('POST', '/session', {'capabilities':{'alwaysMatch':caps}})['sessionId']
            try:
                row = {'run':run+1}
                while time.monotonic() - start < 45:
                    result = request('POST', prefix+'/execute/sync', {'args':[], 'script':"""
                        const para = document.querySelector('.app-prose p');
                        const ready = document.querySelector('.app-doc-scroll:not(.app-reading-start) .app-prose p');
                        return [!!para && para.getBoundingClientRect().height>0, !!ready, document.querySelectorAll('.app-outline-item').length];
                    """})
                    elapsed = round((time.monotonic()-start)*1000,1)
                    if result[0]:
                        row.setdefault('paragraph_dom_ms',elapsed)
                    if result[1] and result[2] == 10000:
                        row.update(ready_ms=elapsed, headings=result[2])
                        break
                    time.sleep(0.025)
                assert row['ready_ms'] >= row['paragraph_dom_ms']
                results.append(row)
                print(row, flush=True)
                Path('launch.json').write_text(json.dumps(results,indent=2)+'\n')
            finally:
                request('DELETE',prefix)
        finally:
            driver.terminate()
            driver.wait()
