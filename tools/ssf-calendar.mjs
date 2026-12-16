import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const originalDigest = '27b543bb7440feb42c821ab58fc401a60d4affbc611d96bcd6bad31b09e5cb87';
const utcDigest = 'c41297cc7e265263da8a9ea447ae653b3f60f9f392953c4a325ba3eb4ad48be2';
const checksum = (source) => createHash('sha256').update(source).digest('hex');

function installedSsf() {
  const file = require.resolve('ssf');
  const { version } = JSON.parse(readFileSync(join(dirname(file), 'package.json'), 'utf8'));
  const source = readFileSync(file, 'utf8');
  const digest = checksum(source);
  if (version !== '0.11.2' || (digest !== originalDigest && digest !== utcDigest)) {
    throw new Error('The installed SSF package differs from pinned ssf@0.11.2. Review the worksheet calendar patch before updating it.');
  }
  return { file, source, digest };
}

export function verifySsfCalendar() {
  if (installedSsf().digest !== utcDigest) {
    throw new Error('Apply the pinned SSF worksheet calendar patch with npm ci or node tools/ssf-calendar.mjs --apply.');
  }
}

function applySsfCalendar() {
  const { file, source, digest } = installedSsf();
  if (digest === utcDigest) return;
  // SSF uses this calendar for both formatted serials and exported date parts.
  const localDate = [
    'var d = new Date(1900, 0, 1);',
    '\t\td.setDate(d.getDate() + date - 1);',
    '\t\tdout = [d.getFullYear(), d.getMonth()+1,d.getDate()];',
    '\t\tdow = d.getDay();',
  ].join('\n');
  const utcDate = [
    'var d = new Date(Date.UTC(1900, 0, date));',
    '\t\tdout = [d.getUTCFullYear(), d.getUTCMonth()+1,d.getUTCDate()];',
    '\t\tdow = d.getUTCDay();',
  ].join('\n');
  const patched = source.replace(localDate, utcDate).replace('var dow = date.getDay();', 'var dow = date.getUTCDay();');
  if (checksum(patched) !== utcDigest) throw new Error('The SSF worksheet calendar patch does not match its expected bytes.');

  const work = mkdtempSync(join(dirname(file), '.strata-calendar-'));
  try {
    const next = join(work, 'ssf.js');
    writeFileSync(next, patched);
    renameSync(next, file);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--apply') applySsfCalendar();
  else verifySsfCalendar();
}
