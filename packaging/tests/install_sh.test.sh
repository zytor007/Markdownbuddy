#!/bin/sh
#
# Fixture-driven tests for packaging/install.sh.
#
# install.sh is the tier-1 delivery channel for this project (README §1) and the
# only one that has to get three things exactly right at the same time:
#
#   1. verify the download against SHA256SUMS and refuse to install on mismatch
#   2. install into the directory the user actually asked for
#   3. leave behind a *full* ad-hoc signature, not the linker's automatic one
#
# install.sh runs its work at the bottom of the file, so these tests never source
# it. They execute it for real, with two doubles injected ahead of it on PATH:
#
#   curl      serves a local fixture tree instead of github.com
#   codesign  reports whichever signature flavour the test asks for
#
# Everything else - tar, awk, the real sha256 tool, the real filesystem - is the
# genuine article. In particular the checksums are computed with the same tool
# install.sh will use, so the verify path is exercised rather than mocked.
#
# Usage:  sh packaging/tests/install_sh.test.sh

set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
INSTALL_SH="$HERE/../install.sh"
[ -f "$INSTALL_SH" ] || { printf 'cannot find install.sh (looked at %s)\n' "$INSTALL_SH" >&2; exit 1; }

APP=MarkdownBuddy
BIN_NAME=markdownbuddy
VER=9.9.9
REPO=fakeowner/fakerepo

case "$(uname -s)" in
    Darwin) PLATFORM=macos ;;
    Linux)  PLATFORM=linux ;;
    *) printf 'skipping: install.sh covers macOS and Linux only\n' >&2; exit 0 ;;
esac
case "$(uname -m)" in
    arm64|aarch64) CPU=aarch64 ;;
    *) CPU=x86_64 ;;
esac

if [ "$PLATFORM" = macos ]; then
    ASSET="${APP}_${VER}_${CPU}-apple-darwin.tar.gz"
else
    case "$CPU" in x86_64) package_arch=amd64 ;; *) package_arch=$CPU ;; esac
    ASSET="${APP}_${VER}_${package_arch}.AppImage"
fi

# --------------------------------------------------------------- harness ----

PASS=0
FAIL=0

ok()  { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$1"; }

section() { printf '\n== %s\n' "$1"; }

assert_status() { # <name> <expected> <actual>
    if [ "$2" -eq "$3" ]; then ok "$1 [exit $3]"; else bad "$1 [want exit $2, got $3]"; fi
}
assert_contains() { # <name> <needle> <haystack>
    case "$3" in
        *"$2"*) ok "$1" ;;
        *) bad "$1 [output lacks: $2]" ;;
    esac
}
assert_absent() { # <name> <needle> <haystack>
    case "$3" in
        *"$2"*) bad "$1 [output unexpectedly has: $2]" ;;
        *) ok "$1" ;;
    esac
}
assert_exists()    { if [ -e "$2" ]; then ok "$1"; else bad "$1 [$2 missing]"; fi; }
assert_absent_path() { if [ -e "$2" ]; then bad "$1 [$2 should not exist]"; else ok "$1"; fi; }

# Where install.sh is expected to leave the app, given an install dir.
installed_path() {
    case "$PLATFORM" in
        macos) printf '%s\n' "$1/$APP.app" ;;
        linux) printf '%s\n' "$1/$BIN_NAME" ;;
    esac
}

TMPROOT=$(mktemp -d "${TMPDIR:-/tmp}/mb-install-test.XXXXXX")
trap 'rm -rf "$TMPROOT"' EXIT INT TERM

FAKEBIN="$TMPROOT/bin"
SANDBOX_HOME="$TMPROOT/home"
mkdir -p "$FAKEBIN" "$SANDBOX_HOME"

# ---------------------------------------------------------------- doubles ---

cat > "$FAKEBIN/curl" <<'FAKE_CURL'
#!/bin/sh
# Serves $MB_FAKE_ROOT over the github.com URLs install.sh builds.
dest=''
fmt=''
url=''
while [ $# -gt 0 ]; do
    case "$1" in
        -o) dest=$2; shift 2 ;;
        -w) fmt=$2; shift 2 ;;
        --retry|--retry-delay|--connect-timeout|--max-time) shift 2 ;;
        -*) shift ;;
        *) url=$1; shift ;;
    esac
