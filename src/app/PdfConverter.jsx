import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, CheckCircle, ExternalLink, FileUp, FileText, X } from 'lucide-react';
import { DownloadProgress } from '../shared/DownloadProgress.jsx';
import { Button, WaitProgress, IconButton, Segmented, sizeLabel, useBlobUrl } from '../shared/ui.jsx';
import { downloadBlob, fitSuggestedFilename, withCleanFilename } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import './pdf-converter.css';

function issueText(code, office, t) {
  switch (code) {
    case 'format': return office ? t('请选择一份 DOCX、XLSX 或 PPTX 文件。', 'Choose one DOCX, XLSX or PPTX file.')
      : t('请选择一份 PDF 文件。', 'Choose one PDF file.');
    case 'large': return t('文件太大，无法在此设备上转换。请尝试较小的文件。', 'This file is too large for local conversion. Try a smaller file.');
    case 'protected': return t('文件受保护。请打开你有权转换且已解除保护的副本。', 'This file is protected. Open an unprotected copy you have permission to convert.');
    case 'isolation': return t('请使用开启跨源隔离的新版浏览器运行 LibreOffice。', 'Use a current browser with cross-origin isolation enabled to run LibreOffice.');
    case 'load': return t('无法加载本地转换器。请检查网络后重试。', 'The local converter could not load. Check your connection and try again.');
    case 'timeout': return t('转换超时。请尝试较小的文件。', 'Conversion took too long. Try a smaller file.');
    default: return t('无法转换。请检查文件是否能正常打开，尝试另存副本后重试。',
      'This document could not be converted. Check that it opens correctly and try saving a new copy.');
  }
}

function Status({ progress }) {
  const { t, formatNumber } = useLanguage();
  const [startedAt] = useState(() => performance.now());
  const { phase, done, total } = progress;
  const label = phase === 'download' ? t('正在下载 LibreOffice 和字体…', 'Downloading LibreOffice and fonts…') :
    phase === 'load' ? t('正在加载转换器…', 'Loading converter…') :
    phase === 'start' ? t('正在启动 LibreOffice…', 'Starting LibreOffice…') :
    phase === 'render' ? t('第 {done} 页，共 {total} 页', 'Page {done} of {total}', {
      done: formatNumber(Math.min(done + 1, total)), total: formatNumber(total),
    }) : t('正在转换…', 'Converting…');
  return <div className="pdf-converter-status">
    {phase === 'download' ? <DownloadProgress label={label} progress={progress} startedAt={startedAt} /> : <>
      <span role="status">{label}</span>
      <WaitProgress label={label} phase={phase} startedAt={startedAt} value={done} max={total} />
    </>}
  </div>;
}

export default function PdfConverter({ input }) {
  const { t, locale } = useLanguage();
  const office = input === 'office';
  const picker = useRef();
  const operation = useRef();
  const [file, setFile] = useState(null);
  const [issue, setIssue] = useState('');
  const [dpi, setDpi] = useState(200);
  const [archival, setArchival] = useState(!office);
  const [progress, setProgress] = useState(null);
  const [output, setOutput] = useState(null);
  const preview = useBlobUrl(output);
  const name = file && fitSuggestedFilename(file.name.replace(/\.[^.]*$/, '') || 'document',
    archival ? '-pdfa-2b.pdf' : '.pdf');
  const unsupported = office && (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined' ||
    typeof DecompressionStream === 'undefined');
  const select = office ? t('选择 Office 文件', 'Choose an Office file') : t('选择 PDF', 'Choose a PDF');
  useEffect(() => () => operation.current?.abort(), []);

  function reset() {
    operation.current?.abort();
    operation.current = null;
    setIssue('');
    setOutput(null);
    setProgress(null);
  }

  function choose(files) {
    if (!files.length) return;
    reset();
    const pattern = office ? /\.(?:docx|xlsx|pptx)$/i : /\.pdf$/i;
    if (files.length !== 1 || !pattern.test(files[0].name)) {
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
      const engine = office ? await import('./office/convert-office.js') : await import('../pdf/archive/archive.js');
      signal.throwIfAborted();
      loaded = true;
      const blob = office ? await engine.convertOffice({ file, signal, archival, progress: report }) :
        await engine.createArchivePdf({ file, signal, dpi, progress: state => report({ phase: 'render', ...state }) });
      if (!signal.aborted) setOutput(blob);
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
    <input hidden type="file" ref={picker} accept={office ? '.docx,.xlsx,.pptx' : '.pdf,application/pdf'}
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
        <bdi dir="ltr">{office ? 'DOCX · XLSX · PPTX' : 'PDF'}</bdi>
      </>}
    </div>
    <div className="pdf-converter-settings">
      <strong>{office ? t('输出格式', 'Output format') : t('分辨率', 'Resolution')}</strong>
      {office ? <Segmented label={t('输出格式', 'Output format')} value={archival} items={[
        { id: false, label: 'PDF' }, { id: true, label: 'PDF/A-2b' },
      ]} onChange={value => { if (value !== archival) { reset(); setArchival(value); } }} /> :
      <Segmented label={t('分辨率', 'Resolution')} value={dpi} items={[150, 200, 300].map(id => ({ id, label: id + ' dpi' }))}
        onChange={value => { if (value !== dpi) { reset(); setDpi(value); } }} />}
    </div>
    <p className="pdf-converter-note">{office ?
      t('首次转换会下载约 100 MB 的 LibreOffice 和字体。文件留在此设备上。', 'The first conversion downloads about 100 MB of LibreOffice and fonts. Your file stays on this device.') :
      t('每页都会变为图像，文字将无法搜索，链接、附件、交互式表单和数字签名也会丢失。请保留原件。',
        'Each page becomes an image. Searchable text, clickable links, attachments, interactive fields and digital signatures are lost. Keep the original.')}</p>
    {(issue || unsupported) && <p className="pdf-converter-issue" role="alert">{issueText(unsupported ? 'isolation' : issue, office, t)}</p>}
    {file && !unsupported && <div className="pdf-converter-actions">
      {progress ? <><Status progress={progress} /><Button onClick={reset}>{t('取消', 'Cancel')}</Button></> :
        output ? <>
          <span role="status"><CheckCircle aria-hidden="true" size={18} />{t('转换完成。', 'Conversion complete.')} {sizeLabel(output.size, locale)}</span>
          {preview && <a className="button" href={preview} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} aria-hidden="true" />{t('预览 PDF', 'Preview PDF')}</a>}
          <Button variant="primary" icon={ArrowDownToLine} onClick={() => downloadBlob(output, name)}>
            {archival ? t('下载 PDF/A-2b', 'Download PDF/A-2b') : t('下载 PDF', 'Download PDF')}
          </Button>
        </> :
        <Button variant="primary" onClick={convert}>{archival ? t('生成 PDF/A-2b', 'Create PDF/A-2b') : t('转换为 PDF', 'Convert to PDF')}</Button>}
    </div>}
    {office && output && <p className="pdf-converter-note">
      {t('分享前请核对字体、分页和打印区域。', 'Check fonts, page breaks and print areas before sharing.')}{' '}
      {t('部分链接内容可能缺失。转换时不会读取外部文件。', 'Some linked content may be missing. External files are never fetched.')}
    </p>}
  </section>;
}
