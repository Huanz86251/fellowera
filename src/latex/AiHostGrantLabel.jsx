import { useLanguage } from '../shared/locale.jsx';

export function PausedTaskAccess({ hasGrant }) {
  const { t } = useLanguage();
  return <p role="status">
    {t('有一条关联批注设为仅人类，AI 暂时无法访问此任务。',
      'AI access to this task is paused because a linked comment is set to People only.')}
    {hasGrant && <> {t('所有关联批注都允许 AI 后，原有授权可能重新生效。',
      'An existing grant may work again if all linked comments allow AI.')}</>}
  </p>;
}

export function AiHostGrantLabel({ kind, grantId }) {
  const { t } = useLanguage();
  return <span className="latex-cloud-grant">{
    kind === 'task' ? t('任务授权', 'Task authorization') : t('项目授权', 'Project authorization')
  } <bdi dir="ltr" title={grantId}>{grantId.slice(0, 8)}</bdi></span>;
}
