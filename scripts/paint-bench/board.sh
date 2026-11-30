#!/bin/sh
# Benchmark of the board engine (5,000 elements). Linux only; needs gcc, the webkit2gtk-4.1
# development files and the repository's node modules. Opens a window for ~7 s per run.
#
#   scripts/paint-bench/board.sh [task-master.AppImage] [mode:zoom ...]
#
# Modes: pan, redraw, zoom, drag, ink, live (five others on the board). Runs on the system WebKitGTK, or on the one bundled in the
# AppImage if given. Prints, per run, the first frame (the board's elements loaded and drawn),
# then the frame times while drawing (16.7 ms = 60 fps; the budget is 33 ms on the CPU path).
# See docs/rendering-performance.md, also for running it in a Nix shell.
set -eu
here=$(realpath "$(dirname "$0")")
appimage=
case ${1:-} in
  *.AppImage) appimage=$(realpath "$1"); shift ;;
esac
[ $# -gt 0 ] || set -- pan:1 pan:0.5 pan:0.1 redraw:0.1 zoom:1 drag:0.5 ink:1 live:0.5
work=${XDG_CACHE_HOME:-$HOME/.cache}/task-master-paint-bench
mkdir -p "$work"
export PAINT_BENCH_DIR="$here" LC_ALL=C

if [ ! -x "$work/harness" ] || [ "$here/harness.c" -nt "$work/harness" ]; then
  # shellcheck disable=SC2046
  gcc -O1 -o "$work/harness" "$here/harness.c" $(pkg-config --cflags --libs webkit2gtk-4.1 gtk+-3.0)
fi
BOARD_BENCH_OUT=$work pnpm -C "$here/../../apps/desktop" exec vite build \
  -c "$here/board.config.mjs" > /dev/null
printf '<!doctype html><meta charset="utf-8"><body><script src="board.js"></script>' \
  > "$work/board.html"

run() { # mode:zoom, then env arguments before the harness
  page="file://$work/board.html?mode=${1%%:*}&z=${1#*:}"; shift
  env "$@" "$work/harness" "$page" 2>/dev/null | tail -1
}

for spec in "$@"; do
  if [ -z "$appimage" ]; then
    run "$spec"
    continue
  fi
  # Extract once per AppImage; its WebKit finds its helper processes relative to usr/.
  dir="$work/appimage-$(stat -c %Y "$appimage")"
  root="$dir/squashfs-root"
  if [ ! -d "$root" ]; then
    mkdir -p "$dir" && env -C "$dir" "$appimage" --appimage-extract > /dev/null
  fi
  run "$spec" -C "$root/usr" LD_LIBRARY_PATH="$root/usr/lib:$root/usr/lib/x86_64-linux-gnu" \
    GTK_PATH="$root/usr/lib/gtk-3.0" GIO_MODULE_DIR="$root/usr/lib/gio/modules" \
    GDK_PIXBUF_MODULE_FILE="$root/usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache" \
    GTK_THEME=Adwaita:light
done
