import { isCompositionKey } from '../shared/keyboard.js';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Braces, CodeXml, WandSparkles } from 'lucide-react';
import { Button, Dialog, WaitProgress, useFocusRequest } from '../shared/ui.jsx';
import { StructuredIssue } from '../data/diagnostics.js';
import { boundedEditText, formatJson, kindOf, limits, parseDraftJson, parseJson } from '../data/json.js';
import { xmlPreview } from './xml.js';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDecimal } from '../shared/locale-number.js';
import { preserveTextBreaks, textareaText } from '../shared/textarea-text.js';
import { ReaderFailure } from './ReaderFeedback.jsx';

function numberDraft(value, locale) {
  const token = normalizeDecimal(value, locale);
  try { if (kindOf(parseJson(token)) === 'number') return token; } catch { /* The input needs one valid number. */ }
  throw new StructuredIssue('draft-number', 'Enter a valid number.');
}

export function EditDialog({ draft, session, onDraftChange, close, save, repair }) {
  const { t, locale, direction } = useLanguage();
  const titles = { append: t('新增记录', 'Add a record'), add: t('添加内容', 'Add child'), rename: t('改字段名称', 'Rename field'),
    remove: t('删除内容', 'Remove value'), set: t('修改内容', 'Edit value'), xml: t('编辑 XML', 'Edit XML') };
  const { action, target, title, initial, kind } = draft;
  const field = action === 'rename' || (action === 'add' && kind === 'object');
  const needsText = action !== 'rename' && action !== 'remove';
  const simpleAllowed = action === 'set' && ['string', 'number', 'boolean'].includes(kind);
  const initialName = action === 'rename' ? target.path.at(-1) : '';
  const [simple, setSimple] = useState(simpleAllowed);
  const [text, setText] = useState(() => simpleAllowed && kind === 'string' ? parseJson(initial) : initial ?? '');
  const initialText = useRef(text);
  const textAtSimpleStart = useRef(text);
  const [name, setName] = useState(initialName);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const [valueRef, focusValue] = useFocusRequest();
  const fieldRef = useRef(null);
  const errorId = useId();
  const fieldError = ['field-exists', 'field-unchanged'].includes(error?.issue);
  const valueError = Boolean(error && !fieldError && needsText);
  const xml = action === 'xml';
  const valueLabel = simple ? kind === 'string' ? t('文字内容', 'Text value') : kind === 'number' ? t('数字', 'Number') :
    t('选项', 'Boolean value') : xml ? 'XML' : t('JSON 内容', 'JSON value');
  const hasDraft = name !== initialName || needsText && text !== (simple ? initialText.current : initial ?? '');
  useLayoutEffect(() => {
    if (!hasDraft || !onDraftChange) return;
    onDraftChange(session, true);
    return () => onDraftChange(session, false);
  }, [session, hasDraft, onDraftChange]);

  function draftText() {
    if (xml) return JSON.stringify(text);
    if (!simple) return text;
    if (kind === 'string') return JSON.stringify(text);
    return kind === 'number' ? numberDraft(text, locale) : text;
  }
  function switchInput() {
    try {
      if (simple) {
        setText(draftText());
      } else {
        const value = parseDraftJson(text);
        if (kindOf(value) !== kind) throw new StructuredIssue('draft-type', 'This draft uses a different type. Continue editing it as JSON.');
        if (kind === 'string') textAtSimpleStart.current = value;
        setText(kind === 'string' ? value : formatJson(value));
      }
      setSimple(!simple);
      setError(null);
      focusValue();
    } catch (failure) { setError(failure); }
  }
  function format() {
    try {
      if (xml) setText(xmlPreview(text));
      else {
        const formatted = boundedEditText(parseDraftJson(text));
        if (formatted === null) throw new StructuredIssue('draft-size', 'The formatted draft exceeds the editor size limit.');
        setText(formatted);
      }
      setError(null);
    } catch (failure) { setError(failure); }
  }
  async function suggest() {
    setPending(true);
    setError(null);
    try { setText(await repair(text)); focusValue(); }
    catch (failure) { setError(failure); }
    finally { setPending(false); }
  }
  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (xml) xmlPreview(text);
      const edit = { action: xml ? 'set' : action, text: needsText ? draftText() : undefined, name };
      await save(target, edit);
    } catch (failure) {
      if (failure.name !== 'AbortError') setError(failure);
    } finally { setPending(false); }
  }
  const plainText = simple && kind === 'string';
  const valueProps = { id: 'draft-value', ref: valueRef, value: plainText ? textareaText(text) : text, 'aria-invalid': valueError || undefined,
    'aria-describedby': valueError ? errorId : undefined, onChange: (event) => {
      const { value, selectionEnd } = event.target;
      if (!plainText) setText(value);
      else if (event.nativeEvent.inputType === 'historyUndo' && value === textareaText(textAtSimpleStart.current)) {
        setText(textAtSimpleStart.current);
      } else setText((previous) => preserveTextBreaks(previous, value, selectionEnd ?? 0));
      setError(null);
    } };
  return <Dialog wide={needsText} className="structured-dialog" dir={direction} initialFocus={field ? fieldRef : needsText ? valueRef : undefined}
    title={action === 'add' ? kind === 'array' ? t('添加一项', 'Add array item') : t('添加字段', 'Add field') : titles[action]} description={title}
    dismiss={() => { if (!pending) close(); }}>
    <form onSubmit={submit}>
      {action === 'remove' && <p>{t('移除这段内容？在关闭文件前，还可以撤销这次改动。', 'Remove this value? You can undo this change until you close the file.')}</p>}
      {field && <label className="field">{t('字段名称', 'Field name')}<input ref={fieldRef} maxLength={4096} aria-label={t('字段名称', 'Field name')} value={name}
        dir="auto" aria-invalid={fieldError || undefined} aria-describedby={fieldError ? errorId : undefined}
        onChange={(event) => { setName(event.target.value); setError(null); }} /></label>}
      {needsText && <>
        <div className="edit-toolbar"><label htmlFor="draft-value">{valueLabel}</label>
          <div className="edit-tools">
            {kind === 'invalid' && !simple && <Button icon={WandSparkles} onClick={suggest} disabled={pending || !text.trim()}>
              {t('建议修复', 'Suggest a repair')}
            </Button>}
            {simpleAllowed && <Button className="ghost" icon={Braces} onClick={switchInput}>
              {simple ? t('直接编辑 JSON', 'Edit as JSON') : t('简易输入', 'Simple input')}
            </Button>}
            {!simple && <Button className="ghost" icon={xml ? CodeXml : Braces} onClick={format}>{t('排版', 'Format')}</Button>}
          </div>
        </div>
        {simple && kind === 'boolean' ? <select {...valueProps} className="simple-value">
          <option value="true">{t('是', 'True')}</option><option value="false">{t('否', 'False')}</option>
        </select> : simple && kind === 'number' ? <input {...valueProps} className="simple-value" dir="ltr" inputMode="decimal" maxLength={limits.editChars} /> :
          <textarea {...valueProps} className={'code-editor' + (simple ? ' simple-text' : '')} dir={simple ? 'auto' : 'ltr'} spellCheck={simple}
            maxLength={limits.editChars} onKeyDown={(event) => {
            if (isCompositionKey(event)) return;
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); event.currentTarget.form.requestSubmit(); }
          }} />}
      </>}
      {error && <div id={errorId} className="error-text structured-error" role="alert"><ReaderFailure error={error}
        fallback={t('无法完成编辑。', 'The edit could not be completed.')} /></div>}
      {pending && <WaitProgress label={t('正在修改…', 'Applying…')} />}
      <div className="dialog-actions"><Button disabled={pending} onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className={'button ' + (action === 'remove' ? 'danger' : 'primary')} disabled={pending || (needsText && !(simple && kind === 'string') && !text.trim())}>
          {pending ? t('正在修改…', 'Applying…') : action === 'remove' ? t('删除', 'Remove') : t('应用修改', 'Apply edit')}
        </button></div>
    </form>
  </Dialog>;
}
