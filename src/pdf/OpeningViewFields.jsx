import { useLayoutEffect, useMemo, useState } from 'react';
import { Crosshair, Eye, RotateCcw } from 'lucide-react';
import { Button, Loader, Segmented } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { PdfPageCanvas } from './PdfPageCanvas.jsx';
import { PdfArrangedPages } from './PdfArrangedPages.jsx';
import { PdfPageJump } from './PdfPageJump.jsx';
import { startPdf } from './engine.js';
import { openingCanvasTarget, openingMagnification, openingTargetFromDestination, validOpeningTarget } from './opening-view.js';
import { indexPageLabels } from './page-label-navigation.js';
import { usePdfRequest } from './usePdfValue.js';

export const openingLayoutNames = {
  SinglePage: ['每次一页', 'Single page'],
  OneColumn: ['单列连续', 'Single column, continuous'],
  TwoColumnLeft: ['双列连续，奇数页在左', 'Two columns, odd pages on the left'],
  TwoColumnRight: ['双列连续，奇数页在右', 'Two columns, odd pages on the right'],
  TwoPageLeft: ['双页，奇数页在左', 'Two pages, odd pages on the left'],
  TwoPageRight: ['双页，奇数页在右', 'Two pages, odd pages on the right'],
};
export const openingPanelNames = {
  UseNone: ['仅页面', 'Page only'],
  UseOutlines: ['书签', 'Bookmarks'],
  UseThumbs: ['页面缩略图', 'Page thumbnails'],
  UseOC: ['图层', 'Layers'],
  UseAttachments: ['附件', 'Attachments'],
  FullScreen: ['全屏演示（桌面阅读器）', 'Full screen (desktop readers)'],
};
const magnifications = {
  default: ['阅读器默认缩放', 'Reader zoom'], page: ['适合整页', 'Fit page'],
  fit: ['适合宽度', 'Fit width'], height: ['适合高度', 'Fit height'],
  custom: ['百分比', 'Percentage'], region: ['原有区域', 'Saved area'],
};

function magnificationMode(target) {
  if (target?.type === 'FitR') return 'region';
  if (target?.type === 'XYZ' && target.values[2] !== null && target.values[2] !== 0) return 'custom';
  return openingMagnification(target) || 'default';
}

export function openingValueLabel(key, values, t, formatNumber) {
  if (key === 'openingLayout' || key === 'openingPanel') {
    const names = key === 'openingLayout' ? openingLayoutNames : openingPanelNames;
    return Object.hasOwn(names, values[key]) ? t(...names[values[key]]) : values[key] || t('由阅读器决定', 'Reader default');
  }
  const target = values.openingTarget;
  if (!target) return values.openingAction === 'other' ? t('原有打开指令', 'Existing opening instruction') :
    t('由阅读器决定', 'Reader default');
  const mode = magnificationMode(target);
  const zoom = mode === 'custom' ? formatNumber(target.values[2] * 100) + '%' : t(...magnifications[mode]);
  const page = t('第 {page} 页', 'Page {page}', { page: formatNumber(target.page) });
  return page + ' · ' + zoom;
}

async function previewReader(file, source, checked, signal) {
  const temporary = !source.pdf || file !== source.file;
  const reader = temporary ? startPdf(file, signal) : source.pdf;
  if (temporary) signal.addEventListener('abort', () => reader.close(), { once: true });
  try {
    await reader.info;
    signal.throwIfAborted();
    const [labels, initial] = await Promise.all([reader.pageLabels().catch(() => null), checked ? reader.openingView() : null]);
    return { reader, labels: indexPageLabels(labels), initial: openingTargetFromDestination(initial?.target) };
  } catch (error) {
    if (temporary) reader.close();
    throw error;
  }
}

