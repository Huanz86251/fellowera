#!/usr/bin/env bash
set -euo pipefail
reader=$(mktemp -d)
trap 'rm -rf -- "$reader"' EXIT
curl -fsS --retry 2 --max-time 40 --max-filesize 5000000 https://registry.npmjs.org/exceljs/-/exceljs-4.4.0.tgz -o "$reader/exceljs.tgz"
echo "8adac13d192ce80e11304732d3ab96708b2c64bb54771b5da4f946e5eea55a18  $reader/exceljs.tgz" | sha256sum -c -
tar -xOzf "$reader/exceljs.tgz" package/dist/exceljs.min.js > "$reader/reader.cjs"
node .github/sheet-checks/drawio.mjs |
  env -i PATH="$PATH" node --permission --allow-fs-read="$reader/reader.cjs" .github/sheet-checks/exceljs.mjs "$reader/reader.cjs"
