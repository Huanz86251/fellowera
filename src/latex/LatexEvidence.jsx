import { previewPrefix } from '../shared/text-segments.js';
import { useState } from 'react';
import { BookMarked, FileCode2 } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { EvidenceChangeForm } from '../evidence/EvidenceChangeForm.jsx';
import { paragraphKey, proseKeys } from './proseInput.js';
import { chartEvidenceRecord } from '../evidence/line-chart.js';
import { PdfEvidenceExcerpt, readPdfEvidence } from '../pdf/PdfEvidenceExcerpt.jsx';
import { citationWitnesses, readCitationLinks } from '../pdf/citation-links.js';
import { withoutNumericCitation } from '../pdf/citation-passages.js';
import { loadEvidenceDelivery } from '../pdf/evidence-delivery-client.js';
import { reviewRequestSnapshot, reviewResponseSnapshot } from './archive.js';
import { assetInsertion, assetName, figureSource, generatedTableAt, inlineFormat, literalReplacement, pdfFontFamilies, sourcePoint, tableSource,
  visualStyleTarget } from './authoring.js';
import { openCompiledPdf } from './compiledPdf.js';
import { bibliographyCleanupCandidates, unusedBibliographyFiles } from './bibliography-cleanup.js';
import { formulaEditPlan } from './compose.js';
import { captureLatexPublication, citedRange, claimSourceCandidates, linkedCitationMarker, locatePrintedTableSource } from './evidence-publication.js';
import { formulaTarget } from './mathEditing.js';
import { applySourcePatches, compiledPdfFile } from './project.js';
import { readLinkedBibtexEntry, requireScopedCitation } from './scopedBibliography.js';

export { latexSelectionEvidence, prepareLatexPublication, prepareLatexReviewArchive, locateLatexReview, locateCloudEvidencePassage } from './evidence-publication.js';

function sameSourceRange(first, last) {
  return first && last && first.path === last.path && first.from === last.from && first.to === last.to;
}

function linkedReferenceFor(project, citation, marker) {
  if (!citation || marker.count !== 1) return null;
  const { path } = citation;
  const [key] = marker.keys;
  try {
    requireScopedCitation(project.files[path], path, citation, key);
    return readLinkedBibtexEntry(project, key);
  } catch (error) {
    if (!error.code?.startsWith('citation-')) throw error;
    return null;
  }
}

function mappedSelection(files, { first, last, text }) {
  const literal = visualStyleTarget(files, first, last, text, { renderedApostrophe: true });
  if (literal) return literal;
  const formula = formulaTarget(files, first);
  if (sameSourceRange(formula, formulaTarget(files, last))) return { ...formula, raw: formula.text };
  const table = generatedTableAt(files, first);
  if (sameSourceRange(table, generatedTableAt(files, last))) {
    return { ...table, raw: files[table.path].slice(table.from, table.to), kind: 'table' };
  }
  return null;
}

