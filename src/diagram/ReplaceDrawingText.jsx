import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Pagination } from '../shared/ui.jsx';
import { maxDiagramLabel } from './model.js';
import { planDrawingReplacement, selectDrawingReplacement } from './drawing-replace.js';

const pageSize = 8;

function textExcerpt(value, at) {
  if (value.length <= 164) return value;
  const from = Math.max(0, at - 40);
  const end = Math.min(value.length, at + 112);
  return (from ? '…' : '') + value.slice(from, end) + (end < value.length ? '…' : '');
}

export function ReplaceDrawingText({ source, close, apply }) {
  const { t, locale, formatNumber } = useLanguage();
  const queryInput = useRef(null);
  const replacementInput = useRef(null);
  const [fields, setFields] = useState({ text: source.text, replacement: '', scope: 'page', includeNotes: false, matchCase: false });
  const [preview, setPreview] = useState(null);
  const [excluded, setExcluded] = useState(new Set());
  const [occurrences, setOccurrences] = useState(new Map());
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const labels = {
    label: t('标签', 'Label'), note: t('备注', 'Note'), 'relation-note': t('关系备注', 'Relationship note'),
    lanes: t('泳道', 'Lane'), phases: t('阶段', 'Phase'),
  };
  const rows = useMemo(() => preview?.rows.map((entry) => occurrences.get(entry.key)?.entry ?? entry) ?? [],
    [preview, occurrences]);
  const available = rows.filter(({ issue }) => !issue);
  const picked = available.filter(({ key }) => !excluded.has(key));
  const count = picked.reduce((sum, row) => sum + row.count, 0);

  function change(key, value) {
    setFields((current) => ({ ...current, [key]: value }));
    setPreview(null);
    setError('');
  }

  function prepare(event) {
    event.preventDefault();
    if (!fields.text.trim()) return;
    const rows = planDrawingReplacement(source.pages, { ...fields, locale, pageId: source.pageId, selection: source.selection });
    setPreview({ rows, locale });
    setExcluded(new Set());
    setOccurrences(new Map());
    setOffset(0);
    setError('');
  }

  function chooseOccurrence(row, index) {
    setOccurrences((prior) => {
      const next = new Map(prior);
      if (index) next.set(row.key, { index, entry: selectDrawingReplacement(row, { ...fields, locale: preview.locale }, index) });
      else next.delete(row.key);
      return next;
    });
  }

  function toggle(key, enabled) {
    setExcluded((prior) => {
      const next = new Set(prior);
      if (enabled) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function applyPicked() {
    if (apply(picked)) return;
    setError(t('图稿已有变化。请关闭并重新打开替换预览。', 'The drawing changed. Close and reopen the replacement preview.'));
  }

  return <Dialog wide className="diagram-replace-dialog" title={t('替换绘图文字', 'Replace drawing text')}
    initialFocus={source.text.trim() ? replacementInput : queryInput} dismiss={close}>
    <form className="diagram-replace-controls" onSubmit={prepare}>
      <label className="field">{t('查找', 'Find text')}
        <input ref={queryInput} dir="auto" maxLength={2 * maxDiagramLabel} value={fields.text} onChange={(event) => change('text', event.target.value)} />
      </label>
      <label className="field">{t('替换为', 'Replace with')}
        <input ref={replacementInput} dir="auto" maxLength={2 * maxDiagramLabel} value={fields.replacement} onChange={(event) => change('replacement', event.target.value)} />
      </label>
      {fields.text.trim() && !fields.replacement && <p className="muted diagram-replace-empty">{t('替换内容为空，将删除匹配的文字。', 'An empty replacement removes the matched text.')}</p>}
      <label className="field">{t('替换范围', 'Replacement scope')}
        <select value={fields.scope} onChange={(event) => change('scope', event.target.value)}>
          <option value="page">{t('当前页面', 'This page')}</option>
          <option value="all" disabled={source.pages.length < 2}>{t('所有页面', 'All pages')}</option>
          <option value="selection" disabled={!source.selection.size}>{t('所选对象', 'Selected objects')}</option>
        </select>
      </label>
      <div className="diagram-replace-options">
        <label className="diagram-check"><input type="checkbox" checked={fields.includeNotes} onChange={(event) => change('includeNotes', event.target.checked)} />
          {t('包括备注', 'Include notes')}</label>
        <label className="diagram-check"><input type="checkbox" checked={fields.matchCase} onChange={(event) => change('matchCase', event.target.checked)} />
          {t('区分大小写', 'Match case')}</label>
      </div>
      <button type="submit" className="button" disabled={!fields.text.trim()}>{t('预览替换', 'Preview replacements')}</button>
    </form>
    {preview && <div className="diagram-replace-review">
      <div className="diagram-replace-summary">
        <span role="status">{!rows.length ? t('此范围内没有可替换的文字。', 'There are no text changes in this scope.') :
          t('已选 {count} 处替换', count === 1 ? '{count} replacement selected' : '{count} replacements selected',
            { count: formatNumber(count) })}</span>
        {available.length > 1 && <Button className="ghost" onClick={() => setExcluded(
          new Set(picked.length === available.length ? available.map(({ key }) => key) : []))}>
          {picked.length === available.length ? t('取消全选', 'Clear selection') : t('全选', 'Select all')}</Button>}
      </div>
      {rows.length > 0 && <ul className="diagram-replace-list" aria-label={t('替换预览结果', 'Replacement preview results')}>
        {rows.slice(offset, offset + pageSize).map((entry) => {
          const selected = occurrences.get(entry.key)?.index;
          const label = labels[entry.kind];
          return <li key={entry.key} className="diagram-replace-entry">
            <label className="diagram-check diagram-replace-entry-title">
              <input type="checkbox" checked={!entry.issue && !excluded.has(entry.key)} disabled={Boolean(entry.issue)}
                aria-label={t('替换 ', 'Replace ') + entry.pageName + ' · ' + textExcerpt(entry.label || label, 0)}
                onChange={(event) => toggle(entry.key, event.target.checked)} />
              <strong>{entry.pageName}</strong><span>{label}</span><span>{entry.count} {t('处', entry.count === 1 ? 'match' : 'matches')}</span>
            </label>
            <div className="diagram-replace-values">
              <div><span>{t('原文', 'Before')}</span><bdi>{textExcerpt(entry.before, entry.at)}</bdi></div>
              {entry.issue ? <p className="error-text">{entry.issue === 'length' ?
                t('替换结果超过 ' + entry.limit + ' 字符。', 'Replacement exceeds ' + entry.limit + ' characters.') : entry.issue === 'empty' ?
                  t('泳道或阶段名称需要保留文字。', 'Lane or phase names need text.') : t('此处文字相同。', 'This occurrence is unchanged.')}</p> :
                <div><span>{t('替换后', 'After')}</span><bdi>{entry.after ? textExcerpt(entry.after, entry.at) : t('留空', 'Empty')}</bdi></div>}
            </div>
            {entry.occurrences > 1 && <div className="diagram-replace-occurrences">
              <Button className="ghost" onClick={() => chooseOccurrence(entry, selected ? 0 : 1)}>
                {selected ? t('使用全部', 'Use all occurrences') : t('只改一处', 'Use one occurrence')}</Button>
              {selected && <>
                <IconButton icon={ChevronLeft} label={t('前一处', 'Previous occurrence')} disabled={selected === 1}
                  onClick={() => chooseOccurrence(entry, selected - 1)} />
                <span>{selected} / {entry.occurrences}</span>
                <IconButton icon={ChevronRight} label={t('后一处', 'Next occurrence')} disabled={selected === entry.occurrences}
                  onClick={() => chooseOccurrence(entry, selected + 1)} />
              </>}
            </div>}
          </li>;
        })}
      </ul>}
      {rows.length > pageSize && <Pagination offset={offset} total={rows.length} size={pageSize} onChange={setOffset} countLabel={t('项', 'fields')} />}
    </div>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={!count || Boolean(error)} onClick={applyPicked}>{t('应用所选替换', 'Apply selected replacements')}</Button>
    </div>
  </Dialog>;
}
