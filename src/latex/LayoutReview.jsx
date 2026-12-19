import { useRef } from 'react';
import { X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader } from '../shared/ui.jsx';
import { layoutBlockPositions } from './ColumnsDialog.jsx';
import { columnLayoutCopy } from './columnLayoutCopy.js';
import { LayoutTrialComparison } from './LayoutTrialComparison.jsx';

const flowExample = [
  '\\documentclass{article}',
  '\\usepackage{multicol}',
  '\\begin{document}',
  '\\begin{multicols}{2}',
  '% ...',
  '\\end{multicols}',
  '\\end{document}',
].join('\n');

function issueLocation(t, issue) {
  const { page, anchor } = issue.box;
  return t('第 ' + page + ' 页', 'Page ' + page) + ' · ' + layoutBlockPositions(t, anchor.count)[anchor.block];
}

function describeIssue(t, { type, box, points, firstPage }) {
  if (type === 'width') return [
    t('内容超出栏宽', 'Content exceeds the column width'),
    t('超出 ' + points + ' pt。可加宽该栏或拆开长内容。', points + ' pt outside the column. Widen it or break up the long content.'),
  ];
  if (type === 'height') return [
    t('内容超出正文区', 'Content extends beyond the text area'),
    points + ' pt',
  ];
  return [
    t('两排内容分布在不同页', 'Rows are on separate pages'),
    t('第一排在第 ' + firstPage + ' 页，第二排在第 ' + box.page + ' 页。', 'First row on page ' + firstPage + ', second row on page ' + box.page + '.'),
  ];
}

export function LayoutChecksDialog({ issues, inspect, open, dismiss }) {
  const { t, locale } = useLanguage();
  const first = useRef(null);

  return <Dialog title={t('排版检查', 'Layout checks')} dismiss={dismiss} initialFocus={first} className="latex-layout-checks-dialog">
    <ul className="latex-layout-checks-list">
      {issues.map((issue, index) => {
        const { type, box: { anchor } } = issue;
        const [title, detail] = describeIssue(t, issue);
        return <li key={index} data-overflow={type !== 'split'}>
          <strong>{title}</strong>
          <p>{type === 'height' ? detail + ' · ' + columnLayoutCopy(locale).height : detail}</p>
          {type === 'height' && <details>
            <summary>LaTeX · multicol</summary>
            <pre dir="ltr"><code>{flowExample}</code></pre>
          </details>}
          <p className="latex-layout-check-location">{issueLocation(t, issue)} · <code>{anchor.path}:{anchor.line}</code></p>
          <div className="latex-layout-check-actions">
            <Button ref={index === 0 ? first : undefined} onClick={() => inspect(issue)}>{t('在 PDF 上查看', 'Show on PDF')}</Button>
            <Button onClick={() => open(issue)}>{type === 'split'
              ? t('打开第二排', 'Open second row') : t('编辑内容块', 'Edit block')}</Button>
          </div>
        </li>;
      })}
    </ul>
  </Dialog>;
}

export function LayoutReviewBar({ issue, fit, busy, focusRef, fitRef, list, edit, tryFit, follow, close }) {
  const { t } = useLanguage();
  const { type, points, firstPage, box } = issue;
  const title = describeIssue(t, issue)[0];
  return <div className="latex-layout-review" data-kind={type} role="group" aria-label={t('PDF 排版标记', 'PDF layout marks')}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); close(); } }}>
    <div className="latex-layout-review-text" role="status">
      <strong>{title}{points ? ' · ' + points + ' pt' : ''}</strong>
      <span>{type === 'split' ? t('第 ' + firstPage + '、' + box.page + ' 页', 'Pages ' + firstPage + ' and ' + box.page)
        : issueLocation(t, issue)}</span>
    </div>
    <div className="latex-layout-review-actions">
      {type === 'split' && <Button onClick={() => follow(firstPage)}>{t('第一排', 'First row')}</Button>}
      {type === 'split' && <Button onClick={() => follow(box.page)}>{t('第二排', 'Second row')}</Button>}
      {fit && <Button ref={fitRef} onClick={tryFit} disabled={busy}>{t('试配栏宽', 'Try fitting widths')}</Button>}
      <Button ref={focusRef} onClick={edit} disabled={busy}>{t('编辑内容块', 'Edit block')}</Button>
      {list}
      <IconButton icon={X} label={t('关闭排版标记', 'Close layout marks')} onClick={close} />
    </div>
  </div>;
}

export function LayoutFitDialog({ plan, pending, stage, compileProgress, original, build, review, current, dismiss, apply }) {
  const { t } = useLanguage();
  const ready = current && !pending && review?.fits;
  const left = plan.leftShare;
  const previous = plan.originalShare;
  const right = Number((100 - left).toFixed(1));
  const error = build?.issues.find(({ severity }) => severity === 'error');
  const overflow = build?.result?.layoutIssues.find(({ type, box }) => type !== 'split' && box.anchor.key === plan.key);
  return <Dialog wide title={t('试配栏宽', 'Try fitting widths')} dismiss={dismiss} className="latex-writing-dialog latex-fit-dialog">
    <div className="latex-fit-content">
      <p>{t('左栏 ' + previous + '% → ' + left + '%，右栏 ' + right + '%。',
        'Left column ' + previous + '% → ' + left + '%, right column ' + right + '%.')}</p>
      {!current ? <p role="alert">{t('源码已更新。请编译后重新检查排版。', 'The source changed. Recompile to check the layout again.')}</p>
        : pending ? <Loader {...compileProgress}>{stage}</Loader>
          : ready ? <p role="status">{t('试排通过。同组内容块均在排版范围内。', 'Trial verified. The blocks in this layout fit.')}</p>
            : <div className="latex-fit-failure" role="alert">
            <p>{error?.message || t('试排未能确认整组版块都能容纳。可返回手动调整内容。',
              'The trial could not verify that every block fits. Adjust the layout manually.')}</p>
            {overflow && <p>{issueLocation(t, overflow)} · {describeIssue(t, overflow)[0]} · {overflow.points} pt</p>}
          </div>}
      {current && !pending && review && <LayoutTrialComparison original={original} candidate={build.result} review={review}
        count={plan.target.blocks.length} />}
    </div>
    <div className="dialog-actions">
      <Button onClick={dismiss}>{pending ? t('取消试排', 'Cancel trial') : t('返回 PDF', 'Back to PDF')}</Button>
      {ready && <Button variant="primary" onClick={apply}>{t('应用栏宽', 'Apply widths')}</Button>}
    </div>
  </Dialog>;
}