done

# `curl -fsSLI -w '%{url_effective}' .../releases/latest` - the redirect target.
case "$url" in
    */releases/latest)
        case "$fmt" in
            *url_effective*)
                printf 'https://github.com/%s/releases/tag/v%s\n' "$MB_FAKE_REPO" "$MB_FAKE_LATEST"
                exit 0 ;;
        esac ;;
esac

case "$url" in
    https://github.com/*/releases/download/v*/*)
        rest=${url#*/releases/download/v}
        file=${rest#*/} ;;
    *)
        printf 'fake curl: unmatched url %s\n' "$url" >&2
        exit 22 ;;
esac

src="$MB_FAKE_ROOT/$file"
if [ ! -f "$src" ]; then
    printf 'fake curl: 404 %s\n' "$file" >&2
    exit 22
fi

if [ -n "$dest" ]; then cp "$src" "$dest" || exit 22; else cat "$src"; fi
FAKE_CURL

cat > "$FAKEBIN/codesign" <<'FAKE_CODESIGN'
#!/bin/sh
# MB_FAKE_SIG_MODE selects which signature flavour this reports:
#
#   adhoc      flags=0x2(adhoc)                        - a real ad-hoc signature
#   linker     flags=0x20002(adhoc,linker-signed)     - the trap: still says
#                                                       Signature=adhoc, and
#                                                       --verify still exits 0
#   unsigned   no signature at all
#   badverify  says Signature=adhoc but fails --verify
#   signfail   the signing step itself fails
mode=${MB_FAKE_SIG_MODE:-adhoc}

case "$1" in
    --force)
        if [ "$mode" = signfail ]; then
            printf 'fake codesign: signing failed\n' >&2
            exit 1
        fi
        exit 0 ;;
    --verify)
        case "$mode" in
            unsigned|badverify) exit 1 ;;
            *) exit 0 ;;
        esac ;;
    -dvvv)
        printf 'Executable=/tmp/MarkdownBuddy.app/Contents/MacOS/markdownbuddy\n'
        printf 'Identifier=com.markdownbuddy.app\n'
        case "$mode" in
            adhoc)
                printf 'CodeDirectory v=20400 size=456 flags=0x2(adhoc) hashes=14+2 location=embedded\n'
                printf 'Signature=adhoc\n' ;;
            linker)
                printf 'CodeDirectory v=20400 size=456 flags=0x20002(adhoc,linker-signed) hashes=14+2 location=embedded\n'
                printf 'Signature=adhoc\n' ;;
            badverify)
                printf 'CodeDirectory v=20400 size=456 flags=0x2(adhoc) hashes=14+2 location=embedded\n'
                printf 'Signature=adhoc\n' ;;
            unsigned)
                printf 'code object is not signed at all\n' ;;
        esac
        exit 0 ;;
esac
exit 0
FAKE_CODESIGN

chmod +x "$FAKEBIN/curl" "$FAKEBIN/codesign"

# A PATH fixture with the installer dependencies but no SHA-256 utility. This
# proves the missing-tool branch refuses before either platform's install path.
NOHASHBIN="$TMPROOT/nohash-bin"
mkdir -p "$NOHASHBIN"
for tool in sh curl codesign awk cat chmod cp grep id mkdir mktemp mv rm tar uname; do
    case "$tool" in
        curl) source="$FAKEBIN/curl" ;;
        codesign) source="$FAKEBIN/codesign" ;;
        *) source=$(command -v "$tool") || { printf 'missing test dependency: %s\n' "$tool" >&2; exit 1; } ;;
    esac
    ln -s "$source" "$NOHASHBIN/$tool"
done

# --------------------------------------------------------------- fixtures ---

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    else
        shasum -a 256 "$1" | awk '{print $1}'
    fi
}

# make_sums <dir> <asset-file-name>
make_sums() { printf '%s  %s\n' "$(sha256_of "$1/$2")" "$2" > "$1/SHA256SUMS"; }

