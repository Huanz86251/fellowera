#!/usr/bin/env bash
# Exercise the deadline and failures without contacting a mirror or running apt.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cat > "$tmp/sudo" <<'MOCK'
#!/usr/bin/env bash
set -eu
if [[ $1 == rm ]]; then
  [[ $4 == /tmp/fellowera-apt.???????? ]] || exit 94
  rm -rf -- "$4"
  exit
fi
if [[ $1 == apt-get ]]; then
  if [[ -n ${EXPECT_BROWSER:-} ]]; then
    [[ " $* " == *" xvfb "* ]] || exit 90
    if [[ $EXPECT_BROWSER == chromium ]]; then
      [[ " $* " == *" libnss3 "* ]] || exit 91
    else
      [[ " $* " == *" libgtk-4-1 "* ]] || exit 92
    fi
  fi
  [[ $* == *--no-download* ]] || exit 95
  echo install >>"$TRACE"
  exit "$INSTALL"
fi
[[ $1 == timeout && $4 == apt-get ]] || exit 96
step=download
if [[ $* == *' update' ]]; then step=update; fi
if [[ $3 == 180s ]]; then
  [[ $* == *Dir::Etc::sourcelist=* && $* == *Dir::State::lists=* ]] || exit 97
  echo "retry-$step" >>"$TRACE"
  exit "$RETRY"
fi
echo "$step" >>"$TRACE"
if [[ $step == update ]]; then exit "$UPDATE"; fi
exit "$DOWNLOAD"
MOCK
cat > "$tmp/lsb_release" <<'MOCK'
#!/usr/bin/env bash
if [[ $1 == -cs ]]; then echo noble; else echo Ubuntu; fi
MOCK
printf '%s\n' '#!/usr/bin/env bash' 'echo amd64' > "$tmp/dpkg"
chmod +x "$tmp/sudo" "$tmp/lsb_release" "$tmp/dpkg"
export TRACE="$tmp/trace"
check() {
  local status=0
  local flags=(--update)
  if [[ ${7-} == cached ]]; then flags=(); fi
  : > "$TRACE"
  PATH="$tmp:$PATH" UPDATE=$1 DOWNLOAD=$2 RETRY=$3 INSTALL=$4 \
    bash .github/quality/install-readers.sh "${flags[@]}" poppler-utils > "$tmp/details" || status=$?
  [[ $status == "$5" && $(paste -sd ' ' "$TRACE") == "$6" ]] || { cat "$TRACE"; exit 1; }
}
check 0 0 0 0 0 'update download install'
check 124 0 0 0 0 'update retry-update retry-download install'
check 0 124 0 0 0 'update download retry-update retry-download install'
check 0 124 100 0 100 'update download retry-update'
check 0 100 0 0 100 'update download'
check 0 0 0 100 100 'update download install'
check 0 0 0 0 0 'download install' cached
check 0 124 0 0 0 'download retry-update retry-download install' cached
echo 'Verified the Office and TeX reader download fallback and installation failures offline.'

if [[ ${1-} == --browsers ]]; then
  # Test both locked Playwright plans with a slow first mirror. Use the real
  # dependency resolver but no root access, remote service or system changes.
  export PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64
  for engine in chromium firefox; do
    browsers=(chromium)
    if [[ $engine == firefox ]]; then browsers=(firefox webkit); fi
    : > "$TRACE"
    EXPECT_BROWSER="$engine" PATH="$tmp:$PATH" UPDATE=0 DOWNLOAD=124 RETRY=0 INSTALL=0 \
      bash .github/quality/browser-libraries.sh "${browsers[@]}" > "$tmp/plan"
    [[ $(paste -sd ' ' "$TRACE") == 'update download retry-update retry-download install' ]]
  done
  echo "Verified both Playwright system package plans and the download fallback offline."
fi
