import { useEffect, useMemo, useState } from 'react';
import { Button, Dialog, Pagination, number, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { arrangeFormFields, canArrangeFormWidget, canResizeFormWidget, formLayoutPage, formLayoutPlan, maxLayoutWidgets } from './form-layout.js';
import { fieldLabel, formPlacementNames } from './form-values.js';
import './form-layout.css';

const listPageSize = 12;

function widgetName(widget) {
  const suffix = widget.onState ?? widget.exportValue;
  return fieldLabel(widget.fieldInfo) + (widget.fieldInfo.kind === 'radio' && suffix ? ' · ' + suffix : '');
}

function outlineStyle(rect, layout) {
  return { left: 100 * rect.x / layout.width + '%', top: 100 * rect.y / layout.height + '%',
    width: 100 * rect.width / layout.width + '%', height: 100 * rect.height / layout.height + '%' };
}

export function FormLayoutDialog({ page, widgets, selectedKey, encrypted, ready, render, signal, revision, error, busy, dismiss, apply }) {
  const { t } = useLanguage();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [reference, setReference] = useState('');
  const [history, setHistory] = useState(() => [new Map()]);
  const [notice, setNotice] = useState('');
  const [allowOverlap, setAllowOverlap] = useState(false);
  const [searchInput, focusSearch] = useFocusRequest();
  const layout = useMemo(() => formLayoutPage(page, widgets), [page, widgets]);
  const editable = useMemo(() => layout.entries.filter(({ widget }) => canArrangeFormWidget(widget)), [layout]);
  const labels = useMemo(() => formPlacementNames(editable.map(({ key, widget }) =>
    ({ key, field: widget.fieldInfo, label: widgetName(widget) })), (name, index, total) =>
    t('{name} · 第 {index} 处，共 {total} 处', '{name} · Placement {index} of {total}', { name, index, total })), [editable, t]);
  const [selected, setSelected] = useState(() => new Set(editable.some(({ key }) => key === selectedKey) ? [selectedKey] : []));
  const draft = history.at(-1);
  const plan = useMemo(() => formLayoutPlan(layout, draft), [layout, draft]);
  const query = search.trim().toLocaleLowerCase();
  const matches = editable.filter(({ key, widget }) => [labels.get(key), widget.fieldInfo.name]
    .some((name) => name.toLocaleLowerCase().includes(query)));
  const shown = matches.slice(offset, offset + listPageSize);
  const shownKeys = new Set(shown.map(({ key }) => key));
  const chosen = editable.filter(({ key }) => selected.has(key));
  const template = chosen.find(({ key }) => key === reference) ?? chosen[0];
  const canAlign = chosen.length > 1 && !busy;
  const canResize = canAlign && chosen.every(({ widget }) => canResizeFormWidget(widget, encrypted));
  const affected = plan.changes.length;
  const canSave = affected > 0 && !plan.outside.size && (allowOverlap || !plan.overlaps.size) && !busy;
  useEffect(focusSearch, [focusSearch]);

  function setChecked(keys, checked) {
    const next = new Set(selected);
    for (const key of keys) checked ? next.add(key) : next.delete(key);
    if (next.size > maxLayoutWidgets) {
      setNotice(t('每次最多选择 {maxlayoutwidgets} 个字段。', 'Select up to {maxlayoutwidgets} fields at a time.', { maxlayoutwidgets: number(maxLayoutWidgets) }));
      return;
    }
    setSelected(next);
    setNotice('');
  }

  function previewAction(action) {
    const next = arrangeFormFields(layout, draft, chosen, action, template);
    if (!next) {
      setNotice(t('所选字段之间没有足够的空间。先拉开两端的字段，或缩小字段后再试。',
        'There is not enough room between the outer fields. Move them farther apart or make the fields smaller.'));
      return;
    }
    if (next.size > maxLayoutWidgets) {
      setNotice(t('每次最多应用 {maxlayoutwidgets} 处改动。请先应用当前布局。',
        'Apply up to {maxlayoutwidgets} changes at a time. Save the current arrangement first.',
        { maxlayoutwidgets: number(maxLayoutWidgets) }));
      return;
    }
    if (next === draft) {
      setNotice(t('这些字段已按此方式排列。', 'The selected fields already use this arrangement.'));
      return;
    }
    setAllowOverlap(false);
    setNotice('');
    setHistory([...history.slice(-19), next]);
  }

  function goBack(reset = false) {
    setHistory(reset ? [new Map()] : history.slice(0, -1));
    setNotice('');
    setAllowOverlap(false);
  }

  const action = (id, label, disabled) => <Button key={id} disabled={disabled} onClick={() => previewAction(id)}>{label}</Button>;
  return <Dialog wide className="form-layout-dialog" title={t('排列字段', 'Arrange fields')}
    description={t('在第 {page} 页选择字段并预览改动。', 'Select fields on page {page} and preview their arrangement.', { page: number(page.index + 1) })}
    dismiss={() => { if (!busy) dismiss(); }}>
    <div className="form-layout-workspace">
      <section aria-label={t('本页字段', 'Fields on this page')} className="form-layout-list">
        <label className="field">{t('搜索字段', 'Find a field')}
          <input ref={searchInput} type="search" value={search} disabled={busy} onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }} /></label>
        <div className="form-layout-selection">
          <Button disabled={!shown.length || shown.every(({ key }) => selected.has(key)) || busy}
            onClick={() => setChecked(shown.map(({ key }) => key), true)}>{t('选择列表中的字段', 'Select listed fields')}</Button>
          <Button disabled={!selected.size || busy} onClick={() => setChecked(selected, false)}>{t('清除选择', 'Clear selection')}</Button>
        </div>
        <div className="form-layout-field-list">
          {shown.map(({ widget, key }) => <label className="form-layout-field" key={key}>
            <input type="checkbox" checked={selected.has(key)} disabled={busy} onChange={(event) => setChecked([key], event.target.checked)} />
            <span><strong>{labels.get(key)}</strong>
              {fieldLabel(widget.fieldInfo) !== widget.fieldInfo.name && <small>{widget.fieldInfo.name}</small>}
            </span>
          </label>)}
          {!shown.length && <p className="muted">{t('未找到匹配的字段。', 'No matching fields.')}</p>}
        </div>
        {matches.length > listPageSize && <Pagination offset={offset} total={matches.length} size={listPageSize} onChange={setOffset} countLabel="fields" />}
      </section>
      <section aria-label={t('页面预览', 'Page preview')} className="form-layout-paper">
        <PagePlacementPreview page={page} ready={ready} render={render} signal={signal} revision={revision} mark={layout.mark}
          alt={t('原始表单页面', 'Original form page')}>
          {(style) => <div className="form-layout-layer" style={style}>
            {layout.entries.filter(({ key }) => shownKeys.has(key) || selected.has(key) || draft.has(key) || plan.overlaps.has(key)).map((entry) => {
              const { key, widget, original } = entry;
              const updated = draft.get(key);
              const pickable = canArrangeFormWidget(widget);
              const warning = plan.overlaps.has(key) || plan.outside.has(key);
              const rect = outlineStyle(updated ?? original, layout);
              const className = ['form-layout-outline', updated && 'changed', warning && 'warning'].filter(Boolean).join(' ');
              return <div key={key}>
                {updated && <span className="form-layout-origin" aria-hidden="true" style={outlineStyle(original, layout)} />}
                {pickable ? <button type="button" className={className} style={rect} disabled={busy} tabIndex={-1}
                  title={labels.get(key)} aria-label={t('页面上的 ', 'On page: ') + labels.get(key)} aria-pressed={selected.has(key)}
                  onClick={() => setChecked([key], !selected.has(key))} /> :
                  <span className={className} aria-hidden="true" style={rect} />}
              </div>;
            })}
          </div>}
        </PagePlacementPreview>
        <p className="muted">{affected
          ? t('实线框显示新位置，虚线框标记原位置。', 'Solid outlines show the proposed boxes. Dashed outlines mark the original positions.')
          : t('可点击页面中的字段，也可用左侧复选框选择。', 'Click a field on the page or use its checkbox in the list.')}</p>
      </section>
      <section aria-label={t('排列选中字段', 'Arrange selected fields')} className="form-layout-controls">
        <h3 role="status">{t('已选 {count} 个字段', '{count} selected', { count: chosen.length })}</h3>
        <fieldset>
          <legend>{t('对齐字段', 'Align fields')}</legend>
          <div className="form-layout-options">
            {action('align:x:start', t('左边缘', 'Left edges'), !canAlign)}
            {action('align:x:center', t('横向居中', 'Horizontal centers'), !canAlign)}
            {action('align:x:end', t('右边缘', 'Right edges'), !canAlign)}
            {action('align:y:start', t('上边缘', 'Top edges'), !canAlign)}
            {action('align:y:center', t('纵向居中', 'Vertical centers'), !canAlign)}
            {action('align:y:end', t('下边缘', 'Bottom edges'), !canAlign)}
          </div>
        </fieldset>
        <fieldset>
          <legend>{t('等距排列', 'Equal gaps')}</legend>
          <div className="form-layout-options">
            {action('space:x', t('左右等距', 'Space across'), chosen.length < 3 || busy)}
            {action('space:y', t('上下等距', 'Space down'), chosen.length < 3 || busy)}
          </div>
        </fieldset>
        <fieldset>
          <legend>{t('统一尺寸', 'Match size')}</legend>
          <label className="field">{t('参考字段', 'Reference field')}
            <select value={template?.key ?? ''} disabled={!canResize} onChange={(event) => setReference(event.target.value)}>
              {!chosen.length && <option value="">{t('先选择字段', 'Select fields first')}</option>}
              {chosen.map(({ key }) => <option value={key} key={key}>{labels.get(key)}</option>)}
            </select>
          </label>
          <div className="form-layout-options">
            {action('size:width', t('同宽', 'Match width'), !canResize)}
            {action('size:height', t('同高', 'Match height'), !canResize)}
            {action('size:both', t('同宽同高', 'Match both'), !canResize)}
          </div>
          {canAlign && !canResize && <p className="muted">{t('选中的按钮或受保护的下拉字段支持移动。选择其他字段可统一尺寸。',
            'Selected buttons or protected dropdowns can be moved. Select other fields to match sizes.')}</p>}
        </fieldset>
        <fieldset>
          <legend>{t('在页面上居中', 'Center on page')}</legend>
          <div className="form-layout-options">
            {action('center:x', t('水平', 'Horizontally'), !chosen.length || busy)}
            {action('center:y', t('垂直', 'Vertically'), !chosen.length || busy)}
            {action('center:both', t('水平和垂直', 'Both axes'), !chosen.length || busy)}
          </div>
        </fieldset>
        {notice && <p className="form-layout-notice" role="status">{notice}</p>}
      </section>
    </div>
    <div className="form-layout-status">
      {plan.outside.size > 0 && <p role="status" className="error-text">
        {t('有 {count} 个字段超出页面边缘。请调整布局。',
          '{count} field boxes extend past the page edge. Adjust the arrangement to apply it.',
          { count: plan.outside.size })}
      </p>}
      {plan.overlaps.size > 0 && <label className="check-label">
        <input type="checkbox" checked={allowOverlap} disabled={busy} onChange={(event) => setAllowOverlap(event.target.checked)} />
        {t('保留预览中 {count} 个字段的重叠', 'Keep overlapping boxes for the {count} outlined fields', { count: plan.overlaps.size })}
      </label>}
      {error && <p role="alert" className="error-text">{error}</p>}
    </div>
    <footer className="dialog-actions form-layout-actions">
      <div>
        <Button disabled={history.length < 2 || busy} onClick={() => goBack()}>{t('撤销预览中的一步', 'Undo preview step')}</Button>
        <Button disabled={!affected || busy} onClick={() => goBack(true)}>{t('重置预览', 'Reset preview')}</Button>
      </div>
      <div>
        <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button variant="primary" disabled={!canSave} onClick={() => apply(plan.changes)}>
          {busy ? t('正在应用…', 'Applying…') : affected
            ? t('应用 {count} 处改动', 'Apply {count} changes', { count: affected }, 'Apply {count} change')
            : t('应用布局', 'Apply arrangement')}
        </Button>
      </div>
    </footer>
  </Dialog>;
}
