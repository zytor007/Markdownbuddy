#!/bin/sh
#
# Tests for packaging/verify-release-tarball.sh.
#
# The script under test is the last link of the macOS signing chain: it is the
# only thing that looks at the bytes users actually download, rather than at
# the bundle sitting in the build directory. Each case below names a way that
# can be wrong, and pins the exit code for it.
#
# Two things about the design of these cases, both learned the hard way:
#
#   1. The `codesign` double records the path it was handed. A double that only
#      reports a signature flavour answers identically for the archive and for
#      the extracted bundle, so "we verified the wrong path" would look exactly
#      like success. Asserting on the recorded argument is what makes that
#      distinguishable.
#
#   2. `tar` is the real one. It is the step that can actually lose the
#      signature, so replacing it would test the double instead of the thing
#      that matters. Only the two external commands the script cannot control
#      are replaced - here, just `codesign`.
#
# Usage:  sh packaging/tests/verify_release_tarball.test.sh

set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
SCRIPT="$HERE/../verify-release-tarball.sh"
[ -f "$SCRIPT" ] || { printf 'cannot find verify-release-tarball.sh (looked at %s)\n' "$SCRIPT" >&2; exit 1; }

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$1"; }
section() { printf '\n== %s\n' "$1"; }

assert_status() { if [ "$2" -eq "$3" ]; then ok "$1 [exit $3]"; else bad "$1 [want exit $2, got $3]"; fi; }
assert_contains() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 [output lacks: $2]" ;; esac; }
assert_absent()   { case "$3" in *"$2"*) bad "$1 [output unexpectedly has: $2]" ;; *) ok "$1" ;; esac; }

TMPROOT=$(mktemp -d "${TMPDIR:-/tmp}/mb-tarball-test.XXXXXX")
trap 'rm -rf "$TMPROOT"' EXIT INT TERM

FAKEBIN="$TMPROOT/bin"
mkdir -p "$FAKEBIN"
SIGLOG="$TMPROOT/codesign.log"

cat > "$FAKEBIN/codesign" <<'FAKE_CODESIGN'
#!/bin/sh
# Reports whichever signature flavour MB_FAKE_SIG_MODE names, and records every
# invocation in MB_FAKE_LOG. The recording is not decoration: without it, a
# case cannot tell "checked the extracted bundle" from "checked the tarball",
# because this double answers from the mode alone either way.
#
# If MB_FAKE_SIG_MODE is empty this refuses to run, so a case that forgets to
# set it fails loudly instead of silently getting the "adhoc" answer.
mode=${MB_FAKE_SIG_MODE:-}
if [ -z "$mode" ]; then
    printf 'fake codesign: MB_FAKE_SIG_MODE is not set\n' >&2
    exit 99
fi

if [ -n "${MB_FAKE_LOG:-}" ]; then
    printf '%s\n' "$*" >> "$MB_FAKE_LOG"
fi

case "$1" in
    -dvvv)
        printf 'Executable=%s/Contents/MacOS/markdownbuddy\n' "$2"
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
            *)
                printf 'fake codesign: unknown mode %s\n' "$mode" >&2
                exit 99 ;;
        esac
        exit 0 ;;
    --verify)
        case "$mode" in
            unsigned|badverify) exit 1 ;;
            *) exit 0 ;;
        esac ;;
esac
exit 0
FAKE_CODESIGN
chmod +x "$FAKEBIN/codesign"

# Build a real tarball containing a real (empty) .app. Contents are irrelevant
# to the double, but the archive has to be genuinely unpackable: unpacking is
# the step under test.
build_tarball() { # <tarball> <member-name>
    _stage=$(mktemp -d "$TMPROOT/stage.XXXXXX")
    mkdir -p "$_stage/$2/Contents/MacOS"
    : > "$_stage/$2/Contents/MacOS/markdownbuddy"
    ( cd "$_stage" && COPYFILE_DISABLE=1 tar -czf "$1" "$2" )
    rm -rf "$_stage"
}

