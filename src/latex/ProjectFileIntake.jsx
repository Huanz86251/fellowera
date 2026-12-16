import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Loader } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { needsPrivateAsset } from './accountPrivateAssets.js';
import { accountQuotaMessage, accountQuotaRefusal } from './accountStorageQuota.js';
import { localFilePath, localFiles } from './archive.js';
import { addFiles, projectMaps } from './project.js';
import './project-file-intake.css';

export function useProjectFileIntake(doc, connection, openingProject, callbacks) {
  const queue = useRef([]);
  const active = useRef(null);
  const sequence = useRef(0);
  const actions = useRef(callbacks);
  actions.current = callbacks;
  const [progress, setProgress] = useState(null);
  const [waiting, setWaiting] = useState(0);
  const [failures, setFailures] = useState([]);

  useLayoutEffect(() => {
    setProgress(null);
    setWaiting(0);
    setFailures([]);
    return () => {
      queue.current = [];
      const interrupted = active.current;
      active.current = null;
      interrupted?.abort();
    };
  }, [doc, connection, openingProject]);

  function reportWaiting() {
    setWaiting(queue.current.reduce((count, job) => count + job.files.length, 0));
  }

  async function readNext() {
    const job = queue.current.shift();
    reportWaiting();
    if (!job) { setProgress(null); return; }

    const { files, directory, previous, operations, replacement, restartScope, privateAttachments } = job;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const total = files.reduce((bytes, file) => bytes + file.size, 0);
    let phase;
    let startedAt;
    function report(value) {
      if (signal.aborted) return;
      if (startedAt === undefined || phase !== value.phase) {
        phase = value.phase;
        startedAt = performance.now();
      }
      setProgress({ total, length: files.length, startedAt, ...value });
    }
    function verifyFolder() {
      if (!directory) return;
      const prefix = directory + '/';
      const folders = doc.getMap('folders');
      if (!folders.has(directory) &&
          ![...folders.keys(), ...projectMaps(doc).files.keys()].some((path) => path.startsWith(prefix))) {
        throw Object.assign(new Error('The project folder changed.'), { code: 'project-file-directory-changed' });
      }
    }
    report({ path: replacement?.path ?? localFilePath(files[0], directory), count: 1, read: 0 });
    try {
      const options = { signal, operations, onProgress: report, restartScope };
      if (replacement) {
        const changed = await actions.current.replace(replacement, files[0], options);
        if (!signal.aborted && !doc.isDestroyed) actions.current.replaced(changed);
        return;
      }
      const additions = await localFiles(files, { directory, signal, onProgress: report });
      if (signal.aborted || doc.isDestroyed) return;
      verifyFolder();
      const prepare = actions.current.prepare;
      if (!prepare && (restartScope || operations.size || privateAttachments && Object.entries(additions)
        .some(([path, content]) => content instanceof Uint8Array && needsPrivateAsset(path, content.byteLength)))) {
        throw Object.assign(new Error('Private attachment access could not be verified.'), {
          code: 'private-asset-upload', path: Object.keys(additions)[0],
        });
      }
      const prepared = prepare ? await prepare(additions, options) : additions;
      if (signal.aborted || doc.isDestroyed) return;
      if (prepare) verifyFolder();
      addFiles(doc, prepared);
      actions.current.added(Object.keys(additions)[0], previous);
    } catch (error) {
      if (signal.aborted || doc.isDestroyed) return;
      if (accountQuotaRefusal(error.status, error.code) ||
          ['project-file-read', 'private-asset-upload', 'private-asset-upload-base-changed', 'private-asset-publish'].includes(error.code)) {
        setFailures((before) => [...before, { job, path: error.path, code: error.code, restartScope: error.restartScope }]);
      }
      else actions.current.failed(error);
    } finally {
      if (active.current === controller) {
        active.current = null;
        void readNext();
      }
    }
  }

  function enqueue(job) {
    if (openingProject || doc.isDestroyed) return;
    queue.current.push(job);
    if (active.current) reportWaiting();
    else void readNext();
  }

  function dismiss(failure) {
    setFailures((before) => before.filter((entry) => entry !== failure));
  }

  return {
    progress, waiting, failures, dismiss,
    enqueue(files, directory, previous) {
      enqueue({ id: ++sequence.current, files, directory, operations: new Map(), previous: active.current ? null : previous,
        privateAttachments: Boolean(actions.current.prepare) });
    },
    enqueueReplacement(file, replacement) {
      enqueue({ id: ++sequence.current, files: [file], replacement, operations: new Map() });
    },
    retry(failure) {
      dismiss(failure);
      enqueue({ ...failure.job, previous: null,
        ...(failure.restartScope && { operations: new Map(), restartScope: failure.restartScope }) });
    },
    cancel() { active.current?.abort(); },
  };
}

export function ProjectFileActivity({ intake, onReturnFocus }) {
  const { t, formatNumber } = useLanguage();
  const { progress, waiting, failures } = intake;
  if (!progress && !failures.length) return null;
  const publishing = progress?.phase === 'publish';
  const progressLabel = publishing ? t('正在确认附件替换…', 'Confirming the attachment replacement…')
    : progress?.phase === 'upload' ? t('正在上传附件', 'Uploading attachments') : t('正在读取文件', 'Reading file');
  return <div className="latex-project-file-activity">
    {progress && <div className="latex-project-file-read">
      <Loader value={progress.read} max={progress.total} startedAt={progress.startedAt} progressLabel={progressLabel}>
        {publishing ? progressLabel : progress.phase === 'upload' ? t('正在上传 {current} / {total}', 'Uploading {current} of {total}', {
          current: formatNumber(progress.count), total: formatNumber(progress.length),
        }) : t('正在读取 {current} / {total}', 'Reading {current} of {total}', {
          current: formatNumber(progress.count), total: formatNumber(progress.length),
        })}
      </Loader>
      <bdi>{progress.path}</bdi>
      <div className="latex-project-file-actions">
        {waiting > 0 && <span role="status">{t('待添加的文件：{count}', 'Files queued: {count}', { count: formatNumber(waiting) })}</span>}
        <Button variant="ghost" onClick={() => { onReturnFocus(); intake.cancel(); }}>{t('取消', 'Cancel')}</Button>
      </div>
    </div>}
    {failures.length > 0 && <div className="latex-project-file-errors">
      {failures.map((failure) => <div className="latex-project-file-read" key={failure.job.id}>
        <p role="alert">{accountQuotaMessage(failure.code, t) ?? (failure.restartScope ? t('保存的版本已变化。', 'The saved version changed.')
          : failure.code === 'private-asset-publish' ? t('无法确认附件替换', 'Could not confirm the replacement')
          : failure.code === 'private-asset-upload' ? t('无法上传此文件', 'Could not upload this file')
          : t('无法读取此文件', 'Could not read this file'))} <bdi>{failure.path}</bdi></p>
        <div className="latex-project-file-actions">
          <Button variant="primary" onClick={() => { onReturnFocus(); intake.retry(failure); }}>
            {failure.restartScope ? t('重新上传', 'Start upload again') : t('重试', 'Retry')}
          </Button>
          <Button variant="ghost" onClick={() => { onReturnFocus(); intake.dismiss(failure); }}>{t('关闭', 'Close')}</Button>
        </div>
      </div>)}
    </div>}
  </div>;
}
