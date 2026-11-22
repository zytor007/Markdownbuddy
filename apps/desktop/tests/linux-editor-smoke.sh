#!/bin/sh
# Run under xvfb-run and dbus-run-session. The application gets a fresh profile.
set -eu
binary=$(realpath "${1:?pass the desktop binary}")
out=$(realpath -m "${2:?pass an evidence directory}")
root=$(CDPATH='' cd -- "$(dirname "$0")/../../.." && pwd)
probe="$root/artifacts/production/2026-11-22/startup/check-first-edit.py"
mkdir -p "$out"
profile=$(mktemp -d)
export XDG_CONFIG_HOME="$profile/config" XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache" XDG_RUNTIME_DIR="$profile/runtime"
mkdir -m 700 "$XDG_RUNTIME_DIR"
mkdir -p "$XDG_CONFIG_HOME/com.markdownbuddy.app"
printf '%s\n' '{"view":{"language":"en-US"}}' > "$XDG_CONFIG_HOME/com.markdownbuddy.app/session.json"
export TAURI_WEBVIEW_AUTOMATION=true WEBKIT_DISABLE_DMABUF_RENDERER=1

port=$(python3 -c 'import socket
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    print(s.getsockname()[1])')
url="http://127.0.0.1:$port"
openbox > "$out/openbox.log" 2>&1 &
wm=$!
WebKitWebDriver --port="$port" > "$out/driver.log" 2>&1 &
driver=$!
trap 'kill "$driver" "$wm" 2>/dev/null || true; wait || true; rm -rf "$profile"' EXIT
python3 - "$url" <<'PY'
import json, sys, time, urllib.request
for _ in range(100):
    try:
        with urllib.request.urlopen(sys.argv[1] + "/status", timeout=1) as response:
            if json.load(response)["value"]["ready"]:
                break
    except OSError:
        pass
    time.sleep(0.1)
else:
    raise TimeoutError("WebKitWebDriver did not become ready")
PY
python3 "$probe" "$out" --binary "$binary" --driver-url "$url" --widgets
