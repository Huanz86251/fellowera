import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, number, useFocusRequest } from '../../shared/ui.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { fieldLabel, formPlacementNames } from './form-values.js';
import { formLayoutPage } from './form-layout.js';
import { formTabChange, formTabMethod, formTabPage, moveTabStop } from './form-tab-order.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { pageKey } from './session.js';
import './form-tab-order.css';

const sameKeys = (left, right) => left.length === right.length && left.every((key, index) => key === right[index]);
const keysOf = (stops) => stops.map(({ key }) => key);

function stopName(stop) {
  const { widget, reset } = stop.entry;
  return reset ? widget.caption || fieldLabel(widget.fieldInfo) : fieldLabel(widget.fieldInfo);
}

function PageNumbers({ page, widgets, stops, labels, affected, current, pick, ready, revision, render, signal, busy }) {
  const { t } = useLanguage();
  const layout = useMemo(() => formLayoutPage(page, widgets), [page, widgets]);
  const boxes = useMemo(() => new Map(layout.entries.map(({ key, original }) => [key, original])), [layout]);
  return <PagePlacementPreview page={page} ready={ready} revision={revision} render={render} signal={signal} mark={layout.mark}
    alt={t(`第 ${number(page.index + 1)} 页的字段预览`, `Fields on page ${number(page.index + 1)}`)}>
    {(style) => <div className="form-tab-page-numbers" style={style}>
      {stops.map((stop, index) => {
        const box = boxes.get(stop.entry.key);
        if (!box) return null;
        const position = { left: box.x / layout.width * 100 + '%', top: box.y / layout.height * 100 + '%',
          width: box.width / layout.width * 100 + '%', height: box.height / layout.height * 100 + '%' };
        return <button className={affected.has(stop.key) ? 'form-tab-number warning' : 'form-tab-number'}
          type="button" key={stop.key} style={position} tabIndex={-1} disabled={busy}
          aria-label={t(`在页面上选择第 ${index + 1} 项 `, `Select step ${index + 1} on page `) + labels.get(stop.key)}
          title={labels.get(stop.key)} aria-pressed={current?.key === stop.key} onClick={() => pick(stop.key, true)}>
          <span>{index + 1}</span>
        </button>;
      })}
    </div>}
  </PagePlacementPreview>;
}

