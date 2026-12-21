import { FailureMessage } from '../shared/FailureMessage.jsx';
import { RecognitionLoader } from './RecognitionLoader.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, ScanLine } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, number } from '../shared/ui.jsx';
import { pageSelection, pastePageRange } from './delivery.js';
import { OcrLanguage } from './OcrLanguage.jsx';
import { defaultOcrLanguage } from './ocr-languages.js';
import { makeSearchablePdf } from './searchable-pdf.js';
import { RecognitionReview } from './RecognitionReview.jsx';
import { correctedSearchablePdf } from './searchable-review-client.js';

export function SearchablePdfDialog({ filename, page, pages, source, reader, loadFile, close, report, encrypted, ocrLanguage }) {
  const { t, locale, direction } = useLanguage();
  const [language, setLanguage] = useState(() => ocrLanguage || (defaultOcrLanguage(locale)));
  const [scope, setScope] = useState('all');
  const [range, setRange] = useState(String(page));
  const [includeMixed, setIncludeMixed] = useState(true);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [corrections, setCorrections] = useState(new Map());
  const [written, setWritten] = useState(null);
  const rangeHint = useId();
  const lifetime = useRef(null);
  const task = useRef(null);
  const correctedCopy = useRef(null);
  const locked = encrypted || Boolean(source.password) || result?.status === 'encrypted';
  const protectedCopy = result?.status === 'signed' || result?.status === 'large';
  const outputName = filename.replace(/(?:\.searchable)?\.pdf$/i, '') + '.searchable.pdf';

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function recognize(event) {
    event.preventDefault();
    if (task.current || locked || protectedCopy || saving) return;
    const selected = scope === 'all' ? pageSelection('1-' + pages, pages) : scope === 'current' ? [page] : pageSelection(range, pages);
    setResult(null);
    setCorrections(new Map());
    correctedCopy.current = null;
    if (!selected) {
      setError(t('页码请输入 1 到 {total} 之间的数字或范围。', 'Enter page numbers or ranges between 1 and {total}.',
        { total: number(pages) }));
      return;
    }
    setError('');
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, lifetime.current.signal, controller.signal]);
    task.current = controller;
    setProgress({ phase: 'read', done: 0, total: selected.length });
    try {
      const file = await loadFile();
      signal.throwIfAborted();
      const outcome = await makeSearchablePdf({ file, reader, selected: selected.sort((a, b) => a - b), totalPages: pages, includeMixed,
        language, signal, progress: (value) => { if (!signal.aborted) setProgress(value); } });
      signal.throwIfAborted();
      setResult(outcome);
    } catch (issue) {
      if (!signal.aborted) setError(issue.message);
    } finally {
      task.current = null;
      if (!source.signal.aborted && !lifetime.current.signal.aborted) setProgress(null);
    }
  }

  async function download() {
    if (!result?.blob || progress || saving) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, lifetime.current.signal, controller.signal]);
    task.current = controller;
    setSaving(true);
    setError('');
    setWritten(null);
    try {
      await saveCopy(outputName, result.blob.size, async () => {
        if (!corrections.size) return result.blob;
        if (correctedCopy.current?.edits === corrections) return correctedCopy.current.blob;
        const blob = await correctedSearchablePdf(result, corrections, signal, (count, total) => {
          if (!signal.aborted) setWritten({ count, total });
        });
        signal.throwIfAborted();
        correctedCopy.current = { edits: corrections, blob };
        return blob;
      }, signal);
      if (!signal.aborted) report(t('已下载可搜索的 PDF。', 'Downloaded the searchable PDF.'));
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally {
      if (task.current === controller) task.current = null;
      if (!source.signal.aborted && !lifetime.current.signal.aborted) setSaving(false);
    }
  }

  function change(set, value) {
    set(value);
    if (!corrections.size) {
      setResult(null);
      correctedCopy.current = null;
    }
    setError('');
  }

  function correct(key, value, original) {
    setCorrections((current) => {
      const next = new Map(current);
      if (value === original) next.delete(key);
      else next.set(key, value);
      return next;
    });
    correctedCopy.current = null;
    setError('');
  }

  const busy = Boolean(progress || saving);
  const scopeLabel = t('识别哪些页', 'Pages to recognize');
  return <Dialog wide dir={direction} className={'searchable-pdf-dialog' + (result?.summary?.added ? ' has-word-review' : '')} title={t('让 PDF 可搜索', 'Make PDF searchable')} dismiss={close}
    description={t('给扫描页添加可搜索、可复制的文字。识别在本机完成，保留原页面的画面。', 'Add searchable, copyable text to scanned pages on this device and preserve their appearance.')}>
    <p className="delivery-filename">{filename}</p>
    {locked ? <p role="status" className="muted">
      {t('此文件有加密保护。请使用未加密的 PDF 制作可搜索副本。', 'This file is encrypted. Use an unencrypted PDF to create a searchable copy.')}</p> :
      !protectedCopy && <form onSubmit={recognize} className="searchable-settings">
        <div className="searchable-inputs">
          <label className="field">{scopeLabel}
            <select value={scope} aria-label={scopeLabel} disabled={busy} onChange={(event) => change(setScope, event.target.value)}>
              <option value="all">{t('全部页面', 'All pages')}</option>
              <option value="current">{t('当前页（{page}）', 'Current page ({page})', { page: number(page) })}</option>
              <option value="range">{t('指定页码', 'Page range')}</option>
            </select>
          </label>
          <OcrLanguage value={language} disabled={busy} change={(value) => change(setLanguage, value)} />
        </div>
        {scope === 'range' && <label className="field">{t('页码范围', 'Page range')}
          <input spellCheck={false} aria-label={t('页码范围', 'Page range')} aria-describedby={rangeHint} placeholder="2, 4–7"
            value={range} onPaste={pastePageRange} disabled={busy} onChange={(event) => change(setRange, event.target.value)} />
          <small id={rangeHint}>{t('例如 2, 4–7。副本保留 PDF 的所有页面。', 'For example, 2, 4–7. The copy keeps every page of the PDF.')}</small>
        </label>}
        <label className="check-label searchable-mixed"><input type="checkbox" checked={includeMixed} disabled={busy}
          onChange={(event) => change(setIncludeMixed, event.target.checked)} />
          {t('也识别含可选文字页面中的扫描区域', 'Include scan areas on pages with selectable text')}</label>
        {!progress && <button className={'button ' + (result ? '' : 'primary')} type="submit" disabled={busy}><ScanLine size={16} aria-hidden="true" />
          {result ? t('重新识别', 'Recognize again') : t('识别扫描文字', 'Recognize scanned text')}</button>}
        {corrections.size > 0 && <small className="muted">{t('重新识别会替换这次核对结果。', 'Recognizing again replaces this review.')}</small>}
        {progress && <div className="searchable-progress">
          <RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.phase === 'write' ? undefined : progress.done + (progress.fraction || 0)} max={progress.total}
            phase={progress.phase === 'write' ? 'write' : 'pages'}
            progressLabel={progress.phase !== 'write' ? t('页面识别进度', 'Page recognition progress') : undefined}>
            {progress.phase === 'write' ? t('正在写入可搜索的 PDF…', 'Writing the searchable PDF…') : progress.page ?
            t(progress.areas > 1 ? '正在处理第 {page} 页 · 区域 {area} / {total}' : '正在处理第 {page} 页',
              progress.areas > 1 ? 'Processing page {page} · area {area} of {total}' : 'Processing page {page}',
              { page: number(progress.page), area: progress.area, total: progress.areas }) :
            t('正在打开当前 PDF…', 'Opening the current PDF…')}</RecognitionLoader>
          <span>{t('{done} / {total} 页完成', progress.total === 1 ? '{done} of {total} page complete' : '{done} of {total} pages complete',
            { done: number(progress.done), total: number(progress.total) })}</span>
          <Button onClick={() => task.current?.abort()}>{t('取消识别', 'Cancel recognition')}</Button>
        </div>}
      </form>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {result?.status === 'large' && <p role="status" className="muted">
      {t('可搜索副本支持 128 MiB 以内的 PDF。', 'Searchable copies support PDFs up to 128 MiB.')}</p>}
    {result?.status === 'signed' && <p role="status" className="muted">
      {t('此 PDF 含数字签名。请使用未签名的源文件生成可搜索副本。', 'This PDF contains a digital signature. Use an unsigned source to create a searchable copy.')}</p>}
    {result?.summary && <RecognitionReview result={result} source={source}
      reader={result.original === source.file ? reader : undefined} edits={corrections} update={correct} busy={busy} />}
    <div className="dialog-actions">
      {corrections.size > 0 && <span className="ocr-correction-count" role="status">{t('{count} 个词已修改',
        corrections.size === 1 ? '{count} word corrected' : '{count} words corrected', { count: number(corrections.size) })}</span>}
      {saving && <Loader value={written?.count} max={written?.total} phase={written?.total ? 'regions' : 'finish'}>
        {written?.count > 0 ? t('已写入 {count} 个扫描区域…',
          written.count === 1 ? 'Written {count} scan area…' : 'Written {count} scan areas…', { count: number(written.count) }) :
        t('正在准备核对后的 PDF…', 'Preparing the reviewed PDF…')}</Loader>}
      {saving && <Button onClick={() => task.current?.abort()}>{t('取消生成', 'Cancel PDF preparation')}</Button>}
      <Button onClick={close}>{t('关闭', 'Close')}</Button>
      {result?.blob && <Button icon={ArrowDownToLine} disabled={saving} variant="primary" onClick={download}>
        {t('下载可搜索 PDF', 'Download searchable PDF')}</Button>}
    </div>
  </Dialog>;
}
