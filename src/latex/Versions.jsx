import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, Clock3, Copy, Download, FileDiff, Plus, Trash2 } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, useFocusRequest } from '../shared/ui.jsx';
import { downloadBlob } from '../shared/io.js';
import { exportProject } from './archive.js';
import { privateProjectAssets } from './privateAssetReference.js';
import { captureReviewAnchors, exportReviews, newId, snapshot } from './project.js';
import { roomOverlapRemains } from './versionRecovery.js';
import { versionEvidenceFields } from './local-version-evidence.js';
import { VersionComparison } from './VersionComparison.jsx';
import { captureWorksheetBindings } from './worksheetBindings.js';
import compileControlsCopy from './compile-controls-copy.json' with { type: 'json' };

export function Versions({ session, dismiss, openCopy, restore, latestBuild, recovery, roomVersion, room, initialComparison, resolved, planEvidence, materializeProject }) {
  const { locale, t, formatNumber } = useLanguage();
  const [history, setHistory] = useState(null);
  const [mode, setMode] = useState(latestBuild || recovery ? 'automatic' : 'named');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [archiveProgress, setArchiveProgress] = useState(null);
  const [compare, setCompare] = useState(null);
  const [focusTarget, setFocusTarget] = useState(null);
  const comparisonCount = useRef(0);
  const operation = useRef(null);
  const [listFocus, focusList] = useFocusRequest();
  const [comparisonHeading, focusComparison] = useFocusRequest();
  const [cancelDeletion, focusCancelDeletion] = useFocusRequest();
  const [deletionStatus, focusDeletionStatus] = useFocusRequest();
  const deleting = pending?.writing === true;
  const focusTab = !history?.[mode].some(({ id }) => id === focusTarget?.id);

  const reasons = {
    opened: t('打开项目时', 'When project opened'),
    draft: t('自动保存的草稿', 'Autosaved draft'),
    compiled: t('成功编译的稿件', 'Successful build'),
    'before-copy': t('复制前', 'Before copying'),
    'before-delete': t('删除文件前', 'Before file deletion'),
    'before-rename': t('重命名文件前', 'Before file rename'),
    'before-restore': t('恢复前的稿件', 'Before restoration'),
    'before-review': t('采纳审阅修改前', 'Before applying reviewed changes'),
    'before-folder': t('更新项目目录前', 'Before folder update'),
    'before-room-sync': t('接回房间前的本机稿', 'Local draft before room update'),
  };

  function inspect(entry) {
    setPending(null);
    setCompare({ saved: entry, current: snapshot(session.doc), key: ++comparisonCount.current });
    focusComparison();
  }

  function returnToRow(entry, action) {
    setFocusTarget({ id: entry.id, action });
    focusList();
  }

  useEffect(() => {
    let live = true;
    Promise.all([session.readVersions(), session.readRecovery()]).then(([named, automatic]) => {
      if (!live) return;
      setHistory({ named, automatic });
      const entry = initialComparison ? automatic.find(({ id }) => id === initialComparison)
        : latestBuild ? automatic.find(({ reason }) => reason === 'compiled') : null;
      if (entry) inspect(entry);
    }).catch((failure) => { if (live) setError(failure.message); });
    return () => { live = false; operation.current?.abort(); };
  }, [session, latestBuild, initialComparison]);

  useEffect(() => {
    if (!roomVersion) return;
    let live = true;
    session.readRecovery().then((automatic) => {
      if (live) setHistory((previous) => previous && { ...previous, automatic });
    }).catch((failure) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [session, roomVersion]);

  async function save(event) {
    event.preventDefault();
    if (busy || deleting) return;
    setBusy(true);
    setError('');
    try {
      const data = snapshot(session.doc);
      const worksheetBindings = captureWorksheetBindings(session.doc, data.files);
      const comments = exportReviews(session.doc);
      const reviewAnchors = captureReviewAnchors(session.doc);
      const plan = planEvidence(data);
      const entry = { id: newId(), name: name.trim(), time: Date.now(), ...data, comments,
        ...(Object.keys(worksheetBindings).length && { worksheetBindings }),
        ...(reviewAnchors.length && { reviewAnchors }), ...await versionEvidenceFields(plan) };
      const named = await session.saveVersion(entry);
      setHistory((previous) => ({ ...previous, named }));
      setName('');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function deleteVersion(entry) {
    if (busy || deleting || pending?.id !== entry.id) return;
    setPending({ id: entry.id, writing: true });
    focusDeletionStatus();
    try {
      const index = history.named.findIndex(({ id }) => id === entry.id);
      const named = await session.deleteVersion(entry.id);
      const nearby = named[Math.min(index, named.length - 1)];
      setHistory((previous) => ({ ...previous, named }));
      setPending(null);
      setFocusTarget(nearby ? { id: nearby.id, action: 'compare' } : null);
      focusList();
    } catch (failure) {
      setPending({ id: entry.id, error: failure.message });
      focusCancelDeletion();
    }
  }

  async function versionFiles(entry, action) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    const { signal } = controller;
    const progress = (value) => { if (!signal.aborted) setArchiveProgress(value); };
    progress({ phase: 'prepare' });
    setError('');
    try {
      const project = materializeProject ? await materializeProject(entry, { signal }) : entry;
      signal.throwIfAborted();
      await action(project, progress, signal);
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      progress(null);
      if (operation.current === controller) operation.current = null;
    }
  }

  function download(entry, label, manuscriptEvidence) {
    void versionFiles(entry, async (project, onProgress, signal) => {
      const zip = await exportProject(project, entry.comments, null, { manuscriptEvidence, onProgress, signal });
      signal.throwIfAborted();
      const name = label.replace(/[<>:"/\\|?*]/g, '-') + (manuscriptEvidence ? '.evidence.review.zip' : '.review.zip');
      downloadBlob(zip, name);
    });
  }

  function copy(entry, label) {
    function open(project) { openCopy({ ...project, title: entry.title + ' · ' + label }); }
    if (privateProjectAssets(entry).length) void versionFiles(entry, open);
    else open(entry);
  }

  async function apply(plan) {
    const controller = new AbortController();
    operation.current = controller;
    try {
      const applied = await restore({ ...plan, reviewAnchors: compare.saved.reviewAnchors }, controller.signal);
      if (applied && resolved && (!compare.saved.roomOverlapRanges ||
        !roomOverlapRemains(compare.saved, snapshot(session.doc).files))) resolved(compare.saved.id);
      return applied;
    }
    finally { if (operation.current === controller) operation.current = null; }
  }

  return <Dialog wide className="latex-history-dialog" title={t('本机版本', 'Local versions')}
    dismiss={() => { operation.current?.abort(); dismiss(); }}>
    {archiveProgress && <div className="latex-account-project-actions">
      <Loader {...archiveProgress}>{archiveProgress.phase === 'font-assets'
        ? (compileControlsCopy[webLocale(locale).id] ?? compileControlsCopy.en).fontAssets
        : t('正在打包项目…', 'Preparing project ZIP…')}</Loader>
      <Button onClick={() => { operation.current?.abort(); setArchiveProgress(null); }}>{t('取消', 'Cancel')}</Button>
    </div>}
    {compare ? <VersionComparison key={compare.key} saved={compare.saved} current={compare.current}
      name={compare.saved.name || reasons[compare.saved.reason]} initialHeading={comparisonHeading}
      back={() => { setCompare(null); returnToRow(compare.saved, 'compare'); }}
      refresh={() => inspect(compare.saved)} restore={apply} shared={Boolean(room)} initialPath={compare.saved.overlapFiles?.[0]} /> : <>
    <div className="segmented latex-history-tabs" role="group" aria-label={t('版本类型', 'Version type')}>
      <button ref={mode === 'named' && focusTab ? listFocus : null} type="button" aria-pressed={mode === 'named'} disabled={deleting}
        onClick={() => { setMode('named'); setPending(null); }}>
        {t('命名版本', 'Named versions')}</button>
      <button ref={mode === 'automatic' && focusTab ? listFocus : null} type="button" aria-pressed={mode === 'automatic'} disabled={deleting} onClick={async () => {
        setMode('automatic');
        setPending(null);
        try {
          const automatic = await session.readRecovery();
          setHistory((previous) => previous && { ...previous, automatic });
        } catch (failure) { setError(failure.message); }
      }}>{t('自动恢复点', 'Recovery points')}{history ? ' (' + formatNumber(history.automatic.length) + ')' : ''}</button>
    </div>
    {history ? <div className="latex-versions">
      {history[mode].map((entry) => {
        const label = entry.name || reasons[entry.reason];
        const date = new Date(entry.time);
        const rowFocus = entry.id === focusTarget?.id ? focusTarget.action : '';
        const confirming = pending?.id === entry.id;
        return <div key={entry.id} className="latex-project-row latex-version-row" role="group" aria-label={label}>
          <Clock3 size={17} aria-hidden="true" /><span><strong>{label}</strong>
            <small><time dateTime={date.toISOString()}>{date.toLocaleString(locale)}</time>
              {entry.detail && ' · ' + entry.detail}</small>
            {entry.overlapFiles?.length > 0 && <small>{t('共同修改过 ', 'Overlapping edits in ') + entry.overlapFiles.join(', ')}</small>}
            {entry.manuscriptEvidence && <small>{t('随版本保存的证据', 'Evidence saved with this version')} · {formatNumber(entry.manuscriptEvidence.records.length)}</small>}
            {entry.reviewEvidenceUnavailable && <small>{t('源码已保存，随版本的证据未能保存。', 'Source saved. Evidence could not be saved with this version.')}</small>}
          </span>
          <div className="latex-version-row-actions">
            <Button ref={rowFocus === 'compare' ? listFocus : null} icon={FileDiff} disabled={deleting || Boolean(archiveProgress)} onClick={() => inspect(entry)}>
              {t('比较与恢复', 'Compare & restore')}</Button>
            <Button icon={Copy} disabled={deleting || Boolean(archiveProgress)} onClick={() => copy(entry, label)}>
              {t('打开副本', 'Open a copy')}</Button>
            <Button icon={Download} aria-label={t('下载普通 ZIP', 'Download project ZIP')} disabled={deleting || Boolean(archiveProgress)}
              onClick={() => download(entry, label)}>{t('普通 ZIP', 'Project ZIP')}</Button>
            {entry.manuscriptEvidence && <Button icon={BookOpen} aria-label={t('下载带证据 ZIP', 'Download ZIP with evidence')} disabled={deleting || Boolean(archiveProgress)}
              onClick={() => download(entry, label, entry.manuscriptEvidence)}>{t('带证据 ZIP', 'ZIP with evidence')}</Button>}
          </div>
          {mode === 'named' && <IconButton className="latex-version-remove" ref={rowFocus === 'delete' ? listFocus : null}
            icon={Trash2} label={t('删除版本', 'Delete version')} aria-expanded={confirming} disabled={busy || deleting}
            onClick={() => { setPending({ id: entry.id }); focusCancelDeletion(); }} />}
          {confirming && <div className="latex-delete-project latex-version-deletion">
            {deleting ? <p ref={deletionStatus} role="status" tabIndex={-1}>{t('正在删除本机版本 ', 'Deleting local version ') + label}</p>
              : <p>{t('删除本机版本 ', 'Delete this local version? ') + label}</p>}
            {pending.error && <p role="alert" className="error-text"><FailureMessage failure={pending.error} /></p>}
            <Button ref={cancelDeletion} disabled={deleting} onClick={() => { setPending(null); returnToRow(entry, 'delete'); }}>
              {t('取消', 'Cancel')}</Button>
            <Button variant="danger" disabled={busy || deleting} onClick={() => deleteVersion(entry)}>{t('删除版本', 'Delete version')}</Button>
          </div>}
        </div>;
      })}
      {!history[mode].length && <p className="latex-help">{mode === 'named'
        ? t('给送审稿或里程碑留一份有名字的版本。', 'Name a version to keep a review draft or milestone.')
        : t('这里会显示成功编译的稿件和自动保存的恢复点。', 'Successful builds and autosaved recovery points will appear here.')}</p>}
    </div> : !error && <Loader>{t('正在读取本机版本…', 'Reading local versions…')}</Loader>}
    {mode === 'named' && <form className="latex-dialog-form" onSubmit={save}>
      <label>{t('版本名称', 'Version name')}<input value={name} onChange={(event) => setName(event.target.value)} maxLength={90} placeholder={t('例如：送审稿', 'Example: Review draft')} /></label>
      <div className="dialog-actions"><Button type="submit" icon={Plus} variant="primary" disabled={busy || deleting || !history || !name.trim()}>
        {t('保存当前版本', 'Save current version')}</Button></div>
    </form>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    </>}
  </Dialog>;
}
