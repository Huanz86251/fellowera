import { fail, maxMermaidText, plainLabel } from './mermaid-source.js';
import { maxDiagramLabel, maxDiagramObjects } from './model.js';
import { plantUmlFence } from './plantuml-format.js';
import { sequenceBoxScope, sequenceBoxStyle } from './sequence-boxes.js';
import { sequenceRoles } from './sequence-roles.js';

const id = String.raw`(?:[\p{L}\p{N}_$][\p{L}\p{N}\p{M}_$.]*|"(?:\\["\\]|[^"\\]|\\n)+")`;
const declaration = new RegExp(String.raw`^(?:(${sequenceRoles.join('|')})\s+)?(${id})(?:\s+as\s+(${id}))?$`, 'iu');
const message = new RegExp(String.raw`^(${id})\s*(<<?-{1,2}|-{1,2}>>?)\s*(${id})\s*(--\+\+|\+\+|--|\*\*|!!)?\s*(?::\s*(.*))?$`, 'u');
const activity = new RegExp(String.raw`^(activate|deactivate|destroy)\s+(${id})$`, 'iu');
const annotation = new RegExp(String.raw`^note\s+(right of|left of|over)\s+(${id})(?:\s*,\s*(${id}))?\s*:\s*(.*)$`, 'iu');
const fragment = /^(alt|opt|loop|par|break|critical|group)(?:\s+(.*))?$/i;
const ending = /^@enduml$/i;

function participantName(text, line) {
  return plainLabel((text ?? '').replace(/\\n/g, '\n'), line);
}

// Message, note and branch text may start or end with literal quotation
// marks. Only participant names use the quoted identifier grammar.
function textLabel(text, line) {
  return plainLabel((text ?? '').trim().replace(/\\n/g, '\n'), line, { sourceQuotes: false });
}

function heading(kind, text, line) {
  const label = textLabel(text, line);
  const result = label ? kind + ' · ' + label : kind;
  if (result.length > maxDiagramLabel) fail('longLabel', line);
  return result;
}

