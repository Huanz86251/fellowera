const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const styles = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', sc: 'smallcaps', sup: 'sup', sub: 'sub', span: 'span' };

function unescapeEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, name) => {
    name = name.toLowerCase();
    if (name[0] !== '#') return entities[name];
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 31 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : entity;
  });
}

// Keep a small inert representation of Zotero's inline bibliography markup.
export function bibliographyTextParts(value) {
  const root = [];
  const stack = [{ children: root }];
  const tagPattern = /<(\/?)(b|strong|i|em|sc|sup|sub|span)(?=[\s>])([^<>]*)>/gi;
  let from = 0;
  for (const match of value.matchAll(tagPattern)) {
    const parent = stack.at(-1);
    if (match.index > from) parent.children.push(unescapeEntities(value.slice(from, match.index)));
    const tag = match[2].toLowerCase();
    if (match[1]) {
      if (tag === parent.tag) stack.pop();
      else parent.children.push(match[0]);
    } else if (stack.length < 12) {
      const style = tag === 'span' && /font-variant\s*:\s*small-caps\b/i.test(match[3]) ? 'smallcaps' : styles[tag];
      const children = [];
      parent.children.push({ style, children });
      stack.push({ tag, children });
    } else parent.children.push(match[0]);
    from = match.index + match[0].length;
  }
  if (from < value.length) stack.at(-1).children.push(unescapeEntities(value.slice(from)));
  return root;
}

export function bibliographyPlainText(parts) {
  return parts.map((part) => {
    if (typeof part === 'string') return part;
    const text = bibliographyPlainText(part.children);
    if ((part.style === 'sup' || part.style === 'sub') && text) {
      return (part.style === 'sup' ? '^' : '_') + (Array.from(text).length === 1 ? text : '(' + text + ')');
    }
    return text;
  }).join('');
}

export function bibliographySpokenTitle(parts, t) {
  let hasScripts = false;
  function read(pieces) {
    return pieces.map((part) => {
      if (typeof part === 'string') return part;
      const content = read(part.children);
      const text = content.trim();
      if (!text || !['sup', 'sub'].includes(part.style)) return content;
      hasScripts = true;
      return part.style === 'sup' ? t(' 上标 ' + text + ' 上标结束 ', ' superscript ' + text + ' end superscript ')
        : t(' 下标 ' + text + ' 下标结束 ', ' subscript ' + text + ' end subscript ');
    }).join('');
  }
  const spoken = read(parts || []);
  return hasScripts ? spoken.replace(/\s+/g, ' ').trim() : '';
}

export function bibliographyOptionName(details, t) {
  const title = bibliographySpokenTitle(details.titleParts, t);
  return title ? [title, details.author, details.year, details.genre, details.doi].filter(Boolean).join(' · ') : undefined;
}
