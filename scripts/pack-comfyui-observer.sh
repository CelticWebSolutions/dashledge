#!/usr/bin/env bash
# Packs the Dashledge observer custom node for ComfyUI as one ZIP:
#
#   dashledge_observer/__init__.py
#   dashledge_observer/pyproject.toml
#   dashledge_observer/README.md   (integrations/comfyui-observer/README.md)
#   dashledge_observer/LICENSE     (the repository's LICENSE)
#
# Unzipped into ComfyUI's custom_nodes folder, it leaves exactly one folder there.
# .github/workflows/comfyui-observer.yml attaches the ZIP to each release as
# dashledge-comfyui-observer.zip.
#
# Usage: scripts/pack-comfyui-observer.sh <source checkout> <output.zip>
# The source checkout is the repository at the release's tag; it may be an older one
# than the checkout this script runs from.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <source checkout> <output.zip>" >&2
  exit 2
fi
src="$(cd "$1" && pwd)"
out="$2"
node="$src/integrations/comfyui-observer/dashledge_observer"

for f in "$node/__init__.py" "$src/integrations/comfyui-observer/README.md" "$src/LICENSE"; do
  if [[ ! -f "$f" ]]; then
    echo "Missing $f" >&2
    exit 1
  fi
done

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/dashledge_observer"
# The node's own files, without Python caches or Finder litter.
(cd "$node" && find . -type f ! -path '*/__pycache__/*' ! -name '*.pyc' ! -name '.DS_Store' -print0) |
  while IFS= read -r -d '' f; do
    mkdir -p "$stage/dashledge_observer/$(dirname "$f")"
    cp "$node/$f" "$stage/dashledge_observer/$f"
  done
cp "$src/integrations/comfyui-observer/README.md" "$stage/dashledge_observer/README.md"
cp "$src/LICENSE" "$stage/dashledge_observer/LICENSE"

mkdir -p "$(dirname "$out")"
out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"
rm -f "$out"
(cd "$stage" && zip -q -X -r "$out" dashledge_observer)
echo "Packed $out"
