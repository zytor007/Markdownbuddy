#!/bin/sh
#
# Tests for packaging/uninstall.sh.
#
# The interesting logic here is not the deletion, it is the *gate* in front of
# it: with MB_PURGE unset the user's settings, session and cache must survive.
# A regression there destroys data silently, and the user only finds out when
# their window layout is gone. So the assertions below are mostly about what
# was NOT removed.
#
# Every removal runs with an isolated home and explicit install directory.
# The rm guard also rejects a regression that reaches a real system path.
#
# Usage:  sh packaging/tests/uninstall_sh.test.sh

set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
SCRIPT="$HERE/../uninstall.sh"
[ -f "$SCRIPT" ] || { printf 'cannot find uninstall.sh (looked at %s)\n' "$SCRIPT" >&2; exit 1; }

APP=MarkdownBuddy
BIN_NAME=markdownbuddy
BUNDLE_ID=com.markdownbuddy.app

case "$(uname -s)" in
    Darwin) PLATFORM=macos ;;
    Linux)  PLATFORM=linux ;;
    *) printf 'skipping: uninstall.sh covers macOS and Linux only\n' >&2; exit 0 ;;
esac

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$1"; }
section() { printf '\n== %s\n' "$1"; }

assert_status() { if [ "$2" -eq "$3" ]; then ok "$1 [exit $3]"; else bad "$1 [want exit $2, got $3]"; fi; }
assert_contains() { case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 [output lacks: $2]" ;; esac; }
assert_absent()   { case "$3" in *"$2"*) bad "$1 [output unexpectedly has: $2]" ;; *) ok "$1" ;; esac; }
assert_gone()     { if [ -e "$2" ] || [ -L "$2" ]; then bad "$1 [$2 survived]"; else ok "$1"; fi; }

TMPROOT=$(mktemp -d "${TMPDIR:-/tmp}/mb-uninstall-test.XXXXXX")
trap 'rm -rf "$TMPROOT"' EXIT INT TERM

