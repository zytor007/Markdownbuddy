#!/bin/sh
#
# check-adhoc-signature.sh <path-to-.app-or-binary>
#
# Exit 0 only if <path> carries a FULL ad-hoc signature.
#
#   exit 0  a full ad-hoc signature is present and validates
#   exit 1  the path was inspected and the signature is not good enough
#   exit 2  the check could not be performed (missing path, no codesign)
#
# ---------------------------------------------------------------------------
# Why this is a file and not a few lines inside release.yml
#
# The rule it encodes is easy to get subtly wrong, and getting it wrong is
# invisible on a developer machine: the app builds, the pipeline goes green, and
# the failure only shows up when a *user* launches the app on macOS 15 or newer,
# where it dies with no console output at all.
#
# So it lives here, where it can be executed against a double that reports each
# signature flavour - see tests/check_adhoc_signature.test.sh.
#
# ---------------------------------------------------------------------------
# The rule
#
# Apple silicon requires every executable to carry a signature. An ad-hoc one is
# sufficient and needs no Apple account. But a binary carrying ONLY the linker's
# automatic signature is rejected by Apple System Policy:
#
#   kernel: load code signature error 2 for file "..." (AppleSystemPolicy)
#   ASP: Security policy would not allow process
#
# SIGKILL, no console output, no stack. Both of these print `Signature=adhoc`:
#
#   CodeDirectory v=... flags=0x2(adhoc)                     <- acceptable
#   CodeDirectory v=... flags=0x20002(adhoc,linker-signed)   <- rejected
#
# and `codesign --verify --deep --strict` exits 0 for BOTH (measured on macOS
# 26.5.1 with a clang-built probe). So neither `Signature=adhoc` nor `--verify`
# is a discriminator.
#
# The one reliable signal is that `linker-signed` is absent from the flags.
# ---------------------------------------------------------------------------

set -u

target=${1:-}
me=${0##*/}

if [ -z "$target" ]; then
    printf 'usage: %s <app-or-binary>\n' "$me" >&2
    exit 2
fi

if [ ! -e "$target" ]; then
    printf '%s: not found: %s\n' "$me" "$target" >&2
    exit 2
fi

if ! command -v codesign >/dev/null 2>&1; then
    printf '%s: codesign is unavailable, cannot check %s\n' "$me" "$target" >&2
    exit 2
fi

# Echo the report unconditionally: whoever calls this wants it in the log, and
# it is the only thing that explains a failure.
report=$(codesign -dvvv "$target" 2>&1 || true)
printf '%s\n' "$report"

if ! printf '%s\n' "$report" | grep -q 'Signature=adhoc'; then
    printf '\n%s: %s is not ad-hoc signed\n' "$me" "$target" >&2
    exit 1
fi

if printf '%s\n' "$report" | grep -q 'linker-signed'; then
    printf '\n%s: %s carries only the linker automatic signature\n' "$me" "$target" >&2
    printf 'Apple System Policy rejects it on macOS 15+ (SIGKILL, no console output)\n' >&2
    exit 1
fi

# Cheap to add, and it catches a truncated or partly-written signature that
# would otherwise only surface as a failure to launch.
if ! codesign --verify --deep --strict "$target" >/dev/null 2>&1; then
    printf '\n%s: codesign --verify --deep --strict failed for %s\n' "$me" "$target" >&2
    exit 1
fi

exit 0
