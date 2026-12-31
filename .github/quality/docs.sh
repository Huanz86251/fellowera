#!/usr/bin/env bash
# Run from the repository root. Both utilities run locally after installation.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

download() {
  local url=$1 digest=$2 archive="$tmp/release.tar.gz"
  curl -fsSL --retry 2 --max-time 60 "$url" -o "$archive"
  echo "$digest  $archive" | sha256sum -c -
}

download https://github.com/lycheeverse/lychee/releases/download/lychee-v0.25.0/lychee-x86_64-unknown-linux-gnu.tar.gz \
  740b9737c542a8fb3f78e1c56542b72963b510c7183c2af15730d6f050d6481f
tar -xzf "$tmp/release.tar.gz" -C "$tmp" --strip-components=1 lychee-x86_64-unknown-linux-gnu/lychee
download https://github.com/crate-ci/typos/releases/download/v1.53.0/typos-v1.53.0-x86_64-unknown-linux-musl.tar.gz \
  e9f7ad767336661a22b4977e929bdb8fef3d3d1ddb630e0cace651058e762681
tar -xzf "$tmp/release.tar.gz" -C "$tmp" ./typos

# The generated project map contains identifiers and font names.
files=(*.md docs/*.md .github/*.md .github/ISSUE_TEMPLATE/*.md)
"$tmp/lychee" --no-progress --offline --include-fragments "${files[@]}"
handwritten=(learn/*/lesson.html learn/*/*.tex learn/*/*.bib)
for file in "${files[@]}"; do
  if [[ $file != docs/PROJECT_MAP.generated.md ]]; then handwritten+=("$file"); fi
done
"$tmp/typos" --format brief "${handwritten[@]}"
