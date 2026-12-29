import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, FileText, ScanText, Table2 } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, DownloadCopyNotice, Loader, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { pageSelection, pastePageRange } from './delivery.js';
import { OcrLanguage } from './OcrLanguage.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { PdfWordTableReview } from './PdfWordTableReview.jsx';
import { RecognitionWords } from './RecognitionReview.jsx';
import { checkedOcrCorrection, ocrLowConfidence } from './ocr-review.js';
import { exportPdfWord } from './pdf-word-client.js';
import { pdfWordScanTextKey, preparePdfWord, replacePdfWordPage, reviewPdfWordScanPage, savePdfWordScanTextEdits, wordPageLimit } from './pdf-word-source.js';
import { normalizeLineBreaks } from '../shared/text-segments.js';
import { wordTableHeaderRows, wordTableRows, wordTableWidths } from './pdf-word-table-model.js';
import { tablePagePreview } from './table-source.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import './pdf-word.css';

const emptyTables = [];

function WordImage({ blob, label }) {
  const url = useBlobUrl(blob);
  return url && <img src={url} alt={label} />;
}

function EditablePreview({ record, pages, keepPageBreaks, choose }) {
  const { t, formatNumber } = useLanguage();
  const label = t('PDF 第 {page} 页的图片', 'Image from PDF page {page}', { page: formatNumber(record.number) });
  const linkText = (link) => link.href ?? t('跳到 PDF 第 {page} 页', 'Go to PDF page {page}', { page: formatNumber(link.page) });
  function linked(value, link, key) {
    const text = normalizeLineBreaks(value);
    if (link?.href) return <a key={key} href={link.href} rel="noopener noreferrer" target="_blank">{text}</a>;
    if (link?.page && pages.some(({ number, blocks }) => number === link.page && (keepPageBreaks || blocks.length))) {
      return <button type="button" key={key} className="word-inline-link" onClick={() => choose(link.page)}>{text}</button>;
    }
    return <span key={key}>{text}</span>;
  }
  function renderRow(row, index) {
    return <tr key={index}>{row.map(({ column, header, scope, colSpan, rowSpan, text, parts }) => {
      const Cell = header ? 'th' : 'td';
      return <Cell key={column} colSpan={colSpan > 1 ? colSpan : undefined} rowSpan={rowSpan > 1 ? rowSpan : undefined}
        data-short-heading={header && text.split(/\s+/u).every((word) => word.length <= 20) ? '' : undefined}
        scope={header ? scope === 'Row' ? 'row' : scope === 'Column' ? 'col' : undefined : undefined} dir="auto">
        {(parts ?? [{ text }]).map((part, i) => linked(part.text, part.link, i))}
      </Cell>;
    })}</tr>;
  }
  function renderList(block, key) {
    const Tag = block.format === 'bullet' ? 'ul' : 'ol';
    return <Tag key={key} role="list" start={block.items[0].number ?? undefined} className="word-preview-list">
      {block.items.map(({ label, body }, item) => <li key={item}>
        <div className="word-preview-list-item">
          <span className="word-preview-list-label">{label}</span>
          <div className="word-preview-list-body">{body.map((part, index) => part.kind === 'list' ? renderList(part, index) :
            <p key={index} dir="auto">{(part.parts ?? [{ text: part.text }]).map(({ text, link }, run) => linked(text, link, run))}</p>)}</div>
        </div>
      </li>)}
    </Tag>;
  }
  return <article className="word-preview-paper" aria-label={t('Word 内容预览', 'Word content preview')}>
    {record.blocks.map((block, i) => {
      if (block.kind === 'image') return <WordImage key={i} blob={block.blob} label={label} />;
      if (block.kind === 'list') return renderList(block, i);
      if (block.kind === 'table') {
        const rows = wordTableRows(block);
        const headerRows = wordTableHeaderRows(block);
        const widths = wordTableWidths(block);
        return <div key={i} className="word-preview-table"><table aria-label={t('可编辑表格', 'Editable table')}
          style={widths.length > 6 ? { minWidth: widths.length * 5 + 'rem' } : undefined}>
          <colgroup>{widths.map((width, column) => <col key={column} style={{ width: width * 100 + '%' }} />)}</colgroup>
          {headerRows > 0 && <thead>{rows.slice(0, headerRows).map(renderRow)}</thead>}
          <tbody>{rows.slice(headerRows).map(renderRow)}</tbody>
        </table></div>;
      }
      if (block.kind === 'sourceLink') return <p key={i}>{linked(linkText(block.link), block.link, 0)}</p>;
      const Tag = block.kind === 'heading' ? 'h3' : 'p';
      return <Tag key={i} dir="auto">{(block.parts ?? [{ text: block.text }]).map(({ text, link }, j) => linked(text, link, j))}</Tag>;
    })}
    {!record.blocks.length && <p>{t('这页没有可导出的内容。', 'This page has no content to export.')}</p>}
  </article>;
}

