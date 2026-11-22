#!/bin/sh
#
# MarkdownBuddy installer - macOS and Linux
#
#   curl -fsSL https://raw.githubusercontent.com/zytor007/Markdownbuddy/main/packaging/install.sh | sh
#
# Environment variables:
#   MB_VERSION=x.y.z     install a specific version (default: the latest release)
#   MB_INSTALL_DIR=DIR   override the install directory
#   MB_REPO=owner/repo   override the source repository
#   MB_SKIP_VERIFY=1     skip checksum verification (NOT recommended)
#
# ---------------------------------------------------------------------------
# Why this script exists in this shape
#
# macOS refuses to open an app that carries the com.apple.quarantine extended
# attribute unless it is signed with a paid Developer ID and notarized by Apple.
# That attribute is attached by *the downloading application* - browsers, mail
# clients, and Homebrew's cask code path. Plain `curl` never attaches it, and
# `tar`/`unzip` never propagate it.
#
# So: installing over this channel gives users a fully native app (real window,
# menu bar, file associations, Dock, Spotlight) at zero signing cost.
#
# Two rules follow, and both are load-bearing:
#
#   1. NEVER use `ditto` to unpack. ditto preserves extended attributes, so it
#      would copy a quarantine flag onto the .app and Gatekeeper would then
#      report "MarkdownBuddy is damaged and can't be opened". Always tar/unzip.
#
#   2. ALWAYS re-apply an explicit ad-hoc signature. Apple silicon requires
#      every executable to carry a signature, and an ad-hoc one is sufficient
#      (no Apple account needed). But a "linker-signed only" binary - the
#      minimal signature the linker adds automatically - is rejected by Apple
#      System Policy on macOS 15+ with
#      "ASP: Security policy would not allow process", and the process is
#      SIGKILLed with no console output. Re-signing here is the safety net.
# ---------------------------------------------------------------------------

set -eu

REPO="${MB_REPO:-zytor007/Markdownbuddy}"
APP_NAME="MarkdownBuddy"
BIN_NAME="markdownbuddy"
REQUESTED_VERSION="${MB_VERSION:-}"
INSTALL_DIR="${MB_INSTALL_DIR:-}"
SKIP_VERIFY="${MB_SKIP_VERIFY:-0}"

# ---------------------------------------------------------------- output ----

if [ -t 2 ]; then
    C_INFO=$(printf '\033[36m'); C_WARN=$(printf '\033[33m')
    C_ERR=$(printf '\033[31m');  C_OFF=$(printf '\033[0m')
else
    C_INFO=''; C_WARN=''; C_ERR=''; C_OFF=''
fi

info() { printf '%s==>%s %s\n' "$C_INFO" "$C_OFF" "$*" >&2; }
warn() { printf '%swarning:%s %s\n' "$C_WARN" "$C_OFF" "$*" >&2; }
die()  { printf '%serror:%s %s\n' "$C_ERR" "$C_OFF" "$*" >&2; exit 1; }

# Help text is embedded, NOT read back out of "$0".
#
# This script is normally executed as `curl ... | sh`, and in that form "$0" is
# the *shell* ("sh"), not this file. The previous implementation ran
# `sed -n '2,11p' "$0"`, which in the piped form tried to open a file named
# `sh` - so `--help` printed nothing at all and exited 0. (Worse: if the user
# happened to have a file called `sh` in the current directory, it printed
# lines out of that.)
#
# Keep the variable list below in sync with the "Environment variables" block
# in the file header.
usage() {
    cat <<'USAGE'
MarkdownBuddy installer - macOS and Linux

  curl -fsSL https://raw.githubusercontent.com/zytor007/Markdownbuddy/main/packaging/install.sh | sh

Environment variables:
  MB_VERSION=x.y.z     install a specific version (default: the latest release)
  MB_INSTALL_DIR=DIR   override the install directory
  MB_REPO=owner/repo   override the source repository
  MB_SKIP_VERIFY=1     skip checksum verification (NOT recommended)
USAGE
    exit 0
}

case "${1:-}" in
    -h|--help) usage ;;
    '') ;;
    *) die "unexpected argument: $1 (this script is configured by environment variables; see --help)" ;;
esac

# ------------------------------------------------------------ http layer ----

if command -v curl >/dev/null 2>&1; then
    HTTP=curl
elif command -v wget >/dev/null 2>&1; then
    HTTP=wget
else
    die "neither curl nor wget is available"
fi

http_get() {
    case "$HTTP" in
        curl) curl -fsSL "$1" ;;
        wget) wget -qO- "$1" ;;
    esac
}