export function OpeningViewFields({ source, original, checked, current, changes, edit, currentPage, disabled: busy, inputRef,
  pendingPage, setPendingPage, focusEntry }) {
  const { t, formatNumber } = useLanguage();
  const [pageRevision, resetPage] = useState(0);
  const disabled = busy || pendingPage;
  const [picking, setPicking] = useState(false);
  const [whole, setWhole] = useState(false);
  const [attempt, retry] = useState(0);
  const file = checked?.file ?? original;
  const previewKey = useMemo(() => file && { file, attempt }, [file, attempt]);
  const preview = usePdfRequest(previewKey, source.signal, (signal) => previewReader(file, source, Boolean(checked), signal));
  const useDraft = (key) => Object.hasOwn(changes, key) ? changes[key] : current[key];
  const target = useDraft('openingTarget');
  const mode = magnificationMode(target);
  const page = target?.page ?? 1;
  const title = preview.value?.labels?.labels[page - 1];
  const previewTarget = checked ? preview.value?.initial : validOpeningTarget(target) ? target : null;
  const destination = useMemo(() => openingCanvasTarget(previewTarget), [previewTarget]);
  const layout = useDraft('openingLayout');
  const version = Number(current.effectiveVersion);
  const xyz = target?.type === 'XYZ' ? target.values : [null, null, null];
  const zoom = xyz[2];
  const hasPoint = xyz[0] !== null || xyz[1] !== null;
  const numberText = zoom === '' || zoom === null ? '' : String(Math.round(zoom * 100_000) / 1000);
  const marker = previewTarget?.type === 'XYZ' && previewTarget.values.slice(0, 2).every(Number.isFinite) ?
    previewTarget.values.slice(0, 2) : null;

  useLayoutEffect(() => { if (preview.value) focusEntry?.(); }, [preview.value, focusEntry]);

  function choosePage(next) {
    if (target?.page === next) return;
    setPicking(false);
    const replacement = mode === 'region' ? { type: 'Fit', values: [] } : target?.type === 'XYZ' || !target ?
      { type: 'XYZ', values: [null, null, zoom] } : { type: target.type, values: target.values.map(() => null) };
    edit('openingTarget', { page: next, ...replacement });
  }

  function chooseMagnification(next) {
    setPicking(false);
    if (next === 'page') edit('openingTarget', { page, type: 'Fit', values: [] });
    else if (next === 'fit' || next === 'height') edit('openingTarget', { page, type: next === 'fit' ? 'FitH' : 'FitV', values: [null] });
    else edit('openingTarget', { page, type: 'XYZ', values: [xyz[0], xyz[1], next === 'custom' ? 1 : null] });
  }

  function choosePoint([x, y]) {
    setPicking(false);
    setWhole(false);
    edit('openingTarget', { page, type: 'XYZ', values: [x, y, zoom] });
  }

  return <div className="opening-view-settings">
    <div className="opening-view-controls">
      <div>
        <PdfPageJump key={pageRevision} label={t('起始页', 'Starting page')} submitLabel={t('使用这页', 'Use page')} current={page} pages={current.pages}
          index={preview.value?.labels} go={choosePage} onDraft={setPendingPage} inputRef={inputRef} disabled={busy || preview.pending} />
        {pendingPage && <div className="opening-view-inline">
          <span className="muted" role="status">{t('确认页码后即可预览。', 'Confirm the typed page to preview.')}</span>
          <button className="subtle-button" type="button" onClick={() => resetPage(pageRevision + 1)}>{t('取消', 'Cancel')}</button>
        </div>}
        <div className="opening-view-inline">
          <button className="subtle-button" type="button" disabled={disabled || !currentPage || currentPage > current.pages || target?.page === currentPage}
            onClick={() => choosePage(currentPage)}>{t('使用正在看的页', 'Use the current page')}</button>
          {(target || current.openingAction === 'other' && !Object.hasOwn(changes, 'openingTarget')) &&
            <button type="button" className="subtle-button" disabled={disabled} onClick={() => { setPicking(false); edit('openingTarget', null); }}>
              {t('移除打开位置', 'Clear saved starting position')}</button>}
        </div>
        {!target && current.openingAction === 'other' && !Object.hasOwn(changes, 'openingTarget') && <p className="muted">
          {t('文件已有打开指令。设置起始页会替换该指令。', 'The PDF has an existing opening instruction. Choosing a starting page will replace it.')}</p>}
      </div>
      <label className="document-properties-field">
        <span>{t('打开时的缩放', 'Opening magnification')}</span>
        <select value={mode} disabled={disabled} onChange={(event) => chooseMagnification(event.target.value)}>
          {Object.entries(magnifications).filter(([value]) => value !== 'region' || mode === 'region').map(([value, label]) =>
            <option key={value} value={value}>{t(...label)}</option>)}
        </select>
      </label>
      {mode === 'custom' && <label className="document-properties-field opening-view-percent">
        <span>{t('缩放百分比', 'Zoom percentage')}</span>
        <input type="number" min="1" max="6400" step="any" value={numberText} disabled={disabled}
          onChange={(event) => {
            const value = event.target.valueAsNumber;
            edit('openingTarget', { page, type: 'XYZ', values: [xyz[0], xyz[1], value >= 1 && value <= 6400 ? value / 100 : ''] });
          }} />
      </label>}
      {(mode === 'custom' || mode === 'default') && <div className="opening-view-inline">
        <Button icon={Crosshair} disabled={disabled || !preview.value} onClick={() => setPicking(!picking)}>
          {picking ? t('取消选点', 'Cancel point selection') : t('在页上选位置', 'Set a point on the page')}</Button>
        {hasPoint && <Button icon={RotateCcw} disabled={disabled} onClick={() => {
          setPicking(false);
          edit('openingTarget', { page, type: 'XYZ', values: [null, null, zoom] });
        }}>{t('清除选点', 'Clear point')}</Button>}
      </div>}
      <label className="document-properties-field">
        <span>{t('打开时显示', 'Navigation on open')}</span>
        <select value={useDraft('openingPanel') ?? ''} disabled={disabled} onChange={(event) => edit('openingPanel', event.target.value || null)}>
          <option value="">{t('由阅读器决定', 'Reader default')}</option>
          {Object.entries(openingPanelNames).map(([value, label]) => <option key={value} value={value}
            disabled={value === 'UseOC' && version < 1.5 || value === 'UseAttachments' && version < 1.6}>{t(...label)}</option>)}
        </select>
      </label>
      <label className="document-properties-field">
        <span>{t('页面排列', 'Page layout')}</span>
        <select value={useDraft('openingLayout') ?? ''} disabled={disabled} onChange={(event) => edit('openingLayout', event.target.value || null)}>
          <option value="">{t('由阅读器决定', 'Reader default')}</option>
          {Object.entries(openingLayoutNames).map(([value, label]) => <option key={value} value={value}
            disabled={value.startsWith('TwoPage') && version < 1.5}>{t(...label)}</option>)}
        </select>
      </label>
    </div>
    <section className="opening-view-preview" aria-label={t('打开位置预览', 'Opening location preview')}>
      <header><Eye size={16} aria-hidden="true" /><strong>{checked ? t('核对副本', 'Verified copy') : t('打开位置预览', 'Opening location preview')}</strong>
        <bdi>{title && title !== String(page) ? `${title} · ` : ''}{t('第 {page} 页', 'Page {page}', { page: formatNumber(page) })}</bdi></header>
      <div className="opening-preview-options"><Segmented label={t('预览范围', 'Preview area')} value={picking || whole ? 'page' : 'opening'}
        onChange={(next) => { setPicking(false); setWhole(next === 'page'); }} items={[
          { id: 'opening', label: t('打开时', 'On open') }, { id: 'page', label: t('整页', 'Whole page') },
        ]} /></div>
      <div className="opening-view-preview-stage" dir="ltr">
        {preview.error ? <div className="opening-view-preview-empty" dir="auto"><p role="alert">{t('无法绘制这个预览。', 'The opening preview could not be rendered.')}</p>
          <Button onClick={() => retry(attempt + 1)}>{t('重试预览', 'Retry preview')}</Button></div> : preview.value ?
          !picking && !whole && layout && layout !== 'SinglePage' && Object.hasOwn(openingLayoutNames, layout) ?
          <PdfArrangedPages key={`${layout}:${page}:${checked ? 'checked' : 'draft'}`} pdf={preview.value.reader} page={previewTarget?.page ?? page}
            total={current.pages} layout={layout} zoom={openingMagnification(previewTarget) || 'fit'} destination={destination} allowCopy={false} /> :
          <PdfPageCanvas pdf={preview.value.reader} page={previewTarget?.page ?? page} zoom={picking || whole ? 'page' : openingMagnification(previewTarget) || 'fit'}
            allowCopy={false} destination={picking || whole ? null : destination} markPoint={whole || picking ? marker : null}
            pickPoint={picking && !disabled ? choosePoint : undefined} /> :
          <div className="opening-view-preview-empty" dir="auto"><Loader>{t('正在读取页面…', 'Reading the page…')}</Loader></div>}
      </div>
      {picking && <p className="muted" role="status">{t('在整页预览中点选打开时对准的位置。用键盘激活会选择中心。',
        'Choose the spot to align when opening. Activating with the keyboard selects the center.')}</p>}
    </section>
  </div>;
}
