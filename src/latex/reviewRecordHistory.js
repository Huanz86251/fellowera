import { fileSize } from './project.js';
import { changedVersionFiles, settingValue, versionSettings } from './versionRecovery.js';

export const reviewRecordLimit = 12;
export const reviewComparisonByteLimit = 192 * 1024 * 1024;

export function recentReviewRecords(entries) {
  return [...entries].sort((left, right) => right.time - left.time || left.id.localeCompare(right.id)).slice(0, reviewRecordLimit);
}

export function reviewRecordName(value) {
  return [...value.replace(/\p{Cc}/gu, ' ').trim()].slice(0, 80).join('');
}

export function captureReviewComparison(before, after) {
  const changes = changedVersionFiles(before.files, after.files);
  function revision(project, side) {
    return {
      ...Object.fromEntries(versionSettings.map((key) => [key, settingValue(project, key)])),
      files: Object.fromEntries(changes.filter((file) => file[side] !== undefined).map((file) => [file.path, file[side]])),
    };
  }
  if (!changes.length && versionSettings.every((key) => settingValue(before, key) === settingValue(after, key))) return null;
  const bytes = (value) => value === undefined ? 0 : fileSize(value);
  const size = changes.reduce((sum, file) => sum + bytes(file.before) + bytes(file.after), 0);
  return { before: revision(before, 'before'), after: revision(after, 'after'), size };
}

export function retainReviewRecords(entries, entry, comparison) {
  const record = comparison ? { ...entry, comparisonBytes: comparison.size } : entry;
  let retainedBytes = 0;
  return recentReviewRecords([record, ...entries.filter(({ id }) => id !== entry.id)]).map((item) => {
    if (item.comparisonBytes === undefined) return item;
    if (retainedBytes + item.comparisonBytes <= reviewComparisonByteLimit) {
      retainedBytes += item.comparisonBytes;
      return item;
    }
    const { comparisonBytes, comparison: source, ...receipt } = item;
    return { ...receipt, comparisonExpired: true };
  });
}
