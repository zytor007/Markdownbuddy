#!/bin/sh
#
# Tests for packaging/check-adhoc-signature.sh.
#
# This script is the release gate's signature check. It had never been executed
# before this test existed - it lived inline inside release.yml, where nothing
# could run it - so the point of the cases below is that each one names a way the
# check can be wrong and pins the exit code for it.
#
# Only `codesign` needs a double here: the script does nothing else external.
#
# Usage:  sh packaging/tests/check_adhoc_signature.test.sh

set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
SCRIPT="$HERE/../check-adhoc-signature.sh"
[ -f "$SCRIPT" ] || { printf 'cannot find check-adhoc-signature.sh (looked at %s)\n' "$SCRIPT" >&2; exit 1; }

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$1"; }
section() { printf '\n== %s\n' "$1"; }

assert_status() { if [ "$2" -eq "$3" ]; then ok "$1 [exit $3]"; else bad "$1 [want exit $2, got $3]"; fi; }
assert_contains() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 [output lacks: $2]" ;; esac; }
assert_absent()   { case "$3" in *"$2"*) bad "$1 [output unexpectedly has: $2]" ;; *) ok "$1" ;; esac; }

TMPROOT=$(mktemp -d "${TMPDIR:-/tmp}/mb-sigcheck-test.XXXXXX")
trap 'rm -rf "$TMPROOT"' EXIT INT TERM

FAKEBIN="$TMPROOT/bin"
mkdir -p "$FAKEBIN"

cat > "$FAKEBIN/codesign" <<'FAKE_CODESIGN'
#!/bin/sh
# Reports whichever signature flavour MB_FAKE_SIG_MODE names. If that variable
# is empty this refuses to run, so a case that forgets to set it fails loudly
# instead of silently getting the "adhoc" answer.
mode=${MB_FAKE_SIG_MODE:-}
if [ -z "$mode" ]; then
    printf 'fake codesign: MB_FAKE_SIG_MODE is not set\n' >&2
    exit 99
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

# A stand-in for the thing being checked. Its contents are irrelevant - the
# double never reads the file.
TARGET="$TMPROOT/MarkdownBuddy.app"
mkdir -p "$TARGET/Contents/MacOS"

OUT=''
RC=0

run_check() { # <sig_mode> [path]
    _mode=$1
    _path=${2:-$TARGET}
    OUT=$(env "PATH=$FAKEBIN:$PATH" "MB_FAKE_SIG_MODE=$_mode" \
            sh "$SCRIPT" "$_path" 2>&1)
    RC=$?
}

printf 'packaging/check-adhoc-signature.sh - tests\n'

section "a good signature"

run_check adhoc
assert_status "a full ad-hoc signature passes" 0 $RC
assert_contains "the report is echoed for the log" "Signature=adhoc" "$OUT"
assert_contains "and the flags are visible" "flags=0x2(adhoc)" "$OUT"

section "the linker-signed trap"

# The case that matters. `Signature=adhoc` is present and `--verify` succeeds,
# yet macOS 15+ would SIGKILL the bundle. Not caught here means shipped.
run_check linker
assert_status "a linker-signed bundle is rejected" 1 $RC
assert_contains "and the report shows why" "linker-signed" "$OUT"
assert_contains "and the consequence is spelled out" "SIGKILL, no console output" "$OUT"

section "other bad signatures"

run_check unsigned
assert_status "an unsigned bundle is rejected" 1 $RC
assert_contains "as not ad-hoc signed" "is not ad-hoc signed" "$OUT"

run_check badverify
assert_status "Signature=adhoc with a failing --verify is rejected" 1 $RC
assert_contains "naming the failing step" "codesign --verify --deep --strict failed" "$OUT"

section "cannot check"

run_check adhoc "$TMPROOT/does-not-exist.app"
assert_status "a missing path is exit 2, not 1" 2 $RC
assert_contains "and says what was missing" "not found" "$OUT"

OUT=$(env "PATH=$FAKEBIN:$PATH" sh "$SCRIPT" 2>&1); RC=$?
assert_status "no argument is exit 2" 2 $RC
assert_contains "with a usage line" "usage:" "$OUT"

# Exit 2 and exit 1 must stay distinguishable: a caller wiring this into a
# pipeline wants to tell "the artifact is bad" from "we could not look at it".
run_check adhoc
assert_absent "a clean run prints no error text" "error" "$OUT"

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
exit 0
