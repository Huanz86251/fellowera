import { useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';
import { indexEntryPlan } from './indexAuthoring.js';
import { sourcePoint } from './authoring.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';

export function indexAuthoringMessage(issue, t) {
  const messages = {
    selection: () => t('请选择能定位到一处源码的正文或标题文字。', 'Select body text or a heading that maps to one source location.'),
    word: () => t('请把选区扩展到词尾，再添加索引。', 'Extend the selection to the end of the word and try again.'),
    document: () => t('无法确定文档的索引位置。请在主文件或文档使用的章节中检查索引配置。', 'The index location is unclear. Check the index setup in the main file and its included chapters.'),
    backend: () => t('此处需要手动添加索引条目。当前工具支持 makeidx 和使用 MakeIndex 的 imakeidx。', 'Add this entry in source. Guided insertion supports makeidx and imakeidx with MakeIndex.'),
    style: () => t('请在源码中按当前 .ist 样式添加条目。', 'Add the entry in source using the rules of the active .ist style.'),
    term: () => t('请输入要打印在索引里的词条。', 'Enter the term to print in the index.'),
    length: () => t('这个词条太长。请缩短词条、排序词或上级条目。', 'Shorten the term, sort key or parent entry.'),
    duplicate: () => t('这个位置已经有相同的索引条目。', 'This location already contains the same index entry.'),
  };
  return messages[issue.error]?.() || '';
}

export function IndexEntryDialog({ request, stale, apply, dismiss }) {
  const { t } = useLanguage();
  const input = useRef(null);
  const [name, setName] = useState(request.indexes.find(({ error }) => !error)?.name ?? request.indexes[0].name);
  const [term, setTerm] = useState(request.term);
  const [sort, setSort] = useState('');
  const [parent, setParent] = useState('');
  const [problem, setProblem] = useState('');
  const plan = indexEntryPlan(request, { name, term, sort, parent });
  const changes = !plan.error && Object.entries(plan.changes).flatMap(([path, patches]) =>
    patches.map((patch) => ({ path, patch, source: request.project.files[path] })));
  function preview({ path, patch, source }) {
    return <div key={path + ':' + patch.from} className="latex-index-patch">
      <code className="latex-repair-path">{path}:{sourcePoint(source, patch.from).line}</code>
      <SourceChangePreview source={source} {...patch} inline />
    </div>;
  }
  return <Dialog title={t('添加索引条目', 'Add index entry')} className="latex-insertion-dialog latex-index-entry-dialog"
    initialFocus={input} dismiss={dismiss}>
    <form className="latex-dialog-form" onChange={() => setProblem('')} onSubmit={(event) => {
      event.preventDefault();
      if (!plan.error && !stale) setProblem(apply(plan) || '');
    }}>
      {request.indexes.length > 1 && <label>{t('添加到索引', 'Add to index')}
        <select value={name} onChange={(event) => setName(event.target.value)}>
          {request.indexes.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
      </label>}
      <label>{t('索引中显示的文字', 'Printed term')}
        <input ref={input} type="text" value={term} onChange={(event) => setTerm(event.target.value)} />
      </label>
      <details className="latex-index-options">
        <summary>{t('排序与子条目', 'Sorting and subentries')}</summary>
        <label>{t('排序词（可选）', 'Sort key (optional)')}
          <input type="text" value={sort} onChange={(event) => setSort(event.target.value)}
            placeholder={t('例如拼音', 'For example, Pinyin')} />
        </label>
        <label>{t('上级条目（可选）', 'Parent entry (optional)')}
          <input type="text" value={parent} onChange={(event) => setParent(event.target.value)} />
        </label>
      </details>
      {plan.error && <p role="status" className="latex-index-message">{indexAuthoringMessage(plan, t)}
        {plan.style && <> <code>{plan.style}</code></>}</p>}
      {changes && <div className="latex-index-changes">
        {preview(changes[0])}
        {changes.length > 1 && <details className="latex-index-options">
          <summary>{plan.setup ? t('在主文件中启用并打印索引', 'Enable and print the index in the main file')
            : t('在主文件末尾打印索引', 'Print the index at the end of the main file')}</summary>
          <div className="latex-index-changes">{changes.slice(1).map(preview)}</div>
        </details>}
      </div>}
      {stale ? <p className="error-text" role="alert">{t('源码已更新。请关闭核对窗口，再重新选择文字。',
        'The source changed. Close this review and select the text again.')}</p>
        : problem && <p className="error-text" role="alert">{problem}</p>}
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!!plan.error || !!problem || stale}>{t('添加并编译', 'Add and compile')}</Button>
      </div>
    </form>
  </Dialog>;
}
