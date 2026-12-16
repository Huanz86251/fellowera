import { sourceTitle, texGroup } from './authoring.js';
import { resolveProjectPath } from './projectPaths.js';

const observationLimit = 10000;
const cleverefFields = /^\[([^\[\]]*)\](?:\[[^\[\]]*\]){2}/;

export function cleverefLabelType(name, number, page) {
  return name.endsWith('@cref') && cleverefFields.test(page) ? cleverefFields.exec(number)?.[1] ?? null : null;
}

export function externalReferenceHook(record, epoch) {
  const command = '\\' + record + '@';
  const tag = 'STRATAXR-' + epoch + '-';
  const write = (kind, payload) => '\\immediate\\write-1{' + tag + kind + '}'
    + '\\immediate\\write-1{' + payload + '}\\immediate\\write-1{' + tag + 'END}';
  // Both xr packages pass one complete auxiliary line to XR@test. Inspect
  // its newlabel branch, then replay the original tokens with no substitutions.
  return [
    '\\def' + command + 'Count{0}',
    '\\long\\def' + command + 'Write#1#2{\\ifnum' + command + 'Count<' + (observationLimit + 1) + '\\relax'
      + '\\xdef' + command + 'Count{\\the\\numexpr' + command + 'Count+1\\relax}'
      + '\\ifnum' + command + 'Count=' + (observationLimit + 1) + '\\relax\\immediate\\write-1{' + tag + 'LIMIT}'
      + '\\else' + write('#1', '#2') + '\\fi\\fi}',
    '\\def' + command + 'Loop#1{' + command + 'Write{FILE}{{#1}}'
      + command + 'NativeLoop{#1}}',
    '\\long\\def' + command + 'Test#1\\XR@{' + command + 'Observe#1\\XR@' + command + 'NativeTest#1\\XR@}',
    '\\long\\def' + command + 'Observe#1#2#3#4\\XR@{\\ifx#1\\newlabel\\begingroup\\escapechar=-1\\relax'
      + '\\edef' + command + 'Key{\\expandafter\\string\\csname r@\\XR@prefix#2\\endcsname}'
      + '\\escapechar=92\\relax'
      + command + 'Write{LABEL}{{' + command + 'Key}{\\detokenize{#2}}{\\detokenize{#3}}{\\ifdefined\\XR@URL\\XR@URL\\fi}}'
      + '\\endgroup\\fi}',
    '\\def' + command + 'Install{\\ifdefined\\XR@loop\\ifdefined\\XR@test'
      + '\\ifx\\XR@loop' + command + 'Loop\\else\\let' + command + 'NativeLoop\\XR@loop\\let\\XR@loop' + command + 'Loop\\fi'
      + '\\ifx\\XR@test' + command + 'Test\\else\\let' + command + 'NativeTest\\XR@test\\let\\XR@test' + command + 'Test\\fi\\fi\\fi}',
    '\\AddToHook{package/xr/after}[' + record + ']{' + command + 'Install}',
    '\\AddToHook{package/xr-hyper/after}[' + record + ']{' + command + 'Install}',
  ].join('');
}

export function externalAuxiliaryPath(main, name) {
  return resolveProjectPath(main, name.trim().replace(/^"(.*)"$/, '$1'));
}

export function observeExternalReferences(outcome, epoch, main) {
  if (!/^[a-f0-9]{32}$/.test(epoch)) return outcome;
  const tag = 'STRATAXR-' + epoch + '-';
  const pattern = new RegExp('^' + tag + '(?:(FILE|LABEL)\\r?\\n([\\s\\S]*?)^' + tag
    + 'END|LIMIT)[ \\t]*(?:\\r?\\n|$)', 'gm');
  const files = new Set(), labels = new Map();
  let complete = true, current;
  const log = (outcome.log || '').replace(pattern, (_message, type, body) => {
    if (!type) { complete = false; return ''; }
    // TeX wraps transcript output inside groups at its print width.
    const value = body.replace(/\r?\n/g, '');
    const first = texGroup(value, 0);
    if (!first) { complete = false; return ''; }
    if (type === 'FILE') {
      const path = externalAuxiliaryPath(main, first.text);
      if (!path || value.slice(first.to).trim()) { complete = false; current = null; return ''; }
      files.add(path);
      current = { auxiliary: path, occurrences: new Map() };
      return '';
    }
    const second = texGroup(value, first.to);
    const third = second && texGroup(value, second.to);
    const fourth = third && texGroup(value, third.to);
    if (!fourth || value.slice(fourth.to).trim()) { complete = false; return ''; }
    const number = texGroup(third.text, 0);
    const page = number && texGroup(third.text, number.to);
    if (!current?.auxiliary || !first.text.startsWith('r@') || !page) { complete = false; return ''; }
    const name = first.text.slice(2), sourceName = second.text, destination = fourth.text;
    const identity = JSON.stringify([name, sourceName, destination]);
    const occurrence = (current.occurrences.get(identity) || 0) + 1;
    current.occurrences.set(identity, occurrence);
    const origin = JSON.stringify([current.auxiliary, name, sourceName, destination, occurrence]);
    const caption = texGroup(third.text, page.to);
    const anchor = caption && texGroup(third.text, caption.to);
    const title = caption ? sourceTitle(caption.text) : '';
    const previous = labels.get(origin);
    if (previous && (previous.number !== number.text || previous.page !== page.text || previous.title !== title)) complete = false;
    // cleveref exports its formatting tuple as a second native label. A
    // literal author key with the same suffix still has ordinary values.
    const formatType = cleverefLabelType(sourceName, number.text, page.text);
    // Repeating an identical import of the same record is idempotent. Keep
    // separate records for distinct owners and repeated labels in one file.
    labels.set(origin, { origin, auxiliary: current.auxiliary, name, sourceName, destination,
      number: number.text, page: page.text, title, anchor: anchor?.text, formatType, packageMetadata: formatType !== null });
    return '';
  });
  if (new RegExp('^' + tag, 'm').test(log)) complete = false;
  return { ...outcome, log, externalObservation: { complete, labels: [...labels.values()], files: [...files] } };
}