http_download() {
    case "$HTTP" in
        curl) curl -fsSL --retry 3 --retry-delay 2 -o "$2" "$1" ;;
        wget) wget -qO "$2" "$1" ;;
    esac
}

# Resolve the latest tag without touching the GitHub API, so a rate limit or a
# missing token can never break the install.
resolve_latest_version() {
    case "$HTTP" in
        curl)
            FINAL_URL=$(curl -fsSLI -o /dev/null -w '%{url_effective}' \
                "https://github.com/$REPO/releases/latest")
            TAG=${FINAL_URL##*/}
            ;;
        wget)
            TAG=$(http_get "https://github.com/$REPO/releases/latest" 2>/dev/null \
                | sed -n 's/.*releases\/tag\/\([^"]*\)".*/\1/p' | head -n 1)
            ;;
    esac
    printf '%s\n' "${TAG#v}"
}

# -------------------------------------------------------------- platform ----

detect_platform() {
    case "$(uname -s)" in
        Darwin) PLATFORM=macos ;;
        Linux)  PLATFORM=linux ;;
        *) die "unsupported operating system: $(uname -s). This script covers macOS and Linux only." ;;
    esac

    case "$(uname -m)" in
        arm64|aarch64) CPU=aarch64 ;;
        x86_64|amd64)  CPU=x86_64 ;;
        *) die "unsupported CPU architecture: $(uname -m)" ;;
    esac

    case "$PLATFORM-$CPU" in
        macos-aarch64) ASSET="${APP_NAME}_${VERSION}_aarch64-apple-darwin.tar.gz" ;;
        macos-x86_64)  ASSET="${APP_NAME}_${VERSION}_x86_64-apple-darwin.tar.gz" ;;
        linux-x86_64)  ASSET="${APP_NAME}_${VERSION}_amd64.AppImage" ;;
        linux-aarch64) ASSET="${APP_NAME}_${VERSION}_aarch64.AppImage" ;;
    esac
}

# ------------------------------------------------------------- download -----

expected_checksum() {
    awk -v f="$1" '{ n=$2; sub(/^\*/, "", n); if (n==f) { print $1; exit } }' "$TMP_DIR/SHA256SUMS"
}

file_checksum() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        die "no sha256sum or shasum is available; refusing to install an unverifiable download"
    fi
}

download_and_verify() {
    BASE_URL="https://github.com/$REPO/releases/download/v$VERSION"

    info "Downloading $ASSET (v$VERSION, $PLATFORM-$CPU)"
    http_download "$BASE_URL/$ASSET" "$TMP_DIR/$ASSET" \
        || die "download failed: $BASE_URL/$ASSET"

    if [ "$SKIP_VERIFY" = "1" ]; then
        warn "MB_SKIP_VERIFY=1 - checksum verification skipped at your request"
        return 0
    fi

    if ! http_download "$BASE_URL/SHA256SUMS" "$TMP_DIR/SHA256SUMS" 2>/dev/null; then
        die "this release has no SHA256SUMS file; refusing to install an unverifiable download"
    fi

    WANT=$(expected_checksum "$ASSET")
    [ -n "$WANT" ] || die "SHA256SUMS has no entry for $ASSET"
    GOT=$(file_checksum "$TMP_DIR/$ASSET")

    [ "$GOT" = "$WANT" ] || die "checksum mismatch, refusing to install
  expected: $WANT
  actual:   $GOT"

    info "Checksum verified"
}

# ----------------------------------------------------------- macos side -----