export function createLatexEvidence(picked, { documentId, lifetime, readPrintedIndex }) {
  const compiled = picked.result.project;
  const mapped = picked.evidence && !picked.linkedNumber ? mappedSelection(compiled.files, picked) : null;
  let source = mapped && { ...mapped, original: compiled.files[mapped.path].slice(mapped.from, mapped.to) };
  const file = compiledPdfFile(picked.result);
  const { bounds, rectangles, quote } = picked.evidence ?? {};
  const scope = { page: picked.page, quote, bounds, rectangles };
  let pdf;
  let revision;
  let readCitationWitness;
  let selectionLinks;
  async function ready(signal) {
    if (!pdf) {
      lifetime.throwIfAborted();
      pdf = openCompiledPdf(file, lifetime);
      lifetime.addEventListener('abort', () => pdf.close(), { once: true });
    }
    await pdf.info;
    signal.throwIfAborted();
  }
  async function proofFor(area, signal, lazyPreview, includeCitations = false) {
    await ready(signal);
    const proof = await readPdfEvidence({ pdf, file, scope: area, documentId, revision, signal, lazyPreview, includeCitations });
    revision ??= proof.target.revision;
    return { proof, pdf };
  }
  async function renderedCitation(note, links, signal) {
    const { citation } = note.evidence;
    if (!citation || !links?.entries.some(({ key, name }) => key === citation.key && name.startsWith('cite.'))) return undefined;
    readCitationWitness ??= citationWitnesses(pdf);
    try { return await readCitationWitness(citation.key, signal); }
    catch { signal.throwIfAborted(); return null; }
  }
  return {
    get source() { return source; },
    async publicationNote(note, files, signal) {
      const renderedReference = await renderedCitation(note, selectionLinks, signal);
      return captureLatexPublication(picked, note, files, source, file.name, { renderedReference, links: selectionLinks });
    },
    async publicationFromRegion(note, files, signal) {
      await ready(signal);
      const target = note.target;
      const page = await pdf.page(target.page);
      signal.throwIfAborted();
      if (target.revision !== revision || target.ref &&
          (page.ref?.num !== target.ref.number || page.ref?.gen !== target.ref.generation)) {
        throw new Error('The cited region no longer matches the compiled PDF.');
      }
      const view = page.getViewport({ scale: 1 });
      const sourceAt = (rectangle) => claimSourceCandidates(picked.result, target.page, view, rectangle, .5);
      const printed = { result: picked.result, total: picked.total, page: target.page, text: target.quote, evidence: target,
        first: sourceAt(target.rectangles[0]), last: sourceAt(target.rectangles.at(-1)) };
      const mapped = mappedSelection(compiled.files, printed);
      const links = (!mapped || !withoutNumericCitation(target.quote) || note.evidence.citation) &&
        await readCitationLinks(pdf, target, signal);
      const renderedReference = await renderedCitation(note, links, signal);
      return captureLatexPublication(printed, note, files, mapped, file.name, { links, renderedReference });
    },
    async read(signal) {
      const result = await proofFor(scope, signal, !picked.evidence, Boolean(picked.evidence));
      selectionLinks = result.proof.citations;
      const linkedMarker = linkedCitationMarker(selectionLinks, quote);
      if (linkedMarker) source = null;
      const command = linkedMarker && citedRange(picked, linkedMarker);
      const citationSource = command && { ...command, kind: 'citation', line: sourcePoint(compiled.files[command.path], command.from).line };
      const linkedReference = linkedReferenceFor(compiled, citationSource, linkedMarker);
      const navigationSource = !source && picked.evidence && !picked.linkedNumber && !linkedMarker &&
        await locatePrintedTableSource(picked.result, result.proof.target, result.pdf, signal);
      const printedIndex = !source && !navigationSource && !picked.linkedNumber && !linkedMarker &&
        await readPrintedIndex(picked.result, result.pdf, result.proof.target, signal);
      return { ...result, source, file, loadEvidenceDelivery, ...(citationSource && { citationSource }), ...(printedIndex && { printedIndex }),
        ...(linkedReference && { linkedReference }), ...(navigationSource && { navigationSource }),
        assetBase: new URL('../', document.baseURI).href };
    },
    async readPage(page, signal) {
      await ready(signal);
      const reading = await pdf.text(page);
      signal.throwIfAborted();
      return { text: previewPrefix(reading.text, 420), status: reading.text ? 'direct' : 'insufficient' };
    },
    openPage(page, signal, { quote, lazyPreview } = {}) {
      return proofFor({ page, requestedQuote: quote }, signal, lazyPreview);
    },
  };
}

function revisedFiles(project, target, replacement) {
  if (!target) throw new Error('Locate an exact TeX source range before previewing this change.');
  const before = project.files[target.path];
  if (before?.slice(target.from, target.to) !== (target.original ?? target.raw)) throw new Error('The captured source range could not be confirmed.');
  if (target.kind === 'table') throw new Error('Select a single printed table cell to prepare a replacement.');
  if (target.kind === 'formula') return applySourcePatches({ ...project.files }, formulaEditPlan(project, target, replacement).changes);
  const insert = literalReplacement(target, replacement);
  return { ...project.files, [target.path]: before.slice(0, target.from) + insert + before.slice(target.to) };
}

async function reviewSnapshots(project, files, reviewer) {
  const base = await reviewRequestSnapshot(project, []);
  const archive = reviewResponseSnapshot({ ...project, files }, [], base.exchange, reviewer);
  return { base, archive };
}

export function prepareLatexEvidence(project, target, replacement, reviewer) {
  const files = revisedFiles(project, target, replacement);
  if (files[target.path] === project.files[target.path]) throw new Error('Enter changed text before starting the preview.');
  return reviewSnapshots(project, files, reviewer);
}

export async function prepareLatexFormatting(project, target, style, reviewer) {
  if (!target?.style) throw new Error('Locate a literal TeX passage before adjusting its typography.');
  const before = project.files[target.path];
  if (before?.slice(target.from, target.to) !== target.original) throw new Error('The captured source range could not be confirmed.');
  if (style.family && style.family !== target.style.family && !pdfFontFamilies(target.text, project.files[project.main], project.files).includes(style.family)) {
    throw new Error('The project has no configured font in this family for the selected text.');
  }
  const after = inlineFormat(target.raw, { ...target.style, ...style });
  if (after === target.original) throw new Error('Choose a different format before reviewing.');
  const { base, archive } = await reviewSnapshots(project, { ...project.files,
    [target.path]: before.slice(0, target.from) + after + before.slice(target.to) }, reviewer);
  return { base, archive, after };
}