# build_release <dir> - a well-formed release containing $ASSET plus SHA256SUMS
build_release() {
    _dir=$1
    mkdir -p "$_dir"
    if [ "$PLATFORM" = macos ]; then
        _stage="$TMPROOT/stage"
        mkdir -p "$_stage/$APP.app/Contents/MacOS"
        printf '#!/bin/sh\necho placeholder\n' > "$_stage/$APP.app/Contents/MacOS/$BIN_NAME"
        chmod +x "$_stage/$APP.app/Contents/MacOS/$BIN_NAME"
        printf '<plist><dict/></plist>\n' > "$_stage/$APP.app/Contents/Info.plist"
        rm -f "$_dir/$ASSET"
        tar -czf "$_dir/$ASSET" -C "$_stage" "$APP.app"
    else
        printf 'not really an AppImage\n' > "$_dir/$ASSET"
    fi
    make_sums "$_dir" "$ASSET"
}

# build_release_without_app <dir> - valid archive, but no MarkdownBuddy.app inside
build_release_without_app() {
    _dir=$1
    mkdir -p "$_dir" "$TMPROOT/stage-empty/decoy"
    printf 'nothing to see\n' > "$TMPROOT/stage-empty/decoy/readme.txt"
    rm -f "$_dir/$ASSET"
    tar -czf "$_dir/$ASSET" -C "$TMPROOT/stage-empty" decoy
    make_sums "$_dir" "$ASSET"
}

GOOD="$TMPROOT/release-ok"
NOAPP="$TMPROOT/release-noapp"
BADCSUM="$TMPROOT/release-badsum"
NOENTRY="$TMPROOT/release-noentry"
NOSUMS="$TMPROOT/release-nosums"

build_release "$GOOD"

if [ "$PLATFORM" = macos ]; then
    build_release_without_app "$NOAPP"
else
    build_release "$NOAPP"   # the missing-app case is macOS-specific
fi

build_release "$BADCSUM"
printf '%s  %s\n' '0000000000000000000000000000000000000000000000000000000000000000' "$ASSET" \
    > "$BADCSUM/SHA256SUMS"

build_release "$NOENTRY"
printf '%s  %s\n' "$(sha256_of "$NOENTRY/$ASSET")" 'some-other-asset.tar.gz' \
    > "$NOENTRY/SHA256SUMS"

build_release "$NOSUMS"
rm -f "$NOSUMS/SHA256SUMS"

# ------------------------------------------------------------------ runner --

OUT=''
RC=0

run_install() { # <fake_root> <sig_mode> <install_dir> <version> [extra env...]
    _root=$1; _sig=$2; _idir=$3; _ver=$4
    shift 4
    OUT=$(env \
        "PATH=$FAKEBIN:$PATH" \
        "HOME=$SANDBOX_HOME" \
        "XDG_DATA_HOME=$SANDBOX_HOME/.local/share" \
        "MB_SKIP_VERIFY=0" \
        "TMPDIR=$TMPROOT" \
        "MB_REPO=$REPO" \
        "MB_VERSION=$_ver" \
        "MB_INSTALL_DIR=$_idir" \
        "MB_FAKE_ROOT=$_root" \
        "MB_FAKE_REPO=$REPO" \
        "MB_FAKE_LATEST=$VER" \
        "MB_FAKE_SIG_MODE=$_sig" \
        "$@" \
        sh "$INSTALL_SH" 2>&1)
    RC=$?
}

run_install_without_hash_tool() { # <fake_root> <install_dir> <version>
    _root=$1; _idir=$2; _ver=$3
    OUT=$(env \
        "PATH=$NOHASHBIN" \
        "HOME=$SANDBOX_HOME" \
        "XDG_DATA_HOME=$SANDBOX_HOME/.local/share" \
        "MB_SKIP_VERIFY=0" \
        "TMPDIR=$TMPROOT" \
        "MB_REPO=$REPO" \
        "MB_VERSION=$_ver" \
        "MB_INSTALL_DIR=$_idir" \
        "MB_FAKE_ROOT=$_root" \
        "MB_FAKE_REPO=$REPO" \
        "MB_FAKE_LATEST=$VER" \
        "MB_FAKE_SIG_MODE=adhoc" \
        /usr/bin/env sh "$INSTALL_SH" 2>&1)
    RC=$?
}

new_dir() { # a fresh, empty install target
    _d="$TMPROOT/dest-$1"
    mkdir -p "$_d"
    printf '%s\n' "$_d"
}

