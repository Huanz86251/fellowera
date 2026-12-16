import { FileText, GitFork, List, Table2 } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';

export function ReaderViewChoices({ view, onChange }) {
  const { t } = useLanguage();
  const modes = [
    ['list', List, t('逐项阅读', 'Read item by item')],
    ['table', Table2, t('按表格阅读', 'Read as a table')],
    ['text', FileText, t('查看原文', 'Original text')],
    ['diagram', GitFork, t('树状图', 'Tree diagram')],
  ];
  return <div className="reader-view-choices" role="group" aria-label={t('阅读视图', 'Reading view')}>
    {modes.map(([mode, Icon, label]) => <Button key={mode} icon={Icon}
      className={view === mode ? 'active-tool' : ''} aria-pressed={view === mode}
      onClick={() => onChange(mode)}>{label}</Button>)}
  </div>;
}
