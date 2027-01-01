import { projectAccessCopy } from '../app/projectAccessCopy.js';
import { useEffect, useRef, useState } from 'react';
import { Cloud } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { createCloudProject, openCloudProjectCreation, validCloudProjectTitle } from './accountProjectCreation.js';
import { accountQuotaMessage, accountQuotaRefusal } from './accountStorageQuota.js';
import { newId } from './project.js';

function projectDeleted(error) {
  return error.status === 410 && error.code === 'project-deleted';
}

function creationProblem(error, t, locale) {
  if (projectDeleted(error)) return t('已删除云端项目。', 'Cloud project deleted.');
  const quotaMessage = accountQuotaMessage(accountQuotaRefusal(error.status, error.code), t);
  if (quotaMessage) return quotaMessage;
  switch (error.code) {
    case 'project-create-input': return t('请输入有效的项目名称。', 'Enter a valid project name.');
    case 'project-creation-service-limit': return projectAccessCopy(locale).service;
    case 'project-creation-owner-limit': return projectAccessCopy(locale).account;
    case 'project-creation-limit': return t('云端项目已达到创建限额。', 'The cloud project limit has been reached.');
    case 'daily-limit': return t('已达到今天的云端保存限额。', 'The daily cloud save limit has been reached.');
    case 'service-daily-limit': return t('今天的共享云端保存限额已用完。', 'The shared daily cloud save limit has been reached.');
    case 'storage-limit':
    case 'service-storage-limit': return t('云端空间不足。', 'Cloud storage is full.');
    case 'project-conflict':
    case 'operation-conflict': return t('先前请求与此名称不符。请重新创建项目。', 'The earlier request used a different name. Start a new project.');
    case 'review-session-changed':
    case 'sign-in-required': return t('登录状态已变化。请重新打开在线项目。', 'Your sign-in changed. Open online projects again.');
    default: return t('未能确认项目是否已创建。重试会核对同一笔请求。', 'Project creation is unconfirmed. Retry to check the same request.');
  }
}

function definitiveRejection(error) {
  return accountQuotaRefusal(error.status, error.code) !== null || ['project-create-input', 'project-creation-limit', 'project-creation-service-limit', 'project-creation-owner-limit', 'project-conflict', 'operation-conflict',
    'daily-limit', 'service-daily-limit', 'storage-limit', 'service-storage-limit'].includes(error.code);
}

export function AccountProjectCreation({ checkpointOwner, dismiss, onCreated }) {
  const { t, locale } = useLanguage();
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [pending, setPending] = useState(null);
  const [retained, setRetained] = useState(true);
  const [titleField, focusTitle] = useFocusRequest();
  const storage = useRef(null);
  const active = useRef(null);

  useEffect(() => {
    let current = true;
    void openCloudProjectCreation(checkpointOwner).then((slot) => {
      if (!current) return;
      storage.current = slot;
      if (slot?.record) {
        setPending(slot.record);
        setTitle(slot.record.title);
        setRetained(slot.retainedOnReload);
      }
      setLoading(false);
    });
    return () => {
      current = false;
      active.current?.abort();
    };
  }, [checkpointOwner]);

  async function submit(event) {
    event.preventDefault();
    const name = title.trim();
    if (loading || active.current || !validCloudProjectTitle(name)) return;
    const operation = pending ?? { id: newId(), title: name };
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFailure(null);
    setTitle(operation.title);
    setPending(operation);
    setRetained(storage.current?.save(operation) ?? false);
    try {
      const receipt = await createCloudProject(operation, checkpointOwner, controller.signal);
      if (controller.signal.aborted) return;
      storage.current?.save(null);
      onCreated(receipt);
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(error);
      const deleted = projectDeleted(error);
      if (deleted || definitiveRejection(error)) {
        storage.current?.save(null);
        setPending(null);
      }
      if (deleted) {
        setTitle('');
        if (document.activeElement === document.body || document.activeElement === event.nativeEvent.submitter) focusTitle();
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const sessionChanged = failure?.status === 401 || failure?.code === 'review-session-changed';
  const atAccountLimit = accountQuotaRefusal(failure?.status, failure?.code) === 'account-quota-limit';
  return <Dialog title={t('新建云端项目', 'New cloud project')} dismiss={dismiss}
    className="latex-account-project-dialog" initialFocus={titleField}>
    <form className="latex-dialog-form" onSubmit={submit}>
      <label>{t('项目名称', 'Project name')}
        <input ref={titleField} value={title} maxLength={120} required readOnly={loading || Boolean(pending)}
          onChange={(event) => { setTitle(event.target.value); setFailure(null); }} />
      </label>
      {loading && <Loader>{t('正在核对上次创建请求…', 'Checking your last creation request…')}</Loader>}
      {busy && <Loader>{t('正在创建云端项目…', 'Creating cloud project…')}</Loader>}
      {failure && <p className="error-text" role="alert">{creationProblem(failure, t, locale)}</p>}
      {pending && !busy && !failure && <p role="status">
        {t('上次创建尚未确认。可以重试核对结果。', 'The last creation is unconfirmed. Retry to check the result.')}
      </p>}
      {pending && !retained && <p className="muted">
        {t('请保持此标签页打开，以保留创建请求。', 'Keep this tab open to retain the creation request.')}
      </p>}
      <div className="dialog-actions">
        {atAccountLimit && <Button variant="ghost" onClick={dismiss}>{t('在线项目', 'Online projects')}</Button>}
        <Button icon={Cloud} variant="primary" type="submit" disabled={loading || busy || sessionChanged || !validCloudProjectTitle(title.trim())}>
          {pending ? t('核对创建结果', 'Retry project creation') : t('创建项目', 'Create project')}
        </Button>
      </div>
    </form>
  </Dialog>;
}
