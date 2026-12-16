import { CaseSensitive, Space, WholeWord } from 'lucide-react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

function Accent({ size }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M17 8H7v13h10M7 14h8M11 5l4-3" />
  </svg>;
}

export function FindOptions({ options, change }) {
  const { t } = useLanguage();
  return <div className="pdf-find-options" role="group" aria-label={t('搜索选项', 'Search options')}>
    {[
      ['matchCase', CaseSensitive, t('区分大小写', 'Match case')],
      ['wholeWord', WholeWord, t('仅匹配完整词', 'Whole words')],
      ['ignoreWhitespace', Space, t('忽略空格', 'Ignore spaces')],
      ['ignoreAccents', Accent, t('忽略重音', 'Ignore accents')],
    ].map(([key, icon, label]) => <Button key={key} icon={icon} aria-label={label} title={label}
      aria-pressed={Boolean(options[key])} onClick={() => change({ ...options, [key]: !options[key] })}>
      <span>{label}</span>
    </Button>)}
  </div>;
}
