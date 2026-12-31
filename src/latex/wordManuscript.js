import {
  assetName, atDocumentLevel, figureSource, isImageAsset, literalSource, longtableRowLimit, referenceDefinitions, sectionLevels, sourceCommands,
  sourcePoint, tableColumns, tableColumnLimit, tableRowLimit, tabularLines, texEscape, texGroup,
} from './authoring.js';
import { formulaSource, inlineFormulaSource, sourceProseTarget } from './compose.js';
import { formattedPastePlan } from './formattedPaste.js';
import { checkDepth, clipboardLink, clipboardState, clipboardText, clipboardWords, clipSpace, mark,
  renderManuscriptBlocks } from './pasteMarkup.js';
import { validateFiles } from './project.js';
import { documentBodyFiles, documentStructure } from './structure.js';
import { fullWidthLongtable, longtableFromCells, repeatableTableRows } from './tableInsertion.js';
import { wordTableRows } from './wordManuscriptFormat.js';
import { wordTableReviewRows } from './wordTableReview.js';
import { wordColumnLayout } from './wordTableWidths.js';

const importSourceLimit = 160_000;
const revisions = new Set(['insertion', 'deletion', 'paragraph-insertion', 'paragraph-deletion']);
const textMarks = {
  Emph: 'emph', Strong: 'textbf', Underline: 'underline', SmallCaps: 'textsc',
  Superscript: 'textsuperscript', Subscript: 'textsubscript',
};

function* nodes(value, depth = 0, skipSpan) {
  checkDepth(depth);
  if (Array.isArray(value)) {
    for (const item of value) yield* nodes(item, depth + 1, skipSpan);
  } else if (value?.t) {
    if (value.t === 'Span' && skipSpan?.(value.c[0][1])) return;
    yield value;
    yield* nodes(value.c, depth + 1, skipSpan);
  }
}

function words(value, omitRevision) {
  const parts = [];
  const skipSpan = classes => classes.some(name => name === 'comment-start' || name === 'comment-end' || name === omitRevision);
  for (const { t, c } of nodes(value, 0, skipSpan)) {
    if (t === 'Str') parts.push(c);
    else if (['Space', 'SoftBreak', 'LineBreak'].includes(t)) parts.push(' ');
    else if (t === 'Code' || t === 'Math') parts.push(c[1]);
  }
  return clipSpace(parts.join(''));
}

const titleKey = (title) => clipSpace(title).normalize('NFKC').toLowerCase();

export function wordSections(blocks) {
  const top = blocks.reduce((level, { t, c }) => t === 'Header' ? Math.min(level, c[0]) : level, 7);
  const result = [];
  let section = { id: '0', title: '', level: top, blocks: [] };
  for (const block of blocks) {
    if (block.t === 'Header' && block.c[0] === top) {
      if (section.blocks.length) result.push(section);
      section = { id: String(result.length), title: words(block.c[2]), level: top, blocks: [] };
    }
    section.blocks.push(block);
  }
  if (section.blocks.length) result.push(section);
  if (result.length > 160) throw new Error('Choose a Word manuscript with at most 160 main sections.');
  return result.map(item => ({ ...item, sectionCount: result.length }));
}

export function revisedWordSelection(previous, next, picked) {
  if (!previous.length || !picked.size) return new Set();
  if (previous.every(({ id }) => picked.has(id))) return new Set(next.map(({ id }) => id));
  // Tracked edits can swap two unique titles. Only keep an unambiguous
  // heading at the same position in a list with the same number of sections.
  if (previous.length !== next.length) return new Set();
  function uniqueHeadings(sections) {
    const ids = new Map();
    for (const { id, title } of sections) {
      const name = titleKey(title);
      ids.set(name, ids.has(name) ? null : id);
    }
    return ids;
  }
  const current = uniqueHeadings(previous);
  const selected = new Set();
  for (const [name, id] of uniqueHeadings(next)) {
    if (id !== null && id === current.get(name) && picked.has(id)) selected.add(id);
  }
  return selected;
}

