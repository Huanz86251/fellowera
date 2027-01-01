import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Archive, Download } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { TransferDetails } from './TransferDetails.jsx';
import { BrandWait } from '../shared/BrandWait.jsx';
import { prepareSavedVersionPdf, prepareSavedVersionZip, prepareWorkingDraftZip, readAccountSavedVersions } from './accountSavedVersions.js';
import { watchAccountDelivery } from '../app/workspaceAccount.js';
import { accountQuotaMessage } from './accountStorageQuota.js';
import { compileFailureLabel } from './compileFailureLabel.js';
import { compileLabels } from './editor-labels.js';

export function SavedVersionActivity({ working, problem, downloaded, cancel, className }) {
  const { t, formatNumber, locale } = useLanguage();
  if (!working && !problem && !downloaded) return null;

  const compileCopy = compileLabels(locale);
  const compileLabel = working?.stage === 'font-assets' ? compileCopy.fontAssets
    : working?.stage === 'runtime-download' ? t('正在下载编译器运行时…', 'Downloading compiler runtime…')
    : working?.pass ? compileCopy.compiling + ' · ' + compileCopy.enginePass.replace('{pass}', formatNumber(working.pass))
      : compileCopy.compiling;
  const phaseLabel = working?.phase === 'versions' ? t('正在读取保存版本…', 'Loading saved versions…')
    : working?.phase === 'comparison' ? t('正在比较源码…', 'Comparing source…')
    : working?.phase === 'snapshot' ? t('正在读取所选版本…', 'Loading the selected version…')
    : working?.phase === 'attachments' ? t('正在下载附件…', 'Downloading attachments…')
    : working?.phase === 'font-assets' ? compileCopy.fontAssets
    : working?.phase === 'compile' ? compileLabel : t('正在打包项目…', 'Preparing project ZIP…');
  const versionNumber = downloaded && { version: formatNumber(downloaded.revision) };
  const code = problem?.error?.code;
  const cause = code === 'saved-version-compile-failed' ? problem.error.cause : undefined;
  const message = compileFailureLabel(cause?.compileFailure, locale) ?? cause?.message;
  const detail = typeof message === 'string' ? message.slice(0, 500).trim().toWellFormed() : '';
  const problemLabel = code === 'saved-versions-temporary' || code === 'unavailable'
    ? t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.')
    : code === 'project-recovery-read-only' ? accountQuotaMessage(code, t)
    : code === 'saved-version-compile-failed'
    ? t('无法编译此保存版本。', 'Could not compile this saved version.')
    : code === 'saved-version-unavailable' ? (problem.format === 'pdf' || problem.format === 'compare')
      ? t('此保存版本已不可用。请刷新已保存版本后重试。', 'This saved version is no longer available. Refresh saved versions and try again.')
      : t('所选版本已无法下载。请刷新已保存版本。', 'This version is unavailable. Refresh saved versions and try again.')
    : t('无法下载或查阅保存版本。请核对项目权限后重试。',
      'Could not read or download saved versions. Check your project access and try again.');
  const activity = <>
    {working && <div className="latex-account-project-actions">
      <BrandWait {...working} label={phaseLabel} phase={working.stage ?? working.phase} immediate />
      <TransferDetails progress={working} />
      <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
    </div>}
    {problem && <p className="error-text" role="alert">{problemLabel}{detail && <> <bdi>{detail}</bdi></>}</p>}
    {downloaded && <p role="status">{downloaded.format === 'pdf'
      ? t('已下载版本 {version} 的 PDF。', 'Downloaded the PDF for version {version}.', versionNumber)
      : t('已下载版本 {version} 的源码 ZIP。', 'Downloaded the source ZIP for version {version}.', versionNumber)}</p>}
  </>;
  return className ? <div className={className}>{activity}</div> : activity;
}

