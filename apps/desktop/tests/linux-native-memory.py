"""Use a clean XDG profile and a new OUT directory on isolated Linux QA only.
BINARY points to a release executable, MB_DRIVER_PORT defaults to 46316.
Start WebKitWebDriver on the same display with TAURI_WEBVIEW_AUTOMATION=true.
This script creates 108 MiB of generated documents in OUT, never user files.
"""

import base64, hashlib, json, os, time, urllib.request
from pathlib import Path

out = Path(os.environ["OUT"])
binary = os.environ["BINARY"]
assert (
    out.is_absolute()
    and out.is_dir()
    and not list(out.glob("样本 *.md"))
    and Path(os.environ["XDG_CONFIG_HOME"]) == out / "config"
    and not (out / "config/com.markdownbuddy.app/session.json").exists()
)


def members(pid):
    yield pid
    for f in Path("/proc", str(pid), "task").glob("*/children"):
        try:
            children = f.read_text().split()
        except (FileNotFoundError, PermissionError):
            continue
        for child in children:
            yield from members(int(child))


def read_rollup(root):
    """Read the fields available on Ubuntu 22.04 without assuming every kernel field."""
    fields = (
        "Pss",
        "Pss_Dirty",
        "Pss_Anon",
        "Pss_File",
        "Pss_Shmem",
        "Rss",
        "Private_Clean",
        "Private_Dirty",
        "Shared_Clean",
        "Shared_Dirty",
        "Anonymous",
        "AnonHugePages",
        "Shmem",
        "Swap",
        "SwapPss",
    )
    try:
        lines = (root / "smaps_rollup").read_text().splitlines()
    except (FileNotFoundError, PermissionError):
        return {}
    values = {}
    for line in lines:
        name, _, rest = line.partition(":")
        if name in fields:
            parts = rest.split()
            if parts and parts[0].isdigit():
                values[name] = int(parts[0])
    return values


def mapping_breakdown(root):
    """Group smaps by backing object to expose native cache and heap sources."""
    try:
        lines = (root / "smaps").read_text().splitlines()
    except (FileNotFoundError, PermissionError):
        return {}
    current = None
    groups = {}
    for line in lines:
        if line and line[0] not in " \t" and "-" in line.split()[0]:
            parts = line.split(maxsplit=5)
            current = parts[5] if len(parts) == 6 else "[anonymous]"
            groups.setdefault(current, {"Pss": 0, "Private_Dirty": 0, "Anonymous": 0, "Rss": 0})
            continue
        if current is None:
            continue
        name, _, rest = line.partition(":")
        if name not in ("Pss", "Private_Dirty", "Anonymous", "Rss"):
            continue
        parts = rest.split()
        if parts and parts[0].isdigit():
            groups[current][name] += int(parts[0])
    return dict(sorted(groups.items(), key=lambda item: item[1]["Pss"], reverse=True)[:24])


