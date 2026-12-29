#!/usr/bin/env bash
set -euo pipefail

# Fetch the standalone LPPL script instead of the full TeX Live utilities bundle.
reader=$(mktemp)
trap 'rm -f "$reader"' EXIT
digest=563049292e565808e78df75703a966c0064b9a956cb07edb65236eee0007fb90
# Prefer the immutable TeX Live copy. A mirror can replace an unavailable source,
# but a checksum mismatch or a failed comparison must stop the check.
revision=219420e51c0411977e8cff0fceb7e682f80cbf60
sources=(
  "raw.githubusercontent.com/TeX-Live/texlive-source/$revision/texk/texlive/linked_scripts/texcount"
  mirrors.mit.edu/CTAN/support/texcount
  ctan.math.illinois.edu/support/texcount
)
for source in "${sources[@]}"; do
  if curl -fsS --connect-timeout 8 --max-time 30 --max-filesize 200000 \
    "https://$source/texcount.pl" -o "$reader"; then
    echo "$digest  $reader" | sha256sum -c -
    node .github/lesson-checks/texcount.mjs "$reader"
    exit 0
  fi
done
echo 'Could not download TeXcount from TeX Live or either CTAN mirror.' >&2
exit 1
