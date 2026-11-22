"""Check the installed Linux editor on its first activation and after mode switches."""

import argparse
import base64
import hashlib
import json
import subprocess
import time
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path)
parser.add_argument("--distant", action="store_true")
parser.add_argument("--anchors", action="store_true", help="exercise colliding heading slugs across viewports")
options = parser.parse_args()
out = options.output.resolve()
out.mkdir(parents=True, exist_ok=True)
file = out / "table.md"
prefix = "# First editor\n\n"
anchors = [("Plan", "plan"), ("Plan-1", "plan-1"), ("Plan", "plan-2"), ("Plan-2", "plan-2-1")]
if options.anchors:
    for index, (title, _) in enumerate(anchors):
        prefix += f"## {title}\n\nDestination {index}\n\n" + "Spacer paragraph.\n\n" * 50
if options.distant:
    prefix += "| A | B |\n|---|---|\n| first | OTHER |\n\n"
    prefix += "".join(
        f"## Heading {i}\n\nParagraph {i} " + "around the table " * 8 + "\n\n"
        for i in range(70)
    )
prefix += "## Last table\n\n"
original = prefix + "| A | B |\n|---|---|\n| last | NEEDLE |\n"
file.write_text(original)


def request(method, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:4444" + path,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=40) as response:
        return json.load(response)["value"]


caps = {
    "webkitgtk:browserOptions": {
        "binary": "/usr/bin/markdownbuddy-desktop",
        "args": [str(file)],
    }
}
route = (
    "/session/"
    + request("POST", "/session", {"capabilities": {"alwaysMatch": caps}})["sessionId"]
)


def js(script, *args):
    return request("POST", route + "/execute/sync", {"script": script, "args": args})


def wait(check, description):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.045)
    raise AssertionError(description)


def click_mode(label):
    js(
        "Array.from(document.querySelectorAll('header button')).find(b => b.textContent.trim() === arguments[0]).click()",
        label,
    )


def key(*keys):
    subprocess.run(["xdotool", "key", "--clearmodifiers", *keys], check=True)


def shot(name):
    (out / name).write_bytes(base64.b64decode(request("GET", route + "/screenshot")))


def selected():
    return js("return window.getSelection().toString()")


record = {}
try:
    wait(
        lambda: js("return !!document.querySelector('.app-prose h1')"),
        "Reading body did not open",
    )
    assert js("return document.querySelectorAll('.cm-editor').length") == 0
    win = subprocess.check_output(
        ["xdotool", "search", "--onlyvisible", "--name", "^MarkdownBuddy$"], text=True
    ).splitlines()[-1]
    subprocess.run(["xdotool", "windowactivate", "--sync", win], check=True)
    key("ctrl+shift+r")
    wait(
        lambda: js(
            "return document.body.innerText.includes('Annotations are inserted in edit mode')"
        ),
        "Missing read-mode annotation feedback",
    )
    assert js("return document.querySelectorAll('.cm-editor').length") == 0
    shot("read-annotation.png")
    record["read_annotation_without_editor"] = True
    if options.anchors:
        record["outline_targets"] = []
        for index in [3, 0, 2, 1]:
            title, expected_id = anchors[index]
            button = js("return document.querySelectorAll('.app-outline-item')[arguments[0]]", index + 1)
            key_id = button["element-6066-11e4-a52e-4f735466cecf"]
            request("POST", route + "/element/" + key_id + "/click", {})
            def at_target():
                return js("""
                    const heading = document.getElementById(arguments[0]);
                    const frame = document.querySelector('.app-doc-scroll').getBoundingClientRect();
                    const bounds = heading?.getBoundingClientRect();
                    return bounds && bounds.top >= frame.top - 1 && bounds.top < frame.top + 90
                        && heading.textContent === arguments[1]
                        && heading.nextElementSibling?.textContent === arguments[2]
                        && document.querySelectorAll('.app-outline-item')[arguments[3]]
                            .getAttribute('aria-current') === 'location';
                """, expected_id, title, f"Destination {index}", index + 1)
            wait(at_target, f"Outline button {index + 1} did not reveal {expected_id}")
            record["outline_targets"].append({"label": title, "id": expected_id, "text": f"Destination {index}"})
        shot("outline-target.png")
    if options.distant:
        js(
            "Array.from(document.querySelectorAll('.app-outline-item')).find(b => b.textContent === 'Last table').click()"
        )
    wait(
        lambda: js(
            "return Array.from(document.querySelectorAll('.app-prose td')).some(c=>c.textContent.trim()==='NEEDLE')"
        ),
        "Table not mounted",
    )
    js(
        "Array.from(document.querySelectorAll('.app-prose td')).find(c=>c.textContent.trim()==='NEEDLE').click()"
    )
    click_mode("Source")
    wait(
        lambda: js("return document.activeElement?.classList.contains('cm-content')"),
        "First editor did not receive focus",
    )
    record["selected_on_first_edit"] = selected()
    assert record["selected_on_first_edit"] == "NEEDLE", record
    js("window.firstEditor = document.querySelector('.cm-editor')")
    shot("table-selection.png")
    assert file.read_text() == original
    subprocess.run(["xdotool", "type", "--clearmodifiers", "REPLACED"], check=True)
    wait(
        lambda: js(
            "return document.querySelector('.cm-content').innerText.includes('REPLACED')"
        ),
        "First input did not replace the chosen cell",
    )
    click_mode("Read")
    wait(
        lambda: js("return document.querySelector('.app')?.dataset.mode==='read'"),
        "Read mode failed",
    )
    assert js(
        "return document.querySelector('.cm-editor') === window.firstEditor && !window.firstEditor.getClientRects().length"
    )
    click_mode("Edit")
    wait(
        lambda: js("return document.activeElement?.classList.contains('cm-content')"),
        "Edit mode failed",
    )
    assert js(
        "return document.querySelectorAll('.cm-editor').length===1 && document.querySelector('.cm-editor')===window.firstEditor"
    )
    key("ctrl+z")
    wait(
        lambda: js(
            "return document.querySelector('.cm-content').innerText.includes('NEEDLE')"
        ),
        "Undo failed",
    )
    key("ctrl+shift+z")
    wait(
        lambda: js(
            "return document.querySelector('.cm-content').innerText.includes('REPLACED')"
        ),
        "Redo failed",
    )
    assert file.read_text() == original
    key("ctrl+s")
    wait(
        lambda: file.read_text() == original.replace("NEEDLE", "REPLACED"),
        "Saved bytes differ",
    )
    record.update(
        editor_count=1,
        undo_redo_after_mode_switch=True,
        explicit_save=True,
        saved_sha256=hashlib.sha256(file.read_bytes()).hexdigest(),
    )
finally:
    (out / "result.json").write_text(json.dumps(record, indent=2) + "\n")
    print(json.dumps(record), flush=True)
    request("DELETE", route)
