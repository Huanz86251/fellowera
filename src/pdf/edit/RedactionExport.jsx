import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { saveCopy } from '../../shared/io.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, Loader, number, useBlobUrl } from '../../shared/ui.jsx';
import { privacyLabels } from '../privacy-labels.js';
import { startPdf } from '../engine.js';
import { renderPageImage } from './preview.js';

export function RedactionExport({ filename, marks, extraTerms, pages, source, prepare, close, report }) {
  const { t, language } = useLanguage();
  const copy = privacyLabels(language, t);
  const [settings, setSettings] = useState({ extraTerms, color: '#000000', removeProperties: true, removeAttachments: true });
  const [progress, setProgress] = useState(null);
  const [output, setOutput] = useState(null);
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [reader, setReader] = useState(null);
  const [picture, setPicture] = useState(null);
  const [loadedUrl, setLoadedUrl] = useState(null);
  const [previewFailure, setPreviewFailure] = useState(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const lifetime = useRef(null);
  const operation = useRef(null);
  const url = useBlobUrl(picture?.blob);
  const pageCount = new Set(marks.map(({ page }) => page)).size;
  const page = output ? pages[output.changedPages[index]] : null;
  const previewError = previewFailure && (previewFailure.page === null || previewFailure.page === page?.index)
    ? previewFailure.message : null;
  const imageUrl = !previewError && page && picture?.reader === reader && picture.index === page.index ? url : null;
  const viewed = imageUrl && loadedUrl === imageUrl;
  const outputName = filename.replace(/(?:\.redacted)?\.pdf$/i, '') + '.redacted.pdf';

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); operation.current?.abort(); };
  }, []);

  useEffect(() => {
    if (!output) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const pdf = startPdf(output.file, signal);
    pdf.info.then(() => {
      if (!signal.aborted) setReader(pdf);
    }).catch((issue) => { if (!signal.aborted) setPreviewFailure({ page: null, message: issue.message }); });
    return () => { controller.abort(); pdf.close(); };
  }, [output, source.signal, previewAttempt]);

  useEffect(() => {
    if (!page || !reader) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    renderPageImage(null, page, 840, signal, reader).then(({ blob }) => {
      if (!signal.aborted) setPicture({ reader, index: page.index, blob });
    }).catch((issue) => { if (!signal.aborted) setPreviewFailure({ page: page.index, message: issue.message }); });
    return () => controller.abort();
  }, [reader, page, source.signal]);

  async function createPreview() {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([source.signal, lifetime.current.signal, controller.signal]);
    setError('');
    setProgress({ count: 0 });
    try {
      const result = await prepare(settings, signal, (count, total) => setProgress({ count, total }));
      if (signal.aborted) return;
      if (result.status === 'ready') setOutput(result);
      else if (result.status === 'remaining') {
        setError(<>{copy.blocked} {result.locations.map((key) => copy[key] ?? key).join(' · ')}</>);
      } else if (result.status === 'text') {
        const pageNumber = number(result.page);
        setError(t('第 {page} 页的文字删除范围无法确认。请调整余量，或框选要隐去的整块区域。',
          'Text removal could not be verified on page {page}. Adjust the margin or mark the whole intended area.',
          { page: pageNumber }));
      } else setError(t('请先打开未加密且未加数字签名的 PDF 副本。', 'Open an unencrypted and unsigned PDF copy first.'));
    } catch (issue) {
      if (!signal.aborted) setError(issue.message);
    } finally {
      operation.current = null;
      if (!source.signal.aborted && !lifetime.current.signal.aborted) setProgress(null);
    }
  }

  async function download() {
    if (!viewed || saving) return;
    const signal = AbortSignal.any([source.signal, lifetime.current.signal]);
    setSaving(true);
    try {
      const delivery = await saveCopy(outputName, output.file.size, () => output.file, signal);
      signal.throwIfAborted();
      report(<DownloadCopyNotice name={outputName} written={delivery === 'written'} />);
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }
  function selectPage(value) {
    const next = Number(value);
    if (next === index) return;
    setIndex(next);
    setPicture(null);
    setLoadedUrl(null);
    setPreviewFailure((current) => current?.page === null ? current : null);
    setError('');
  }
  function resetPreview() {
    setReader(null);
    setPicture(null);
    setLoadedUrl(null);
    setPreviewFailure(null);
    setError('');
  }
  function retryPreview() {
    resetPreview();
    setPreviewAttempt((current) => current + 1);
  }
  function back() {
    resetPreview();
    setOutput(null);
    setIndex(0);
  }

  function privacyResult(count) {
    return count ? t('副本中仍有此类项目', 'Present in the copy') : t('已核对清除', 'Verified clear');
  }

  return <Dialog title={t('检查隐去副本', 'Review redacted copy')} className="redaction-export" dismiss={close} wide>
    {marks.length > 0 && <p>{t('{marks}，分布在 {pages}。下载会生成新的 PDF。',
      '{marks} on {pages}. The download creates a new PDF.',
      { marks: t('{count} 处标记', '{count} marks', { count: marks.length }, '{count} mark'), pages: t('{count} 页', '{count} pages', { count: pageCount }, '{count} page') })}</p>}
    {!output && <>
      {marks.length > 0 && <p>{t('请核对每一处标记。与标记重叠的表单控件和批注也会被移除。', 'Review every mark. Overlapping form fields and annotations are removed.')}</p>}
      {(extraTerms?.length || marks.some(({ match }) => match)) ? <p>{copy.remove}</p> : null}
      <fieldset className="redaction-settings" disabled={Boolean(progress)}>
        <legend>{t('副本设置', 'Copy settings')}</legend>
        {marks.length > 0 && <label className="field">{t('填充颜色', 'Fill color')}
          <select value={settings.color} onChange={(event) => setSettings({ ...settings, color: event.target.value })}>
            <option value="#000000">{t('黑色', 'Black')}</option><option value="#ffffff">{t('白色', 'White')}</option>
          </select></label>}
        {extraTerms?.length > 0 && <div>
          <strong>{copy.outside}</strong>
          {extraTerms.map((term) => <label key={term}>
            <input type="checkbox" checked={settings.extraTerms.includes(term)} onChange={(event) => {
              const next = event.target.checked ? [...settings.extraTerms, term] : settings.extraTerms.filter((item) => item !== term);
              setSettings({ ...settings, extraTerms: next });
            }} /> <bdi>{term}</bdi>
          </label>)}
        </div>}
        <label><input type="checkbox" checked={settings.removeProperties}
          onChange={(event) => setSettings({ ...settings, removeProperties: event.target.checked })} />
          {t('移除文档属性与 XMP', 'Remove document properties and XMP')}</label>
        <label><input type="checkbox" checked={settings.removeAttachments}
          onChange={(event) => setSettings({ ...settings, removeAttachments: event.target.checked })} />
          {t('移除内嵌和关联附件', 'Remove embedded and associated files')}</label>
      </fieldset>
      {progress && <Loader value={progress.count} max={progress.total}>{progress.count ?
        t('已隐去 {count} / {total} 页', 'Redacted {count} of {total} pages', { count: progress.count, total: number(progress.total) }) :
        t('正在本机生成副本…', 'Preparing the copy on this device…')}</Loader>}
    </>}
    {output && <>
      <ul>
        <li>{output.checked ? copy.residual + ' · ' + number(output.remaining) : copy.areas}</li>
        {output.retainedPages.length > 0 && <li className="redaction-warning">{copy.retained} · {output.retainedPages.map((page) => number(page)).join(', ')}</li>}
        <li>{t('文档属性与 XMP', 'Document properties and XMP')} · {privacyResult(output.privacy.properties)}</li>
        <li>{t('内嵌和关联附件', 'Embedded and associated files')} · {privacyResult(output.privacy.attachments)}</li>
      </ul>
      <p>{t('如需核查其他隐藏信息，请使用「检查 PDF 隐私」。', 'Use Check PDF privacy to review other hidden information.')}</p>
      {output.removedXfa && <p>{t('此副本已移除内嵌的 XFA 表单模板和数据。请在预览中核对页面和表单控件。',
        'The copy removes the embedded XFA template and data. Review the pages and form controls in the preview.')}</p>}
      <label className="field redaction-preview-page">{t('预览受影响的页面', 'Preview affected page')}
        <select value={index} onChange={(event) => selectPage(event.target.value)}>
          {output.changedPages.map((pageIndex, option) => <option key={pageIndex} value={option}>
            {t('第 {page} 页', 'Page {page}', { page: number(pageIndex + 1) })}</option>)}
        </select></label>
      {imageUrl && <div className="redaction-proof" key={imageUrl} hidden={!viewed}>
        <img src={imageUrl} alt={t('隐去后的第 {page} 页', 'Redacted page {page}', { page: number(page.index + 1) })}
          onLoad={() => setLoadedUrl(imageUrl)} onError={() => setPreviewFailure({
            page: page.index, message: t('无法绘制当前页。', 'This page could not be rendered.'),
          })} />
      </div>}
      {!viewed && !previewError && <Loader>{t('正在绘制副本…', 'Rendering the redacted copy…')}</Loader>}
      {previewError && <p className="error-text" role="alert"><FailureMessage failure={previewError} /></p>}
    </>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions">
      <Button onClick={close}>{output ? t('返回标记', 'Back to marks') : t('取消', 'Cancel')}</Button>
      {output ? <>
        <Button onClick={back}>{t('调整副本设置', 'Change copy settings')}</Button>
        {previewError && <Button variant="primary" onClick={retryPreview}>{t('重试预览', 'Retry preview')}</Button>}
        <Button icon={ArrowDownToLine} variant={previewError ? undefined : 'primary'} disabled={!viewed || saving} onClick={download}>
          {t('下载隐去后的 PDF', 'Download redacted PDF')}</Button>
      </> : <Button variant="primary" disabled={Boolean(progress) || !marks.length && !settings.extraTerms?.length} onClick={createPreview}>
        {t('生成预览', 'Generate preview')}</Button>}
    </div>
  </Dialog>;
}
