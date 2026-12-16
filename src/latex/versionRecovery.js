import * as Y from 'yjs';
import { diffArrays, diffChars } from 'diff';
import {
  applySourceEdit, fileCommentAnchors, fileSize, fileType, projectMaps, reanchorFileComments, restorableReviewAnchors,
  snapshot, texFile, validateFiles, withSourceUndo,
} from './project.js';
import { publicFontVersion } from './publicFont.js';
import { samePrivateAssetReference } from './privateAssetReference.js';
import { captureWorksheetBindings, projectWorksheetBindings, worksheetBindings, writeWorksheetBindings } from './worksheetBindings.js';

export const versionSettings = ['title', 'main', 'engine', 'regenerateBibliography', 'publicFont'];
const automaticLimit = 16;
const automaticByteLimit = 192 * 1024 * 1024;

function ownValue(files, path) {
  return Object.hasOwn(files, path) ? files[path] : undefined;
}

export function equalFile(left, right) {
  return left === right || samePrivateAssetReference(left, right) || left instanceof Uint8Array && right instanceof Uint8Array
    && left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export function settingValue(project, key) {
  return key === 'regenerateBibliography' ? project[key] === true : project[key];
}

export function sameRevision(left, right) {
  if (!left || !right || versionSettings.some((key) => settingValue(left, key) !== settingValue(right, key))) return false;
  if ((left.folders ?? []).join('\n') !== (right.folders ?? []).join('\n')) return false;
  const paths = Object.keys(left.files);
  return paths.length === Object.keys(right.files).length
    && paths.every((path) => equalFile(left.files[path], ownValue(right.files, path)));
}

export function sameVersionWorksheetBindings(left = {}, right = {}) {
  const ids = Object.keys(left);
  return ids.length === Object.keys(right).length &&
    ids.every((id) => JSON.stringify(left[id]) === JSON.stringify(right[id]));
}

export function isCloudRestorableSource(path, saved, current) {
  return typeof saved === 'string' && typeof current === 'string' && /\.(?:tex|bib)$/iu.test(path);
}

export function changedVersionFiles(saved, current, include) {
  const paths = new Set([...Object.keys(saved), ...Object.keys(current)]);
  return [...paths].sort().flatMap((path) => {
    const before = ownValue(saved, path);
    const after = ownValue(current, path);
    if ((include && !include(path, before, after)) || equalFile(before, after)) return [];
    const kind = before === undefined ? 'added' : after === undefined ? 'removed' : 'modified';
    return [{ path, before, after, kind }];
  });
}

const linePattern = /[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/gu;

export function versionLines(source) {
  return source.match(linePattern) ?? [];
}

export function versionFileDiff(saved, current) {
  // Keep the original endings in each token so the edit offsets address the stored source.
  const parts = diffArrays(versionLines(saved), versionLines(current), { maxEditLength: 1600, timeout: 120 });
  if (!parts) return null;
  const groups = [];
  let oldLine = 1;
  let newLine = 1;
  let offset = 0;
  let oldOffset = 0;
  let group;
  let preceding = '';
  let changedLines = 0;
  for (const part of parts) {
    const value = part.value.join('');
    if (!part.added && !part.removed) {
      if (group) group.after = part.value.slice(0, 2).join('');
      group = undefined;
      preceding = part.value.slice(-2).join('');
    } else if (!group) {
      group = {
        from: offset, to: offset, oldFrom: oldOffset, oldTo: oldOffset,
        saved: '', current: '', oldLine, newLine, before: preceding, after: '',
      };
      groups.push(group);
    }
    if (part.added) {
      group.current += value;
      group.to += value.length;
    }
    if (part.removed) {
      group.saved += value;
      group.oldTo += value.length;
    }
    if (!part.removed) {
      offset += value.length;
      newLine += part.count;
    }
    if (!part.added) {
      oldOffset += value.length;
      oldLine += part.count;
    }
    if (group) changedLines += part.count;
    if (changedLines > 1600 || groups.length > 160) return null;
  }
  return groups;
}

// Preserve unambiguous shared text both in selectable fragments and in applied Y.Text edits.
function inlineRanges({ saved, current, oldFrom, from }, maxEditLength) {
  if (Math.abs(saved.length - current.length) > maxEditLength) return null;
  const parts = diffChars(saved, current, { maxEditLength, timeout: 20 });
  if (!parts) return null;
  let before = oldFrom;
  let after = from;
  let active;
  const changes = [];
  for (const { value, added, removed } of parts) {
    if (added || removed) {
      if (!active) {
        active = { oldFrom: before, from: after };
        changes.push(active);
      }
    } else if (value.trim().length >= 3 && saved.indexOf(value) === saved.lastIndexOf(value) &&
      current.indexOf(value) === current.lastIndexOf(value)) active = undefined;
    if (!added) before += value.length;
    if (!removed) after += value.length;
    if (added || removed) {
      active.oldTo = before;
      active.to = after;
    }
  }
  return changes;
}

export function versionInlineChanges(group) {
  const { saved, current, oldLine, newLine } = group;
  if (saved.length + current.length > 4096) return null;
  return inlineRanges(group, 256)?.map((change) => ({
    ...change,
    oldLine: oldLine + saved.slice(0, change.oldFrom - group.oldFrom).split(/\r\n?|\n/u).length - 1,
    newLine: newLine + current.slice(0, change.from - group.from).split(/\r\n?|\n/u).length - 1,
    saved: saved.slice(change.oldFrom - group.oldFrom, change.oldTo - group.oldFrom),
    current: current.slice(change.from - group.from, change.to - group.from),
  })) ?? null;
}

// A peer can append another phrase right beside an insertion that was
// already visible in a stale preview. Keep only an unambiguous word edge.
// The old text is a hint for checkboxes, never the source of a patch.
function splitExtendedInsertion(part, earlier) {
  if (!earlier || /[\r\n]/u.test(part.current) || part.current.trim() === '') return [part];
  const at = part.current.indexOf(earlier);
  if (at < 0 || at !== part.current.lastIndexOf(earlier)) return [part];
  const end = at + earlier.length;
  const split = at === 0 ? end : end === part.current.length ? at : 0;
  if (!split || split === part.current.length || !/\s/u.test(part.current.slice(split - 1, split + 1))) return [part];
  const left = part.current.slice(0, split), right = part.current.slice(split);
  if (!left.trim() || !right.trim()) return [part];
  return [{ ...part, current: left, to: part.from + split }, { ...part, current: right, from: part.from + split }];
}

export function restorationChoices(groups, previousInsertions) {
  const fragments = new Map();
  const insertions = new Map();
  for (const group of groups) {
    const changes = versionInlineChanges(group);
    if (!changes) continue;
    const parts = changes.flatMap(part => {
      if (part.saved || !part.current.trim()) return [part];
      const split = splitExtendedInsertion(part, previousInsertions?.get(part.oldFrom));
      insertions.set(part.oldFrom, split.length === 1 ? part.current : previousInsertions.get(part.oldFrom));
      return split;
    });
    if (parts.length > 1) fragments.set(group, parts);
  }
  return { fragments, insertions };
}

function affectedRoomRanges(ranges, incoming) {
  const inline = new Map();
  return ranges.filter(({ from, to }) => incoming.some((group) => {
    if (from < to) return from < group.oldTo && group.oldFrom < to;
    if (from < group.oldFrom || from > group.oldTo) return false;
    // An offline deletion leaves a point in the saved draft. Inspect the incoming text at that point.
    if (!inline.has(group)) inline.set(group, versionInlineChanges(group) ?? [group]);
    return inline.get(group).some(({ oldFrom, oldTo }) => oldFrom <= from && from <= oldTo);
  }));
}

export function overlappingRoomDraft(base, local, merged) {
  const roomOverlapRanges = Object.entries(local).flatMap(([path, draft]) => {
    const previous = ownValue(base, path);
    const current = ownValue(merged, path);
    if (typeof previous !== 'string' || typeof draft !== 'string' || previous === draft || draft === current) return [];
    const localChanges = versionFileDiff(previous, draft);
    const incoming = typeof current === 'string' && versionFileDiff(draft, current);
    const ranges = localChanges && incoming
      ? affectedRoomRanges(localChanges, incoming).map(({ from, to }) => ({ from, to })) : null;
    return !ranges || ranges.length ? [{ path, ranges }] : [];
  });
  return { overlapFiles: roomOverlapRanges.map(({ path }) => path),
    roomOverlapRanges: roomOverlapRanges.length ? roomOverlapRanges : undefined };
}

export function roomOverlapRemains(saved, files) {
  return saved.roomOverlapRanges?.some(({ path, ranges }) => {
    const draft = ownValue(saved.files, path);
    const current = ownValue(files, path);
    if (equalFile(draft, current)) return false;
    const incoming = ranges && typeof current === 'string' && versionFileDiff(draft, current);
    return !incoming || affectedRoomRanges(ranges, incoming).length > 0;
  }) ?? false;
}

function codeUnitPair(value, offset) {
  return /[\ud800-\udbff][\udc00-\udfff]/.test(value.slice(Math.max(0, offset - 1), offset + 1));
}

export function narrowSourceEdit(previous, insert, requireUnambiguous = false) {
  let prefix = 0;
  let suffix = 0;
  const shortest = Math.min(previous.length, insert.length);
  while (prefix < shortest && previous[prefix] === insert[prefix]) ++prefix;
  const sharedPrefix = prefix;
  if (codeUnitPair(previous, prefix) || codeUnitPair(insert, prefix)) --prefix;
  const suffixLimit = requireUnambiguous ? shortest : shortest - prefix;
  while (suffix < suffixLimit && previous.at(-1 - suffix) === insert.at(-1 - suffix)) ++suffix;
  // Repeated text can give an insertion or deletion more than one equally short range.
  if (requireUnambiguous && sharedPrefix + suffix > shortest) return null;
  if (suffix && (codeUnitPair(previous, previous.length - suffix) || codeUnitPair(insert, insert.length - suffix))) --suffix;
  return { from: prefix, to: previous.length - suffix, insert: insert.slice(prefix, insert.length - suffix) };
}

// If a rewrite exceeds the interactive diff budget, find unchanged runs
// in linear passes. Only match a token once and in order in BOTH texts.
// This avoids stealing an earlier copy of a citation from its own context.
function gapsBetweenMatches(saved, current, pattern) {
  const positions = new Map();
  for (const { 0: value, index } of saved.matchAll(pattern)) {
    positions.set(value, positions.has(value) ? null : { old: index });
  }
  for (const { 0: value, index } of current.matchAll(pattern)) {
    const position = positions.get(value);
    if (!position) continue;
    if (position.at === undefined) position.at = index;
    else positions.set(value, null);
  }
  const gaps = [];
  let from = 0, oldFrom = 0;
  function gap(to, oldTo) {
    if (from !== to || oldFrom !== oldTo) gaps.push({ from, to, current: current.slice(from, to), saved: saved.slice(oldFrom, oldTo) });
  }
  for (const [value, position] of positions) {
    if (position?.at === undefined || position.at < from) continue;
    gap(position.at, position.old);
    from = position.at + value.length;
    oldFrom = position.old + value.length;
  }
  gap(current.length, saved.length);
  return gaps;
}

function sourcePatches({ from, current, saved }) {
  if (current === saved) return [];
  const edit = narrowSourceEdit(current, saved);
  const start = from + edit.from;
  const before = current.slice(edit.from, edit.to);
  // A single selected line can bracket an untouched citation or review.
  if (Math.min(before.length, edit.insert.length) >= 3) {
    const ranges = before.length + edit.insert.length <= 4096
      ? inlineRanges({ current: before, saved: edit.insert, from: start, oldFrom: 0 }, 96) : null;
    if (ranges?.length > 1) return ranges.map(({ from, to, oldFrom, oldTo }) => ({
      from, to, insert: edit.insert.slice(oldFrom, oldTo),
    }));
    if (!ranges) {
      const gaps = gapsBetweenMatches(edit.insert, before, /\\[\p{L}@]+(?:\{[^{}\r\n]*\})?|[^\s\\]{3,}/gu);
      return gaps.filter(gap => gap.saved !== gap.current).map(gap => {
        const part = narrowSourceEdit(gap.current, gap.saved);
        return { from: start + gap.from + part.from, to: start + gap.from + part.to, insert: part.insert };
      });
    }
  }
  return [{ from: start, to: from + edit.to, insert: edit.insert }];
}

export function restorationPlan(saved, current, choices) {
  const nextFiles = new Map(Object.entries(current.files));
  const changes = new Map();
  const settings = {};
  for (const { path, setting, group } of choices) {
    if (setting) {
      if (!versionSettings.includes(setting)) throw new Error('Unknown project setting.');
      const value = settingValue(saved, setting);
      if (setting === 'publicFont' && value !== undefined && !publicFontVersion(value)) throw new Error('Unsupported shared font version.');
      settings[setting] = value;
      continue;
    }
    const entry = changes.get(path) || { path, text: ownValue(current.files, path), groups: [], whole: false };
    if (group) entry.groups.push(group);
    else entry.whole = true;
    changes.set(path, entry);
  }
  for (const entry of changes.values()) {
    const { path, text, whole } = entry;
    entry.value = ownValue(saved.files, path);
    if (typeof text === 'string' && typeof entry.value === 'string') {
      // Never depend on which file or page happened to be visible at confirmation.
      // Keep the line groups for navigation to the first restored change.
      if (whole) entry.groups = versionFileDiff(entry.value, text) ?? gapsBetweenMatches(entry.value, text, linePattern);
      const { groups } = entry;
      let end = 0;
      for (const { from, to, current } of groups.sort((a, b) => a.from - b.from)) {
        if (from < end || to < from || to > text.length || text.slice(from, to) !== current) {
          throw new Error('A selected source change no longer matches.');
        }
        end = to;
      }
      entry.patches = groups.flatMap(sourcePatches);
      let result = '';
      let offset = 0;
      for (const { from, to, insert } of entry.patches) {
        result += text.slice(offset, from) + insert;
        offset = to;
      }
      result += text.slice(offset);
      if (whole && result !== entry.value) throw new Error('The selected changes no longer match this version.');
      entry.value = result;
    } else if (!whole) throw new Error('This file must be restored as a whole.');
    if (entry.value === undefined) nextFiles.delete(path);
    else nextFiles.set(path, entry.value);
  }
  const files = Object.fromEntries(nextFiles);
  validateFiles(files, current.folders);
  const main = settings.main ?? current.main;
  if (!main || !texFile(main) || typeof ownValue(files, main) !== 'string') {
    throw Object.assign(new Error('The selection needs a valid main .tex file. Select its version setting and file together.'),
      { code: 'version-restore-main-file' });
  }
  const bindings = {};
  const withheld = [];
  if (saved.worksheetBindings) {
    for (const [id, recipe] of Object.entries(projectWorksheetBindings(saved.worksheetBindings, files))) {
      if (equalFile(ownValue(saved.files, recipe.path), ownValue(files, recipe.path))) bindings[id] = recipe;
      else withheld.push(id);
    }
  }
  return { current, changes: [...changes.values()], settings, files, main,
    ...(Object.keys(bindings).length && { worksheetBindings: bindings }),
    ...(withheld.length && { withheldWorksheetBindings: withheld }) };
}

export function restoreRevision(doc, plan, manager, extra) {
  if (!sameRevision(plan.current, snapshot(doc))) return false;
  const candidates = Object.entries(plan.worksheetBindings ?? {});
  const withheld = plan.withheldWorksheetBindings ?? [];
  let newBindings;
  if (candidates.length || withheld.length) {
    const links = worksheetBindings(doc);
    const live = captureWorksheetBindings(doc, plan.files);
    if (candidates.some(([id, recipe]) => links.has(id) && JSON.stringify(live[id]) !== JSON.stringify(recipe))) return false;
    const unsafe = withheld.filter((id) => Object.hasOwn(live, id));
    if (unsafe.length) {
      const before = captureWorksheetBindings(doc, plan.current.files);
      if (unsafe.some((id) => !Object.hasOwn(before, id))) return false;
    }
    const missing = candidates.filter(([id]) => !links.has(id));
    if (missing.length) newBindings = { links, entries: Object.fromEntries(missing) };
  }
  const { files, settings, comments } = projectMaps(doc);
  const changes = plan.changes.filter(({ text, value }) => !equalFile(text, value));
  const paths = new Set(changes.filter(({ patches }) => !patches).map(({ path }) => path));
  const wholeFiles = new Set(changes.filter(({ whole, value }) => whole && typeof value === 'string').map(({ path }) => path));
  const restoredComments = restorableReviewAnchors(doc, plan.reviewAnchors, wholeFiles);
  const restoredPaths = new Set(restoredComments.map(({ comment }) => comment.path));
  const previousPositions = restoredPaths.size ? fileCommentAnchors(doc, restoredPaths) : [];
  const anchored = [...fileCommentAnchors(doc, paths), ...restoredComments];
  const types = changes.map(({ path }) => files.get(path)).filter((value) => value instanceof Y.Text);
  if (extra) types.push(...extra.types);
  if (paths.size) types.push(files);
  if (anchored.length) types.push(comments);
  if (Object.keys(plan.settings).length) types.push(settings);
  if (newBindings) types.push(newBindings.links);
  withSourceUndo(manager, types, (origin) => doc.transact(() => {
    for (const { id, comment, line } of previousPositions) {
      if (line !== comment.line) comments.set(id, { ...comment, line });
    }
    for (const { path, text, value, patches } of changes) {
      if (patches) applySourceEdit(doc, path, text, patches);
      else if (value === undefined) files.delete(path);
      else files.set(path, fileType(value));
    }
    for (const [key, value] of Object.entries(plan.settings)) {
      if (key === 'publicFont' && value === undefined) settings.delete(key);
      else settings.set(key, value);
    }
    reanchorFileComments(doc, anchored);
    if (newBindings) writeWorksheetBindings(doc, newBindings.entries, plan.files);
    extra?.apply();
  }, origin), true);
  return true;
}

export function addRecoveryPoint(entries, entry) {
  const latest = entries[0];
  if (sameRevision(latest, entry) && sameVersionWorksheetBindings(latest.worksheetBindings, entry.worksheetBindings)) {
    const roomRecovery = entry.reason === 'before-room-sync';
    const preserveReview = roomRecovery || entry.reason === 'before-restore';
    const sameReview = !preserveReview ||
      JSON.stringify(latest.comments) === JSON.stringify(entry.comments) &&
      JSON.stringify(latest.manuscriptEvidence) === JSON.stringify(entry.manuscriptEvidence) &&
      latest.reviewEvidenceUnavailable === entry.reviewEvidenceUnavailable;
    const sameRoomOverlap = !roomRecovery ||
      JSON.stringify(latest.overlapFiles) === JSON.stringify(entry.overlapFiles) &&
      JSON.stringify(latest.roomOverlapRanges) === JSON.stringify(entry.roomOverlapRanges) && !latest.roomOverlapReviewed;
    const sameReviewAnchors = entry.reason !== 'before-delete' ||
      JSON.stringify(latest.reviewAnchors ?? []) === JSON.stringify(entry.reviewAnchors ?? []);
    const sameReason = latest.reason === entry.reason && latest.detail === entry.detail;
    if (roomRecovery && sameReason && sameReview && !latest.roomOverlapReviewed && !latest.overlapFiles?.length && entry.overlapFiles?.length) {
      // An editor can save the offline draft before another editor returns with a concurrent change.
      return [{ ...latest, overlapFiles: entry.overlapFiles, roomOverlapRanges: entry.roomOverlapRanges }, ...entries.slice(1)];
    }
    if (entry.reason === 'opened' || entry.reason === 'draft'
      || sameReason && sameReview && sameRoomOverlap && sameReviewAnchors) return entries;
    if (entry.reason === 'compiled' && ['opened', 'draft'].includes(latest.reason)) entries = entries.slice(1);
  }
  const candidates = [entry, ...entries];
  // Keep the latest pre-sync draft and successful build while automatic drafts rotate.
  const beforeRoom = candidates.find((item) => item.reason === 'before-room-sync');
  const compiled = candidates.find((item) => item.reason === 'compiled');
  const retained = retainSnapshots(candidates, automaticLimit, automaticByteLimit, [beforeRoom, compiled]);
  if (!retained.some(({ id }) => id === entry.id)) {
    throw new Error('The browser could not retain this recovery point within the local history limit.');
  }
  return retained;
}

export function versionEvidenceBytes(entry) {
  const manuscript = entry.manuscriptEvidence ? fileSize(JSON.stringify(entry.manuscriptEvidence)) : 0;
  const reviews = entry.reviewAnchors?.length ? fileSize(JSON.stringify(entry.reviewAnchors)) : 0;
  const worksheets = entry.worksheetBindings ? fileSize(JSON.stringify(entry.worksheetBindings)) : 0;
  return manuscript + reviews + worksheets;
}

export function retainSnapshots(entries, limit, byteLimit, reserve) {
  const knownAssets = new Map();
  let used = 0;
  function reuse(item) {
    const assets = new Map();
    let size = versionEvidenceBytes(item);
    const files = Object.fromEntries(Object.entries(item.files).map(([path, data]) => {
      if (typeof data === 'string') {
        size += fileSize(data);
        return [path, data];
      }
      const known = knownAssets.get(path)?.find((value) => equalFile(value, data));
      if (known) return [path, known];
      assets.set(path, data);
      size += fileSize(data);
      return [path, data];
    }));
    if (used + size > byteLimit) return null;
    for (const [path, data] of assets) {
      if (!knownAssets.has(path)) knownAssets.set(path, []);
      knownAssets.get(path).push(data);
    }
    used += size;
    return { ...item, files };
  }
  const pinned = new Map();
  for (const item of Array.isArray(reserve) ? reserve : [reserve]) {
    if (!item || pinned.size >= limit || pinned.has(item.id)) continue;
    const retained = reuse(item);
    if (retained) pinned.set(item.id, retained);
  }
  const kept = [];
  for (const item of entries) {
    if (kept.length >= limit) break;
    const reserved = pinned.get(item.id);
    if (!reserved && kept.length + pinned.size >= limit) continue;
    const next = reserved || reuse(item);
    if (next) kept.push(next);
    if (reserved) pinned.delete(item.id);
  }
  return kept;
}
