import { useId, useState } from 'react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { columnName } from '../spreadsheet/cells.js';
import { worksheetColumnPositions } from './worksheetColumns.js';

export function WorksheetColumnMapping({ alignment, start, choices, onChange }) {
  const { t } = useLanguage();
  const id = useId();
  const { columns, destinations, incoming, unresolved, unused, byPosition } = alignment;
  const [expanded, setExpanded] = useState(null);
  const open = expanded ?? unresolved > 0;
  const route = (index) => [columnName(start + index), incoming[index].title].filter(Boolean).join(' · ');
  const matched = columns.filter(Number.isInteger).length;
  const retained = columns.filter((column) => column === null).length;
  const summary = unresolved ? t('{count} 列待确认', '{count} to review', { count: unresolved })
    : t('{matched} 列已匹配', '{matched} matched', { matched });
  const positions = byPosition > 0 && t('按位置匹配 {byposition} 列', '{byposition} by position', { byposition: byPosition });
  const status = positions && byPosition === matched && !unresolved ? positions
    : [summary, positions].filter(Boolean).join(' · ');

  function bind(index, choice) {
    setExpanded(true);
    onChange(new Map(choices).set(index, choice === 'keep' ? null : Number(choice)));
  }

  return <div className="latex-worksheet-column-map">
    <Button className="latex-worksheet-map-toggle" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>
      {t('匹配列', 'Match columns')} · {status}
      {retained > 0 && ' · ' + t('保留 {retained} 列', '{retained} kept', { retained })}
    </Button>
    <div id={id} hidden={!open}>
      {unresolved > 0 && <p className="latex-help">
        {t('请为重名、缺失或改名的表头选择对应列。', 'Choose the source for headings that are repeated, missing or renamed.')}
      </p>}
      <div className="latex-grid-tools">
        {columns.length === incoming.length && <Button onClick={() => {
          setExpanded(true);
          onChange(new Map(worksheetColumnPositions(columns.length).map((column) => [column, column])));
        }}>{t('按列位置匹配', 'Match columns by position')}</Button>}
        {choices.size > 0 && <Button onClick={() => onChange(new Map())}>{t('重置列匹配', 'Reset column matches')}</Button>}
      </div>
      <div className="latex-worksheet-map-fields">
        {columns.map((column, index) => {
          const name = t('稿件第 {index} 列', 'Table column {index}', { index: index + 1 });
          const title = [name, destinations[index]?.title].filter(Boolean).join(' · ');
          const taken = new Set([...choices].filter(([position]) => position !== index).map(([, value]) => value));
          return <label key={index}><span>{title}</span>
            <select aria-label={t('匹配 ', 'Worksheet column for ') + title}
              value={column === null ? 'keep' : column ?? ''} onChange={(event) => bind(index, event.target.value)}>
              <option value="" disabled>{t('选择工作簿列', 'Choose worksheet column')}</option>
              <option value="keep">{t('保留稿件内容', 'Keep manuscript values')}</option>
              {incoming.map((_, source) => <option key={source} value={source} disabled={taken.has(source)}>{route(source)}</option>)}
            </select>
          </label>;
        })}
      </div>
      {retained > 0 && <p className="latex-help">
        {t('现有行保留这些列的内容，新行在这些列留空。', 'Existing rows keep these values. Added rows leave these columns blank.')}
      </p>}
      {unused.length > 0 && <p className="latex-help">{t('暂未使用的工作簿列', 'Unused worksheet columns')} · {unused.map(route).join(', ')}</p>}
    </div>
  </div>;
}
