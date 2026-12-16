export const maxPostgresBytes = 512 * 1024;
export const sqlAccept = '.sql';
export const sqlFile = (name) => /\.sql$/i.test(name);

const openFence = /^(\s*)```(?:postgresql|postgres|pgsql|sql)[^\S\n]*\n/i;
const closeFence = /\n[ \t]*```[ \t]*\s*$/;
const createTable = /^[ \t]*CREATE\s+(?:(?:(?:GLOBAL|LOCAL)\s+)?TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:[^"\n]|"")+"|[\w\u0080-\uffff]+)(?:[ \t]*\.[ \t]*(?:"(?:[^"\n]|"")+"|[\w\u0080-\uffff]+))?\s*(?:\(|OF\b|PARTITION\s+OF\b)/im;

export const isPostgresText = (text) => openFence.test(text) || createTable.test(text);

export function postgresSource(text) {
  const fence = text.match(openFence);
  return fence ? fence[1] + '\n' + text.slice(fence[0].length).replace(closeFence, '') : text;
}

export function maskPgDumpEnvelope(source) {
  const parts = source.split(/(\r\n|\n|\r)/);
  let first = -1, last = -1;
  for (let index = 0; index < parts.length; index += 2) {
    const value = parts[index].trim();
    if (!value || value.startsWith('--')) continue;
    if (first < 0) first = index;
    last = index;
  }
  const open = parts[first]?.match(/^[ \t]*\\restrict[ \t]+([a-z0-9]+)[ \t]*$/i);
  const close = parts[last]?.match(/^[ \t]*\\unrestrict[ \t]+([a-z0-9]+)[ \t]*$/i);
  if (open && close && open[1] === close[1] && first !== last) {
    parts[first] = ' '.repeat(parts[first].length);
    parts[last] = ' '.repeat(parts[last].length);
    return parts.join('');
  }
  return source;
}
