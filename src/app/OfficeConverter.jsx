import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowUp, CheckCircle, ExternalLink, FileUp, FileText, Files, Plus, X } from 'lucide-react';
import { Button, Dialog, IconButton, Segmented, sizeLabel, useBlobUrl, WaitProgress } from '../shared/ui.jsx';
import { downloadBlob, withCleanFilename } from '../shared/io.js';
import { useLocalFiles } from '../shared/use-local-files.js';
import { legacyCopies, officeEditions } from './office/formats.js';
import { recordToolSuccess } from '../shared/tool-success.js';
import { officeBatchLimits, withinOfficeBatch } from './office/batch.js';
import { normalizeDigits } from '../shared/locale-number.js';
import { useLanguage } from '../shared/locale.jsx';
import { Status, issueText } from './PdfConverterShared.jsx';

const formats = Object.keys(officeEditions);
const presentation = ext => ext === 'pptx' || ext === 'odp';
const spreadsheet = ext => ext === 'xlsx' || ext === 'ods';
const slideRange = value => normalizeDigits(value).trim().replace(/[–—−]/g, '-').replace(/[،、]/g, ',').replace(/\s*([,-])\s*/g, '$1');
const validSlides = value => !value || value.split(',').every(part => /^[1-9]\d{0,5}(?:-[1-9]\d{0,5})?$/.test(part));

function confirmOnDevice() {
  const network = navigator.connection;
  return network?.saveData || network?.type === 'cellular' || navigator.userAgentData?.mobile ||
    matchMedia('(max-width: 640px), (pointer: coarse)').matches;
}

function Result({ blob, name, archival, combined = false, compact = false }) {
  const { t, locale } = useLanguage();
  const preview = useBlobUrl(blob);
  return <div className={'pdf-converter-actions office-result' + (compact ? ' compact' : '')}>
    <span role="status"><CheckCircle aria-hidden="true" size={18} />
      {compact ? <bdi>{name}</bdi> : t('转换完成。', 'Conversion complete.')} <bdi dir="ltr">{sizeLabel(blob.size, locale)}</bdi></span>
    {preview && <a className="button" href={preview} target="_blank" rel="noopener noreferrer">
      <ExternalLink size={16} aria-hidden="true" />{t('预览 PDF', 'Preview PDF')}</a>}
    <Button variant={compact ? '' : 'primary'} icon={ArrowDownToLine} onClick={() => downloadBlob(blob, name)}>
      {combined ? t('下载合并的 PDF', 'Download combined PDF') :
        archival ? t('下载 PDF/A-2b', 'Download PDF/A-2b') : t('下载 PDF', 'Download PDF')}
    </Button>
  </div>;
}

