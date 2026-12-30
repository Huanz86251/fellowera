#!/usr/bin/env bash
set -euo pipefail
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Keep mutants out of the working tree. Only the three source files and a
# deterministic test oracle enter the sandbox, with no dependencies to copy.
cp --parents package.json src/pdf/delivery.js src/shared/locale-number.js src/shared/textarea-text.js .github/quality/ranges.mjs "$tmp"
cd "$tmp"
"$root/.github/quality/node_modules/.bin/stryker" run "$root/.github/quality/stryker.config.json"