function OriginalPage({ reader, number, lifetime }) {
  const { t, formatNumber } = useLanguage();
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    tablePagePreview(reader, number, signal).then((blob) => {
      if (!signal.aborted) setResult({ blob });
    }).catch(() => { if (!signal.aborted) setResult({ error: true }); });
    return () => controller.abort();
  }, [reader, number, lifetime]);
  if (!result) return <Loader>{t('正在绘制原页…', 'Rendering the original page…')}</Loader>;
  if (result.error) return <p role="status">{t('无法绘制这一页。', 'This page could not be rendered.')}</p>;
  return <div className="word-preview-paper"><WordImage blob={result.blob}
    label={t('原始 PDF 第 {page} 页', 'Original PDF page {page}', { page: formatNumber(number) })} /></div>;
}

function WordScanTextReview({ record, source, file, reader, cancel, apply }) {
  const { t } = useLanguage();
  const { region } = record.scan.textReview;
  const [edits, setEdits] = useState(() => new Map(record.scanTextEdits));
  const [cursor, setCursor] = useState();
  const [query, setQuery] = useState('');
  const [uncertain, setUncertain] = useState(() => region.words.some(({ confidence }) => confidence < ocrLowConfidence));
  const [error, setError] = useState('');

  function update(key, value, before) {
    setEdits((current) => {
      const next = new Map(current);
      if (value === before) next.delete(key);
      else next.set(key, value);
      return next;
    });
    setError('');
  }

  function approve() {
    try { apply(new Map([...edits].map(([key, text]) => [key, checkedOcrCorrection(text)]))); }
    catch (issue) { setError(issue.message); }
  }

  return <Dialog wide title={t('核对扫描文字', 'Review scan text')} dismiss={cancel} className="pdf-word-dialog word-scan-text-dialog">
    <RecognitionWords original={file} source={source} reader={reader} page={record.number} region={region}
      edits={edits} update={update} cursor={cursor} selectWord={setCursor} query={query} setQuery={setQuery}
      uncertain={uncertain} setUncertain={setUncertain}
      help={t('采用改动后更新 Word 的正文预览。留空可略过这个词。',
        'Apply your corrections to the Word preview. Clear the field to omit a word.')} />
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    <div className="word-review-footer">
      <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" onClick={approve}>{t('应用到 Word', 'Apply to Word')}</Button>
    </div>
  </Dialog>;
}