export function listLatexBibliographyCandidates(project, offset) {
  const entries = bibliographyCleanupCandidates(project).map(({ path, key, type, from }) => ({
    path, key, type, line: project.files[path].slice(0, from).split('\n').length, status: 'candidate-awaiting-trial',
  }));
  const candidates = entries.slice(offset, offset + 20);
  return { candidates, total: entries.length, nextOffset: offset + candidates.length < entries.length ? offset + candidates.length : null };
}

export async function prepareBibliographyCleanup(project, change, reviewer) {
  const { files, removals } = unusedBibliographyFiles(project, change.type === 'remove-unused-citation' ? [change] : change.entries);
  const { base, archive } = await reviewSnapshots(project, files, reviewer);
  const [{ path, line }] = removals;
  return { base, archive, path, line, removals };
}

async function printedBibliographyPage(reader, index) {
  const page = await reader.page(index);
  const { items, styles } = await page.getTextContent();
  const links = await reader.links(index);
  const destinations = await Promise.all(links.map(async ({ dest, href, areas }) => {
    const target = dest && await reader.destination(dest);
    if (dest && !target) return null;
    return [typeof dest === 'string' ? dest : null, target ? [target.page, ...target.destination.slice(1)] : null, href, areas];
  }));
  if (destinations.includes(null)) return null;
  return JSON.stringify({ view: page.view, rotation: page.rotate, userUnit: page.userUnit,
    text: items.filter(({ str }) => typeof str === 'string').map(({ str, dir, width, height, transform, fontName, hasEOL }) =>
      [str, dir, width, height, transform, styles[fontName]?.fontFamily, hasEOL]),
    links: destinations });
}

export async function bibliographyTrialMatches(before, after, signal) {
  const original = openCompiledPdf(before.pdf, signal);
  const trial = openCompiledPdf(after.pdf, signal);
  try {
    const [{ total }, revised] = await Promise.all([original.info, trial.info]);
    if (total !== revised.total) return false;
    for (let index = 1; index <= total; index++) {
      const [first, second] = await Promise.all([printedBibliographyPage(original, index), printedBibliographyPage(trial, index)]);
      signal.throwIfAborted();
      if (first === null || first !== second) return false;
    }
    return true;
  } finally {
    original.close();
    trial.close();
  }
}

export function prepareLatexTable(project, target, snippet, reviewer) {
  const before = project.files[target.path];
  if (target.kind !== 'table' || before?.slice(target.from, target.to) !== target.raw) {
    throw new Error('The captured table range could not be confirmed.');
  }
  if (snippet === target.raw) throw new Error('Edit a cell or table setting before reviewing.');
  return reviewSnapshots(project, { ...project.files, [target.path]: before.slice(0, target.from) + snippet + before.slice(target.to) }, reviewer);
}

export async function prepareLatexChart(project, target, options, reviewer, signal) {
  const { chart, receipt, replacement, withTable, assetBase } = options;
  const files = revisedFiles(project, target, replacement);
  const title = chart.settings.title || 'Evidence line chart';
  const asset = assetName(title + '.pdf', project, 'figures');
  const tracePath = asset.path.replace(/\.pdf$/i, '.evidence.json');
  if (Object.keys(files).some((path) => path.toLowerCase() === tracePath.toLowerCase())) {
    throw new Error('Choose a different chart title. A source record already uses this chart’s name.');
  }
  const showingSeries = chart.series.length > 1;
  const rows = chart.series.flatMap(({ name, points }) => points.map(({ label, status, value }) => [
    label, ...(showingSeries ? [name] : []), value?.display ?? (status === 'missing' ? 'Missing' : 'Needs review'),
  ]));
  if (withTable && rows.length > 22) throw new Error('The results table can include up to 22 points. Adjust the chart range or omit the table.');
  const figure = figureSource(asset.relative, title, '', .92);
  const headers = ['Period', ...(showingSeries ? ['Series'] : []), 'Result'];
  const table = withTable ? tableSource([headers, ...rows], title + ' results', '', true, true) : '';
  const plan = assetInsertion({ ...project, files }, target, [table, figure].filter(Boolean).join('\n\n'), 'graphicx');
  applySourcePatches(files, plan.changes);
  const { exportChartPdf } = await import('../evidence/chart-drawing.js');
  const pdf = await exportChartPdf(chart, signal, assetBase);
  signal.throwIfAborted();
  files[asset.path] = new Uint8Array(await pdf.arrayBuffer());
  files[tracePath] = new TextEncoder().encode(JSON.stringify(chartEvidenceRecord(chart, receipt), null, 2));
  return reviewSnapshots(project, files, reviewer);
}

