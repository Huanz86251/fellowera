import { useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { reviewSourceLine } from './reviewTrialLocations.js';
import { TrialSource } from './TrialSource.jsx';
import { DiagnosticFilters } from './DiagnosticFilters.jsx';
import { filterDiagnostics } from './diagnosticRepairs.js';

const rowsAtOnce = 20;

function ImpactList({ label, rows, render }) {
  const { t, formatNumber } = useLanguage();
  const [visible, setVisible] = useState(rowsAtOnce);
  if (!rows.length) return null;
  const more = Math.min(rows.length - visible, rowsAtOnce);
  return <section className="latex-review-impact-group" aria-label={label}>
    <h5>{label} <bdi dir="ltr">({formatNumber(rows.length)})</bdi></h5>
    <ul aria-label={label}>{rows.slice(0, visible).map((row) => <li key={row.id}>{render(row)}</li>)}</ul>
    {more > 0 && <Button onClick={() => setVisible((count) => count + more)}>
      {t('再显示 {count} 项', 'Show {count} more', { count: formatNumber(more) })}
    </Button>}
  </section>;
}

function ImpactLocations({ build, project, locations, id, side, selection, focus, select, edit, showPdf, label }) {
  const { t, formatNumber } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  if (!locations.length) return null;
  const unique = [...new Map(locations.map((location) => [location.path + ':' + location.line, location])).entries()];
  const hidden = unique.length - 3;
  const issue = selection?.id === id && selection.side === side ? selection.issue : null;
  const position = issue && build && reviewSourceLine(build, issue.path, issue.line);
  return <div className="latex-review-impact-locations">
    {label && <small>{label}</small>}
    <div className="latex-review-impact-links">
      {unique.slice(0, expanded ? undefined : 3).map(([name, location]) => <Button key={name}
        aria-pressed={issue?.path === location.path && issue?.line === location.line}
        onClick={() => select({ id, issue: location, side })}><bdi>{name}</bdi></Button>)}
      {hidden > 0 && <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? t('收起部分位置', 'Show fewer lines')
          : t('另外 {count} 处', hidden === 1 ? 'Show {count} more line' : 'Show {count} more lines', { count: formatNumber(hidden) })}
      </Button>}
    </div>
    {issue && <TrialSource issue={issue} project={project} focus={focus} edit={edit?.(issue.path)}
      preview={position ? () => showPdf(side, issue, position) : undefined} />}
  </div>;
}

