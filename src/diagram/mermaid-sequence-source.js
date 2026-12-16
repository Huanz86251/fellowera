import { fail, plainLabel, readMermaidSource, mermaidSourceLines } from './mermaid-source.js';
import { maxDiagramLabel } from './model.js';
import { sequenceBoxScope, sequenceBoxStyle } from './sequence-boxes.js';
import { sequenceRoles } from './sequence-roles.js';

const participantId = '[\\p{L}\\p{N}_$][\\p{L}\\p{N}\\p{M}_$]*(?:[.-][\\p{L}\\p{N}\\p{M}_$]+)*';
const declaration = new RegExp('^(?:(create)\\s+)?(actor|participant)\\s+(' + participantId + ')(?=\\s|@\\{|$)(.*)$', 'iu');
const option = /^(?<key>[-\w]+|"[-\w]+"|'[-\w]+')[ \t]*:[ \t]*(?<value>"(?:[^"\\\n]|\\.)*"|'(?:[^'\n]|'')*'|(?!["'\[{])[^\s,][^,\n]*?)[ \t]*(?:,|\n|$)/;
const destruction = new RegExp('^destroy\\s+(' + participantId + ')$', 'iu');
const noteLine = new RegExp('^note\\s+(right of|left of|over)\\s+(' + participantId + ')(?:\\s*,\\s*(' + participantId + '))?\\s*:\\s*(.*)$', 'iu');
const activity = new RegExp('^(activate|deactivate)\\s+(' + participantId + ')$', 'iu');
const message = new RegExp('^(' + participantId + ')\\s*(<<--?>>|--?>>?|--?[x)])\\s*([+-])?\\s*(' + participantId + ')\\s*:\\s*(.*)$', 'u');

const fragments = /^(alt|par|loop|opt|break|critical)(?:\s+(.*))?$/i;
const sections = /^(else|and|option)(?:\s+(.*))?$/i;
const branchOf = { else: 'alt', and: 'par', option: 'critical' };
const marker = (arrow) => arrow.endsWith('x') ? 'cross' : arrow.endsWith(')') ? 'open' : arrow.endsWith('>>') ? 'triangle' : 'none';

function fragmentLabel(kind, text, line) {
  const label = plainLabel(text ?? '', line);
  const name = label ? kind + ' · ' + label : kind;
  if (name.length > maxDiagramLabel) fail('longLabel', line);
  return name;
}

