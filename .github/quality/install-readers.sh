#!/usr/bin/env bash
# apt's HTTP timeout only covers inactivity. A mirror returning bytes slowly
# can keep a small download alive beyond the entire job's time budget.
set -euo pipefail
options=(-o Acquire::Retries=2 -o Acquire::http::Timeout=25 -o Acquire::https::Timeout=25)
install=(install -y --no-install-recommends)
refresh=false
if [[ ${1-} == --update ]]; then refresh=true; shift; fi
(( $# > 0 )) || exit 2

# Only metadata and downloads have a time limit. Never interrupt dpkg or
# retry installation, and keep signature and checksum verification enabled.
fetch() {
  local budget=$1
  shift
  if "$refresh"; then
    sudo timeout --kill-after=15s "$budget" apt-get "${options[@]}" update || return $?
  fi
  sudo timeout --kill-after=15s "$budget" apt-get "${options[@]}" --download-only "${install[@]}" "$@"
}

if fetch 120s "$@"; then
  :
else
  result=$?
  # Keep ordinary failures (missing packages, invalid metadata) visible.
  if [[ $result != 124 ]]; then exit "$result"; fi
  echo '::warning::Reader download exceeded two minutes. Retrying with the official Ubuntu archives.'
  codename=$(lsb_release -cs)
  [[ $(lsb_release -is) == Ubuntu && $codename =~ ^[a-z]+$ && $(dpkg --print-architecture) == amd64 ]] || exit "$result"
  work=$(mktemp -d /tmp/fellowera-apt.XXXXXXXX)
  trap 'sudo rm -rf -- "$work"' EXIT
  chmod 755 "$work"
  cat >"$work/ubuntu.sources" <<SOURCES
Types: deb
URIs: https://archive.ubuntu.com/ubuntu/
Suites: $codename $codename-updates
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: https://security.ubuntu.com/ubuntu/
Suites: $codename-security
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
SOURCES
  mkdir "$work/lists"
  options+=(-o Dir::Etc::sourcelist="$work/ubuntu.sources" -o Dir::Etc::sourceparts=- -o Dir::State::lists="$work/lists")
  refresh=true
  fetch 180s "$@"
fi
sudo apt-get "${options[@]}" --no-download "${install[@]}" "$@"
