import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronLeft, ChevronRight, Layers, ShieldCheck } from 'lucide-react';
import { createWorkerClient } from '../data/client.js';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, IconButton, Loader, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { pagePng, startPdf } from './engine.js';
import { privacyLabels } from './privacy-labels.js';
import './privacy.css';

const baseCategories = [
  ['properties', ['文档属性与 XMP', 'Document properties and XMP'],
    ['包括标题、作者、文件标识、自定义属性和页面上的 XMP。', 'Includes title, author, file identifiers, custom properties, and page-level XMP.']],
  ['actions', ['脚本和自动动作', 'Scripts and automatic actions'],
    ['移除打开时执行的动作、后续动作和表单脚本。普通网页链接仍可点击。', 'Removes startup actions, chained actions, and form scripts. Regular web links stay clickable.']],
  ['attachments', ['内嵌和关联附件', 'Embedded and associated files'],
    ['包括文件内容、附件图标和通往内嵌文档的链接。', 'Includes file contents, attachment icons, and links into embedded documents.']],
  ['notes', ['审阅便签及回复', 'Review notes and replies'],
    ['移除便签、回复和标记中的审阅文字，保留高亮和其他页面标记。', 'Removes sticky notes, replies, and review text on highlights while keeping the visible marks.']],
  ['hiddenAnnotations', ['屏幕上隐藏的标记', 'Annotations hidden on screen'],
    ['包括设置为隐藏或仅在打印时显示的批注、印章和链接。表单字段单独保留。',
      'Includes notes, stamps, and links that are hidden or print-only. Form fields are kept.']],
  ['applicationData', ['编辑软件的私有数据', 'Private application data'],
    ['移除编辑软件保存在文档、页面和图形对象里的专用数据。', 'Removes private editor data stored with the document, pages, and form objects.']],
  ['thumbnails', ['缓存的页面缩略图', 'Stored page thumbnails'],
    ['清除文件中预先保存的页面小图。', 'Clears page thumbnails stored inside the file.']],
  ['xfa', ['内嵌表单模板', 'Embedded XFA form template'],
    ['移除 XFA 模板及其数据。只有 XFA 的字段会消失，请核对副本。', 'Removes the XFA template and its data, including XFA-only fields. Check the copy.']],
  ['tags', ['结构标签中的说明', 'Descriptions in structure tags'],
    ['清除结构标签里的替代文本和说明。页面中的文字仍单独保留。', 'Clears alternate text and descriptions from the structure tags. Page text stays separate.']],
  ['layers', ['隐藏图层与图层开关', 'Hidden layer content and layer controls'],
    ['以默认屏幕视图生成副本。隐藏图层内容和图层开关会移除，打印也会采用这个视图。',
      'Keeps the default on-screen view and removes hidden layer content and layer controls. The copy prints using this view.']],
];
const suggested = ['properties', 'thumbnails'];
const outputName = (name) => name.replace(/(?:\.reviewed)?\.pdf$/i, '') + '.reviewed.pdf';