export function FormTabOrderDialog({ page, pages, widgetsByPage, valueFor, encrypted, ready, render, signal, revision,
  error, busy, dismiss, apply }) {
  const { t } = useLanguage();
  const originalMethod = formTabMethod(page);
  const [method, setMethod] = useState(originalMethod);
  const [manual, setManual] = useState(null);
  const [rangeActive, setRangeActive] = useState(false);
  const [range, setRange] = useState(String(page.index + 1));
  const [previewIndex, setPreviewIndex] = useState(page.index);
  const [active, setActive] = useState(null);
  const [query, setQuery] = useState('');
  const [positionEdit, setPositionEdit] = useState(null);
  const [testing, setTesting] = useState(false);
  const [keepOverlap, setKeepOverlap] = useState(false);
  const [dropGuide, setDropGuide] = useState(null);
  const [methodInput, focusMethod] = useFocusRequest();
  const list = useRef(null);
  const drag = useRef(null);
  const custom = method === 'manual';
  const readOnly = encrypted || busy;
  const original = useMemo(() => formTabPage(page, widgetsByPage, page.tabOrder, valueFor), [page, widgetsByPage, valueFor]);
  const rangeNumbers = useMemo(() => !custom && rangeActive ? pageSelection(range, pages.length) : [page.index + 1],
    [custom, rangeActive, range, pages.length, page.index]);
  const scoped = useMemo(() => (rangeNumbers ?? []).map((index) => pages[index - 1]).filter(Boolean).map((targetPage) => ({
    page: targetPage, ...formTabPage(targetPage, widgetsByPage, custom ? targetPage.tabOrder : method, valueFor),
  })), [rangeNumbers, pages, widgetsByPage, custom, method, valueFor]);
  const candidates = useMemo(() => scoped.filter(({ stops }) => stops.length), [scoped]);
  const preview = candidates.find(({ page: item }) => item.index === previewIndex) ?? candidates[0] ?? { page, stops: [], tagged: 0 };
  const widgets = widgetsByPage.get(pageKey(preview.page.ref)) ?? [];
  const stops = useMemo(() => {
    if (!custom || !manual) return preview.stops;
    const byKey = new Map(preview.stops.map((stop) => [stop.key, stop]));
    return manual.map((key) => byKey.get(key)).filter(Boolean);
  }, [custom, manual, preview.stops]);
  const labels = useMemo(() => formPlacementNames(formTabPage(preview.page, widgetsByPage, preview.page.tabOrder, valueFor)
    .stops.map((stop) => ({ key: stop.key, field: stop.entry.widget.fieldInfo, label: stopName(stop) })), (name, index, total) =>
    t(`${name} · 第 ${index} 处，共 ${total} 处`, `${name} · Placement ${index} of ${total}`)),
  [preview.page, widgetsByPage, valueFor, t]);
  const activeIndex = Math.max(0, stops.findIndex(({ key }) => key === active));
  const current = stops[activeIndex];
  const target = positionEdit && positionEdit.key === current?.key && positionEdit.index === activeIndex
    ? positionEdit.value : String(activeIndex + 1);
  const needle = query.trim().toLocaleLowerCase();
  const visible = stops.map((stop, index) => ({ stop, index })).filter(({ stop }) =>
    [labels.get(stop.key), stop.entry.widget.fieldInfo.name].some((name) => name.toLocaleLowerCase().includes(needle)));
  const proposals = useMemo(() => candidates.map((candidate) => formTabChange(candidate.page, method,
    widgetsByPage.get(pageKey(candidate.page.ref)) ?? [], custom ? stops : candidate.stops)),
  [candidates, custom, method, stops, widgetsByPage]);
  const changes = proposals.flatMap(({ change }) => change ? [change] : []);
  const overlap = proposals[0]?.overlap.size ?? 0;
  const affected = new Set(overlap ? stops.filter(({ placements }) =>
    placements.some(({ key }) => proposals[0].overlap.has(key))).map(({ key }) => key) : []);
  const untagged = method === 'structure' ? candidates.filter(({ tagged }) => !tagged) : [];
  const unidentified = proposals.some(({ issue }) => issue === 'reference');
  const canApply = !readOnly && changes.length > 0 && !unidentified && !untagged.length && (!overlap || keepOverlap);
  useEffect(focusMethod, [focusMethod]);

  function chooseMethod(next) {
    if (next === 'manual' && !manual) setManual(keysOf(formTabPage(page, widgetsByPage, method, valueFor).stops));
    setMethod(next);
    setTesting(false);
    setKeepOverlap(false);
    setPositionEdit(null);
  }

  function pick(key, reveal = false) {
    setActive(key);
    setPositionEdit(null);
    if (reveal) {
      const selected = list.current?.querySelector('[data-stop="' + CSS.escape(key) + '"]');
      if (selected) selected.scrollIntoView({ block: 'nearest' });
      else setQuery('');
    }
  }

  function changeOrder(keys) {
    setManual(keys);
    setKeepOverlap(false);
    setTesting(false);
    setPositionEdit(null);
  }

  function move(key, targetIndex) {
    changeOrder(moveTabStop(keysOf(stops), key, targetIndex));
    pick(key);
  }

  function drop(event, stop) {
    const from = drag.current;
    drag.current = null;
    setDropGuide(null);
    if (!from || from === stop.key || !custom || readOnly) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const target = stops.filter(({ key }) => key !== from).findIndex(({ key }) => key === stop.key);
    move(from, target + Number(event.clientY >= bounds.top + bounds.height / 2));
  }

  function rehearse(event) {
    if (!testing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setTesting(false);
    }
    if (event.key !== 'Tab') return;
    const next = stops[activeIndex + (event.shiftKey ? -1 : 1)];
    if (!next) {
      setTesting(false);
      return;
    }
    event.preventDefault();
    pick(next.key, true);
  }

  const position = Number(target);
  const moveTo = Number.isInteger(position) && position >= 1 && position <= stops.length && position !== activeIndex + 1;
  return <Dialog wide className="form-tab-dialog" title={t('填写顺序', 'Field tab order')}
    description={t('查看按 Tab 时经过的字段。可按版面自动排列，也可设置自己的顺序。',
      'Review where Tab moves next. Choose a page rule or set a custom sequence.')}
    dismiss={() => { if (!busy) dismiss(); }}>
    <div className="form-tab-settings">
      <label className="field">{t('顺序规则', 'Order rule')}
        <select ref={methodInput} value={method} disabled={Boolean(busy)} onChange={(event) => chooseMethod(event.target.value)}>
          <option value="default">{t('使用阅读器默认顺序', 'Reader default')}</option>
          <option value="rows">{t('逐行从左到右', 'Page rows')}</option>
          <option value="columns">{t('逐列从上到下', 'Page columns')}</option>
          <option value="structure">{t('按文档标签', 'Document tags')}</option>
          <option value="manual">{t('自定义顺序', 'Custom sequence')}</option>
        </select>
      </label>
      {!custom && pages.length > 1 && <label className="check-label"><input type="checkbox" checked={rangeActive}
        onChange={(event) => setRangeActive(event.target.checked)} disabled={Boolean(busy)} />
        {t('应用到页码范围', 'Use a page range')}</label>}
      {!custom && rangeActive && <label className="field">{t('页码，例如 1, 3–5', 'Pages, for example 1, 3–5')}
        <input value={range} onPaste={pastePageRange} disabled={Boolean(busy)} onChange={(event) => setRange(event.target.value)} /></label>}
      {candidates.length > 1 && <label className="field">{t('预览页', 'Preview page')}
        <select value={preview.page.index} disabled={Boolean(busy)} onChange={(event) => {
          setPreviewIndex(Number(event.target.value));
          setTesting(false);
        }}>
          {candidates.map(({ page: item }) => <option key={item.index} value={item.index}>
            {t(`第 ${number(item.index + 1)} 页`, `Page ${number(item.index + 1)}`)}
          </option>)}
        </select>
      </label>}
    </div>
    {['rows', 'columns', 'structure'].includes(method) && <p className="muted">
      {t('各 PDF 阅读器会根据这条规则计算顺序。用自定义顺序可以把审核过的字段顺序写入 PDF。',
        'PDF readers calculate this rule. Custom sequence stores the reviewed field order in the PDF.')}
    </p>}
    {custom && <div className="form-tab-sort">
      <Button disabled={readOnly || stops.length < 2} onClick={() => changeOrder(keysOf(formTabPage(page, widgetsByPage, 'rows', valueFor).stops))}>
        {t('按行生成顺序', 'Sort across rows')}
      </Button>
      <Button disabled={readOnly || stops.length < 2} onClick={() => changeOrder(keysOf(formTabPage(page, widgetsByPage, 'columns', valueFor).stops))}>
        {t('按列生成顺序', 'Sort down columns')}
      </Button>
      <Button disabled={readOnly || sameKeys(keysOf(stops), keysOf(original.stops))} onClick={() => changeOrder(keysOf(original.stops))}>
        {t('恢复原顺序', 'Restore original sequence')}
      </Button>
    </div>}
    <div className="form-tab-workspace">
      <section aria-label={t('字段顺序列表', 'Field sequence')} className="form-tab-list">
        <label className="field">{t('查找字段', 'Find a field')}
          <input type="search" value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} /></label>
        <ol className="form-tab-stops" ref={list}>
          {visible.map(({ stop, index }) => <li key={stop.key} value={index + 1} draggable={custom && !readOnly}
            className={dropGuide?.key === stop.key ? (dropGuide.after ? 'form-tab-drop-after' : 'form-tab-drop-before') : undefined}
            onDragStart={(event) => {
              drag.current = stop.key;
              event.dataTransfer.setData('application/x-strata-tab-stop', stop.key);
              event.dataTransfer.effectAllowed = 'move';
            }} onDragEnd={() => { drag.current = null; setDropGuide(null); }}
            onDragOver={(event) => {
              if (custom && !readOnly && drag.current) {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (drag.current === stop.key) return setDropGuide(null);
                const bounds = event.currentTarget.getBoundingClientRect();
                const after = event.clientY >= bounds.top + bounds.height / 2;
                setDropGuide((previous) => previous?.key === stop.key && previous.after === after ? previous : { key: stop.key, after });
              }
            }} onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setDropGuide(null);
            }} onDrop={(event) => drop(event, stop)}>
            <button type="button" disabled={busy} className={affected.has(stop.key) ? 'form-tab-stop warning' : 'form-tab-stop'}
              aria-pressed={current?.key === stop.key}
              data-stop={stop.key} onClick={() => pick(stop.key)}>
              <span className="form-tab-index">{index + 1}</span>
              <span className="form-tab-name">{labels.get(stop.key)}</span>
              {stop.placements.length > 1 && <small>{t(`${number(stop.placements.length)} 个选项`, `${number(stop.placements.length)} choices`)}</small>}
              {custom && !readOnly && <GripVertical aria-hidden="true" size={16} />}
            </button>
          </li>)}
        </ol>
        {!visible.length && <p className="muted">{stops.length ? t('未找到匹配的字段。', 'No matching fields.') :
          t('此页没有可填写的字段。', 'This page has no fillable fields.')}</p>}
        {custom && current && <div className="form-tab-move">
          <Button icon={ArrowUp} disabled={readOnly || activeIndex === 0} onClick={() => move(current.key, activeIndex - 1)}>
            {t('提前一位', 'Move earlier')}
          </Button>
          <Button icon={ArrowDown} disabled={readOnly || activeIndex >= stops.length - 1} onClick={() => move(current.key, activeIndex + 1)}>
            {t('后移一位', 'Move later')}
          </Button>
          <form onSubmit={(event) => { event.preventDefault(); if (moveTo && !readOnly) move(current.key, position - 1); }}>
            <label className="field">{t('移至第几项', 'Move to position')}
              <input type="number" min="1" max={stops.length} value={target} disabled={readOnly}
                onChange={(event) => setPositionEdit({ key: current.key, index: activeIndex, value: event.target.value })} /></label>
            <button type="submit" className="button" disabled={!moveTo || readOnly}>{t('移动', 'Move')}</button>
          </form>
        </div>}
      </section>
      <section className="form-tab-paper" aria-label={t('页面顺序预览', 'Tab order on page')}>
        <PageNumbers page={preview.page} widgets={widgets} stops={stops} labels={labels} current={current} pick={pick} ready={ready} busy={busy}
          affected={affected} render={render} revision={revision} signal={signal} />
        <div className="form-tab-rehearse">
          <Button disabled={!stops.length || busy} aria-pressed={testing} onKeyDown={rehearse}
            onClick={() => {
              if (!testing && stops.length) pick(stops[0].key, true);
              setTesting(!testing);
            }}>
            {testing ? t('结束按键试填', 'Finish rehearsal') : t('试按 Tab', 'Try the Tab key')}
          </Button>
          {current && <p role="status">{activeIndex + 1} / {stops.length} · {labels.get(current.key)}</p>}
        </div>
        {testing && <p className="muted">{t('按 Tab 或 Shift+Tab 查看下一项或上一项，Esc 结束。',
          'Press Tab or Shift+Tab to review the next or previous field. Escape ends rehearsal.')}</p>}
      </section>
    </div>
    <div className="form-tab-status">
      {encrypted && <p>{t('此加密 PDF 可预览顺序。请在可编辑的未加密副本中应用顺序。',
        'Review the order here. Apply changes in an editable, unencrypted copy.')}</p>}
      {!rangeNumbers && <p role="status">{t('请输入有效页码范围。', 'Enter a valid page range.')}</p>}
      {untagged.length > 0 && <p role="status">{t(
        `第 ${untagged.map(({ page }) => page.index + 1).join(', ')} 页没有链接到字段的文档标签。请选择其他顺序规则或调整页码。`,
        `Pages ${untagged.map(({ page }) => page.index + 1).join(', ')} have no tags linked to fields. Choose another rule or adjust the page range.`)}</p>}
      {unidentified && <p role="status">{t('部分表单字段缺少可重排的引用。请选择自动顺序规则。',
        'Some fields have no saved reference for reordering. Choose a page rule.')}</p>}
      {overlap > 0 && <label className="check-label"><input type="checkbox" checked={keepOverlap} disabled={busy}
        onChange={(event) => setKeepOverlap(event.target.checked)} />
        {t(`确认新的覆盖顺序，涉及 ${number(overlap)} 个重叠字段`, `Confirm the new stacking order for ${number(overlap)} overlapping fields`)}
      </label>}
      {error && <p role="alert" className="error-text">{error}</p>}
    </div>
    <footer className="dialog-actions form-tab-footer">
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={!canApply} onClick={() => apply(changes)}>
        {busy ? t('正在保存…', 'Saving…') : t('应用填写顺序', 'Apply tab order')}
      </Button>
    </footer>
  </Dialog>;
}
