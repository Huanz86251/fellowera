import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, FileText, GripVertical, ImagePlus, Images, RotateCcw, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Empty, IconButton, number, sizeLabel, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { saveCopy } from '../shared/io.js';
import { isPhotoPdfInput, isTiff, photoPdfInputAccept, readTiff } from './tiff-input.js';
import { pdfCopyMessages } from './pdf-copy-messages.js';
import { neutralPhotoSettings } from './edit/photo-settings.js';
import { photoInputBytes } from './edit/photo-input.js';
import { readPhotoThumbnail } from './edit/photo-processor.js';
import { primeGeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { defaultPhotoLayout, photoPdfLimits, photoPdfName } from './photo-pdf-layout.js';
import { createPhotoPdf } from './photo-pdf-client.js';
import { PhotoPdfPreview } from './PhotoPdfPreview.jsx';
import { PhotoPageOptions } from './PhotoPageOptions.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { PhotoSourceReview, PhotoSourceTask, stalePhotoBreaks } from './PhotoSourceReview.jsx';
import { photoPdfTitle } from './tool-catalog.js';
import './photo-pdf.css';

const formats = 'PNG · JPG · WebP · AVIF · TIFF';

function PhotoRow({ row, index, total, selected, inspecting, busy, splitStale, choose, move, remove, retry, drag }) {
  const { t, locale } = useLanguage(), url = useBlobUrl(row.preview?.blob);
  return <li className={'photo-pdf-row' + (selected ? ' selected' : '')} data-photo-id={row.id} draggable={!busy}
    onDragStart={(event) => { if (busy) return; event.dataTransfer.setData('application/x-strata-photo', String(row.id)); drag.current = row.id; event.dataTransfer.effectAllowed = 'move'; }}
    onDragEnd={() => { drag.current = null; }} onDragOver={(event) => { if (!busy && drag.current != null) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
    onDrop={(event) => { if (!busy && drag.current != null) { event.preventDefault(); event.stopPropagation(); move(drag.current, index); drag.current = null; } }}>
    <GripVertical size={17} aria-hidden="true" className="photo-pdf-grip" />
    <button className="photo-pdf-select" type="button" disabled={busy} aria-pressed={selected} aria-label={t('查看照片 {value}', 'View photo {value}', { value: row.file.name })} onClick={choose}>
      <span className="photo-pdf-thumb">{url ? <img draggable={false} alt="" src={url} /> : <Images size={22} />}</span>
      <span><strong dir="auto">{index + 1}. {row.file.name}</strong><small>{sizeLabel(row.file.size, locale)} · {row.error ? t('需要重试', 'Retry needed') :
        inspecting ? t('正在读取', 'Reading') : splitStale ? t('分页待复查', 'Review breaks') : row.split ?
          t('{count} 页', '{count} pages', { count: row.split.cuts.length + 1 }) : row.preview ? t('已就绪', 'Ready') : t('等待读取', 'Waiting')}</small></span>
    </button>
    <div className="photo-pdf-order">
      {row.error && <IconButton icon={RotateCcw} label={t('重试照片 {value}', 'Retry photo {value}', { value: row.file.name })} disabled={busy} onClick={retry} />}
      <IconButton icon={ArrowUp} label={t('上移照片 {value}', 'Move up photo {value}', { value: row.file.name })} disabled={busy || index === 0} onClick={() => move(row.id, index - 1)} />
      <IconButton icon={ArrowDown} label={t('下移照片 {value}', 'Move down photo {value}', { value: row.file.name })} disabled={busy || index === total - 1} onClick={() => move(row.id, index + 1)} />
      <IconButton icon={X} label={t('移除照片 {value}', 'Remove photo {value}', { value: row.file.name })} disabled={busy} onClick={remove} />
    </div>
  </li>;
}

export function PhotoPdfDialog({ initialFiles = [], active = true, close, open }) {
  const { t, locale } = useLanguage();
  const [rows, setRows] = useState([]), [selected, setSelected] = useState(null), [task, setTask] = useState(null);
  const [layout, setLayout] = useState(defaultPhotoLayout), [name, setName] = useState(t('照片', 'Photos'));
  const [recognize, setRecognize] = useState(false), [ocrLanguage, setOcrLanguage] = useState(() => defaultOcrLanguage(locale));
  const [result, setResult] = useState(null), [showResult, setShowResult] = useState(false), [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [inspecting, setInspecting] = useState(null);
  const counter = useRef(0), currentRows = useRef(rows), input = useRef(null), drag = useRef(null), operation = useRef(null);
  const imported = useRef(false);
  const previewUrls = useRef(new Set());
  const [lifetime] = useState(() => new AbortController());
  const [createdRef, focusCreated] = useFocusRequest();
  currentRows.current = rows;
  const current = rows.find((row) => row.id === selected) ?? rows[0];
  const reviewing = rows.find((row) => row.id === task?.id);
  const pending = rows.find((row) => !row.preview && !row.error);
  const stale = new Set(rows.filter((row) => stalePhotoBreaks(row, layout)).map((row) => row.id));
  const pageCount = rows.reduce((sum, row) => sum + 1 + (row.split?.cuts.length ?? 0), 0);
  const tooManyPages = pageCount > photoPdfLimits.pages;
  const canCreate = rows.length && !stale.size && !tooManyPages && rows.every((row) => row.preview && !row.error);
  const ocr = recognize ? ocrLanguage : null;
  const recipe = JSON.stringify({ photos: rows.map(({ id, settings, split }) => ({ id, settings, split })), layout, name, ocr });
  const outdated = result && result.recipe !== recipe;
  useEffect(() => () => {
    lifetime.abort(); operation.current?.abort();
    for (const url of previewUrls.current) URL.revokeObjectURL(url);
    previewUrls.current.clear();
  }, [lifetime]);
  const resultUrl = result?.previewUrl;
  useEffect(() => () => {
    if (previewUrls.current.delete(resultUrl)) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);
  useEffect(() => { if (!imported.current) { imported.current = true; add(initialFiles); } }, []);
  useEffect(() => {
    if (!pending || busy || task || !active) { setInspecting(null); return; }
    const control = new AbortController();
    setInspecting(pending.id);
    readPhotoThumbnail(pending.file, pending.settings, control.signal).then((preview) => {
      if (!control.signal.aborted) setRows((all) => all.map((row) => row.id === pending.id ? { ...row, preview, error: '' } : row));
    }).catch((issue) => {
      if (!control.signal.aborted && issue.name !== 'AbortError') {
        setRows((all) => all.map((row) => row.id === pending.id ? { ...row, error: issue.message } : row));
      }
    }).finally(() => { if (!control.signal.aborted) setInspecting(null); });
    return () => control.abort();
  }, [pending?.id, pending?.settings, busy, task, active]);

  async function add(files) {
    if (operation.current || !files?.length) return;
    const input = Array.from(files);
    const controller = new AbortController();
    const { signal } = controller;
    const decode = input.some(isTiff);
    if (decode) {
      operation.current = controller;
      setBusy(true);
      setProgress(null);
    }
    const accepted = [], problems = [];
    let bytes = currentRows.current.reduce((sum, row) => sum + row.file.size, 0);
    const limit = t('每份最多 100 张照片，总计不超过 256 MiB。', 'Use up to 100 photos and 256 MiB per document.');
    try {
      for (const file of input) {
        let reason;
        const remaining = photoPdfLimits.files - currentRows.current.length - accepted.length;
        if (!isPhotoPdfInput(file) || !file.size) reason = formats;
        else if (file.size > photoInputBytes) reason = t('单张图片不能超过 30 MiB。', 'Each photo must be below 30 MiB.');
        else if (!remaining || bytes + file.size > photoPdfLimits.inputBytes) reason = limit;
        if (reason) { problems.push(file.name + ': ' + reason); continue; }
        try {
          const pages = isTiff(file) ? await readTiff(file, remaining, photoPdfLimits.inputBytes - bytes, signal, setProgress) : [file];
          for (const page of pages) {
            accepted.push({ id: ++counter.current, file: page, settings: neutralPhotoSettings });
            bytes += page.size;
          }
        } catch {
          if (signal.aborted) return;
          problems.push(file.name + ': ' + pdfCopyMessages(locale).error);
        }
      }
      if (accepted.length) { setRows((all) => [...all, ...accepted]); setSelected((value) => value ?? accepted[0].id); setShowResult(false); }
      setError(problems.join('\n')); setNotice('');
    } finally {
      if (operation.current === controller) operation.current = null;
      if (decode && !lifetime.signal.aborted) { setBusy(false); setProgress(null); }
    }
  }
  function changeRow(id, update) { setRows((all) => all.map((row) => row.id === id ? { ...row, ...update } : row)); setError(''); }
  function move(id, index) {
    setRows((all) => { const next = all.slice(), from = next.findIndex((row) => row.id === id); if (from < 0) return all; next.splice(index, 0, next.splice(from, 1)[0]); return next; });
    setNotice(t('照片顺序已更新。', 'Photo order updated.'));
  }
  async function create() {
    if (operation.current || !canCreate) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError(''); setNotice('');
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    let previewUrl;
    try {
      const output = await createPhotoPdf(rows, { ...layout, ocr }, name, signal, setProgress);
      signal.throwIfAborted();
      const pages = output.photoNames.length;
      if (result) {
        setProgress({ phase: 'preview' });
        previewUrl = await primeGeneratedPdfPreview(output.blob, pages, signal);
      }
      signal.throwIfAborted();
      if (previewUrl) previewUrls.current.add(previewUrl);
      setResult({ ...output, pages, name: photoPdfName(name), recipe, previewUrl });
      setShowResult(true); focusCreated();
    } catch (issue) {
      if (previewUrl) { previewUrls.current.delete(previewUrl); URL.revokeObjectURL(previewUrl); }
      if (!lifetime.signal.aborted) {
        if (issue.name === 'AbortError') setNotice(t('已停止，照片和调整都保留着。', 'Stopped. Your photos and adjustments are retained.'));
        else {
          const failedPhoto = rows.find((row) => row.id === issue.photoId)?.file.name;
          setError(issue.code === 'photo-ocr' ? t('“{failedphoto}”的文字识别失败。请重试，或取消勾选“让文字可搜索”后生成。',
            'Text recognition stopped on “{failedphoto}”. Try again, or clear Make text searchable to create the PDF.',
            { failedphoto: failedPhoto }) : issue.message);
          if (issue.photoId != null) setSelected(issue.photoId);
        }
      }
    } finally { if (operation.current === controller) operation.current = null; if (!lifetime.signal.aborted) { setBusy(false); setProgress(null); } }
  }
  function changeLayout(key, value) { setLayout((previous) => ({ ...previous, [key]: value })); setError(''); }
  async function download() { try { await saveCopy(result.name, result.blob.size, () => result.blob, lifetime.signal); } catch (issue) { if (issue.name !== 'AbortError') setError(issue.message); } }
  const finalizing = progress?.phase === 'finish' || progress?.phase === 'preview';
  const progressLabel = !progress ? t('正在准备…', 'Preparing…') :
    progress.phase === 'preview' ? t('正在绘制生成的 PDF…', 'Rendering the created PDF…') :
    progress.phase === 'load' ? t('正在加载本地文字识别…', 'Loading local text recognition…') :
    progress.phase === 'recognize' ? t('正在识别第 {page} / {total} 页的文字', 'Recognizing text on page {page} / {total}', { page: progress.done + 1, total: progress.total }) :
    progress.name ? t('正在生成第 {page} / {total} 页：{name}',
      'Preparing page {page} / {total}: {name}',
      { page: progress.done + 1, total: progress.total, name: progress.name }) :
    t('正在完成 PDF…', 'Finishing PDF…');
  return <>
    <Dialog title={t(...photoPdfTitle)} dismiss={close} active={active && !reviewing} wide className="photo-pdf-dialog"
      description={t('添加照片，按阅读顺序排列，再生成一份 PDF。照片和改动留在本机，关闭窗口后清空。',
        'Add photos, arrange their reading order, and create one PDF. Photos and edits stay on this device and clear when you close this tool.')}
      onPaste={(event) => { if (!busy && event.clipboardData.files.length) { event.preventDefault(); add(event.clipboardData.files); } }}>
      <div className="photo-pdf-intake" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
        onDrop={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.stopPropagation(); add(event.dataTransfer.files); } }}>
        <input ref={input} type="file" multiple accept={photoPdfInputAccept} aria-label={t('添加照片', 'Add photos')} disabled={busy}
          onChange={(event) => { add(event.target.files); event.target.value = ''; }} />
        <Button icon={ImagePlus} disabled={busy} onClick={() => input.current.click()}>{t('添加照片', 'Add photos')}</Button>
        <span>{t('也可拖入或粘贴图片', 'Or drop or paste images')} · {number(rows.length)} / 100 · {sizeLabel(rows.reduce((sum, row) => sum + row.file.size, 0), locale)}</span>
      </div>
      {!rows.length ? <Empty icon={Images} title={t('把照片整理成一份文件', 'Bring your photos into one document')}>
        <bdi>{formats}</bdi><br />
        {t('单张图片不能超过 30 MiB。', 'Each photo must be below 30 MiB.')} {' '}
        {t('每份最多 100 张照片，总计不超过 256 MiB。', 'Use up to 100 photos and 256 MiB per document.')}
      </Empty> : <div className="photo-pdf-workspace">
        <aside className="photo-pdf-list-pane" aria-label={t('照片顺序', 'Photo order')}><p className="muted">{t('拖动排序，或使用上移、下移按钮。', 'Drag to reorder, or use the up and down buttons.')}</p>
          <ol className="photo-pdf-list">{rows.map((row, index) => <PhotoRow key={row.id} row={row} index={index} total={rows.length} selected={!showResult && current?.id === row.id}
            inspecting={inspecting === row.id} busy={busy} splitStale={stale.has(row.id)} choose={() => { setSelected(row.id); setShowResult(false); }} move={move} drag={drag}
            retry={() => changeRow(row.id, { error: '', preview: null })} remove={() => { setRows((all) => all.filter((item) => item.id !== row.id)); }} />)}</ol>
        </aside>
        <section className="photo-pdf-detail">
          {result && <div className="button-cluster photo-pdf-preview-tabs"><Button aria-pressed={!showResult} onClick={() => setShowResult(false)}>{t('查看照片', 'Review photos')}</Button>
            <Button aria-pressed={showResult} onClick={() => { setShowResult(true); focusCreated(); }}>{t('查看生成的 PDF', 'Review created PDF')}</Button></div>}
          {showResult && result ? <PhotoPdfPreview key={result.recipe} result={result} signal={lifetime.signal} focusRef={createdRef} /> : current && <PhotoSourceReview row={current} layout={layout} busy={busy}
            review={(type) => setTask({ type, id: current.id })} update={(patch) => changeRow(current.id, patch)} />}
          <PhotoPageOptions layout={layout} change={changeLayout} busy={busy} recognize={recognize} ocrLanguage={ocrLanguage}
            setRecognize={(value) => { setRecognize(value); setError(''); }} setOcrLanguage={(value) => { setOcrLanguage(value); setError(''); }}>
            <label className="field photo-pdf-name">{t('PDF 名称', 'PDF name')}<input value={name} maxLength={140} onChange={(event) => setName(event.target.value)} /></label>
            <label className="check-label photo-pdf-name"><input type="checkbox" checked={layout.bookmarks} onChange={(event) => changeLayout('bookmarks', event.target.checked)} />{t('用照片名称创建书签', 'Create bookmarks from photo names')}</label>
          </PhotoPageOptions>
          {layout.paper === 'image' && <p className="muted">{t('用图片像素和 DPI 换算纸张尺寸；提高 DPI，纸张会变小。', 'Photo pixels and DPI set the paper size. A higher DPI makes a smaller page.')}</p>}
          {rows.some((row) => !row.split?.source.nativeBands && row.preview?.sourceWidth * row.preview?.sourceHeight > 10_000_000) && <p className="photo-pdf-notice">{t('大于 1,000 万像素的单页或已调整图片会缩小处理。按图片大小时，纸张仍按缩小前的尺寸换算。',
            'Single-page or adjusted images above 10 megapixels are resized. Image-size paper still uses their dimensions before resizing.')}</p>}
          {!busy && result && <p className="muted">{result.name} · {sizeLabel(result.blob.size, locale)} · {number(result.pages)} {t('页', result.pages === 1 ? 'page' : 'pages')}</p>}
        </section>
      </div>}
      {stale.size > 0 && <p className="photo-pdf-notice" role="status">{t('有图片需要复查分页，才能更新 PDF。', 'Review the changed photo breaks before updating the PDF.')}{' '}
        <Button disabled={busy} onClick={() => { setSelected(stale.values().next().value); setShowResult(false); }}>{t('查看待复查图片', 'Show photo needing review')}</Button></p>}
      {tooManyPages && <p role="alert" className="error-text">{t('一份照片 PDF 最多 300 页。请减少图片，或改用较高的纸张。', 'A photo PDF can have up to 300 pages. Use fewer photos or taller paper.')}</p>}
      {!busy && outdated && <p className="photo-pdf-notice" role="status">{t('设置或顺序已改变。更新 PDF 后才会包含这些调整；之前的 PDF 仍可下载。', 'Settings or order changed. Update the PDF to include them; the previous PDF is still downloadable.')}</p>}
      {error && <p className="error-text photo-pdf-error" role="alert"><FailureMessage failure={error} /></p>}
      {notice && <p role="status" className="photo-pdf-notice">{notice}</p>}
      {busy && <div className="photo-pdf-progress">
        <RecognitionLoader ocrLoad={progress?.ocrLoad} value={finalizing ? undefined : (progress?.done ?? 0) + (progress?.fraction ?? 0)}
          max={progress?.total ?? pageCount} phase={finalizing ? progress.phase : 'pages'}
          progressLabel={t('照片处理进度', 'Photo processing progress')}>{progressLabel}</RecognitionLoader>
      </div>}
      <div className="dialog-actions"><Button onClick={close}>{t('关闭', 'Close')}</Button>
        {rows.length > 0 && <span className="photo-pdf-count" aria-live="polite">
          {pageCount === 1 ? t('预计 1 页', '1 planned page') : t('预计 {count} 页', '{count} planned pages', { count: pageCount })}
        </span>}
        {!busy && result && <><Button icon={ArrowDownToLine} onClick={download}>{outdated ? t('下载之前的 PDF', 'Download previous PDF') : t('下载 PDF', 'Download PDF')}</Button>
          <Button icon={FileText} onClick={() => open(new File([result.blob], result.name, { type: 'application/pdf' }))}>{outdated ? t('打开之前的 PDF', 'Open previous PDF') : t('打开 PDF', 'Open PDF')}</Button></>}
        <Button variant={busy ? '' : 'primary'} icon={busy ? undefined : Images} disabled={!busy && (!canCreate || Boolean(result && !outdated))}
          onClick={busy ? () => operation.current?.abort() : create}
          onKeyDown={(event) => {
            if (isCompositionKey(event)) return;
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
          }}>
          {busy ? t('停止生成', 'Stop creating PDF') : result ? t('更新 PDF', 'Update PDF') : t('生成 PDF', 'Create PDF')}
        </Button>
      </div>
    </Dialog>
    {reviewing && <PhotoSourceTask row={reviewing} task={task.type} layout={layout} close={() => setTask(null)}
      update={(patch) => { changeRow(reviewing.id, patch); setShowResult(false); }} />}
  </>;
}
