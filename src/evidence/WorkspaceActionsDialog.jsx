import { isCompositionKey } from '../shared/keyboard.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';

const formats = [['current', '当前工作台', 'Current workspace'], ['all', '全部格式', 'All formats'],
  ['pdf', 'PDF', 'PDF'], ['latex', 'LaTeX', 'LaTeX'], ['workbook', '工作表', 'Worksheets'],
  ['diagram', '工程图', 'Drawings'], ['structured', 'JSON 和 JSONL', 'JSON and JSONL'], ['workspace', '通用能力', 'Workspace features']];
const states = {
  authorized: ['会话可用', 'Available in this session'], 'requires-grant': ['需要授权', 'Needs permission'],
  'requires-source': ['需要授权资料', 'Needs an authorized source'], 'workbench-only': ['在工作台操作', 'Use in the workbench'],
  unavailable: ['此处不可用', 'Unavailable here'], planned: ['计划中', 'Planned'],
};

export function WorkspaceActionsDialog({ list, signal, dismiss }) {
  const { t } = useLanguage();
  const [format, setFormat] = useState('current');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const filter = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    const reading = AbortSignal.any([signal, controller.signal]);
    void list({ format, query, offset }, reading).then((value) => {
      if (!reading.aborted) setResult(value);
    }, (failure) => {
      if (!reading.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [format, query, offset, signal, list]);

  function reset(update) {
    setResult(null);
    setError('');
    setOffset(0);
    update();
  }

  return <Dialog wide title={t('工具与授权', 'Tools and access')} className="evidence-original evidence-action-inventory"
    initialFocus={filter} dismiss={dismiss}>
    <div className="evidence-inventory-filters">
      <label>{t('查找能力', 'Find an action')}
        <input ref={filter} type="search" value={query} maxLength={120}
          onChange={(event) => reset(() => setQuery(event.target.value))}
          onKeyDown={(event) => {
            if (isCompositionKey(event)) return;
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            dismiss();
          }} /></label>
      <label>{t('格式', 'Format')}
        <select value={format} onChange={(event) => reset(() => setFormat(event.target.value))}>
          {formats.map(([id, zh, en]) => <option key={id} value={id}>{t(zh, en)}</option>)}</select></label>
    </div>
    {error ? <p role="alert" className="error-text"><FailureMessage failure={error} /></p> :
      !result ? <Loader>{t('正在读取工作台能力…', 'Reading available actions…')}</Loader> :
        result.total === 0 ? <p role="status">{t('没有匹配的能力。', 'No matching actions.')}</p> : <>
          <ul className="evidence-action-list">
            {result.actions.map((action) => <li key={action.id}>
              <details><summary><strong>{action.labelZh ? t(action.labelZh, action.label) : action.label}</strong><small>{t(...states[action.state])}</small></summary>
                {(action.reason || action.description) && <p>{action.reason ?? action.description}</p>}
                <code>{action.tool ?? action.id}</code>
                {action.changeSchema && <pre>{JSON.stringify(action.changeSchema.properties, null, 2)}</pre>}
              </details>
            </li>)}
          </ul>
          <div className="evidence-action-pagination">
            <Button disabled={!offset} onClick={() => { setResult(null); setOffset(Math.max(0, offset - 20)); }}>{t('上一页', 'Previous')}</Button>
            <span role="status">{offset + 1}–{offset + result.actions.length} / {result.total}</span>
            <Button disabled={result.nextOffset == null} onClick={() => { setResult(null); setOffset(result.nextOffset); }}>{t('下一页', 'Next')}</Button>
          </div>
        </>}
  </Dialog>;
}
