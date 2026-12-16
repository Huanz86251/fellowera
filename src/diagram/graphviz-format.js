export const maxGraphvizBytes = 96 * 1024;
export const graphvizAccept = '.dot,.gv';
export const graphvizFile = (name) => /\.(?:dot|gv)$/i.test(name);

export function graphvizText(source) {
  const fence = source.match(/^(\s*)```(?:dot|graphviz)[^\S\n]*\n/i);
  if (fence) {
    // Keep Graphviz's line numbers aligned with the editable source, including the fence.
    return fence[1] + '\n' + source.slice(fence[0].length).replace(/\n[ \t]*```[ \t]*\s*$/, '');
  }
  return source;
}

export function isGraphvizText(source) {
  if (/^\s*```(?:dot|graphviz)\b/i.test(source)) return true;
  const leadingComments = /^(?:\s+|(?:#[^\n]*|\/\/[^\n]*)(?:\n|$)|\/\*[\s\S]*?\*\/)+/;
  const text = source.replace(leadingComments, '');
  return /^(?:strict\s+)?digraph\b/i.test(text) ||
    /^(?:strict\s+)?graph\s*(?:\{|(?:"(?:\\.|[^"\\])*"|[^\s{]+)\s*\{)/i.test(text);
}
