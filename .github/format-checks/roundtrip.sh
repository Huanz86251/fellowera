#!/usr/bin/env bash
# Use a fresh reader and a private directory for each synthetic export.
set -euo pipefail
case "${1-}" in
  dxf|pptx|drawing|graphml|pdf-nav|pdf-table|docx|sheet|scan) checks=".github/$1-checks" ;;
  *) echo 'Unknown document check.' >&2; exit 2 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/files"
python3 -m venv "$work/reader"
python="$work/reader/bin/python"
"$python" -m pip install --disable-pip-version-check --only-binary=:all: --no-deps --require-hashes \
  -r "$checks/requirements.txt"
"$python" -m pip check
export HOME="$work"
case "$1" in
  dxf|pptx)
    node "$checks/export.mjs" "$work/files"
    "$python" -I "$checks/check.py" "$work/files"
    if [[ $1 == dxf ]]; then "$python" -I "$checks/delivery.py"; fi
    ;;
  drawing)
    "$python" -I "$checks/legacy-xmind.py"
    ;;
  pdf-table)
    "$python" -I "$checks/check.py"
    "$python" -I "$checks/contents.py"
    ;;
  pdf-nav)
    "$python" -I "$checks/check.py"
    "$python" -I "$checks/web-links.py"
    "$python" -I .github/format-checks/rtf-locales.py
    node .github/format-checks/pdf-attachments.mjs "$python"
    ;;
  sheet)
    "$python" -I "$checks/check.py"
    "$python" -I "$checks/contacts.py"
    "$python" -I "$checks/layout.py"
    "$python" -I "$checks/visible.py"
    ;;
  *) "$python" -I "$checks/check.py" ;;
esac
