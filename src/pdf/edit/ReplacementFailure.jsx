import { useLanguage } from '../../shared/locale.jsx';
import { DiagnosticDetails } from '../../shared/ui.jsx';
import { replacementIssue } from './replacement-messages.js';

export function ReplacementFailure({ error, role = 'alert' }) {
  const { t } = useLanguage();
  const detail = typeof error === 'string' ? error : error?.message;
  if (!detail) return null;
  const known = replacementIssue(t, detail);
  if (known) return <p className="error-text" role={role}>{known}</p>;
  return <div className="error-text" role={role}>
    <p>{t('无法核对这次文字编辑。请检查选区后重试。', 'The text edit could not be verified. Check the selection and try again.')}</p>
    <DiagnosticDetails label={t('技术详情', 'Technical details')} message={detail} />
  </div>;
}
