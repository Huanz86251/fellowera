#!/usr/bin/env bash
# Run from the repository root after installing both lockfiles.
set -euo pipefail
test -f .github/workerd/node_modules/wrangler/package.json
report=$(mktemp)
trap 'rm -f "$report"' EXIT

# Workerd loads the CA bundle at startup, even on a loopback-only network.
# All inputs are read-only. SQLite, local D1, R2 and temporary files live in tmpfs.
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 \
  --env HOME=/tmp --env FELLOWERA_TEST_WRANGLER_MANIFEST=/runtime/node_modules/wrangler/package.json \
  --volume "$PWD/.github/workerd/node_modules:/runtime/node_modules:ro" \
  --volume "$PWD/package.json:/app/package.json:ro" --volume "$PWD/node_modules:/app/node_modules:ro" \
  --volume "$PWD/src:/app/src:ro" --volume "$PWD/tools:/app/tools:ro" --volume "$PWD/tests:/app/tests:ro" \
  --volume "$PWD/scripts:/app/scripts:ro" --volume /etc/ssl/certs/ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro \
  --workdir /app node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 \
  node --test --test-reporter=tap --test-concurrency=1 tests/latex/private-assets-worker.node.mjs \
    tests/latex/private-retirement-marker.node.mjs tests/latex/private-upload-resume.node.mjs tests/feedback.test.mjs | tee "$report"

# Without the native fixture the same test files can pass with skipped tests.
grep -Eq '^ok [0-9]+ - Workerd D1 commits feedback atomically$' "$report"
grep -Fxq '# skipped 0' "$report"
