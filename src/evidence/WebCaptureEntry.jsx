import { useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardPaste } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, useFocusRequest } from '../shared/ui.jsx';
import { readWebCapture } from './web-evidence.js';

function localAccessTime() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

export function WebAccessTime({ value }) {
  const { language, t } = useLanguage();
  const formatter = useMemo(() => new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-GB', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset',
  }), [language]);
  const date = new Date(value);
  return <small>{t('访问时间', 'Accessed')} {Number.isFinite(date.getTime())
    ? <time dateTime={value} title={value}>{formatter.format(date)}</time>
    : t('时间待核对', 'Time needs review')}</small>;
}

function WebCaptureDialog({ onCapture, dismiss }) {
  const { t } = useLanguage();
  const address = useRef(null);
  const [openedAt] = useState(localAccessTime);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event) {
    event.preventDefault();
    event.stopPropagation();
    if (saving) return;
    setError('');
    const fields = new FormData(event.currentTarget);
    let capture;
    try {
      capture = readWebCapture({
        version: 1, kind: 'web', url: fields.get('url'), title: fields.get('title'),
        excerpt: fields.get('excerpt'), variant: fields.get('variant'),
        accessedAt: new Date(fields.get('accessedAt')).toISOString(),
        reader: t('原网页手动摘录', 'Pasted from the original webpage'),
      });
    } catch {
      setError(t('请核对网页地址、标题、摘录和访问时间。', 'Check the web address, title, excerpt and access time.'));
      return;
    }
    setSaving(true);
    const file = new File([JSON.stringify(capture)], 'web-capture.json', { type: 'application/json' });
    if (await onCapture(file)) dismiss();
    else {
      setSaving(false);
      setError(t('未能添加这份摘录，请重试。', 'The excerpt could not be added. Try again.'));
    }
  }

  return <Dialog className="evidence-capture" title={t('粘贴网页摘录', 'Paste a web excerpt')}
    description={t('粘贴原网页上的文字，并确认你实际打开它的时间。', 'Paste text from the original page and confirm when you opened it.')}
    dismiss={saving ? () => {} : dismiss} initialFocus={address}>
    <form onSubmit={save}>
      <label>{t('网页链接', 'Web address')}<input ref={address} type="url" name="url" maxLength={2048} required /></label>
      <label>{t('网页标题', 'Page title')}<input name="title" maxLength={240} required /></label>
      <label>{t('网页原文', 'Original webpage text')}<textarea name="excerpt" rows={3} maxLength={4000} required /></label>
      <label>{t('规格（选填）', 'Variant (optional)')}<input name="variant" maxLength={200} /></label>
      <label>{t('访问时间（本地）', 'Access time (local)')}<input name="accessedAt" type="datetime-local" step="1"
        defaultValue={openedAt} required /></label>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="dialog-actions">
        <Button onClick={dismiss} disabled={saving}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={saving}>{t('保存摘录', 'Save excerpt')}</Button>
      </div>
    </form>
  </Dialog>;
}

export function WebCaptureEntry({ onCapture, disabled }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [trigger, focusTrigger] = useFocusRequest();

  return <>
    <Button ref={trigger} icon={ClipboardPaste} disabled={disabled} onClick={() => setOpen(true)}>
      {t('粘贴网页摘录', 'Paste a web excerpt')}
    </Button>
    {open && createPortal(<WebCaptureDialog onCapture={onCapture} dismiss={() => {
      setOpen(false);
      focusTrigger();
    }} />, document.body)}
  </>;
}