function PrintedIndexEvidence({ entry, openSource }) {
  const { t } = useLanguage();
  const [error, setError] = useState('');
  return <section className="evidence-excerpt" aria-label={t('印刷索引词条', 'Printed index entry')}>
    <div className="evidence-excerpt-heading"><BookMarked size={16} aria-hidden="true" />
      <div><strong>{entry.term ?? t('索引位置待核对', 'Index location needs confirmation')}</strong>
        <span>{t('PDF 第 {page} 页', 'PDF page {page}', { page: entry.page })}{entry.parent && ' · ' + entry.parent}</span></div>
    </div>
    {entry.status === 'verified-print' && <>
      <span className="evidence-precision">{t('词条所列页码 ', 'Listed pages ')}{entry.references}</span>
      <strong>{t('候选 TeX 标记', 'Candidate TeX markers')}</strong>
      <ul className="evidence-input-list">{entry.candidates.map((marker) =>
        <li key={marker.path + ':' + marker.from}>
          <Button onClick={() => setError(openSource({ ...marker, kind: 'index-marker' }) || '')}>
            <span>{marker.path}</span><small>{t('第 {line} 行', 'Line {line}', { line: marker.line })}</small>
          </Button>
          <code className="evidence-tex-source">{marker.text}</code>
        </li>)}</ul>
      {entry.candidates.length < entry.candidateCount && <p className="muted">
        {t('显示 {count} / {total} 个候选标记',
          'Showing {count} of {total} candidate markers',
          { count: entry.candidates.length, total: entry.candidateCount })}</p>}
    </>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>;
}

export function LatexEvidence({ result, signal, assetBase, openSource, previewChange, editTable, recordRecognition, pageReview, openWorksheet }) {
  const { t } = useLanguage();
  const [error, setError] = useState('');
  const [editButton, restoreEdit] = useFocusRequest();
  const [worksheetButton, restoreWorksheet] = useFocusRequest({ preventScroll: true });
  const target = result.source ?? result.citationSource ?? result.navigationSource;

  return <>
    <PdfEvidenceExcerpt source={result.proof} pdf={result.pdf} signal={signal} assetBase={assetBase} recordRecognition={recordRecognition} />
    {target ? <section className="evidence-excerpt" aria-label={target.kind === 'citation'
      ? t('TeX 引文命令', 'TeX citation command') : t('对应 TeX 源码', 'Mapped TeX source')}>
      <div className="evidence-excerpt-heading"><FileCode2 size={16} aria-hidden="true" />
        <div><strong>{target.path}</strong><span>{t('第 {line} 行', 'Line {line}', { line: target.line })}
          {result.navigationSource && ' · ' + t('表格', 'Table')}</span></div>
      </div>
      {target.raw && <code className="evidence-tex-source">{target.raw}</code>}
      <Button onClick={() => {
        const message = openSource(target);
        setError(message || '');
      }}>{t('打开 TeX 源码', 'Open TeX source')}</Button>
      {openWorksheet && <Button ref={worksheetButton} aria-haspopup="dialog"
        onClick={() => setError(openWorksheet(restoreWorksheet) || '')}>
        {t('为这段选区选择已保存的工作表', 'Choose a saved worksheet for this selection')}
      </Button>}
      {result.source && (target.kind === 'table' ? <Button ref={editButton} onClick={() => setError(editTable(target, restoreEdit) || '')}>
        {t('核对并修改表格', 'Review table change')}</Button> :
        <EvidenceChangeForm text={target.kind === 'formula' ? target.raw : result.proof.text} signal={signal} limit={2500}
        onKeyDown={target.kind === 'paragraph' ? paragraphKey : undefined} hint={target.kind === 'paragraph' ? proseKeys(t) : undefined}
        label={target.kind === 'formula' ? t('拟修改的 TeX 公式', 'Proposed TeX formula') : t('拟修改的出稿文字', 'Proposed printed text')}
        action={t('预览源码修改', 'Preview source change')} prepare={(replacement, restore) => previewChange(target, replacement, restore)} />)}
      {error && <p role="alert" className="error-text">{error}</p>}
    </section> : result.printedIndex ? <PrintedIndexEvidence entry={result.printedIndex} openSource={openSource} /> :
      !pageReview && <p role="status" className="evidence-issue">{t('需要重新定位 TeX 源码。', 'The TeX source needs relocation.')}</p>}
  </>;
}
