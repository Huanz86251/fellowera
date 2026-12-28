import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { PdfPagePaper, preventPdfCopy, usePdfStageArea } from './PdfPageCanvas.jsx';
import { layoutPages, layoutRow, pageArrangement } from './pdf-page-arrangement.js';
import { restorePdfPagePosition } from './page-position.js';
import { usePdfValue } from './usePdfValue.js';

const retainedRows = 41;
const slotGap = 12;
const nearRow = (first, total) => Math.max(0, Math.min(total - retainedRows, first - Math.floor(retainedRows / 2)));

function ArrangedPaper({ pdf, page, links, follow, ...props }) {
  const lookup = usePdfValue(follow && links == null ? page : null, () => pdf.links(page, { describeDestination: true }));
  return <PdfPagePaper pdf={pdf} page={page} links={links ?? lookup.value} follow={follow} pixelLimit={6_000_000} {...props} />;
}

function ArrangedRow({ pages, active, row, width, area, estimatedHeight, current, props, scroll, onMeasured }) {
  const [sizes, setSizes] = useState({});
  const measured = pages.filter(Boolean).map((page) => sizes[page]?.width === width ? sizes[page].height : undefined);
  const settled = measured.every((value) => value !== undefined);
  const tall = settled ? Math.max(...measured.map((value) => value ?? estimatedHeight)) : estimatedHeight;
  const slot = { width, height: area.height };
  // A rectangular PDF destination fits the reading window, even in a facing layout.
  const rectanglePage = props.destination?.destination?.[1]?.name === 'FitR' ? current : null;
  const record = useCallback((page, next) => {
    setSizes((previous) => previous[page]?.height === next && previous[page]?.width === width ? previous :
      { ...previous, [page]: { height: next, width } });
  }, [width]);
  useLayoutEffect(() => { if (active && settled) onMeasured(row); }, [active, settled, onMeasured, row]);
  return <div className="pdf-arranged-row" data-pdf-row={row} style={{ minHeight: tall, gap: slotGap }}>
    {pages.map((page, position) => <div className="pdf-arranged-slot" key={position} style={{ minWidth: width }}>
      {page && active && <ArrangedPaper pdf={props.pdf} page={page} zoom={props.zoom} scroll={scroll}
        area={page === rectanglePage ? area : slot} destination={page === current ? props.destination : null}
        links={page === current ? props.links : undefined} onDestinationReady={page === current ? props.onDestinationReady : undefined}
        follow={props.follow} scaleRef={page === current ? props.scaleRef : undefined} onDimensions={record}
        optionalContent={props.optionalContent} layerVersion={props.layerVersion}
        onPageImageLimit={props.onPageImageLimit}
        evidenceMark={props.evidenceMark}
        find={props.findHit?.number === page ? props.findHit.ranges : null} findUnavailable={props.findUnavailable} revealedFind={props.revealedFind} />}
    </div>)}
  </div>;
}

