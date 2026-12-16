import { OPS } from 'pdfjs-dist';
import { normalizedPageBounds, normalizedViewportBox } from './viewport.js';

const operationLimit = 80_000;
const address = (mcid, form) => `${Number(form)}:${mcid}`;

export async function tagOperators(page, entries, signal) {
  if (!entries.some((entry) => !entry.bounds && entry.marks.length)) return null;
  const list = await page.getOperatorList();
  signal.throwIfAborted();
  return list.fnArray.length <= operationLimit ? list : null;
}

function markedLocations(operators, bounds) {
  const result = new Map();
  if (!bounds || !operators || bounds.length < operators.fnArray.length) return result;
  let forms = 0;
  for (let index = 0; index < operators.fnArray.length; index++) {
    const op = operators.fnArray[index];
    if (op === OPS.paintFormXObjectBegin) forms++;
    else if (op === OPS.paintFormXObjectEnd) forms--;
    else if (op === OPS.beginMarkedContentProps) {
      const [role, mcid] = operators.argsArray[index] ?? [];
      if (!Number.isSafeInteger(mcid) || role === 'Artifact') continue;
      const key = address(mcid, forms > 0);
      const entries = result.get(key) ?? [];
      const box = bounds.isEmpty(index) ? null : [bounds.minX(index), bounds.minY(index), bounds.maxX(index), bounds.maxY(index)];
      entries.push({ role, box });
      result.set(key, entries);
    }
  }
  return result;
}

export function tagLocations(viewport, entries, operators, recorded) {
  const groups = markedLocations(operators, recorded);
  return Object.fromEntries(entries.flatMap((entry) => {
    const layout = normalizedViewportBox(viewport, entry.bounds);
    if (layout) return [[entry.id, layout]];
    const marked = entry.marks.map(({ mcid, form, role = entry.role }) => {
      const matches = groups.get(address(mcid, form)) ?? [];
      const exact = matches.length === 1 ? matches : matches.filter((match) => match.role === role);
      return exact.length === 1 ? exact[0].box : null;
    });
    const geometry = (entry.rectangles ?? []).flatMap((box) => {
      const area = normalizedViewportBox(viewport, box);
      return area ? [[area.x, area.y, area.x + area.width, area.y + area.height]] : [];
    });
    const boxes = marked.some((box) => !box) ? geometry : [...marked, ...geometry];
    if (!boxes.length) return [];
    const rectangle = normalizedPageBounds([Math.min(...boxes.map(([left]) => left)), Math.min(...boxes.map(([, top]) => top)),
      Math.max(...boxes.map(([, , right]) => right)), Math.max(...boxes.map(([, , , bottom]) => bottom))]);
    return rectangle ? [[entry.id, rectangle]] : [];
  }));
}
