// Keep mandatory breaks in pasted text before XML cleaning strips control
// characters. A break inside a cell or hyperlink should not split the object.
export function wordDisplayText(text) {
  return text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/gu, '\n');
}

// Both the preview and the DOCX writer consume the same anchored cells.
export function wordTableRows(block) {
  return block.cells ?? block.rows.map((row, index) => row.map((text, column) => ({
    text, column, rowSpan: 1, colSpan: 1, header: index === 0, scope: index === 0 ? 'Column' : null,
    parts: block.rowParts?.[index]?.[column],
  })));
}

function includesRange(outer, inner) {
  return outer.top <= inner.top && outer.left <= inner.left && outer.bottom >= inner.bottom && outer.right >= inner.right;
}

function meetsRange(first, second) {
  return first.top <= second.bottom && first.bottom >= second.top && first.left <= second.right && first.right >= second.left;
}

export function wordCellRangeFits(range, rows, columns) {
  return Boolean(range && [range.top, range.left, range.bottom, range.right].every(Number.isSafeInteger) &&
    range.top <= range.bottom && range.left <= range.right &&
    includesRange({ top: 0, left: 0, bottom: rows - 1, right: columns - 1 }, range));
}

export function addWordCellMerge(merges, range, rows, columns) {
  if (!wordCellRangeFits(range, rows, columns) ||
    range.top === range.bottom && range.left === range.right) return null;
  if (merges.some((merge) => meetsRange(merge, range) && (!includesRange(range, merge) || includesRange(merge, range)))) return null;
  return [...merges.filter((merge) => !includesRange(range, merge)), range].sort((left, right) => left.top - right.top || left.left - right.left);
}

export function removeWordMergeRow(merges, row) {
  return merges.flatMap((merge) => {
    if (row > merge.bottom) return [merge];
    const top = merge.top - Number(row < merge.top);
    const bottom = merge.bottom - 1;
    if (bottom < top || bottom === top && merge.left === merge.right) return [];
    return [{ ...merge, top, bottom }];
  });
}

export function indexWordCellMerges(merges) {
  const rows = [];
  for (const merge of merges) {
    for (let row = merge.top; row <= merge.bottom; row++) {
      const columns = rows[row] ??= [];
      for (let col = merge.left; col <= merge.right; col++) columns[col] = merge;
    }
  }
  return rows;
}

function reviewedCellContent(cells, merge, partsForCell) {
  let text = '';
  let linked = false;
  const parts = [];
  for (let row = merge.top; row <= merge.bottom; row++) {
    let separator = '\n';
    for (let column = merge.left; column <= merge.right; column++) {
      const cell = cells[row][column];
      if (!cell.text.trim()) continue;
      if (text) {
        text += separator;
        parts.push({ text: separator });
      }
      const own = partsForCell?.(cell);
      if (own) {
        parts.push(...own);
        linked = true;
      } else parts.push({ text: cell.text });
      text += cell.text;
      separator = ' ';
    }
  }
  return { text, parts: linked ? parts : undefined };
}

export function wordReviewedCells(grid, merges, header, partsForCell) {
  const index = indexWordCellMerges(merges);
  return grid.cells.map((row, number) => {
    const heading = header && number === 0;
    return row.flatMap((cell, column) => {
      const merge = index[number]?.[column];
      if (merge && (merge.top !== number || merge.left !== column)) return [];
      const content = merge ? reviewedCellContent(grid.cells, merge, partsForCell) : { text: cell.text, parts: partsForCell?.(cell) };
      return [{ ...content, column, rowSpan: merge ? merge.bottom - number + 1 : 1, colSpan: merge ? merge.right - column + 1 : 1,
        header: heading, scope: heading ? 'Column' : null }];
    });
  });
}

function uniqueOffset(text, label) {
  const start = text.indexOf(label);
  return start >= 0 && text.indexOf(label, start + 1) === -1 ? start : -1;
}

export function appendWordLinkSpan(spans, text, start, end, link) {
  const last = spans.at(-1);
  if (last?.link === link && !text.slice(last.end, start).trim()) last.end = end;
  else spans.push({ start, end, link });
}

export function wordLinkParts(text, spans) {
  if (!spans?.length) return undefined;
  const parts = [];
  let from = 0;
  for (const { start, end, link } of spans) {
    if (start > from) parts.push({ text: text.slice(from, start) });
    parts.push({ text: text.slice(start, end), link });
    from = end;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

export function wordCellParts({ text, sourceText = text, sourceRuns }, spansForRun) {
  if (!sourceRuns?.length || !text.trim()) return undefined;
  let spans = [];
  for (const { run, offset } of sourceRuns) {
    for (const { start, end, link } of spansForRun(run) ?? []) {
      appendWordLinkSpan(spans, sourceText, offset + start, offset + end, link);
    }
  }
  if (!spans.length) return undefined;
  if (text !== sourceText) {
    const [first] = spans;
    if (spans.length === 1 && !sourceText.slice(0, first.start).trim() && !sourceText.slice(first.end).trim()) {
      return [{ text, link: first.link }];
    }
    // A changed mixed cell can keep an unchanged label only at an unambiguous position.
    const relocated = spans.flatMap(({ start, end, link }) => {
      const label = sourceText.slice(start, end);
      if (uniqueOffset(sourceText, label) !== start) return [];
      const placement = uniqueOffset(text, label);
      return placement < 0 ? [] : [{ start: placement, end: placement + label.length, link }];
    }).sort((left, right) => left.start - right.start);
    let furthestEnd = 0;
    spans = relocated.filter((span, index) => {
      const separate = span.start >= furthestEnd && span.end <= (relocated[index + 1]?.start ?? text.length);
      furthestEnd = Math.max(furthestEnd, span.end);
      return separate;
    });
  }
  return wordLinkParts(text, spans);
}

export function wordTableHeaderRows(block) {
  if (!block.cells) return 1;
  let count = 0;
  while (block.cells[count]?.length && block.cells[count].every((cell) => cell.header && cell.scope !== 'Row')) count++;
  for (let index = 0; index < count; index++) {
    if (block.cells[index].some((cell) => index + cell.rowSpan > count)) return 0;
  }
  return count;
}

export function wordTableWidths(block) {
  const fractions = block.columns.slice(1).map((edge, i) => Math.max(.035, edge - block.columns[i]));
  const sum = fractions.reduce((total, width) => total + width, 0);
  return fractions.map((width) => width / sum);
}
