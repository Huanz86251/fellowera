import { useSyncExternalStore } from 'react';
import { isPrivateAssetReference } from './privateAssetReference.js';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

const unavailable = { subscribe: () => () => {}, snapshot: () => 'unavailable' };

export function useDraftState(draft = unavailable, snapshot = draft.snapshot) {
  return useSyncExternalStore(draft.subscribe, snapshot);
}

export function localDraftState(current, persistent) {
  return persistent || current === 'deleted' ? current : 'unavailable';
}

export function LocalDraftStatus({ draft, persistent }) {
  const { t } = useLanguage();
  const current = useDraftState(draft);
  const state = localDraftState(current, persistent);
  const label = state === 'saved' ? t('草稿已保存在此浏览器', 'Draft saved in this browser')
    : state === 'failed' ? t('草稿有未保存的改动', 'Unsaved draft changes')
    : state === 'unavailable' || state === 'deleted' ? t('本机存储不可用', 'Storage unavailable')
    : t('正在保存本机草稿…', 'Saving local draft…');
  return <span className={state === 'saved' ? 'latex-local' : 'latex-local unsaved'} data-save-state={state}><i />{label}</span>;
}

export function DraftSaveNotice({ draft, persistent, download, project }) {
  const canDownload = Boolean(project.main);
  const { t } = useLanguage();
  const state = localDraftState(useDraftState(draft, draft?.noticeSnapshot), persistent);
  const full = state === 'quota';
  const failed = full || state === 'failed';
  const opening = state === 'opening';
  const noLocalSave = state === 'deleted' || state === 'unavailable';
  if (state === 'unavailable' && !canDownload) return null;
  if (!noLocalSave && !failed && !opening && state !== 'retrying') return null;
  const localOnly = canDownload && (project.publicFont || Object.values(project.files).some(isPrivateAssetReference));
  return <aside className="latex-draft-notice" aria-label={t('草稿保存', 'Draft storage')}>
    <strong role={failed || noLocalSave ? 'alert' : 'status'}>{noLocalSave
      ? t('此标签页已无法保存草稿。请下载草稿 ZIP 保留副本。', 'This tab can no longer save the draft. Download a draft ZIP to keep a copy.')
      : full ? t('本地空间不足，当前改动还未写入。', 'Local storage is full. These changes are pending.')
      : failed ? t('部分草稿改动未能保存。', 'Some draft changes could not be saved.')
        : opening ? t('正在保存本机草稿…', 'Saving local draft…')
          : t('正在重试保存草稿…', 'Retrying local save…')}
      {localOnly && <> {t('此 ZIP 不含云端附件和共享字体。', 'This ZIP excludes cloud attachments and shared fonts.')}</>}
    </strong>
    <div className="latex-inline-actions">
      <Button type="button" variant={full ? 'primary' : ''} onClick={() => download(localOnly ? 'local-draft' : 'review')} disabled={!canDownload}>
        {localOnly ? t('下载本机文件 (ZIP)', 'Download local files (ZIP)') : t('下载草稿 ZIP', 'Download draft ZIP')}
      </Button>
      {!noLocalSave && !opening && <Button type="button" onClick={draft.retry} disabled={!failed}>{t('重试本机保存', 'Retry local save')}</Button>}
    </div>
  </aside>;
}
