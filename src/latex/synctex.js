import { viewportBox } from '../pdf/viewport.js';
import { compilerSourcePath, glyphtexInputPath, glyphtexVirtualRoot, resolveProjectPath } from './projectPaths.js';
import { indexPath } from './indexSyntax.js';

const nodePattern = /^([(\[hvxkg$])(\d+),(\d+)(?:,(-?\d+))?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;
function inputPath(input, main) {
  if (input.startsWith(glyphtexVirtualRoot)) return glyphtexInputPath(main, input);
  return input.startsWith('/') ? indexPath(input, '/')?.slice(1) : resolveProjectPath(main, input);
}

export function mapProjectPath(input, paths, main, engine) {
  // Explicit working-directory and parent segments are meaningful even
  // when another file at the project root has exactly the same name.
  if (input.startsWith(glyphtexVirtualRoot) || (engine && input.startsWith('/')) ||
      input.startsWith('./') || input.split('/').includes('..')) {
    return compilerSourcePath(inputPath(input, main), paths);
  }
  const clean = input.replaceAll('\\', '/').replace(/\/\.\//g, '/').replace(/^(?:\.\/|\/)+/, '');
  if (paths.includes(clean)) return clean;
  const dir = main.slice(0, main.lastIndexOf('/') + 1);
  if (dir && paths.includes(dir + clean)) return dir + clean;
  // BusyTeX can emit the virtual project path or the entry-relative path.
  // Resolve the full name before any less specific working-directory suffix.
  if (/[^\x00-\x7f]/u.test(clean)) {
    const relative = !input.startsWith('/') && resolveProjectPath(main, input);
    const stored = compilerSourcePath(clean, paths) ?? compilerSourcePath(relative, paths);
    if (stored) return stored;
    if (paths.some(path => path.normalize('NFC') === clean.normalize('NFC')
      || (relative && path.normalize('NFC') === relative.normalize('NFC')))) return undefined;
  }
  const candidates = paths.filter((path) => clean.endsWith('/' + path)).sort((a, b) => b.length - a.length);
  return candidates[0];
}

const layoutTolerance = 1;

function joinLayoutBounds(first, second) {
  return {
    left: Math.min(first.left, second.left), right: Math.max(first.right, second.right),
    top: Math.min(first.top, second.top), bottom: Math.max(first.bottom, second.bottom),
  };
}

function recordLayoutOverhang(box, side, region) {
  const regions = box.overhang[side];
  const previous = regions.at(-1);
  // A long line and its nested glyph runs may describe the same overhang.
  if (previous && region.top <= previous.bottom + layoutTolerance && region.bottom >= previous.top - layoutTolerance) {
    regions[regions.length - 1] = joinLayoutBounds(previous, region);
  } else regions.push(region);
}

function recordLayoutInk(active, parents, kind, x, y, width, height, depth) {
  const word = kind === 'x';
  if (!word && !((kind === '(' || kind === 'h') && width > 0)) return;
  const right = word ? x : x + width;
  if (!Number.isFinite(x + right + y + height + depth)) return;
  active.inkLeft = Math.min(x, active.inkLeft);
  active.inkRight = Math.max(right, active.inkRight);
  const allowed = active.bounds;
  if (x >= allowed.left - layoutTolerance && right <= allowed.right + layoutTolerance) return;
  const line = height + depth > 0 ? { top: y - height, bottom: y + depth }
    : parents.findLast(({ kind: parent, top, bottom }) => parent === '(' && bottom > top && y >= top && y <= bottom);
  const top = line?.top ?? y - 7;
  const bottom = line?.bottom ?? y + 2;
  if (x < allowed.left - layoutTolerance) {
    recordLayoutOverhang(active, 'left', { left: x, right: allowed.left, top, bottom });
  }
  if (right > allowed.right + layoutTolerance) {
    recordLayoutOverhang(active, 'right', { left: allowed.right, right, top, bottom });
  }
}

function trackLayoutBoxes(anchors, boxes) {
  const parents = [];
  let active;

  return {
    reset() {
      parents.length = 0;
      active = null;
    },
    close(kind) {
      const inner = parents.pop();
      if (inner && active?.bounds === inner) {
        if (kind === ']') boxes.push(active);
        active = null;
      }
    },
    node(kind, path, line, page, x, y, width, height, depth) {
      const container = kind === '[' || kind === '(';
      if (active) recordLayoutInk(active, parents, kind, x, y, width, height, depth);
      if (!container) return;

      const bounds = { kind, left: x, right: x + width, top: y - height, bottom: y + depth };
      const anchor = !active && kind === '[' && path && anchors.get(path + ':' + line);
      if (anchor && width > 0 && Number.isFinite(x + y + width + height + depth) && bounds.top <= bounds.bottom) {
        // The shipped minipage is inside the closest vertical text frame that contains its top and width.
        const frame = parents.findLast((box) => box.kind === '[' && box.bottom > box.top &&
          box.left <= bounds.left + layoutTolerance && box.right >= bounds.right - layoutTolerance &&
          box.top <= bounds.top + layoutTolerance && box.bottom >= bounds.top - layoutTolerance);
        active = { anchor, page, bounds, frame, inkLeft: bounds.left, inkRight: bounds.right, overhang: { left: [], right: [] } };
      }
      parents.push(bounds);
    },
  };
}

export function inspectLayoutBoxes(boxes) {
  const issues = [];
  const groups = new Map();
  for (const box of boxes) {
    const { anchor, bounds, frame, inkLeft, inkRight } = box;
    const width = Math.max(inkRight - bounds.right, bounds.left - inkLeft);
    if (width > layoutTolerance) issues.push({ type: 'width', box, points: Math.round(width * 10) / 10,
      marks: [{ page: box.page, frame: bounds, regions: [...box.overhang.left, ...box.overhang.right] }],
    });
    const height = bounds.bottom - (frame?.bottom ?? Infinity);
    if (height > layoutTolerance) issues.push({ type: 'height', box, points: Math.round(height * 10) / 10,
      marks: [{ page: box.page, frame: { ...bounds, bottom: frame.bottom }, regions: [{ ...bounds, top: frame.bottom }] }],
    });

    if (anchor.count !== 4) continue;
    if (anchor.block === 0) groups.set(anchor.key, []);
    const group = groups.get(anchor.key);
    if (!group || group.length !== anchor.block) {
      groups.delete(anchor.key);
      continue;
    }
    group.push(box);
    if (group.length < 4) continue;
    groups.delete(anchor.key);
    const [first, second, third, fourth] = group;
    if (first.page === second.page && third.page === fourth.page && third.page > first.page) {
      issues.push({ type: 'split', box: third, firstPage: first.page, marks: [
        { page: first.page, frame: joinLayoutBounds(first.bounds, second.bounds), regions: [] },
        { page: third.page, frame: joinLayoutBounds(third.bounds, fourth.bounds), regions: [] },
      ] });
    }
  }
  return issues;
}

function comparisonSheet(boxes, issues) {
  const page = boxes[0].page;
  const frame = boxes.map(({ bounds }) => bounds).reduce(joinLayoutBounds);
  const overhang = issues.filter(({ box, type }) => type !== 'split' && boxes.includes(box))
    .flatMap(({ marks }) => marks?.flatMap(({ regions }) => regions) ?? []);
  const bounds = overhang.reduce(joinLayoutBounds, frame);
  return { page, frame, bounds, overhang };
}

export function reviewColumnFit(original, candidate, plan) {
  if (!candidate?.map || candidate.issues.some(({ severity }) => severity === 'error')) return null;
  const related = (map) => map.layoutBoxes.filter(({ anchor }) => anchor.key === plan.key);
  const before = related(original.map);
  const after = related(candidate.map);
  const count = plan.target.blocks.length;
  if (before.length !== after.length || !before.length || before.length % count ||
    before.some(({ anchor }, index) => anchor.block !== index % count || anchor.block !== after[index].anchor.block ||
      !after[index].frame)) return null;

  const position = before.indexOf(plan.box);
  const current = after[position];
  if (!current) return null;
  const offset = position - current.anchor.block;
  const previous = before.slice(offset, offset + count);
  const fitted = after.slice(offset, offset + count);
  const sharesPage = (boxes) => boxes.every(({ page }) => page === boxes[0].page);
  const pairs = [];
  function addPair(start, end, label) {
    pairs.push({ start, end, ...label,
      before: comparisonSheet(previous.slice(start, end), original.layoutIssues ?? []),
      after: comparisonSheet(fitted.slice(start, end), candidate.layoutIssues),
    });
  }

  if (sharesPage(previous) && sharesPage(fitted)) addPair(0, count, {});
  else {
    for (let start = 0; start < count; start += 2) {
      const end = start + 2;
      if (sharesPage(previous.slice(start, end)) && sharesPage(fitted.slice(start, end))) {
        addPair(start, end, { row: start / 2 + 1 });
      } else {
        addPair(start, start + 1, { cell: start });
        addPair(start + 1, end, { cell: start + 1 });
      }
    }
  }
  const initial = pairs.findIndex(({ start, end }) => current.anchor.block >= start && current.anchor.block < end);
  const fits = !candidate.layoutIssues.some(({ type, box }) => type !== 'split' && box.anchor.key === plan.key);
  return { fits, pairs, initial };
}

export function parseSyncTeX(source, files, main, layoutAnchors, figureAnchors, sourcePrefixLength = 0, generatedPaths = new Set(), engine) {
  const paths = Object.keys(files).filter((name) => typeof files[name] === 'string');
  const ids = new Map();
  const generatedIds = new Set();
  const generatedLines = new Map();
  const virtualIds = new Set();
  const pages = new Map();
  const lines = new Map();
  const layoutBoxes = [];
  const figureBoxes = [];
  const drawnFigures = new Set();
  const boxes = [];
  const displayLines = new Map();
  const tracked = layoutAnchors?.size ? trackLayoutBoxes(layoutAnchors, layoutBoxes) : null;
  let unit = 1;
  let magnification = 1000;
  let offsetX = 0;
  let offsetY = 0;
  let page = 0;
  let sheet;
  let previous;
  for (const line of (source || '').split(/\r?\n/)) {
    if (line.startsWith('Input:')) {
      const [, id, path] = /^Input:(\d+):(.+)$/.exec(line) || [];
      if (id) {
        const virtual = path.startsWith(glyphtexVirtualRoot);
        const resolved = inputPath(path, main);
        if (generatedPaths.has(resolved)) {
          ids.set(id, resolved);
          generatedIds.add(id);
        } else if (virtual || engine === 'pdflatex' || engine === 'lualatex') {
          // The worker mounts the project at /. A missing or system input
          // must never link a PDF edit to a different same-named source.
          ids.set(id, compilerSourcePath(resolved, paths));
        } else ids.set(id, mapProjectPath(path, paths, main));
        if (virtual) virtualIds.add(id);
      }
    } else if (line.startsWith('Unit:')) unit = Number(line.slice(5)) || 1;
    else if (line.startsWith('Magnification:')) magnification = Number(line.slice(14)) || 1000;
    else if (line.startsWith('X Offset:')) offsetX = Number(line.slice(9)) || 0;
    else if (line.startsWith('Y Offset:')) offsetY = Number(line.slice(9)) || 0;
    else if (line[0] === '{') {
      page = Number.parseInt(line.slice(1), 10);
      sheet = [];
      if (page > 0) pages.set(page, sheet);
      previous = null;
      boxes.length = 0;
      displayLines.clear();
      tracked?.reset();
    } else if (line[0] === '}') {
      for (const groups of displayLines.values()) {
        if (groups.length === 1) for (const record of groups[0]) record.offsetLine = true;
      }
      sheet = null;
    } else if (sheet) {
      if (line[0] === ']' || line[0] === ')') {
        tracked?.close(line[0]);
        const box = boxes.pop();
        const offset = box?.ownsOffset && box.offset;
        if (offset?.hasWords && !offset.hasFill) {
          const frame = { page, left: offset.left, right: offset.right, top: offset.top, bottom: offset.bottom };
          for (const [key, records] of offset.records) {
            for (const record of records) record.displayFrame = frame;
            if (!displayLines.has(key)) displayLines.set(key, []);
            displayLines.get(key).push(records);
          }
        }
        continue;
      }
      const match = nodePattern.exec(line);
      if (!match) continue;
      const [, kind, id, row, column, h, v, w, ht, d] = match;
      const path = ids.get(id);
      const lineNumber = Number(row);
      const container = kind === '[' || kind === '(';
      if (!tracked && !container && (!path || lineNumber < 1)) { previous = null; continue; }
      const factor = unit * magnification / (1000 * 65781.76);
      const x = (Number(h) + offsetX) * factor;
      const parent = boxes.at(-1);
      // LuaHBTeX can omit a word's vertical coordinate inside a horizontal line box.
      // Keep the word's input tag and use the enclosing line's baseline.
      const inheritedBaseline = engine === 'lualatex' && kind === 'x' && Number(v) === 0 && parent?.kind === '(';
      const y = inheritedBaseline ? parent.y : (Number(v) + offsetY) * factor;
      const width = Number(w || 0) * factor;
      const height = Number(ht || 0) * factor;
      const depth = Number(d || 0) * factor;
      tracked?.node(kind, path, lineNumber, page, x, y, width, height, depth);
      if (container) {
        const ownsOffset = !parent?.offset && kind === '(' && parent?.kind === '[' &&
          width > 0 && x >= parent.x + 2 && x + width <= parent.x + parent.width + 1;
        const offset = ownsOffset ? { left: x, right: x + width, top: y - height, bottom: y + depth, y, records: new Map() }
          : parent?.offset;
        boxes.push({ kind, path, x, y, width, height, depth, offset, ownsOffset });
      }
      const currentBox = boxes.at(-1);
      const offset = currentBox?.offset;
      // Indented prose can share an input tag with display math. Its line
      // box keeps the whole paragraph width and records fill at the right edge.
      if (offset && kind === 'k' && width >= 2 && Math.abs(y - offset.y) < 0.1 && Math.abs(x - offset.right) < 1) offset.hasFill = true;
      // XeTeX can assign the line box to the caller after an input ends.
      // A glue node on the same baseline preserves the child's input tag.
      const childLine = kind === 'g' && virtualIds.has(id) && currentBox?.kind === '(' && currentBox.path &&
        path !== currentBox.path && currentBox.height > 0 && currentBox.height + currentBox.depth <= 32 &&
        y === currentBox.y && x > currentBox.x && x < currentBox.x + currentBox.width ? currentBox : null;
      const figure = figureAnchors?.get(path + ':' + lineNumber);
      const figureKey = page + ':' + path + ':' + lineNumber;
      if (figure && !drawnFigures.has(figureKey) && (kind === '(' || kind === 'h') && x >= -5 && y >= 0
        && width > 0 && height + depth > 0 && Number.isFinite(x + y + width + height + depth)) {
        // The first image hbox has its typeset dimensions. Inner graphicx boxes
        // can retain the unscaled intrinsic dimensions of the same picture.
        drawnFigures.add(figureKey);
        const record = { path, line: lineNumber, kind: 'figure', page, left: x, right: x + width, top: y - height, bottom: y + depth };
        figureBoxes.push(record);
        if (!lines.has(path)) lines.set(path, new Map());
        const file = lines.get(path);
        if (!file.has(lineNumber)) file.set(lineNumber, []);
        file.get(lineNumber).push(record);
      }
      if (!path || lineNumber < 1 || x < -5 || y < 0 || height + depth > 32 || !Number.isFinite(x + y)) { previous = null; continue; }
      const word = kind === 'x';
      // XeTeX records an alignment cell as a narrower horizontal box within its row.
      const horizontalChild = engine === 'xelatex' && kind === '(' && parent?.kind === '(' && path === parent.path &&
        Math.abs(y - parent.y) < 0.1 && x >= parent.x - 0.5 && x + width <= parent.x + parent.width + 0.5 &&
        width > 2 && width + 4 < parent.width;
      const left = word && previous?.path === path && previous.line === lineNumber && Math.abs(previous.y - y) < 0.1
        && x - previous.x > 0 && x - previous.x <= 90 ? previous.x : x - (word ? 9 : 0);
      previous = { path, line: lineNumber, x, y };
      if (!(word || childLine || kind === '(' || kind === 'h')) continue;
      const record = {
        path, line: lineNumber, column: path === main && lineNumber === 1 && Number(column) > 0
          ? Math.max(0, Number(column) - sourcePrefixLength) : Number(column) || 0, kind, page,
        left: childLine?.x ?? left, right: childLine ? x : word ? x + 1 : x + Math.max(Math.abs(width), 1),
        top: y - (childLine?.height ?? (height || 9)), bottom: y + (childLine?.depth ?? (depth || 2)),
        ...(horizontalChild && { horizontalChild }),
      };
      const generated = generatedIds.has(id);
      if (offset && !generated) {
        offset.hasWords ||= word;
        const key = path + ':' + lineNumber;
        if (!offset.records.has(key)) offset.records.set(key, []);
        offset.records.get(key).push(record);
      }
      if (!generated) sheet.push(record);
      const locations = generated ? generatedLines : lines;
      if (!locations.has(path)) locations.set(path, new Map());
      const file = locations.get(path);
      if (!file.has(lineNumber)) file.set(lineNumber, []);
      file.get(lineNumber).push(record);
    }
  }
  const inputs = new Set([main]);
  for (const [id, path] of ids) if (path && !generatedIds.has(id)) inputs.add(path);
  return { pages, lines, generatedLines, layoutBoxes, figureBoxes, inputs: [...inputs] };
}

export function syncTeXViewportBox(view, box) {
  return viewportBox(view, [
    view.viewBox[0] + box.left / view.userUnit, view.viewBox[3] - box.top / view.userUnit,
    view.viewBox[0] + box.right / view.userUnit, view.viewBox[3] - box.bottom / view.userUnit,
  ]);
}

function axisDistance(value, start, end) {
  return Math.max(start - value, value - end, 0);
}

export function sourceCandidates(map, page, x, y) {
  const figures = (map?.figureBoxes || []).filter((box) => box.page === page && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)
    .map((box) => ({ ...box, vertical: 0, horizontal: 0, score: -1 }));
  const best = new Map();
  for (const box of map?.pages.get(page) ?? []) {
    const vertical = axisDistance(y, box.top, box.bottom);
    const horizontal = axisDistance(x, box.left, box.right);
    if (vertical > 30 || horizontal > 48) continue;
    const score = vertical * 4 + horizontal * 0.75 + (box.kind === 'x' ? 0 : 3) +
      Math.min(7, (box.right - box.left) * 0.018) + Math.abs(y - (box.top + box.bottom) / 2) * 0.25;
    const key = box.path + ':' + box.line;
    if ((best.get(key)?.score ?? Infinity) > score) best.set(key, { ...box, score, vertical, horizontal });
  }
  return [...figures, ...[...best.values()].sort((a, b) => a.score - b.score)].slice(0, 16);
}

export function pdfLocation(map, path, line, nearby = 3) {
  const rows = map?.lines.get(path);
  if (!rows) return null;
  for (let distance = 0; distance <= nearby; ++distance) {
    for (const row of distance ? [line - distance, line + distance] : [line]) {
      const position = pdfLineLocation(rows.get(row));
      if (position) return position;
    }
  }
  return null;
}

function contiguousLine(row, chosen) {
  let segment = [], right = -Infinity;
  for (const box of row.sort((a, b) => a.left - b.left)) {
    if (box.left - right > 18) {
      if (segment.includes(chosen)) return segment;
      segment = [];
      right = -Infinity;
    }
    segment.push(box);
    right = Math.max(right, box.right);
  }
  return segment;
}

export function pdfLineLocation(records, pick) {
  if (!records?.length) return null;
  const words = records.filter(({ kind }) => kind === 'x');
  const boxes = words.length ? words : records;
  const first = pick?.(boxes) || boxes[0];
  const row = boxes.filter((box) => box.page === first.page && Math.abs(box.top - first.top) < 9);
  const group = pick ? contiguousLine(row, first) : row;
  return { ...first, left: Math.min(...group.map(({ left }) => left)), right: Math.max(...group.map(({ right }) => right)),
    top: Math.min(...group.map(({ top }) => top)), bottom: Math.max(...group.map(({ bottom }) => bottom)) };
}

function addPageBoxes(pages, boxes, previousPage) {
  const wordPages = new Set(boxes.filter(({ kind }) => kind === 'x').map(({ page }) => page));
  for (const box of boxes) {
    if (box.page <= previousPage) continue;
    if (box.kind !== 'x' && wordPages.has(box.page)) continue;
    if (!Number.isFinite(box.left + box.top + box.right + box.bottom)) continue;
    if (!pages.has(box.page)) pages.set(box.page, []);
    pages.get(box.page).push(box);
  }
}

function pageRegions(pages) {
  return [...pages].sort(([a], [b]) => a - b).map(([page, boxes]) => {
    const marks = [];
    for (const box of boxes.sort((a, b) => a.top - b.top || a.left - b.left)) {
      let index = marks.length - 1;
      while (index >= 0 && box.top - marks[index].top <= 4) {
        const band = marks[index];
        if (box.left <= band.right + 9 && box.right >= band.left - 9) break;
        --index;
      }
      if (index >= 0 && box.top - marks[index].top <= 4) marks[index] = joinLayoutBounds(marks[index], box);
      else marks.push({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
    }
    return { page, marks };
  });
}

export function pdfLineRegions(map, path, sourceLines, afterPages) {
  const rows = map?.lines.get(path);
  if (!rows) return [];
  const pages = new Map();
  for (const line of sourceLines) addPageBoxes(pages, rows.get(line) || [], afterPages?.get(line) || 0);
  return pageRegions(pages);
}

export function pdfLinePlaces(records) {
  const pages = new Map();
  addPageBoxes(pages, records || [], 0);
  return pageRegions(pages).flatMap(({ page, marks }) => marks.map((mark) => ({ page, ...mark })));
}

export function pdfFormulaPlaces(records) {
  const frames = new Map(), unframed = new Map(), framedPages = new Set();
  for (const box of records || []) {
    const frame = box.displayFrame;
    if (frame) {
      frames.set(frame, joinLayoutBounds(frames.get(frame) || frame, box));
      framedPages.add(frame.page);
    } else {
      if (!unframed.has(box.page)) unframed.set(box.page, []);
      unframed.get(box.page).push(box);
    }
  }
  const places = [...frames].map(([frame, bounds]) => ({ page: frame.page, ...bounds }));
  for (const [page, boxes] of unframed) {
    if (!framedPages.has(page)) places.push(pdfLineLocation(boxes));
  }
  return places.sort((a, b) => a.page - b.page || a.top - b.top || a.left - b.left);
}
