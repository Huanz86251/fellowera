import { useMemo } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { readMarkedPageText } from './marked-content.js';
import { usePdfRequest } from './usePdfValue.js';
import { overlapArea, viewportBox } from './viewport.js';

// Only act on an explicit optional-content group in the marked text.
// Complex visibility expressions can depend on several layers at once.
async function matchGroups(page, match, signal) {
  const { items, limited } = await readMarkedPageText(page, signal);
  if (limited) return [];
  const stack = [];
  const found = new Set();
  const view = page.getViewport({ scale: 1, rotation: 0 });
  let span = 0;
  for (const item of items) {
    if (item.type === 'beginMarkedContentProps' || item.type === 'beginMarkedContent') {
      stack.push(item.layerId);
    } else if (item.type === 'endMarkedContent') stack.pop();
    else if (typeof item.str === 'string') {
      const index = span++;
      if (!stack.length || !item.str.trim()) continue;
      if (match.ranges) {
        if (!match.ranges.some((range) => range.item === index && range.source === item.str)) continue;
      } else {
        // Editing uses PDFium character ranges in upright page coordinates.
        const [, , , , x, y] = item.transform;
        const box = viewportBox(view, [x, y, x + item.width, y + item.height]);
        if (!box || !match.segments.some(({ rect }) => overlapArea(rect, { ...box, x: box.left, y: box.top }) > 0)) continue;
      }
      for (const id of stack) if (id) found.add(id);
    }
  }
  return [...found];
}

export function useMatchLayer(pdf, config, number, match, signal, search) {
  const key = useMemo(() => config && number && (match || search) ? { pdf, number, match, search } : null,
    [pdf, number, match, search, config]);
  const { value } = usePdfRequest(key, signal, async (request) => {
    const position = match ?? await pdf.findPosition(number, search.term, 0, search.options);
    request.throwIfAborted();
    if (!position) return [];
    return matchGroups(await pdf.page(number), position, request);
  });
  const id = value?.find((id) => config.getGroup(id)?.visible === false);
  return id ? { id, name: config.getGroup(id).name } : null;
}

export function HiddenMatchLayer({ layer, show }) {
  const { t } = useLanguage();
  if (!layer) return null;
  return <span className="pdf-find-layer">
    <span role="status">{t('隐藏图层', 'Hidden layer')} · <bdi>{layer.name}</bdi></span>
    <Button onClick={() => show(layer.id)}>{t('显示图层', 'Show layer')}</Button>
  </span>;
}
