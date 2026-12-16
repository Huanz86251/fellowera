import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, number, Pagination, useBlobUrl } from '../shared/ui.jsx';
import { startPdf } from './engine.js';
import { FieldDescriptionPanel, matchingDescriptionFields } from './FieldDescriptions.jsx';
import { FigureDescriptionPanel } from './FigureDescriptions.jsx';
import { tagLocations, tagOperators } from './tag-locations.js';
import { PreflightEditActions } from './PreflightEdits.jsx';
import { readTaggedPage } from './preflight-reading.js';
import { ReadingOrderPanel, tagRole } from './ReadingOrderPanel.jsx';
import { renderRevisionPage } from './revision-page-image.js';
import { TableHeaderPanel, tableCellAddress, useTableHeaderView } from './TableHeaders.jsx';
import { usePdfRequest, usePdfValue } from './usePdfValue.js';
import { normalizedViewportBox, pageDetailBounds } from './viewport.js';

function TagOrder({ entries, t, root = false }) {
  return <ol className={root ? 'preflight-tag-order' : undefined}>
    {entries.map((entry, index) => <li key={index}>
      {entry.type === 'tag' ? <>
        <strong>{tagRole(entry.role, t)}</strong>
        {entry.lang && <span className="muted"> · {entry.lang}</span>}
        {entry.description && <p dir="auto">{entry.description}</p>}
        {entry.children.length > 0 && <TagOrder entries={entry.children} t={t} />}
      </> : entry.text ? <span dir="auto">{entry.text}</span> :
        <span className="muted">{entry.type === 'content' ? t('标记内容', 'Marked content') : t('关联的页面对象', 'Linked page object')}</span>}
    </li>)}
  </ol>;
}

