import { useEffect, useState } from 'react';
import { ArrowDownToLine, ClipboardPaste, Copy } from 'lucide-react';
import { readFormatterPreview } from '../data/formatter-preview.js';
import { Button, DownloadCopyNotice, Loader, Segmented, useFocusRequest, useRemote } from '../shared/ui.jsx';
import { copyText, documentCopyFilename, saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { SourceText } from './Source.jsx';

export function FormatterPaste({ onText, onFiles, disabled, inline = false }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [input, focusInput] = useFocusRequest();
  const [trigger, focusTrigger] = useFocusRequest();
  function finish() { setOpen(false); setText(''); }
  function submit(value) {
    if (!value.trim()) return;
    onText(value);
    finish();
  }
  return <>
    <Button ref={trigger} icon={ClipboardPaste} disabled={disabled} aria-expanded={inline ? undefined : open} onClick={() => {
      if (inline) focusInput();
      else if (open) finish();
      else { setOpen(true); focusInput(); }
    }}>{t('粘贴 JSON', 'Paste JSON')}</Button>
    {(inline || open) && <form className="formatter-paste" onSubmit={(event) => { event.preventDefault(); submit(text); }}
      onKeyDown={(event) => { if (!inline && event.key === 'Escape') { finish(); focusTrigger(); } }}>
      <textarea ref={input} className="code-editor" dir="ltr" spellCheck={false}
        placeholder={inline ? t('粘贴 JSON', 'Paste JSON') + '  ·  {"id": 42, "tags": ["a", "b"]}' : undefined}
        aria-label={t('粘贴的内容', 'Pasted content')} value={text} onChange={(event) => setText(event.target.value)}
        onPaste={(event) => {
          if (event.clipboardData.files.length) {
            event.preventDefault();
            onFiles(event.clipboardData.files);
            finish();
            return;
          }
          // Paste into a draft like a normal editor. Only a complete replacement opens immediately.
          const field = event.currentTarget;
          if (field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return;
          const value = event.clipboardData.getData('text/plain');
          if (value.trim()) { event.preventDefault(); submit(value); }
        }} />
      {(!inline || text.trim()) && <button type="submit" className="button primary" disabled={!text.trim()}>
        {t('打开这段内容', 'Open pasted content')}
      </button>}
    </form>}
  </>;
}

function FormatText({ blob, encoding, label, error }) {
  const { t } = useLanguage();
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!blob) return;
    let current = true;
    readFormatterPreview(blob, encoding).then((excerpt) => { if (current) setPreview({ blob, encoding, ...excerpt }); },
      () => { if (current) setPreview({ blob, encoding, failed: true }); });
    return () => { current = false; };
  }, [blob, encoding]);
  const excerpt = preview?.blob === blob && preview?.encoding === encoding ? preview : null;
  return <section className="formatter-text" aria-label={label}>
    <h2>{label}</h2>
    <div className="pane-scroll">
      {error ? <div className="error-text" role="alert"><StructuredDiagnostic message={error} /></div> :
        excerpt?.failed ? <p role="alert">{t('无法读取原文', 'Original text unavailable')}</p> :
        excerpt ? <>
          {excerpt.truncated && <p className="muted">{t('显示前 64 KiB。', 'Showing the first 64 KiB.')}</p>}
          <SourceText text={excerpt.text} wrap label={label} />
        </> :
        <Loader>{t('正在读取原文…', 'Reading original text…')}</Loader>}
    </div>
  </section>;
}

export function JsonFormatter({ session, info, report, onPasteText, onPasteFiles, writing }) {
  const { t, direction, formatNumber } = useLanguage();
  const lines = info.mode === 'lines';
  const [format, setFormat] = useState('pretty');
  const [indent, setIndent] = useState('2');
  const [delivering, setDelivering] = useState(false);
  const [copying, setCopying] = useState(false);
  const result = useRemote(session.client, 'convert', [info.revision, format, indent].join(':'),
    { scope: 'file', format, indent: indent === 'tab' ? indent : Number(indent) });
  const blob = result.value?.blob;
  async function copy() {
    setCopying(true);
    try {
      await copyText(async () => {
        const text = await blob.text();
        session.signal.throwIfAborted();
        return text;
      }, { allowFallback: () => !session.signal.aborted });
      if (!session.signal.aborted) report(t('已复制', 'Copied'));
    } catch {
      if (!session.signal.aborted) report(t('无法复制原文。请选中文字后手动复制。', 'Could not copy the original text. Select and copy it manually.'), true);
    } finally { if (!session.signal.aborted) setCopying(false); }
  }
  async function download() {
    const name = documentCopyFilename(info.name, lines ? '.jsonl' : '.json');
    setDelivering(true);
    try {
      const delivery = await saveCopy(name, blob.size, () => blob, session.signal);
      report(<DownloadCopyNotice name={name} written={delivery === 'written'} />);
    } catch (error) {
      if (error.name !== 'AbortError') report(<StructuredDiagnostic message={error.message} />, true);
    } finally { if (!session.signal.aborted) setDelivering(false); }
  }
  const formatted = t('格式化 JSON', 'Format JSON');
  return <section className="json-formatter" aria-label={formatted} dir={direction}>
    <div className="formatter-tools">
      <FormatterPaste onText={onPasteText} onFiles={onPasteFiles} disabled={writing} />
      <Segmented label={t('文件格式', 'File format')} value={format} onChange={setFormat} items={[
        { id: 'pretty', label: lines ? t('JSONL · 带分隔空格', 'JSONL · Spaced') : formatted },
        { id: 'compact', label: lines ? t('JSONL · 紧凑排版', 'JSONL · Compact') : t('JSON · 紧凑排版', 'JSON · Compact') },
      ]} />
      {!lines && <label>{t('缩进', 'Indentation')}
        <select value={indent} disabled={format === 'compact'} onChange={(event) => setIndent(event.target.value)}>
          <option value="2">{formatNumber(2)}</option><option value="4">{formatNumber(4)}</option><option value="tab">Tab</option>
        </select>
      </label>}
      <Button icon={Copy} variant="primary" disabled={!blob || copying} onClick={copy}>{t('复制', 'Copy')}</Button>
      <Button icon={ArrowDownToLine} disabled={!blob || delivering} onClick={download}>
        {lines ? t('下载 JSONL', 'Download JSONL') : t('下载 JSON', 'Download JSON')}
      </Button>
    </div>
    <div className="formatter-panes">
      <FormatText blob={session.file} encoding={info.encoding} label={t('原文', 'Original text')} />
      <FormatText blob={blob} label={t('格式化结果', 'Formatted result')} error={result.error} />
    </div>
  </section>;
}