export function wordReview(blocks) {
  const changes = [], comments = [];
  for (const section of wordSections(blocks)) {
    for (const { t, c } of nodes(section.blocks)) {
      if (t !== 'Span') continue;
      const [, classes, fields] = c[0];
      const type = classes.find((name) => revisions.has(name) || name === 'comment-start');
      if (!type) continue;
      if (changes.length + comments.length >= 400) throw new Error('Review at most 400 Word text changes and comments per file.');
      const attributes = Object.fromEntries(fields);
      const item = { sectionId: section.id, title: section.title, type, author: attributes.author ?? '', text: words(c[1]) };
      (type === 'comment-start' ? comments : changes).push(item);
    }
  }
  return { changes, comments };
}

function bodyEnd(code) {
  let inBody = false;
  for (const { name, from, to } of sourceCommands(code)) {
    if (name === 'begin' && texGroup(code, to)?.text === 'document' && atDocumentLevel(code, from)) {
      inBody = true;
    } else if (inBody && atDocumentLevel(code, from, 'document') &&
      (name === 'end' && texGroup(code, to)?.text === 'document' || ['bibliography', 'printbibliography', 'endinput'].includes(name))) {
      return from;
    }
  }
  return null;
}

function inputEnd(code) {
  for (const { name, from } of sourceCommands(code)) {
    if (['endinput', 'bibliography', 'printbibliography'].includes(name) && atDocumentLevel(code, from)) return from;
  }
  return code.length;
}

export function wordDestinations(project) {
  const source = project.files[project.main];
  if (typeof source !== 'string') return [];
  const root = literalSource(source);
  const endOfMain = bodyEnd(root);
  if (endOfMain === null) return [];
  const files = new Set([project.main, ...documentBodyFiles(project)]);
  const headings = documentStructure(project).headings;
  return [...files].flatMap((path) => {
    if (!/\.tex$/i.test(path)) return [];
    const end = path === project.main ? endOfMain : inputEnd(literalSource(project.files[path]));
    const line = sourcePoint(project.files[path], end).line;
    const location = { path, from: end, to: end };
    if (!sourceProseTarget(project, location)?.block) return [];
    const own = headings.filter((heading) => heading.path === path && heading.line <= line);
    const mainLevel = own.reduce((level, { type }) => {
      const index = sectionLevels.indexOf(type);
      return index < 0 ? level : Math.min(level, index);
    }, Infinity);
    const roots = own.filter(({ type }) => sectionLevels.indexOf(type) === mainLevel);
    return [{ ...location, line, heading: roots.length === 1 ? roots[0] : null }];
  });
}

function selectionParts(sections, destination, project) {
  const native = destination?.heading;
  const section = sections.length === 1 && sections[0];
  const match = native && section?.title && titleKey(native.title) === titleKey(section.title) && section.blocks[0]?.t === 'Header';
  const blocks = match ? section.blocks.slice(1) : sections.flatMap(({ blocks }) => blocks);
  const levels = documentStructure(project).levels;
  return {
    blocks, reusedHeading: match ? native.title : '',
    options: match ? { base: section.level, levels: sectionLevels.slice(sectionLevels.indexOf(native.type)) }
      : { levels: levels.length ? [...levels, 'paragraph', 'subparagraph'] : [] },
  };
}

function bookmarks(node) {
  const { t, c } = node;
  if (t === 'Header') return [c[1][0]];
  if (t !== 'Figure' && t !== 'Table') return [];
  return [c[0][0], ...[...nodes(c[1])].filter((part) => part.t === 'Span' && part.c[0][1].includes('anchor'))
    .map((part) => part.c[0][0])];
}

