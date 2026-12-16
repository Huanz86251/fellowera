import { useEffect, useMemo, useRef, useState } from 'react';
import { WandSparkles } from 'lucide-react';
import { createDocumentClient } from '../data/client.js';
import { nonFiniteLiterals } from '../data/json-intake-repair.js';
import { countJsonLines } from '../data/json-lines-intake.js';
import { readStructuredText } from '../data/json-text.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { DuplicateKeyDetails, EncodingFailure, ReaderFailure } from '../reader/ReaderFeedback.jsx';
import { StructuredDiagnostic } from '../reader/StructuredDiagnostic.jsx';

const intakeChoices = new Set(['json-intake-encoding', 'json-intake-expected-lines', 'json-intake-array-size']);
const encodingOptions = [
  ['utf-8', 'UTF-8'], ['utf-16le', 'UTF-16LE'], ['utf-16be', 'UTF-16BE'], ['iso-8859-1', 'ISO-8859-1 (Latin-1)'], ['gbk', 'GBK'],
];

function syntaxMessage(kind, t) {
  switch (kind) {
    case 'comma': return t('此处前面缺少逗号。', 'A comma is missing before this position.');
    case 'colon': return t('字段名后缺少冒号。', 'A colon is missing after the field name.');
    case 'trailing-comma': return t('最后一项后多了逗号。', 'There is an extra comma after the last item.');
    case 'end': return t('文件在 JSON 内容完成前结束。', 'The file ended before the JSON was complete.');
    case 'string': return t('请检查文字两端的引号。', 'Check that the text is enclosed in matching quotation marks.');
    default: return t('请检查此处的 JSON 语法。', 'Check the JSON syntax at this position.');
  }
}

export function DuplicateKeysNotice({ duplicates, onDismiss }) {
  const { t } = useLanguage();
  return <>
    <DuplicateKeyDetails duplicates={duplicates} />
    <p>{t('未编辑时下载的原格式副本保留全部字段。已编辑或转换的副本使用显示的值。',
      'An unedited copy in the original format keeps every field. Edited or converted copies use the displayed values.')}</p>
    {onDismiss && <Button onClick={onDismiss}>{t('关闭', 'Close')}</Button>}
  </>;
}

export function RecoveryDialog(props) {
  if (intakeChoices.has(props.issue)) return <IntakeChoice {...props} />;
  return props.largeRepair ? <LargeJsonRepair {...props} /> : <JsonRepair {...props} />;
}

function JsonSyntaxNotice({ details }) {
  const { t, formatNumber } = useLanguage();
  return <p>{t('第 {line} 行，第 {column} 列。', 'Line {line}, column {column}.', {
    line: formatNumber(details.line), column: formatNumber(details.column),
  })} {syntaxMessage(details.kind, t)}</p>;
}

function LargeJsonRepair({ file, details, onClose, onOpen }) {
  const { t, direction } = useLanguage();
  const picker = useRef(null);
  const retry = useRef(null);
  return <Dialog className="structured-dialog" dir={direction} title={t('这份 JSON 需要修复', 'This JSON needs a repair')}
    description={<bdi>{file.name}</bdi>} dismiss={onClose} initialFocus={retry}>
    {details?.line !== undefined && <JsonSyntaxNotice details={details} />}
    <p>{t('请在文本编辑器中修正 JSON，然后选择修正后的文件。', 'Correct the JSON in a text editor, then choose the corrected file.')}</p>
    <input ref={picker} type="file" hidden accept=".json,.txt,application/json" onChange={(event) => {
      const input = event.currentTarget;
      const replacement = input.files[0];
      input.value = '';
      if (replacement) onOpen(replacement, 'json');
    }} />
    <div className="dialog-actions">
      <Button onClick={onClose}>{t('关闭', 'Close')}</Button>
      <Button ref={retry} variant="primary" onClick={() => picker.current?.click()}>{t('重试打开文件', 'Retry opening file')}</Button>
    </div>
  </Dialog>;
}

