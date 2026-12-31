"""Shared WebKitGTK QA driver. Run the probes under a dedicated xvfb-run display."""

import hashlib
import json
import os
import signal
import subprocess
import time
import traceback
import urllib.request
from contextlib import contextmanager
from pathlib import Path


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def members(pid):
    # Children can belong to any thread. iterdir propagates permission errors.
    todo, seen = [pid], set()
    while todo:
        current = todo.pop()
        if current in seen:
            continue
        seen.add(current)
        for task in Path("/proc", str(current), "task").iterdir():
            todo.extend(map(int, (task / "children").read_text().split()))
    return seen


class Driver:
    def __init__(self):
        self.out = Path(os.environ["OUT"]).resolve()
        self.binary = Path(os.environ["BINARY"]).resolve(strict=True)
        self.port = int(os.environ.get("MB_DRIVER_PORT", "46316"))
        self.route = ""
        self.state = dict(
            started=time.time(), binary=sha(self.binary), state="starting"
        )
        self.errors = []
        self.out.mkdir(parents=True, exist_ok=True)
        if any(self.out.iterdir()):
            raise ValueError("Use an empty OUT directory")
        if os.environ.get("MB_ISOLATED_XVFB") != "1":
            raise ValueError("Use a private QA display (MB_ISOLATED_XVFB=1)")

    def record(self, **values):
        self.state.update(values)
        write_json(self.out / "run-state.json", self.state)

    def request(self, method, path, payload=None, timeout=45):
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}" + self.route + path,
            data=None if payload is None else json.dumps(payload).encode(),
            method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return json.load(response)["value"]
        except urllib.error.HTTPError as error:
            raise RuntimeError(path, error.read()[:600]) from error

    def js(self, script, *args):
        return self.request("POST", "/execute/sync", {"script": script, "args": args})

    def wait(self, script, *args):
        end = time.monotonic() + 60
        while time.monotonic() < end:
            result = self.js(script, *args)
            if result:
                return result
            time.sleep(0.1)
        raise TimeoutError(
            script[:160], self.js("return document.body.innerText.slice(0,320)")
        )

    def chord(self, *values):
        events = [("keyDown", k) for k in values] + [
            ("keyUp", k) for k in reversed(values)
        ]
        self.request(
            "POST",
            "/actions",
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

    def snap(self, name):
        # A stalled /screenshot can block the *next* driver command, even if
        # the HTTP client has timed out. Use only this probe's private X server.
        try:
            subprocess.run(
                ["scrot", "--silent", name], cwd=self.out, timeout=4, check=True
            )
            if (self.out / name).stat().st_size < 1024:
                raise RuntimeError("empty screenshot")
        except Exception as error:
            (self.out / (name + ".error.txt")).write_text(repr(error))
            self.errors.append(name)
            self.record(screenshotErrors=self.errors)

    def start(self, args, blank):
        for _ in range(120):
            if self.proc.poll() is not None:
                raise RuntimeError("Driver exited before session creation")
            try:
                if self.request("GET", "/status", timeout=1)["ready"]:
                    break
            except OSError:
                pass
            time.sleep(0.1)
        else:
            raise TimeoutError("WebKitWebDriver startup")
        caps = {"webkitgtk:browserOptions": {"binary": str(self.binary), "args": args}}
        self.route = (
            "/session/"
            + self.request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})[
                "sessionId"
            ]
        )
        if blank:
            self.request("POST", "/url", {"url": "about:blank"})
        self.wait("return document.readyState==='complete'")
        page = self.js(
            """return {url:location.href, ua:navigator.userAgent,
            bridge:!!window.__TAURI_INTERNALS__, assets:[...document.scripts].map(s=>s.src).filter(Boolean)}"""
        )
        self.record(page=page)
        if blank:
            if page["url"] != "about:blank":
                raise ValueError(page)
        elif not (
            page["bridge"]
            and page["url"].rstrip("/") == "tauri://localhost"
            and any("/assets/index-" in url for url in page["assets"])
        ):
            raise ValueError(f"Expected the embedded Tauri app, got {page}")
        roots = [
            pid
            for pid in members(self.proc.pid) - {self.proc.pid}
            if Path("/proc", str(pid), "exe").readlink() == self.binary
        ]
        if len(roots) != 1:
            raise RuntimeError("Ambiguous or missing host", roots)
        self.root = roots[0]
        self.record(rootPid=self.root, state="running")

    @contextmanager
    def session(self, args=(), blank=False):
        def abort(signum, _frame):
            raise InterruptedError(signum)

        previous = signal.signal(signal.SIGTERM, abort)
        self.record()
        self.proc = None
        try:
            env = dict(
                os.environ,
                TAURI_WEBVIEW_AUTOMATION="true",
                WEBKIT_DISABLE_DMABUF_RENDERER="1",
                LIBGL_ALWAYS_SOFTWARE="1",
                GDK_BACKEND="x11",
                LANG="C.UTF-8",
            )
            for key, name in [
                ("CONFIG_HOME", "config"),
                ("DATA_HOME", "data"),
                ("CACHE_HOME", "cache"),
                ("RUNTIME_DIR", "runtime"),
            ]:
                folder = self.out / name
                folder.mkdir(mode=0o700, exist_ok=True)
                env["XDG_" + key] = str(folder)
            with (self.out / "driver.log").open("xb") as log:
                self.proc = subprocess.Popen(
                    [
                        os.getenv("MB_DRIVER", "WebKitWebDriver"),
                        "--host=127.0.0.1",
                        f"--port={self.port}",
                    ],
                    cwd=self.out,
                    env=env,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
            self.start(["--automation"] if blank else args, blank)
            yield self
            if self.errors:
                raise RuntimeError("Missing screenshots", self.errors)
        except BaseException:
            self.record(
                state="failed", error=traceback.format_exc(), failedAt=time.time()
            )
            if self.route:
                self.snap("failed.png")
            raise
        finally:
            cleanup = []
            if self.route:
                try:
                    self.request("DELETE", "", timeout=6)
                except Exception as error:
                    cleanup.append(repr(error))
            if self.proc:
                try:
                    os.killpg(self.proc.pid, signal.SIGTERM)
                    self.proc.wait(timeout=5)
                except ProcessLookupError:
                    self.proc.wait()
                except subprocess.TimeoutExpired:
                    cleanup.append("driver shutdown timeout")
                    os.killpg(self.proc.pid, signal.SIGKILL)
                    self.proc.wait()
            signal.signal(signal.SIGTERM, previous)
            self.record(cleanupErrors=cleanup)
        if cleanup:
            self.record(state="failed")
            raise RuntimeError(cleanup)
        self.record(state="complete", completed=time.time())


@contextmanager
def reading_session():
    """Rebuild the public 10,000-section fixture, never a user-supplied document."""
    d = Driver()
    doc = d.out / "long.md"
    root = Path(__file__).resolve().parents[3]
    with doc.open("xb") as handle:
        subprocess.run(
            [
                "node",
                "--input-type=module",
                "-e",
                "import {makeTenMbDocument} from './tests/perf/corpus.mjs'; process.stdout.write(makeTenMbDocument())",
            ],
            cwd=root,
            stdout=handle,
            check=True,
        )
    digest = sha(doc)
    with d.session([str(doc)]):
        d.wait(
            """return (Number(document.querySelector(".app-outline-list")?.dataset.count) ||
               document.querySelectorAll(".app-outline-item").length) === 10000 &&
               !!document.querySelector(".app-doc-scroll:not(.app-reading-start) .app-prose p")"""
        )
        yield d, dict(
            ua=d.state["page"]["ua"],
            sha256=digest,
            binary=d.state["binary"],
            size=doc.stat().st_size,
        )
        assert sha(doc) == digest
