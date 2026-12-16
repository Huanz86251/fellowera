const markPattern = /_{3,}|\[\s*\]|[☐□]/gu;
const labelledLine = /[:：]$|\b(?:name|address|date|time|phone|mobile|number|email|notes?|quantity|signature|initials?|location|city|state|postcode)\b|姓名|地址|备注|电话|邮箱|签名|日期/u;
const instructionStart = /^(?:check (?:the|this|only)\b|see instructions\b|refer to\b|under penalties\b|before you\b|if (?:you|the)\b|note:\s)/iu;
const right = ({ x, width }) => x + width;
const bottom = ({ y, height }) => y + height;
const center = ({ y, height }) => y + height * .5;

function overlap(a, b) {
  const width = Math.max(0, Math.min(right(a), right(b)) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y));
  return width * height / Math.max(1, Math.min(a.width * a.height, b.width * b.height));
}

export function formLabel(text) {
  return text.trim().replace(/[:：\s]+$/u, '').replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1').slice(0, 120);
}

export function formName(label) {
  return label.replace(/[.\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 80);
}

export function markParts(text) {
  const pieces = [];
  let start = 0;
  for (const match of text.matchAll(markPattern)) {
    if (match.index > start) pieces.push({ start, end: match.index });
    start = match.index + match[0].length;
    pieces.push({ start: match.index, end: start, shape: match[0][0] === '_' ? 'line' : 'square' });
  }
  if (start < text.length) pieces.push({ start, end: text.length });
  return pieces;
}

function nearby(hints, mark, scale, direction) {
  let best = null;
  let score = Infinity;
  for (const hint of hints) {
    if (hint.height > scale * 28 || hint.text.length > 58 || instructionStart.test(hint.text) ||
        direction !== 'right' && !/\p{L}/u.test(hint.text)) continue;
    const dx = direction === 'right' ? hint.x - right(mark) : mark.x - right(hint);
    const dy = mark.height ? Math.abs(center(hint) - center(mark)) : Math.abs(bottom(hint) - mark.y);
    if (direction === 'above') {
      const gap = mark.y - bottom(hint);
      if (Math.abs(hint.x - mark.x) > scale * 36 || gap < -scale * 3 || gap > scale * 30 ||
          mark.shape === 'line' && !labelledLine.test(hint.text.toLocaleLowerCase())) continue;
      const distance = Math.abs(gap) * 2 + Math.abs(hint.x - mark.x);
      if (distance < score) { best = hint; score = distance; }
    } else if (dx >= -scale * 3 && dx <= scale * (direction === 'left' ? 170 : 80) &&
        dy < Math.max(scale * 9, Math.min(scale * 17, hint.height * .72 + mark.height * .2))) {
      const distance = Math.abs(dx) + dy * 3;
      if (distance < score) { best = hint; score = distance; }
    }
  }
  return best;
}

function labelledBand(mark, hints, scale) {
  const top = hints.filter((hint) => hint.x >= mark.x - scale * 2 && hint.x < mark.x + scale * 48 &&
    hint.y >= mark.y - scale * 2 && bottom(hint) < bottom(mark) - scale * 10);
  if (!top.length) return null;
  const heading = top.reduce((first, hint) => hint.y < first.y ? hint : first);
  if (instructionStart.test(heading.text)) return null;
  const label = formLabel(heading.text.split(/\.\s/u)[0]);
  if (!label || label.length > 60) return null;
  const y = Math.max(...top.map(bottom)) + scale;
  return { label, box: { x: mark.x + scale * 2, y, width: mark.width - scale * 4, height: bottom(mark) - y - scale * 2 } };
}

function radioFields(rounds, hints, scale) {
  const fields = [];
  let row = [];
  function finish() {
    if (row.length >= 2) {
      const prompt = nearby(hints, row[0], scale, 'left');
      const names = row.map(({ choice }) => formLabel(choice.text));
      if (prompt && new Set(names).size === names.length && !names.includes('Off')) {
        fields.push({ kind: 'radio', label: formLabel(prompt.text), selected: true,
          boxes: row.map((box, i) => ({ x: box.x, y: box.y, width: box.width, height: box.height, choice: names[i] })) });
      }
    }
    row = [];
  }
  const rows = [];
  for (const mark of rounds) {
    let group = rows.find((entry) => Math.abs(entry.y - center(mark)) < scale * 6);
    if (!group) { group = { y: center(mark), items: [] }; rows.push(group); }
    group.items.push(mark);
  }
  for (const group of rows) {
    for (const mark of group.items.sort((a, b) => a.x - b.x)) {
      const choice = nearby(hints, mark, scale, 'right');
      if (!choice) continue;
      if (row.length && (choice === row.at(-1).choice || mark.x - row.at(-1).x > scale * 210)) finish();
      row.push({ ...mark, choice });
    }
    finish();
  }
  return fields;
}

export function classifyFormMarks(marks, words, existing, scale, height) {
  const smallMarks = marks.filter(({ shape }) => shape === 'square' || shape === 'round');
  const hints = words.filter((word) => /[\p{L}\p{N}]/u.test(word.text) &&
    !(word.ocr && /^(?:[Oo0]|\[[l1I])$/u.test(word.text) && smallMarks.some((mark) => overlap(word, mark) > .65)));
  const fields = [];
  const rounds = [];
  for (const mark of [...marks].sort((a, b) => (a.shape === 'line') - (b.shape === 'line'))) {
    const square = mark.shape === 'square';
    const tall = mark.height > scale * 37 && mark.shape === 'box';
    const band = mark.shape === 'band' ? labelledBand(mark, hints, scale) : null;
    if (mark.shape === 'band' && !band) continue;
    const hint = square || mark.shape === 'round' ? nearby(hints, mark, scale, 'right') :
      (tall ? null : nearby(hints, mark, scale, 'left')) ?? nearby(hints, mark, scale, 'above');
    let box = band?.box ?? mark;
    if (mark.shape === 'line') {
      if (!hint && !mark.glyph && (hints.length || mark.y < height * .17 || mark.y > height * .93)) continue;
      if (!mark.glyph && hints.some((word) => mark.y >= word.y && mark.y <= bottom(word) &&
          Math.min(right(word), right(mark)) - Math.max(word.x, mark.x) > Math.min(word.width, mark.width) * .65)) continue;
      const h = Math.min(scale * 27, Math.max(scale * 16, (hint?.height ?? 0) * 1.3));
      box = { ...mark, y: Math.max(0, mark.y - h - scale * .5), height: h };
    } else if (mark.shape === 'box') {
      const inset = scale;
      box = { ...mark, x: mark.x + inset, y: mark.y + inset, width: mark.width - 2 * inset, height: mark.height - 2 * inset };
    }
    if (bottom(box) > height || existing.some((field) => overlap(field, box) > .45) ||
      hints.some((word) => word !== hint && overlap(word, box) > .6) ||
      fields.some(({ boxes }) => boxes.some((part) => overlap(part, box) > .68))) continue;
    if (mark.shape === 'round') rounds.push(box);
    else fields.push({ kind: square ? 'checkbox' : tall ? 'multiline' : 'text', label: band?.label ?? (hint ? formLabel(hint.text) : ''),
      selected: !band && Boolean(hint || mark.glyph), boxes: [box] });
  }
  fields.push(...radioFields(rounds.filter((mark) => !fields.some(({ boxes }) => overlap(boxes[0], mark) > .65)), hints, scale));
  return fields.sort((a, b) => Math.abs(a.boxes[0].y - b.boxes[0].y) < scale * 4 ?
    a.boxes[0].x - b.boxes[0].x : a.boxes[0].y - b.boxes[0].y);
}
