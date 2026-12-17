"""Use a clean XDG profile and a new OUT directory on isolated Linux QA only.
BINARY points to a release executable, MB_DRIVER_PORT defaults to 46316.
Start WebKitWebDriver on the same display with TAURI_WEBVIEW_AUTOMATION=true.
This script creates 108 MiB of generated documents in OUT, never user files.
"""

import base64, hashlib, json, os, subprocess, time, urllib.request
from pathlib import Path

out = Path(os.environ["OUT"])
binary = os.environ["BINARY"]
assert (
    out.is_absolute()
    and out.is_dir()
    and not list(out.glob("样本 *.md"))
    and not (out / "config").exists()
)


def members(pid):
    yield pid
    for f in Path("/proc", str(pid), "task").glob("*/children"):
        try:
            for child in f.read_text().split():
                yield from members(int(child))
        except FileNotFoundError:
            pass


def measure():
    procs = {}
    for d in Path("/proc").glob("[0-9]*"):
        try:
            if (
                str(d.joinpath("exe").readlink()) == binary
                and d.joinpath("cwd").resolve() == out
            ):
                break
        except OSError:
            pass
    else:
        found = [
            p
            for p in Path("/proc").glob("[0-9]*")
            if (p / "exe").resolve() == Path(binary)
        ]
        assert len(found) == 1, found
        d = found[0]
    for p in set(members(int(d.name))):
        try:
            root = Path("/proc", str(p))
            procs[p] = {
                "name": (root / "comm").read_text().strip(),
                **{
                    r.split(":")[0]: int(r.split()[1])
                    for r in (root / "smaps_rollup").read_text().splitlines()
                    if r.startswith(("Pss:", "Rss:"))
                },
            }
        except FileNotFoundError:
            pass
    assert len(procs) >= 3
    return dict(
        processes=procs,
        **{
            k: round(sum(v[k] for v in procs.values()) / 1024, 2)
            for k in ("Pss", "Rss")
        },
    )


