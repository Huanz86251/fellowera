import { isCompositionKey } from '../shared/keyboard.js';
import { useMemo, useState } from 'react';
import { ArrowDownToLine, BookOpen, Crop, ScanSearch } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDecimal } from '../shared/locale-number.js';
import { Button, Loader, Pagination, number, useFocusRequest } from '../shared/ui.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { pageSelection, pastePageRange } from './delivery.js';
import { containsPageBox, cropPageLimit, minimumCropSide, samePageBox } from './page-crop.js';
import { makePageCropWorker, scanPageMargins } from './page-crop-client.js';
import { boxFromTrimMargins, changeTrimMargin, pageTrimMargins, suggestCropBox } from './page-crop-plan.js';
import { millimeter } from './paper-size.js';
import { PageCropPreview } from './PageCropPreview.jsx';
import { runPdfTask } from './pdf-task-client.js';
import { usePdfCopyOperation } from './usePdfCopyOperation.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import './page-crop.css';

const windowSize = 8;
const comparisonLabels = { section: ['核对裁切页面', 'Review cropped pages'], copy: ['裁切后', 'Cropped'],
  divider: ['对照裁切前后', 'Compare original and cropped pages'] };
const edges = { top: ['上', 'Top'], right: ['右', 'Right'], bottom: ['下', 'Bottom'], left: ['左', 'Left'] };

function statusMessage(status, t) {
  if (status === 'too-large') return t('裁切工具支持最大 128 MiB 的 PDF。', 'The crop tool supports PDFs up to 128 MiB.');
  if (status === 'encrypted') return t('请使用未加密的 PDF 裁切页面。', 'Use an unencrypted PDF to crop pages.');
  if (status === 'signed') return t('裁切会改动已签署的 PDF。', 'Cropping would change the digitally signed PDF.');
  if (status === 'xfa') return t('此 PDF 使用 XFA 表单。请使用标准 PDF 表单。', 'This PDF uses XFA. Open a standard PDF form.');
  return t('未能生成裁切副本。', 'The cropped copy could not be prepared.');
}

function cropLabel(status, t) {
  if (status === 'manual') return t('手动设置', 'Manual');
  if (status === 'suggested') return t('已建议', 'Suggested');
  if (status === 'blank') return t('空白或仅含批注', 'Blank or annotations only');
  if (status === 'uncertain') return t('请核对', 'Review');
  if (status === 'crossing') return t('与表单、链接或批注相交', 'Crosses a form, link or annotation');
  return t('原尺寸', 'Original');
}

function trimEntry(row, result, draft, padding) {
  if (!row.frame) return { status: 'uncertain' };
  const box = draft?.keep ? row.frame : draft?.box ?? suggestCropBox(row, result, padding);
  const valid = containsPageBox(box, row.protectedArea);
  const changed = !samePageBox(row.frame, box);
  const status = !valid ? 'crossing' : draft?.keep ? 'original' : draft?.box ? 'manual' :
    result?.status === 'suggested' && !changed ? 'original' : result?.status ?? 'original';
  return { box, valid, changed, status };
}

function millimeters(points) { return Math.round(points / millimeter * 100) / 100; }

