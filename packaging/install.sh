#!/bin/sh
#
# MarkdownBuddy installer - macOS and Linux
#
#   curl -fsSL https://raw.githubusercontent.com/markdownbuddy/markdownbuddy/main/packaging/install.sh | sh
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

REPO="${MB_REPO:-markdownbuddy/markdownbuddy}"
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

usage() {
    sed -n '2,11p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//' || true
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
        warn "this release has no SHA256SUMS file - cannot verify the download"
        return 0
    fi

    WANT=$(awk -v f="$ASSET" '{ n=$2; sub(/^\*/, "", n); if (n==f) { print $1; exit } }' \
        "$TMP_DIR/SHA256SUMS")
    [ -n "$WANT" ] || die "SHA256SUMS has no entry for $ASSET"

    if command -v sha256sum >/dev/null 2>&1; then
        GOT=$(sha256sum "$TMP_DIR/$ASSET" | awk '{print $1}')
    elif command -v shasum >/dev/null 2>&1; then
        GOT=$(shasum -a 256 "$TMP_DIR/$ASSET" | awk '{print $1}')
    else
        warn "no sha256sum or shasum on this system - cannot verify the download"
        return 0
    fi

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

    if codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1 \
        && codesign -dvvv "$TARGET_APP" 2>&1 | grep -q 'Signature=adhoc'; then
        info "Ad-hoc signature applied and verified"
    else
        warn "could not apply an ad-hoc signature"
        warn "if macOS reports the app as damaged, run:"
        warn "  xattr -cr \"$TARGET_APP\" && codesign --force --deep --sign - \"$TARGET_APP\""
    fi
}

install_macos() {
    info "Extracting"
    # tar, never ditto - see the header comment.
    tar -xzf "$TMP_DIR/$ASSET" -C "$TMP_DIR"

    SRC_APP="$TMP_DIR/$APP_NAME.app"
    [ -d "$SRC_APP" ] || die "the archive did not contain $APP_NAME.app"

    # Defensive: covers the case where the user had already downloaded this
    # same archive with a browser before running the script.
    xattr -cr "$SRC_APP" 2>/dev/null || true

    adhoc_sign "$SRC_APP"

    DEST_DIR="${INSTALL_DIR:-/Applications}"
    if [ ! -d "$DEST_DIR" ] || [ ! -w "$DEST_DIR" ]; then
        DEST_DIR="$HOME/Applications"
        warn "/Applications is not writable, falling back to $HOME/Applications"
        mkdir -p "$DEST_DIR"
    fi

    rm -rf "$DEST_DIR/$APP_NAME.app"
    mv "$SRC_APP" "$DEST_DIR/$APP_NAME.app"
    info "Installed to $DEST_DIR/$APP_NAME.app"
    printf '\n  Open it with:\n    open "%s/%s.app"\n\n' "$DEST_DIR" "$APP_NAME" >&2
}

# ----------------------------------------------------------- linux side -----

install_linux() {
    BIN_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
    APP_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/markdownbuddy"
    DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"

    mkdir -p "$BIN_DIR" "$APP_HOME"
    mv "$TMP_DIR/$ASSET" "$APP_HOME/$BIN_NAME.AppImage"
    chmod +x "$APP_HOME/$BIN_NAME.AppImage"
    ln -sf "$APP_HOME/$BIN_NAME.AppImage" "$BIN_DIR/$BIN_NAME"
    info "Installed to $APP_HOME/$BIN_NAME.AppImage"
    info "Linked $BIN_DIR/$BIN_NAME"

    # Desktop entry - this is also what registers the file association for
    # text/markdown, so double-clicking a .md offers MarkdownBuddy.
    mkdir -p "$DESKTOP_DIR"
    cat > "$DESKTOP_DIR/$BIN_NAME.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=$APP_NAME
Comment=Read and edit Markdown with first-class tables and diagrams
Exec=$APP_HOME/$BIN_NAME.AppImage %F
TryExec=$APP_HOME/$BIN_NAME.AppImage
Icon=$BIN_NAME
Terminal=false
Categories=Utility;TextEditor;Office;
MimeType=text/markdown;
Keywords=markdown;editor;reader;
StartupWMClass=markdownbuddy
EOF
    info "Desktop entry written"

    # Optional icon. Missing icon is not fatal - the entry still works.
    if http_download "https://github.com/$REPO/releases/download/v$VERSION/$APP_NAME.png" \
        "$TMP_DIR/icon.png" 2>/dev/null; then
        mkdir -p "$ICON_DIR"
        cp "$TMP_DIR/icon.png" "$ICON_DIR/$BIN_NAME.png"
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
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

detect_platform
download_and_verify

case "$PLATFORM" in
    macos) install_macos ;;
    linux) install_linux ;;
esac

info "Done. MarkdownBuddy v$VERSION is installed."
