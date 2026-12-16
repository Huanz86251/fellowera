import { useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ListChecks, SpellCheck } from 'lucide-react';
import { Button, Dialog, Segmented } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { checkManuscript } from './manuscript.js';

import { SourceChangePreview } from './SourceChangePreview.jsx';
import { SpellingReview } from './SpellingReview.jsx';

function ManuscriptOverview({ project, select, repair }) {
  const { t } = useLanguage();
  const { files, issues } = useMemo(() => checkManuscript(project), [project]);
  const [error, setError] = useState('');
  const totals = files.reduce((sum, file) => [sum[0] + file.words, sum[1] + file.characters, sum[2] + file.formulas], [0, 0, 0]);

  function description(issue) {
    if (issue.type === 'include') return t('找不到要插入的文件', 'Included file is missing');
    if (issue.type === 'duplicate') return issue.kind === 'cite' ? t('参考文献键重复', 'Duplicate citation key') : t('引用标签重复', 'Duplicate reference label');
    return issue.kind === 'cite' ? t('找不到参考文献键', 'Citation key is missing') : t('找不到引用标签', 'Reference label is missing');
  }

  return <>
    <p className="latex-help">{t('以下是正文估算。宏命令或特殊排版可能影响结果。', 'Estimated from the document body. Macros and special layouts can affect the totals.')}</p>
    <div className="latex-manuscript-counts" aria-label={t('文稿字数估算', 'Estimated manuscript counts')}>
      <span><strong>{totals[0]}</strong>{t('词', totals[0] === 1 ? 'word' : 'words')}</span>
      <span><strong>{totals[1]}</strong>{t('中日韩文字', totals[1] === 1 ? 'CJK character' : 'CJK characters')}</span>
      <span><strong>{totals[2]}</strong>{t('处公式', totals[2] === 1 ? 'formula' : 'formulas')}</span>
    </div>
    {files.length > 0 && <details className="latex-manuscript-files">
      <summary>{t('按文件查看字数', 'Counts by file')}</summary>
      <dl>{files.map(({ path, words, characters }) => <div key={path}>
        <dt><code>{path}</code></dt>
        <dd>{words} {t('词', 'words')} · {characters} {t('字', 'characters')}</dd>
      </div>)}</dl>
    </details>}
    <p className="latex-manuscript-status" role="status"><ListChecks size={17} />{issues.length
      ? t('找到 ' + issues.length + ' 处可检查的问题', issues.length + (issues.length === 1 ? ' issue to review' : ' issues to review'))
      : t('未发现可识别的引用或文件问题', 'No recognized reference or file issues')}</p>
    {issues.length > 0 && <ul className="latex-manuscript-issues">
      {issues.slice(0, 100).map((issue, index) => <li key={index}>
        <div><strong>{description(issue)}</strong><code>{issue.key}</code></div>
        {issue.replace && <SourceChangePreview source={project.files[issue.path]} from={issue.from} to={issue.to} insert={issue.replace} />}
        <div className="latex-manuscript-issue-actions">
          <Button icon={ArrowRight} onClick={() => select(issue)}>{issue.path}:{issue.line}</Button>
          {issue.replace && <Button icon={Check} onClick={() => setError(repair(issue, project) || '')}>
            {t('改为 ' + issue.replace, 'Change to ' + issue.replace)}</Button>}
        </div>
      </li>)}
    </ul>}
    {issues.length > 100 && <p className="latex-help">{t('显示前 100 处。', 'Showing the first 100 issues.')}</p>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </>;
}

export function ManuscriptDialog({ project, activeFile, view, setView, preferences, live, setLive, checkImmediately, select, visit, repair, apply, dismiss }) {
  const { t } = useLanguage();
  const lastEdit = useRef(null);
  const done = () => dismiss(lastEdit.current);
  return <Dialog wide title={t('文稿检查', 'Check manuscript')} dismiss={done} className="latex-writing-dialog">
    <div className="latex-manuscript-navigation">
      <Segmented label={t('检查类型', 'Manuscript checks')} value={view} onChange={setView} items={[
        { id: 'checks', label: t('字数与引用', 'Counts and references'), icon: ListChecks },
        { id: 'spelling', label: t('拼写', 'Spelling'), icon: SpellCheck },
      ]} />
    </div>
    <div className="latex-manuscript-scroll">
      {view === 'spelling'
        ? <SpellingReview project={project} activeFile={activeFile} preferences={preferences} live={live} setLive={setLive} checkImmediately={checkImmediately}
          visit={visit} apply={(plan, before, build) => {
          apply(plan, before, build);
          lastEdit.current = plan.first;
        }} />
        : <ManuscriptOverview project={project} select={select} repair={repair} />}
    </div>
    <div className="dialog-actions"><Button onClick={done}>{t('完成', 'Done')}</Button></div>
  </Dialog>;
}