function IntakeChoice({ file, issue, details, onClose, onOpen }) {
  const { t, direction, formatNumber } = useLanguage();
  const [encoding, setEncoding] = useState('');
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const worker = useRef(null);
  const chooseEncoding = issue === 'json-intake-encoding';
  const chooseJson = issue === 'json-intake-expected-lines';
  const encodingLabel = t('文件编码', 'File encoding');
  const title = chooseEncoding ? t('选择文本编码', 'Choose a text encoding') : chooseJson ?
    t('检测到一个 JSON 文档', 'Detected a JSON document') : t('将大型 JSON 数组打开为记录', 'Open a large JSON array as records');
  useEffect(() => () => { worker.current?.close(); worker.current = null; }, []);

  async function convert() {
    if (worker.current) return;
    const client = createDocumentClient();
    worker.current = client;
    setProgress({ read: 0, total: file.size });
    setError(null);
    try {
      const result = await client.call('convert-json-array', { file, encoding: details?.encoding }, setProgress);
      if (worker.current === client) onOpen(result.file, 'lines', undefined, { exactLines: true, encoding: 'utf-8' });
    } catch (failure) {
      if (worker.current === client && failure.name !== 'AbortError') setError(failure);
    } finally {
      if (worker.current === client) {
        worker.current = null;
        client.close();
        setProgress(null);
      }
    }
  }

  return <Dialog className="structured-dialog" dir={direction} title={title} description={<bdi>{file.name}</bdi>} dismiss={onClose}>
    {chooseEncoding ? <>
      <p>{t('无法用当前编码读取此文件。请选择保存文件时使用的编码。',
        'The file could not be read with the current encoding. Choose the encoding used to save the file.')}</p>
      <label className="field">{encodingLabel}
        <select aria-label={encodingLabel} dir="ltr" value={encoding} onChange={(event) => setEncoding(event.target.value)}>
          <option value="" disabled>{t('选择文本编码', 'Choose a text encoding')}</option>
          {encodingOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </> : chooseJson ? <p>{t('此文件包含一个跨多行的 JSON 值。按 JSON 打开可保留它的结构。',
      'This file contains one JSON value across multiple lines. Open it as JSON to keep its structure.')}</p> :
      <p>{t('此数组超出 48 MiB 的 JSON 打开上限。可在本机将每个数组项转换为一条 JSONL 记录。',
        'This array exceeds the 48 MiB JSON opening limit. Convert each array item to one JSONL record on this device.')}</p>}
    {progress && <Loader value={progress.read} max={progress.total}>{t('正在转换为 JSONL 记录…', 'Converting to JSONL records…')}</Loader>}
    {error && <div className="error-text" role="alert">
      {error.details?.record !== undefined && <p>{t('无法转换第 {record} 项。请检查这一项并重试。',
        'Item {record} could not be converted. Check this item and try again.', { record: formatNumber(error.details.record) })}</p>}
      <ReaderFailure error={error} fallback={t('无法转换此数组。', 'The array could not be converted.')} />
    </div>}
    {chooseEncoding && <StructuredDiagnostic><EncodingFailure encoding={details?.encoding} /></StructuredDiagnostic>}
    <div className="dialog-actions">
      <Button onClick={onClose}>{t('关闭', 'Close')}</Button>
      {chooseEncoding ? <Button variant="primary" disabled={!encoding}
        onClick={() => onOpen(file, 'json', undefined, { encoding })}>{t('按所选编码打开', 'Open with selected encoding')}</Button> : chooseJson ? <>
        <Button onClick={() => onOpen(file, 'lines', undefined, { exactLines: true })}>{t('按 JSONL 打开', 'Open as JSONL')}</Button>
        <Button variant="primary" onClick={() => onOpen(file, 'json')}>{t('按 JSON 打开', 'Open as JSON')}</Button>
      </> : <Button variant="primary" disabled={Boolean(progress)} onClick={convert}>{t('转换并按 JSONL 打开', 'Convert and open as JSONL')}</Button>}
    </div>
  </Dialog>;
}

function placeErrorSelection(editor, original, details) {
  if (!editor || !Number.isInteger(details?.offset)) return;
  const offset = original.slice(0, details.offset).replace(/\r\n?/gu, '\n').length;
  const width = editor.value.codePointAt(offset) > 0xffff ? 2 : 1;
  editor.focus({ preventScroll: true });
  editor.setSelectionRange(offset, Math.min(editor.value.length, offset + width));
  const lineHeight = parseFloat(getComputedStyle(editor).lineHeight);
  if (Number.isFinite(lineHeight)) editor.scrollTop = Math.max(0, (details.line - 1) * lineHeight - editor.clientHeight / 3);
}

function JsonRepair({ file, reason, details, encoding, resume, onClose, onOpen }) {
  const { t, direction, formatNumber } = useLanguage();
  const [original, setOriginal] = useState(resume?.original ?? null);
  const [sourceEncoding, setSourceEncoding] = useState(encoding);
  const [draft, setDraft] = useState(resume?.draft ?? '');
  const [suggested, setSuggested] = useState(resume?.suggested ?? false);
  const [nonFinite, setNonFinite] = useState(resume?.nonFinite ?? '');
  const [repairNote, setRepairNote] = useState(resume?.repairNote ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const worker = useRef(null);
  const editor = useRef(null);
  const located = useRef(false);
  const revised = draft !== (original ?? '');
  const empty = !draft.trim();
  const lines = useMemo(() => countJsonLines(original) > 0, [original]);
  const literals = useMemo(() => nonFiniteLiterals(draft), [draft]);
  const nonFiniteLabel = t('有 {count} 个非有限数值，JSON 不支持这些值。请选择替换方式。',
    'JSON does not support these {count} non-finite values. Choose how to replace them.', { count: formatNumber(literals.length) });
  const reading = original === null && !error;
  const title = reading ? t('打开文件', 'Open file') : lines ?
    t('识别到多条 JSONL 记录', 'Detected multiple JSONL records') : t('这份 JSON 需要修复', 'This JSON needs a repair');

  useEffect(() => {
    const lifetime = new AbortController();
    if (resume?.original == null) readStructuredText(file, { encoding, signal: lifetime.signal }).then(({ text, encoding: selected }) => {
      if (lifetime.signal.aborted) return;
      setSourceEncoding(selected);
      setOriginal(text);
      setDraft(text);
    }, (failure) => { if (!lifetime.signal.aborted) setError(failure); });
    return () => { lifetime.abort(); worker.current?.close(); worker.current = null; };
  }, [file, resume, encoding]);
  useEffect(() => {
    if (!details || original === null || !editor.current || located.current || revised) return;
    located.current = true;
    if (document.activeElement === editor.current.closest('dialog')?.querySelector('.dialog-heading button'))
      placeErrorSelection(editor.current, original, details);
  }, [details, original, revised]);
  async function repair() {
    if (busy) return;
    const client = worker.current ??= createDocumentClient();
    setBusy(true);
    setError(null);
    try {
      const repaired = await client.call('repair-intake', { text: draft, nonFinite });
      if (worker.current !== client) return;
      setDraft(repaired);
      setSuggested(true);
      setRepairNote(literals.length ? { count: literals.length, policy: nonFinite } : null);
    } catch (failure) {
      if (failure.name !== 'AbortError') setError(failure);
    } finally { if (worker.current === client) setBusy(false); }
  }
  function open(hint) {
    const type = hint === 'json' ? 'application/json' : 'application/x-ndjson';
    const utf8Copy = revised || hint === 'lines' && sourceEncoding && sourceEncoding !== 'utf-8';
    onOpen(utf8Copy ? new File([draft], file.name, { type, lastModified: file.lastModified }) : file, hint,
      { original, draft, suggested, nonFinite, repairNote }, { encoding: utf8Copy ? 'utf-8' : sourceEncoding, exactLines: hint === 'lines' });
  }

  return <Dialog wide className="structured-dialog" dir={direction} title={title}
    description={<bdi>{file.name}</bdi>} dismiss={onClose}>
    {!reading && !lines && details?.line !== undefined && <div className="edit-toolbar">
      <JsonSyntaxNotice details={details} />
      <Button disabled={revised || busy} onClick={() => placeErrorSelection(editor.current, original, details)}>{t('定位错误', 'Go to error')}</Button>
    </div>}
    {!reading && !lines && reason && <StructuredDiagnostic message={reason} />}
    {reading ? <Loader>{t('正在读取原文…', 'Reading original text…')}</Loader> : <>
      <div className="edit-toolbar">
        <label htmlFor="recovery-content">{suggested ? t('建议稿，可继续修改', 'Suggested draft · You can edit it') : t('可编辑的原文', 'Editable original text')}</label>
        {(!lines || revised) && <Button icon={WandSparkles} onClick={repair} disabled={busy || empty || Boolean(literals.length && !nonFinite)}>{t('建议修复', 'Suggest a repair')}</Button>}
      </div>
      {literals.length > 0 && <label className="field">{nonFiniteLabel}
        <select aria-label={nonFiniteLabel} value={nonFinite} disabled={busy} onChange={(event) => setNonFinite(event.target.value)}>
          <option value="" disabled>{t('选择替换方式', 'Choose a replacement')}</option>
          <option value="string">{t('替换为字符串', 'Replace with strings')}</option>
          <option value="null">{t('替换为 null', 'Replace with null')}</option>
        </select>
      </label>}
      {repairNote && <p role="status">{repairNote.policy === 'null' ?
        t('建议稿已将 {count} 个非有限数值替换为 null。', 'The suggested draft replaces {count} non-finite values with null.', { count: formatNumber(repairNote.count) }) :
        t('建议稿已将 {count} 个非有限数值替换为字符串。', 'The suggested draft replaces {count} non-finite values with strings.', { count: formatNumber(repairNote.count) })}</p>}
      <textarea ref={editor} className="code-editor" dir="ltr" id="recovery-content" value={draft} maxLength={1_000_000} spellCheck={false} wrap="off" disabled={busy}
        style={{ lineHeight: 1.55 }} onChange={(event) => { setDraft(event.target.value); setError(null); setRepairNote(null); }} />
      {suggested && draft !== original && <details className="repair-original">
        <summary>{t('查看原文以对照', 'Compare with original text')}</summary><pre dir="ltr">{original}</pre>
      </details>}
    </>}
    {busy && <Loader>{t('正在准备…', 'Preparing…')}</Loader>}
    {error && <div className="error-text structured-error" role="alert"><ReaderFailure error={error}
      fallback={t('无法读取原文', 'Original text unavailable')} /></div>}
    <div className="dialog-actions">
      <Button onClick={onClose}>{t('关闭', 'Close')}</Button>
      <Button variant={lines ? 'primary' : undefined} disabled={reading || busy} onClick={() => open('lines')}>
        {t('按 JSONL 打开', 'Open as JSONL')}
      </Button>
      <Button variant={lines ? undefined : 'primary'} disabled={busy || empty || !revised} onClick={() => open('json')}>
        {t('打开这份修订版', 'Open revised copy')}
      </Button>
    </div>
  </Dialog>;
}
