import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, CheckCircle, ExternalLink, FileUp, FileText, X } from 'lucide-react';
import { defaultOcrLanguage } from '../pdf/ocr-languages.js';
import { OcrLanguage } from '../pdf/OcrLanguage.jsx';
import { RecognitionLoader } from '../pdf/RecognitionLoader.jsx';
import { Status, issueText } from './PdfConverterShared.jsx';
import { Button, IconButton, Segmented, sizeLabel, useBlobUrl } from '../shared/ui.jsx';
import { downloadBlob, fitSuggestedFilename, withCleanFilename } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { recordToolSuccess } from '../shared/tool-success.js';
import './archive-converter.css';

function pageRanges(pages, formatNumber) {
  const ranges = [];
  for (let start = 0; start < pages.length; start++) {
    const first = pages[start];
    while (pages[start + 1] === pages[start] + 1) start++;
    const last = pages[start];
    ranges.push(first === last ? formatNumber(first) : formatNumber(first) + '–' + formatNumber(last));
  }
  return ranges.join(', ');
}

export default function ArchiveConverter() {
  const { t, locale, formatNumber } = useLanguage();
  const [preserve, setPreserve] = useState(true);
  const [jpeg, setJpeg] = useState(false);
  const [ocr, setOcr] = useState(false);
  const [language, setLanguage] = useState(() => defaultOcrLanguage(locale));
  const [summary, setSummary] = useState(null);
  const options = useRef();
  const picker = useRef();
  const operation = useRef();
  const [file, setFile] = useState(null);
  const [issue, setIssue] = useState('');
  const [dpi, setDpi] = useState(200);
  const [progress, setProgress] = useState(null);
  const [output, setOutput] = useState(null);
  const preview = useBlobUrl(output);
  const name = file && fitSuggestedFilename(file.name.replace(/\.[^.]*$/, '') || 'document', '-pdfa-2b.pdf');
  const select = t('选择 PDF', 'Choose a PDF');
  useEffect(() => () => operation.current?.abort(), []);

  function reset() {
    operation.current?.abort();
    operation.current = null;
    setIssue('');
    setOutput(null);
    setSummary(null);
    setProgress(null);
  }

  function choose(files) {
    if (!files.length) return;
    reset();
    if (files.length !== 1 || !/\.pdf$/i.test(files[0].name)) {
      setFile(null);
      setIssue('format');
    } else setFile(withCleanFilename(files[0]));
  }

  function drop(event) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'drop') choose(event.dataTransfer.files);
    else event.dataTransfer.dropEffect = 'copy';
  }

  function enableOcr() {
    reset();
    setOcr(true);
    requestAnimationFrame(() => options.current?.querySelector('select')?.focus());
  }

  async function convert() {
    if (operation.current || !file) return;
    reset();
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    const report = next => { if (!signal.aborted) setProgress(next); };
    report({ phase: 'load' });
    let loaded = false;
    try {
      const { createArchivePdf } = await import('../pdf/archive/archive.js');
      signal.throwIfAborted();
      loaded = true;
      const blob = await createArchivePdf({
        file, signal, dpi, preserve, jpeg, language: ocr ? language : undefined,
        progress: state => report({ phase: 'render', ...state }),
        onSummary: counts => { if (!signal.aborted) setSummary(counts); },
      });
      if (!signal.aborted) {
        setOutput(blob);
        recordToolSuccess();
      }
    } catch (error) {
      if (!signal.aborted) setIssue(loaded ? error.code || 'unsupported' : 'load');
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setProgress(null);
      }
    }
  }

  return <section className="pdf-converter" onDragEnter={drop} onDragOver={drop} onDrop={drop}>
    <input hidden type="file" ref={picker} accept=".pdf,application/pdf"
      onChange={event => { choose(event.target.files); event.target.value = ''; }} />
    <div className="pdf-converter-input">
      {file ? <>
        <FileText aria-hidden="true" />
        <div><strong><bdi>{file.name}</bdi></strong><small>{sizeLabel(file.size, locale)}</small></div>
        <Button onClick={() => picker.current.click()}>{t('更换文件', 'Change file')}</Button>
        <IconButton label={t('移除文件', 'Remove file')} icon={X} onClick={() => { reset(); setFile(null); }} />
      </> : <>
        <Button variant="primary" icon={FileUp} onClick={() => picker.current.click()}>{select}</Button>
        <span>{t('将一个文件拖到这里', 'Drop one file here')}</span>
        <bdi dir="ltr">PDF</bdi>
      </>}
    </div>
    <div className="archive-options" ref={options}>
      <label><input type="checkbox" checked={preserve} onChange={event => { reset(); setPreserve(event.target.checked); }} />
        {t('在兼容页面保留文字和矢量图形', 'Keep text and vectors on compatible pages')}</label>
      <label><input type="checkbox" checked={jpeg} onChange={event => { reset(); setJpeg(event.target.checked); }} />
        {t('用 JPEG 压缩照片（有损）', 'Use JPEG for photos (lossy)')}</label>
      <label><input type="checkbox" checked={ocr} onChange={event => { reset(); setOcr(event.target.checked); }} />
        {t('用 OCR 在图像页添加可搜索文字', 'Add searchable text to image pages with OCR')}</label>
      {ocr && <OcrLanguage value={language} change={value => { reset(); setLanguage(value); }} />}
    </div>
    <div className="pdf-converter-settings">
      <strong>{t('分辨率', 'Resolution')}</strong>
      <Segmented label={t('分辨率', 'Resolution')} value={dpi} items={[150, 200, 300].map(id => ({ id, label: id + ' dpi' }))}
        onChange={value => { if (value !== dpi) { reset(); setDpi(value); } }} />
    </div>
    <p className="pdf-converter-note">{t('请保留原件，以便访问书签、链接、表单、附件和数字签名。',
      'Keep the original for bookmarks, links, forms, attachments and digital signatures.')}</p>
    {issue && <p className="pdf-converter-issue" role="alert">{issue === 'ocr' ?
      t('OCR 未完成，请检查页面或重试。', 'OCR did not finish. Review the page or try again.') :
      issueText(issue, false, t)}</p>}
    {file && <div className="pdf-converter-actions">
      {progress ? <>
        {progress.recognizing ? <div className="pdf-converter-status">
          <RecognitionLoader ocrLoad={progress.ocrLoad} value={progress.done + (progress.fraction || 0)} max={progress.total}>
            {progress.ocrLoad ? t('正在加载本地文字识别…', 'Loading local text recognition…') :
              t('正在识别第 {page} 页…', 'Recognizing page {page}…', { page: formatNumber(progress.done + 1) })}
          </RecognitionLoader>
        </div> : <Status progress={progress} />}
        <Button onClick={reset}>{t('取消', 'Cancel')}</Button></> :
        output ? <>
          <span role="status"><CheckCircle aria-hidden="true" size={18} />{t('转换完成。', 'Conversion complete.')} {sizeLabel(output.size, locale)}</span>
          {preview && <a className="button" href={preview} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} aria-hidden="true" />{t('预览 PDF', 'Preview PDF')}</a>}
          <Button variant="primary" icon={ArrowDownToLine} onClick={() => downloadBlob(output, name)}>
            {t('下载 PDF/A-2b', 'Download PDF/A-2b')}
          </Button>
        </> :
        <Button variant="primary" onClick={convert}>{t('生成 PDF/A-2b', 'Create PDF/A-2b')}</Button>}
    </div>}
    {output && summary && <p className="pdf-converter-note">{t('保留文字 {vector} 页 · 图像 {image} 页 · OCR 识别 {ocr} 页',
      'Pages with original text {vector} · Images {image} · OCR {ocr}', {
        vector: formatNumber(summary.vector), image: formatNumber(summary.image), ocr: formatNumber(summary.recognized),
      })}</p>}
    {output && summary?.imageOnly.length > 0 && <div className="archive-image-only" aria-live="polite">
      <strong>{t('无法搜索文字的页面', 'Pages without searchable text')} · <bdi dir="ltr">{pageRanges(summary.imageOnly, formatNumber)}</bdi></strong>
      {ocr ? <span>{t('OCR 在这些页面上未识别出文字。请检查语言或尝试提高分辨率。',
        'OCR found no text on these pages. Check the language or try a higher resolution.')}</span> :
        <Button onClick={enableOcr}>{t('为这些页面设置 OCR', 'Set up OCR for these pages')}</Button>}
    </div>}
  </section>;
}