function* sourceRows(source) {
  let block;
  for (const [index, raw] of source.split(/\r\n?|\n/).entries()) {
    const line = index + 1;
    let value = raw.trim();
    if (block || value.startsWith("/'")) {
      const end = value.indexOf("'/", block ? 0 : 2);
      if (end === -1) { block ??= line; continue; }
      block = undefined;
      value = value.slice(end + 2).trim();
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail('plantUmlSyntax', line);
    if (value && !value.startsWith("'")) yield { value, line };
  }
  if (block) fail('plantUmlSyntax', block);
}

export function parsePlantUmlSequence(source, capacity = maxDiagramObjects) {
  try {
    if (source.length > maxMermaidText) fail('sourceSize');
    const rows = sourceRows(source.replace(/^\uFEFF/, ''));
    const first = rows.next().value;
    const fence = plantUmlFence.exec(first?.value ?? '')?.[1];
    const header = fence ? rows.next().value : first;
    if (!/^@startuml(?:\s+[^\u0000-\u001f]+)?$/i.test(header?.value ?? '')) fail('plantUmlHeader', header?.line ?? 1);

    const participants = new Map();
    const pending = new Map();
    const appeared = new Set();
    const destroyed = new Set();
    const calls = [];
    const frames = [];
    const events = [];
    const boxes = sequenceBoxScope(capacity);
    let prior, nextNumber, title, closed, fenceClosed;
    let auto = false, teoz = false, messageCount = 0, drawn = 0, numberStep = 1;

    function participant(key, line) {
      if (!participants.has(key)) {
        const entry = { key, label: key, line };
        boxes.assign(entry, line);
        participants.set(key, entry);
        drawn += 2;
      }
      return participants.get(key);
    }

    function accessible(key, line) {
      if (pending.has(key) || destroyed.has(key)) fail('plantUmlLifecycle', line);
      appeared.add(key);
      return participant(key, line);
    }

    function nameParticipant([, keyword, name, alias], line) {
      if (!name.startsWith('"') && alias?.startsWith('"')) [name, alias] = [alias, name];
      const label = participantName(name, line);
      const entry = participant(participantName(alias ?? name, line), line);
      boxes.assign(entry, line);
      const role = keyword?.toLowerCase();
      if (role && role !== 'participant') {
        drawn += Number(!entry.role);
        entry.role = role;
      }
      entry.label = label;
      return entry.key;
    }

    function activate(key, caller) {
      calls.push({ key, caller });
      drawn++;
    }

    function endCall(key, line) {
      const index = calls.findLastIndex((call) => call.key === key);
      if (index < 0) fail('sequenceActivation', line);
      calls.splice(index, 1);
    }

    function destroy(key, line) {
      accessible(key, line);
      destroyed.add(key);
      for (let index = calls.length - 1; index >= 0; index--) {
        if (calls[index].key === key) calls.splice(index, 1);
      }
      drawn++;
    }

    function send(from, to, text, line, { dashed = false, arrow = 'triangle', action, returning = false } = {}) {
      accessible(from, line);
      const create = action === '**' || pending.has(to);
      if (create) {
        if (appeared.has(to)) fail('plantUmlLifecycle', line);
        pending.delete(to);
      }
      accessible(to, line);
      const closeSource = returning || action === '--' || action === '--++';
      const openTarget = action === '++' || action === '--++' || (auto && !action && !dashed);
      if (closeSource) endCall(from, line);
      if (openTarget) activate(to, from);
      const number = nextNumber;
      if (number !== undefined) {
        if (!Number.isSafeInteger(number)) fail('sequenceNumbers', line);
        nextNumber += numberStep;
        drawn++;
      }
      prior = { kind: 'message', from, to, label: textLabel(text, line), line, number, dashed, startMarker: 'none',
        endMarker: arrow, create, ...(action === '!!' && { destroy: 'target' }), closeSource, ...(openTarget && { activation: '+' }) };
      events.push(prior);
      messageCount++;
      drawn++;
      if (prior.destroy) destroy(to, line);
    }

    for (const { value, line } of rows) {
      if (closed) {
        if (fence && !fenceClosed) {
          if (value !== fence) fail('plantUmlEnd', line);
          fenceClosed = true;
          continue;
        }
        fail('plantUmlSyntax', line);
      }
      if (ending.test(value)) { closed = line; continue; }
      const names = declaration.exec(value);
      const signal = message.exec(value);
      const mark = activity.exec(value);
      const note = annotation.exec(value);
      const open = fragment.exec(value);
      const create = /^create\s+(.+)$/i.exec(value);
      const leave = /^return(?:\s+(.*))?$/i.exec(value);
      const branch = /^else(?:\s+(.*))?$/i.exec(value);
      const titleText = /^title\s+(.+)$/i.exec(value);
      const autoSetting = /^autoactivate\s+(on|off)$/i.exec(value);
      const numbering = /^autonumber(?:\s+(\d+)(?:\s+(\d+))?)?$/i.exec(value);
      const box = /^box(?:\s+(.*))?$/i.exec(value);
      if (/^!pragma\s+teoz\s+true$/i.test(value)) {
        teoz = true;
      } else if (box) {
        if (boxes.current && !teoz) fail('sequenceBoxNested', line);
        boxes.open(sequenceBoxStyle(box[1] ?? '', line, 'plantuml'));
      } else if (/^end\s+box$/i.test(value)) {
        boxes.close(line);
      } else if (names?.[1]) {
        nameParticipant(names, line);
      } else if (create) {
        const declared = declaration.exec(create[1]);
        if (!declared) fail('plantUmlSyntax', line);
        const key = nameParticipant(declared, line);
        if (appeared.has(key) || pending.has(key)) fail('plantUmlLifecycle', line);
        pending.set(key, line);
      } else if (signal) {
        const [, left, arrow, right, action, text] = signal;
        const [from, to] = (arrow.startsWith('<') ? [right, left] : [left, right]).map((key) => participantName(key, line));
        send(from, to, text, line, { dashed: arrow.includes('--'), action,
          arrow: arrow.includes('>>') || arrow.includes('<<') ? 'open' : 'triangle' });
      } else if (leave) {
        const call = calls.at(-1);
        if (!call?.caller) fail('plantUmlReturn', line);
        send(call.key, call.caller, leave[1], line, { dashed: true, returning: true });
      } else if (mark) {
        const key = participantName(mark[2], line);
        accessible(key, line);
        const verb = mark[1].toLowerCase();
        if (verb === 'destroy') {
          destroy(key, line);
          events.push({ kind: 'destroy', key, line });
        } else if (verb === 'activate') {
          activate(key, prior?.to === key ? prior.from : undefined);
          if (prior?.to === key && prior === events.at(-1) && !prior.activation) prior.activation = '+';
          else events.push({ kind: 'activity', key, start: true, line });
        } else {
          endCall(key, line);
          events.push({ kind: 'activity', key, start: false, line });
        }
      } else if (note) {
        const [, where, firstId, lastId, text] = note;
        const side = where.toLowerCase().split(' ')[0];
        if (lastId && side !== 'over') fail('sequenceNote', line);
        const first = participantName(firstId, line), last = lastId ? participantName(lastId, line) : first;
        accessible(first, line);
        accessible(last, line);
        events.push({ kind: 'note', side, first, last, label: textLabel(text, line), line });
        drawn++;
      } else if (open) {
        const kind = open[1].toLowerCase();
        frames.push({ kind, line, index: events.length });
        events.push({ kind: 'open', label: heading(kind, open[2], line), line });
        drawn += 2;
      } else if (branch) {
        if (!['alt', 'par'].includes(frames.at(-1)?.kind)) fail('sequenceBranch', line);
        events.push({ kind: 'branch', label: heading('else', branch[1], line), line });
        drawn += 2;
      } else if (/^end$/i.test(value)) {
        const frame = frames.pop();
        if (!frame) fail('sequenceEnd', line);
        if (events.length === frame.index + 1) fail('sequenceFragment', frame.line);
        events.push({ kind: 'close', line });
      } else if (titleText) {
        if (title) fail('plantUmlSyntax', line);
        title = textLabel(titleText[1].replace(/^"(.*)"$/, '$1'), line);
        drawn++;
      } else if (autoSetting) {
        auto = autoSetting[1].toLowerCase() === 'on';
      } else if (numbering) {
        nextNumber = Number(numbering[1] ?? 1);
        numberStep = Number(numbering[2] ?? 1);
        if (numberStep < 1 || !Number.isSafeInteger(numberStep + nextNumber)) fail('sequenceNumbers', line);
      } else if (/^hide\s+footbox$/i.test(value)) {
        // The shared sequence layout uses one heading per participant.
      } else if (value.startsWith('!')) {
        fail('plantUmlDirective', line);
      } else {
        fail('plantUmlSyntax', line);
      }
      if (drawn > capacity) fail('capacity', line);
    }
    if (!closed) fail('plantUmlEnd', header.line);
    if (fence && !fenceClosed) fail('plantUmlEnd', closed);
    if (boxes.current) fail('sequenceBoxClose', boxes.current.line);
    if (frames.length) fail('sequenceClose', frames.at(-1).line);
    if (pending.size) fail('plantUmlLifecycle', pending.values().next().value);
    if (!messageCount) fail('sequenceEmpty', header.line);
    return { participants: [...participants.values()], events, notes: [], title, messageCount };
  } catch (error) {
    if (!error.code) throw error;
    return { issue: { code: error.code, line: error.line } };
  }
}
