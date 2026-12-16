import { literalSource, sourceCommands, sourcePoint, sourceScope, texGroup } from './authoring.js';

function readIndexEntry(row) {
  const command = /^\s*\\indexentry(?=\s|\{)/.exec(row || '');
  const key = command && texGroup(row, command[0].length);
  const page = key && texGroup(row, key.to);
  return page && !row.slice(page.to).trim() ? key.text : null;
}

function indexLocations(project, failure, entries) {
  const matches = new Map();
  const codes = new Map();
  if (!entries.size) return { matches, codes };
  for (const path of failure.sourcePaths || []) {
    const source = project.files[path];
    if (typeof source !== 'string' || !source.includes('\\index')) continue;
    const code = literalSource(source);
    codes.set(path, code);
    let end = code.length;
    for (const { name, from, to } of sourceCommands(code)) {
      if (from >= end) break;
      if (name === 'endinput' || name === 'end' && texGroup(code, to)?.text === 'document') {
        const scope = sourceScope(code, from);
        if (scope && !scope.braces && !scope.conditional) {
          if (name === 'end') break;
          const newline = code.indexOf('\n', to);
          end = newline < 0 ? code.length : newline;
        }
      }
      if (name !== 'index') continue;
      const named = texGroup(code, to, '[', ']');
      if (named ? named.text.trim() !== failure.name : !failure.defaultIndex) continue;
      const key = texGroup(code, named?.to ?? to);
      if (!key || !entries.has(key.text) || key.text !== source.slice(key.start, key.end)) continue;
      if (!matches.has(key.text)) matches.set(key.text, []);
      const locations = matches.get(key.text);
      if (locations.length >= 6) continue;
      const point = sourcePoint(source, key.start);
      locations.push({ path, ...point, from: key.start, commandFrom: from, selectionLength: key.text.length });
    }
  }
  return { matches, codes };
}

export function projectIndexProblems(failure, project) {
  const entries = failure.problems.map(({ row }) => failure.name ? readIndexEntry(row) : null);
  const { matches, codes } = indexLocations(project, failure, new Set(entries.filter(Boolean)));
  return failure.problems.map(({ line, row, message, correction }, index) => {
    const key = entries[index];
    const locations = matches.get(key) || [];
    const [location] = locations;
    const fixes = [];
    if (locations.length === 1 && correction && key[correction.offset] === correction.separator) {
      const scope = sourceScope(codes.get(location.path), location.commandFrom);
      if (scope && !scope.braces && !scope.conditional && !scope.explicitGroups) {
        const from = location.from + correction.offset;
        fixes.push({ path: location.path, line: location.line, from, to: from + correction.separator.length,
          expected: correction.separator, insert: correction.quote + correction.separator });
      }
    }
    return {
      message: 'MakeIndex failed for ' + failure.input + '. ' + message,
      location: locations.length === 1 ? location : undefined,
      guide: {
        type: 'index-entry', path: failure.input, line, row, nativeMessage: message, key,
        separator: correction?.separator, locations, fixes,
      },
    };
  });
}