export function PrivacyDialog({ mode, filename, page, pages, source, loadFile, close, report, encrypted, checkPrivacy }) {
  const { t, language, direction, formatNumber } = useLanguage();
  const copy = privacyLabels(language, t);
  const categories = [
    ...baseCategories.map(([key, title, description]) => [key, t(...title), t(...description)]),
    ['bookmarks', copy.bookmarks, copy.bookmarkHelp],
    ['links', copy.links, copy.linkHelp],
    ['forms', copy.forms, copy.formHelp],
  ];
  const metadataOnly = mode === 'privacy-metadata';
  const [finding, setFinding] = useState(null);
  const [input, setInput] = useState(null);
  const [selection, setSelection] = useState(new Set());
  const [output, setOutput] = useState(null);
  const [preview, setPreview] = useState(false);
  const [compare, setCompare] = useState('copy');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const request = useRef(null);
  const [previewFocus, focusPreview] = useFocusRequest();
  const [downloadFocus, focusDownload] = useFocusRequest();

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    if (encrypted || source.password) { setFinding({ status: 'encrypted' }); return () => controller.abort(); }
    (async () => {
      signal.throwIfAborted();
      const worker = createWorkerClient(new Worker(new URL('./privacy.worker.js', import.meta.url), { type: 'module' }));
      request.current = { worker, signal };
      signal.addEventListener('abort', () => worker.close(), { once: true });
      const file = await loadFile();
      signal.throwIfAborted();
      const scan = await worker.call('inspect', { file, ...(file !== source.file && { original: source.file }) });
      signal.throwIfAborted();
      setInput(file);
      setFinding(scan);
      if (scan.status === 'ready') {
        setSelection(new Set((metadataOnly ? ['properties'] : suggested).filter((key) => scan.rows[key].count)));
      }
    })().catch((issue) => { if (!signal.aborted) setError({ message: t('无法检查这份 PDF。', 'Could not check this PDF.'), detail: issue.message }); });
    return () => controller.abort();
  }, []);

  const listed = categories.filter(([key]) => (!metadataOnly || key === 'properties') && finding?.rows?.[key]?.count);
  const editable = finding?.status === 'ready';
  const activeFile = output && compare === 'copy' ? output.file : input;
  const previewLabel = output && compare === 'copy' ? t('清理副本', 'Reviewed copy') : t('原文件', 'Source PDF');
  const remainingCategories = output ? Object.values(output.rows).filter(({ count }) => count > 0).length : 0;

  function choose(next) {
    setSelection(next);
    setOutput(null);
    setError(null);
  }

  async function prepare() {
    if (!editable || busy || !selection.size) return;
    const { worker, signal } = request.current;
    setError(null);
    setBusy(true);
    try {
      const result = await worker.call('clean', { selected: [...selection] });
      signal.throwIfAborted();
      if (result.status !== 'ready') throw new Error('The protected PDF could not be rewritten.');
      setOutput({ rows: result.after, file: new Blob([result.bytes], { type: 'application/pdf' }) });
      setPreview(true);
      setCompare('copy');
      if (metadataOnly) focusDownload();
      else focusPreview();
    } catch (issue) {
      if (!signal.aborted) setError({
        message: issue.name === 'LayerCleanupError'
          ? t('无法核实这份 PDF 的图层清理结果。取消图层选项后，可以继续清理其他项目。',
            'The layer cleanup could not be verified. Clear the layer option to prepare the other selections.')
          : t('无法生成清理后的 PDF。', 'Could not prepare the reviewed PDF.'),
        detail: issue.message,
      });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function download() {
    if (!output || saving) return;
    const { signal } = request.current;
    const name = outputName(filename);
    setError(null);
    setSaving(true);
    try {
      const status = await saveCopy(name, output.file.size, () => output.file, signal);
      if (!signal.aborted) report(status === 'written' ? t('已保存核对后的 PDF 副本。', 'Saved the reviewed PDF copy.') :
        t('已请求下载 {name}。请查看浏览器的下载列表。', 'Download requested for {name}. Check your browser downloads.', { name }));
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') {
        setError({ message: t('无法保存清理后的 PDF。', 'Could not save the reviewed PDF.'), detail: issue.message });
      }
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return <Dialog title={metadataOnly ? t('移除 PDF 元数据', 'Remove PDF metadata') : t('检查 PDF 隐私', 'Check PDF privacy')} wide dir={direction}
    className={'privacy-dialog' + (preview ? ' with-preview' : '') + (metadataOnly ? ' privacy-metadata-dialog' : '')} dismiss={close}
    description={metadataOnly ? t('核对文档属性和 XMP，再生成一份独立的 PDF 副本。', 'Review the document properties and XMP, then prepare a separate PDF copy.') :
      t('检查页面背后的信息，选择清理项目，再下载一份经核对的副本。', 'Review information stored behind the pages, then download a checked copy.')}>
    {!finding && !error && <Loader>{t('正在本机检查 PDF…', 'Checking the PDF on this device…')}</Loader>}
    {finding?.status === 'encrypted' && <p role="status">{t('这份 PDF 有密码保护。请打开未加密的副本进行隐私检查。', 'Open an unencrypted copy to check this password-protected PDF.')}</p>}
    {finding?.status === 'signed' && <p role="status">{t('可以查看检查结果。带数字签名的 PDF 保持原样。', 'You can review the findings. The digitally signed PDF is kept intact.')}</p>}
    {finding?.rows && <>
      <div className="privacy-toolbar">
        <Button icon={Layers} aria-expanded={preview} onClick={() => {
          if (!preview) focusPreview();
          setPreview(!preview);
        }}>{preview ? t('收起页面预览', 'Hide page preview') : metadataOnly ? t('预览页面', 'Preview pages') : t('查看页面和图层', 'Preview pages and layers')}</Button>
        {!metadataOnly && finding.layers && <p className="privacy-layer-notice"><Layers size={17} aria-hidden="true" />
          {selection.has('layers')
            ? t('副本采用默认屏幕视图。可切回原文件查看默认隐藏的图层。', 'The copy uses the default on-screen view. Switch to the source to reveal its hidden layers.')
            : t('可在预览中逐个查看默认隐藏的图层。', 'Reveal initially hidden layers one at a time in the preview.')}</p>}
      </div>
      <div className="privacy-layout">
        {preview && activeFile && <PrivacyPreview file={activeFile} parentSignal={source.signal} page={page} pages={pages} label={previewLabel}
          focusRef={previewFocus} showLayers={!metadataOnly}
          switchView={output && <label className="field">{t('查看哪个文件', 'Preview file')}
            <select value={compare} onChange={(event) => setCompare(event.target.value)}>
              <option value="copy">{t('清理副本', 'Reviewed copy')}</option><option value="source">{t('原文件', 'Source PDF')}</option>
            </select></label>} />}
        <div className="privacy-inventory">
          <div className="privacy-heading">
            <strong>{t('发现的项目', 'Findings')}</strong>
            {!metadataOnly && editable && listed.length > 0 && <div className="privacy-controls">
              <Button disabled={busy || saving || selection.size === listed.length}
                onClick={() => choose(new Set(listed.map(([key]) => key)))}>{t('全选', 'Select all')}</Button>
              <Button disabled={busy || saving || selection.size === 0}
                onClick={() => choose(new Set())}>{t('取消选择', 'Clear selection')}</Button>
            </div>}
          </div>
          {!metadataOnly && <div className="privacy-coverage">
            <details open={!listed.length}>
              <summary>{copy.checked} · {formatNumber(categories.length)}</summary>
              <ul>{categories.map(([key, title]) => <li key={key}>
                {title} · {formatNumber((output?.rows ?? finding.rows)[key].count)}
              </li>)}</ul>
            </details>
            <p>{copy.visual}</p>
          </div>}
          {!listed.length && <p role="status">{metadataOnly ? t('未找到文档元数据。', 'No document metadata was found.') :
            t('已检查的类别中没有发现可清理的项目。', 'No removable items were found in the checked categories.')}</p>}
          {listed.length > 0 && <ul className="privacy-findings">
            {listed.map(([key, title, description]) => {
              const row = finding.rows[key];
              const remaining = output?.rows[key].count;
              return <li key={key} className="privacy-finding">
                <label className="privacy-choice">
                  {editable && <input type="checkbox" disabled={busy || saving} checked={selection.has(key)}
                    onChange={(event) => {
                      const next = new Set(selection);
                      if (event.target.checked) next.add(key); else next.delete(key);
                      choose(next);
                    }} />}
                  <span>{title}</span>
                  <bdo dir="ltr" className={'privacy-count' + (remaining === 0 ? ' cleared' : '')}>
                    {formatNumber(row.count)}{remaining !== undefined && remaining !== row.count && ' → ' + formatNumber(remaining)}
                  </bdo>
                </label>
                <p>{description}</p>
                {row.examples.length > 0 && (!metadataOnly || !output || compare === 'source') && <details>
                  <summary>{t('查看示例', 'See examples')}</summary>
                  <ul>{row.examples.map((value) => <li key={value} dir="auto">{value}</li>)}</ul>
                </details>}
              </li>;
            })}
          </ul>}
        </div>
      </div>
    </>}
    {error && <div><p className="error-text" role="alert">{error.message}</p>
      {error.detail && <DiagnosticDetails label={t('技术细节', 'Technical details')} message={error.detail} />}</div>}
    <div className="dialog-actions privacy-actions">
      {busy && <Loader>{t('正在重写并复查所选项目…', 'Rewriting the copy and checking your selections…')}</Loader>}
      {output && <div className="privacy-verified" role="status"><ShieldCheck size={17} aria-hidden="true" /><div>
        <p>{t('复查完成。选中的类别在副本中均为 0。', 'Checked the rewritten copy. All selected counts are zero.')}</p>
        {remainingCategories > 0 && <p>{t('其他类别仍有发现（{count} 个）。', 'Findings remain in other categories ({count}).',
          { count: formatNumber(remainingCategories) })}</p>}
      </div></div>}
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {metadataOnly && finding?.rows && checkPrivacy && <Button disabled={busy || saving} onClick={checkPrivacy}>
        {t('检查 PDF 隐私', 'Check PDF privacy')}</Button>}
      {editable && listed.length > 0 && (output ?
        <Button ref={downloadFocus} icon={ArrowDownToLine} variant="primary" disabled={saving} onClick={download}>
          {t('下载清理后的 PDF', 'Download reviewed PDF')}</Button> :
        <Button icon={ShieldCheck} variant="primary" disabled={busy || !selection.size} onClick={prepare}>
          {t('生成并核对副本', 'Prepare reviewed copy')}</Button>)}
    </div>
  </Dialog>;
}

function PrivacyPreview({ file, parentSignal, page, pages, label, focusRef, switchView, showLayers }) {
  const { t, formatNumber, direction } = useLanguage();
  const [current, setCurrent] = useState(page);
  const [layer, setLayer] = useState('');
  const [opened, setOpened] = useState(null);
  const [frame, setFrame] = useState(null);
  const [error, setError] = useState('');
  const reader = opened?.file === file ? opened.reader : null;
  const ready = frame?.reader === reader && frame?.page === current && frame.layer === layer ? frame : null;
  const url = useBlobUrl(ready?.picture);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([parentSignal, controller.signal]);
    const pdf = startPdf(file, signal);
    setLayer('');
    setError('');
    pdf.info.then(() => { if (!signal.aborted) setOpened({ file, reader: pdf }); })
      .catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => { controller.abort(); pdf.close(); };
  }, [file, parentSignal]);

  useEffect(() => {
    if (!reader) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([parentSignal, controller.signal]);
    const canvas = document.createElement('canvas');
    setError('');
    (async () => {
      const [source, config] = await Promise.all([reader.page(current), reader.optionalContent()]);
      signal.throwIfAborted();
      const groups = [...config].map(([id, info]) => ({ id: String(id), original: id, label: info.name, visible: info.visible }));
      const revealed = groups.find(({ id }) => id === layer);
      if (revealed) config.setVisibility(revealed.original, true, false);
      const view = source.getViewport({ scale: 1 });
      const picture = await pagePng(source, canvas, Math.min(2, 800 / view.width, 1200 / view.height),
        signal, undefined, 'display', config);
      if (!signal.aborted) setFrame({ reader, page: current, layer, groups, picture });
    })().catch((issue) => { if (!signal.aborted) setError(issue.message); })
      .finally(() => { canvas.width = 0; canvas.height = 0; });
    return () => controller.abort();
  }, [reader, current, layer, parentSignal]);

  const groups = frame?.reader === reader ? frame.groups : [];
  const hidden = groups.filter(({ visible }) => !visible);
  return <section className="privacy-preview" ref={focusRef} tabIndex={-1} aria-label={showLayers ?
    t('页面与图层预览', 'Page and layer preview') : t('页面预览', 'Page preview')}>
    <div className="privacy-preview-tools">
      {switchView}
      <div className="privacy-pager">
        <IconButton icon={direction === 'rtl' ? ChevronRight : ChevronLeft} label={t('上一页', 'Previous preview page')} disabled={current <= 1} onClick={() => setCurrent(current - 1)} />
        <span>{t('第 {page} / {total} 页', 'Page {page} of {total}', { page: formatNumber(current), total: formatNumber(pages) })}</span>
        <IconButton icon={direction === 'rtl' ? ChevronLeft : ChevronRight} label={t('下一页', 'Next preview page')} disabled={current >= pages} onClick={() => setCurrent(current + 1)} />
      </div>
    </div>
    {showLayers && groups.length > 0 && <details open={hidden.length > 0}>
      <summary>{t('含隐藏内容的图层（{count}）', 'Layers with hidden content ({count})', { count: formatNumber(hidden.length) })}</summary>
      {hidden.length > 0 && <label className="field">{t('在预览中显示隐藏图层', 'Reveal hidden layer in preview')}
        <select value={layer} onChange={(event) => setLayer(event.target.value)}>
          <option value="">{t('按文件的默认外观', 'Default appearance')}</option>
          {hidden.map(({ id, label }) => <option key={id} value={id}>{label || t('未命名图层', 'Unnamed layer')}</option>)}
        </select></label>}
    </details>}
    {url && <div className="privacy-page-image"><img src={url} alt={label + ' · ' + t('第 {page} 页', 'Page {page}', { page: formatNumber(current) })} /></div>}
    {!url && !error && <Loader>{t('正在绘制页面…', 'Rendering the page…')}</Loader>}
    {error && <div><p className="error-text" role="alert">{t('无法预览这一页。', 'Could not preview this page.')}</p>
      <DiagnosticDetails label={t('技术细节', 'Technical details')} message={error} /></div>}
  </section>;
}