printf 'packaging/install.sh - fixture tests (%s-%s, asset %s)\n' "$PLATFORM" "$CPU" "$ASSET"

# ------------------------------------------------------------- the cases ----

section "argument handling"

OUT=$(sh "$INSTALL_SH" --help 2>&1); RC=$?
assert_status "help exits 0" 0 $RC
assert_contains "help prints the usage block" "Environment variables:" "$OUT"
assert_contains "help documents MB_INSTALL_DIR" "MB_INSTALL_DIR=DIR" "$OUT"

# The two assertions above are NOT enough on their own, which is worth spelling
# out. `sh install.sh --help` sets $0 to the script itself, and the file header
# comment happens to contain both "Environment variables:" and
# "MB_INSTALL_DIR=DIR". So an implementation that reads its own header back out
# of "$0" satisfies them - and that is exactly the bug this guards. (Under
# `curl | sh` there is no file to read at all and --help prints nothing.)
#
# The load-bearing signal is that the real usage text is inherited from a
# heredoc and carries no comment markers. `# ` appears in every header line.
assert_absent "help does not echo the script header back" "#!/bin/sh" "$OUT"
assert_absent "help output has no comment markers" "#" "$OUT"

OUT=$(sh "$INSTALL_SH" --bogus 2>&1); RC=$?
assert_status "an unexpected argument is refused" 1 $RC
assert_contains "and says what to do instead" "see --help" "$OUT"

section "checksum gate"

_d=$(new_dir badsum)
run_install "$BADCSUM" adhoc "$_d" "$VER"
assert_status "a mismatched checksum is fatal" 1 $RC
assert_contains "and says so" "checksum mismatch, refusing to install" "$OUT"
assert_absent_path "nothing was installed" "$(installed_path "$_d")"

_d=$(new_dir noentry)
run_install "$NOENTRY" adhoc "$_d" "$VER"
assert_status "a SHA256SUMS without our asset is fatal" 1 $RC
assert_contains "and names the asset" "has no entry for $ASSET" "$OUT"
assert_absent_path "nothing was installed" "$(installed_path "$_d")"

_d=$(new_dir nosums)
run_install "$NOSUMS" adhoc "$_d" "$VER"
assert_status "a release with no SHA256SUMS is refused" 1 $RC
assert_contains "and explains that verification is required" "refusing to install an unverifiable download" "$OUT"
assert_absent_path "nothing was installed" "$(installed_path "$_d")"

_d=$(new_dir no-hash-tool)
run_install_without_hash_tool "$GOOD" "$_d" "$VER"
assert_status "missing SHA-256 tools are refused" 1 $RC
assert_contains "and explains that verification is required" "no sha256sum or shasum is available" "$OUT"
assert_absent_path "nothing was installed" "$(installed_path "$_d")"

_d=$(new_dir skipverify)
run_install "$BADCSUM" adhoc "$_d" "$VER" MB_SKIP_VERIFY=1
assert_status "MB_SKIP_VERIFY=1 bypasses a bad checksum" 0 $RC
assert_contains "with a warning" "checksum verification skipped" "$OUT"

section "install destination"

_d=$(new_dir good)
run_install "$GOOD" adhoc "$_d" "$VER"
assert_status "a normal install succeeds" 0 $RC
assert_contains "the checksum was verified" "Checksum verified" "$OUT"
assert_exists "the app is in the requested directory" "$(installed_path "$_d")"

# A directory the user named but has not created yet must be created and used,
# not silently swapped for the fallback.
_missing="$TMPROOT/dest-not-yet/sub"
run_install "$GOOD" adhoc "$_missing" "$VER"
assert_status "an install dir that does not exist yet is fine" 0 $RC
assert_absent "no fallback warning" "is not writable" "$OUT"
assert_exists "and the app is exactly there" "$(installed_path "$_missing")"

if [ "$(id -u)" -ne 0 ]; then
    mkdir -p "$TMPROOT/readonly"
    chmod 500 "$TMPROOT/readonly"
    run_install "$GOOD" adhoc "$TMPROOT/readonly/sub" "$VER"
    if [ "$PLATFORM" = macos ]; then
        assert_status "an unwritable install dir still installs" 0 $RC
        assert_contains "after warning about the fallback" "is not writable" "$OUT"
        assert_exists "under \$HOME/Applications" "$(installed_path "$SANDBOX_HOME/Applications")"
    else
        assert_status "an unwritable Linux launcher directory is refused" 1 $RC
        assert_absent_path "no launcher appeared in the unwritable directory" "$(installed_path "$TMPROOT/readonly/sub")"
    fi
    chmod 700 "$TMPROOT/readonly"