export function PdfArrangedPages({ layout, total, page, zoom, allowCopy, onVisiblePage, stageRef, zoomAnchor, ...props }) {
  const arrangement = pageArrangement(layout);
  const selection = layoutRow(page, arrangement);
  const rows = layoutRow(total, arrangement) + 1;
  const [first, setFirst] = useState(() => nearRow(selection, rows));
  const [active, setActive] = useState(selection);
  const requested = useRef({ row: selection, offset: 0 });
  const measuredRows = useRef(new Set());
  const [initialDestination] = useState(() => {
    const { destination } = props;
    if (!arrangement.flow) return null;
    const anchor = zoomAnchor?.current;
    if (!destination) {
      // Next, previous and page-number jumps have no PDF destination. Align
      // them again once the preceding row has its real height. Search hits,
      // evidence and zoom restoration already supply their own scroll target.
      return selection > 0 && !anchor && props.findHit?.number !== page && props.evidenceMark?.page !== page
        ? { row: selection, destination } : null;
    }
    if (destination.page === page && destination.reviewRect &&
        (!anchor || anchor.page === page && anchor.zoom === zoom)) {
      return { row: selection, destination, anchor };
    }
    return selection > 0 && destination.opening && !anchor ? { row: selection, destination } : null;
  });
  const destinationActive = initialDestination && props.destination === initialDestination.destination;
  const pendingDestination = useRef(initialDestination && { measured: new Set() });
  const { scroll, area } = usePdfStageArea(stageRef);
  const width = Math.max(0, Math.floor((area.width - (arrangement.pair ? slotGap : 0)) / (arrangement.pair ? 2 : 1)));
  const last = Math.min(rows, first + retainedRows);
  const rowNumbers = arrangement.flow ? Array.from({ length: last - first }, (_, index) => first + index) : [selection];
  const estimate = Math.max(90, Math.min(6000, zoom === 'page' || zoom === 'height' ? area.height :
    zoom === 'fit' ? width * 1.294 : 792 * Number(zoom) / 100));

  const scrollToRow = useCallback((row, offset = 0) => {
    const viewport = scroll.current;
    const destination = viewport.querySelector(`[data-pdf-row="${row}"]`);
    if (!destination) return false;
    const pad = parseFloat(getComputedStyle(viewport).paddingTop);
    viewport.scrollTop = destination.offsetTop - pad + offset;
    return true;
  }, [scroll]);

  useLayoutEffect(() => {
    if (width && requested.current && scrollToRow(requested.current.row, requested.current.offset)) requested.current = null;
  }, [first, width, scrollToRow]);

  const placeDestination = useCallback((row, place) => {
    const pending = pendingDestination.current;
    if (!destinationActive || !pending || pending.scrollTop !== undefined) return;
    if (pending.width !== width || pending.height !== area.height) {
      pending.width = width;
      pending.height = area.height;
      pending.measured.clear();
      pending.place = initialDestination.destination ? undefined : null;
    }
    if (row === null) pending.place = place ?? null;
    else pending.measured.add(row);
    if (pending.place === undefined) return;
    // The destination row can move while its nearest neighbors replace their placeholder sizes.
    for (let nearby = Math.max(first, initialDestination.row - 1); nearby <= Math.min(last - 1, initialDestination.row + 1); nearby++) {
      if (!pending.measured.has(nearby)) return;
    }
    if (!scrollToRow(initialDestination.row)) return;
    const { anchor } = initialDestination;
    if (anchor && zoomAnchor.current === anchor) {
      // Keep the captured viewport while the explicit target owns the settled scroll.
      restorePdfPagePosition(scroll.current, anchor);
      zoomAnchor.current = null;
    } else pending.place?.();
    pending.scrollTop = scroll.current.scrollTop;
    pending.place = null;
  }, [width, area.height, first, last, initialDestination, destinationActive, scrollToRow, scroll, zoomAnchor]);

  const destinationReady = useCallback((place) => placeDestination(null, place), [placeDestination]);

  const rowMeasured = useCallback((row) => {
    placeDestination(row);
    const anchor = zoomAnchor?.current;
    if (anchor?.zoom !== zoom || destinationActive && pendingDestination.current && initialDestination.anchor === anchor) return;
    measuredRows.current.add(row);
    const target = layoutRow(anchor.page, arrangement);
    const start = arrangement.flow ? Math.max(first, target - 1) : target;
    const end = arrangement.flow ? Math.min(last - 1, target + 1) : target;
    for (let measured = start; measured <= end; measured++) if (!measuredRows.current.has(measured)) return;
    restorePdfPagePosition(scroll.current, anchor);
    zoomAnchor.current = null;
  }, [arrangement.flow, arrangement.pair, arrangement.cover, first, last, scroll, zoom, zoomAnchor,
    destinationActive, initialDestination, placeDestination]);

  function readPosition() {
    if (!arrangement.flow || requested.current || zoomAnchor?.current?.zoom === zoom) return;
    const viewport = scroll.current;
    const destinationScroll = destinationActive && pendingDestination.current;
    if (destinationScroll) {
      // Keep the physical page while layout and the destination alignment issue their own scroll events.
      if (destinationScroll.scrollTop === undefined || destinationScroll.scrollTop === viewport.scrollTop) return;
      pendingDestination.current = null;
    }
    const pad = parseFloat(getComputedStyle(viewport).paddingTop);
    const point = viewport.scrollTop + pad + 8;
    const candidates = [...viewport.querySelectorAll('[data-pdf-row]')];
    const atEnd = last === rows && viewport.scrollTop > 0 &&
      viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2;
    const nearest = atEnd ? candidates.at(-1) :
      candidates.find((candidate) => candidate.offsetTop + candidate.offsetHeight + 8 >= point) ?? candidates.at(-1);
    if (!nearest) return;
    const row = Number(nearest.dataset.pdfRow);
    if (row !== active) {
      setActive(row);
      const target = layoutPages(row, total, arrangement).find(Boolean);
      if (target) onVisiblePage?.(target);
    }
    if (row > 0 && row - first < 2 || row < rows - 1 && last - row < 3) {
      const next = nearRow(row, rows);
      if (next !== first) {
        requested.current = { row, offset: viewport.scrollTop - nearest.offsetTop + pad };
        setFirst(next);
      }
    }
  }

  return <div dir="ltr" className={'pane-scroll pdf-stage pdf-arranged-stage' + (allowCopy ? '' : ' pdf-copy-restricted')}
    data-layout={layout} ref={scroll} onScroll={readPosition}
    onWheel={() => { pendingDestination.current = null; if (zoomAnchor) zoomAnchor.current = null; }}
    onTouchMove={() => {
      if (initialDestination?.anchor && zoomAnchor.current === initialDestination.anchor) zoomAnchor.current = null;
      pendingDestination.current = null;
    }}
    onPointerDown={(event) => {
      if (event.target === event.currentTarget && event.pointerType !== 'touch') pendingDestination.current = null;
      if (zoomAnchor) zoomAnchor.current = null;
    }}
    onCopy={allowCopy ? undefined : preventPdfCopy}>
    {width > 0 && rowNumbers.map((row) => <ArrangedRow key={row} pages={layoutPages(row, total, arrangement)}
      row={row} width={width} area={area} estimatedHeight={estimate} current={page} scroll={scroll}
      props={{ ...props, zoom, onDestinationReady: destinationActive ? destinationReady : undefined }}
      active={!arrangement.flow || Math.abs(row - active) <= 1} onMeasured={rowMeasured} />)}
  </div>;
}
