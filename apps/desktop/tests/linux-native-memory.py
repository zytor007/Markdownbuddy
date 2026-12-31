"""Linux QA only. Supply an empty OUT, BINARY and MB_DRIVER under private Xvfb.
Default mixed workload creates 108 MiB of fixtures, runs >=216 cycles for
>=1800 seconds, then measures another 300 seconds on the welcome page.
Other MB_SCENARIO values: blank (system MiniBrowser), welcome, read, source,
undo, persist. Each uses its own process and profile, never restarted in a run.
"""

import json
import os
import re
import time
from pathlib import Path

from linux_webkit import Driver, members, sha, write_json

FIELDS = (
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
    "LazyFree",
    "Shmem",
    "Swap",
    "SwapPss",
)
REQUIRED = {"Pss", "Rss", "Anonymous", "Private_Dirty"}
HEADER = re.compile(r"^[0-9a-f]+-[0-9a-f]+ ")
READ = ".app-doc-scroll:not(.app-reading-start)"


def rollup(root):
    values = {}
    for line in (root / "smaps_rollup").read_text().splitlines():
        name, _, rest = line.partition(":")
        if name in FIELDS:
            values[name] = int(rest.split()[0])
    if not REQUIRED.issubset(values) or not values["Pss"]:
        raise RuntimeError(f"Missing accounting for {root}: {values}")
    return values


def breakdown(root):
    groups, anonymous = {}, []
    with (root / "smaps").open() as maps:
        for line in maps:
            if HEADER.match(line):
                parts = line.strip().split(maxsplit=5)
                name = Path(parts[5]).name if len(parts) == 6 else "[anonymous]"
                group = groups.setdefault(
                    name, dict(Pss=0, Anonymous=0, Private_Dirty=0, Rss=0)
                )
                region = {}
                if name == "[anonymous]":
                    anonymous.append(region)
                continue
            field, _, rest = line.partition(":")
            if field in group or field in ("Size", "LazyFree"):
                region[field] = int(rest.split()[0])
                if field in group:
                    group[field] += region[field]
    top = sorted(groups.items(), key=lambda pair: pair[1]["Pss"], reverse=True)
    large = sorted(
        (v for v in anonymous if v["Anonymous"] >= 1024), key=lambda v: -v["Anonymous"]
    )
    return dict(
        mappings=dict(top[:24]),
        largeAnonKiB=[[r["Size"], r["Anonymous"], r.get("LazyFree", 0)] for r in large],
        anonymousRegions=len(anonymous),
    )


def measure(pid):
    expected = members(pid)
    rows = {}
    for child in sorted(expected):
        root = Path("/proc", str(child))
        rows[child] = dict(
            pid=child,
            name=(root / "comm").read_text().strip(),
            **rollup(root),
            **breakdown(root),
        )
    names = [p["name"] for p in rows.values() if p["pid"] != pid]
    if (
        pid not in rows
        or members(pid) != expected
        or not all(
            any(n.startswith(prefix) for n in names)
            for prefix in ("WebKitWeb", "WebKitNetwork")
        )
    ):
        raise RuntimeError(f"Unstable or incomplete process tree: {pid}, {names}")
    return dict(
        rootPid=pid,
        processes=rows,
        sampledPids=sorted(rows),
        complete=True,
        **{
            k: round(sum(row[k] for row in rows.values()) / 1024, 2)
            for k in FIELDS
            if all(k in row for row in rows.values())
        },
    )


def fixtures(out, mixed):
    files = []
    for i, sz in enumerate([1, 5, 10, 20] * 3, 1):
        path = out / f"样本 {i}-{sz}.md"
        title = f"# NOTE-{i:02d} 独立测试\n\n".encode()
        block = f"Content from file {i}. 观测数据与文字处理。".encode() * 16 + b"\n\n"
        n, r = divmod(sz * 2**20 - len(title), len(block))
        path.write_bytes(title + block * n + b"x" * r)
        files.append(str(path))
    config = out / "config/com.markdownbuddy.app/session.json"
    config.parent.mkdir(parents=True)
    write_json(
        config,
        dict(
            recent=[
                dict(path=p, fileName=Path(p).name, openedAt=i)
                for i, p in enumerate(files)
            ],
            view=dict(
                lastPath=files[0] if mixed else None,
                tabs=files if mixed else [],
                language="en-US",
                mode="read",
                syncDirs=[],
            ),
        ),
    )
    return files


