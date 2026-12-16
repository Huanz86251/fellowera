import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, Search, ZoomIn } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, Pagination, number, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { comparisonScale } from './comparison-preview.js';
import { pagePng } from './engine.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import { ocrCorrectionLength, ocrLowConfidence, ocrWordKey, ocrWordText, reviewedRegionText } from './ocr-review.js';
import './searchable-pdf.css';

const pagesPerWindow = 8;
const wordsPerWindow = 40;
const none = new Map();

function wordArea(region, word, pageArea) {
  return { x: pageArea.x + word.x * pageArea.width / region.width, y: pageArea.y + word.y * pageArea.height / region.height,
    width: word.width * pageArea.width / region.width, height: word.height * pageArea.height / region.height };
}

function scanCrop(pageArea, focus, zoom) {
  if (!zoom) return pageArea;
  const width = Math.min(pageArea.width, Math.max(140, focus.width * 2.5));
  const height = Math.min(pageArea.height, Math.max(70, focus.height * 5));
  return { x: Math.max(pageArea.x, Math.min(pageArea.x + pageArea.width - width, focus.x + focus.width / 2 - width / 2)),
    y: Math.max(pageArea.y, Math.min(pageArea.y + pageArea.height - height, focus.y + focus.height / 2 - height / 2)), width, height };
}

function OriginalScan({ source, reader, original, page, region, active, choices, choose, zoom, retry }) {
  const { t } = useLanguage();
  const { opened, sourceError, lifetime } = usePdfExtractionSource({ source, reader, loadFile: () => original });
  const [rendered, setRendered] = useState(null);
  const key = page + ':' + region.id + ':' + zoom + ':' + (zoom ? active.index : '');
  const picture = rendered?.key === key ? rendered : null;
  const url = useBlobUrl(picture?.blob);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([lifetime.current, controller.signal]);
    const canvas = document.createElement('canvas');
    (async () => {
      const pdfPage = await opened.page(page);
      const view = pdfPage.getViewport({ scale: 1 });
      const pageArea = region.area ?? { x: 0, y: 0, width: view.width, height: view.height };
      const focus = wordArea(region, active.word, pageArea);
      const area = scanCrop(pageArea, focus, zoom);
      const blob = await pagePng(pdfPage, canvas, comparisonScale(area, zoom ? 1300 : 1050), signal, undefined, undefined, undefined, area);
      if (!signal.aborted) setRendered({ key, blob, pageArea, area });
    })().catch((issue) => { if (!signal.aborted) setRendered({ key, error: issue.message }); })
      .finally(() => { canvas.width = canvas.height = 0; });
    return () => controller.abort();
  }, [opened, page, region, key, lifetime]);

  const issue = sourceError || picture?.error;
  if (issue) return <div className="ocr-image-error"><p role="status">{t('原图暂时无法显示。', 'The source image could not be shown.')}</p>
    <Button onClick={retry}>{t('重试原图', 'Retry source image')}</Button></div>;
  if (!url || !picture) return <Loader>{t('正在绘制原图…', 'Rendering the source image…')}</Loader>;
  const focus = wordArea(region, active.word, picture.pageArea);
  const style = { left: (focus.x - picture.area.x) / picture.area.width * 100 + '%',
    top: (focus.y - picture.area.y) / picture.area.height * 100 + '%',
    width: focus.width / picture.area.width * 100 + '%', height: focus.height / picture.area.height * 100 + '%' };

  return <button type="button" className="ocr-original-image" aria-label={t('在原图上选择识别词', 'Choose a recognized word on the source image')}
    onClick={(event) => {
      if (!event.detail) { choose(active.index); return; }
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = picture.area.x + (event.clientX - bounds.left) / bounds.width * picture.area.width;
      const y = picture.area.y + (event.clientY - bounds.top) / bounds.height * picture.area.height;
      const found = choices.find(({ word }) => {
        const box = wordArea(region, word, picture.pageArea);
        return x >= box.x - 1 && x <= box.x + box.width + 1 && y >= box.y - 1 && y <= box.y + box.height + 1;
      });
      if (found) choose(found.index);
    }}>
    <img draggable={false} src={url} alt={t('PDF 第 {page} 页的原始扫描区域', 'Original scan area on PDF page {page}', { page: number(page) })} />
    <span className="ocr-word-highlight" style={style} aria-hidden="true" />
  </button>;
}