fi

section "replacing an existing installation"

_d=$(new_dir replace)
if [ "$PLATFORM" = macos ]; then
    installed="$_d/$APP.app/Contents/MacOS/$BIN_NAME"
    mkdir -p "$(dirname "$installed")"
else
    installed="$SANDBOX_HOME/.local/share/markdownbuddy/$BIN_NAME.AppImage"
    ln -s "$installed" "$_d/$BIN_NAME"
fi
printf 'previous application\n' > "$installed"
old_hash=$(sha256_of "$installed")
run_install "$BADCSUM" adhoc "$_d" "$VER"
assert_status "a corrupt update is refused" 1 $RC
assert_contains "the previous payload survives a corrupt update" "$old_hash" "$(sha256_of "$installed")"

# Fail the final placement after the new payload passed its checksum. On
# macOS also intercept the previous installer's direct mv to the live bundle.
mkdir -p "$TMPROOT/fault-bin"
cat > "$TMPROOT/fault-bin/mv" <<'FAULT'
#!/bin/sh
for arg do last=$arg; done
[ "$last" != "$MB_TEST_LIVE" ] || exit 1
exec /bin/mv "$@"
FAULT
printf '#!/bin/sh\nexit 1\n' > "$TMPROOT/fault-bin/osascript"
chmod +x "$TMPROOT/fault-bin/mv" "$TMPROOT/fault-bin/osascript"
if [ "$PLATFORM" = macos ]; then live="$_d/$APP.app"; else live="$installed"; fi
run_install "$GOOD" adhoc "$_d" "$VER" "MB_TEST_LIVE=$live" "PATH=$TMPROOT/fault-bin:$FAKEBIN:$PATH"
assert_status "a failed final replacement is reported" 1 $RC
if [ -f "$installed" ] && [ "$(sha256_of "$installed")" = "$old_hash" ]; then
    ok "the previous payload survives a failed replacement"
else
    bad "the previous payload was lost during a failed replacement"
fi
run_install "$GOOD" adhoc "$_d" "$VER"
assert_status "retrying the replacement succeeds" 0 $RC
if [ -x "$installed" ] && [ "$(sha256_of "$installed")" != "$old_hash" ]; then
    ok "the retry installed the new executable"
else
    bad "the retry did not install the new executable"
fi

if [ "$PLATFORM" = linux ]; then
    section "desktop icon"
    icon_release="$TMPROOT/release-with-icon"
    build_release "$icon_release"
    printf 'reviewed icon\n' > "$icon_release/$APP.png"
    icon_hash=$(sha256_of "$icon_release/$APP.png")
    printf '%s  %s\n' "$icon_hash" "$APP.png" >> "$icon_release/SHA256SUMS"
    icon_data="$TMPROOT/icon-data"
    icon_path="$icon_data/icons/hicolor/512x512/apps/$BIN_NAME.png"
    run_install "$icon_release" adhoc "$_d" "$VER" "XDG_DATA_HOME=$icon_data"
    assert_status "an install with a listed icon succeeds" 0 $RC
    if [ -f "$icon_path" ] && [ "$(sha256_of "$icon_path")" = "$icon_hash" ]; then
        ok "the reviewed icon reaches the desktop icon directory"
    else
        bad "the reviewed icon was not installed"
    fi
    printf 'changed icon\n' > "$icon_release/$APP.png"
    run_install "$icon_release" adhoc "$_d" "$VER" "XDG_DATA_HOME=$icon_data"
    assert_status "a bad optional icon keeps the application usable" 0 $RC
    assert_contains "reports the icon mismatch" "desktop icon checksum mismatch" "$OUT"
    if [ -f "$icon_path" ] && [ "$(sha256_of "$icon_path")" = "$icon_hash" ]; then
        ok "a mismatched icon preserves the previously reviewed bytes"
    else
        bad "the mismatched icon replaced the previous icon"
    fi
    section "desktop file association"
    _d=$(new_dir desktop)
    data_dir="$SANDBOX_HOME/"'资料 50% "QA" $cache `markers` a=b\目录
