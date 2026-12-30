#!/usr/bin/env bash
# Ask the pinned Playwright CLI which packages it would simulate installing.
# Record only the package names in an isolated dry run. No command output is
# evaluated. The real, signed downloads and installation use the reader helper.
set -euo pipefail
case "$*" in
  chromium|'firefox webkit') ;;
  *) exit 2 ;;
esac
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cat >"$tmp/apt-get" <<'CAPTURE'
#!/usr/bin/env bash
set -euo pipefail
[[ $# -gt 3 && $1 == install && $2 == -s && $3 == --no-install-recommends ]] || exit 2
shift 3
printf '%s\n' "$@" > "$PACKAGE_LIST"
CAPTURE
chmod 700 "$tmp/apt-get"
# Do not print Playwright's simulated installation status as a real result.
PACKAGE_LIST="$tmp/packages" PATH="$tmp:$PATH" \
  node node_modules/@playwright/test/cli.js install-deps --dry-run "$@" >"$tmp/plan"
mapfile -t packages <"$tmp/packages"
(( ${#packages[@]} > 0 )) || exit 2
for package in "${packages[@]}"; do
  [[ $package =~ ^[a-z0-9][a-z0-9.+-]+$ ]] || exit 2
done
echo "Installing ${#packages[@]} system packages for $*."
bash .github/quality/install-readers.sh --update "${packages[@]}"