mkdir -p "$TMPROOT/bin"
cat > "$TMPROOT/bin/rm" <<'GUARD'
#!/bin/sh
for arg do
    case "$arg" in
        -f|-rf|--) ;;
        "$HOME"/*) ;;
        *) echo "refusing removal outside the test home: $arg" >&2; exit 1 ;;
    esac
done
exec /bin/rm "$@"
GUARD
chmod +x "$TMPROOT/bin/rm"

OUT=''
RC=0

run_uninstall() { # <home> <purge> [arguments...]
    _home=$1
    _purge=$2
    shift 2
    if [ "$_purge" = 1 ]; then set -- env MB_PURGE=1 sh "$SCRIPT" "$@"; else set -- sh "$SCRIPT" "$@"; fi
    OUT=$(unset MB_PURGE; env "PATH=$TMPROOT/bin:$PATH" "HOME=$_home" "XDG_DATA_HOME=$_home/.local/share" \
            "XDG_CONFIG_HOME=$_home/.config" "XDG_CACHE_HOME=$_home/.cache" \
            "MB_INSTALL_DIR=$_home/custom apps" "$@" 2>&1)
    RC=$?
}

new_home() { # a fresh sandbox home
    _h="$TMPROOT/home-$1"
    mkdir -p "$_h"
    printf '%s\n' "$_h"
}

# Lay down everything the script is expected to find, under a sandbox home.
seed_payload() {
    _h=$1
    if [ "$PLATFORM" = macos ]; then
        mkdir -p "$_h/custom apps/$APP.app/Contents"
        mkdir -p "$_h/Library/Application Support/$BUNDLE_ID"
        mkdir -p "$_h/Library/Caches/$BUNDLE_ID"
        mkdir -p "$_h/Library/Saved Application State/$BUNDLE_ID.savedState"
        mkdir -p "$_h/Library/Preferences"
        printf 'x\n' > "$_h/Library/Preferences/$BUNDLE_ID.plist"
    else
        mkdir -p "$_h/custom apps" "$_h/.local/share/markdownbuddy"
        mkdir -p "$_h/.local/share/applications"
        mkdir -p "$_h/.local/share/icons/hicolor/512x512/apps"
        mkdir -p "$_h/.config/$BUNDLE_ID" "$_h/.cache/$BUNDLE_ID"
        printf 'image\n' > "$_h/.local/share/markdownbuddy/$BIN_NAME.AppImage"
        ln -s "$_h/.local/share/markdownbuddy/$BIN_NAME.AppImage" "$_h/custom apps/$BIN_NAME"
        printf 'x\n' > "$_h/.local/share/applications/$BIN_NAME.desktop"
        printf 'x\n' > "$_h/.local/share/icons/hicolor/512x512/apps/$BIN_NAME.png"
    fi
}

# The user-data paths that MB_PURGE is supposed to guard.
data_paths() {
    _h=$1
    if [ "$PLATFORM" = macos ]; then
        printf '%s\n' "$_h/Library/Application Support/$BUNDLE_ID"
        printf '%s\n' "$_h/Library/Caches/$BUNDLE_ID"
        printf '%s\n' "$_h/Library/Preferences/$BUNDLE_ID.plist"
        printf '%s\n' "$_h/Library/Saved Application State/$BUNDLE_ID.savedState"
    else
        printf '%s\n' "$_h/.config/$BUNDLE_ID"
        printf '%s\n' "$_h/.cache/$BUNDLE_ID"
    fi
}

# The app itself (not user data) - removed regardless of MB_PURGE.
app_path() {
    if [ "$PLATFORM" = macos ]; then printf '%s\n' "$1/custom apps/$APP.app"
    else printf '%s\n' "$1/custom apps/$BIN_NAME"; fi
}

# Self-check on the fixture. Without this, a seed_payload that silently failed
# to create something turns the MB_PURGE=1 case into a false pass: "all user data
# was removed" is trivially true if none of it was ever created. Returns 0 when
# the fixture is complete.
seed_is_complete() {
    _h=$1
    _bad=0
    [ -e "$(app_path "$_h")" ] || _bad=1
    while IFS= read -r _p; do
        [ -e "$_p" ] || { _bad=1; printf '       (fixture never created: %s)\n' "$_p"; }
    done <<EOF
$(data_paths "$_h")
EOF
    return $_bad
}

printf 'packaging/uninstall.sh - tests (%s)\n' "$PLATFORM"

section "argument handling"

OUT=$(sh "$SCRIPT" --help 2>&1); RC=$?
assert_status "help exits 0" 0 $RC
assert_contains "help prints the usage block" "MarkdownBuddy uninstaller" "$OUT"
assert_contains "help documents the install destination" "MB_INSTALL_DIR" "$OUT"
assert_contains "help documents MB_PURGE" "MB_PURGE=1" "$OUT"
# Same reasoning as in install_sh.test.sh: $0 is not this file under `curl | sh`,
# and the header comment also says "MB_PURGE=1". The comment markers are what
# separate a real heredoc from the file echoed back.
assert_absent "help is not the header comment echoed back" "#!/bin/sh" "$OUT"
assert_absent "help output has no comment markers" "#" "$OUT"

section "unknown arguments"

_h=$(new_home invalid)
seed_payload "$_h"
run_uninstall "$_h" 0 --unknown
assert_status "unknown arguments stop the uninstall" 1 $RC
if [ -e "$(app_path "$_h")" ]; then ok "invalid invocation preserved the app"
else bad "invalid invocation removed the app"; fi

section "nothing installed"

_h=$(new_home clean)
run_uninstall "$_h" 0
assert_status "removing nothing is not an error" 0 $RC
assert_absent "and nothing is reported as removed" "Removed" "$OUT"
assert_contains "it still says it is done" "Done." "$OUT"

section "default: data is preserved"

_h=$(new_home keep)
seed_payload "$_h"
if seed_is_complete "$_h"; then ok "test fixture (keep) is fully seeded"
else bad "test fixture (keep) is incomplete - the results below mean nothing"; fi
if [ "$PLATFORM" = macos ]; then
    other="$_h/Applications/$APP.app/Contents/marker"
else
    other="$_h/.local/bin/$BIN_NAME"
fi
mkdir -p "$(dirname "$other")"
printf 'other copy\n' > "$other"
run_uninstall "$_h" 0
assert_status "uninstall exits 0" 0 $RC
assert_gone "the app itself is gone" "$(app_path "$_h")"
if [ "$(cat "$other" 2>/dev/null)" = "other copy" ]; then ok "separate default copy survived"
else bad "explicit uninstall touched a different copy"; fi
assert_contains "and it says so" "Removed" "$OUT"
assert_contains "the user is told their data survived" "were kept" "$OUT"

# The whole point. Walk each data path, not just one.
#
# Read line by line rather than `for _p in $(data_paths ...)`: the macOS
# paths contain spaces ("Library/Application Support"), and word splitting
# would silently test the wrong path. A here-doc keeps the loop in the
# current shell, so the failure flag survives.
_guard_fail=0
while IFS= read -r _p; do
    [ -e "$_p" ] || { _guard_fail=1; printf '       (missing: %s)\n' "$_p"; }
done <<EOF
$(data_paths "$_h")
EOF
if [ "$_guard_fail" -eq 0 ]; then
    ok "every settings/cache path survived MB_PURGE being unset"
else
    bad "at least one user-data path was deleted without MB_PURGE"
fi

section "MB_PURGE=1: data is removed"

_h=$(new_home purge)
seed_payload "$_h"
if seed_is_complete "$_h"; then ok "test fixture (purge) is fully seeded"
else bad "test fixture (purge) is incomplete - the results below mean nothing"; fi
run_uninstall "$_h" 1
assert_status "purge uninstall exits 0" 0 $RC
assert_gone "the app is gone" "$(app_path "$_h")"

_left=0
while IFS= read -r _p; do
    [ -e "$_p" ] && { _left=1; printf '       (survived: %s)\n' "$_p"; }
done <<EOF
$(data_paths "$_h")
EOF
if [ "$_left" -eq 0 ]; then
    ok "every settings/cache path was removed"
else
    bad "MB_PURGE=1 left user data behind"
fi

assert_absent "and it does not claim the data was kept" "were kept" "$OUT"

if [ "$PLATFORM" = linux ]; then
    section "a document beside the image and a dangling launcher"
    _h=$(new_home sibling)
    seed_payload "$_h"
    image_dir="$_h/.local/share/markdownbuddy"
    printf 'markdown sibling\n' > "$image_dir/notes.md"
    run_uninstall "$_h" 0
    assert_status "removal with a sibling document succeeds" 0 $RC
    assert_gone "the managed AppImage is removed" "$image_dir/$BIN_NAME.AppImage"
    if [ "$(cat "$image_dir/notes.md" 2>/dev/null)" = "markdown sibling" ]; then ok "the sibling Markdown survives"
    else bad "uninstall removed the sibling Markdown"; fi
    ln -s "$image_dir/$BIN_NAME.AppImage" "$_h/custom apps/$BIN_NAME"
    run_uninstall "$_h" 0
    assert_gone "a second uninstall removes a dangling managed link" "$_h/custom apps/$BIN_NAME"
fi

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
exit 0