export default function OfficeConverter() {
  const { t, locale, direction, formatNumber } = useLanguage();
  const picker = useRef();
  const append = useRef(false);
  const operation = useRef();
  const accepted = useRef(false);
  const nextId = useRef(0);
  const [rows, setRows] = useState([]);
  const [archival, setArchival] = useState(false);
  const defaultFit = document.getElementById('root')?.dataset.officeEdition === 'excel-to-pdf';
  const [fit, setFit] = useState(defaultFit);
  const [slides, setSlides] = useState('plain');
  const [issue, setIssue] = useState('');
  const [combined, setCombined] = useState(null);
  const [progress, setProgress] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const receiving = useLocalFiles('office', files => choose(files, false), () => setIssue(t('文件打开失败', 'Could not open file')));
  const batch = rows.length > 1;
  const finished = rows.length > 0 && rows.every(row => row.blob);
  const sizeLimit = sizeLabel(officeBatchLimits.bytes, locale);
  const batchSize = direction === 'rtl' ? '\u2066' + sizeLimit + '\u2069' : sizeLimit;
  const canPackage = finished && withinOfficeBatch(rows.map(row => row.blob));
  const unsupported = !globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined' ||
    typeof DecompressionStream === 'undefined';
  const firstDownload = t('首次转换会下载约 97 MB 的 LibreOffice 和字体。文件留在此设备上。',
    'The first conversion downloads about 97 MB of LibreOffice and fonts. Your file stays on this device.');
  useEffect(() => () => operation.current?.abort(), []);

  function select(add) {
    append.current = add;
    picker.current.click();
  }

  function cancel() {
    operation.current?.abort();
    operation.current = null;
    setConfirmation(null);
    setProgress(null);
  }

  function updateRows(next) {
    setCombined(null);
    setIssue('');
    setRows(next);
    if (!next.some(row => spreadsheet(row.ext))) setFit(defaultFit);
    if (!next.some(row => presentation(row.ext))) setSlides('plain');
  }

  function choose(files, add) {
    if (!files.length || operation.current) return;
    const existing = add ? rows.map(row => row.file) : [];
    if (existing.length + files.length > officeBatchLimits.files || !withinOfficeBatch([...existing, ...files])) {
      setIssue(t('每批最多选择 {count} 个文件，总大小不能超过 {size}。', 'Choose up to {count} files totaling no more than {size} per batch.',
        { count: formatNumber(officeBatchLimits.files), size: batchSize }));
      return;
    }
    const errors = new Set();
    const chosen = [];
    for (const file of Array.from(files, withCleanFilename)) {
      const ext = /\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase();
      if (!formats.includes(ext)) {
        errors.add(Object.hasOwn(legacyCopies, ext) ?
          t('请先将 {from} 文件另存为 {to} 格式，再选择新副本。', 'Save the {from} file as {to}, then choose the new copy.',
            { from: ext.toUpperCase(), to: legacyCopies[ext] }) : issueText('format', true, t));
      } else chosen.push({ id: ++nextId.current, file, ext, range: '' });
    }
    if (chosen.length) {
      // A replacement starts with the defaults for this converter.
      if (!add) { setFit(defaultFit); setSlides('plain'); }
      updateRows(add ? [...rows, ...chosen] : chosen);
    }
    setIssue([...errors].join(' '));
  }

  function drop(event) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'drop') choose(event.dataTransfer.files, true);
    else event.dataTransfer.dropEffect = progress ? 'none' : 'copy';
  }

  function move(index, offset) {
    const next = [...rows];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    updateRows(next);
  }

  function resetOutput(matches = () => true) {
    updateRows(rows.map(row => matches(row.ext) ? { ...row, blob: null, error: '' } : row));
  }

  function askBeforeDownload(signal) {
    signal.throwIfAborted();
    if (accepted.current || !confirmOnDevice()) return;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      setConfirmation({ accept() {
        signal.removeEventListener('abort', abort);
        accepted.current = true;
        setConfirmation(null);
        resolve();
      } });
    });
  }

  async function run(action) {
    if (operation.current || !rows.length) return;
    setIssue('');
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    const update = next => { if (!signal.aborted) setProgress(next); };
    try {
      if (action !== 'convert') {
        const report = done => update({ action, done });
        report(0);
        const { packOfficeResults, combineOfficeResults } = await import('./office-results.js');
        if (action === 'zip') {
          const zip = await packOfficeResults(rows, signal, report);
          if (!signal.aborted) downloadBlob(zip, archival ? 'PDF-A-2b.zip' : 'PDFs.zip');
        } else {
          const result = await combineOfficeResults(rows, signal, report);
          if (!signal.aborted) setCombined(result);
        }
        return;
      }
      update({ phase: 'load' });
      const [{ convertOffice }, { officeNames, presentationHandout }] = await Promise.all([
        import('./office/convert-office.js'), import('./office-results.js'),
      ]);
      const handout = !archival && slides === 'handout';
      const names = officeNames(rows, archival, handout);
      const resources = batch ? {} : undefined;
      let completed = 0;
      // Keep only one LibreOffice worker in memory. A failed item does not
      // discard earlier PDFs or prevent the next valid document from running.
      for (const [index, row] of rows.entries()) {
        signal.throwIfAborted();
        if (row.blob) { completed++; continue; }
        const progress = state => update({ ...state, index });
        const commit = patch => {
          if (!signal.aborted) setRows(current => current.map(item => item.id === row.id ? { ...item, ...patch } : item));
        };
        progress({ phase: 'load' });
        commit({ error: '' });
        try {
          const converted = await convertOffice({ file: row.file, archival, signal, progress, locale, batch: resources,
            confirmDownload: () => askBeforeDownload(signal),
            singlePageSheets: spreadsheet(row.ext) && fit,
            includeNotes: presentation(row.ext) && slides === 'notes', pageRange: slideRange(row.range),
          });
          const blob = handout && presentation(row.ext) ? await presentationHandout(converted, signal) : converted;
          accepted.current = true;
          commit({ blob, name: names[index] });
          completed++;
        } catch (error) {
          if (signal.aborted) break;
          commit({ error: issueText(error.code, true, t) });
          if (error.code === 'load' || error.code === 'isolation') break;
        }
      }
      if (!signal.aborted && completed === rows.length) recordToolSuccess();
    } catch {
      if (!signal.aborted) setIssue(action === 'zip' ?
        t('无法生成 ZIP，请分别下载文件。', 'Could not create the ZIP. Download each file separately.') :
        action === 'combine' ? t('合并失败，请分别下载 PDF。', 'Could not combine the PDFs. Download them separately.') : issueText('load', true, t));
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setProgress(null);
      }
    }
  }

  const invalid = rows.some(row => !validSlides(slideRange(row.range)));
  const packaging = progress?.action === 'zip' ? t('正在准备 ZIP…', 'Preparing ZIP…') :
    t('正在合并所选页面…', 'Combining selected pages…');
  if (receiving) return <p role="status">{t('正在打开文件', 'Opening document')}</p>;
  return <section className="pdf-converter office-converter" onDragEnter={drop} onDragOver={drop} onDrop={drop}>
    <input hidden type="file" ref={picker} multiple accept={formats.map(ext => '.' + ext).join(',')}
      onChange={event => { choose(event.target.files, append.current); event.target.value = ''; }} />
    <div className="pdf-converter-input">
      {rows.length ? <>
        {batch && <strong>{t('文件顺序', 'File order')} · {formatNumber(rows.length)}</strong>}
        {!batch && <Button disabled={!!progress} onClick={() => select(false)}>{t('更换文件', 'Change file')}</Button>}
        <Button disabled={!!progress} icon={Plus} onClick={() => select(true)}>{t('添加文件', 'Add files')}</Button>
        {batch && <Button disabled={!!progress} onClick={() => updateRows([])}>{t('清空', 'Clear')}</Button>}
      </> : <>
        <Button variant="primary" icon={FileUp} onClick={() => select(false)}>{t('选择 Office 文件', 'Choose an Office file')}</Button>
        <span>{t('或将文件拖到这里', 'Or drop files here')}</span>
        <bdi dir="ltr">{formats.join(' · ').toUpperCase()}</bdi>
      </>}
    </div>
    {rows.length > 0 && <ol className="office-files">
      {rows.map(({ id, file, ext, range, error, blob, name }, index) => <li key={id} aria-current={progress?.index === index ? 'step' : undefined}>
        <div className="office-entry">
          <FileText aria-hidden="true" size={20} />
          <div><strong><bdi>{file.name}</bdi></strong> <small dir="ltr">{sizeLabel(file.size, locale)}</small></div>
          <div className="office-order">
            {batch && <>
              <IconButton icon={ArrowUp} label={t('上移 {name}', 'Move up {name}', { name: file.name })}
                disabled={!!progress || !index} onClick={() => move(index, -1)} />
              <IconButton icon={ArrowDown} label={t('下移 {name}', 'Move down {name}', { name: file.name })}
                disabled={!!progress || index === rows.length - 1} onClick={() => move(index, 1)} />
            </>}
            <IconButton icon={X} label={batch ? t('移除 {name}', 'Remove {name}', { name: file.name }) : t('移除文件', 'Remove file')}
              disabled={!!progress} onClick={() => updateRows(rows.filter(row => row.id !== id))} />
          </div>
        </div>
        {presentation(ext) && <label className="office-range">{t('幻灯片范围', 'Slide range')}
          <input type="text" dir="ltr" value={range} disabled={!!progress} maxLength={512} placeholder={t('全部', 'All') + ' · 1, 3-5'}
            aria-invalid={!validSlides(slideRange(range))}
            onChange={event => updateRows(rows.map(row => row.id !== id ? row : {
              ...row, range: event.target.value, error: '', blob: null,
            }))} />
        </label>}
        {!validSlides(slideRange(range)) && <p className="pdf-converter-issue" role="alert">
          {t('请输入有效的范围，例如 1, 3-5。', 'Enter a valid range, such as 1, 3-5.')}
        </p>}
        {error && <p className="pdf-converter-issue" role="alert">{error}</p>}
        {batch && blob && <Result blob={blob} name={name} archival={archival} compact />}
      </li>)}
    </ol>}
    <div className="pdf-converter-settings">
      <strong>{t('输出格式', 'Output format')}</strong>
      <Segmented label={t('输出格式', 'Output format')} value={archival} items={[
        { id: false, label: 'PDF', disabled: !!progress }, { id: true, label: 'PDF/A-2b', disabled: !!progress },
      ]} onChange={value => {
        if (value === archival) return;
        resetOutput();
        if (value && slides === 'handout') setSlides('plain');
        setArchival(value);
      }} />
    </div>
    {rows.some(row => spreadsheet(row.ext)) && <>
      <label className="office-option"><input type="checkbox" checked={fit} disabled={!!progress}
        onChange={event => { resetOutput(spreadsheet); setFit(event.target.checked); }} />
        {t('每张工作表缩放到一页', 'Fit each sheet to one page')}</label>
      {fit && <p className="pdf-converter-note office-warning">
        {t('可能包含隐藏的工作表和打印区域以外的数据。分享前请检查 PDF。',
          'Hidden sheets and data outside print areas may be included. Check the PDF before sharing.')}
      </p>}
    </>}
    {rows.some(row => presentation(row.ext)) && <>
      <label className="office-option">
        <input type="checkbox" checked={slides === 'notes'} disabled={!!progress}
          onChange={event => { resetOutput(presentation); setSlides(event.target.checked ? 'notes' : 'plain'); }} />
        {t('包含演讲者备注', 'Include speaker notes')}
      </label>
      {!archival && <label className="office-option">
        <input type="checkbox" checked={slides === 'handout'} disabled={!!progress}
          onChange={event => { resetOutput(presentation); setSlides(event.target.checked ? 'handout' : 'plain'); }} />
        {t('讲义 · 每页两张幻灯片，不含备注', 'Handout · 2 slides per page, no notes')}
      </label>}
    </>}
    {!accepted.current && !progress && <p className="pdf-converter-note">{firstDownload}</p>}
    {(issue || unsupported) && <p className="pdf-converter-issue" role="alert">{unsupported ? issueText('isolation', true, t) : issue}</p>}
    {rows.length > 0 && !unsupported && <div className="pdf-converter-actions">
      {progress ? <>
        {progress.action ? <div className="pdf-converter-status"><span role="status">{packaging}</span>
          <WaitProgress label={packaging} phase={progress.action} value={progress.done} max={rows.length} /></div> :
          <div className="office-current">
            {batch && progress.index != null && <div><bdi dir="ltr">{formatNumber(progress.index + 1)} / {formatNumber(rows.length)}</bdi> · <bdi>{rows[progress.index].file.name}</bdi></div>}
            <Status progress={progress} key={progress.index} />
          </div>}
        <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
      </> : !finished ?
        <Button variant="primary" disabled={invalid} onClick={() => run('convert')}>
          {archival ? t('生成 PDF/A-2b', 'Create PDF/A-2b') : t('转换为 PDF', 'Convert to PDF')}
        </Button> : batch && !canPackage ?
        <p className="pdf-converter-issue" role="alert">
          {t('生成的 PDF 总大小超过 {size}。请分别下载或分成更小的批次。',
            'The PDFs total more than {size}. Download them separately or use smaller batches.', { size: batchSize })}
        </p> : batch ? <>
        <Button variant="primary" icon={ArrowDownToLine} onClick={() => run('zip')}>{t('下载 ZIP', 'Download ZIP')}</Button>
        {!archival && !combined && <Button icon={Files} onClick={() => run('combine')}>{t('合并 PDF', 'Merge PDFs')}</Button>}
      </> : <Result blob={rows[0].blob} name={rows[0].name} archival={archival} />}
    </div>}
    {combined && <Result blob={combined} name="combined.pdf" combined />}
    {finished && <p className="pdf-converter-note">
      {t('分享前请核对字体、分页和打印区域。', 'Check fonts, page breaks and print areas before sharing.')}{' '}
      {t('部分链接内容可能缺失。转换时不会读取外部文件。', 'Some linked content may be missing. External files are never fetched.')}
    </p>}
    {confirmation && <Dialog title={t('下载并转换', 'Download and convert')} dismiss={cancel} className="office-confirm">
      <p>{firstDownload}</p>
      <p>{t('流量有限时请使用 Wi-Fi。大文件需要更多内存。', 'Use Wi-Fi if data is limited. Large files need more memory.')}</p>
      <div className="pdf-converter-actions">
        <Button variant="primary" onClick={confirmation.accept}>{t('下载并转换', 'Download and convert')}</Button>
        <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
      </div>
    </Dialog>}
  </section>;
}
