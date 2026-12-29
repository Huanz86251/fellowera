import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { inspectReviewCopy, makeReviewCopy } from '../../src/pdf/review-copy.js';
import { wrappedDiscussionPdf } from '../../tests/pdf-review-copy-fixture.mjs';

const source = await wrappedDiscussionPdf();
const file = (name) => join(argv[2], name);
await writeFile(file('discussion.pdf'), source);
const { marks } = await inspectReviewCopy(source);
const highlight = marks.find(({ kind }) => kind === 'Highlight');
const result = await makeReviewCopy(source, { selected: [highlight.id], language: 'en' });
assert.equal(result.status, 'ready');
assert.equal(result.fixed, 1);
await writeFile(file('proof.pdf'), result.bytes);