export function RecognitionWords({ original, source, reader, page, region, edits, update, cursor, selectWord, query, setQuery,
  uncertain, setUncertain, busy, help }) {
  const { t } = useLanguage();
  const [zoom, setZoom] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [field, focusField] = useFocusRequest();
  const [editingWord, setEditingWord] = useState(null);
  const editingIndex = editingWord && editingWord.page === page && editingWord.region === region.id &&
    editingWord.query === query && editingWord.uncertain === uncertain ? editingWord.index : null;
  const search = query.trim().toLocaleLowerCase();
  const choices = useMemo(() => region.words.flatMap((word, index) => {
    const text = ocrWordText(page, region.id, index, word, edits);
    const matches = !search || [text, word.text].some(value => value.toLocaleLowerCase().includes(search));
    return index === editingIndex || matches && (!uncertain || word.confidence < ocrLowConfidence) ?
      [{ word, index, text }] : [];
  }), [region, page, edits, search, uncertain, editingIndex]);
  const position = Math.max(0, choices.findIndex(({ index }) => index === (editingIndex ?? cursor)));
  const active = choices[position];
  const offset = Math.floor(position / wordsPerWindow) * wordsPerWindow;
  const low = region.words.filter(({ confidence }) => confidence < ocrLowConfidence).length;
  function choose(index, focus = true) {
    if (index !== editingIndex) setEditingWord(null);
    selectWord(index);
    if (focus) focusField();
  }

  const key = active && ocrWordKey(page, region.id, active.index);
  function changeWord(value) {
    // The editable spelling may stop matching the filter while the user types.
    if (editingIndex !== active.index) {
      setEditingWord({ page, region: region.id, query, uncertain, index: active.index });
      if (cursor !== active.index) selectWord(active.index);
    }
    update(key, value, active.word.text);
  }

  return <div className="ocr-proofreading">
    <div className="ocr-proof-tools">
      <label className="ocr-word-search"><Search size={16} aria-hidden="true" />
        <input aria-label={t('查找识别文字', 'Find recognized text')} placeholder={t('查找识别文字', 'Find recognized text')}
          value={query} onChange={(event) => { setEditingWord(null); setQuery(event.target.value); }} disabled={busy} /></label>
      <label className="check-label"><input type="checkbox" checked={uncertain} disabled={busy}
        onChange={(event) => { setEditingWord(null); setUncertain(event.target.checked); }} />
        {t('只看需要核对的词', 'Only uncertain words')}<span className="ocr-uncertain-count">{number(low)}</span></label>
    </div>
    {active ? <div className="ocr-proof-columns">
      <div className="ocr-image-panel">
        <div className="ocr-image-tools"><span>{t('原始扫描', 'Original scan')}</span>
          <Button icon={ZoomIn} aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{zoom ?
            t('查看扫描区域', 'Show scan area') : t('放大这个词', 'Zoom to this word')}</Button></div>
        <OriginalScan key={attempt} source={source} reader={reader} original={original} page={page} region={region}
          active={active} choices={choices} choose={choose} zoom={zoom} retry={() => setAttempt((value) => value + 1)} />
      </div>
      <div className="ocr-word-panel">
        <div className="ocr-current-word"><span>{t('第 {current} / {total} 个词', 'Word {current} of {total}',
          { current: number(position + 1), total: number(choices.length) })}</span>
          <div className="button-cluster">
            <IconButton icon={ChevronLeft} label={t('上一个识别词', 'Previous recognized word')} disabled={busy || position === 0}
              onClick={() => choose(choices[position - 1].index)} />
            <IconButton icon={ChevronRight} label={t('下一个识别词', 'Next recognized word')} disabled={busy || position === choices.length - 1}
              onClick={() => choose(choices[position + 1].index)} /></div></div>
        <label className="field ocr-word-field">{t('修正识别文字', 'Correct recognized word')}
          <input key={key} ref={field} dir="auto" value={active.text} disabled={busy} maxLength={ocrCorrectionLength}
            onChange={(event) => changeWord(event.target.value)} /></label>
        <div className="ocr-word-origin">
          <small>{t('原识别', 'Recognized as')} <span dir="auto">{active.word.text}</span>
            {Number.isFinite(active.word.confidence) && ' · ' + t('把握 {confidence}%', '{confidence}% confidence',
              { confidence: Math.round(active.word.confidence) })}</small>
          {edits.has(key) && <Button icon={RotateCcw} disabled={busy} onClick={() => { changeWord(active.word.text); focusField(); }}>
            {t('恢复识别值', 'Restore recognized word')}</Button>}
        </div>
        <p className="ocr-edit-help">{help ?? t('修改会写入可搜索文字层。留空可忽略这个词。', 'Corrections are saved in the searchable text layer. Clear the field to ignore a word.')}</p>
        <div className="ocr-word-list" aria-label={t('识别词列表', 'Recognized words')}>
          {choices.slice(offset, offset + wordsPerWindow).map(({ index, word, text }) => <button key={index} type="button"
            className={(index === active.index ? 'chosen ' : '') + (word.confidence < ocrLowConfidence ? 'uncertain ' : '')}
            aria-current={index === active.index || undefined} disabled={busy}
            aria-label={t('核对原识别词 {word}', 'Review word {word}', { word: word.text })} onClick={() => choose(index)}>
            <span dir="auto">{text || t('已忽略', 'Ignored')}</span>
            {edits.has(ocrWordKey(page, region.id, index)) && <small>{t('已改', 'Edited')}</small>}
          </button>)}
        </div>
        {choices.length > wordsPerWindow && <Pagination offset={offset} total={choices.length} size={wordsPerWindow}
          onChange={(next) => choose(choices[next].index, false)} countLabel={t('识别词', 'recognized words')} />}
      </div>
    </div> : <p className="muted" role="status">{t('没有符合条件的识别词。', 'No recognized words match these filters.')}</p>}
  </div>;
}