export function ReviewImpactPanel({ impact, current, currentProject, baselineLabel, candidate, edit, showPdf, repair, children }) {
  const { t, formatNumber } = useLanguage();
  const [query, setQuery] = useState('');
  const [file, setFile] = useState('');
  const [selection, setSelection] = useState(null);
  const [focus, requestFocus] = useFocusRequest();
  const { warnings, references, limited } = impact;
  const warningTitles = {
    citation: t('未解析的文献引文', 'Unresolved citation'),
    reference: t('未解析的交叉引用', 'Unresolved cross-reference'),
    duplicate: t('重复定义的标签', 'Duplicate label'),
  };
  const referenceTitles = {
    citation: t('引文', 'Citation'),
    reference: t('交叉引用', 'Cross-reference'),
    bibliography: t('仅加入书目', 'Bibliography inclusion'),
  };
  const status = [];
  const newLabel = t('新增警告', 'New warnings');
  const clearedLabel = t('消除的警告', 'Cleared warnings');
  const frequencyLabel = t('警告次数变化', 'Warning frequency changed');
  const referenceLabel = t('源码中的引用键', 'Source reference keys');
  const countValue = (count) => ({ count: formatNumber(count) });
  if (warnings) {
    const { added, cleared, frequency } = warnings;
    if (added.length) status.push(t('新增警告 {count}',
      added.length === 1 ? '{count} new warning' : '{count} new warnings', countValue(added.length)));
    if (cleared.length) status.push(t('消除警告 {count}',
      cleared.length === 1 ? '{count} cleared warning' : '{count} cleared warnings', countValue(cleared.length)));
    if (frequency.length) status.push(t('频次变化 {count}',
      frequency.length === 1 ? '{count} warning count changed' : '{count} warning counts changed', countValue(frequency.length)));
    if (!status.length) status.push(t('警告无变化', 'Warnings unchanged'));
  }
  if (references.length) status.push(t('引用键变化 {count}',
    references.length === 1 ? '{count} reference key changed' : '{count} reference keys changed', countValue(references.length)));

  const pairWarnings = (rows) => rows?.map(({ before, after }) => ({
    id: before.id, before, after, key: after.key, message: after.message,
    locations: [...before.locations, ...after.locations],
  })) || [];
  const groups = {
    added: warnings?.added || [],
    cleared: warnings?.cleared || [],
    frequency: pairWarnings(warnings?.frequency),
    retained: pairWarnings(warnings?.retained),
    references: references.map((row) => ({ ...row, locations: [...row.before, ...row.after] })),
  };
  const all = Object.values(groups).flat();
  const files = [...new Set(all.flatMap(({ locations }) => locations.map(({ path }) => path)))].sort();
  const filtered = Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, filterDiagnostics(rows, query, file)]));
  const shown = Object.values(filtered).reduce((count, rows) => count + rows.length, 0);
  const searching = Boolean(query.trim() || file);

  const select = (next) => { setSelection(next); requestFocus(); };
  function locations(id, side, entries, label = false) {
    const name = side === 'current' ? baselineLabel ?? t('当前稿', 'Current draft') : t('试编译稿', 'Trial draft');
    return <ImpactLocations id={id} side={side} build={side === 'current' ? current : candidate}
      project={side === 'current' ? currentProject : candidate.project} label={label && name}
      locations={file ? entries.filter((location) => location.path === file) : entries} selection={selection} focus={focus} select={select}
      showPdf={showPdf} edit={side === 'candidate' ? edit : undefined} />;
  }
  function warningTitle(row) {
    return warningTitles[row.type]
      ? <><strong>{warningTitles[row.type]}</strong> <code><bdi>{row.key}</bdi></code></>
      : <strong><bdi>{row.message}</bdi></strong>;
  }
  function repairAction(row) {
    if (!repair || !warningTitles[row.type]) return null;
    return <Button className="latex-diagnostic-repair-button" onClick={(event) => repair(row, event.currentTarget)}>
      {t('查看修复选项', 'Review repair options')}</Button>;
  }
  return <details className="latex-review-impact">
    <summary>
      <strong>{t('编译与引用变化', 'Compile and reference changes')}</strong>
      {status.length > 0 && <span> · <bdi>{status.join(' · ')}</bdi></span>}
    </summary>
    {all.length > 0 && <DiagnosticFilters label={t('搜索警告和引用键', 'Search warnings and reference keys')}
      query={query} file={file} files={files} setQuery={setQuery} setFile={setFile} total={all.length} shown={shown} />}
    {searching && !shown && <p className="latex-help">{t('未找到匹配的警告或引用键。', 'No matching warnings or reference keys.')}</p>}
    {!warnings && (limited || !baselineLabel) && <p className="latex-help">{limited
      ? t('其中一份编译报告达到诊断上限，无法可靠地对照警告。', 'A build reached the diagnostic limit, so its warnings cannot be compared reliably.')
      : t('当前稿需要先成功编译，才能对照警告。', 'The current draft needs a successful build to compare warnings.')}</p>}
    {warnings?.engineChanged && <p className="latex-help">{t('两份稿件使用不同的编译引擎，报告格式可能不同。',
      'The builds use different engines, which may report warnings differently.')}</p>}
    {warnings && <>
      <ImpactList label={newLabel} rows={filtered.added} render={(row) => <>
        <div>{warningTitle(row)}</div>
        {locations(row.id, 'candidate', row.locations)}
        {repairAction(row)}
      </>} />
      <ImpactList label={clearedLabel} rows={filtered.cleared} render={(row) => <>
        <div>{warningTitle(row)}</div>
        {locations(row.id, 'current', row.locations)}
      </>} />
      <ImpactList label={frequencyLabel} rows={filtered.frequency}
        render={({ id, before, after }) => <>
          <div>{warningTitle(after)} <strong><bdi dir="ltr">{formatNumber(before.count)} → {formatNumber(after.count)}</bdi></strong></div>
          {locations(id, 'current', before.locations, true)}
          {locations(id, 'candidate', after.locations, true)}
          {repairAction(after)}
        </>} />
      {filtered.retained.length > 0 && <details className="latex-review-retained" open={searching || undefined}>
        <summary>{t('原有警告 {count} 项', filtered.retained.length === 1 ? '{count} warning remains' : '{count} warnings remain',
          countValue(filtered.retained.length))}</summary>
        <ImpactList label={t('原有警告', 'Existing warnings')} rows={filtered.retained} render={({ id, before, after }) => <>
          <div>{warningTitle(after)}</div>
          {locations(id, 'current', before.locations, true)}
          {locations(id, 'candidate', after.locations, true)}
          {repairAction(after)}
        </>} />
      </details>}
    </>}
    <ImpactList label={referenceLabel} rows={filtered.references} render={(row) => <>
      <div><strong>{referenceTitles[row.kind]}</strong> <code><bdi>{row.key}</bdi></code>
        <small>{t('源码出现次数', 'Uses in source')} <bdi dir="ltr">{formatNumber(row.before.length)} → {formatNumber(row.after.length)}</bdi></small>
      </div>
      {locations('source:' + row.id, 'current', row.before, true)}
      {locations('source:' + row.id, 'candidate', row.after, true)}
    </>} />
    {children}
  </details>;
}