# Stripped-down PATHs for the two "cannot check" branches. Built by explicit
# enumeration: copying the host PATH wholesale would drag codesign (and tar)
# back in, and the cases would pass for the wrong reason.
#
#   MINBIN    no codesign - the inner judgement is the one that refuses
#   NOTARBIN  no tar      - this script is the one that refuses
make_minbin() { # <dir> <tool>...
    _dir=$1
    shift
    mkdir -p "$_dir"
    for _tool in "$@"; do
        _src=$(command -v "$_tool") || { printf 'host lacks %s; cannot build a stripped PATH\n' "$_tool" >&2; exit 1; }
        ln -sf "$_src" "$_dir/$_tool"
    done
}

MINBIN="$TMPROOT/minbin"
NOTARBIN="$TMPROOT/notarbin"
make_minbin "$MINBIN" sh mktemp ls sed rm cat dirname grep tar gzip
make_minbin "$NOTARBIN" sh mktemp ls sed rm cat dirname grep

OUT=''
RC=0
LOG=''

run_check() { # <sig_mode> <tarball> [app_bundle_name]
    : > "$SIGLOG"
    OUT=$(env "PATH=$FAKEBIN:$PATH" "MB_FAKE_SIG_MODE=$1" "MB_FAKE_LOG=$SIGLOG" \
            sh "$SCRIPT" "$2" "${3:-MarkdownBuddy.app}" 2>&1)
    RC=$?
    LOG=$(cat "$SIGLOG" 2>/dev/null || true)
}

run_check_no_codesign() { # <tarball>
    : > "$SIGLOG"
    OUT=$(env "PATH=$MINBIN" "MB_FAKE_LOG=$SIGLOG" \
            /bin/sh "$SCRIPT" "$1" "MarkdownBuddy.app" 2>&1)
    RC=$?
    LOG=$(cat "$SIGLOG" 2>/dev/null || true)
}

GOOD="$TMPROOT/ok.tar.gz"
build_tarball "$GOOD" "MarkdownBuddy.app"

printf 'packaging/verify-release-tarball.sh - tests\n'

section "a tarball whose app is properly signed"

run_check adhoc "$GOOD"
assert_status "a signed bundle inside the archive passes" 0 $RC
assert_contains "and the result is stated for the log" "carries a full ad-hoc signature" "$OUT"
assert_absent "a clean run prints no error text" "error" "$OUT"

# The assertion that a mode-only double could not make. If the script checked
# the archive itself, the exit code would still be 0 and only this would move.
assert_contains "codesign is handed the extracted bundle" "-dvvv " "$LOG"
case "$LOG" in
    *"-dvvv "*"/MarkdownBuddy.app"*)
        ok "and the path is the unpacked one, ending in /MarkdownBuddy.app" ;;
    *)  bad "expected a -dvvv call on .../MarkdownBuddy.app, got: $LOG" ;;
esac
assert_absent "the archive itself is never passed to codesign" "ok.tar.gz" "$LOG"

section "the linker-signed trap, inside the archive"

# The case that matters, and the reason this script exists: the bundle in the
# build directory was fine, so check-adhoc-signature.sh on $BUNDLE_ROOT passes,
# but the signature went stale somewhere between signing and packing.
build_tarball "$TMPROOT/linker.tar.gz" "MarkdownBuddy.app"
run_check linker "$TMPROOT/linker.tar.gz"
assert_status "a linker-signed bundle inside the archive is rejected" 1 $RC
assert_contains "and the archive is named in the failure" "linker.tar.gz" "$OUT"
assert_contains "and the inner report shows why" "linker-signed" "$OUT"
assert_contains "and the consequence is spelled out" "SIGKILL, no console output" "$OUT"
assert_contains "and the ordering rule is pointed at" "signing happens *before* packaging" "$OUT"

section "other bad signatures inside the archive"

build_tarball "$TMPROOT/unsigned.tar.gz" "MarkdownBuddy.app"
run_check unsigned "$TMPROOT/unsigned.tar.gz"
assert_status "an unsigned bundle inside the archive is rejected" 1 $RC
assert_contains "as not ad-hoc signed" "is not ad-hoc signed" "$OUT"

build_tarball "$TMPROOT/badverify.tar.gz" "MarkdownBuddy.app"
run_check badverify "$TMPROOT/badverify.tar.gz"
assert_status "Signature=adhoc with a failing --verify is rejected" 1 $RC
assert_contains "naming the failing step" "codesign --verify --deep --strict failed" "$OUT"

