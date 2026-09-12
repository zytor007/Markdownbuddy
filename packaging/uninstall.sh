#!/bin/sh
#
# MarkdownBuddy uninstaller - macOS and Linux
#
#   curl -fsSL https://raw.githubusercontent.com/markdownbuddy/markdownbuddy/main/packaging/uninstall.sh | sh
#
# By default user data (settings, session, cache) is preserved. Pass
# MB_PURGE=1 to remove it as well. The app itself offers the same choice
# before it uninstalls, so this is only needed for scripted removal.
#
# Environment variables:
#   MB_PURGE=1   also delete settings and cached data

set -eu

APP_NAME="MarkdownBuddy"
BIN_NAME="markdownbuddy"
PURGE="${MB_PURGE:-0}"

if [ -t 2 ]; then
    C_INFO=$(printf '\033[36m'); C_WARN=$(printf '\033[33m'); C_OFF=$(printf '\033[0m')
else
    C_INFO=''; C_WARN=''; C_OFF=''
fi
info() { printf '%s==>%s %s\n' "$C_INFO" "$C_OFF" "$*" >&2; }
warn() { printf '%swarning:%s %s\n' "$C_WARN" "$C_OFF" "$*" >&2; }

remove() {
    [ -e "$1" ] || return 0
    rm -rf "$1"
    info "Removed $1"
}

case "${1:-}" in
    -h|--help)
        # 与 install.sh 同样的理由：帮助文本必须内嵌。
        # 这个脚本的正常用法是 `curl ... | sh`，那时 "$0" 是 shell（"sh"）
        # 而不是脚本本身，读 "$0" 只会打印不出任何东西然后退出 0。
        cat <<'USAGE'
MarkdownBuddy uninstaller - macOS and Linux

  curl -fsSL https://raw.githubusercontent.com/markdownbuddy/markdownbuddy/main/packaging/uninstall.sh | sh

By default user data (settings, session, cache) is preserved.

Environment variables:
  MB_PURGE=1   also delete settings and cached data
USAGE
        exit 0
        ;;
esac

case "$(uname -s)" in
    Darwin)
        remove "/Applications/$APP_NAME.app"
        remove "$HOME/Applications/$APP_NAME.app"

        if [ "$PURGE" = "1" ]; then
            remove "$HOME/Library/Application Support/com.markdownbuddy.app"
            remove "$HOME/Library/Caches/com.markdownbuddy.app"
            remove "$HOME/Library/Preferences/com.markdownbuddy.app.plist"
            remove "$HOME/Library/Saved Application State/com.markdownbuddy.app.savedState"
        fi
        ;;
    Linux)
        remove "$HOME/.local/bin/$BIN_NAME"
        remove "${XDG_DATA_HOME:-$HOME/.local/share}/markdownbuddy"
        remove "${XDG_DATA_HOME:-$HOME/.local/share}/applications/$BIN_NAME.desktop"
        remove "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps/$BIN_NAME.png"

        if [ "$PURGE" = "1" ]; then
            remove "${XDG_CONFIG_HOME:-$HOME/.config}/com.markdownbuddy.app"
            remove "${XDG_CACHE_HOME:-$HOME/.cache}/com.markdownbuddy.app"
        fi

        command -v update-desktop-database >/dev/null 2>&1 \
            && update-desktop-database "${XDG_DATA_HOME:-$HOME/.local/share}/applications" \
                >/dev/null 2>&1 || true
        ;;
    *)
        warn "unsupported operating system: $(uname -s)"
        exit 1
        ;;
esac

if [ "$PURGE" != "1" ]; then
    info "Your settings and data were kept. Re-run with MB_PURGE=1 to delete them."
fi

info "Done."