function positionStyle({ x, y, width, height }) {
  return { left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' };
}

function tableRegions(table, page) {
  return table.cells.flatMap((cell) => {
    const place = cell.places.find((item) => item.page === page);
    return place ? [{ id: cell.path, marks: place.marks, rectangles: place.rectangles,
      bounds: cell.layoutPage === page ? cell.bounds : undefined }] : [];
  });
}

export function PreflightPageReview({ source, file, reader, target, total, close, figures, fields, fieldView, updateFieldView,
  editable, edits, reading, tableHeaders }) {
  const { t } = useLanguage();
  const [reviewPage, setPage] = useState(target.page);
  const [zoom, setZoom] = useState('100');
  const [opened, setOpened] = useState(null);
  const [problem, setProblem] = useState(false);
  const [selected, setSelected] = useState({});
  const imageViewport = useRef(null);
  const highlight = useRef(null);
  const matches = fields ? matchingDescriptionFields(fields.records, fieldView) : [];
  const selectedField = matches.find((field) => field.id === fieldView.id) ??
    matches.find((field) => field.missing && field.placements.some((place) => place.page === target.page && !place.description)) ??
    matches.find((field) => field.placements.some((place) => place.page === target.page)) ?? matches[0];
  const placementIndex = selectedField?.id === fieldView.id && selectedField?.placements[fieldView.placement] ? fieldView.placement :
    Math.max(0, selectedField?.placements.findIndex((place) => place.page === target.page && (!selectedField.missing || !place.description)) ?? 0);
  const placement = selectedField?.placements[placementIndex];
  const tableModel = useTableHeaderView(tableHeaders, edits);
  const page = reading?.view.page ?? tableModel?.page ?? placement?.page ?? reviewPage;
  const describing = Boolean(figures || fields || reading || tableModel);
  const controls = target.descriptions === 'widget';
  const fieldDetail = controls ? t('控件特写', 'Control close-up') : t('字段特写', 'Field close-up');
  const cellDetail = t('单元格特写', 'Cell close-up');
  const detailZoom = tableModel ? 'cell' : fields ? 'field' : 'figure';
  const figuresOnPage = figures?.records.filter((entry) => entry.page === page) ?? [];
  const figurePages = figures && [...new Set(figures.records.map((entry) => entry.page))].sort((a, b) => a - b);
  const active = figuresOnPage.find((entry) => entry.id === selected[page]) ??
    figuresOnPage.find((entry) => entry.missing && entry.editable) ?? figuresOnPage.find((entry) => entry.missing) ?? figuresOnPage[0];
  const groups = reading?.scan.value?.groups ?? [];
  const group = groups.find(({ id }) => id === reading?.view.group) ??
    groups.find(({ members }) => members.some((member) => member.places.some((place) => place.page === page))) ?? groups[0];
  const draftOrder = group && edits.orderFor(group);
  const rows = draftOrder && !reading?.view.original ? draftOrder.map((slot) => group.members[slot]) : group?.members ?? [];
  const selectedRow = rows.find(({ slot }) => slot === reading?.view.slot) ??
    rows.find((entry) => entry.places.some((place) => place.page === page)) ?? rows[0];
  const table = tableModel?.table;
  const regions = table ? tableRegions(table, page) : reading ? group?.members.flatMap((member) => {
    const place = member.places.find((item) => item.page === page);
    return place ? [{ id: member.slot, marks: place.marks, rectangles: place.rectangles }] : [];
  }) ?? [] : figuresOnPage;
  function orderPage(next) {
    reading.update((view) => ({ ...view, page: next, slot: null }));
  }
  function chooseRow(row) {
    reading.update((view) => ({ ...view, group: group.id, slot: row.slot,
      page: row.places.some((place) => place.page === view.page) ? view.page : row.page ?? view.page }));
  }
  function chooseGroup(selectedGroup) {
    reading.update((view) => ({ ...view, group: selectedGroup.id, slot: null, original: false,
      page: selectedGroup.members.some((entry) => entry.places.some((place) => place.page === view.page)) ? view.page : selectedGroup.page ?? view.page }));
  }
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const temporary = reader && file === source.file ? null : startPdf(file, signal, source.password);
    const pdf = temporary ?? reader;
    pdf.info.then((info) => {
      if (!signal.aborted) setOpened({ pdf, info });
    }).catch(() => { if (!signal.aborted) setProblem(true); });
    return () => { controller.abort(); temporary?.close(); };
  }, [reader, file]);

  const viewKey = tableModel ? 'table:' + page + ':' + tableModel.table.path : reading ? page + ':' + (group?.id ?? '') : page;
  const display = usePdfValue(opened ? viewKey : null, () => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const canvas = document.createElement('canvas');
    const { pdf, info } = opened;
    const request = (async () => {
      try {
        const item = await pdf.page(page);
        const operators = await tagOperators(item, regions, signal).catch(() => null);
        const rendered = await renderRevisionPage(pdf, page, canvas, 1380, signal, undefined, { recordOperations: Boolean(operators) });
        const viewport = item.getViewport({ scale: 1 });
        const locations = tagLocations(viewport, regions, operators, rendered?.operatorBounds);
        const order = await readTaggedPage(item, info.extractAllowed, signal, reading || tableModel ? regions : undefined).catch((issue) => {
          signal.throwIfAborted();
          return { entries: [], unavailable: Boolean(issue) };
        });
        return { rendered, order, locations, viewport };
      } finally { canvas.width = canvas.height = 0; }
    })();
    request.abort = () => controller.abort();
    return request;
  });
  const viewport = display.value?.viewport;
  const fieldLocation = useMemo(() => viewport && placement ? normalizedViewportBox(viewport, placement.bounds) : null,
    [viewport, placement]);
  const location = fields ? fieldLocation :
    display.value?.locations?.[tableModel?.selected.path ?? (reading ? selectedRow?.slot : active?.id)];
  const crop = !reading && zoom === detailZoom && location ? pageDetailBounds(location) : null;
  const detailKey = tableModel?.selected.path ?? (fields ? selectedField?.id + ':' + placementIndex : active?.id);
  const closeUp = usePdfRequest(crop ? `${page}:${detailKey}` : null, source.signal, async (signal) => {
    const canvas = document.createElement('canvas');
    try { return await renderRevisionPage(opened.pdf, page, canvas, 1380, signal, crop); }
    finally { canvas.width = canvas.height = 0; }
  });
  const cropped = Boolean(closeUp.value?.blob);
  const image = useBlobUrl(closeUp.value?.blob ?? display.value?.rendered?.blob);
  const order = display.value?.order;
  const snippetPageLimit = 24;
  const snippetStart = table && Math.floor(table.pages.indexOf(page) / snippetPageLimit) * snippetPageLimit;
  const tableText = usePdfRequest(opened?.info.extractAllowed && table?.pages.length > 1 ?
    `${table.path}:${snippetStart}` : null, source.signal, async (signal) => {
    const snippets = {};
    for (const numbered of table.pages.slice(snippetStart, snippetStart + snippetPageLimit)) {
      try {
        const item = await opened.pdf.page(numbered);
        const result = await readTaggedPage(item, true, signal, tableRegions(table, numbered));
        for (const [id, text] of Object.entries(result.snippets)) snippets[id] ??= text;
      } catch { signal.throwIfAborted(); }
    }
    return snippets;
  }, table?.path);
  const position = cropped && crop ? { x: (location.x - crop.x) / crop.width, y: (location.y - crop.y) / crop.height,
    width: location.width / crop.width, height: location.height / crop.height } : location;
  const pageCount = opened?.info.total ?? total;
  const zoomLabel = zoom === detailZoom && !location ? '100' : zoom;

  function revealPlacement() {
    if (!position || !imageViewport.current || !highlight.current) return;
    const box = highlight.current.getBoundingClientRect();
    const viewport = imageViewport.current;
    const view = viewport.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) viewport.scrollTop += (box.top + box.bottom - view.top - view.bottom) / 2;
    if (box.left < view.left || box.right > view.right) viewport.scrollLeft += (box.left + box.right - view.left - view.right) / 2;
  }
  useEffect(revealPlacement, [location, image, zoom]);
  const contents = <>
    <div className="preflight-page-toolbar">
      <Button icon={ArrowLeft} onClick={close}>{t('返回检查结果', 'Back to check results')}</Button>
      <label className="preflight-image-zoom">{t('页面缩放', 'Page zoom')}
        <select value={zoomLabel} onChange={(event) => setZoom(event.target.value)}>
          <option value="100">{t('适合宽度', 'Fit width')}</option>
          {figures && <option value="figure" disabled={!location}>{t('插图特写', 'Figure close-up')}</option>}
          {fields && <option value="field" disabled={!location}>{fieldDetail}</option>}
          {tableModel && <option value="cell" disabled={!location}>{cellDetail}</option>}
          {[125, 150, 200].map((value) => <option key={value} value={value}>{value}%</option>)}
        </select>
      </label>
      {tableModel ? tableModel.table.pages.length > 1 && <label className="preflight-image-zoom">{t('表格所在页', 'Page with this table')}
        <select value={page} onChange={(event) => tableModel.choosePage(Number(event.target.value))}>
          {tableModel.table.pages.map((numbered) => <option key={numbered} value={numbered}>
            {t('第 ' + number(numbered) + ' 页', 'Page ' + number(numbered))}</option>)}
        </select>
      </label> : figures ? figurePages.length > 1 && <label className="preflight-image-zoom">{t('插图所在页', 'Page with figures')}
        <select value={page} onChange={(event) => setPage(Number(event.target.value))}>
          {figurePages.map((numbered) => <option key={numbered} value={numbered}>
            {t('第 ' + number(numbered) + ' 页', 'Page ' + number(numbered))}</option>)}
        </select>
      </label> : !fields && pageCount > 1 && <Pagination offset={page - 1} size={1} total={pageCount}
        onChange={(offset) => reading ? orderPage(offset + 1) : setPage(offset + 1)} countLabel={t('页', 'pages')} />}
    </div>
    {target.label && !describing && <p className="preflight-page-context">{target.label}</p>}
    {problem && <p role="alert" className="error-text">{t('无法打开此副本的页面预览。', 'The page preview could not be opened for this copy.')}</p>}
    {!problem && (!opened || display.pending) && <Loader>{t('正在读取页面和标签…', 'Reading the page and its tags…')}</Loader>}
    {display.error && <p role="alert" className="error-text">{t('无法读取此页。', 'This page could not be read.')}</p>}
    {(display.value || tableModel) && <div className="preflight-preview-grid">
      <figure className="preflight-page-image" ref={imageViewport}>
        <figcaption>{cropped ? fields || tableModel ? (fields ? fieldDetail : cellDetail) + ' · ' + t('第 ' + number(page) + ' 页', 'Page ' + number(page)) :
          t('插图特写 · 第 ' + number(page) + ' 页', 'Figure close-up · Page ' + number(page))
          : t('源文件第 ' + number(page) + ' 页', 'Source page ' + number(page))}</figcaption>
        {image && (describing ? <div className="figure-preview-frame" style={{ width: zoomLabel === detailZoom ? '100%' : zoomLabel + '%' }}>
          <img src={image} onLoad={revealPlacement} alt={t('PDF 第 ' + number(page) + ' 页预览', 'PDF page ' + number(page) + ' preview')} />
          {position && <span ref={highlight} aria-hidden="true"
            className={fields || tableModel ? 'figure-location field-location' : reading ? 'figure-location reading-location' : 'figure-location'}
            style={positionStyle(position)} />}
          {reading && rows.map((row, index) => {
            const area = display.value.locations[row.slot];
            if (!area) return null;
            return <button key={row.slot} type="button" className="reading-order-pin" aria-pressed={row.slot === selectedRow?.slot}
              aria-label={t('定位阅读项目 ' + number(index + 1), 'Locate reading item ' + number(index + 1))}
              style={{ left: Math.min(area.x * 100, 90) + '%', top: Math.min(area.y * 100, 90) + '%' }}
              onClick={() => chooseRow(row)}>{number(index + 1)}</button>;
          })}
          {tableModel && !cropped && regions.length <= 400 && tableModel.cells.map((cell) => {
            const area = display.value?.locations[cell.path];
            if (!area) return null;
            return <button key={cell.path} type="button" className="table-cell-hit" tabIndex={-1}
              aria-pressed={cell.path === tableModel.selected.path}
              aria-label={t('定位单元格', 'Locate cell') + ' · ' + tableCellAddress(cell, t)}
              style={positionStyle(area)} onClick={() => tableModel.choose(cell)} />;
          })}
        </div> : <img src={image} style={{ width: zoom + '%' }} alt={t('PDF 第 ' + number(page) + ' 页预览', 'PDF page ' + number(page) + ' preview')} />)}
        {closeUp.pending && <Loader>{fields || tableModel ? t('正在生成特写…', 'Preparing the close-up…') :
          t('正在放大插图…', 'Preparing the figure close-up…')}</Loader>}
        {display.value && !display.value.rendered?.blob && <p>{t('无法渲染此页。', 'This page could not be rendered.')}</p>}
      </figure>
      {describing && <div className="figure-review-side">
        {tableModel ? <TableHeaderPanel model={tableModel} edits={edits} editable={editable}
          snippets={{ ...tableText.value, ...order?.snippets }} located={Boolean(position)} /> :
        reading ? <ReadingOrderPanel scan={reading.scan} group={group} rows={rows} selected={selectedRow} view={reading.view}
          edits={edits} update={reading.update} chooseGroup={chooseGroup} choose={chooseRow} snippets={order?.snippets}
          retry={reading.retry} /> :
        fields ? <FieldDescriptionPanel fields={matches} selected={selectedField} placement={placementIndex}
          choose={(id) => updateFieldView({ ...fieldView, id, placement: 0 })}
          choosePlacement={(index) => updateFieldView({ ...fieldView, id: selectedField.id, placement: index })}
          view={fieldView} updateView={updateFieldView} controls={controls} editable={editable} edits={edits} textLimit={fields.textLimit} /> :
          <FigureDescriptionPanel figures={figuresOnPage} selected={active} editable={editable} edits={edits}
            textLimit={figures.textLimit} located={Boolean(position)} choose={(id) => setSelected({ ...selected, [page]: id })} />}
        {!tableModel && order?.entries.length > 0 && <details className="figure-structure-details">
          <summary>{t('标签阅读顺序', 'Tagged reading order')}</summary>
          <TagOrder entries={order.entries} t={t} root />
        </details>}
      </div>}
      {!describing && <section className="preflight-order-pane" aria-label={t('标签阅读顺序', 'Tagged reading order')}>
        <h3>{t('标签阅读顺序', 'Tagged reading order')}</h3>
        {order?.entries.length > 0 ? <>
          <p>{t('对照左侧原页，确认标题、段落和表格的阅读先后。', 'Compare this sequence with the source page to check the order of headings, paragraphs and tables.')}</p>
          <TagOrder entries={order.entries} t={t} root />
        </> : <p>{order?.unavailable ? t('无法读取此页的标签。', 'The tags on this page could not be read.') :
          t('此页没有可读取的标签顺序。', 'This page has no readable tag order.')}</p>}
        {order?.limited && <p className="muted">{t('此页标签较多，已显示可在此处查看的一部分。', 'This preview shows part of the tag order for this page.')}</p>}
      </section>}
    </div>}
  </>;
  return <Dialog wide title={tableModel ? t('复核表头关联', 'Review table headers') :
    reading ? t('编辑阅读顺序', 'Edit reading order') : t('检查 PDF 页面', 'Review a PDF page')} dismiss={close}
    className={'preflight-dialog preflight-page-dialog' + (describing ? ' figure-review-dialog' : '')}>
    {describing ? <div className="figure-review-scroll">{contents}</div> : contents}
    {describing && <PreflightEditActions edits={edits} page={page} />}
  </Dialog>;
}
