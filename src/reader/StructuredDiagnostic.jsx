import { useLanguage } from '../shared/locale.jsx';
import { DiagnosticDetails } from '../shared/ui.jsx';

export function StructuredDiagnostic({ message, rulePath, children }) {
  const { t } = useLanguage();
  return <DiagnosticDetails label={t('技术详情', 'Technical details')} message={message}>
    {rulePath && <bdi dir="ltr"><code>{rulePath}</code></bdi>}
    {children}
  </DiagnosticDetails>;
}