function wordAnchors(blocks, project) {
  const used = new Set(referenceDefinitions(project.files).filter(({ kind }) => kind === 'ref').map(({ name }) => name));
  const anchors = new Map(), labels = new Map();
  for (const node of nodes(blocks)) {
    const names = [...new Set(bookmarks(node).filter(Boolean))];
    if (!names.length) continue;
    const stem = 'word:' + (names[0].normalize('NFKD').replace(/[^\w.-]/g, '-').slice(0, 68) || 'anchor');
    let label = stem;
    for (let suffix = 2; used.has(label); suffix++) label = stem + '-' + suffix;
    used.add(label);
    labels.set(node, label);
    for (const name of names) anchors.set(name, anchors.has(name) ? null : label);
  }
  return { anchors, labels };
}

function math(value, state) {
  const [kind, source] = value;
  try {
    const display = kind.t === 'DisplayMath';
    const { snippet, neededPackage } = display ? formulaSource(source, false, '') : inlineFormulaSource(source);
    neededPackage.split(',').filter(Boolean).forEach((name) => state.packages.add(name));
    clipboardWords(source, state);
    return snippet;
  } catch {
    state.omitted.add('math');
    return clipboardText(source, state);
  }
}

function imageAsset(node, state) {
  const name = node.c[2][0];
  const bytes = Object.hasOwn(state.media, name) ? state.media[name] : null;
  if (!(bytes instanceof Uint8Array) || !isImageAsset(name)) {
    state.omitted.add('media');
    return null;
  }
  let image = state.images.get(name);
  if (!image) {
    image = assetName(name.split('/').at(-1), { ...state.project, files: { ...state.project.files, ...state.additions } }, 'figures');
    state.images.set(name, image);
    state.additions[image.path] = bytes;
  }
  state.packages.add('graphicx');
  return image;
}

function wordLink(value, state, depth, inHeading) {
  const [, content, [href]] = value;
  const text = wordInlines(content, state, depth, inHeading);
  if (!href.startsWith('#')) return clipboardLink(href, text, state, inHeading);
  const label = !inHeading && state.anchors.get(href.slice(1));
  if (!label) {
    state.omitted.add('links');
    return text;
  }
  state.packages.add('hyperref');
  return '\\hyperref[' + label + ']{' + text + '}';
}

function wordInlines(inlines, state, depth, inHeading = false) {
  checkDepth(depth);
  return inlines.map(({ t, c }) => {
    if (t === 'Str') return clipboardText(c, state);
    if (t === 'Space' || t === 'SoftBreak' || t === 'LineBreak') {
      clipboardWords(' ', state);
      return t === 'LineBreak' && !inHeading ? '\\newline{}' : ' ';
    }
    if (Object.hasOwn(textMarks, t)) return mark(textMarks[t], wordInlines(c, state, depth + 1, inHeading));
    if (t === 'Code') return mark('texttt', clipboardText(c[1], state, true));
    if (t === 'Math') return math(c, state);
    if (t === 'Link') return wordLink(c, state, depth + 1, inHeading);
    if (t === 'Image') {
      const image = !inHeading && imageAsset({ c }, state);
      if (image) return '\\includegraphics[height=1.25em,keepaspectratio]{' + image.relative + '}';
      return clipboardText(words(c[1]), state);
    }
    if (t === 'Span') {
      if (c[0][1].some((type) => type === 'comment-start' || type === 'comment-end')) return '';
      return wordInlines(c[1], state, depth + 1, inHeading);
    }
    if (t === 'Quoted' || t === 'Cite') {
      const value = wordInlines(c[1], state, depth + 1, inHeading);
      if (t === 'Quoted') return c[0].t === 'SingleQuote' ? '\\textquoteleft{}' + value + '\\textquoteright{}' : '\\textquotedblleft{}' + value + '\\textquotedblright{}';
      state.omitted.add('citations');
      return value;
    }
    if (t === 'Note' && !inHeading) return mark('footnote', c.map((block) => cellText([block], state, depth + 1)).join(' '));
    state.omitted.add('formatting');
    return clipboardText(words({ t, c }), state);
  }).join('');
}

