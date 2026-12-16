import { figureAnchors } from './figures.js';
import { pdfTopLeftPoint, viewportBox } from '../pdf/viewport.js';

function mappingNonce() {
  return [...crypto.getRandomValues(new Uint32Array(3))].map((part) => part.toString(16).padStart(8, '0')).join('');
}

export function instrumentFigureProject(project, nonce = mappingNonce()) {
  if (!/^[a-f0-9]{1,48}$/.test(nonce)) throw new Error('Invalid figure mapping nonce.');
  const files = { ...project.files };
  const hints = [];
  const lines = new Map();
  const counter = 'strataFigureCounter' + nonce;
  const writer = 'strataFigureWrite' + nonce;
  const count = '\\number\\csname ' + counter + '\\endcsname';
  for (const figure of figureAnchors(project).values()) {
    const id = hints.length;
    const line = figure.line + 2;
    if (!lines.has(figure.path)) lines.set(figure.path, files[figure.path].split('\n'));
    const rows = lines.get(figure.path);
    const image = rows[line - 1].trim();
    const prefix = 'strata-figure-' + nonce + '-' + id + '-';
    const destination = (suffix) => '\\special{pdf:dest (' + prefix + count + suffix + ') [@thispage /XYZ @xpos @ypos null]}';
    // Keep one physical line and the original image's dimensions and baseline.
    // The two zero-size destinations bind this rendered instance, including a
    // source file that is included repeatedly or a box measured then discarded.
    rows[line - 1] = '  \\ifcsname ' + counter + '\\endcsname\\else\\expandafter\\newcount\\csname ' + counter + '\\endcsname\\fi'
      + '\\global\\advance\\csname ' + counter + '\\endcsname1\\relax'
      + '\\expandafter\\edef\\csname ' + writer + '\\endcsname{\\noexpand\\write-1{STRATAFIG:' + nonce + ':' + id + ':' + count + '}}'
      + '\\leavevmode\\vbox{\\csname ' + writer + '\\endcsname' + destination('-top') + '\\hbox{' + image + destination('-bottom') + '}}';
    hints.push({ id, path: figure.path, line, prefix });
  }
  for (const [path, rows] of lines) files[path] = rows.join('\n');
  // The driver reads configuration on the first shipped page. Without this
  // flag it removes destinations that have no link, including our image marks.
  const prefix = hints.length ? '\\AtBeginDocument{\\special{dvipdfmx:config C 0x0010}}' : '';
  if (hints.length) {
    const source = files[project.main], bom = source.startsWith('\ufeff') ? '\ufeff' : '';
    files[project.main] = bom + prefix + source.slice(bom.length);
  }
  return { files, hints, nonce, prefixLength: prefix.length };
}

export function figureDestinationManifest(log, prepared) {
  const pattern = new RegExp('^STRATAFIG:' + prepared.nonce + ':(\\d+):(\\d+)\\r?$', 'gm');
  const hints = new Map(prepared.hints.map((hint) => [hint.id, hint]));
  const destinations = new Map();
  for (const match of log.matchAll(pattern)) {
    const hint = hints.get(Number(match[1]));
    const instance = Number(match[2]);
    if (!hint || !Number.isSafeInteger(instance) || instance < 1) continue;
    const name = hint.prefix + instance;
    if (destinations.has(name)) destinations.set(name, null);
    else destinations.set(name, { path: hint.path, line: hint.line, top: name + '-top', bottom: name + '-bottom' });
  }
  // A deferred write runs on each shipout. A copied TeX box reuses the same
  // destination names; reject all copies of that ambiguous rendered instance.
  return { destinations: [...destinations.values()].filter(Boolean), log: log.replace(pattern, '') };
}

export async function resolveFigureDestinations(reader, hints, signal) {
  const views = new Map();
  const boxes = [];
  async function resolve(hint) {
    signal.throwIfAborted();
    const [first, last] = await Promise.all([reader.destination(hint.top), reader.destination(hint.bottom)]);
    signal.throwIfAborted();
    if (!first || first.page !== last?.page) return;
    const top = first.destination, bottom = last.destination;
    if (top?.[1]?.name !== 'XYZ' || bottom?.[1]?.name !== 'XYZ') return;
    const coordinates = [top[2], top[3], bottom[2], bottom[3]];
    if (!coordinates.every(Number.isFinite)) return;
    if (!views.has(first.page)) views.set(first.page, reader.page(first.page).then((page) => page.getViewport({ scale: 1 })));
    const view = await views.get(first.page);
    signal.throwIfAborted();
    const visible = viewportBox(view, coordinates);
    if (!visible || visible.width <= 0 || visible.height <= 0 || visible.left < -0.5 || visible.top < -0.5
      || visible.left + visible.width > view.width + 0.5 || visible.top + visible.height > view.height + 0.5) return;
    const start = pdfTopLeftPoint(view, top[2], top[3]);
    const end = pdfTopLeftPoint(view, bottom[2], bottom[3]);
    if (end.x <= start.x || end.y <= start.y) return;
    return { path: hint.path, line: hint.line, kind: 'figure', page: first.page,
      left: start.x, right: end.x, top: start.y, bottom: end.y };
  }
  for (let offset = 0; offset < hints.length; offset += 16) {
    const part = await Promise.all(hints.slice(offset, offset + 16).map((hint) => resolve(hint).catch(() => {
      signal.throwIfAborted();
      return undefined;
    })));
    boxes.push(...part.filter(Boolean));
  }
  return boxes;
}

export function bindFigureDestinations(map, boxes) {
  if (!boxes.length) return map;
  const sameInstance = (a, b) => a.path === b.path && a.line === b.line && a.page === b.page
    && ['left', 'right', 'top', 'bottom'].every((key) => Math.abs(a[key] - b[key]) <= 1);
  const figures = [...boxes, ...(map.figureBoxes || []).filter((box) => !boxes.some((mapped) => sameInstance(box, mapped)))];
  const grouped = new Map();
  for (const box of figures) {
    if (!grouped.has(box.path)) grouped.set(box.path, new Map());
    const file = grouped.get(box.path);
    if (!file.has(box.line)) file.set(box.line, []);
    file.get(box.line).push(box);
  }
  const lines = new Map(map.lines);
  for (const [path, rows] of grouped) {
    const file = new Map(lines.get(path));
    for (const [line, instances] of rows) {
      file.set(line, [...(file.get(line) || []).filter((point) => point.kind !== 'figure'), ...instances]);
    }
    lines.set(path, file);
  }
  return { ...map, lines, figureBoxes: figures };
}
