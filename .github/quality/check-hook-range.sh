#!/usr/bin/env bash
# The first of two commits introduces a missing dependency. A check limited
# to the last commit must see it as old, while a full push must reject it.
set -euo pipefail
checker="$PWD/.github/quality/hooks.mjs"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GITHUB_ACTIONS=true
git init -q -b main "$tmp/source"
cd "$tmp/source"
git config user.name Test
git config user.email test@example.invalid
mkdir src
echo 'export function useExample() { return true; }' >src/useExample.js
echo 'export function Reader({ title }) { useEffect(() => { document.title = title; }, [title]); }' >src/Reader.jsx
git add src
git commit -qm 'Baseline'
base=$(git rev-parse HEAD)
sed -i 's/\[title\]/[]/' src/Reader.jsx
git commit -qam 'Omit title'
git commit --allow-empty -qm 'Unrelated change'
git clone -q --no-local --depth=2 "$tmp/source" "$tmp/checkout"
cd "$tmp/checkout"
STRATA_HOOK_BASE='' node "$checker" >"$tmp/parent.log" 2>&1
grep -Fq 'warnings: 1, added: 0' "$tmp/parent.log"
if STRATA_HOOK_BASE="$base" node "$checker" >"$tmp/push.log" 2>&1; then
  echo 'Missed the hook warning in the first commit of the push.' >&2
  exit 1
fi
grep -Fq 'New hook dependency warning src/Reader.jsx' "$tmp/push.log"
grep -Fq 'warnings: 1, added: 1' "$tmp/push.log"
echo 'Detected the first commit warning in a shallow two-commit push.'