function cellText(blocks, state, depth) {
  return blocks.map(({ t, c }) => {
    if (t === 'Plain' || t === 'Para') return wordInlines(c, state, depth + 1);
    state.omitted.add('formatting');
    return clipboardText(words({ t, c }), state);
  }).filter(Boolean).join('\\newline{}');
}

const alignments = { AlignCenter: 'c', AlignRight: 'r' };

function spanRows(rows, columns, state, depth) {
  const filledUntil = Array(columns).fill(0);
  const lines = Array.from({ length: columns }, () => []);
  const reviewCells = [];
  const rendered = rows.map(([, cells], row) => {
    const values = [];
    const review = [];
    let index = 0;
    for (const [, alignment, down, across, body] of cells) {
      while (filledUntil[index] > row) {
        values.push('');
        index++;
      }
      if (!Number.isInteger(down) || !Number.isInteger(across) || down < 1 || across < 1 ||
          row + down > rows.length || index + across > columns ||
          filledUntil.slice(index, index + across).some((end) => end > row)) {
        throw new Error('Review the merged Word table cells before importing this section.');
      }
      let value = cellText(body, state, depth).trim();
      const text = words(body);
      if (text && Array.from(text).length <= 120) review.push({ column: index, text });
      if (across === 1) {
        for (const block of down > 1 ? [body] : body) {
          const reading = block === body ? text : words(block);
          const strong = [...nodes(block)].some(({ t }) => t === 'Strong');
          lines[index].push({ text: down > 1 ? reading.replace(/\s/gu, '\u00a0') : reading, scale: strong ? 1.12 : 1 });
        }
      }
      if (down > 1) {
        state.packages.add('multirow');
        value = '\\multirow{' + down + '}{*}{' + value + '}';
        filledUntil.fill(row + down, index, index + across);
      }
      if (across > 1) value = '\\multicolumn{' + across + '}{' + (alignments[alignment.t] ?? 'l') + '}{' + value + '}';
      values.push(value);
      index += across;
    }
    for (; index < columns; index++) values.push('');
    reviewCells.push(review);
    return values;
  });
  return { rendered, lines, reviewCells };
}

function table(node, state, depth) {
  const [, caption, specs] = node.c;
  const rows = wordTableRows(node);
  if (!rows.length || !specs.length) return '';
  if (rows.length > longtableRowLimit || specs.length > tableColumnLimit) {
    throw new Error('Import Word tables with up to ' + longtableRowLimit + ' rows and ' + tableColumnLimit + ' columns per table.');
  }
  const alignment = specs.map(([{ t }]) => alignments[t] ?? 'l');
  if (alignment.some((direction) => direction !== 'l')) state.packages.add('array');
  const { rendered: values, lines, reviewCells } = spanRows(rows, specs.length, state, depth);
  const width = wordColumnLayout(lines, node.wordFixedWidths, state.columnWidths);
  const heading = words(caption[1]);
  const label = heading ? state.labels.get(node) : undefined;
  if (heading) clipboardWords(heading, state);
  const headerRows = node.wordHeaderRows ?? 0;
  if (node.wordHeaderRows === null) state.omitted.add('table-headers');
  const paged = state.paginate || rows.length > Math.min(18, tableRowLimit);
  let source;
  if (paged) {
    if (rows.some(([, cells]) => cells.some(([, , span]) => span > 1))) {
      throw new Error('Split vertically merged cells before importing this table across pages.');
    }
    const repeat = headerRows < rows.length && headerRows <= repeatableTableRows(rows.length) ? headerRows : 0;
    if (headerRows && !repeat && headerRows < rows.length) state.omitted.add('table-headers');
    source = longtableFromCells(values, specs.length, { caption: heading, label, repeat, alignment, proportions: width.sizes });
    if (state.fullWidth) source = fullWidthLongtable(source);
    state.packages.add('longtable');
  } else {
    const contents = tabularLines(values, tableColumns(specs.length, true, false, alignment, width.sizes), headerRows);
    source = heading ? ['\\begin{table}[htbp]', '  \\centering', '  \\caption{' + texEscape(heading) + '}',
      label && '  \\label{' + label + '}', ...contents, '\\end{table}'].filter(Boolean).join('\n')
      : '\\noindent\n' + contents.join('\n');
  }
  const anchors = rows.slice(headerRows < rows.length ? headerRows : 0).map(([, cells]) => words(cells[0]?.[4]))
    .filter((value) => /^[\p{L}\p{N}][\p{L}\p{N}_.:-]{3,35}$/u.test(value));
  state.tables.push({ source, paged, rows: rows.length, anchors, columns: specs.length, width: width.kind,
    reviewRows: wordTableReviewRows(source, reviewCells) });
  return source;
}

