export const maxDbmlBytes = 96 * 1024;
export const dbmlAccept = '.dbml';
export const dbmlFile = (name) => /\.dbml$/i.test(name);

const openFence = /^(\s*)```dbml[^\S\n]*\n/i;
const closeFence = /\n[ \t]*```[ \t]*\s*$/;
const tableDeclaration = /^[ \t]*Table[ \t]+(?:"[^"\n]+"|[\w\u0080-\uffff]+)(?:[ \t]*\.[ \t]*(?:"[^"\n]+"|[\w\u0080-\uffff]+))?(?:[ \t]+as[ \t]+(?:"[^"\n]+"|[\w\u0080-\uffff]+))?(?:[ \t]*\[[^\n]*\])?\s*\{/im;

export function isDbmlText(text) {
  return openFence.test(text) || tableDeclaration.test(text);
}

export function dbmlSource(text) {
  const fence = text.match(openFence);
  if (!fence) return text;
  return fence[1] + '\n' + text.slice(fence[0].length).replace(closeFence, '');
}