export function PdfWordDialog({ filename, page, pages, source, reader, loadFile, close, ocrLanguage, tableWorkbookCodec }) {
  const { t, formatNumber, language: interfaceLanguage, locale, direction } = useLanguage();
  const { opened, file, locked, sourceError, sourceProgress, lifetime } = usePdfExtractionSource({ source, reader, loadFile });
  const defaultRange = pages <= wordPageLimit ? '1-' : page + '-' + Math.min(pages, page + wordPageLimit - 1);
  const [range, setRange] = useState(defaultRange);
  const [recognizeScans, setRecognizeScans] = useState(true);
  const [language, setLanguage] = useState(() => ocrLanguage || defaultOcrLanguage(locale));
  const [includeImages, setIncludeImages] = useState(true);
  const [inferLists, setInferLists] = useState(true);
  const [keepPageBreaks, setKeepPageBreaks] = useState(false);
  const [prepared, setPrepared] = useState(null);
  const [selectedPage, setSelectedPage] = useState(page);
  const [original, setOriginal] = useState(false);
  const [reviewedTables, setReviewedTables] = useState(() => new Map());
  const [tableReview, setTableReview] = useState(null);
  const [wordReview, setWordReview] = useState(false);
  const [reviewedScanText, setReviewedScanText] = useState(() => new Map());
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [requestedDownload, setRequestedDownload] = useState('');
  const task = useRef(null);
  const [reviewHeading, focusReview] = useFocusRequest();
  const [reviewTablesButton, focusReviewTables] = useFocusRequest();
  const [reviewWordsButton, focusReviewWords] = useFocusRequest();
  const [downloadButton, focusDownload] = useFocusRequest();
  const selected = pageSelection(range, pages, wordPageLimit);
  const record = prepared?.find(({ number }) => number === selectedPage);
  const storedReviews = reviewedTables.get(selectedPage) ?? emptyTables;
  const reviewedOnPage = recognizeScans ? storedReviews : storedReviews.filter(({ recognized }) => !recognized);
  const settings = { reader: opened, file, password: source.password, recognizeScans, language, includeImages, inferLists };
  const exportable = prepared?.filter(({ blocks }) => blocks.length).length ?? 0;
  const needsReview = prepared?.filter(({ mode, notices }) => notices.length || mode === 'image' || mode === 'omitted').length ?? 0;
  const failure = error ?? (sourceError && {
    message: t('无法打开 PDF。', 'The PDF could not be opened.'), detail: sourceError,
  });
  const labels = {
    native: t('可编辑文字', 'Editable text'), ocr: t('已识别扫描文字', 'Recognized text'), image: t('原页图片', 'Page image'),
    partial: t('部分内容', 'Partial content'), omitted: t('未导出', 'Omitted'),
  };
  const notices = {
    ocrLow: t('请对照原页核对扫描识别的文字。', 'Check the recognized wording against the original page.'),
    ocrFailed: t('扫描识别未完成。', 'Scan recognition did not finish.'),
    scanInk: t('有些扫描表格的单元格需要核对。可以打开表格对照原图。', 'Some table cells need a scan check. Open table review to compare them with the original.'),
    scannedTables: t('有些扫描表格需要对照原图核对行列。', 'Check the rows and columns of the remaining scanned tables against the original.'),
    tables: t('有些单元格边界不清晰，相关文字按段落保留。', 'Some table boundaries were unclear. Their wording is included as paragraphs.'),
    tableStructure: t('部分表格的 PDF 阅读标签无法还原，请对照原页核对转换后的表格和正文。',
      'Some PDF table tags could not be reconstructed. Check the converted tables and text against the original page.'),
    listStructure: t('有些列表编号保留为文字，可对照原页核对。', 'Some list labels are kept as text. Check them against the original page.'),
    linkPlacement: t('无法匹配到原文字的链接列在本页内容末尾，可对照原页核对。',
      'Links that could not be matched to their original wording appear after the page content.'),
    images: t('这页只保留了部分图片。', 'This page includes some of its pictures.'),
    layout: t('这页的图像或表格未能完整读取。', 'The pictures or tables on this page could not be fully read.'),
    partial: t('此页有部分文字超出提取上限。', 'Some wording on this page exceeded the extraction limit.'),
    readFailed: t('这一页无法读取。', 'This page could not be read.'),
    noText: t('没有读到文字。可以重新选择保留原页图片。', 'No wording could be read. You can choose to keep the original page image.'),
  };

  async function run(stage, operation, finish) {
    if (task.current || !opened) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    task.current = controller;
    setError(null);
    setRequestedDownload('');
    setProgress({ stage });
    try {
      const value = await operation(signal);
      signal.throwIfAborted();
      finish(value);
    } catch (issue) {
      if (!signal.aborted) setError({
        message: stage === 'export' ? t('无法创建 Word 文档。', 'The Word document could not be created.') :
          t('无法准备 Word 预览。', 'The Word preview could not be prepared.'),
        detail: issue.message,
      });
    } finally {
      task.current = null;
      if (!lifetime.current.aborted) setProgress(null);
    }
  }

  function prepare(event) {
    event.preventDefault();
    if (!selected) return;
    run('prepare', (signal) => preparePages(selected, signal), (result) => {
      setPrepared(result);
      setSelectedPage(result[0].number);
      setOriginal(false);
      focusReview();
    });
  }

  function preparePages(numbers, signal) {
    return preparePdfWord({ ...settings, pages: numbers, reviewedTables, reviewedScanText, signal,
      progress: (value) => { if (!signal.aborted) setProgress({ stage: 'prepare', ...value }); } });
  }

  function openTableReview() {
    if (record.scan || !record.scanReview) {
      setTableReview({ scan: record.scan });
      return;
    }
    run('prepare', (signal) => preparePages([record.number], signal), ([reloaded]) => {
      if (!reloaded.scan) {
        setError({ message: t('无法重新读取此页的扫描文字。请重试。', 'The scan wording could not be reloaded. Try again.') });
        return;
      }
      setTableReview({ scan: reloaded.scan });
    });
  }

  function returnToWord() {
    setTableReview(null);
    focusReviewTables();
  }

  async function applyTables(tables, signal) {
    const number = record.number;
    const updated = tableReview.scan ? {
      ...reviewPdfWordScanPage(tableReview.scan, tables, record.scanTextEdits), scan: record.scan, scanTextEdits: record.scanTextEdits,
    } :
      (await preparePdfWord({ ...settings, pages: [number], linkedPages: prepared.map((item) => item.number), mixedSnapshot: record.mixed,
        reviewedTables: new Map([[number, tables]]), signal, progress: () => {} }))[0];
    const next = replacePdfWordPage(prepared, updated);
    signal.throwIfAborted();
    setPrepared(next);
    setRequestedDownload('');
    setReviewedTables((current) => {
      const saved = new Map(current);
      const next = recognizeScans ? tables : [...tables, ...(current.get(number) ?? []).filter(({ recognized }) => recognized)];
      if (next.length) saved.set(number, next);
      else saved.delete(number);
      return saved;
    });
    setOriginal(false);
    returnToWord();
  }

  function closeWordReview() {
    setWordReview(false);
    focusReviewWords();
  }

  function applyWords(edits) {
    const updated = reviewPdfWordScanPage(record.scan, reviewedOnPage, edits);
    setPrepared(replacePdfWordPage(prepared, { ...updated, scan: record.scan, scanTextEdits: edits }));
    setRequestedDownload('');
    const key = pdfWordScanTextKey(language, record.number);
    setReviewedScanText((current) => {
      const next = new Map(current);
      if (edits.size) next.set(key, savePdfWordScanTextEdits(record.scan, edits));
      else next.delete(key);
      return next;
    });
    setOriginal(false);
    closeWordReview();
  }

  async function download(event) {
    const button = event.currentTarget;
    const owner = button.ownerDocument;
    const hadFocus = owner.activeElement === button;
    const dialogSignal = lifetime.current;
    await run('export', (signal) => exportPdfWord({ pages: prepared, filename, language: interfaceLanguage, keepPageBreaks }, signal), (blob) => {
      const name = filename.replace(/\.pdf$/i, '') + '.docx';
      downloadBlob(blob, name);
      setRequestedDownload(name);
    });
    if (!dialogSignal.aborted && hadFocus && button.isConnected && owner.activeElement === owner.body) focusDownload();
  }

  return <><Dialog wide active={!tableReview && !wordReview} title={t('PDF 转 Word', 'PDF to Word')} dismiss={close} className="pdf-word-dialog">
    <p className="word-document"><FileText size={16} aria-hidden="true" />{filename}</p>
    {locked && <p role="status">{t('这个 PDF 限制提取内容。', 'This PDF restricts content extraction.')}</p>}
    {!opened && !locked && !sourceError && <Loader {...sourceProgress}>{t('正在准备 PDF…', 'Preparing the PDF…')}</Loader>}
    {opened && !prepared && <form onSubmit={prepare} className="word-setup">
      <p>{t('文字、列表和表格会在 Word 中重新排版，仍可编辑。转换在此设备上完成。',
        'Text, lists and tables reflow into an editable Word document. Conversion runs on this device.')}</p>
      <label className="field">{t('转换页码', 'Pages to convert')}
        <input value={range}
          onPaste={pastePageRange} onChange={(event) => setRange(event.target.value)} aria-invalid={!selected} disabled={Boolean(progress)} />
        <span className="muted">{t('共 {total} 页，例如 1、3-5。一次最多 {max} 页。',
          '{total} pages. Enter ranges like 1, 3-5. Up to {max} pages at a time.',
          { total: formatNumber(pages), max: formatNumber(wordPageLimit) })}</span>
      </label>
      {!selected && <p className="error-text" role="status">{t('请输入有效页码范围。', 'Enter a valid page range.')}</p>}
      <div className="word-options">
        <label><input type="checkbox" checked={recognizeScans} disabled={Boolean(progress)} onChange={(event) => setRecognizeScans(event.target.checked)} />
          {t('识别扫描页和扫描表格中的文字', 'Recognize text on scanned pages and tables')}</label>
        {recognizeScans && <OcrLanguage value={language} change={setLanguage} disabled={Boolean(progress)} />}
        <label><input type="checkbox" checked={inferLists} disabled={Boolean(progress)} onChange={(event) => setInferLists(event.target.checked)} />
          {t('根据版面还原列表', 'Rebuild lists from page layout')}</label>
        <label><input type="checkbox" checked={includeImages} disabled={Boolean(progress)} onChange={(event) => setIncludeImages(event.target.checked)} />
          {t('保留图片和无法识别的原页', 'Include pictures and unreadable pages')}</label>
        <label><input type="checkbox" checked={keepPageBreaks} disabled={Boolean(progress)} onChange={(event) => setKeepPageBreaks(event.target.checked)} />
          {t('保留原来的分页', 'Keep source page breaks')}</label>
      </div>
      {!progress && <div className="dialog-actions"><button type="submit" className="button primary" disabled={!selected}>
        {t('转换并预览', 'Convert and preview')}</button></div>}
    </form>}
    {progress && <div className="word-progress">
      <RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.done} max={progress.total} phase={progress.stage}
        progressLabel={progress.stage === 'prepare' ? t('已处理页数', 'Pages processed') : undefined}>
        {progress.stage === 'export' ? t('正在生成 Word 文档…', 'Creating the Word document…') : progress.recognizing ?
        t('正在识别第 {page} 页…', 'Recognizing page {page}…', { page: formatNumber(progress.page) }) :
        t('正在处理第 {page} 页…', 'Preparing page {page}…',
          { page: formatNumber(progress.page ?? selected?.[0] ?? page) })}</RecognitionLoader>
      <Button onClick={() => task.current?.abort()}>{t('取消', 'Cancel')}</Button>
    </div>}
    {record && <section className="word-review">
      <div className="word-review-header">
        <h3 ref={reviewHeading} tabIndex={-1}>{t('核对 Word 内容', 'Review the Word content')}</h3>
        <span>{exportable === 1 ? t('{count} 页可导出', '{count} page ready', { count: formatNumber(exportable) }) :
          t('{count} 页可导出', '{count} pages ready', { count: formatNumber(exportable) })}</span>
        {needsReview > 0 && <span className="word-notice">{needsReview === 1 ?
          t('{count} 页待核对', '{count} page to review', { count: formatNumber(needsReview) }) :
          t('{count} 页待核对', '{count} pages to review', { count: formatNumber(needsReview) })}</span>}
      </div>
      <div className="word-review-actions">
        <label className="field">{t('预览页', 'Preview page')}
          <select value={selectedPage} disabled={Boolean(progress)} onChange={(event) => setSelectedPage(Number(event.target.value))}>
            {prepared.map(({ number, mode }) => <option key={number} value={number}>
              {t('第 {page} 页', 'Page {page}', { page: formatNumber(number) })} · {labels[mode]}</option>)}
          </select>
        </label>
        <Button aria-pressed={original} onClick={() => setOriginal(!original)}>{original ? t('查看 Word 预览', 'Show Word preview') :
          t('核对原始 PDF', 'Show original PDF')}</Button>
        {record.scan?.textReview && !reviewedOnPage.length && <Button ref={reviewWordsButton} icon={ScanText} disabled={Boolean(progress)}
          onClick={() => setWordReview(true)}>{t('核对扫描文字', 'Review scan text')}</Button>}
        {(record.mode === 'native' || record.scanReview) && tableWorkbookCodec && <Button ref={reviewTablesButton} icon={Table2} disabled={Boolean(progress)}
          onClick={openTableReview}>{record.scanReview ? t('核对扫描表格', 'Review scanned tables') :
            record.mixed?.records.length ? t('核对表格', 'Review tables') : reviewedOnPage.length ?
            t('修改表格选区', 'Edit table areas') : t('框选表格', 'Select table areas')}</Button>}
      </div>
      {record.mode === 'ocr' && <p className="muted">{record.blocks.some(({ visualList }) => visualList) ?
        t('请对照原页核对识别的文字和列表编号。', 'Check the recognized wording and list labels against the original page.') :
        t('这页文字来自本地扫描识别。', 'This page contains locally recognized text.')}</p>}
      {record.mode === 'image' && <p className="muted">{t('Word 将保留这页的原图。', 'Word will include a picture of this page.')}</p>}
      {record.notices.map((notice) => <p key={notice} className="word-notice">{notices[notice]}</p>)}
      {original ? <OriginalPage key={selectedPage} reader={opened} number={selectedPage} lifetime={lifetime} /> :
        <EditablePreview record={record} pages={prepared} keepPageBreaks={keepPageBreaks}
          choose={(number) => { setSelectedPage(number); focusReview(); }} />}
      <p role="status" dir={direction} className={requestedDownload ? 'muted' : 'sr-only'} style={{ overflowWrap: 'anywhere' }}>
        {requestedDownload && <DownloadCopyNotice name={requestedDownload} />}
      </p>
      <div className="word-review-footer">
        <Button icon={ArrowLeft} disabled={Boolean(progress)} onClick={() => { setPrepared(null); setError(null); }}>{t('更改转换设置', 'Change conversion settings')}</Button>
        <Button ref={downloadButton} icon={ArrowDownToLine} variant="primary" disabled={!exportable || Boolean(progress)} onClick={download}>{t('下载 Word', 'Download Word')}</Button>
      </div>
    </section>}
    {failure && <div className="error-text">
      <p role="alert">{failure.message}</p>
      {failure.detail && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={failure.detail} />}
    </div>}
  </Dialog>
    {wordReview && <WordScanTextReview record={record} source={source} file={file} reader={opened}
      cancel={closeWordReview} apply={applyWords} />}
    {tableReview && <PdfWordTableReview reader={opened} signal={lifetime.current} page={record.number} scan={tableReview.scan} mixed={record.mixed} language={language}
      reserved={record.blocks.filter(({ kind }) => kind === 'table').map(({ area }) => area)}
      detected={record.detectedTables}
      tables={reviewedOnPage} codec={tableWorkbookCodec} cancel={returnToWord} apply={applyTables} />}
  </>;
}