section "the archive itself"

build_tarball "$TMPROOT/notours.tar.gz" "SomeOtherApp"
run_check adhoc "$TMPROOT/notours.tar.gz"
assert_status "an archive without the expected .app is rejected" 1 $RC
assert_contains "and says what it expected" "contains no MarkdownBuddy.app" "$OUT"
assert_contains "and lists what was actually in there" "SomeOtherApp" "$OUT"

printf 'this is not a tarball\n' > "$TMPROOT/corrupt.tar.gz"
run_check adhoc "$TMPROOT/corrupt.tar.gz"
assert_status "an unreadable archive is rejected, not waved through" 1 $RC
assert_contains "and says it could not be unpacked" "could not be unpacked" "$OUT"

# The bundle name is an argument, not a hardcoded string: a project rename must
# not need this script edited.
build_tarball "$TMPROOT/other.tar.gz" "Other.app"
run_check adhoc "$TMPROOT/other.tar.gz" "Other.app"
assert_status "a different bundle name can be checked" 0 $RC
run_check adhoc "$TMPROOT/other.tar.gz"
assert_status "and the default name does not match it" 1 $RC

section "cannot check"

run_check adhoc "$TMPROOT/does-not-exist.tar.gz"
assert_status "a missing tarball is exit 2, not 1" 2 $RC
assert_contains "and says what was missing" "not found" "$OUT"

OUT=$(env "PATH=$FAKEBIN:$PATH" sh "$SCRIPT" 2>&1); RC=$?
assert_status "no argument is exit 2" 2 $RC
assert_contains "with a usage line" "usage:" "$OUT"

run_check_no_codesign "$GOOD"
assert_status "no codesign on the machine is exit 2, not 1" 2 $RC
assert_contains "and is reported as an unperformable check" "could not check the .app inside" "$OUT"
assert_absent "not as a bad artifact" "does not carry a full ad-hoc signature" "$OUT"
assert_absent "and not as a good one" "carries a full ad-hoc signature" "$OUT"

# No tar means no unpacking, which is "could not look", not "the artifact is
# bad" - the same three-way distinction, one layer out.
OUT=$(env "PATH=$NOTARBIN" /bin/sh "$SCRIPT" "$GOOD" 2>&1); RC=$?
assert_status "no tar on the machine is exit 2, not 1" 2 $RC
assert_contains "and says tar was what was missing" "tar is unavailable" "$OUT"

# Run without its sibling judgement, this script has nothing to delegate to. It
# must say so rather than fall through to tar and report a verdict it never
# computed.
ORPHAN="$TMPROOT/orphan"
mkdir -p "$ORPHAN"
cp "$SCRIPT" "$ORPHAN/verify-release-tarball.sh"
OUT=$(env "PATH=$FAKEBIN:$PATH" "MB_FAKE_SIG_MODE=adhoc" \
        sh "$ORPHAN/verify-release-tarball.sh" "$GOOD" 2>&1); RC=$?
assert_status "a copy without its sibling judgement is exit 2" 2 $RC
assert_contains "and names what it could not find" "cannot find check-adhoc-signature.sh" "$OUT"

# Exit 1 and exit 2 must stay distinguishable through the delegation: a caller
# wants "the artifact is bad" separate from "we could not look at it". The
# inner script's 2 is passed through, not folded into 1.
run_check linker "$TMPROOT/linker.tar.gz"
assert_status "an artifact failure stays a 1" 1 $RC

section "no traces left behind"

LEAK="$TMPROOT/leakdir"
mkdir -p "$LEAK"
env "PATH=$FAKEBIN:$PATH" "MB_FAKE_SIG_MODE=adhoc" "MB_FAKE_LOG=$SIGLOG" \
    "TMPDIR=$LEAK" sh "$SCRIPT" "$GOOD" >/dev/null 2>&1 || true
_after=$(ls -A "$LEAK" 2>/dev/null)
if [ -z "$_after" ]; then
    ok "the extraction directory is removed on the way out"
else
    bad "left the extraction directory behind: $_after"
fi

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
exit 0
