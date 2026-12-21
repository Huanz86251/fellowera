import { FailureMessage } from '../shared/FailureMessage.jsx';
import { convertFigure, epsFigure, figureCandidate, figureFileAccept, figureMime, figurePngPath, useFigurePng } from './figureMedia.js';
import { figureMediaCopy } from './figureMediaCopy.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Image, Upload } from 'lucide-react';
import { Button, Dialog, IconButton, Loader, Segmented, useBlobUrl } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { pagePng } from '../pdf/engine.js';
import { assetName, plainText, texEscape } from './authoring.js';
import { openCompiledPdf } from './compiledPdf.js';
import { figurePlan, figureReferences, figureSnippet, projectImages, renamedCaption, suggestedFigureKey } from './figures.js';
import { relativeProjectPath } from './projectPaths.js';

export function PdfFigurePreview({ file, browse, onReady }) {
  const { t, formatNumber } = useLanguage();
  const [documentInfo, setDocumentInfo] = useState(null);
  const [number, setNumber] = useState(1);
  const [image, setImage] = useState(null);
  const [failed, setFailed] = useState(false);
  const pdf = documentInfo?.file === file ? documentInfo : null;
  const pageNumber = pdf ? number : 1;
  const url = useBlobUrl(image?.file === file && image.number === pageNumber ? image.blob : null);
  useEffect(() => {
    const controller = new AbortController();
    const reader = openCompiledPdf(file, controller.signal);
    setNumber(1);
    setFailed(false);
    reader.info.then(({ total }) => {
      if (controller.signal.aborted) return;
      setDocumentInfo({ reader, file, total });
      onReady?.({ file, total });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); reader.close(); };
  }, [file, onReady]);
  useEffect(() => {
    if (!pdf) return;
    const controller = new AbortController();
    const canvas = document.createElement('canvas');
    const signal = controller.signal;
    setFailed(false);
    (async () => {
      const page = await pdf.reader.page(pageNumber);
      signal.throwIfAborted();
      const view = page.getViewport({ scale: 1 });
      const blob = await pagePng(page, canvas, Math.min(1, 640 / view.width, 400 / view.height), signal);
      if (!signal.aborted) setImage({ file, number: pageNumber, blob });
    })().catch(() => { if (!signal.aborted) setFailed(true); })
      .finally(() => { canvas.width = canvas.height = 0; });
    return () => controller.abort();
  }, [pdf, file, pageNumber]);
  const pageLabel = pdf && t('第 {page} 页，共 {total} 页', 'Page {page} of {total}', {
    page: formatNumber(pageNumber), total: formatNumber(pdf.total),
  });
  return <>
    {browse && pdf?.total > 1 && <div className="latex-attachment-pages">
      <IconButton icon={ChevronLeft} label={t('上一 PDF 页', 'Previous PDF page')} disabled={pageNumber <= 1} onClick={() => setNumber(pageNumber - 1)} />
      <span role="status">{pageLabel}</span>
      <IconButton icon={ChevronRight} label={t('下一 PDF 页', 'Next PDF page')} disabled={pageNumber >= pdf.total} onClick={() => setNumber(pageNumber + 1)} />
    </div>}
    {url ? <img src={url} alt={browse ? pageLabel : t('PDF 图片首页', 'First page of the PDF image')} />
      : failed ? <p className="latex-help" role="status">{t('无法打开文件', 'Could not open file')}</p>
        : <Loader />}
  </>;
}

