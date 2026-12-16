import { useEffect, useMemo, useState } from 'react';
import { Button, Dialog, number, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { formCopyPlan, formCopyPreview, formCopyTemplate, formCopyTransform, maxFormCopyWidgets } from './form-copy.js';
import { fieldLabel } from './form-values.js';
import './form-copy.css';

function initialRange(page, pages, maximum) {
  const targets = pages.filter((entry) => entry !== page);
  if (targets.length > maximum) return String(targets[0].index + 1);
  const parts = [];
  if (page.index) parts.push(page.index > 1 ? '1–' + page.index : '1');
  if (page.index + 1 < pages.length) parts.push(page.index + 2 < pages.length ? (page.index + 2) + '–' + pages.length : String(pages.length));
  return parts.join(', ');
}

export function FormCopyDialog({ source, widgets, pages, existing, ready, render, signal, revision, error, busy, dismiss, apply }) {
  const { t } = useLanguage();
  const field = widgets[0].fieldInfo;
  const maximum = Math.floor(maxFormCopyWidgets / widgets.length);
  const [mode, setMode] = useState(pages.length > 1 ? 'pages' : 'grid');
  const [answers, setAnswers] = useState('independent');
  const [range, setRange] = useState(() => initialRange(source, pages, maximum));
  const [keep, setKeep] = useState(true);
  const [skippedPlan, setSkippedPlan] = useState('');
  const [rows, setRows] = useState('2'), [columns, setColumns] = useState('1');
  const [gapX, setGapX] = useState('12'), [gapY, setGapY] = useState('12');
  const [moveX, setMoveX] = useState('0'), [moveY, setMoveY] = useState('0');
  const [showPage, setShowPage] = useState(null);
  const [scopeInput, focusScope] = useFocusRequest();
  const template = useMemo(() => formCopyTemplate(source, widgets), [source, widgets]);
  useEffect(focusScope, [focusScope]);

  const integers = [Number(rows), Number(columns)];
  const gaps = [Number(gapY), Number(gapX)];
  const gridSize = integers[0] * integers[1];
  const validGrid = integers.every((value) => Number.isInteger(value) && value >= 1) &&
    gaps.every((value) => Number.isFinite(value) && value >= 0 && value <= 5000) && gridSize > 1 && gridSize - 1 <= maximum;
  const numbers = mode === 'pages' ? pageSelection(range, pages.length, Math.min(pages.length, maximum + 1)) : null;
  const targets = mode === 'pages' ? (numbers ?? []).map((n) => pages[n - 1]).filter((page) => page !== source) : [source];
  const dx = Number(moveX), dy = Number(moveY);
  const validPosition = [dx, dy].every((value) => Number.isFinite(value) && Math.abs(value) <= 10_000);
  const offsets = mode === 'pages' ? validPosition ? [{ x: dx, y: dy }] : [] : validGrid ?
    Array.from({ length: gridSize - 1 }, (_, index) => ({
      x: ((index + 1) % integers[1]) * (template.bounds.width + gaps[1]),
      y: Math.floor((index + 1) / integers[1]) * (template.bounds.height + gaps[0]),
    })) : [];
  const groups = formCopyPlan(template, targets, existing, offsets);
  const valid = groups?.filter(({ issue }) => !issue) ?? [];
  const blocked = groups?.filter(({ issue }) => issue) ?? [];
  const blockedPlan = JSON.stringify(blocked.map(({ page, rects, issue }) => [page.index, rects, issue]));
  const skip = blocked.length > 0 && skippedPlan === blockedPlan;
  const previewPage = targets.find(({ index }) => index === showPage) ?? targets[0] ?? source;
  const preview = formCopyPreview(groups ?? [], previewPage);
  const canCopy = !busy && ready && valid.length > 0 && (!blocked.length || skip);
  const link = answers === 'linked';
  const layerCount = preview?.rects.length ?? 0;
  function movePreview(point) {
    const { x, y } = formCopyTransform(previewPage).pageToPixels(point);
    setMoveX((x - template.bounds.x).toFixed(1));
    setMoveY((y - template.bounds.y).toFixed(1));
  }

  return <Dialog wide className="form-copy-dialog" title={t('复制表单字段', 'Copy form field')}
    description={t(`来源字段「${fieldLabel(field)}」`, `Source field “${fieldLabel(field)}”`)} dismiss={() => { if (!busy) dismiss(); }}>
    <div className="form-copy-layout">
      <div className="form-copy-controls">
        <label className="field">{t('放置位置', 'Place copies')}
          <select ref={scopeInput} value={mode} disabled={busy} onChange={(event) => setMode(event.target.value)}>
            {pages.length > 1 && <option value="pages">{t('其他页面', 'On other pages')}</option>}
            <option value="grid">{t('当前页排列', 'Arrange on this page')}</option>
          </select>
        </label>
        <label className="field">{t('填写方式', 'How answers work')}
          <select value={answers} disabled={busy} onChange={(event) => setAnswers(event.target.value)}>
            <option value="independent">{t('各自填写', 'Fill each copy separately')}</option>
            <option value="linked">{t('填写一次，同步各处', 'Enter once and sync all placements')}</option>
          </select>
        </label>
        <p className="muted">{link ? t('每个位置都属于同一字段，改动会同步。', 'Every placement belongs to this field and shares its answer.') :
          t('每份副本都有独立字段和原字段的默认设置。', 'Each copy has its own field and keeps the original defaults.')}</p>
        {!link && <label className="check-label"><input type="checkbox" checked={keep} disabled={busy}
          onChange={(event) => setKeep(event.target.checked)} />{t('带上当前答案', 'Copy the current answer')}</label>}
        {mode === 'pages' ? <>
          <label className="field">{t('目标页码', 'Destination pages')}
            <input value={range}
              onPaste={pastePageRange} disabled={busy} onChange={(event) => setRange(event.target.value)} placeholder={t('例如 2–5, 8', 'e.g. 2–5, 8')} />
          </label>
          <div className="form-copy-pair">
            <label className="field">{t('向右移动（点）', 'Move right (pt)')}<input type="number" step="0.1" value={moveX} disabled={busy} onChange={(event) => setMoveX(event.target.value)} /></label>
            <label className="field">{t('向下移动（点）', 'Move down (pt)')}<input type="number" step="0.1" value={moveY} disabled={busy} onChange={(event) => setMoveY(event.target.value)} /></label>
          </div>
          <p className="muted">{t('点预览可指定各目标页上的左上角位置。', 'Click the preview to place the top-left corner on each destination page.')}</p>
        </> : <>
          <div className="form-copy-pair">
            <label className="field">{t('总行数', 'Total rows')}<input type="number" min="1" max={maximum + 1} value={rows} disabled={busy} onChange={(event) => setRows(event.target.value)} /></label>
            <label className="field">{t('总列数', 'Total columns')}<input type="number" min="1" max={maximum + 1} value={columns} disabled={busy} onChange={(event) => setColumns(event.target.value)} /></label>
            <label className="field">{t('行间距（点）', 'Row gap (pt)')}<input type="number" min="0" value={gapY} disabled={busy} onChange={(event) => setGapY(event.target.value)} /></label>
            <label className="field">{t('列间距（点）', 'Column gap (pt)')}<input type="number" min="0" value={gapX} disabled={busy} onChange={(event) => setGapX(event.target.value)} /></label>
          </div>
          <p className="muted">{t('原字段位于网格左上角，计入行列总数。', 'The original occupies the upper-left position and counts toward the grid.')}</p>
        </>}
        {(!groups || !offsets.length || !targets.length) && <p role="status" className="error-text">
          {t(`选好页码或排列。每次最多放置 ${number(maximum)} 份副本。`, `Choose a page range or grid with up to ${number(maximum)} copies.`)}
        </p>}
        {blocked.length > 0 && <div className="form-copy-blocked">
          <p role="status">{t(`${number(blocked.length)} 处超出页面或与已有字段重叠。`, blocked.length === 1 ?
            'One placement is outside a page or overlaps a field.' : `${number(blocked.length)} placements are outside a page or overlap a field.`)}</p>
          <ul>{blocked.slice(0, 6).map((entry, index) => <li key={index}>{t(`第 ${entry.page.index + 1} 页`, `Page ${entry.page.index + 1}`)}
            {' · '}{entry.issue === 'outside' ? t('超出页边', 'Outside the page') : t('字段重叠', 'Overlapping fields')}</li>)}</ul>
          {valid.length > 0 && <label className="check-label"><input type="checkbox" checked={skip} disabled={busy}
            onChange={(event) => setSkippedPlan(event.target.checked ? blockedPlan : '')} />
            {t('跳过这些位置', 'Skip these placements')}</label>}
        </div>}
        {error && <p role="alert" className="error-text">{error}</p>}
      </div>
      <div className="form-copy-preview">
        <label className="field">{t('预览页', 'Preview page')}
          <select value={previewPage.index} disabled={targets.length < 2 || busy} onChange={(event) => setShowPage(Number(event.target.value))}>
            {(targets.length ? targets : [source]).map((entry) =>
              <option key={entry.index} value={entry.index}>{t(`第 ${entry.index + 1} 页`, `Page ${entry.index + 1}`)}</option>)}
          </select>
        </label>
        <PagePlacementPreview page={previewPage} ready={ready} render={render} signal={signal} revision={revision} mark={preview?.mark}
          label={t('指定字段放置位置', 'Place fields in preview')} alt={t(`第 ${previewPage.index + 1} 页预览`, `Preview of page ${previewPage.index + 1}`)}
          choose={!busy && mode === 'pages' && targets.length ? movePreview : undefined}>
          {(style) => <span className="form-copy-outline" style={style} aria-hidden="true">
            {preview.rects.map((rect, index) => <span key={index} className={rect.issue ? 'blocked' : ''} style={rect.style} />)}
          </span>}
        </PagePlacementPreview>
        <p className="muted">{t(`预览显示 ${number(layerCount)} 个放置位置。`, layerCount === 1 ?
          'Preview shows one placement.' : `Preview shows ${number(layerCount)} placements.`)}</p>
      </div>
    </div>
    <footer className="dialog-actions">
      <Button disabled={busy} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" disabled={!canCopy} onClick={() => apply({ groups: valid, link, values: keep })}>
        {t(`放置 ${number(valid.length)} 份副本`, valid.length === 1 ? 'Place 1 copy' : `Place ${number(valid.length)} copies`)}
      </Button>
    </footer>
  </Dialog>;
}