export function RecognitionReview({ result, source, reader, edits = none, update, busy }) {
  const { t } = useLanguage();
  const first = Math.max(0, result.pages.findIndex(({ status }) => status === 'added'));
  const [offset, setOffset] = useState(() => Math.floor(first / pagesPerWindow) * pagesPerWindow);
  const [selected, setSelected] = useState(() => result.pages[first].page);
  const [areas, setAreas] = useState(new Map());
  const [cursors, setCursors] = useState(new Map());
  const [query, setQuery] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const entry = result.pages.find(({ page }) => page === selected);
  const region = entry.review?.find(({ id }) => id === areas.get(selected)) ?? entry.review?.[0];
  const cursorKey = region && selected + ':' + region.id;
  const labels = { added: t('已添加文字', 'Text added'), existing: t('已有可选文字', 'Already searchable'),
    empty: t('未识别到文字', 'No text found'), unreadable: t('无法读取', 'Could not read') };
  const title = (item) => item.mixed ? t('已补充扫描文字', 'Scan text added') : labels[item.status];
  const text = entry.review?.length ? entry.review.map((item) =>
    item.words ? reviewedRegionText(selected, item, edits) : item.preview).join('\n\n').slice(0, 2500) : entry.preview;
  return <section className="searchable-review" aria-label={t('识别结果', 'Recognition results')}>
    <div className="searchable-counts" role="status">
      <strong>{t('已给 {count} 页添加文字', result.summary.added === 1 ? 'Text added to {count} page' : 'Text added to {count} pages',
        { count: number(result.summary.added) })}</strong>
      {result.summary.mixed > 0 && <span>{t('{count} 页保留原文字并补充扫描文字', result.summary.mixed === 1 ?
        'Scan text added alongside existing text on {count} page' : 'Scan text added alongside existing text on {count} pages',
        { count: number(result.summary.mixed) })}</span>}
      {['existing', 'empty', 'unreadable'].filter((key) => result.summary[key] > 0).map((key) =>
        <span key={key}>{number(result.summary[key])} · {labels[key]}</span>)}
    </div>
    {result.summary.limited > 0 && <p className="searchable-limit" role="status">
      {t('{count} 页有未处理的扫描区域，请查看这些页的详情。', result.summary.limited === 1 ?
        'Some scan areas could not be processed on {count} page.' : 'Some scan areas could not be processed on {count} pages.',
        { count: number(result.summary.limited) })}</p>}
    <div className="searchable-review-grid">
      <div className="searchable-page-results">
        {result.pages.slice(offset, offset + pagesPerWindow).map((item) => <button key={item.page} type="button"
          className="button" disabled={busy} aria-current={item.page === selected || undefined} onClick={() => setSelected(item.page)}>
          <strong>{t('第 {page} 页', 'Page {page}', { page: number(item.page) })}</strong><span>{title(item)}
            {item.limited && <small>{t('有区域未处理', 'Some areas skipped')}</small>}</span>
        </button>)}
        {result.pages.length > pagesPerWindow && <Pagination offset={offset} total={result.pages.length} size={pagesPerWindow}
          onChange={(next) => { setOffset(next); setSelected(result.pages[next].page); }} countLabel={t('识别结果', 'recognition results')} />}
      </div>
      <div className="searchable-preview">
        <h3>{t('第 {page} 页', 'Page {page}', { page: number(entry.page) })}</h3>
        {entry.mixed && <p className="muted">{t('已识别 {count} 个扫描区域。', entry.regions === 1 ?
          'Recognized {count} scan area.' : 'Recognized {count} scan areas.', { count: number(entry.regions) })}</p>}
        {entry.limited && <p className="searchable-limit">{t('每页最多识别 12 个扫描区域，并检查 30,000 个原文字位置。部分区域可能无法读取。',
          'A page supports up to 12 scan areas and 30,000 existing text positions. Some areas may be unreadable.')}</p>}
        {(entry.review?.length ?? 0) > 1 && <label className="field ocr-region-choice">{t('核对扫描区域', 'Scan area to review')}
          <select disabled={busy} value={region.id} onChange={(event) => setAreas((current) => new Map(current).set(selected, Number(event.target.value)))}>
            {entry.review.map((item) => <option key={item.id} value={item.id}>{t('区域 {area}', 'Area {area}', { area: number(item.id + 1) })}</option>)}
          </select></label>}
        {region?.words?.length ? <>
          <RecognitionWords original={result.original} source={source} reader={reader} page={selected} region={region} edits={edits} update={update} busy={busy}
            cursor={cursors.get(cursorKey)} selectWord={(index) => setCursors((current) => new Map(current).set(cursorKey, index))}
            query={query} setQuery={setQuery} uncertain={uncertain} setUncertain={setUncertain} />
          <details className="ocr-full-text"><summary>{t('查看识别全文', 'Read the recognized text')}</summary><pre tabIndex={0}>{text}</pre></details>
        </> : text ? <>
          {entry.confidence < ocrLowConfidence && <p className="muted">{t('这页的识别结果建议核对。', 'Check the recognized text on this page.')}</p>}
          <pre tabIndex={0}>{text}</pre>
          {region && <small>{t('本次结果中的可编辑词数已达上限，或没有可用的词语位置。可继续下载识别结果。',
            'Word editing reached its limit or word locations are unavailable. The recognized PDF is available to download.')}</small>}
        </> : <p>{title(entry)}</p>}
        {entry.truncated && <small>{t('全文预览显示开头，完整识别内容会写入 PDF。', 'The text preview shows the beginning. The PDF contains the full recognized text.')}</small>}
      </div>
    </div>
  </section>;
}