function figure(images, caption, label, state) {
  return images.map((node, index) => {
    const asset = imageAsset(node, state);
    const description = words(node.c[1]) || node.c[2][1];
    const title = index === 0 ? caption : '';
    if (!asset) return { kind: 'paragraph', source: clipboardText(title || description, state) };
    clipboardWords(title || description, state);
    return { kind: 'native', source: figureSource(asset.relative, title, index === 0 ? label : '', 0.9, { fitPage: true }) };
  });
}

function wordBlocks(blocks, state, depth = 0) {
  checkDepth(depth);
  return blocks.flatMap((node) => {
    const { t, c } = node;
    if (t === 'Header') return [{ kind: 'heading', level: c[0], anchor: state.labels.get(node),
      source: wordInlines(c[2], state, depth + 1, true) }];
    if (t === 'Para' || t === 'Plain') {
      const only = c.filter(({ t }) => t !== 'Space');
      if (only.length === 1 && only[0].t === 'Image') return figure(only, '', '', state);
      return [{ kind: 'paragraph', source: wordInlines(c, state, depth + 1) }];
    }
    if (t === 'BulletList' || t === 'OrderedList') {
      const ordered = t === 'OrderedList';
      const items = ordered ? c[1] : c;
      return [{ kind: 'list', ordered, start: ordered ? c[0][0] : null,
        items: items.map((blocks) => ({ blocks: wordBlocks(blocks, state, depth + 1) })) }];
    }
    if (t === 'BlockQuote') return [{ kind: 'quote', blocks: wordBlocks(c, state, depth + 1) }];
    if (t === 'Div') return wordBlocks(c[1], state, depth + 1);
    if (t === 'Table') return [{ kind: 'native', source: table(node, state, depth + 1) }];
    if (t === 'Figure') {
      const images = [...nodes(c[2])].filter(({ t }) => t === 'Image');
      return figure(images, words(c[1][1]), state.labels.get(node), state);
    }
    if (t === 'CodeBlock') {
      const source = clipboardText(c[1], state, true);
      return [{ kind: 'quote', blocks: [{ kind: 'paragraph', source: mark('texttt', source) }] }];
    }
    state.omitted.add('formatting');
    return [{ kind: 'paragraph', source: clipboardText(words(node), state) }];
  }).filter((part) => part.source === undefined || part.source.trim());
}

function selectedComments(chosen, allSections, review) {
  // Pandoc's review copy includes both versions of tracked text. Matching by
  // heading alone can import a private comment from another section.
  const commented = new Set(review.comments.map(item => item.sectionId));
  const matched = new Set();
  for (const section of chosen) {
    if (!commented.has(section.id) || section.sectionCount !== allSections.length) continue;
    const source = allSections[section.id];
    if (source?.level !== section.level) continue;
    const heading = source.blocks[0].t === 'Header';
    if (heading !== (section.blocks[0].t === 'Header')) continue;
    const text = words(section.blocks);
    const aligned = ['deletion', 'insertion'].some(omit =>
      (!heading || section.title === words(source.blocks[0].c[2], omit)) && text === words(source.blocks, omit));
    if (aligned) matched.add(section.id);
  }
  return review.comments.filter(item => matched.has(item.sectionId));
}

