import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { Archive, Download } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { downloadBlob } from '../shared/io.js';
import { makeReviewRequest, makeReviewResponse } from './archive.js';
import { exportReviews, snapshot } from './project.js';
import compileControlsCopy from './compile-controls-copy.json' with { type: 'json' };

export function ReviewPackageDialog({ session, request, mode, name, filename, report, dismiss, materializeProject }) {
  const { locale, t } = useLanguage();
  const sending = mode === 'send';
  const [notes, setNotes] = useState(true);
  const [reviewer, setReviewer] = useState(name);
  const [progress, setProgress] = useState(null);
  const busy = Boolean(progress);
  const [error, setError] = useState('');
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    if (active.current) return;
    const job = new AbortController();
    const { signal } = job;
    active.current = job;
    setProgress({ phase: 'prepare' });
    setError('');
    const onProgress = (progress) => { if (!signal.aborted) setProgress(progress); };
    let localBase = false;
    try {
      const current = snapshot(session.doc);
      const comments = sending && !notes ? [] : exportReviews(session.doc, true);
      const complete = materializeProject ? await materializeProject(current, { signal }) : current;
      let zip;
      if (sending) {
        const packaged = await makeReviewRequest(complete, comments, { onProgress, signal });
        signal.throwIfAborted();
        zip = packaged.zip;
        if (session.persistent) {
          try {
            await session.saveReviewRequest(packaged.base);
            localBase = true;
          } catch { /* The exported request can also supply the baseline. */ }
        }
      } else {
        zip = await makeReviewResponse(complete, comments, request, reviewer, { onProgress, signal });
      }
      signal.throwIfAborted();
      downloadBlob(zip, filename(current.title) + (sending ? '.review-request.zip' : '.review-return.zip'));
      dismiss();
      if (!sending) report(t('已下载还稿 ZIP。可发回给原作者。', 'Return ZIP downloaded. Send it back to the original author.'));
      else if (localBase) report(t('已下载送审 ZIP。本机已保留发出时的版本。', 'Review ZIP downloaded. The original version was saved on this device.'));
      else report(t('已下载送审 ZIP。请保留这份原始 ZIP，用于收回修改。', 'Review ZIP downloaded. Keep this original ZIP to compare the returned changes.'));
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      if (!signal.aborted) setProgress(null);
      if (active.current === job) active.current = null;
    }
  }

  const close = () => { active.current?.abort(); dismiss(); };
  return <Dialog title={sending ? t('发出审阅 ZIP', 'Send a review ZIP') : t('下载还稿 ZIP', 'Download return ZIP')}
    dismiss={close} className="latex-history-dialog"
    description={sending
      ? t('把源码和素材打包发给审阅者。收回还稿时会对照你发出的这一版。', 'Send the sources and assets. Returned changes are compared with this exact version.')
      : t('将你的源码改动、素材和批注打包。作者可以逐项选择采用。', 'Package your changes, assets and comments so the author can review them one at a time.')}>
    <form className="latex-dialog-form" onSubmit={submit}>
      {sending ? <>
        <label className="latex-version-check latex-version-whole">
          <input type="checkbox" disabled={busy} checked={notes} onChange={(event) => setNotes(event.target.checked)} />
          {t('随包附上当前审阅批注', 'Include current review comments')}
        </label>
        <p className="latex-help">{t('保留送审 ZIP，可以在另一台电脑上对照还稿。', 'Keep the original ZIP to compare the return on another device.')}</p>
      </> : <label>{t('审阅者名称（选填）', 'Reviewer name (optional)')}
        <input value={reviewer} disabled={busy} maxLength={80} onChange={(event) => setReviewer(event.target.value)} /></label>}
      {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
      {progress && <Loader {...progress}>{progress.phase === 'font-assets'
        ? (compileControlsCopy[webLocale(locale).id] ?? compileControlsCopy.en).fontAssets
        : t('正在打包项目…', 'Preparing project ZIP…')}</Loader>}
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" icon={sending ? Archive : Download} disabled={busy}>
          {sending ? t('下载送审 ZIP', 'Download request ZIP') : t('下载还稿 ZIP', 'Download return ZIP')}
        </Button>
      </div>
    </form>
  </Dialog>;
}
