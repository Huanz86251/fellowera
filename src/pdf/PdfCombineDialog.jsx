import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, BookOpen } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, number, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { saveCopy } from '../shared/io.js';
import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { WorksheetSourceReview } from './WorksheetSourceReview.jsx';
import { portableFilePart } from './compression-archive.js';
import { PageImportDialog } from './edit/PageImportDialog.jsx';
import { assemblySourceLabel, combineSelectedPages } from './edit/page-import.js';
import { prepareMixedPageSources } from './mixed-page-sources.js';

export function PdfCombineDialog({ initialFiles, workbookCodec, active, close, open }) {
  const { t, formatNumber, locale } = useLanguage();
  const [lifetime] = useState(() => new AbortController());
  const [output, setOutput] = useState(null);
  const [prepared, setPrepared] = useState(false);
  const [working, setWorking] = useState(null);
  const [photoProgress, setPhotoProgress] = useState(null);
  const [delivery, setDelivery] = useState('');
  const [error, setError] = useState('');
  const [stem, setStem] = useState(() => t('合并文档', 'Combined document'));
  const [nameInput, focusName] = useFocusRequest();
  const filename = portableFilePart(stem.replace(/\.pdf$/iu, ''), t('合并文档', 'Combined document')) + '.pdf';
  useEffect(() => () => lifetime.abort(), [lifetime]);
  useEffect(() => { if (active && output) focusName(); }, [active, output, focusName]);
  const photoMessage = photoProgress?.phase === 'load' ? t('正在加载本机文字识别…', 'Loading local text recognition…') :
    photoProgress?.name ? t('正在处理照片 · {name}', 'Preparing photo · {name}', { name: photoProgress.name }) :
      t('正在准备照片页面…', 'Preparing photo pages…');
  const phase = working?.phase;
  const progress = phase === 'photos' && photoProgress && photoProgress.phase !== 'finish' ? {
    phase, value: photoProgress.done + photoProgress.fraction, max: photoProgress.total, ocrLoad: photoProgress.ocrLoad,
  } : { phase, value: working?.done, max: working?.total };
  function caption(page) {
    const origin = output.origins[page - 1];
    const label = assemblySourceLabel(origin.name, origin.sourceOrdinal, formatNumber);
    if (origin.photo) return label;
    if (origin.worksheet) return label + ' · ' + origin.worksheet.sheet + ' · ' + origin.worksheet.range +
      ' · ' + t('打印第 {page} 页', 'Print page {page}', { page: number(origin.page) });
    return label + ' · ' + t('原第 {page} 页', 'Source page {page}', { page: number(origin.page) });
  }

  async function combine(sources, options, operation, issue) {
    const signal = AbortSignal.any([lifetime.signal, operation]);
    setPrepared(false);
    setError('');
    try {
      if (sources.some(({ photo }) => photo)) setWorking({ phase: 'photos' });
      const inputs = await prepareMixedPageSources(sources, options.photoOptions, signal, setPhotoProgress);
      signal.throwIfAborted();
      const result = await combineSelectedPages(inputs, options, signal, setWorking);
      signal.throwIfAborted();
      setOutput({ ...result, sources: sources.length });
    } catch (problem) {
      if (!signal.aborted) {
        const message = problem.name === 'PageAssemblyLayerError' ?
          t('无法核实合并副本中的默认图层显示。请移除受影响的文件，或选用图层设置较简单的 PDF。',
            'Could not verify the default layer visibility in the combined copy. Remove the affected file or choose a PDF with simpler layers.') :
          problem.name === 'CopiedWebLinksError' ?
            t('无法保留网页链接的原始地址。请选择其他页面或更正后的 PDF。',
              'A web link could not be kept with its original address. Choose different pages or a corrected PDF.') :
          problem.name === 'CopiedFormCalculationError' ?
            t('无法核对所选页面的表单计算。请一并选择包含输入字段的页面，或换一份 PDF。',
              'Could not verify the form calculations on these pages. Include the pages with the input fields or choose another PDF.') : '';
        issue(message ? [problem.message, message].filter(Boolean).join(' · ') : problem.message);
      }
    } finally { if (!lifetime.signal.aborted) { setWorking(null); setPhotoProgress(null); } }
  }

  async function deliver(action) {
    if (!prepared || delivery) return;
    setDelivery(action);
    setError('');
    try {
      if (action === 'download') await saveCopy(filename, output.blob.size, () => output.blob, lifetime.signal);
      else await open(new File([output.blob], filename, { type: 'application/pdf' }));
    } catch (issue) {
      if (!lifetime.signal.aborted && issue.name !== 'AbortError') setError(action === 'download' ?
        t('未能下载 PDF。可以重试。', 'The PDF could not be downloaded. Try again.') :
        t('未能打开合并后的 PDF。仍可下载副本。', 'The combined PDF could not be opened. You can still download it.'));
    } finally { if (!lifetime.signal.aborted) setDelivery(''); }
  }

  return <>
    <PageImportDialog files={initialFiles} workbookCodec={workbookCodec} WorksheetReview={WorksheetSourceReview}
      active={active && !output} allowReadingTags close={close} combine={combine}
      progress={progress}
      busy={phase === 'photos' ? photoMessage : phase === 'details' ?
        t('正在核对链接、书签和阅读结构…', 'Checking links, bookmarks and reading structure…') :
        phase ? t('正在组合所选页面…', 'Combining selected pages…') : ''} />
    {output && <Dialog active={active} title={t('核对合并后的 PDF', 'Review combined PDF')} wide dismiss={close}
      className="pdf-page-import-dialog pdf-combine-review">
      <div className="pdf-combine-summary">
        <strong>{t('来自 {files} 份文件，共 {pages} 页', '{pages} pages from {files} files', {
          files: formatNumber(output.sources), pages: formatNumber(output.pages),
        })}</strong>
        <span>{sizeLabel(output.blob.size, locale)} · {t('从第 {page} 页打开', 'Opens on page {page}', { page: formatNumber(output.openingPage || 1) })}</span>
      </div>
      {output.skippedLinks > 0 && <p className="muted">{t('有 {count} 处内部链接的目标未包含或无法定位。',
        '{count} internal link targets were outside the selection or unavailable.', { count: number(output.skippedLinks) })}</p>}
      {output.skippedOutlines > 0 && <p className="muted">{t('有 {count} 份来源的书签无法完整读取。',
        'Bookmarks from {count} source files could not be fully read.', { count: number(output.skippedOutlines) })}</p>}
      {output.skippedLabels > 0 && <p className="muted">{t('有 {count} 份来源的页标无法读取，所选页面使用合并后的实际页序。',
        'Pages from {count} sources use their combined positions because their page labels could not be read.', { count: number(output.skippedLabels) })}</p>}
      <label className="field pdf-combine-filename">{t('文件名', 'File name')}
        <input ref={nameInput} dir="auto" value={stem} maxLength={150} onChange={(event) => setStem(event.target.value)} />
      </label>
      <GeneratedPdfPreview file={output.blob} total={output.pages} initialPage={output.openingPage || 1}
        signal={lifetime.signal} ready={setPrepared} className="pdf-combine-preview" caption={caption}
        imageLabel={(page) => t('生成的 PDF 第 {page} 页', 'Created PDF page {page}', { page })} />
      {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
      {delivery && <Loader>{delivery === 'open' ? t('正在打开文件', 'Opening document') : t('正在准备 PDF…', 'Preparing the PDF…')}</Loader>}
      <div className="dialog-actions">
        <Button icon={ArrowLeft} onClick={() => { setOutput(null); setError(''); }} disabled={Boolean(delivery)}>{t('返回文件', 'Back to files')}</Button>
        <Button icon={BookOpen} onClick={() => deliver('open')} disabled={!prepared || Boolean(delivery)}>{t('在工作区打开', 'Open in workspace')}</Button>
        <Button icon={ArrowDownToLine} variant="primary" onClick={() => deliver('download')} disabled={!prepared || Boolean(delivery)}>{t('下载合并后的 PDF', 'Download combined PDF')}</Button>
      </div>
    </Dialog>}
  </>;
}
