import { previewPrefix } from '../shared/text-segments.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Workflow } from 'lucide-react';
import { Button, Loader, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { address, columnName, projectionTextLimit, readRange } from '../spreadsheet/cells.js';
import { figureScene } from './scene.js';
import { localId } from './media.js';
import { planWorksheetFlow, suggestWorkflowColumns, workflowColumns, workflowRowLimit, worksheetSource } from './worksheet-flow.js';
import { worksheetColumnLimit } from './worksheet-origin.js';
import { WorksheetVisibility } from './WorksheetVisibility.jsx';
import { readWorksheetHeadings, worksheetHeadings, startingWorksheetRange, worksheetRangeText as rangeText } from './worksheet-range.js';
import { planWorksheetRefresh, worksheetScope } from './worksheet-refresh.js';

function issueText(issue, t) {
  const names = {
    capacity: t('这些步骤和连线超出了当前绘图的剩余位置。请选较小的范围，或在新绘图中生成。', 'These steps and connectors exceed the space left in this drawing. Choose a smaller range or start a new drawing.'),
    empty: t('范围里没有可用的步骤。', 'This range has no workflow steps.'),
    missingId: t('缺少步骤编号。', 'A step ID is missing.'),
    duplicateId: t('步骤编号重复。', 'This step ID is repeated.'),
    longId: t('步骤编号最多 160 个字符。', 'Step IDs can contain up to 160 characters.'),
    missingLabel: t('缺少步骤名称。', 'A step name is missing.'),
    longLabel: t('步骤或连线文字最多 160 个字符。', 'Step or connector labels can contain up to 160 characters.'),
    longBand: t('部门和阶段名称最多 80 个字符。', 'Role and phase names can contain up to 80 characters.'),
    longCell: t('单元格最多可包含 {count} 个字符。请缩短内容。',
      'A cell can hold up to {count} characters. Shorten the value.', { count: projectionTextLimit }),
    unknownShape: t('不认识这个图形名称。', 'This shape name is not recognized.'),
    duplicateTarget: t('同一个后续步骤出现多次。', 'The same successor appears more than once.'),
    missingTarget: t('选中范围内找不到这个后续步骤。', 'This successor is missing from the selected range.'),
    labelCount: t('分支说明比后续步骤多。', 'There are more connector labels than successors.'),
    bands: t('部门或阶段太多，无法在一个泳道图中显示。请缩小范围。', 'There are too many roles or phases for one swimlane. Choose a smaller range.'),
    layout: t('这些步骤在同一张泳道图上排不下。请选择更小范围。', 'These steps cannot fit one swimlane diagram. Choose a smaller range.'),
    needsIds: t('请选择原流程图对应的步骤编号列。', 'Choose a column with the original step IDs.'),
    noMatchingIds: t('没有找到原流程图的步骤编号。请检查工作表、数据范围和编号列。', 'No step IDs match this flowchart. Check the worksheet, range, and ID column.'),
    ambiguousSource: t('当前图有重复的导入编号。请保留一组完整的步骤后重试。', 'This workflow has duplicate source IDs. Keep one complete set of steps and try again.'),
    lockedSource: t('请先显示并解锁流程图所在的图层。', 'Show and unlock the layers containing this workflow.'),
    noRoom: t('这一步在目标位置放不下。请扩大对应的泳道或阶段，再试一次。', 'This step cannot fit in its destination. Enlarge the corresponding lane or phase and try again.'),
  };
  return names[issue.code];
}

function WorkflowChanges({ result }) {
  const { t } = useLanguage();
  const groups = [
    ['step', 'added', t('新增步骤', 'Steps added')], ['step', 'changed', t('更新步骤', 'Steps updated')],
    ['step', 'removed', t('移除步骤', 'Steps removed')], ['link', 'added', t('新增连线', 'Connectors added')],
    ['link', 'changed', t('更新连线', 'Connectors updated')], ['link', 'removed', t('移除连线', 'Connectors removed')],
  ];
  const types = new Map(groups.map(([kind, action, name]) => [kind + ':' + action, name]));
  const totals = new Map();
  for (const { kind, action } of result.changes) {
    const key = kind + ':' + action;
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const retained = (totals.get('step:kept') ?? 0) + (totals.get('link:kept') ?? 0);
  const summary = [...types].filter(([key]) => totals.has(key)).map(([key, name]) => `${name} ${totals.get(key)}`).join(' · ');
  return <div className="worksheet-refresh-review">
    <p role="status">{summary ||
      (result.changed ? t('更新数据来源设置', 'Update worksheet settings') : t('没有需要更新的内容', 'No changes to apply'))}</p>
    {retained > 0 && <p>{t('保留 {count} 处手工改动。', 'Kept {count} manual edits.', { count: retained }, 'Kept {count} manual edit.')}</p>}
    {result.moved > 0 && <p>{t('{count} 个原有步骤随泳道或阶段调整位置。', '{count} existing steps move with lane or phase changes.', { count: result.moved })}</p>}
    {result.changes.length > 0 && <details open={result.changes.length <= 10}>
      <summary>{t('查看变更明细', 'Review individual changes')}</summary>
      <ul aria-label={t('变更明细', 'Individual changes')}>
        {result.changes.map(({ kind, action, key, previous, label }, index) => <li key={index}>
          <strong>{action === 'kept' ? t('保留手工改动', 'Keep manual edit') : types.get(`${kind}:${action}`)}</strong>
          <span dir="auto">{key}{label && ' · ' + (previous && previous !== label ? previous + ' → ' : '') + label}</span>
        </li>)}
      </ul>
    </details>}
  </div>;
}

function WorkflowPreview({ result, onInsert, onAdjust }) {
  const { t } = useLanguage();
  const url = useBlobUrl(result.image);
  const { steps, edges, roles, phases } = result.counts;
  const [adjustRef, focusAdjust] = useFocusRequest();
  const adjusting = Boolean(onAdjust);
  useEffect(() => { if (adjusting) focusAdjust(); }, [adjusting, focusAdjust]);
  const previewImage = url && <img src={url} alt={t('流程图预览', 'Preview of the generated flowchart')} />;
  return <section className="diagram-workflow-preview" aria-label={t('生成预览', 'Workflow preview')}>
    {result.refresh && <>
      <Button ref={adjustRef} icon={ArrowLeft} onClick={onAdjust}>{t('调整数据范围与列', 'Change range and columns')}</Button>
      <WorkflowChanges result={result.refresh} />
      {previewImage}
    </>}
    <div className="diagram-workflow-summary">
      {!result.refresh && <p role="status">{[
        t('{count} 个步骤', '{count} steps', { count: steps }, '{count} step'),
        t('{count} 条连线', '{count} connectors', { count: edges }, '{count} connector')
      ].join(' · ')}
        {roles ? t(' · {roles} 个部门', ' · {roles} roles', { roles }) : ''}
        {phases ? t(' · {phases} 个阶段', ' · {phases} phases', { phases }) : ''}</p>}
      <Button icon={Workflow} variant="primary" disabled={result.refresh && !result.refresh.changed} onClick={onInsert}>
        {result.refresh ? t('更新流程图', 'Update flowchart') : t('插入流程图', 'Insert flowchart')}</Button>
    </div>
    {!result.refresh && previewImage}
  </section>;
}

export function SheetWorkflow({ page, client, index, sheet, available, refresh, onBack, onInsert }) {
  const { t } = useLanguage();
  const [originalRange] = useState(() => startingWorksheetRange(page, refresh?.source));
  const [range, chooseRange] = useState(originalRange);
  const [draft, setDraft] = useState(() => rangeText(range));
  const [headingPage, setHeadingPage] = useState(null);
  const [includeHidden, setIncludeHidden] = useState(refresh?.source?.includeHidden ?? false);
  const headers = headingPage && worksheetHeadings(headingPage, includeHidden);
  const [mapping, setMapping] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef(0);
  const [rangeRef, focusRange] = useFocusRequest();
  const rangeReady = draft.trim().toUpperCase() === rangeText(range);
  useEffect(focusRange, [focusRange]);

  useEffect(() => {
    let active = true;
    setHeadingPage(null);
    setMapping(null);
    setResult(null);
    setError('');
    readWorksheetHeadings(client, index, range).then(page => {
      if (!active) return;
      setHeadingPage(page);
      const include = range === originalRange && refresh?.source?.includeHidden === true;
      setIncludeHidden(include);
      const labels = worksheetHeadings(page, include);
      if (!labels.length) return;
      setMapping(suggestWorkflowColumns(labels, range.left, refresh?.source?.columns));
    }).catch((failure) => {
      if (active && failure.name !== 'AbortError') setError(failure.message);
    });
    return () => { active = false; task.current++; };
  }, [client, index, range, refresh, originalRange]);

  function changeVisibility(include) {
    const labels = worksheetHeadings(headingPage, include);
    setIncludeHidden(include);
    setResult(null);
    setError('');
    if (!labels.length) { setMapping(null); return; }
    const visible = column => labels[column - range.left] != null;
    if (!mapping || !visible(mapping.label)) {
      setMapping(suggestWorkflowColumns(labels, range.left, refresh?.source?.columns));
    } else {
      // A disabled connector label is still saved with the drawing, even
      // though workflowColumns omits it from the preview projection.
      setMapping(Object.fromEntries(Object.entries(mapping).map(([field, column]) =>
        [field, Number.isInteger(column) && !visible(column) ? null : column])));
    }
  }

  function changeRange(event) {
    event.preventDefault();
    try {
      const area = readRange(draft.trim());
      if (area.top >= area.bottom || area.right - area.left >= worksheetColumnLimit) {
        setError(t('请选择一行表头和至少一行数据，最多选择 64 列。', 'Select a header and at least one data row, with up to 64 columns.'));
        return;
      }
      setDraft(rangeText(area));
      chooseRange(area);
    } catch {
      setError(t('请输入表格范围，例如 A1:G25。', 'Enter a range such as A1:G25.'));
    }
  }

  function changeMapping(field, raw) {
    const value = /^\d+$/.test(raw) ? Number(raw) : raw || null;
    setMapping((current) => ({ ...current, [field]: value }));
    setResult(null);
    setError('');
  }

  function columnPicker(field, label, choices = []) {
    return <label className="field" key={field}>{label}
      <select value={mapping[field] ?? ''} disabled={busy} onChange={(event) => changeMapping(field, event.target.value)}>
        {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        {headers.map((header, index) => {
          if (header === null) return null;
          const id = range.left + index;
          return <option key={id} value={id}>{columnName(id)}{header.trim() && ' · ' + previewPrefix(header.trim(), 100)}</option>;
        })}
      </select>
    </label>;
  }

  async function preview() {
    if (busy || !rangeReady || !mapping) return;
    if (refresh && !Number.isInteger(mapping.id)) { setResult({ issues: [{ code: 'needsIds' }] }); return; }
    const request = ++task.current;
    const columns = workflowColumns(mapping);
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const data = await client.call('project', { index, includeHidden, first: range.top + 1, last: range.bottom, columns, limit: workflowRowLimit(available) });
      if (task.current !== request) return;
      const title = previewPrefix(sheet.name, 160);
      const identity = Number.isInteger(mapping.id) ? { id: refresh?.id ?? localId(), source: worksheetSource(page, sheet, range, headers, mapping, includeHidden) } : undefined;
      const plan = planWorksheetFlow(data, columns, mapping, { available, title, identity,
        defaultRole: t('流程', 'Process'), defaultPhase: t('未指定阶段', 'Unspecified phase') });
      if (plan.issues) { setResult(plan); return; }
      const revised = refresh && planWorksheetRefresh(refresh.objects, refresh.layers, refresh.id, plan.items);
      if (revised?.issues) { setResult(revised); return; }
      const { drawingPreview } = await import('./export.js');
      if (task.current !== request) return;
      let scene = figureScene(plan.items);
      if (revised) {
        const items = [...worksheetScope(refresh.objects, refresh.id).items, ...worksheetScope(revised.objects, refresh.id).items];
        const retained = new Set(items.map(({ id }) => id));
        const pool = items.find(({ lanePool }) => lanePool);
        if (pool) {
          for (const item of revised.objects) if (item.lane?.pool === pool.id) retained.add(item.id);
        }
        scene = figureScene(revised.objects, undefined, refresh.layers).filter(({ id }) => retained.has(id));
      }
      const image = drawingPreview(scene, title, 24);
      setResult({ ...plan, image, refresh: revised });
    } catch (failure) {
      if (task.current === request && failure.name !== 'AbortError') setError(failure.message);
    } finally {
      if (task.current === request) setBusy(false);
    }
  }

  const optional = (label) => [['', label]];
  if (result?.refresh) return <div className="diagram-sheet-workflow">
    <WorkflowPreview result={result} onInsert={() => onInsert(result.refresh)}
      onAdjust={() => { setResult(null); focusRange(); }} />
  </div>;
  const skip = t('不使用', 'None');
  return <div className="diagram-sheet-workflow">
    <Button icon={ArrowLeft} onClick={onBack}>{t('返回工作表', 'Back to worksheets')}</Button>
    <form className="diagram-workflow-range" onSubmit={changeRange}>
      <label className="field">{t('数据范围', 'Data range')}
        <input ref={rangeRef} dir="ltr" value={draft} aria-describedby="workflow-range-guide" disabled={busy}
          onChange={(event) => { setDraft(event.target.value); setResult(null); setError(''); }} />
      </label>
      <button type="submit" className="button" disabled={busy}>{t('读取范围', 'Read range')}</button>
      <p className="muted" id="workflow-range-guide">{t('范围首行为表头。当前工作表', 'The first row is the header. Worksheet')} · {sheet.name}</p>
    </form>
    <WorksheetVisibility page={headingPage} checked={includeHidden} busy={busy || !rangeReady}
      onChange={changeVisibility} />
    {headers?.length > 0 && mapping && <>
      <div className="diagram-workflow-mapping">
        {columnPicker('id', t('步骤编号', 'Step ID'), optional(refresh ? t('请选择编号列', 'Choose an ID column') : t('使用行号', 'Use row numbers')))}
        {columnPicker('label', t('步骤名称', 'Step name'))}
        {columnPicker('next', t('后续步骤', 'Successors'), [['order', t('按行顺序连线', 'Connect in row order')], ['', t('无连线', 'No connectors')]])}
      </div>
      <details className="diagram-workflow-extra">
        <summary>{t('部门、阶段和图形设置', 'Roles, phases and shapes')}</summary>
        <div className="diagram-workflow-mapping">
          {columnPicker('role', t('部门或负责人', 'Role or owner'), optional(skip))}
          {columnPicker('phase', t('阶段', 'Phase'), optional(skip))}
          {columnPicker('edgeLabel', t('连线说明', 'Connector label'), optional(skip))}
          {columnPicker('shape', t('图形类型', 'Shape type'), optional(t('自动选择图形', 'Choose shapes automatically')))}
        </div>
      </details>
      <div className="dialog-actions"><Button icon={Workflow} onClick={preview} disabled={!rangeReady || busy}>
        {t('检查并预览', 'Review and preview')}
      </Button></div>
    </>}
    {busy && <Loader>{t('正在读取步骤…', 'Reading workflow steps…')}</Loader>}
    {!headers && !error && <Loader>{t('正在读取表头…', 'Reading column headings…')}</Loader>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {result?.issues && <section className="diagram-workflow-issues error-text" aria-label={t('需要调整的内容', 'Items to correct')}>
      <p role="alert">{t('发现 {count} 处需要调整', '{count} issues to correct', { count: result.issues.length }, '{count} issue to correct')}</p>
      <ul>{result.issues.slice(0, 8).map((issue, index) => <li key={index}>
        {Number.isInteger(issue.row) && <strong>{Number.isInteger(issue.column) ? address(issue.row, issue.column) : issue.row + 1} · </strong>}
        {issueText(issue, t)}{issue.value && <span> {previewPrefix(issue.value, 100)}</span>}
      </li>)}</ul>
    </section>}
    {result?.items && <WorkflowPreview result={result} onInsert={() => onInsert(result.items)} />}
  </div>;
}