function wordPackages(names) {
  const packages = new Set(names.filter(Boolean));
  if (packages.delete('hyperref')) packages.add('hyperref');
  return [...packages].join(',');
}

export function wordManuscriptPlan(project, destination, chosen, imported, keepComments, reviewSections, review,
  { paginate = false, fullWidth = false, columnWidths = 'automatic', reviewAnchor = null, packageRepairs = [] } = {}) {
  if (!chosen.length || !destination) return null;
  const { blocks, reusedHeading, options } = selectionParts(chosen, destination, project);
  const state = { ...clipboardState(), ...wordAnchors(blocks, project), project, media: imported.media,
    images: new Map(), additions: Object.create(null), tables: [], paginate, fullWidth, columnWidths };
  const parts = wordBlocks(blocks, state);
  if (!parts.length) return null;
  const rendered = renderManuscriptBlocks(parts, options);
  const comments = keepComments ? selectedComments(chosen, reviewSections, review) : [];
  const commentText = comments.map(({ author, text }) => '% Word comment' + (author ? ' (' + author + ')' : '') + ': ' + text)
    .map((line) => line.replace(/[\u0000-\u001f\u007f]/g, ' ')).join('\n');
  const source = [rendered, commentText].filter(Boolean).join('\n\n');
  if (source.length > importSourceLimit) throw new Error('Choose fewer sections for this import.');
  const packages = wordPackages([...state.packages, ...packageRepairs.map((repair) => repair.package)]);
  const excerpt = Array.from(clipSpace(state.text.join(''))).slice(0, 32).join('');
  const lead = excerpt.length >= 32 && excerpt.lastIndexOf(' ') >= 12 ? excerpt.slice(0, excerpt.lastIndexOf(' ')) : excerpt;
  const content = { source, block: true, packages, omitted: [...state.omitted], lead };
  const plan = formattedPastePlan(project, destination, content, state.additions);
  if (!plan) return null;
  validateFiles(plan.draft.files);
  let offset = 0;
  const tables = state.tables.map(({ source: snippet, ...table }) => {
    const from = source.indexOf(snippet, offset);
    offset = from + snippet.length;
    const line = plan.line + source.slice(0, from).split('\n').length - 1;
    return { ...table, line, last: line + snippet.split('\n').length - 1 };
  });
  return { ...plan, reusedHeading, comments: comments.length, tables, paginate, fullWidth, columnWidths, reviewAnchor, packageRepairs };
}

export function wordTrialPackagePlan(plan, repair) {
  const { current, draft, path, changes, content, additions } = plan;
  const packages = wordPackages([...content.packages.split(','), repair.package]);
  if (packages === content.packages) return null;
  const [{ from: start, to: end }] = changes[path];
  let updated;
  try { updated = formattedPastePlan(current, { path, from: start, to: end }, { ...content, packages }, additions); }
  catch { return null; }
  const before = draft.files[current.main];
  const after = updated?.draft.files[current.main];
  if (!after || before === after) return null;
  const packageChange = ({ insert }) => /^\s*\\usepackage\b/.test(insert);
  const prior = changes[current.main]?.find(packageChange);
  const patch = updated.changes[current.main]?.find(packageChange);
  if (!patch || (prior && prior.from !== patch.from)) return null;
  const { from, insert } = patch;
  const to = from + (prior?.insert.length ?? 0);
  if (before.slice(0, from) + insert + before.slice(to) !== after) return null;
  const shift = updated.line - plan.line;
  const tables = plan.tables.map((table) => ({ ...table, line: table.line + shift, last: table.last + shift }));
  const next = { ...plan, ...updated, tables, packageRepairs: [...plan.packageRepairs, repair] };
  return { ...repair, path: current.main, source: before, from, to, insert, next };
}
