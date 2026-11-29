#!/bin/sh
# Screenshot one demo page at the Edge's real 2560x720, headless.
# usage: site/tools/shot.sh <built-dir> <page-id> <out.png> [wait-ms]
# Serves <built-dir> on a free port, opens demo.html?page=<id>&full=1, waits, saves the PNG.
set -e
dir=$1; page=$2; png=$3; wait=${4:-6000}
port=$(python3 -c 'import socket;s=socket.socket();s.bind(("",0));print(s.getsockname()[1])')
python3 -m http.server "$port" --directory "$dir" >/dev/null 2>&1 & srv=$!
trap 'kill $srv 2>/dev/null' EXIT
sleep 0.6
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars \
  --user-data-dir="$(mktemp -d)" --window-size=2560,720 --virtual-time-budget="$wait" \
  --screenshot="$png" "http://localhost:$port/demo.html?page=$page&full=1" >/dev/null 2>&1
echo "$png"