continued'
    probe="$TMPROOT/release-desktop"
    mkdir "$probe"
    cat > "$probe/$ASSET" <<'PROBE'
#!/bin/sh
printf '%s\n' "$@" > "$MB_TEST_LAUNCHED"
PROBE
    make_sums "$probe" "$ASSET"
    run_install "$probe" adhoc "$_d" "$VER" "XDG_DATA_HOME=$data_dir"
    assert_status "a data path containing desktop-entry metacharacters installs" 0 $RC
    entry="$data_dir/applications/$BIN_NAME.desktop"
    assert_exists "desktop entry exists in the requested profile" "$entry"
    if command -v python3 >/dev/null 2>&1 && python3 -c 'from gi.repository import Gio' 2>/dev/null; then
        doc="$TMPROOT/中文 document.md"
        touch "$doc"
        if MB_TEST_LAUNCHED="$TMPROOT/received" python3 - "$entry" "$doc" <<'GIO'
from gi.repository import Gio
from pathlib import Path
import os
import sys
import time
entry, doc = sys.argv[1:]
app = Gio.DesktopAppInfo.new_from_filename(entry)
assert app.launch([Gio.File.new_for_path(doc)], None)
target = Path(os.environ['MB_TEST_LAUNCHED'])
for attempt in range(100):
    if target.is_file() and target.read_text() == doc + '\n':
        break
    time.sleep(0.02)
else:
    raise SystemExit('desktop launcher failed to pass the document as one argument')
GIO
        then ok "GIO launched the installed image with the exact document argument"
        else bad "GIO could not open the document through the installed desktop entry"; fi
    fi
fi

section "version resolution"

_d=$(new_dir latest)
run_install "$GOOD" adhoc "$_d" ""
assert_status "an empty MB_VERSION resolves the latest release" 0 $RC
assert_contains "and reports the resolved version" "v$VER" "$OUT"

section "app bundle shape"

if [ "$PLATFORM" = macos ]; then
    _d=$(new_dir noapp)
    run_install "$NOAPP" adhoc "$_d" "$VER"
    assert_status "an archive without $APP.app is fatal" 1 $RC
    assert_contains "and says what was missing" "did not contain $APP.app" "$OUT"

    section "ad-hoc signature"

    # The point of the whole exercise. `Signature=adhoc` on its own is not
    # evidence of anything: a linker-signed binary reports it too, and
    # --verify --deep --strict exits 0 for both. Missing this is a macOS 15+
    # SIGKILL with no console output.
    _d=$(new_dir sig-ok)
    run_install "$GOOD" adhoc "$_d" "$VER"
    assert_status "a full ad-hoc signature installs" 0 $RC
    assert_contains "and is reported as verified" "Ad-hoc signature applied and verified" "$OUT"
    assert_absent "with no signature warning" "does not carry a full ad-hoc signature" "$OUT"

    _d=$(new_dir sig-linker)
    run_install "$GOOD" linker "$_d" "$VER"
    assert_status "a linker-signed bundle installs but does not fail the run" 0 $RC
    assert_contains "with a loud warning" "does not carry a full ad-hoc signature" "$OUT"
    assert_contains "naming the consequence" "SIGKILL, no output" "$OUT"
    assert_contains "and quoting the actual flags" "linker-signed" "$OUT"
    assert_absent "without claiming it was verified" "applied and verified" "$OUT"

    _d=$(new_dir sig-none)
    run_install "$GOOD" unsigned "$_d" "$VER"
    assert_contains "an unsigned bundle is warned about" "does not carry a full ad-hoc signature" "$OUT"

    _d=$(new_dir sig-badverify)
    run_install "$GOOD" badverify "$_d" "$VER"
    assert_contains "Signature=adhoc with a failing --verify is not accepted" \
        "does not carry a full ad-hoc signature" "$OUT"

    _d=$(new_dir sig-signfail)
    run_install "$GOOD" signfail "$_d" "$VER"
    assert_status "a failing codesign does not abort the install" 0 $RC
    assert_contains "it offers the manual recovery command" "xattr -cr" "$OUT"
fi

# ------------------------------------------------------------------ report --

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
exit 0