function participantOptions(text, line, rows, note) {
  const parts = [];
  let close = text.indexOf('}');
  while (close < 0) {
    parts.push(text);
    text = rows.next().value?.value;
    if (text === undefined) fail('unclosed', line);
    close = text.indexOf('}');
  }
  parts.push(text.slice(0, close));
  const rest = text.slice(close + 1).trim();
  let remaining = parts.join('\n').trim();
  if (!remaining) fail('sequenceOptions', line);
  let role, alias;
  while (remaining) {
    const field = option.exec(remaining);
    if (!field) fail('sequenceOptions', line);
    const { key, value } = field.groups;
    const name = key.replace(/["']/g, '');
    if (name === 'type' || name === 'alias') {
      const label = value.startsWith("'") ? plainLabel(value.slice(1, -1).replaceAll("''", "'"), line, { sourceQuotes: false }) :
        plainLabel(value, line);
      if (name === 'type') {
        role = label.toLowerCase();
        if (!sequenceRoles.includes(role)) fail('sequenceRole', line);
      } else alias = label;
    } else note('config', line);
    remaining = remaining.slice(field[0].length).trimStart();
  }
  return { rest, role, alias };
}

export function parseMermaidSequence(source, capacity) {
  try {
    const { part, notes, note, title } = readMermaidSource(source);
    const rows = mermaidSourceLines(part, note);
    const header = rows.next().value;
    if (!/^sequenceDiagram$/i.test(header?.value ?? '')) fail('sequenceHeader', header?.line ?? part.base);
    const participants = new Map();
    const ended = new Set();
    const events = [];
    const stack = [];
    const boxes = sequenceBoxScope(capacity);
    let creation, termination;
    let numbering = null;
    let drawn = Number(Boolean(title));
    let messageCount = 0;

    function participant(key, line) {
      if (!participants.has(key)) {
        participants.set(key, { key, label: plainLabel(key, line), line });
        drawn += 2;
      }
      return participants.get(key);
    }

    for (const row of rows) {
      const { value, line } = row;
      const named = declaration.exec(value);
      const destroy = destruction.exec(value);
      const signal = message.exec(value);
      const annotation = noteLine.exec(value);
      const active = activity.exec(value);
      const opening = fragments.exec(value);
      const branch = sections.exec(value);
      const numbers = /^autonumber(?:\s+(off|on|\d+)(?:\s+(\d+))?)?$/i.exec(value);
      const box = /^box(?:\s+(.*))?$/i.exec(value);
      const end = /^end$/i.test(value);
      if (box) {
        if (boxes.current) fail('sequenceBoxNested', line);
        boxes.open(sequenceBoxStyle(box[1] ?? '', line, 'mermaid'));
        continue;
      }
      if (boxes.current) {
        if (end) { boxes.close(line); continue; }
        if ((!named || named[1]) && !destroy) fail('sequenceBoxDeclaration', line);
      }
      if (named) {
        const [, create, keyword, key, suffix] = named;
        const tail = suffix.trim();
        const options = tail.startsWith('@{') ? participantOptions(tail.slice(2), line, rows, note) : { rest: tail };
        const external = /^as\s+(.+)$/i.exec(options.rest)?.[1];
        if (options.rest && external === undefined) fail('sequenceSyntax', line);
        const alias = external === undefined ? options.alias : plainLabel(external, line);
        const role = options.role ?? (keyword.toLowerCase() === 'actor' ? 'actor' : undefined);
        if (create) {
          if (creation) fail('sequenceCreateMessage', creation.line);
          if (participants.has(key)) fail('sequenceActorId', line);
          if (termination?.key === key) fail('sequenceLifetimePair', line);
          creation = { key, line };
        }
        const entry = participant(key, line);
        boxes.assign(entry, line);
        if (alias !== undefined) entry.label = alias || key;
        if (role !== undefined) {
          drawn += Number(role !== 'participant') - Number(Boolean(entry.role));
          entry.role = role === 'participant' ? undefined : role;
        }
      } else if (destroy) {
        const [, key] = destroy;
        if (termination) fail('sequenceDestroyMessage', termination.line);
        if (ended.has(key)) fail('sequenceActorEnded', line);
        if (creation?.key === key) fail('sequenceLifetimePair', line);
        termination = { key, line };
      } else if (signal) {
        const [, from, arrow, activation, to, text] = signal;
        if (creation && creation.key !== to) fail('sequenceCreateMessage', creation.line);
        if (termination && termination.key !== from && termination.key !== to) fail('sequenceDestroyMessage', termination.line);
        if (ended.has(from) || ended.has(to)) fail('sequenceActorEnded', line);
        participant(from, line);
        participant(to, line);
        const number = numbering?.enabled ? numbering.next : undefined;
        if (number !== undefined) {
          if (!Number.isSafeInteger(number)) fail('sequenceNumbers', line);
          numbering.next += numbering.step;
        }
        const endMarker = marker(arrow);
        const destroySide = termination ? (termination.key === to ? 'target' : 'source') : undefined;
        events.push({ kind: 'message', from, to, label: plainLabel(text, line), line, activation, number,
          dashed: arrow.includes('--'), startMarker: arrow.startsWith('<<') ? 'triangle' : 'none', endMarker,
          ...(creation && { create: true }), ...(destroySide && { destroy: destroySide }) });
        if (termination) ended.add(termination.key);
        creation = termination = undefined;
        messageCount++;
        drawn += 1 + Number(number !== undefined) + Number(activation === '+') +
          Number(Boolean(destroySide && (destroySide === 'source' || endMarker !== 'cross')));
      } else if (annotation) {
        const [, where, first, second, text] = annotation;
        const side = where.toLowerCase().split(' ')[0];
        if (side !== 'over' && second) fail('sequenceNote', line);
        participant(first, line);
        if (second) participant(second, line);
        events.push({ kind: 'note', side, first, last: second ?? first, label: plainLabel(text, line), line });
        drawn++;
      } else if (active) {
        const [, verb, key] = active;
        participant(key, line);
        const start = verb.toLowerCase() === 'activate';
        if (start && ended.has(key)) fail('sequenceActorEnded', line);
        events.push({ kind: 'activity', key, start, line });
        drawn += Number(start);
      } else if (opening) {
        const kind = opening[1].toLowerCase();
        stack.push({ kind, line, firstEvent: events.length });
        events.push({ kind: 'open', label: fragmentLabel(kind, opening[2], line), line });
        drawn += 2;
      } else if (branch) {
        const kind = branch[1].toLowerCase();
        if (stack.at(-1)?.kind !== branchOf[kind]) fail('sequenceBranch', line);
        events.push({ kind: 'branch', label: fragmentLabel(kind, branch[2], line), line });
        drawn += 2;
      } else if (end) {
        const opened = stack.pop();
        if (!opened) fail('sequenceEnd', line);
        if (events.length === opened.firstEvent + 1) fail('sequenceFragment', opened.line);
        events.push({ kind: 'close', line });
      } else if (numbers) {
        const setting = numbers[1]?.toLowerCase();
        const step = Number(numbers[2] ?? 1);
        if (step < 1 || !Number.isSafeInteger(step) || numbers[2] && ['on','off'].includes(setting)) fail('sequenceNumbers', line);
        if (setting === 'off') {
          if (numbering) numbering.enabled = false;
        } else if (setting === 'on' && numbering) {
          numbering.enabled = true;
        } else {
          const next = !setting || setting === 'on' ? 1 : Number(setting);
          if (!Number.isSafeInteger(next)) fail('sequenceNumbers', line);
          numbering = { next, step, enabled: true };
        }
      } else {
        fail(/^note\b/i.test(value) ? 'sequenceNote' : 'sequenceSyntax', line);
      }
      if (drawn > capacity) fail('capacity', line);
    }
    if (creation) fail('sequenceCreateMessage', creation.line);
    if (termination) fail('sequenceDestroyMessage', termination.line);
    if (boxes.current) fail('sequenceBoxClose', boxes.current.line);
    if (stack.length) fail('sequenceClose', stack.at(-1).line);
    if (!participants.size || !events.some(({ kind }) => kind === 'message' || kind === 'note')) fail('sequenceEmpty', header.line);
    return { participants: [...participants.values()], events, notes, title, messageCount };
  } catch (error) {
    if (!error.code) throw error;
    return { issue: { code: error.code, line: error.line } };
  }
}
