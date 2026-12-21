import { anchorComment, projectMaps, validLocalId } from './project.js';
import { isFirstBibliographyEntryChange } from './bibliographyProposal.js';
import { splitsSurrogatePair } from './sourceSyntax.js';
import { changedVersionFiles, equalFile, narrowSourceEdit, restorationPlan, settingValue, versionFileDiff, versionSettings } from './versionRecovery.js';

const valueAt = (files, path) => Object.hasOwn(files, path) ? files[path] : undefined;

function edits(base, variant, side) {
  if (base === variant) return [];
  return versionFileDiff(base, variant)?.map(({ oldFrom, oldTo, current }) => ({ from: oldFrom, to: oldTo, text: current, side }));
}

function touching(group, edit) {
  if (edit.from < group.to) return true;
  return edit.from === group.to && (edit.from === edit.to || group.endsWithInsertion);
}

function editRegions(ours, theirs) {
  const groups = [];
  const sorted = [...ours, ...theirs].sort((left, right) => left.from - right.from || left.to - right.to);
  for (const edit of sorted) {
    const last = groups.at(-1);
    if (last && touching(last, edit)) {
      if (edit.to > last.to) {
        last.to = edit.to;
        last.endsWithInsertion = false;
      }
      if (edit.from === edit.to && edit.to === last.to) last.endsWithInsertion = true;
      last[edit.side].push(edit);
    } else {
      groups.push({
        from: edit.from, to: edit.to, endsWithInsertion: edit.from === edit.to,
        ours: edit.side === 'ours' ? [edit] : [], theirs: edit.side === 'theirs' ? [edit] : [],
      });
    }
  }
  return groups;
}

function combine(base, region, changes) {
  let source = '';
  let from = region.from;
  for (const change of changes) {
    source += base.slice(from, change.from) + change.text;
    from = change.to;
  }
  return source + base.slice(from, region.to);
}

function compareLineEdits(original, current, proposed) {
  const ending = original.match(/\r?\n$/u)?.[0] ?? '';
  const spansOneLine = (text) => text.endsWith(ending) && !/[\r\n]/u.test(text.slice(0, text.length - ending.length));
  if (![original, current, proposed].every(spansOneLine)) return null;
  const ours = narrowSourceEdit(original, current, true);
  const theirs = narrowSourceEdit(original, proposed, true);
  if (!ours || !theirs) return null;
  const [first, second] = ours.from <= theirs.from ? [ours, theirs] : [theirs, ours];
  const changes = first.to < second.from
    ? [first, second].map(({ from, to, insert }) => ({ from, to, text: insert })) : null;
  return {
    merged: changes ? combine(original, { from: 0, to: original.length }, changes) : undefined,
    current: [ours.from, ours.from + ours.insert.length],
    proposed: [theirs.from, theirs.from + theirs.insert.length],
  };
}

