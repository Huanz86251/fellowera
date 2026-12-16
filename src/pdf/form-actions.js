export function formActionScript(tree, limit = 512) {
  const root = tree?.root;
  return root?.type === 'javascript' && !root.next?.length && !tree.incomplete && !tree.warnings?.length &&
    root.script.length <= limit ? root.script : '';
}

export function formActionText(argument, limit) {
  let valid = true;
  const text = argument.replace(/\\(?:u([\da-f]{4})|x([\da-f]{2})|(.))/giu, (_, unicode, byte, character) => {
    if (unicode || byte) return String.fromCharCode(parseInt(unicode ?? byte, 16));
    if (character === '"' || character === "'" || character === '\\') return character;
    valid = false;
    return '';
  });
  return valid && text.length <= limit && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(text) ? text : null;
}

const calculateCall = /^\s*AFSimple_Calculate\s*\(\s*(["'])(SUM|PRD|AVG|MIN|MAX)\1\s*,([\s\S]*?)\)\s*;?\s*(?:\/\* pdf24: decimal comma \*\/ (?<pdf24>[\s\S]+))?$/u;
const pdf24Steps = {
  SUM: 'v += n;', AVG: 'v += n;', PRD: 'v = i ? v * n : n;',
  MIN: 'v = i ? Math.min(v, n) : n;', MAX: 'v = i ? Math.max(v, n) : n;',
};

function fieldNames(source) {
  const wrapper = /^(?:new\s+Array\s*\(([\s\S]*)\)|\[([\s\S]*)\])$/u.exec(source);
  const contents = (wrapper ? wrapper[1] ?? wrapper[2] : source).trim();
  const names = [];
  const quoted = /\s*(?:"((?:[^"\\\r\n]|\\.)*)"|'((?:[^'\\\r\n]|\\.)*)')\s*/uy;
  let cursor = 0;
  while (cursor < contents.length) {
    quoted.lastIndex = cursor;
    const match = quoted.exec(contents);
    if (!match) return null;
    const name = formActionText(match[1] ?? match[2], 2048);
    if (!name) return null;
    names.push(name);
    cursor = quoted.lastIndex;
    if (cursor === contents.length) break;
    if (!wrapper || contents[cursor++] !== ',' || cursor === contents.length) return null;
  }
  return wrapper ? names : names[0]?.split(/, ?/u) ?? null;
}

function matchesPdf24Calculation(operation, operands, suffix) {
  // Match the complete exported decimal-comma action, including its repeated operand list.
  const average = operation === 'AVG' ? 'if (a.length) v = v / a.length; ' : '';
  return operands.startsWith('new Array(') && suffix.trimEnd() ===
    `var a = ${operands}; var v = 0; for (var i = 0; i < a.length; i++) { var g = this.getField(a[i]); ` +
    `var n = g ? AFMakeNumber(g.value) : 0; if (n == null || isNaN(n)) n = 0; ${pdf24Steps[operation]} } ` +
    `${average}event.value = Math.round(v * 1e6) / 1e6;`;
}

export function formCalculationScript(operation, sources, previous) {
  const operands = `new Array(${sources.map((name) => JSON.stringify(name)).join(', ')})`;
  const script = `AFSimple_Calculate("${operation}", ${operands});`;
  const call = calculateCall.exec(previous ?? '');
  const suffix = call?.groups.pdf24;
  if (!suffix) return script;
  const oldOperands = call[3].trim();
  if (!matchesPdf24Calculation(operation, oldOperands, suffix)) return '';
  return `${script} /* pdf24: decimal comma */ var a = ${operands}${suffix.slice('var a = '.length + oldOperands.length)}`;
}

export function readFormCalculationScript(script) {
  if (!script || script.length > 65_536) return null;
  const call = calculateCall.exec(script);
  if (!call) return null;
  const [, , operation, source] = call;
  const operands = source.trim(), { pdf24 } = call.groups;
  const sources = (!pdf24 || matchesPdf24Calculation(operation, operands, pdf24)) && fieldNames(operands);
  return sources?.length && sources.every(Boolean) ? { operation, sources } : null;
}
