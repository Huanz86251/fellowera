import { useMemo, useState } from 'react';
import { ArrowDownToLine, BookOpen, ChevronLeft, ChevronRight } from 'lucide-react';
import { downloadBlob, fitSuggestedFilename } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { bookletPageLimit, bookletPlan } from './booklet-plan.js';
import { pdfBase } from './compression-archive.js';
import { pageSelection, pastePageRange } from './delivery.js';
import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { runPdfTask } from './pdf-task-client.js';
import { bookletRestriction, bookletTitle } from './tool-catalog.js';
import { usePdfCopyOperation } from './usePdfCopyOperation.js';
import './booklet.css';

const makeWorker = () => new Worker(new URL('./booklet.worker.js', import.meta.url), { type: 'module' });

export function BookletDialog({ filename, source, loadFile, page, pages, close }) {
  const { t, direction, formatNumber } = useLanguage();
  const [range, setRange] = useState(pages <= bookletPageLimit ? '1-' : String(page));
  const [paper, setPaper] = useState('a4');
  const [binding, setBinding] = useState('left');
  const [side, setSide] = useState(0);
  const [progress, setProgress] = useState(null);
  const [output, setOutput] = useState(null);
  const [downloaded, setDownloaded] = useState(false);
  const [previewFocus, focusPreview] = useFocusRequest();
  const { busy, error, setError, run, stop } = usePdfCopyOperation(source.signal);
  const indices = useMemo(() => pageSelection(range, pages, bookletPageLimit), [range, pages]);
  const plan = useMemo(() => indices ? bookletPlan(indices, { paper, binding }) : null, [indices, paper, binding]);
  const sideIndex = Math.min(side, (plan?.sides.length ?? 1) - 1);
  const outputName = fitSuggestedFilename(pdfBase(filename).replace(/\.booklet$/i, ''), '.booklet.pdf');

  function change(setter, value) {
    setter(value);
    setOutput(null);
    setDownloaded(false);
    setError('');
  }

  function prepare() {
    if (!plan) return;
    setProgress({ done: 0, total: plan.sides.length + 1 });
    return run('prepare', async (signal) => {
      const issue = t('无法生成小册子 PDF。', 'The booklet PDF could not be prepared.');
      const file = await loadFile(signal);
      signal.throwIfAborted();
      const result = await runPdfTask(makeWorker, issue, 'booklet', {
        file, ...(source.file !== file && { original: source.file }), indices, paper, binding,
      }, signal, ({ phase, done, total }) => {
        if (phase === 'layout') setProgress({ done, total: total + 1 });
      }).catch(() => {
        signal.throwIfAborted();
        throw new Error(issue);
      });
      if (result.status === 'print-appearance') throw new Error(t(
        '第 {page} 页有无法纳入此小册子的可打印内容。',
        'Page {page} contains printable content that cannot be included in this booklet.', { page: formatNumber(result.page) }));
      if (result.status === 'signed') throw new Error(t('此 PDF 含数字签名。请下载原件以保留签名校验。', 'This PDF has a digital signature. Download the original to retain signature verification.'));
      if (result.status === 'xfa') throw new Error(t('此 PDF 使用 XFA 表单。请使用标准 PDF 表单。', 'This PDF uses an XFA form. Open a standard PDF form.'));
      if (['encrypted', 'restricted'].includes(result.status)) throw new Error(t(...bookletRestriction));
      if (result.status === 'too-large') throw new Error(t('该工具支持最大 128 MiB 的 PDF。', 'This tool supports PDFs up to 128 MiB.'));
      if (result.status !== 'ready' || result.sideCount !== plan.sides.length) throw new Error(issue);
      setOutput(new Blob([result.bytes], { type: 'application/pdf' }));
      focusPreview();
    });
  }

  function sideLabel(index) {
    const placement = plan.sides[index];
    const face = placement.side === 'front' ? t('正面', 'Front side') : t('反面', 'Back side');
    const sheet = t('第 {current} 张，共 {total} 张', 'Sheet {current} of {total}', {
      current: formatNumber(placement.sheet), total: formatNumber(plan.sheetCount),
    });
    return sheet + ' · ' + face;
  }

  function download() {
    downloadBlob(output, outputName);
    setDownloaded(true);
  }
  const title = t(...bookletTitle);
  const previewTitle = t('预览小册子 PDF', 'Preview booklet PDF');
  return <Dialog wide className="booklet-dialog" title={title} dir={direction} dismiss={close}>
    <p className="delivery-filename"><bdi>{filename}</bdi></p>
    <div className="booklet-workspace">
      <fieldset className="booklet-settings" disabled={Boolean(busy)}>
        <legend>{t('小册子设置', 'Booklet settings')}</legend>
        <label className="field">{t('页码范围', 'Page range')}
          <input value={range} onPaste={pastePageRange}
            dir="ltr" placeholder="1-4, 7" aria-invalid={!plan || undefined}
            onChange={(event) => { change(setRange, event.target.value); setSide(0); }} /></label>
        {!plan && <p className="error-text" role="status">{t('请输入有效的页码范围，最多 {max} 页。', 'Enter a valid range of up to {max} pages.',
          { max: formatNumber(bookletPageLimit) })}</p>}
        <label className="field">{t('纸张大小', 'Paper size')}
          <select value={paper} onChange={(event) => change(setPaper, event.target.value)}>
            <option value="a4">A4</option><option value="letter">Letter (8.5 × 11 in)</option>
          </select></label>
        <label className="field">{t('装订方向', 'Binding')}
          <select value={binding} onChange={(event) => change(setBinding, event.target.value)}>
            <option value="left">{t('左侧装订', 'Left binding')}</option>
            <option value="right">{t('右侧装订', 'Right binding')}</option>
          </select></label>
      </fieldset>
      {output ? <GeneratedPdfPreview className="booklet-preview" file={output} total={plan.sides.length} signal={source.signal}
        initialPage={sideIndex + 1} focusRef={previewFocus} intent="print" title={previewTitle} imageLabel={(number) => sideLabel(number - 1)}
        caption={(number) => sideLabel(number - 1)} /> :
        <section className="booklet-layout" aria-label={t('小册子排版', 'Booklet layout')}>
          {plan && <>
            <div className="booklet-side-nav">
              <IconButton icon={ChevronLeft} label={t('上一面', 'Previous side')} disabled={sideIndex === 0 || Boolean(busy)} onClick={() => setSide(sideIndex - 1)} />
              <strong role="status">{sideLabel(sideIndex)}</strong>
              <IconButton icon={ChevronRight} label={t('下一面', 'Next side')} disabled={sideIndex === plan.sides.length - 1 || Boolean(busy)}
                onClick={() => setSide(sideIndex + 1)} />
            </div>
            <div className="booklet-sheet" dir="ltr" style={{ aspectRatio: plan.width / plan.height }}>
              {plan.sides[sideIndex].slots.map(({ page: slot }, column) => <div key={column} className="booklet-sheet-cell">
                <bdi>{slot == null ? t('空白页', 'Blank page') :
                  t('第 {page} 页', 'Page {page}', { page: formatNumber(slot) })}</bdi>
              </div>)}
            </div>
          </>}
        </section>}
    </div>
    {output && <p className="muted">{t('请按实际大小打印。双面打印时选择沿短边翻转。', 'Print at actual size. For two-sided printing, flip on the short edge.')}</p>}
    {busy && <Loader value={progress?.done} max={progress?.total}>{t('正在生成小册子 PDF…', 'Preparing booklet PDF…')}</Loader>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {downloaded && <p role="status"><DownloadCopyNotice name={outputName} /></p>}
    <div className="dialog-actions">
      <Button onClick={busy ? stop : close}>{busy ? t('取消', 'Cancel') : t('关闭', 'Close')}</Button>
      {output ? <Button icon={ArrowDownToLine} variant="primary" onClick={download}>{t('下载 PDF', 'Download PDF')}</Button> :
        <Button icon={BookOpen} variant="primary" disabled={!plan || Boolean(busy)} onClick={prepare}>{t('生成小册子', 'Prepare booklet')}</Button>}
    </div>
  </Dialog>;
}