export function FigureDialog({ project: supplied, prepare, file, existing, location, submit, dismiss, previewPreferences, rememberPreview }) {
  const { t, locale } = useLanguage();
  const copy = figureMediaCopy(locale);
  const previewId = useId();
  const [previewMode, setPreviewMode] = useState(previewPreferences?.mode === 'width' ? 'width' : 'fit');
  const [expanded, setExpanded] = useState(previewPreferences?.expanded === true);
  const scrollFrame = useRef(null);
  const [scrollState, setScrollState] = useState({ maximum: 0, percent: 0 });
  const project = useRef(supplied).current;
  const picker = useRef(null);
  const first = useRef(null);
  const images = useMemo(() => projectImages(project, { includeConvertible: true }), [project]);
  const [uploaded, setUploaded] = useState(file || null);
  const [chosen, setChosen] = useState(existing?.asset || images[0] || '');
  const initialName = file?.name || existing?.asset || images[0] || 'figure';
  const [caption, setCaption] = useState(existing?.caption || '');
  const [captionMode, setCaptionMode] = useState(existing?.captionMode || 'text');
  const [fitPage, setFitPage] = useState(existing ? existing.fitPage : true);
  const [key, setKey] = useState(existing ? existing.label : suggestedFigureKey(project, initialName));
  const [keyEdited, setKeyEdited] = useState(Boolean(existing?.label));
  const initialWidth = String(Number(((existing?.width || 0.8) * 100).toPrecision(12)));
  const [width, setWidth] = useState(initialWidth);
  const [addReference, setAddReference] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(!prepare);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!prepare) return;
    const controller = new AbortController();
    prepare(project.engine, controller.signal).then(() => { if (!controller.signal.aborted) setReady(true); })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [prepare, project.engine, attempt]);
  const uploadedAsset = uploaded ? assetName(uploaded.name, project, 'figures') : null;
  const original = uploadedAsset?.path || chosen;
  const converting = convertFigure(original);
  const eps = epsFigure(original);
  const asset = converting ? figurePngPath(original, project) : original;
  const effectiveKey = caption.trim() || existing?.label ? key.trim() : '';
  const number = Number(width);
  const fraction = existing && width === initialWidth ? existing.width : Number((number / 100).toFixed(6));
  const reference = addReference ? t('图', 'Figure') : '';
  const relative = asset ? relativeProjectPath(project.main, asset) : '';
  const uses = useMemo(() => figureReferences(project, existing), [project, existing]);
  const renamed = Boolean(existing?.label && existing.label !== effectiveKey);
  const input = useMemo(() => {
    if (uploaded) return uploaded;
    const data = project.files[chosen];
    return data instanceof Uint8Array ? new File([data], chosen, { type: figureMime(chosen) }) : null;
  }, [project, chosen, uploaded]);
  const conversion = useFigurePng(input);
  const blob = eps ? null : converting ? conversion?.png : input;
  const pdf = blob && /\.pdf$/i.test(blob.name);
  const url = useBlobUrl(pdf ? null : blob);
  function measureScroll() {
    const frame = scrollFrame.current;
    const maximum = frame ? Math.max(0, frame.scrollHeight - frame.clientHeight) : 0;
    const percent = maximum > 1 ? Math.round(frame.scrollTop / maximum * 100) : 0;
    setScrollState((previous) => previous.maximum === maximum && previous.percent === percent ? previous : { maximum, percent });
  }
  useEffect(() => { if (scrollFrame.current) scrollFrame.current.scrollTop = 0; }, [blob]);
  useEffect(() => {
    const frame = scrollFrame.current;
    if (!frame) return;
    const observer = new ResizeObserver(measureScroll);
    observer.observe(frame);
    const image = frame.querySelector('img');
    if (image) observer.observe(image);
    const request = requestAnimationFrame(measureScroll);
    return () => { observer.disconnect(); cancelAnimationFrame(request); };
  }, [blob, url, previewMode, expanded, width]);
  function changePreview(mode, enlarge) {
    setPreviewMode(mode); setExpanded(enlarge);
    rememberPreview?.({ mode, expanded: enlarge });
  }
  const previewCaption = captionMode === 'latex' ? renamedCaption(caption, existing?.label, effectiveKey) : caption;
  let source = '', previewError = '';
  try { source = figureSnippet(relative, previewCaption, effectiveKey, Number.isFinite(fraction) ? fraction : 0.8, addReference && effectiveKey ? reference : '', { captionMode, fitPage, placement: existing?.placement }); }
  catch (failure) { previewError = failure.message; }

  function changeCaptionMode(mode) {
    if (mode === captionMode) return;
    const value = mode === 'latex' ? texEscape(caption) : plainText(caption);
    if (value === null) { setError(t('请保留 LaTeX 模式以保留图注命令，或先将图注改成纯文本。', 'Keep LaTeX mode to preserve the caption commands, or replace the caption with plain text first.')); return; }
    setCaption(value); setCaptionMode(mode); setError('');
  }

  function chooseImage(next, upload = null) {
    setUploaded(upload); setChosen(next); setError('');
    if (!keyEdited && !existing?.label) setKey(suggestedFigureKey(project, upload?.name || next || 'figure'));
  }
  function receive(files) {
    const candidate = files[0];
    if (candidate && figureCandidate(candidate.name)) chooseImage('', candidate);
    else setError(copy.unavailable);
  }
  async function save(event) {
    event.preventDefault();
    if (!blob || !ready || saving) return;
    setSaving(true); setError('');
    try {
      const additions = uploaded ? { [original]: new Uint8Array(await uploaded.arrayBuffer()) } : {};
      if (converting) additions[asset] = new Uint8Array(await blob.arrayBuffer());
      const working = uploaded || converting ? { ...project, files: { ...project.files, ...additions } } : project;
      const change = figurePlan(working, { asset, caption, label: effectiveKey, width: fraction, reference, captionMode, fitPage }, location, existing);
      submit({ ...change, additions, project });
      dismiss();
    } catch (failure) {
      setError(failure.code === 'figure-reference-key-duplicate'
        ? t('此引用标签已被使用。请选择其他标签。', 'This reference key is already used. Choose a different key.')
        : failure.message);
    }
    finally { setSaving(false); }
  }

  return <Dialog wide title={existing ? t('编辑图片', 'Edit image') : t('插入图片', 'Insert image')} initialFocus={first} dismiss={dismiss}
    className="latex-writing-dialog latex-content-dialog latex-figure-dialog">
    <form className="latex-dialog-form latex-content-form" onSubmit={save}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={(event) => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); receive(event.dataTransfer.files); } }}
      onPaste={(event) => { if (event.clipboardData.files.length) { event.preventDefault(); event.stopPropagation(); receive(event.clipboardData.files); } }}>
      <div className="latex-content-fields">
        <div className="latex-asset-heading"><Image size={18} /><strong>{existing?.path || location?.path || project.main}</strong></div>
        <div className="latex-figure-choice">
          <label>{t('项目图片', 'Project image')}<select ref={first} value={uploaded ? '' : chosen} onChange={(event) => chooseImage(event.target.value)}>
            <option value="">{uploaded ? uploaded.name : t('选择项目里的图片', 'Choose an image in the project')}</option>
            {images.map((path) => <option value={path} key={path}>{path}{convertFigure(path) ? ' → PNG' : epsFigure(path) ? ' → PDF' : ''}</option>)}
          </select></label>
          <input className="sr-only" ref={picker} type="file" tabIndex={-1} accept={figureFileAccept} aria-label={t('上传图片文件', 'Upload image file')}
            onChange={(event) => { if (event.currentTarget.files.length) receive(event.currentTarget.files); event.currentTarget.value = ''; }} />
          <Button icon={Upload} onClick={() => picker.current?.click()}>{t('上传图片', 'Upload image')}</Button>
        </div>
        {eps && <p className="latex-help" role="status">{copy.eps}</p>}
        {converting && <p className="latex-help" role="status">{conversion?.failed ? copy.unavailable : <>
          {copy.convert} · <bdi>{asset}</bdi>{/\.(?:gif|tiff?|webp)$/iu.test(original) && <> · {copy.first}</>}
        </>}</p>}
        {converting && !conversion && <Loader />}
        {!input && <p className="latex-help">{t('从电脑拖入、粘贴图片，或选择已有项目图片。', 'Drop or paste an image, or choose an existing project image.')}</p>}
        {blob && <div className="latex-figure-preview-tools">
          <Segmented label={t('图片预览方式', 'Image preview mode')} items={[
            { id: 'fit', label: t('查看整图', 'Fit image') }, { id: 'width', label: t('按所选宽度', 'Chosen width') },
          ]} value={previewMode} onChange={(value) => changePreview(value, expanded)} />
          <Button aria-expanded={expanded} aria-controls={previewId} onClick={() => changePreview(previewMode, !expanded)}>
            {expanded ? t('收起预览', 'Compact preview') : t('展开预览', 'Expand preview')}</Button>
        </div>}
        {blob && <figure id={previewId} className="latex-figure-paper" data-preview-mode={previewMode} data-expanded={expanded} aria-label={t('图片预览', 'Image preview')}>
          <div className="latex-figure-preview-frame">
            {previewMode === 'width' && <p id={previewId + '-scroll'} className="latex-figure-scroll-hint">
              {scrollState.maximum > 1 ? t('滚动看整图', 'Scroll image') : t('整图已显示', 'Full image visible')}
              {scrollState.maximum > 1 && <span>{scrollState.percent}%</span>}
            </p>}
            <div className="latex-figure-image" ref={scrollFrame} onScroll={measureScroll} onLoadCapture={measureScroll}
              tabIndex={previewMode === 'width' ? 0 : undefined} aria-label={previewMode === 'width' ? t('图片预览区域', 'Image preview area') : undefined}
              aria-describedby={previewMode === 'width' ? previewId + '-scroll' : undefined}>
              <div className="latex-figure-asset" style={previewMode === 'width' ? { width: Math.max(10, Math.min(100, number || 80)) + '%' } : undefined}>
                {pdf ? <PdfFigurePreview file={blob} /> : <img src={url || undefined} alt={input.name} />}
              </div>
            </div>
          </div>
          {caption.trim() && <figcaption>{captionMode === 'text' ? caption : t('LaTeX 图注会在编译后排版。', 'The LaTeX caption is typeset when you compile.')}</figcaption>}
        </figure>}
        <div className="latex-figure-width">
          <label>{t('图片宽度（%）', 'Width (%)')}<input type="number" min="10" max="100" step="any" value={width} onChange={(event) => setWidth(event.target.value)} /></label>
          <input type="range" min="10" max="100" step="0.1" value={Math.max(10, Math.min(100, number || 80))}
            aria-label={t('调整图片宽度', 'Adjust image width')} onChange={(event) => setWidth(event.target.value)} />
          <div className="latex-figure-presets" role="group" aria-label={t('常用图片宽度', 'Common image widths')}>
            {[50, 75, 100].map((value) => <Button key={value} aria-pressed={number === value} onClick={() => setWidth(String(value))}>{value}%</Button>)}
          </div>
        </div>
        <label className="latex-checkbox"><input type="checkbox" checked={fitPage} onChange={(event) => setFitPage(event.target.checked)} />
          {t('保持比例并限制为页面高度的 75%', 'Keep the aspect ratio and limit height to 75% of the text page')}</label>
        <p className="latex-help">{t('最终大小、编号和浮动位置以编译后的文档为准。', 'Compile to see the final size, numbering and float placement.')}</p>
        <Segmented label={t('题注格式', 'Caption format')} items={[
          { id: 'text', label: t('纯文本', 'Plain text') }, { id: 'latex', label: 'LaTeX' },
        ]} value={captionMode} onChange={changeCaptionMode} />
        <label>{t('题注（可选）', 'Caption (optional)')}<textarea value={caption} rows={2} maxLength={1000} className={captionMode === 'latex' ? 'latex-column-code' : undefined}
          onChange={(event) => { setCaption(event.target.value); if (!event.target.value.trim()) setAddReference(false); setError(''); }} /></label>
        <label>{t('引用标签（可选）', 'Reference key (optional)')}<input value={key} maxLength={80} disabled={!caption.trim() && !existing?.label}
          onChange={(event) => { setKey(event.target.value); setKeyEdited(true); if (!event.target.value.trim()) setAddReference(false); setError(''); }} /></label>
        <p className="latex-help">{t('添加题注后，文档会为图片编号。引用标签用来在正文中引用该编号。', 'A caption lets the document number the figure. Use its key to refer to that number in the text.')}</p>
        {!existing && <label className="latex-checkbox"><input type="checkbox" checked={addReference} disabled={!caption.trim() || !effectiveKey}
          onChange={(event) => setAddReference(event.target.checked)} />{t('同时在此处插入正文引用', 'Insert a manuscript reference here')}</label>}
        {renamed && effectiveKey && uses.length > 0 && <section className="latex-figure-reference-plan" aria-label={t('引用更新', 'Reference updates')}>
          <p>{t('将同时更新 {count} 处正文引用。', '{count} manuscript references will be updated with this key.', { count: uses.length })}</p>
          <details><summary>{t('查看引用位置', 'Show reference locations')}</summary><ul>{uses.map(({ path, line, from }) => <li key={path + ':' + from}><code>{path}:{line}</code></li>)}</ul></details>
        </section>}
        {source && !eps && <details className="latex-figure-source"><summary>{t('查看生成的 LaTeX', 'Show generated LaTeX')}</summary><pre>{source}</pre></details>}
        {previewError && <p className="latex-help" role="status">{previewError}</p>}
        {!ready && (unavailable ? <div role="status"><p className="latex-help">{t('图片排版资源未能加载。恢复网络后可以重试，已填写的内容会保留。', 'Image typesetting resources could not load. Reconnect and retry; your entries are kept.')}</p>
          <Button onClick={() => { setUnavailable(false); setAttempt((value) => value + 1); }}>{t('重试图片工具', 'Retry image tools')}</Button></div>
          : <Loader>{t('正在准备图片排版…', 'Preparing image typesetting…')}</Loader>)}
        {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      </div>
      <div className="dialog-actions"><Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={saving || !blob || !ready}>{existing ? t('保存并重新编译', 'Save and recompile') : t('插入并编译', 'Insert and compile')}</Button></div>
    </form>
  </Dialog>;
}