# Record metadata only. Do not retain the value, transaction, or editor.
COUNT = """
window.draftWrites = {units:0, puts:0, fullPuts:0, tailPuts:0, editUnits:0,
    committed:0, aborted:0, deletes:0, fullCommitted:0, tailCommitted:0};
const w = window.draftWrites, put = IDBObjectStore.prototype.put, del = IDBObjectStore.prototype.delete;
IDBObjectStore.prototype.delete = function(...args) {
    if (this.name === 'drafts') w.deletes++;
    return del.apply(this, args);
};
IDBObjectStore.prototype.put = function(value, ...args) {
    if (this.name === 'drafts') {
        const tail = Array.isArray(value.steps);
        w.units += value.text?.length ?? 0;
        w.puts++;
        if (tail) {
            w.tailPuts++;
            for (const step of value.steps) for (const e of step.edits) w.editUnits += e[2].length;
        } else w.fullPuts++;
        this.transaction.addEventListener('complete', () => {
            w.committed++; if(tail) w.tailCommitted++; else w.fullCommitted++;
        }, {once:true});
        this.transaction.addEventListener('abort', () => w.aborted++, {once:true});
    }
    return put.call(this, value, ...args);
};
"""
DOM = """
const tabs = document.querySelectorAll('[role=tab]').length;
return {dom:document.getElementsByTagName('*').length, editors:document.querySelectorAll('.cm-editor').length,
        draftWrites:window.draftWrites, tabButtons:tabs, tabs:tabs || Number(!!document.querySelector('.workspace-close-file')),
        home:!!document.querySelector('.start-page'), fonts:document.fonts.size,
        resources:performance.getEntriesByType('resource').map(e=>e.name.split('/').pop()).filter(s=>/\.js$/.test(s))};
"""