export function lineOffsets(text) {
  const starts = [0];
  for (let index = text.indexOf('\n'); index >= 0; index = text.indexOf('\n', index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

export function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length;
  while (high - low > 1) {
    const middle = Math.floor((high + low) / 2);
    if (starts[middle] <= offset) low = middle;
    else high = middle;
  }
  return low + 1;
}

function contextAt(source, starts, from, to) {
  const first = lineAt(starts, from);
  const last = lineAt(starts, Math.max(from, to - 1));
  return {
    before: source.slice(starts[Math.max(0, first - 3)], from),
    after: source.slice(to, starts[last + 1] ?? source.length),
  };
}

function textProposal(path, base, current, reviewed) {
  const ours = edits(base, current, 'ours');
  const theirs = edits(base, reviewed, 'theirs');
  if (!ours || !theirs) return null;
  const rows = [];
  const starts = lineOffsets(current);
  let displacement = 0;
  let already = 0;
  for (const range of editRegions(ours, theirs)) {
    const before = base.slice(range.from, range.to);
    const local = combine(base, range, range.ours);
    const from = range.from + displacement;
    const to = from + local.length;
    displacement += local.length - before.length;
    if (!range.theirs.length) continue;
    const received = combine(base, range, range.theirs);
    if (local === received) { already++; continue; }
    if (current.slice(from, to) !== local) return null;
    const conflict = range.ours.length > 0;
    rows.push({
      id: JSON.stringify(['text', path, range.from, range.to]), kind: 'text', path, from, to, line: lineAt(starts, from),
      original: before, current: local, proposed: received, conflict,
      lineEdits: conflict ? compareLineEdits(before, local, received) : null,
      originalFrom: range.from, originalTo: range.to,
      ...contextAt(current, starts, from, to),
    });
  }
  return { rows, already };
}

function threadMap(items) {
  const threads = new Map();
  for (const note of items || []) {
    if (!validLocalId(note.id)) continue;
    if (threads.has(note.id)) throw new Error('This review ZIP includes duplicate discussion identifiers.');
    const replies = new Set();
    for (const reply of note.replies || []) {
      if (!validLocalId(reply.id)) continue;
      if (replies.has(reply.id)) throw new Error('This review ZIP includes duplicate reply identifiers.');
      replies.add(reply.id);
    }
    threads.set(note.id, note);
  }
  return threads;
}

function discussionProposal(original, received, local, reviewer) {
  const baseline = threadMap(original);
  const current = threadMap(local);
  const rows = [];
  let already = 0;
  for (const [id, note] of threadMap(received)) {
    const before = baseline.get(id);
    const present = current.get(id);
    if ((present && present.body !== note.body) || (before && before.body !== note.body)) {
      throw new Error('A review discussion uses the same identifier for different text.');
    }
    const oldReplies = new Set((before?.replies || []).map(({ id }) => id).filter(validLocalId));
    const proposedReplies = (note.replies || []).filter(({ id }) => validLocalId(id) && !oldReplies.has(id))
      .map((reply) => ({ ...reply, author: reply.author || reviewer }));
    const proposedById = new Map(proposedReplies.map((reply) => [reply.id, reply]));
    const changedStatus = Boolean(before && before.resolved !== note.resolved);

    if (!present) {
      if (!before || proposedReplies.length || changedStatus) {
        const restored = {
          ...note,
          author: before ? before.author : note.author || reviewer,
          replies: note.replies?.map((reply) => proposedById.get(reply.id) || reply),
        };
        rows.push({ id: JSON.stringify(['thread', id]), kind: 'thread', path: note.path, line: note.line,
          note: restored, thread: id, conflict: Boolean(before), missingThread: Boolean(before),
          proposedReplies, changedStatus });
      }
      continue;
    }

    if (!before) already++;
    const recentReplies = new Set((present.replies || []).map(({ id }) => id).filter(validLocalId));
    for (const reply of proposedReplies) {
      if (recentReplies.has(reply.id)) { already++; continue; }
      rows.push({ id: JSON.stringify(['reply', id, reply.id]), kind: 'reply', path: present.path, line: present.line,
        note, reply, thread: id, expectedBody: present.body, conflict: false });
    }
    if (changedStatus) {
      if (present.resolved === note.resolved) already++;
      else rows.push({ id: JSON.stringify(['status', id]), kind: 'status', path: present.path, line: present.line,
        note, thread: id, expectedBody: present.body, conflict: false });
    }
  }
  return { rows, already };
}

export function buildReviewProposal(base, reviewed, current, notes, progress = () => {}) {
  const rows = [];
  let already = 0;
  const files = changedVersionFiles(base.files, reviewed.files);
  for (const [index, { path, before, after }] of files.entries()) {
    progress({ current: index + 1, total: files.length, path });
    const local = valueAt(current.files, path);
    if (equalFile(local, after)) { already++; continue; }
    const text = typeof before === 'string' && typeof local === 'string' && typeof after === 'string'
      ? textProposal(path, before, local, after) : null;
    if (text) {
      rows.push(...text.rows);
      already += text.already;
    } else {
      rows.push({ id: JSON.stringify(['file', path]), kind: 'file', path, original: before,
        current: local, proposed: after, conflict: !equalFile(local, before) });
    }
  }
  for (const key of versionSettings) {
    const before = settingValue(base, key);
    const incoming = settingValue(reviewed, key);
    const local = settingValue(current, key);
    if (incoming === before) continue;
    if (incoming === local) { already++; continue; }
    rows.push({ id: JSON.stringify(['setting', key]), kind: 'setting', key, original: before,
      current: local, proposed: incoming, conflict: before !== local });
  }
  const discussions = discussionProposal(base.comments, reviewed.comments, notes, reviewed.exchange?.reviewer || '');
  return { rows: [...rows, ...discussions.rows], already: already + discussions.already };
}

function commentTarget(note, incoming, combined, requestedLine) {
  const source = valueAt(combined, note.path);
  if (typeof source !== 'string') return null;
  const lines = source.split('\n');
  if (requestedLine !== undefined && requestedLine !== '') {
    const line = Number(requestedLine);
    return Number.isSafeInteger(line) && line >= 1 && line <= lines.length ? line : null;
  }
  if (note.sourceUnavailable) return null;
  const reviewed = valueAt(incoming, note.path);
  if (typeof reviewed !== 'string') return null;
  if (reviewed === source && note.line <= lines.length) return note.line;
  const original = reviewed.split('\n');
  const text = original[note.line - 1];
  if (text === undefined) return null;
  const next = original[note.line];
  const previous = original[note.line - 2];
  const matches = lines.flatMap((line, index) => line === text ? [index] : []);
  if (matches.length === 1 && text.trim()) return matches[0] + 1;
  const nearby = matches.filter((index) => (previous === undefined || previous === lines[index - 1])
    && (next === undefined || next === lines[index + 1]));
  return nearby.length === 1 ? nearby[0] + 1 : null;
}

export function* reviewGroupRanges(groups) {
  let shift = 0;
  for (const group of groups) {
    const start = group.from + shift;
    const end = start + group.saved.length;
    yield { group, start, end };
    shift += group.saved.length - (group.to - group.from);
  }
}

function repairedThreadLine(plan, path, anchor) {
  const entry = plan.changes.find((change) => change.path === path);
  if (!entry || typeof entry.value !== 'string') return null;
  const lines = lineOffsets(entry.value);
  for (const { group, start, end } of reviewGroupRanges(entry.groups)) {
    if (group.reviewId !== anchor.reviewId) continue;
    const line = lineAt(lines, start) + anchor.relativeLine;
    if (line > lineAt(lines, Math.max(start, end - 1))) return null;
    const text = entry.value.slice(lines[line - 1], lines[line] ?? entry.value.length);
    return text === anchor.text ? line : null;
  }
  return null;
}

export function reviewProposalPlan(current, reviewed, proposal, decisions) {
  const chosen = [];
  const sourceChoices = [];
  const discussion = [];
  for (const row of proposal.rows) {
    const choice = decisions.get(row.id);
    if (!choice || choice.mode === 'keep') continue;
    if (!['accept', 'manual'].includes(choice.mode)) throw Object.assign(new Error('Choose how to apply this review item.'), { code: 'review-choice' });
    if (choice.mode === 'manual' && row.kind !== 'text') throw new Error('Choose an available file or setting value.');
    chosen.push({ row, choice });
    if (row.kind === 'setting') {
      sourceChoices.push({ setting: row.key });
    } else if (row.kind === 'file') {
      sourceChoices.push({ path: row.path });
    } else if (row.kind === 'text') {
      sourceChoices.push({ path: row.path, group: {
        from: row.from, to: row.to, current: row.current, newLine: row.line, reviewId: row.id,
        saved: choice.mode === 'manual' ? choice.text : row.proposed,
      } });
    } else {
      discussion.push({ row, choice });
    }
  }
  const plan = restorationPlan(reviewed, current, sourceChoices);
  const reviewActions = [];
  for (const { row, choice } of discussion) {
    if (row.kind === 'thread') {
      const automatic = choice.line === undefined || choice.line === '';
      const repaired = automatic && !row.note.sourceUnavailable && choice.repairAnchor ? repairedThreadLine(plan, row.path, choice.repairAnchor) : null;
      const line = repaired ?? commentTarget(row.note, reviewed.files, plan.files, choice.line);
      if (!line) {
        throw Object.assign(new Error('Choose a line in the resulting file for the review comment on ' + row.path + ':' + row.line + '.'),
          { code: 'review-line', path: row.path, line: row.line });
      }
      reviewActions.push({ ...row, position: line });
    } else reviewActions.push(row);
  }
  const draft = { ...current, ...plan.settings, files: plan.files };
  return { ...plan, draft, chosen, reviewActions };
}

export function cloudProposalTrialPlan(current, changes, selectedIds) {
  const selected = new Set(selectedIds);
  if (!current || !selected.size || selected.size !== selectedIds.length) return null;
  const rows = [];
  for (const change of changes) {
    const { id, path, from, to, before, after } = change;
    if (!selectedIds.includes(id)) continue;
    if (!selected.delete(id)) return null;
    const source = valueAt(current.files, path);
    const firstEntry = isFirstBibliographyEntryChange(change);
    if (change.kind !== undefined && (!firstEntry || changes.length !== 1 || source !== '')) return null;
    if (typeof source !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
        from < 0 || to < from || to === from && !firstEntry || to > source.length || source.slice(from, to) !== before ||
        typeof after !== 'string' || !after.isWellFormed() || before === after ||
        splitsSurrogatePair(source, from) || splitsSurrogatePair(source, to)) return null;
    rows.push({ id: String(id), kind: 'text', path, from, to, current: before, proposed: after });
  }
  if (selected.size) return null;
  const decisions = new Map(rows.map(({ id }) => [id, { mode: 'accept' }]));
  return reviewProposalPlan(current, current, { rows }, decisions);
}

export function reviewDiscussionChanges(doc, actions) {
  const { comments, commentReplies } = projectMaps(doc);
  const replies = new Set();
  for (const [id, note] of comments) {
    for (const reply of note.replies || []) {
      if (validLocalId(reply.id)) replies.add(JSON.stringify([id, reply.id]));
    }
  }
  for (const [id, reply] of commentReplies) replies.add(JSON.stringify([reply.thread, id]));
  for (const row of actions) {
    const present = comments.get(row.thread);
    if (row.kind === 'thread' ? Boolean(present) : !present || present.body !== row.expectedBody) return null;
    if (row.kind === 'reply') {
      const existing = commentReplies.get(row.reply.id);
      if (existing && (existing.thread !== row.thread || existing.body !== row.reply.body)) {
        return null;
      }
    }
  }
  return {
    types: [comments, commentReplies],
    apply() {
      for (const row of actions) {
        const { kind, thread, note } = row;
        const present = comments.get(thread);
        if (kind === 'thread' && !present) {
          comments.set(thread, { ...anchorComment(doc, note.path, row.position), author: note.author, body: note.body,
            resolved: note.resolved, replies: note.replies });
        } else if (kind === 'reply') {
          const key = JSON.stringify([thread, row.reply.id]);
          if (!replies.has(key)) {
            replies.add(key);
            commentReplies.set(row.reply.id, { thread, body: row.reply.body, author: row.reply.author });
          }
        } else if (kind === 'status' && present.resolved !== note.resolved) {
          comments.set(thread, { ...present, resolved: note.resolved });
        }
      }
    },
  };
}
