#!/usr/bin/env bash
# Build DSPet's Rust engine and install the GUI addon into OpenCode Desktop.
#
# Usage:
#   scripts/install.sh [--data-dir DIR] [--no-build]
#
# The plugin is copied to <data>/plugins/dspet and the Rust binary to
# <data>/plugin-data/dspet/bin/dspet-core[.exe]. On macOS the stable app's data
# folder is ~/Library/Application Support/rune-opencode.stable.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR=""
BUILD=1

while [ $# -gt 0 ]; do
  case "$1" in
    --data-dir)
      DATA_DIR="${2:-}"
      shift 2
      ;;
    --data-dir=*)
      DATA_DIR="${1#*=}"
      shift
      ;;
    --no-build)
      BUILD=0
      shift
      ;;
    -h|--help)
      sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "install.sh: unknown option: $1" >&2
      exit 2
      ;;
  esac
done

find_data_dir() {
  if [ -n "${OPENCODE_RUNE_DATA_DIR:-}" ]; then
    printf '%s\n' "$OPENCODE_RUNE_DATA_DIR"
    return
  fi
  if [ -n "${RUNE_DIRS_ROOT:-}" ]; then
    printf '%s\n' "$RUNE_DIRS_ROOT/data/rune-opencode"
    return
  fi
  local os
  os="$(uname -s)"
  local candidates=()
  if [ "$os" = "Darwin" ]; then
    local support="$HOME/Library/Application Support"
    candidates=(
      "$support/rune-opencode.stable"
      "$support/rune-opencode.beta"
      "$support/rune-opencode"
    )
    local existing=()
    local c
    for c in "${candidates[@]}"; do
      [ -d "$c" ] && existing+=("$c")
    done
    if [ "${#existing[@]}" -eq 0 ]; then
      printf '%s\n' "$support/rune-opencode.stable"
      return
    fi
    for c in "${existing[@]}"; do
      if [ -f "$c/opencode.sqlite" ] || [ -d "$c/plugins" ] || [ -d "$c/plugin-data" ]; then
        printf '%s\n' "$c"
        return
      fi
    done
    printf '%s\n' "${existing[0]}"
    return
  fi
  local base
  if [ "$os" = "MINGW"* ] || [ "$os" = "MSYS"* ] || [ "$os" = "CYGWIN"* ]; then
    base="${APPDATA:-$HOME/AppData/Roaming}"
  else
    base="${XDG_DATA_HOME:-$HOME/.local/share}"
  fi
  candidates=(
    "$base/rune-opencode.stable"
    "$base/rune-opencode.beta"
    "$base/rune-opencode"
  )
  local c
  for c in "${candidates[@]}"; do
    if [ -d "$c" ]; then
      printf '%s\n' "$c"
      return
    fi
  done
  printf '%s\n' "$base/rune-opencode"
}

if [ -z "$DATA_DIR" ]; then
  DATA_DIR="$(find_data_dir)"
fi

echo "DSPet install target: $DATA_DIR"

if [ "$BUILD" -eq 1 ]; then
  echo "Building dspet-core (release)…"
  (cd "$ROOT" && cargo build --release -p dspet-core)
fi

BIN="$ROOT/target/release/dspet-core"
EXE="dspet-core"
if [ -f "${BIN}.exe" ]; then
  BIN="${BIN}.exe"
  EXE="dspet-core.exe"
fi
if [ ! -x "$BIN" ]; then
  echo "install.sh: release binary not found at $BIN (run without --no-build)" >&2
  exit 1
fi

PLUGIN_DIR="$DATA_DIR/plugins/dspet"
DATA_TARGET="$DATA_DIR/plugin-data/dspet"
BIN_DIR="$DATA_TARGET/bin"

mkdir -p "$DATA_DIR/plugins" "$BIN_DIR"
rm -rf "$PLUGIN_DIR"
mkdir -p "$PLUGIN_DIR"
cp -R "$ROOT/gui/." "$PLUGIN_DIR/"
# Never ship local editor or OS junk inside the plugin folder.
find "$PLUGIN_DIR" -name '.DS_Store' -delete 2>/dev/null || true

cp "$BIN" "$BIN_DIR/$EXE"
chmod 755 "$BIN_DIR/$EXE"

echo "Installed plugin:  $PLUGIN_DIR"
echo "Installed binary:  $BIN_DIR/$EXE"
echo
echo "Next steps:"
echo "  1. Restart OpenCode Desktop once so it scans the new plugin folder."
echo "  2. Open Settings → Extensions → Plugins, enable DSPet and approve"
echo "     its capabilities (process, server-write)."
echo "  3. The whale-maid pet appears in the top-right of the window."
echo "     Double-click her to chat, right-click for actions and settings."