def exercise(d, scenario):
    out, js, wait = d.out, d.js, d.wait
    start = time.monotonic()
    report = []
    identities = None

    def sample(stage, settle=0):
        nonlocal identities
        d.record(sampling=stage)
        time.sleep(settle)
        retries = []
        for attempt in range(3):
            try:
                row = measure(d.root)
                break
            except (OSError, RuntimeError, ValueError) as error:
                retries.append(repr(error))
                d.record(samplingErrors=retries)
                if attempt == 2 or isinstance(error, PermissionError):
                    raise
                time.sleep(0.1)
        row.update(
            stage=stage, elapsed=round(time.monotonic() - start, 3), retries=retries
        )
        report.append(row)
        write_json(out / "native-memory.json", report)
        current = {
            p["pid"]
            for p in row["processes"].values()
            if p["name"].startswith(("WebKitWeb", "WebKitNetwork"))
        }
        if identities is not None and current != identities:
            raise RuntimeError("WebKit PID changed", identities, current)
        identities = current
        row.update(js(DOM))
        write_json(out / "native-memory.json", report)
        d.record(stage=stage, elapsed=row["elapsed"], stages=len(report))
        print(stage, row["elapsed"], row["Pss"], row["draftWrites"], flush=True)
        if row["draftWrites"]["aborted"]:
            raise RuntimeError("IndexedDB abort")
        return row

    def home():
        js(
            """const b=document.querySelector('.workspace-close-file'); setTimeout(()=>b.click(),0)"""
        )
        state = wait(
            """return document.querySelector('dialog[open]') ? 'dialog' :
            !!document.querySelector('.start-page .app-recent-open') && !document.querySelector('.cm-content')"""
        )
        if state == "dialog":
            raise RuntimeError("Unexpected close dialog")

    def wait_read(i):
        wait(
            "return document.querySelector(arguments[0])?.innerText.includes(arguments[1])",
            READ,
            f"NOTE-{i+1:02d}",
        )

    def click(i):
        js('document.querySelectorAll("[role=tab]")[arguments[0]].click()', i)
        wait_read(i)

    def mode(n, i):
        js(
            'document.querySelectorAll(".app-mode-switch button")[arguments[0]].click()',
            n,
        )
        if n:
            wait(
                'return document.querySelector(".cm-content")?.innerText.includes(arguments[0])',
                f"NOTE-{i+1:02d}",
            )
        else:
            wait_read(i)

    def cycle(i):
        path = Path(files[i])
        js(
            """[...document.querySelectorAll('.app-recent-open')].find(e => e.title===arguments[0]).click()""",
            files[i],
        )
        wait_read(i)
        if scenario != "read":
            mode(2, i)
            if scenario != "source":
                js('document.querySelector(".cm-content").focus()')
                ctrl, shift = "\ue009", "\ue008"
                d.chord(ctrl, "\ue011")
                d.chord(shift, "\ue014")
                wait("return getSelection().toString()==='#'")
                for action, prefix in [
                    (("x",), "x"),
                    ((ctrl, "z"), "#"),
                    ((ctrl, shift, "z"), "x"),
                    ((ctrl, "z"), "#"),
                ]:
                    full = (
                        js("return draftWrites.fullCommitted")
                        if scenario == "persist"
                        else 0
                    )
                    d.chord(*action)
                    wait(
                        'return document.querySelector(".cm-line")?.textContent.startsWith(arguments[0])',
                        f"{prefix} NOTE-{i+1:02d}",
                    )
                    if scenario == "persist" and prefix == "x":
                        wait("return draftWrites.fullCommitted>arguments[0]", full)
                        assert sha(path) == before[path.name]
            mode(0, i)
        assert sha(path) == before[path.name]
        home()

    js(COUNT)
    if scenario in ("blank", "welcome"):
        if scenario == "welcome":
            wait("return !!document.querySelector('.start-page')")
        first = time.monotonic()
        for delay in [0, 10, 60]:
            sample(f"{scenario}-{delay}s", max(0, first + delay - time.monotonic()))
        d.snap(scenario + ".png")
        return

    mixed = scenario == "mixed"
    if mixed:
        wait('return document.querySelectorAll("[role=tab]").length===12')
        wait_read(0)
        sample("start", 2)
        for i in range(12):
            click(i)
            if i in (3, 7, 11):
                sample(f"loaded-{i+1}", 2)
                d.snap(f"tabs-{i+1}.png")
        for i in (0, 3, 8, 11):
            click(i)
            for n in (1, 2, 0):
                mode(n, i)
        sample("revisited", 2)
        click(0)
        for n in range(11, 0, -1):
            js('document.querySelectorAll(".app-tab-close")[arguments[0]].click()', n)
            wait(
                'return document.querySelectorAll("[role=tab]").length===arguments[0]',
                n if n > 1 else 0,
            )
        wait_read(0)
        assert sample("only-first", 2)["tabs"] == 1
        sample("only-first-60s", 60)
        d.snap("remaining.png")
        home()
    wait("return !!document.querySelector('.start-page .app-recent-open')")
    sample("home", 2)
    count = int(os.environ.get("MB_REOPEN", 216 if mixed else 12))
    duration = float(os.environ.get("MB_ACTIVE_SECONDS", 1800 if mixed else 0))
    active = time.monotonic()
    done = 0
    while done < count or time.monotonic() - active < duration:
        i = done % 12
        d.record(cycle=done + 1)
        # Spread real operations over the test period. Do not extend the last
        # home idle or count the 12-tab setup towards the active duration.
        if duration and count > 1:
            time.sleep(
                max(0, active + duration * done / (count - 1) - time.monotonic())
            )
        cycle(i)
        done += 1
        closed = time.monotonic()
        d.record(reopens=done, mixedSeconds=round(closed - active, 3))
        print("checked", done, i + 1, round(closed - active, 3))
        if done % 4 == 0:
            sample(f"reopened-{done}", 0 if done >= count else 2)
        if done < count and not duration:
            time.sleep(2)
    sample("home-immediate")
    for delay in ([60, 300] if mixed else [60]):
        last = sample(f"home-{delay}s", max(0, closed + delay - time.monotonic()))
        assert last["home"] and last["editors"] == last["tabs"] == 0
    after = {Path(f).name: sha(Path(f)) for f in files}
    write_json(out / "after.json", after)
    assert before == after
    d.snap("home.png")


if __name__ == "__main__":
    scenario = os.getenv("MB_SCENARIO", "mixed")
    assert scenario in (
        "blank",
        "welcome",
        "mixed",
        "read",
        "source",
        "undo",
        "persist",
    )
    d = Driver()
    d.record(scenario=scenario)
    if scenario not in ("blank", "welcome"):
        files = fixtures(d.out, scenario == "mixed")
        before = {Path(f).name: sha(Path(f)) for f in files}
        write_json(d.out / "before.json", before)
    with d.session(blank=scenario == "blank"):
        exercise(d, scenario)
