export const maxD2Bytes = 96 * 1024;
export const d2Accept = '.d2';
export const d2File = (name) => /\.d2$/i.test(name);

const openFence = /^(\s*)```d2[^\S\n]*\n/i;
const closeFence = /\n[ \t]*```[ \t]*\s*$/;
const declaration = /^\s*(?:shape[ \t]*:[ \t]*(?:sql_table|sequence_diagram)\b|direction[ \t]*:[ \t]*(?:up|down|left|right)[ \t]*(?:#.*)?$)/im;
const structure = /(?:->|<-|^[^\n:]+:[ \t]*[^\n]*\{)/m;

export function isD2Text(text) {
  return openFence.test(text) || declaration.test(text) && structure.test(text);
}

export function d2Source(text) {
  const fence = text.match(openFence);
  if (!fence) return text;
  return fence[1] + '\n' + text.slice(fence[0].length).replace(closeFence, '');
}