function useVersionOperation(disabled, projectId, checkpointOwner) {
  const active = useRef(null);
  const [working, setWorking] = useState(null);
  const [problem, setProblem] = useState(null);
  const [downloaded, setDownloaded] = useState(null);
  const busy = disabled || Boolean(working);

  useLayoutEffect(() => () => active.current?.abort(), []);

  async function run(initial, work) {
    if (disabled || active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setProblem(null);
    setDownloaded(null);
    setWorking(initial);
    const delivery = watchAccountDelivery(checkpointOwner, signal, projectId);
    try { await work(signal, delivery.confirm); }
    catch (error) {
      if (!signal.aborted) setProblem({ error, format: initial.format });
    } finally {
      delivery.stop();
      if (active.current === controller) {
        active.current = null;
        setWorking(null);
      }
    }
  }

  function cancel() {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setWorking(null);
  }

  return { working, setWorking, problem, downloaded, setDownloaded, busy, run, cancel };
}

export function WorkingDraftDownload({ projectId, checkpointOwner, revision, disabled }) {
  const { t } = useLanguage();
  const { working, setWorking, problem, downloaded, setDownloaded, busy, run, cancel } = useVersionOperation(disabled, projectId, checkpointOwner);

  function download() {
    void run({ phase: 'prepare' }, async (signal, confirmSession) => {
      const result = await prepareWorkingDraftZip(projectId, checkpointOwner, revision, {
        signal, onProgress: progress => { if (!signal.aborted) setWorking(progress); },
      });
      await confirmSession();
      if (!result) throw Object.assign(new Error('No separate working draft'), { code: 'saved-version-unavailable' });
      downloadBlob(result.archive, result.name);
      setDownloaded(true);
    });
  }

  return <>
    <div className="latex-account-project-actions">
      <Button icon={Download} disabled={busy} onClick={download}>{t('下载工作稿 ZIP', 'Download working draft ZIP')}</Button>
    </div>
    <SavedVersionActivity working={working} cancel={cancel} />
    {problem && <p role="alert" className="error-text">{problem.error?.code === 'saved-version-unavailable'
      ? t('工作稿已更改或已保存为版本。请重新打开云端存储，核对后再下载。',
        'The working draft changed or was saved as a version. Reopen cloud storage to check before downloading.')
      : t('无法下载工作稿。请核对项目权限和网络连接后重试。',
        'Could not download the working draft. Check your project access and connection, then try again.')}</p>}
    {downloaded && <p role="status">{t('工作稿 ZIP 已交给浏览器下载。', 'The working draft ZIP was sent to your browser for download.')}</p>}
  </>;
}

export function AccountSavedVersions({ projectId, checkpointOwner, dates, disabled, compileSavedVersion }) {
  const { t, formatNumber } = useLanguage();
  const controls = useId();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(null);
  const { working, setWorking, problem, downloaded, setDownloaded, busy, run, cancel } = useVersionOperation(disabled, projectId, checkpointOwner);

  function load(before) {
    void run({ phase: 'versions' }, async (signal, confirmSession) => {
      const result = await readAccountSavedVersions(projectId, checkpointOwner, { before, signal });
      await confirmSession();
      setPage((previous) => {
        if (before === undefined || !previous) return result;
        const seen = new Set(previous.versions.map(({ snapshotId }) => snapshotId));
        const versions = result.versions.filter(({ snapshotId }) => !seen.has(snapshotId));
        return { ...result, versions: [...previous.versions, ...versions] };
      });
    });
  }

  function toggle() {
    if (open) {
      cancel();
      setOpen(false);
    } else {
      setOpen(true);
      setPage(null);
      load();
    }
  }

  function download(version, format) {
    void run({ phase: 'snapshot', format }, async (signal, confirmSession) => {
      const options = {
        signal, onProgress: (progress) => { if (!signal.aborted) setWorking(progress); },
      };
      const result = format === 'pdf'
        ? await prepareSavedVersionPdf(projectId, checkpointOwner, version, { ...options, compile: compileSavedVersion })
        : await prepareSavedVersionZip(projectId, checkpointOwner, version, options);
      await confirmSession();
      downloadBlob(result.pdf ?? result.archive, result.name);
      setDownloaded({ format, revision: version.revision });
    });
  }

  return <>
    <div className="latex-account-project-actions">
      <Button icon={Archive} aria-expanded={open} aria-controls={open ? controls : undefined} disabled={disabled}
        onClick={toggle}>{t('已保存版本', 'Saved versions')}</Button>
    </div>
    {open && <div id={controls}>
      <SavedVersionActivity {...{ working, problem, downloaded, cancel }} />
      {page?.versions.length > 0 && <ul className="latex-account-saved-versions">
        {page.versions.map((version) => <li key={version.snapshotId}>
          <div><strong>{t('版本 {version}', 'Version {version}', { version: formatNumber(version.revision) })}</strong>
            {' · '}<time dateTime={version.committedAt}>{dates.format(new Date(version.committedAt))}</time>
            {version.isHead && <> {'· '}{t('当前保存版', 'Current saved version')}</>}</div>
          <div className="latex-account-project-actions">
            <Button icon={Download} disabled={busy} aria-label={t('下载版本 {version} 的源码 ZIP', 'Download source ZIP for version {version}',
              { version: formatNumber(version.revision) })} onClick={() => download(version, 'zip')}>
              {t('下载源码 ZIP', 'Download source ZIP')}
            </Button>
            {compileSavedVersion && <Button icon={Download} disabled={busy} aria-label={t('下载版本 {version} 的 PDF', 'Download PDF for version {version}',
              { version: formatNumber(version.revision) })} onClick={() => download(version, 'pdf')}>
              {t('下载 PDF', 'Download PDF')}
            </Button>}
          </div>
        </li>)}
      </ul>}
      {page && page.versions.length === 0 && <p className="muted">{t('没有可下载的已保存版本。', 'No saved versions are available to download.')}</p>}
      {(page || problem || !working) && <div className="latex-account-project-actions">
        {page?.nextBefore && <Button disabled={busy} onClick={() => load(page.nextBefore)}>{t('加载更早的版本', 'Load older versions')}</Button>}
        <Button disabled={busy} onClick={() => load()}>{t('刷新版本列表', 'Refresh saved versions')}</Button>
      </div>}
    </div>}
  </>;
}
