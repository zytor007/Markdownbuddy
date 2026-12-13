import ctypes, json, os, select, subprocess, time, sys
from pathlib import Path
p=Path("probe.md")
p.write_bytes(Path("long.md").read_bytes())
lib=ctypes.CDLL(None)
fd=lib.inotify_init()
assert lib.inotify_add_watch(fd, bytes(p), 0x20)>=0
app=subprocess.Popen(["/mb1213/target/release/markdownbuddy-desktop",str(p.absolute())])
def measure(label):
    start=time.monotonic()
    opens=[]
    def read_io():
        return int(Path('/proc/%d/io'%app.pid).read_text().splitlines()[0].split()[1])
    r=read_io()
    while time.monotonic()-start<4:
        if select.select([fd],[],[],.1)[0]:
            os.read(fd,1024)
            opens.append(round(time.monotonic()-start,3))
    result[label]={'opens':opens,'rchar_delta':read_io()-r}
try:
    time.sleep(9)
    while select.select([fd],[],[],0)[0]: os.read(fd,1024)
    result={}
    measure('untouched')
    p.read_bytes()
    measure('after_external_read')
    with p.open('a') as doc:doc.write('\n## Updated\n')
    measure('after_external_write')
    print(json.dumps(result,indent=2))
    Path(sys.argv[1]+'.json').write_text(json.dumps(result,indent=2)+'\n')
finally:
    app.terminate()
    app.wait()
    os.close(fd)