adhoc_sign() {
    TARGET_APP="$1"

    if ! command -v codesign >/dev/null 2>&1; then
        warn "codesign is unavailable; if macOS reports the app as damaged, run:"
        warn "  xattr -cr \"$TARGET_APP\""
        return 0
    fi

    if ! codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1; then
        warn "codesign --force --deep --sign - failed"
        warn "if macOS reports the app as damaged, run:"
        warn "  xattr -cr \"$TARGET_APP\" && codesign --force --deep --sign - \"$TARGET_APP\""
        return 0
    fi

    # Reading the signature back is the whole point of this function, and the
    # obvious check is not good enough.
    #
    # `Signature=adhoc` ALONE DOES NOT MEAN WE ARE DONE. A binary carrying only
    # the linker's automatic signature reports `Signature=adhoc` too. The
    # difference lives in the CodeDirectory flags:
    #
    #   CodeDirectory ... flags=0x20002(adhoc,linker-signed)   <- rejected below
    #   CodeDirectory ... flags=0x2(adhoc)                     <- what we want
    #
    # and `codesign --verify --deep --strict` returns 0 for BOTH (measured on
    # macOS 26.5.1 against a clang-built probe), so it cannot be the
    # discriminator either. Asserting `Signature=adhoc` plus a passing
    # `--verify` would therefore have reported "verified" for exactly the case
    # this function exists to catch - and the failure mode is an
    # Apple System Policy SIGKILL on macOS 15+ with no console output.
    #
    # The one reliable signal is that `linker-signed` is gone.
    REPORT=$(codesign -dvvv "$TARGET_APP" 2>&1 || true)

    if printf '%s\n' "$REPORT" | grep -q 'Signature=adhoc' \
        && ! printf '%s\n' "$REPORT" | grep -q 'linker-signed' \
        && codesign --verify --deep --strict "$TARGET_APP" >/dev/null 2>&1; then
        info "Ad-hoc signature applied and verified"
    else
        warn "the app does not carry a full ad-hoc signature"
        warn "Apple System Policy rejects linker-signed binaries on macOS 15+ (SIGKILL, no output)"
        printf '%s\n' "$REPORT" | grep -E 'flags=|Signature=' >&2 || true
        warn "the app was still installed; if it will not start, run:"
        warn "  xattr -cr \"$TARGET_APP\" && codesign --force --deep --sign - \"$TARGET_APP\""
    fi
}

install_macos() {
    DEST_DIR="${INSTALL_DIR:-/Applications}"

    # 显式指定的目录不存在就建出来。以前这里把"不存在"和"不可写"并成同一个
    # 条件，于是 `MB_INSTALL_DIR=~/apps/foo`（还没建）会被**静默忽略**，
    # 装到别的地方去 —— 用户明确说了要装哪儿，就该装哪儿。
    [ -d "$DEST_DIR" ] || mkdir -p "$DEST_DIR" 2>/dev/null || true

    if [ ! -d "$DEST_DIR" ] || [ ! -w "$DEST_DIR" ]; then
        warn "$DEST_DIR is not writable, falling back to $HOME/Applications"
        DEST_DIR="$HOME/Applications"
        mkdir -p "$DEST_DIR"
    fi

    STAGE_DIR=$(mktemp -d "$DEST_DIR/.markdownbuddy.XXXXXX")
    info "Extracting"
    tar -xzf "$TMP_DIR/$ASSET" -C "$STAGE_DIR"
    SRC_APP="$STAGE_DIR/$APP_NAME.app"
    [ -d "$SRC_APP" ] || die "the archive did not contain $APP_NAME.app"
    xattr -cr "$SRC_APP" 2>/dev/null || true
    adhoc_sign "$SRC_APP"

    # Both bundles are on the destination volume. Exchange them without a
    # moment when the installed app is missing, even if the process is killed.
    # On volumes without exchange support use Foundation's replacement API.
    osascript -l JavaScript - "$SRC_APP" "$DEST_DIR/$APP_NAME.app" <<'REPLACE'
ObjC.import('Foundation')
ObjC.bindFunction('renamex_np', ['int', ['string', 'string', 'unsigned int']])
function run([source, destination]) {
    const files = $.NSFileManager.defaultManager
    const renameExclusive = 4  // RENAME_EXCL
    const renameSwap = 2       // RENAME_SWAP
    if ($.renamex_np(source, destination, renameExclusive) === 0 ||
        $.renamex_np(source, destination, renameSwap) === 0) return

    if (!files.fileExistsAtPath(destination)) {
        if (files.moveItemAtPathToPathError(source, destination, Ref())) return
    } else if (files.replaceItemAtURLWithItemAtURLBackupItemNameOptionsResultingItemURLError(
        $.NSURL.fileURLWithPath(destination), $.NSURL.fileURLWithPath(source),
        $(), $.NSFileManagerItemReplacementUsingNewMetadataOnly, Ref(), Ref())) return
    throw Error('Could not install the application at ' + destination)
}
REPLACE
    info "Installed to $DEST_DIR/$APP_NAME.app"
    printf '\n  Open it with:\n    open "%s/%s.app"\n\n' "$DEST_DIR" "$APP_NAME" >&2
}

# ----------------------------------------------------------- linux side -----

# Escape key-file values before writing an XDG desktop entry. Quoted Exec
# arguments also have a command-line quoting layer and literal field codes.
desktop_string() {
    awk 'NR > 1 { printf "\\n" }
         {
             for (i = 1; i <= length($0); i++) {
                 c = substr($0, i, 1)
                 if (c == "\\") printf "\\\\"
                 else if (c == "\r") printf "\\r"
                 else if (c == "\t") printf "\\t"
                 else printf "%s", c
             }
         }'
}

