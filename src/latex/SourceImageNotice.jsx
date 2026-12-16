import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ImagePlus, X } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { fillMessage, useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton } from '../shared/ui.jsx';
import copy from './source-image-intake-copy.json' with { type: 'json' };
import './sourceImageNotice.css';

function isolateIdentifier(message, identifier) {
  const start = message.indexOf(identifier);
  if (start === -1) return message;
  return <>{message.slice(0, start)}<bdi dir="ltr">{identifier}</bdi>{message.slice(start + identifier.length)}</>;
}

export function sourceImageText(locale, key, values) {
  return fillMessage(copy[webLocale(locale).id]?.[key] ?? copy.en[key], values);
}

export function SourceImageDropHint({ count }) {
  const { locale, formatNumber } = useLanguage();
  const key = count === 1 ? 'sourceImageDropOne' : count > 1 ? 'sourceImageDropCount' : 'sourceImageDropHint';
  const label = sourceImageText(locale, key, { count: formatNumber(count) });
  return <div className="latex-source-image-drop-hint" aria-hidden="true">
    <div><ImagePlus size={22} aria-hidden="true" />{isolateIdentifier(label, 'figures/')}</div>
  </div>;
}

export function SourceImageNotice({ paths = [], inserted, busy, graphicx, onGraphicx, onUndo, onRename, onDismiss }) {
  const { locale, t } = useLanguage();
  if (!busy && !paths.length) return null;
  const title = sourceImageText(locale, busy ? 'sourceImageInserting' : inserted ? 'sourceImageInserted' : 'sourceImageFilesAdded');
  const showActions = !busy && (onRename || onUndo || (graphicx && onGraphicx));

  return <div className="latex-source-image-notice">
    <div className="latex-source-image-summary">
      <div className="latex-source-image-status" role="status">
        {busy ? <ImagePlus size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
        <strong>{title}</strong>
      </div>
      {!busy && <ul className="latex-source-image-files" aria-label={t('文件', 'Files')}
        tabIndex={paths.length > 3 ? 0 : undefined}>
        {paths.map((path, index) => <li key={index + ':' + path}><bdi title={path}>{path}</bdi></li>)}
      </ul>}
      {!busy && graphicx && <p className="latex-source-image-package">
        {isolateIdentifier(sourceImageText(locale, 'sourceImageGraphicxMissing'), 'graphicx')}
      </p>}
    </div>
    {showActions && <div className="latex-source-image-actions">
      {onRename && <Button onClick={onRename}>{t('重命名', 'Rename')}</Button>}
      {onUndo && <Button onClick={onUndo}>{sourceImageText(locale, 'sourceImageUndo')}</Button>}
      {graphicx && onGraphicx && <Button onClick={onGraphicx}>
        {isolateIdentifier(sourceImageText(locale, 'sourceImageAddGraphicx'), 'graphicx')}
      </Button>}
    </div>}
    {!busy && onDismiss && <IconButton className="latex-source-image-dismiss" icon={X}
      label={t('关闭', 'Close')} onClick={onDismiss} />}
  </div>;
}

export function SourceImageRenameDialog({ name, dismiss, save }) {
  const { locale, t } = useLanguage();
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  const [stem, setStem] = useState(extension ? name.slice(0, dot) : name);
  const [error, setError] = useState('');
  const field = useRef(null);
  const extensionId = useId();
  const errorId = useId();
  const value = stem.trim();
  const base = extension && value.toLowerCase().endsWith(extension.toLowerCase())
    ? value.slice(0, -extension.length).trimEnd() : value;
  const next = base ? base + extension : '';
  const canSave = next && next !== name;
  const description = [extension && extensionId, error && errorId].filter(Boolean).join(' ') || undefined;

  useLayoutEffect(() => { field.current?.select(); }, []);

  function submit(event) {
    event.preventDefault();
    if (!canSave) return;
    const failure = save(next);
    if (!failure) { dismiss(); return; }
    setError(failure);
    field.current?.focus({ preventScroll: true });
  }

  return <Dialog className="latex-source-image-rename" title={sourceImageText(locale, 'sourceImageRename')} dismiss={dismiss} initialFocus={field}>
    <form className="latex-dialog-form" onSubmit={submit}>
      <label>
        {t('文件名', 'File name')}
        <span className="latex-source-image-name" dir="ltr">
          <input ref={field} value={stem} dir="auto" maxLength={240 - extension.length}
            aria-describedby={description} aria-invalid={error ? true : undefined}
            onChange={(event) => { setStem(event.target.value); setError(''); }} />
          {extension && <bdi className="latex-source-image-extension" dir="ltr" aria-hidden="true">{extension}</bdi>}
        </span>
      </label>
      {extension && <p className="sr-only" id={extensionId}>
        {isolateIdentifier(sourceImageText(locale, 'sourceImageExtension', { extension }), extension)}
      </p>}
      {error && <p className="error-text" role="alert" id={errorId}>{error}</p>}
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!canSave}>{t('重命名', 'Rename')}</Button>
      </div>
    </form>
  </Dialog>;
}
