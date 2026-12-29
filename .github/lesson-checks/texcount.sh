#!/usr/bin/env bash
set -euo pipefail

# Fetch the standalone LPPL script instead of the full TeX Live utilities bundle.
reader=$(mktemp)
trap 'rm -f "$reader"' EXIT
digest=563049292e565808e78df75703a966c0064b9a956cb07edb65236eee0007fb90
for mirror in mirrors.mit.edu/CTAN ctan.math.illinois.edu; do
  if curl -fsS --connect-timeout 8 --max-time 30 --max-filesize 200000 \
    "https://$mirror/support/texcount/texcount.pl" -o "$reader"; then
    echo "$digest  $reader" | sha256sum -c -
    node .github/lesson-checks/texcount.mjs "$reader"
    exit 0
  fi
done
echo 'Could not download TeXcount from either CTAN mirror.' >&2
exit 1