desktop_exec_arg() {
    printf '"'
    printf '%s\n' "$1" | sed 's/[\\"`$]/\\&/g; s/%/%%/g' | desktop_string
    printf '"'
}

install_linux() {
    BIN_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
    APP_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/markdownbuddy"
    DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"

    mkdir -p "$BIN_DIR" "$APP_HOME" "$DESKTOP_DIR"
    STAGE_DIR=$(mktemp -d "$APP_HOME/.markdownbuddy.XXXXXX")
    mv "$TMP_DIR/$ASSET" "$STAGE_DIR/$BIN_NAME.AppImage"
    chmod +x "$STAGE_DIR/$BIN_NAME.AppImage"
    # Desktop entry - this is also what registers the file association for
    # text/markdown, so double-clicking a .md offers MarkdownBuddy.
    # GLib resolves argv[0] before expanding field codes. Use a fixed command
    # so even a literal percent in the payload path works. The path and %F
    # become positional arguments, never shell source.
    launch=$(desktop_exec_arg 'exec "$0" "$@"')
    image_arg=$(desktop_exec_arg "$APP_HOME/$BIN_NAME.AppImage")
    try_exec=$(printf '%s\n' "$APP_HOME/$BIN_NAME.AppImage" | desktop_string)
    cat > "$STAGE_DIR/$BIN_NAME.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$APP_NAME
Comment=Read and edit Markdown with first-class tables and diagrams
Exec=/bin/sh -c $launch $image_arg %F
TryExec=$try_exec
Icon=$BIN_NAME
Terminal=false
Categories=Utility;TextEditor;Office;
MimeType=text/markdown;
Keywords=markdown;editor;reader;
StartupWMClass=markdownbuddy
EOF
    # Link/desktop registration may fail in an existing read-only directory.
    # Keep the previously installed executable live until registration succeeds.
    ln -sfT "$APP_HOME/$BIN_NAME.AppImage" "$BIN_DIR/$BIN_NAME"
    mv -fT "$STAGE_DIR/$BIN_NAME.desktop" "$DESKTOP_DIR/$BIN_NAME.desktop"
    mv -fT "$STAGE_DIR/$BIN_NAME.AppImage" "$APP_HOME/$BIN_NAME.AppImage"
    info "Installed to $APP_HOME/$BIN_NAME.AppImage"
    info "Linked $BIN_DIR/$BIN_NAME"
    info "Desktop entry written"

    # Optional icon. Missing icon is not fatal - the entry still works.
    icon_sum=''
    if [ "$SKIP_VERIFY" != "1" ]; then icon_sum=$(expected_checksum "$APP_NAME.png"); fi
    if [ "$SKIP_VERIFY" = "1" ] || [ -n "$icon_sum" ]; then
        if http_download "$BASE_URL/$APP_NAME.png" "$TMP_DIR/icon.png" 2>/dev/null; then
            if [ "$SKIP_VERIFY" != "1" ] && [ "$(file_checksum "$TMP_DIR/icon.png")" != "$icon_sum" ]; then
                warn "desktop icon checksum mismatch; skipping the icon"
            elif ! (mkdir -p "$ICON_DIR" && cp "$TMP_DIR/icon.png" "$ICON_DIR/$BIN_NAME.png"); then
                warn "could not install the optional desktop icon"
            fi
        fi
    fi

    command -v update-desktop-database >/dev/null 2>&1 \
        && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true

    case ":$PATH:" in
        *":$BIN_DIR:"*) ;;
        *) warn "$BIN_DIR is not on your PATH; add it to your shell profile" ;;
    esac

    printf '\n  Run it with:\n    %s\n' "$BIN_NAME" >&2
    printf '  To make it the default handler for .md files:\n' >&2
    printf '    xdg-mime default %s.desktop text/markdown\n\n' "$BIN_NAME" >&2
}

# ------------------------------------------------------------------ main ----

VERSION="$REQUESTED_VERSION"
if [ -z "$VERSION" ]; then
    info "Resolving the latest release"
    VERSION=$(resolve_latest_version)
fi
[ -n "$VERSION" ] || die "could not determine the version; pass MB_VERSION=x.y.z"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/markdownbuddy.XXXXXX")
STAGE_DIR=''
cleanup() {
    rm -rf "$TMP_DIR"
    if [ -n "$STAGE_DIR" ]; then rm -rf "$STAGE_DIR"; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

detect_platform
download_and_verify

case "$PLATFORM" in
    macos) install_macos ;;
    linux) install_linux ;;
esac

info "Done. MarkdownBuddy v$VERSION is installed."