def request(method, path, payload=None):
    req = urllib.request.Request(
        "http://127.0.0.1:" + os.environ.get("MB_DRIVER_PORT", "46316") + "" + path,
        data=None if payload is None else json.dumps(payload).encode(),
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as response:
            return json.load(response)["value"]
    except urllib.error.HTTPError as e:
        print(e.read()[:320])
        raise


files = []
for i, sz in enumerate([1, 5, 10, 20] * 3, 1):
    file = out / f"样本 {i}-{sz}.md"
    title = f"# NOTE-{i:02d} 独立测试\n\n".encode()
    block = (f"Content from file {i}. 观测数据与文字处理。".encode() * 16) + b"\n\n"
    n, r = divmod(sz * 2**20 - len(title), len(block))
    file.write_bytes(title + block * n + b"x" * r)
    files.append(str(file))
conf = out / "config/com.markdownbuddy.app/session.json"
conf.parent.mkdir(parents=True, exist_ok=True)
conf.write_text(
    json.dumps(
        {
            "recent": [],
            "view": {
                "lastPath": files[0],
                "tabs": files,
                "language": "en-US",
                "mode": "read",
                "syncDirs": [],
            },
        }
    )
)
route = (
    "/session/"
    + request(
        "POST",
        "/session",
        {
            "capabilities": {
                "alwaysMatch": {
                    "webkitgtk:browserOptions": {"binary": binary, "args": []}
                }
            }
        },
    )["sessionId"]
)


def js(script, *args):
    return request("POST", route + "/execute/sync", {"script": script, "args": args})


def wait(script, *args):
    for _ in range(250):
        if js(script, *args):
            return
        time.sleep(0.15)
    raise RuntimeError(js("return document.body.innerText.slice(0,320)"))


def snap(name):
    (out / name).write_bytes(base64.b64decode(request("GET", route + "/screenshot")))


report = []


def sample(stage):
    time.sleep(2)
    m = measure()
    m.update(
        dom=js("return document.getElementsByTagName('*').length"),
        tabs=js("return document.querySelectorAll('[role=tab]').length"),
    )
    print(stage, m["Pss"], m["Rss"], flush=True)
    report.append(dict(stage=stage, elapsed=round(time.monotonic() - start, 1), **m))
    (out / "native-memory.json").write_text(json.dumps(report, indent=2))


def click(i):
    js('document.querySelectorAll("[role=tab]")[arguments[0]].click()', i)
    wait(
        'return document.querySelector(".app-doc-scroll")?.innerText.includes(arguments[0])',
        f"NOTE-{i + 1:02d}",
    )


start = time.monotonic()
try:
    wait(
        'return document.querySelectorAll("[role=tab]").length===12 && !!document.querySelector(".app-doc-scroll")'
    )
    sample("start")
    for i in range(12):
        click(i)
        if i in (3, 7, 11):
            sample("loaded-" + str(i + 1))
            snap("tabs-" + str(i + 1) + ".png")
    for i in [0, 3, 8, 11]:
        click(i)
        for mode in [1, 2, 0]:
            js(
                'document.querySelectorAll(".app-mode-switch button")[arguments[0]].click()',
                mode,
            )
            wait(
                "return document.querySelector(arguments[0])?.innerText.includes(arguments[1])",
                ".cm-content" if mode else ".app-doc-scroll",
                f"NOTE-{i + 1:02d}",
            )
    sample("revisited")
    click(0)
    for n in range(11, 0, -1):
        js('document.querySelectorAll(".app-tab-close")[arguments[0]].click()', n)
        wait(
            'return document.querySelectorAll("[role=tab]").length===arguments[0]',
            n if n > 1 else 0,
        )
    sample("only-first")
    time.sleep(60)
    sample("only-first-60s")
    snap("remaining.png")

    def home():
        js('document.querySelector(".workspace-close-file").click()')
        wait(
            'return !!document.querySelector(".start-page .app-recent-open") && !document.querySelector(".cm-content")'
        )

    home()
    sample("home")
    for cycle in range(1, int(os.getenv("MB_REOPEN", "24")) + 1):
        name = js("""const open = [...document.querySelectorAll('.app-recent-open')].find(el => el.querySelector('strong')?.textContent.endsWith('-1.md'));
            const name = open.querySelector('strong').textContent;
            open.click(); return name;""")
        number = int(name.split()[1].split("-")[0])
        marker = f"NOTE-{number:02d}"
        if cycle == 1:
            print("Reopening", name, marker, flush=True)
        wait(
            'return document.querySelector(".app-doc-scroll")?.innerText.includes(arguments[0])',
            marker,
        )
        js('document.querySelectorAll(".app-mode-switch button")[2].click()')
        wait(
            'return document.querySelector(".cm-content")?.innerText.includes(arguments[0])',
            marker,
        )
        js('document.querySelector(".cm-content").focus()')

        def keys(*events):
            request(
                "POST",
                route + "/actions",
                {
                    "actions": [
                        {
                            "type": "key",
                            "id": "kbd",
                            "actions": [
                                {"type": kind, "value": key} for kind, key in events
                            ],
                        }
                    ]
                },
            )

        keys(("keyDown", "x"), ("keyUp", "x"))
        wait('return document.querySelector(".cm-content")?.innerText.includes("x")')
        keys(
            ("keyDown", "\ue009"), ("keyDown", "z"), ("keyUp", "z"), ("keyUp", "\ue009")
        )
        wait(
            'return document.querySelector(".cm-content")?.innerText.includes(arguments[0]) && !document.querySelector(".cm-content").innerText.includes("x")',
            marker,
        )
        js('document.querySelectorAll(".app-mode-switch button")[0].click()')
        wait('return !!document.querySelector(".app-doc-scroll")')
        home()
        if cycle % 4 == 0:
            sample("reopened-" + str(cycle))
        time.sleep(2)
    time.sleep(60)
    sample("home-60s")
    snap("home.png")
except Exception:
    snap("failed.png")
    print(js("return document.body.innerText.slice(0,350)"))
    raise
finally:
    request("DELETE", route)