def measure():
    procs = {}
    root_pid = None
    for d in Path("/proc").glob("[0-9]*"):
        try:
            exe = str(d.joinpath("exe").readlink())
            cwd = d.joinpath("cwd").resolve()
        except (FileNotFoundError, PermissionError, OSError):
            continue
        if exe == binary and cwd == out:
            root_pid = int(d.name)
            break
    if root_pid is None:
        found = []
        for p in Path("/proc").glob("[0-9]*"):
            try:
                if str((p / "exe").readlink()) == binary:
                    found.append(p)
            except (FileNotFoundError, PermissionError, OSError):
                continue
        assert len(found) == 1, found
        root_pid = int(found[0].name)
    for p in set(members(root_pid)):
        try:
            root = Path("/proc", str(p))
            rollup = read_rollup(root)
            if not rollup:
                continue
            procs[p] = {
                "pid": p,
                "name": (root / "comm").read_text().strip(),
                "cmdline": (root / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace").strip(),
                **rollup,
            }
            if os.environ.get("MB_MEMORY_DETAIL") == "1":
                procs[p]["mappings"] = mapping_breakdown(root)
        except (FileNotFoundError, PermissionError, OSError):
            pass
    names = [row["name"] for row in procs.values()]
    assert any(n.startswith("WebKitWeb") for n in names), names
    assert any(n.startswith("WebKitNetwork") for n in names), names
    return dict(
        rootPid=root_pid,
        processes=procs,
        **{
            k: round(sum(v.get(k, 0) for v in procs.values()) / 1024, 2)
            for k in ("Pss", "Rss", "Private_Dirty", "Private_Clean", "Shared_Clean", "Anonymous", "AnonHugePages", "SwapPss")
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

def hashes():
    return {Path(path).name: hashlib.sha256(Path(path).read_bytes()).hexdigest() for path in files}


before = hashes()
(out / "before.json").write_text(json.dumps(before))
conf = out / "config/com.markdownbuddy.app/session.json"
conf.parent.mkdir(parents=True, exist_ok=True)
conf.write_text(
    json.dumps(
        {
            "recent": [
                {"path": path, "fileName": Path(path).name, "openedAt": i}
                for i, path in enumerate(files)
            ],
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
print("webdriver-session", route.rsplit("/", 1)[-1], flush=True)


def js(script, *args):
    return request("POST", route + "/execute/sync", {"script": script, "args": args})


def wait(script, *args):
    for _ in range(250):
        if js(script, *args):
            return
        time.sleep(0.15)
    raise RuntimeError(js("return document.body.innerText.slice(0,320)"))


def snap(name):
    try:
        (out / name).write_bytes(base64.b64decode(request("GET", route + "/screenshot")))
    except Exception as error:
        # Preserve the first failure even when WebKit has stopped answering
        # screenshot requests. A diagnostic request must never replace the
        # actual stage and process sample with a secondary timeout.
        (out / (name + ".error.txt")).write_text(repr(error))


report = []


def sample(stage, settle=2):
    time.sleep(settle)
    m = measure()
    m.update(
        dom=js("return document.getElementsByTagName('*').length"),
        editors=js("return document.querySelectorAll('.cm-editor').length"),
        draftWrites=js("return window.draftWrites"),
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
    js("""
        window.draftWrites = {units: 0, puts: 0};
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(value, ...args) {
            if (this.name === 'drafts') {
                window.draftWrites.units += value.text?.length ?? 0;
                window.draftWrites.puts++;
            }
            return put.call(this, value, ...args);
        };
    """)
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
        # Queue the click so WebDriver returns before React opens a possible
        # close dialog. A synchronous click can leave the HTTP request waiting
        # behind a modal transition and hide the first failure.
        queued = js("""
            const button = document.querySelector('.workspace-close-file');
            if (!button) return {button: false};
            setTimeout(() => button.click(), 0);
            return {button: true, dirty: document.querySelector('[data-tone="warning"]')?.textContent ?? null};
        """)
        print("home-request", queued, flush=True)
        for _ in range(250):
            state = js("""
                return {
                  home: !!document.querySelector('.start-page .app-recent-open') && !document.querySelector('.cm-content'),
                  dialog: document.querySelector('dialog[open]')?.outerHTML.slice(0, 600) ?? null,
                  body: document.body.innerText.slice(0, 360),
                };
            """)
            if state.get("home"):
                return
            if state.get("dialog"):
                (out / "home-dialog.json").write_text(json.dumps(state, ensure_ascii=False, indent=2))
                raise RuntimeError("close dialog blocked home: " + state["dialog"])
            time.sleep(0.15)
        state = js("return {body: document.body.innerText.slice(0, 360), html: document.documentElement.outerHTML.slice(0, 1200)}")
        (out / "home-timeout.json").write_text(json.dumps(state, ensure_ascii=False, indent=2))
        raise RuntimeError("home transition timed out")

    home()
    sample("home")
    for cycle in range(1, int(os.getenv("MB_REOPEN", "24")) + 1):
        number = (cycle - 1) % len(files) + 1
        marker = f"NOTE-{number:02d}"
        js("""const open = [...document.querySelectorAll('.app-recent-open')]
            .find(el => el.title === arguments[0]);
            open.click();""", files[number - 1])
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

        def chord(*values):
            keys(*[("keyDown", k) for k in values], *[("keyUp", k) for k in reversed(values)])

        ctrl, shift = "\ue009", "\ue008"
        chord(ctrl, "\ue011")  # Home
        chord(shift, "\ue014")  # Right
        wait("return getSelection().toString() === '#'")
        for action, prefix in [
            (("x",), "x"), ((ctrl, "z"), "#"),
            ((ctrl, shift, "z"), "x"), ((ctrl, "z"), "#"),
        ]:
            chord(*action)
            wait(
                'return document.querySelector(".cm-line")?.textContent.startsWith(arguments[0])',
                prefix + " " + marker,
            )
        path = Path(files[number - 1])
        assert hashlib.sha256(path.read_bytes()).hexdigest() == before[path.name]
        js('document.querySelectorAll(".app-mode-switch button")[0].click()')
        wait('return !!document.querySelector(".app-doc-scroll")')
        home()
        if cycle % 4 == 0:
            sample("reopened-" + str(cycle))
        time.sleep(2)
    closed = time.monotonic()
    sample("home-immediate", 0)
    for delay in (60, 300):
        time.sleep(max(0, closed + delay - time.monotonic()))
        sample(f"home-{delay}s", 0)
    after = hashes()
    (out / "after.json").write_text(json.dumps(after))
    assert before == after
    assert not report[-1]["editors"]
    snap("home.png")
except Exception:
    snap("failed.png")
    print(js("return document.body.innerText.slice(0,350)"))
    raise
finally:
    request("DELETE", route)
