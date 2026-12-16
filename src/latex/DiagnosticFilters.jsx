import { useId, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { IconButton } from '../shared/ui.jsx';

export function DiagnosticFilters({ label, query, file, files, setQuery, setFile, total, shown }) {
  const { t, formatNumber } = useLanguage();
  const search = useRef(null);
  const fileId = useId();
  return <div className="latex-diagnostic-filters">
    <div className="latex-diagnostic-search">
      <Search size={16} aria-hidden="true" />
      <input ref={search} type="search" aria-label={label} placeholder={label} value={query}
        onChange={(event) => setQuery(event.target.value)} />
      {query && <IconButton icon={X} label={t('清空搜索', 'Clear search')} onClick={() => {
        setQuery('');
        search.current?.focus();
      }} />}
    </div>
    {files.length > 0 && <div className="latex-diagnostic-file">
      <label htmlFor={fileId}>{t('按文件筛选', 'Filter by file')}</label>
      <select id={fileId} value={file} onChange={(event) => setFile(event.target.value)}>
        <option value="">{t('所有文件', 'All files')}</option>
        {files.map((path) => <option key={path} value={path}>{path}</option>)}
      </select>
    </div>}
    {(query.trim() || file) && <small role="status">{t('{shown} / {total} 项匹配', '{shown} of {total} items match',
      { shown: formatNumber(shown), total: formatNumber(total) })}</small>}
  </div>;
}
