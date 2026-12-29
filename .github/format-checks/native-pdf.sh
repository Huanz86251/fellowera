#!/usr/bin/env bash
# Supply the pinned server compiler to a single test command. Keep the
# browser compiler at its current version so the interoperability check is real.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export STRATA_TEST_TRUSTED_PDF_RUNTIME="$PWD/.local/latex-runtime"
export STRATA_TEST_TRUSTED_PDF_WORKER="$work/compiler.js"
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compilerWorkerSource } from './tools/latex-runtime.mjs';
import { compilerWorkerName, digest, runtimeManifestSha256, workerSha256 } from './scripts/latex-trusted-pdf-contract.mjs';

const manifest = await readFile(join(process.env.STRATA_TEST_TRUSTED_PDF_RUNTIME, 'runtime.json'));
assert.equal(digest(manifest), runtimeManifestSha256, 'Unexpected trusted compiler runtime');
const worker = await compilerWorkerSource(compilerWorkerName);
assert.equal(digest(worker), workerSha256, 'Unexpected trusted compiler worker');
await writeFile(process.env.STRATA_TEST_TRUSTED_PDF_WORKER, worker, { flag: 'wx' });
NODE
"$@"
