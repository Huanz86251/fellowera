#!/usr/bin/env bash
# Use a fresh reader and a private directory for each synthetic export.
set -euo pipefail
case "${1-}" in
  dxf|pptx) checks=".github/$1-checks" ;;
  *) echo 'Expected dxf or pptx.' >&2; exit 2 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/files"
python3 -m venv "$work/reader"
python="$work/reader/bin/python"
"$python" -m pip install --disable-pip-version-check --only-binary=:all: --no-deps --require-hashes \
  -r "$checks/requirements.txt"
"$python" -m pip check
node "$checks/export.mjs" "$work/files"
HOME="$work" "$python" -I "$checks/check.py" "$work/files"
