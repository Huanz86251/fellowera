import { useMemo } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { diagnosticGuidance } from './diagnosticRepairs.js';
import { RepairEdits, RepairHint } from './DiagnosticRepairDialog.jsx';
import { keepReviewDefinition, replaceReviewChoice, reviewRepairScope } from './reviewTrialRepairs.js';

const excerpt = (value) => value.length > 360 ? value.slice(0, 360) + '…' : value;

function RepairScope({ scope }) {
  const { t } = useLanguage();
  const { kind, uses, discussions } = scope;
  const other = uses - 1;
  return <ul className="latex-review-repair-scope" aria-label={t('修复影响', 'Repair impact')}>
    <li>{kind === 'replace'
      ? t('改动 1 处源码引用，保留这个键的另外 ' + other + ' 处用法。',
        'Changes 1 literal use. Other uses of this key left as written: ' + other + '.')
      : t('试编译将检查书目或定义涉及的源码用法，共 ' + uses + ' 处。',
        'Literal uses to check in the next trial: ' + uses + '.')}</li>
    {discussions > 0 && <li>{t('将保留同行 ' + discussions + ' 条选中批注的位置。',
      'Selected discussions kept on this edited line: ' + discussions + '.')}</li>}
  </ul>;
}

function ReviewRepairOptions({ plan, topic, revise }) {
  const { t } = useLanguage();
  const guide = useMemo(() => diagnosticGuidance(plan.draft, topic), [plan.draft, topic]);
  const edits = useMemo(() => guide.fixes.flatMap((fix) => {
    const decision = replaceReviewChoice(plan, fix);
    return decision ? [{ ...fix, decision: { ...decision, scope: reviewRepairScope(plan, topic, guide, decision, fix) } }] : [];
  }), [plan, topic, guide]);
  const keep = useMemo(() => {
    const decision = keepReviewDefinition(plan, topic);
    return decision && { ...decision, scope: reviewRepairScope(plan, topic, guide, decision) };
  }, [plan, topic, guide]);
  return <div className="latex-review-repair">
    <RepairHint guide={guide} />
    {keep && <div className="latex-review-repair-keep">
      <p>{topic.type === 'database' ? t('这次选择删掉了所需文件。可保留当前稿中的文件。',
        'The selection removes the required file. You can keep the file from your current draft.')
        : t('这处修改移除了当前稿中的定义。可保留这段原文，再核对新试稿。',
          'This change removes a definition from your current draft. Keep the original text and check the new trial.')}</p>
      <code className="latex-repair-path">{keep.path}{keep.line ? ':' + keep.line : ''}</code>
      {keep.restored && <div className="latex-repair-preview">
        {keep.prior && <div><span>{t('试稿', 'Trial')}</span><code><del>{excerpt(keep.prior)}</del></code></div>}
        <div><span>{t('保留', 'Keep')}</span><code><ins>{excerpt(keep.restored)}</ins></code></div>
      </div>}
      <RepairScope scope={keep.scope} />
      <Button variant="primary" onClick={() => revise(keep)}>{topic.type === 'database'
        ? t('保留文件并重新试编译', 'Keep file and recompile trial')
        : t('保留定义并重新试编译', 'Keep definition and recompile trial')}</Button>
    </div>}
    <RepairEdits fixes={edits} project={plan.draft} apply={(fix) => revise(fix.decision)}
      scope={({ decision }) => <RepairScope scope={decision.scope} />} trial />
    {guide.fixes.length > 0 && !edits.length && <p className="latex-help">{t('这项修复涉及当前未选中的源码。可返回调整选择，或先在编辑器修复后刷新对照。',
      'This repair touches source outside the selected changes. Adjust the choices, or repair the source in the editor and refresh the comparison.')}</p>}
    {topic.type === 'database' && !keep && <p className="latex-help">{t('在当前项目补齐该路径的 .bib 后，再重新打开审阅对照。',
      'Add the required .bib at this path in the current project, then reopen the review.')}</p>}
  </div>;
}

export function ReviewRepairPane({ plan, topic, revise, back, focus }) {
  const { t } = useLanguage();
  const label = t('修复预览', 'Repair preview');
  return <section className="latex-trial-repair" aria-label={label}>
    <div className="latex-trial-repair-header">
      <h4 ref={focus} tabIndex={-1}>{label}</h4>
      <Button onClick={back}>{t('返回诊断', 'Back to diagnostics')}</Button>
      <code>{topic.path || topic.key}</code>
    </div>
    <ReviewRepairOptions plan={plan} topic={topic} revise={revise} />
  </section>;
}
