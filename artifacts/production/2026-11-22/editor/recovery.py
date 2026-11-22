"""Exercise crash recovery in an isolated Linux desktop session and a new profile.

Run as an ordinary user under xvfb-run and dbus-run-session. Pass a new output
folder and, optionally, the installed MarkdownBuddy executable.
"""
import argparse
import hashlib
import os
from pathlib import Path
import signal
import subprocess
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', type=Path)
parser.add_argument('--binary', default='/usr/bin/markdownbuddy-desktop')
options = parser.parse_args()
root = options.output.resolve()
root.mkdir()
for key, directory in [('XDG_CONFIG_HOME', 'config'), ('XDG_DATA_HOME', 'data'),
                       ('XDG_CACHE_HOME', 'cache'), ('XDG_RUNTIME_DIR', 'runtime')]:
    folder = root / directory
    folder.mkdir(mode=0o700)
    os.environ[key] = str(folder)
os.environ['LANG'] = 'C.UTF-8'

import gi
import pyatspi as ax
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk


def visible(element):
    if element.getState().contains(ax.STATE_SHOWING):
        yield element
    for child in element:
        if child is not None:
            yield from visible(child)


def text():
    labels = []
    for element in visible(ax.Registry.getDesktop(0)):
        labels.append(element.name or '')
        try:
            labels.append(element.queryText().getText(0, -1))
        except (NotImplementedError, RuntimeError):
            pass
    return '\n'.join(labels)


def wait_for(check):
    end = time.monotonic() + 30
    while time.monotonic() < end:
        try:
            if check():
                return
        except RuntimeError:  # AT-SPI can be between process generations.
            pass
        time.sleep(.1)
    raise AssertionError(text()[-900:])


def click(name):
    def activate():
        for element in visible(ax.Registry.getDesktop(0)):
            if element.name == name and 'button' in element.getRoleName():
                return element.queryAction().doAction(0)
        return False
    wait_for(activate)


def key(name):
    subprocess.run(['xdotool', 'key', name], check=True)


def screenshot(name):
    window = Gdk.get_default_root_window()
    pixbuf = Gdk.pixbuf_get_from_window(window, 0, 0, window.get_width(), window.get_height())
    pixbuf.savev(str(root / name), 'png', [], [])


def edit(marker):
    click('Read')
    time.sleep(.15)
    click('Source')
    time.sleep(.3)
    key('ctrl+End')
    subprocess.run(['xdotool', 'type', '--clearmodifiers', marker], check=True)
    wait_for(lambda: 'Unsaved' in text() and marker in text())
    time.sleep(1)  # Allow the throttled IndexedDB transaction to commit.


source = root / 'recover.md'
original = b'# Recovery UI\n\nOriginal bytes.\n'
external = b'# Changed on disk\n\nExternal version.\n'
source.write_bytes(original)

def verify(expected, label):
    data = source.read_bytes()
    assert data == expected, label
    print(label, hashlib.sha256(data).hexdigest(), flush=True)


host = None
with (root / 'host.log').open('wb') as log:
    manager = subprocess.Popen(['openbox'], stdout=log, stderr=log)
    def launch():
        global host
        host = subprocess.Popen([options.binary, source], start_new_session=True, stdout=log, stderr=log)
        wait_for(lambda: 'Export document' in text())

    def crash():
        if host is not None and host.poll() is None:
            os.killpg(host.pid, signal.SIGKILL)
            host.wait()
        time.sleep(.6)

    try:
        launch()
        edit('DRAFT-MARKER')
        click('Read')
        time.sleep(.4)
        verify(original, 'Before crash')
        crash()
        launch()
        wait_for(lambda: 'Restore draft' in text())
        screenshot('draft-offered.png')
        click('Restore draft')
        wait_for(lambda: 'DRAFT-MARKER' in text() and 'Unsaved' in text())
        verify(original, 'After restoration, before Save')
        key('ctrl+s')
        saved = original + b'DRAFT-MARKER'
        wait_for(lambda: source.read_bytes() == saved)
        verify(saved, 'After explicit Save')
        crash()
        launch()
        time.sleep(.6)
        assert 'Restore draft' not in text()
        edit('SECOND-DRAFT')
        crash()
        source.write_bytes(external)
        launch()
        wait_for(lambda: 'The file on disk has changed' in text())
        screenshot('draft-external.png')
        click('Discard draft')
        wait_for(lambda: 'Restore draft' not in text())
        crash()
        launch()
        time.sleep(.7)
        assert 'Restore draft' not in text()
        verify(external, 'After discard and restart')
    except Exception:
        screenshot('failure.png')
        raise
    finally:
        crash()
        manager.terminate()
        manager.wait()
