#!/usr/bin/env bash
# Only the fixed local sequences in plantuml.mjs are passed to Java.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
bash .github/format-checks/maven-reader.sh \
  net/sourceforge/plantuml/plantuml/1.2026.10/plantuml-1.2026.10.jar \
  71972b58fe9208a78bbed614c806042b8404ca5f24022581d986bd9a1cc9463e \
  30000000 "$tmp/plantuml.jar"
node .github/drawing-checks/plantuml.mjs "$tmp/plantuml.jar"
