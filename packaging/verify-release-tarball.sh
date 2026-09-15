#!/bin/sh
#
# verify-release-tarball.sh <tarball.tar.gz> [app-bundle-name]
#
# Exit 0 only if the .app *inside the published tarball* carries a full ad-hoc
# signature.
#
#   exit 0  the extracted .app is signed and validates
#   exit 1  the archive was inspected and its .app is not good enough
#   exit 2  the check could not be performed (missing tarball, no tar,
#           no codesign, unreadable arguments)
#
# ---------------------------------------------------------------------------
# Why this exists
#
# check-adhoc-signature.sh answers "is this bundle on disk signed?" - and it is
# run against $BUNDLE_ROOT/macos/MarkdownBuddy.app, the copy sitting in the
# build directory. That is not what users get. Users get a .tar.gz.
#
# Those are the same bytes only if signing happens before packaging. README §3
# rule 2 states that ordering as a hard rule ("顺序也很重要：先签名、再打包.
# 反过来会让 .tar.gz 里留下过期签名") and, until this script existed, nothing
# executed it. Reordering the two steps, or adding any step that rewrites the
# bundle after signing, left every gate green: the workspace copy stays good,
# the archive ships stale, and the failure surfaces as an Apple System Policy
# SIGKILL on a user's machine with no console output.
#
# So this unpacks the artifact and re-runs the same judgement on what comes
# out. It deliberately does NOT re-implement that judgement - there is exactly
# one copy of the rule, in check-adhoc-signature.sh, which is what the release
# gate calls too.
#
# This is the "write, then read back" rule applied to packaging: asserting on
# the thing you produced rather than on the thing you meant to produce.
# ---------------------------------------------------------------------------

set -u

target=${1:-}
app=${2:-MarkdownBuddy.app}
me=${0##*/}

if [ -z "$target" ]; then
    printf 'usage: %s <tarball.tar.gz> [app-bundle-name]\n' "$me" >&2
    exit 2
fi

if [ ! -f "$target" ]; then
    printf '%s: not found: %s\n' "$me" "$target" >&2
    exit 2
fi

# The judgement itself. Resolved relative to this file so the pair can be run
# from anywhere, including out of a checkout in a CI workspace.
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
inner="$here/check-adhoc-signature.sh"
if [ ! -f "$inner" ]; then
    printf '%s: cannot find check-adhoc-signature.sh next to %s\n' "$me" "$me" >&2
    exit 2
fi

# Only `tar` is checked here. Whether codesign is usable is the inner script's
# business - asking on its behalf would mean this file holds an opinion about
# the signature rule, and there is supposed to be exactly one copy of that.
if ! command -v tar >/dev/null 2>&1; then
    printf '%s: tar is unavailable, cannot unpack %s\n' "$me" "$target" >&2
    exit 2
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/mb-verify-tarball.XXXXXX") || {
    printf '%s: could not create a temporary directory\n' "$me" >&2
    exit 2
}
trap 'rm -rf "$tmp"' EXIT INT TERM

# A corrupt or truncated archive is a bad artifact, not an unperformable check,
# so this is exit 1. tar's own diagnostics are left visible: they are the only
# thing that distinguishes "truncated download" from "wrong format".
if ! tar -xzf "$target" -C "$tmp"; then
    printf '\n%s: %s could not be unpacked as a gzip tarball\n' "$me" "$target" >&2
    exit 1
fi

app_dir="$tmp/$app"
if [ ! -d "$app_dir" ]; then
    # Say what *is* in there. "no MarkdownBuddy.app inside" on its own sends
    # people looking at the signing code when the real problem is that the
    # archive was built from the wrong directory.
    printf '\n%s: %s contains no %s - the archive is not the one this project publishes\n' \
        "$me" "$target" "$app" >&2
    printf 'top level of the archive:\n' >&2
    ls -1 "$tmp" 2>&1 | sed 's/^/  /' >&2 || true
    exit 1
fi

# One rule, one implementation: delegate. `inner` keeps its own three-way
# meaning, and 2 is passed through unchanged - a caller has to be able to tell
# "the artifact is bad" from "we could not look at it".
inner_status=0
sh "$inner" "$app_dir" || inner_status=$?

case "$inner_status" in
    0)
        printf '%s: %s carries a full ad-hoc signature\n' "$me" "$target"
        exit 0
        ;;
    2)
        printf '\n%s: could not check the .app inside %s (see above)\n' "$me" "$target" >&2
        exit 2
        ;;
    *)
        printf '\n%s: the .app inside %s does not carry a full ad-hoc signature\n' "$me" "$target" >&2
        printf 'The workspace copy being signed is not enough: the archive that ships is the\n' >&2
        printf 'one users run. Check that signing happens *before* packaging.\n' >&2
        exit 1
        ;;
esac
