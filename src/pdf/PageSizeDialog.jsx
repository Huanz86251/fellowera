import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useMemo, useState } from 'react';
import { ArrowDownToLine, BookOpen, Scan } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDecimal } from '../shared/locale-number.js';
import { Button, DiagnosticDetails, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { pageSelection, pastePageRange } from './delivery.js';
import { pageSizeLimit, defaultPageSize, pageSizePlacement, paperUnits, parsePageSize } from './page-size-plan.js';
import { standardPaper } from './paper-size.js';
import { runPdfTask } from './pdf-task-client.js';
import { pageSizeTitle } from './tool-catalog.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import { usePdfCopyOperation } from './usePdfCopyOperation.js';
import './page-size.css';

const windowSize = 8;
const createWorker = () => new Worker(new URL('./page-size.worker.js', import.meta.url), { type: 'module' });
const comparisonLabels = { section: ['核对调整后的纸张', 'Review resized pages'], copy: ['调整后', 'Resized'],
  divider: ['对照调整前后', 'Compare original and resized pages'] };

function protectionMessage(status, t) {
  if (status === 'too-large') return t('该工具支持最大 128 MiB 的 PDF。', 'This tool supports PDFs up to 128 MiB.');
  if (status === 'encrypted') return t('请使用未加密的 PDF 调整纸张尺寸。', 'Use an unencrypted PDF to change paper sizes.');
  if (status === 'signed') return t('此 PDF 含数字签名。调整页面会改动已签署的内容。', 'This PDF has a digital signature. Resizing would change the signed document.');
  if (status === 'xfa') return t('此 PDF 使用 XFA 表单。请使用标准 PDF 表单。', 'This PDF uses an XFA form. Open a standard PDF form.');
  if (status === 'same') return t('所选页面已经是这个尺寸。', 'The selected pages already match this size.');
  return t('未能生成调整后的 PDF。', 'The resized PDF could not be prepared.');
}

function issueMessage(issue, t) {
  if (issue === 'annotation-crop') return t('批注跨出原裁切边界', 'Annotation extends beyond the original crop');
  if (issue === 'interactive-controls') return t('含有特殊媒体或测量区域', 'Contains specialized media or measurement regions');
  if (issue === 'page-geometry') return t('页面边界无法读取', 'Page bounds could not be read');
  return t('批注位置无法安全调整', 'Annotation positions could not be adjusted safely');
}

function PaperDimensions({ width, height, unit }) {
  const { formatNumber } = useLanguage();
  const format = (value) => formatNumber(Math.round(value / paperUnits[unit] * 100) / 100);
  return <bdi dir="ltr"><bdi>{format(width)}</bdi> × <bdi>{format(height)}</bdi> {unit}</bdi>;
}

function PaperMeasure({ label, value, change }) {
  const { locale } = useLanguage();
  const [draft, setDraft] = useState(null);
  const format = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 7 }).format, [locale]);
  const finite = Number.isFinite(value);
  function update(text) {
    setDraft(text);
    const normalized = normalizeDecimal(text, locale);
    change(normalized === '' ? '' :
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(normalized) ? Number(normalized) : NaN);
  }
  function step(event) {
    const delta = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
    if (!delta || isCompositionKey(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    update(format(Math.max(0, (finite ? value : 0) + delta)));
  }
  return <label className="field">{label}
    <input type="text" role="spinbutton" inputMode="decimal" dir="ltr" maxLength={40}
      aria-valuemin={0} aria-valuenow={finite ? value : undefined}
      aria-invalid={value !== '' && (!finite || value < 0) || undefined}
      value={draft ?? (finite ? format(value) : '')} onChange={(event) => update(event.target.value)}
      onBlur={() => { if (finite || value === '') setDraft(null); }} onKeyDown={step} />
  </label>;
}

export function PageSizeDialog(props) {
  const { t, direction } = useLanguage();
  const [attempt, setAttempt] = useState(0);
  return <Dialog wide className="page-size-dialog" title={t(...pageSizeTitle)} dismiss={props.close} dir={direction}>
    <p className="delivery-filename"><bdi>{props.filename}</bdi></p>
    <PageSizeWorkspace key={attempt} {...props} retry={() => setAttempt(attempt + 1)} />
  </Dialog>;
}

function PageSizeWorkspace({ filename, source, reader, loadFile, encrypted, page, close, report, retry, apply, onReadCopy }) {
  const { t, formatNumber } = useLanguage();
  const [inspection, setInspection] = useState(null);
  const { scan, original, error: sourceError } = usePdfCopySource({ encrypted, source, loadFile, createWorker,
    onProgress: setInspection, inspectOnly: true });
  const [scope, setScope] = useState('all');
  const [range, setRange] = useState(String(page));
  const [layout, setLayout] = useState(defaultPageSize);
  const [skip, setSkip] = useState(false);
  const [offset, setOffset] = useState(0);
  const [active, setActive] = useState(page);
  const [output, setOutput] = useState(null);
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState(null);
  const [diagnostic, setDiagnostic] = useState('');
  const [previewFocus, focusPreview] = useFocusRequest();
  const [paperField, focusPaper] = useFocusRequest();
  const { busy, error, setError, run: operate, stop } = usePdfCopyOperation(source.signal);
  const total = scan?.pages?.length ?? 0;
  const scopeValue = scope === 'all' && total > pageSizeLimit ? 'current' : scope;
  const selection = useMemo(() => total && pageSelection(scopeValue === 'all' ? '1-' : scopeValue === 'current' ? String(page) : range, total, pageSizeLimit),
    [total, scopeValue, page, range]);
  const options = useMemo(() => parsePageSize(layout), [layout]);
  const rows = useMemo(() => (selection || []).map((number) => {
    const entry = scan.pages[number - 1];
    const placement = options && entry.width ? pageSizePlacement(entry, options) : null;
    return { ...entry, placement, blocked: entry.issue && (!placement || placement.changed) };
  }), [scan, selection, options]);
  const blocked = rows.filter((row) => row.blocked);
  const changes = rows.filter(({ blocked, placement }) => !blocked && placement?.changed).map((row) => row.page);
  const eligiblePage = changes.includes(active) ? active : changes[0];
  const outputName = filename.replace(/(?:\.resized)?\.pdf$/i, '') + '.resized.pdf';

  function invalidate() { setOutput(null); setReady(false); setError(''); setDiagnostic(''); }
  function change(key, value) { invalidate(); setLayout((previous) => ({ ...previous, [key]: value })); }
  function changeUnit(unit) {
    if (unit === layout.unit) return;
    invalidate();
    setLayout((current) => {
      const ratio = paperUnits[current.unit] / paperUnits[unit];
      const converted = Object.fromEntries(['width', 'height', 'margin'].map((key) => [key,
        current[key] === '' ? '' : Math.round(current[key] * ratio * 1e7) / 1e7]));
      return { ...current, ...converted, unit };
    });
  }
  function changeScope(next) { invalidate(); setScope(next); setOffset(0); }

  function prepare() {
    if (!changes.length || blocked.length && !skip) return;
    return operate('prepare', async (signal) => {
      setProgress(null);
      setDiagnostic('');
      const result = await runPdfTask(createWorker, 'Paper size adjustment stopped.', 'resize', {
        file: original, ...(original !== source.file && { original: source.file }), pages: changes, layout,
      }, signal, setProgress).catch((issue) => {
        if (signal.aborted) throw issue;
        setDiagnostic(issue.message);
        throw new Error(protectionMessage('failed', t));
      });
      if (result.status === 'page-issue') throw new Error(t('第 {page} 页 · {issue}', 'Page {page} · {issue}', {
        page: formatNumber(result.page), issue: issueMessage(result.issue, t),
      }));
      if (result.status !== 'ready') throw new Error(protectionMessage(result.status, t));
      setReady(false);
      setOutput({ file: new Blob([result.bytes], { type: 'application/pdf' }), page: eligiblePage, count: result.changed.length });
      focusPreview();
    });
  }
  function download() {
    return operate('saving', async (signal) => {
      await saveCopy(outputName, output.file.size, () => output.file, signal);
      report(t('已下载调整后的 PDF。', 'Downloaded the resized PDF.'));
    });
  }
  return <>
    {!scan && !sourceError && <Loader value={inspection?.done} max={inspection?.total}>
      {t('正在读取每页尺寸…', 'Reading page sizes…')}</Loader>}
    {sourceError && <><p className="error-text" role="alert">{t('无法读取 PDF 页面尺寸。', 'The PDF page sizes could not be read.')}</p>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={sourceError} />
      <Button onClick={retry}>{t('重试读取', 'Retry inspection')}</Button></>}
    {scan && scan.status !== 'ready' && <p role="status">{protectionMessage(scan.status, t)}</p>}
    {scan?.status === 'ready' && !output && <div className="page-size-workspace">
      <fieldset className="page-size-settings" disabled={Boolean(busy)}>
        <legend>{t('设置新纸张', 'New paper')}</legend>
        <label className="field">{t('应用范围', 'Pages to resize')}
          <select value={scopeValue} onChange={(event) => changeScope(event.target.value)}>
            {total <= pageSizeLimit && <option value="all">{t('所有页面', 'All pages')}</option>}
            <option value="current">{t('当前页', 'Current page')}</option><option value="range">{t('指定页码', 'Page range')}</option>
          </select></label>
        {scopeValue === 'range' && <label className="field">{t('页码范围', 'Page range')}
          <input dir="ltr" value={range} onPaste={pastePageRange}
            placeholder={`${formatNumber(1)}–${formatNumber(3)}, ${formatNumber(7)}`}
            onChange={(event) => { invalidate(); setRange(event.target.value); setOffset(0); }} />
        </label>}
        <label className="field">{t('纸张大小', 'Paper size')}
          <select ref={paperField} value={layout.paper} onChange={(event) => change('paper', event.target.value)}>
            {Object.keys(standardPaper).map((format) => <option key={format} value={format}>{format.toUpperCase()}</option>)}
            <option value="custom">{t('自定尺寸', 'Custom size')}</option>
          </select></label>
        <label className="field">{t('方向', 'Orientation')}
          <select value={layout.orientation} onChange={(event) => change('orientation', event.target.value)}>
            <option value="portrait">{t('纵向', 'Portrait')}</option><option value="landscape">{t('横向', 'Landscape')}</option>
            <option value="auto">{t('跟随每页', 'Match each page')}</option>
          </select></label>
        <label className="field">{t('单位', 'Units')}<select value={layout.unit} onChange={(event) => changeUnit(event.target.value)}>
          <option value="mm">{t('毫米', 'Millimeters')}</option><option value="in">{t('英寸', 'Inches')}</option>
        </select></label>
        {layout.paper === 'custom' && ['width', 'height'].map((key) => <PaperMeasure key={layout.unit + key}
          label={key === 'width' ? t('纸张宽度', 'Paper width') : t('纸张高度', 'Paper height')}
          value={layout[key]} change={(value) => change(key, value)} />)}
        <PaperMeasure key={layout.unit} label={t('四边页边距', 'Margin on each side')} value={layout.margin}
          change={(value) => change('margin', value)} />
        <label className="field page-size-fit">{t('内容缩放', 'Content scale')}
          <select value={layout.fit} onChange={(event) => change('fit', event.target.value)}>
            <option value="fit">{t('适合纸张', 'Fit to paper')}</option><option value="shrink">{t('只缩小超出的页面', 'Shrink oversized pages only')}</option>
          </select></label>
      </fieldset>
      <section className="page-size-plan" aria-label={t('页面尺寸核对', 'Page size plan')}>
        <h3>{t('核对页面', 'Review pages')}</h3>
        <p>{t('调整时以每页的可见区域为准。', 'The visible area of each page is fitted to the new paper.')}</p>
        {!selection && <p role="alert">{t('请输入有效的页码范围（最多 {limit} 页）。', 'Enter a valid range of up to {limit} pages.',
          { limit: formatNumber(pageSizeLimit) })}</p>}
        {!options && <p role="alert">{t('请检查纸张宽高和页边距，确保中间有空间。', 'Check the paper dimensions and leave room between the margins.')}</p>}
        {selection && options && <p role="status">{t('将调整 {count} 页', changes.length === 1 ? '{count} page to resize' : '{count} pages to resize',
          { count: formatNumber(changes.length) })}</p>}
        {rows.length > 0 && <div className="page-size-columns" aria-hidden="true">
          <span>{t('页面', 'Page')}</span><span>{t('原尺寸', 'Original size')}</span><span>{t('新尺寸', 'New size')}</span>
        </div>}
        <ul>{rows.slice(offset, offset + windowSize).map((row) => <li key={row.page}>
          <button className="page-size-row" type="button" aria-pressed={active === row.page} disabled={Boolean(busy)} onClick={() => setActive(row.page)}>
            <strong>{t('第 {page} 页', 'Page {page}', { page: formatNumber(row.page) })}</strong>
            <span>{row.width && <><span className="sr-only">{t('原尺寸', 'Original size')}{' '}</span>
              <PaperDimensions width={row.width} height={row.height} unit={layout.unit} /></>}</span>
            <span>{row.blocked ? issueMessage(row.issue, t) : row.placement?.changed ?
              <><span className="sr-only">{t('新尺寸', 'New size')}{' '}</span>
                <PaperDimensions width={row.placement.paperWidth} height={row.placement.paperHeight} unit={layout.unit} /></> :
              t('保留原尺寸', 'Keep original size')}</span>
          </button>
        </li>)}</ul>
        {rows.length > windowSize && <Pagination offset={offset} total={rows.length} size={windowSize} onChange={setOffset} />}
        {blocked.length > 0 && <label className="check-label">
          <input type="checkbox" checked={skip} disabled={Boolean(busy)} onChange={(event) => { invalidate(); setSkip(event.target.checked); }} />
          {t('保留这 {count} 页原样', blocked.length === 1 ? 'Keep {count} blocked page unchanged' : 'Keep {count} blocked pages unchanged',
            { count: formatNumber(blocked.length) })}</label>}
      </section>
    </div>}
    {output && <>
      <p role="status">{t('已调整 {count} 页 · 同比例预览', output.count === 1 ? '{count} resized page · Same scale preview' : '{count} resized pages · Same scale preview',
        { count: formatNumber(output.count) })}</p>
      <DeliveryComparison original={original} copy={output.file} reader={original === source.file ? reader : undefined}
        signal={source.signal} initialPage={output.page} pages={total} ready={setReady} labels={comparisonLabels} focusRef={previewFocus} sideBySide />
    </>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    {error && diagnostic && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={diagnostic} />}
    {busy === 'prepare' && <Loader value={progress?.done} max={progress?.total} phase={progress?.phase}
      progressLabel={progress?.phase === 'pages' ? t('调整页面尺寸', 'Resizing pages') : undefined}>
      {progress?.phase === 'write' ? t('正在写入调整后的 PDF…', 'Writing the resized PDF…') :
        t('正在本机调整 PDF 页面…', 'Resizing PDF pages locally…')}</Loader>}
    {busy === 'saving' && <Loader>{t('正在将 PDF 保存到文件…', 'Saving PDF to a file…')}</Loader>}
    {busy === 'opening' && <Loader>{t('正在打开调整后的 PDF…', 'Opening the resized PDF…')}</Loader>}
    {busy === 'applying' && <Loader>{t('正在应用更改…', 'Applying changes…')}</Loader>}
    <div className="dialog-actions page-size-actions">
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {busy === 'prepare' ? <Button onClick={stop}>{t('停止调整', 'Stop preparing')}</Button> :
        scan?.status === 'ready' && (output ? <>
          <Button onClick={() => { invalidate(); focusPaper(); }} disabled={Boolean(busy)}>{t('修改设置', 'Change settings')}</Button>
          {!apply && onReadCopy && <Button icon={BookOpen} disabled={!ready || Boolean(busy)} onClick={() => operate('opening',
            () => onReadCopy(new File([output.file], outputName, { type: 'application/pdf' }), false, output.page))}>
            {t('打开调整后的 PDF', 'Open resized PDF')}</Button>}
          <Button icon={ArrowDownToLine} variant={apply ? undefined : 'primary'} disabled={!ready || Boolean(busy)} onClick={download}>
            {t('下载调整后的 PDF', 'Download resized PDF')}</Button>
          {apply && <Button variant="primary" disabled={!ready || Boolean(busy)} onClick={() => operate('applying',
            (signal) => apply(output.file, original.size, output.count, output.page, signal, setError))}>
            {t('在编辑器中应用', 'Apply in editor')}</Button>}
        </> : <Button icon={Scan} variant="primary" disabled={!changes.length || blocked.length > 0 && !skip || Boolean(busy)} onClick={prepare}>
          {t('预览调整结果', 'Preview resized pages')}</Button>)}
    </div>
  </>;
}
