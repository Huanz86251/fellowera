#!/usr/bin/env bash
set -euo pipefail
lint=.github/quality/node_modules/.bin/lockfile-lint
rules=(--allowed-hosts npm --validate-https --validate-integrity-strict --validate-package-names)
# SheetJS publishes this exact tarball separately from the npm registry.
"$lint" --path package-lock.json "${rules[@]}" --allowed-urls https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
for lock in .github/*/package-lock.json; do
  "$lint" --path "$lock" "${rules[@]}"
done
