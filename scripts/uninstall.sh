#!/usr/bin/env bash
# Remove the DSPet plugin and its Rust sidecar. User data (config, notes,
# to-dos, chat memory) is kept unless --purge is passed.
set -euo pipefail

DATA_DIR=""
PURGE=0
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
    --purge)
      PURGE=1
      shift
      ;;
    -h|--help)
      sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "uninstall.sh: unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$DATA_DIR" ]; then
  if [ -n "${OPENCODE_RUNE_DATA_DIR:-}" ]; then
    DATA_DIR="$OPENCODE_RUNE_DATA_DIR"
  elif [ -n "${RUNE_DIRS_ROOT:-}" ]; then
    DATA_DIR="$RUNE_DIRS_ROOT/data/rune-opencode"
  elif [ "$(uname -s)" = "Darwin" ]; then
    DATA_DIR="$HOME/Library/Application Support/rune-opencode.stable"
    for c in "$HOME/Library/Application Support/rune-opencode.beta" "$HOME/Library/Application Support/rune-opencode"; do
      if [ ! -d "$DATA_DIR" ] && [ -d "$c" ]; then DATA_DIR="$c"; fi
    done
  elif [ "$(uname -s)" = "MINGW"* ] || [ "$(uname -s)" = "MSYS"* ] || [ "$(uname -s)" = "CYGWIN"* ]; then
    DATA_DIR="${APPDATA:-$HOME/AppData/Roaming}/rune-opencode.stable"
  else
    DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/rune-opencode.stable"
  fi
fi

rm -rf "$DATA_DIR/plugins/dspet"
rm -f "$DATA_DIR/plugin-data/dspet/bin/dspet-core" "$DATA_DIR/plugin-data/dspet/bin/dspet-core.exe"
if [ "$PURGE" -eq 1 ]; then
  rm -rf "$DATA_DIR/plugin-data/dspet"
  echo "Removed plugin, sidecar and user data."
else
  echo "Removed plugin and sidecar. User data kept in $DATA_DIR/plugin-data/dspet (use --purge to delete)."
fi