function MarginField({ label, value, commit }) {
  const { locale } = useLanguage();
  const [draft, setDraft] = useState(null);
  const shown = millimeters(value);
  function update(text) {
    const decimal = normalizeDecimal(text, locale);
    const amount = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(decimal) ? Number(decimal) : NaN;
    setDraft({ text, amount });
    if (Number.isFinite(amount)) commit(amount * millimeter);
  }
  function step(event) {
    const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
    if (!direction || isCompositionKey(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const current = Number.isFinite(draft?.amount) ? draft.amount : shown;
    update(String(Math.max(0, current + direction)));
  }
  return <label className="field">{label}<input type="text" inputMode="decimal" dir="ltr"
    role="spinbutton" aria-valuemin={0} aria-valuenow={shown}
    aria-invalid={Boolean(draft?.text && !Number.isFinite(draft.amount)) || undefined}
    value={draft?.text ?? shown} onBlur={() => setDraft(null)}
    onChange={(event) => update(event.target.value)} onKeyDown={step} /></label>;
}

export function PageCropDialog(props) {
  const [attempt, setAttempt] = useState(0);
  return <PageCropSource key={attempt} {...props} retry={() => setAttempt(attempt + 1)} />;
}

function PageCropSource({ source, loadFile, encrypted, revisionSource, retry, close, ...props }) {
  const { t } = useLanguage();
  // The crop input and its history cursor belong to the same dialog opening.
  const [reviewedSource] = useState(() => revisionSource);
  const { scan, original, error } = usePdfCopySource({ encrypted, source, loadFile, createWorker: makePageCropWorker, inspectOnly: true });
  if (scan?.status === 'ready' && original) return <PageCropWorkspace {...props} source={source} original={original}
    reviewedSource={reviewedSource} rows={scan.pages} close={close} />;
  return <>
    {error ? <p role="alert">{error}</p> : scan && scan.status !== 'ready' ? <p role="status">{statusMessage(scan.status, t)}</p> :
      <Loader>{t('正在读取页面…', 'Reading pages…')}</Loader>}
    <div className="dialog-actions">
      {error && <Button onClick={retry}>{t('重试读取', 'Retry inspection')}</Button>}
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
    </div>
  </>;
}

function PageCropWorkspace({ filename, source, original, reviewedSource, reader, page, rows, close, report, apply, onReadCopy }) {
  const { t } = useLanguage();
  const [sourceAttempt, setSourceAttempt] = useState(0);
  const { opened, sourceError, locked } = usePdfExtractionSource({ source,
    reader: original === source.file ? reader : undefined, loadFile: () => original, attempt: sourceAttempt });
  const [scope, setScope] = useState(rows.length <= cropPageLimit ? 'all' : 'current');
  const [range, setRange] = useState(String(page));
  const [active, setActive] = useState(page);
  const initialOffset = rows.length <= cropPageLimit ? Math.floor((page - 1) / windowSize) * windowSize : 0;
  const [offset, setOffset] = useState(initialOffset);
  const [padding, setPadding] = useState(4);
  const [results, setResults] = useState(new Map());
  const [drafts, setDrafts] = useState(new Map());
  const [progress, setProgress] = useState(null);
  const [notice, setNotice] = useState('');
  const [output, setOutput] = useState(null);
  const [ready, setReady] = useState(false);
  const [review, focusReview] = useFocusRequest();
  const [listFocus, focusList] = useFocusRequest();
  const { busy, error, setError, run, stop } = usePdfCopyOperation(source.signal);

  const selection = useMemo(() => pageSelection(scope === 'all' ? '1-' : scope === 'current' ? String(page) : range, rows.length, cropPageLimit),
    [scope, page, range, rows.length]);
  const paddingValid = typeof padding === 'number' && Number.isFinite(padding) && padding >= 0 && padding <= 50;
  const plan = useMemo(() => (selection ?? []).map((number) => {
    const row = rows[number - 1];
    return { ...row, ...trimEntry(row, results.get(number), drafts.get(number), (paddingValid ? padding : 0) * millimeter) };
  }), [selection, rows, results, drafts, padding, paddingValid]);
  const target = plan.find((item) => item.page === active) ?? plan[0];
  const changes = plan.filter((item) => item.changed && item.valid).map((item) => ({ page: item.page, box: item.box }));
  const crossing = plan.filter((item) => item.status === 'crossing');
  const outputName = filename.replace(/(?:\.cropped)?\.pdf$/i, '') + '.cropped.pdf';

  function clear() { setError(''); setNotice(''); }

  function change(edge, amount) {
    if (!target?.frame || !Number.isFinite(amount)) return;
    clear();
    const { page, frame, box } = target;
    setDrafts((current) => new Map(current).set(page, { box: changeTrimMargin(frame, box, edge, amount) }));
  }

  function setPageChoice(keep) {
    clear();
    setDrafts((current) => {
      const next = new Map(current);
      if (keep) next.set(target.page, { keep: true });
      else next.delete(target.page);
      return next;
    });
  }

  function suggest() {
    const pending = plan.filter((row) => row.frame && (!results.has(row.page) || results.get(row.page).status === 'uncertain'));
    const selected = pending.length ? pending : plan.filter((row) => row.frame);
    if (!opened || !selected.length) return;
    setNotice('');
    setProgress({ done: 0, total: selected.length });
    return run('suggest', async (signal) => {
      let done = 0;
      await scanPageMargins(opened, selected, signal, (number, result) => {
        signal.throwIfAborted();
        setResults((current) => new Map(current).set(number, result));
        setProgress({ done: ++done, total: selected.length });
      });
    });
  }

  function copyMargins() {
    if (!target?.changed || !target.valid) return;
    const margins = pageTrimMargins(target.frame, target.box);
    const next = new Map(drafts);
    let applied = 0;
    let skipped = 0;
    for (const row of plan) {
      if (row.page === target.page) continue;
      const box = row.frame && boxFromTrimMargins(row.frame, margins);
      if (!box || box.width < minimumCropSide || box.height < minimumCropSide || !containsPageBox(box, row.protectedArea)) { skipped++; continue; }
      next.set(row.page, { box });
      applied++;
    }
    setDrafts(next);
    setNotice(t('已复制边距到 {count} 页，{skipped} 页保留原设置。',
      'Copied margins to {count} pages. {skipped} pages kept their previous settings.',
      { count: applied, skipped }));
  }

  function prepare() {
    if (!changes.length || crossing.length || !opened || !paddingValid) return;
    setNotice('');
    return run('prepare', async (signal) => {
      const result = await runPdfTask(makePageCropWorker, 'Page crop preparation stopped.', 'crop', {
        file: original, ...(original !== source.file && { original: source.file }), changes,
      }, signal);
      if (result.status === 'annotation-crop') throw new Error(t('第 {page} 页的裁切会挡住批注。', 'The crop for page {page} would hide an annotation.', { page: result.page }));
      if (result.status !== 'ready') throw new Error(statusMessage(result.status, t));
      const change = result.updated.length === 1 ? changes.find(({ page }) => page === result.updated[0]) : undefined;
      const cropReview = change && reviewedSource && (original === source.file) === reviewedSource.original
        ? { cursor: reviewedSource.cursor, change } : undefined;
      setReady(false);
      setOutput({ file: new Blob([result.bytes], { type: 'application/pdf' }), count: result.updated.length,
        page: result.updated.includes(target?.page) ? target.page : result.updated[0], cropReview });
      focusReview();
    });
  }

  function download() {
    return run('saving', async (signal) => {
      await saveCopy(outputName, output.file.size, () => output.file, signal);
      report(t('已下载裁切后的 PDF。', 'Downloaded the cropped PDF.'));
    });
  }

  return <>
    {!output && <>
      <div className="trim-layout">
        <section className="trim-side" aria-label={t('裁切范围和建议', 'Crop settings and suggestions')}>
          <label className="field">{t('应用范围', 'Pages to crop')}
            <select ref={listFocus} value={scope} disabled={Boolean(busy)} onChange={(event) => {
              clear(); setScope(event.target.value);
              setOffset(event.target.value === 'all' ? Math.floor((active - 1) / windowSize) * windowSize : 0);
            }}>
              {rows.length <= cropPageLimit && <option value="all">{t('所有页面', 'All pages')}</option>}
              <option value="current">{t('当前页', 'Current page')}</option><option value="range">{t('指定页码', 'Page range')}</option>
            </select></label>
          {scope === 'range' && <label className="field">{t('页码范围', 'Crop page range')}
            <input value={range} onPaste={pastePageRange} placeholder="1–3, 7" disabled={Boolean(busy)}
              onChange={(event) => { clear(); setRange(event.target.value); setOffset(0); }} />
          </label>}
          {!selection && <p role="alert">{t('请输入有效的范围，最多 {croppagelimit} 页。', 'Enter a valid range of up to {croppagelimit} pages.', { croppagelimit: cropPageLimit })}</p>}
          <label className="field">{t('建议裁切保留边距（毫米）', 'Suggested padding (mm)')}
            <input type="number" min="0" max="50" step="any" value={padding} disabled={Boolean(busy)}
              onChange={(event) => { clear(); setPadding(event.target.value === '' ? '' : event.target.valueAsNumber); }} /></label>
          {!paddingValid && <p role="alert">{t('请输入 0 到 50 毫米。', 'Enter a padding from 0 to 50 mm.')}</p>}
          <Button icon={ScanSearch} onClick={suggest} disabled={!opened || !paddingValid || !plan.some((row) => row.frame) || Boolean(busy)}>
            {t('逐页建议裁切', 'Suggest crops')}</Button>
          {busy === 'suggest' && progress && <div className="trim-progress">
            <Loader value={progress.done} max={progress.total} progressLabel={t('裁切检查进度', 'Crop scan progress')}>
              {t('正在检查 {count} / {total} 页', 'Checking {count} / {total} pages', { count: progress.done, total: progress.total })}</Loader>
          </div>}
          <nav className="trim-page-list" aria-label={t('裁切检查列表', 'Crop review pages')}>
            {plan.slice(offset, offset + windowSize).map((item) => <button type="button" key={item.page} aria-pressed={target?.page === item.page}
              onClick={() => { clear(); setActive(item.page); }} disabled={busy === 'prepare'}>
              <strong>{t('第 {page} 页', 'Page {page}', { page: item.page })}</strong><span>{cropLabel(item.status, t)}</span>
            </button>)}
          </nav>
          {plan.length > windowSize && <Pagination offset={offset} total={plan.length} size={windowSize} onChange={setOffset} />}
        </section>
        <section className="trim-main" aria-label={t('裁切范围预览', 'Crop area preview')}>
          {sourceError && <><p role="alert">{sourceError}</p>
            <Button onClick={() => setSourceAttempt(sourceAttempt + 1)}>{t('重试预览', 'Retry preview')}</Button></>}
          {locked && <p role="status">{t('源文件限制了页面预览。', 'The source file restricts page preview.')}</p>}
          {target && !target.frame && <p role="status">{t('无法确认此页的边界或批注位置，保留原尺寸。', 'Page bounds or annotations could not be verified. Original crop kept.')}</p>}
          {target?.frame && !locked && !sourceError && <>
            <div className="trim-page-heading">
              <h3>{t('第 {page} 页', 'Page {page}', { page: target.page })}</h3>
              <span>{millimeters(target.box.width)} × {millimeters(target.box.height)} mm</span>
            </div>
            <div className="trim-preview-stage" style={{ '--trim-aspect': target.frame.width / target.frame.height }}>
              <PageCropPreview key={target.page} reader={opened} row={target} box={target.box} safety={target.valid}
                disabled={Boolean(busy)} change={change} signal={source.signal} />
            </div>
            <fieldset className="trim-margins" key={`margins-${target.page}`} disabled={Boolean(busy)}>
              <legend>{t('裁去的边距（毫米）', 'Trim margins (mm)')}</legend>
              {Object.keys(edges).map((edge) => <MarginField key={edge} label={t(...edges[edge])}
                value={pageTrimMargins(target.frame, target.box)[edge]} commit={(amount) => change(edge, amount)} />)}
            </fieldset>
            <div className="trim-page-actions">
              <Button disabled={Boolean(busy) || !target.changed && !results.get(target.page)?.box} onClick={() => setPageChoice(true)}>
                {t('保留此页原样', 'Keep original page')}</Button>
              {drafts.has(target.page) && results.get(target.page)?.box && <Button disabled={Boolean(busy)} onClick={() => setPageChoice(false)}>
                {t('恢复此页建议', 'Use this page’s suggestion')}</Button>}
              {plan.length > 1 && <Button disabled={Boolean(busy) || !target.changed || !target.valid} onClick={copyMargins}>
                {t('复制边距到所选页', 'Copy margins to selected pages')}</Button>}
            </div>
          </>}
        </section>
      </div>
      {crossing.length > 0 && <p role="alert" className="error-text">{t('{count} 页的裁切会挡住表单、链接或批注，请调整边距。',
        '{count} crops would hide a form, link or annotation. Adjust the margins.',
        { count: crossing.length }, '{count} crop would hide a form, link or annotation. Adjust the margins.')}</p>}
      {notice && <p role="status">{notice}</p>}
      <p className="muted">
        <bdi>{t('将裁切 {count} 页。', '{count} pages to crop.', { count: changes.length }, '{count} page to crop.')}</bdi>{' '}
        {t('裁切只改变页面显示范围，原有内容仍保存在 PDF 中。',
          'Cropping changes the visible page area. Original content stays in the PDF.')}
      </p>
    </>}
    {output && <>
      <p role="status">{t('已裁切 {count} 页 · 同比例预览',
        '{count} cropped pages · Same scale preview',
        { count: output.count }, '{count} cropped page · Same scale preview')}</p>
      <DeliveryComparison original={original} copy={output.file} reader={opened} signal={source.signal} initialPage={output.page}
        pages={rows.length} ready={setReady} labels={comparisonLabels} focusRef={review} sideBySide />
    </>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {busy === 'prepare' && <Loader>{t('正在本机裁切页面…', 'Cropping pages locally…')}</Loader>}
    <div className="dialog-actions trim-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {['suggest', 'prepare'].includes(busy) ? <Button onClick={stop}>{t('停止', 'Stop')}</Button> : output ? <>
        <Button disabled={Boolean(busy)} onClick={() => { setOutput(null); setReady(false); clear(); focusList(); }}>{t('调整裁切', 'Change crops')}</Button>
        {!apply && onReadCopy && <Button icon={BookOpen} disabled={!ready || Boolean(busy)} onClick={() => run('opening',
          () => onReadCopy(new File([output.file], outputName, { type: 'application/pdf' }), false, output.page))}>
          {t('打开裁切后的 PDF', 'Open cropped PDF')}</Button>}
        <Button icon={ArrowDownToLine} variant={apply ? undefined : 'primary'} disabled={!ready || Boolean(busy)} onClick={download}>
          {t('下载裁切后的 PDF', 'Download cropped PDF')}</Button>
        {apply && <Button variant="primary" disabled={!ready || Boolean(busy)} onClick={() => run('applying',
          (signal) => apply(output.file, original.size, output.count, output.page, signal, setError, output.cropReview))}>
          {t('在编辑器中应用', 'Apply in editor')}</Button>}
      </> : <Button icon={Crop} variant="primary" disabled={!opened || !paddingValid || !changes.length || Boolean(busy || crossing.length)} onClick={prepare}>
        {t('预览裁切结果', 'Preview cropped pages')}</Button>}
    </div>
  </>;
}
