import { useEffect, useRef } from 'react';
import { numberedCitationLimit, numberedCitationParts, numberedCitationPattern } from './citation-marker.js';
import { pdfAreaRectangle } from './viewport.js';

const selectionLimit = 4000;

function nativeRectangle(rect, paper, viewport) {
  return pdfAreaRectangle(viewport, { x: (rect.left - paper.left) / paper.width, y: (rect.top - paper.top) / paper.height,
    width: rect.width / paper.width, height: rect.height / paper.height });
}

function nativeAnchor(surface, viewport, range, quote) {
  const paper = surface.getBoundingClientRect();
  if (paper.width <= 0 || paper.height <= 0) return null;
  const rects = [...range.getClientRects()].filter(({ width, height }) => width >= 0.5 && height >= 0.5);
  if (!rects.length || rects.length > 96) return null;
  const rectangles = rects.map((rect) => nativeRectangle(rect, paper, viewport));
  const bounds = [
    Math.min(...rectangles.map((rect) => rect[0])), Math.min(...rectangles.map((rect) => rect[1])),
    Math.max(...rectangles.map((rect) => rect[2])), Math.max(...rectangles.map((rect) => rect[3])),
  ];
  const bookmark = range.cloneRange();
  return {
    quote, rectangles, bounds,
    containsPoint({ clientX, clientY }) {
      return rects.some(({ left, top, right, bottom }) => clientX >= left && clientX <= right && clientY >= top && clientY <= bottom);
    },
    fragment(quote) {
      if (!bookmark.startContainer.isConnected || !bookmark.endContainer.isConnected) return null;
      const part = literalSubrange(bookmark, quote);
      return part && nativeAnchor(surface, viewport, part, quote);
    },
    restore() {
      if (!bookmark.startContainer.isConnected || !bookmark.endContainer.isConnected) return false;
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(bookmark);
      return true;
    },
  };
}

function literalSubrange(bookmark, quote) {
  const text = bookmark.toString();
  const start = text.indexOf(quote);
  if (start < 0 || text.indexOf(quote, start + 1) >= 0) return null;
  return subrangeAt(bookmark, quote, start);
}

function subrangeAt(bookmark, quote, start) {
  const end = start + quote.length;
  const root = bookmark.commonAncestorContainer;
  const cursor = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const result = document.createRange();
  let offset = 0;
  let started = false;
  for (let node = root.nodeType === Node.TEXT_NODE ? root : cursor.nextNode(); node; node = cursor.nextNode()) {
    if (!bookmark.intersectsNode(node)) continue;
    const from = node === bookmark.startContainer ? bookmark.startOffset : 0;
    const to = node === bookmark.endContainer ? bookmark.endOffset : node.length;
    const next = offset + to - from;
    if (!started && start >= offset && start < next) {
      result.setStart(node, from + start - offset);
      started = true;
    }
    if (started && end <= next) {
      result.setEnd(node, from + end - offset);
      return result.toString() === quote ? result : null;
    }
    offset = next;
  }
  return null;
}

function overlapsArchivedLines(current, saved) {
  // Retypesetting can split one printed line into several text runs. Measure their union in the same line band.
  const covers = (rect, spans, axis) => {
    const across = 1 - axis;
    const end = axis + 2;
    const crossEnd = across + 2;
    const [start, finish] = [rect[axis], rect[end]];
    const intervals = [];
    for (const span of spans) {
      const cross = Math.min(rect[crossEnd], span[crossEnd]) - Math.max(rect[across], span[across]);
      if (cross < .72 * Math.max(rect[crossEnd] - rect[across], span[crossEnd] - span[across])) continue;
      const low = Math.max(start, span[axis]), high = Math.min(finish, span[end]);
      if (low < high) intervals.push([low, high]);
    }
    intervals.sort(([first], [second]) => first - second);
    let covered = 0;
    let through = start;
    for (const [low, high] of intervals) {
      covered += Math.max(0, high - Math.max(through, low));
      through = Math.max(through, high);
    }
    return covered >= .72 * (finish - start);
  };
  return [0, 1].some((axis) =>
    current.every((rect) => covers(rect, saved, axis)) && saved.every((rect) => covers(rect, current, axis)));
}

export function locatePdfEvidenceQuote(surface, viewport, quote, within, archivedLines) {
  const layer = surface.querySelector('.textLayer');
  if (!layer || !quote) return null;
  const range = document.createRange();
  range.selectNodeContents(layer);
  function anchored(match, bounds, tolerance) {
    const anchor = match && nativeAnchor(surface, viewport, match, quote);
    if (!anchor) return null;
    // Alternate browser fonts can change selection bounds without changing PDF artwork.
    if (archivedLines) return overlapsArchivedLines(anchor.rectangles, archivedLines) ? anchor : null;
    const [left, bottom, right, top] = bounds;
    const [x0, y0, x1, y1] = anchor.bounds;
    return x0 >= left - tolerance && y0 >= bottom - tolerance && x1 <= right + tolerance && y1 <= top + tolerance ? anchor : null;
  }
  if (!within) return anchored(literalSubrange(range, quote), viewport.viewBox, .5);
  const text = range.toString();
  let location = null;
  let seen = 0;
  for (let index = text.indexOf(quote); index !== -1; index = text.indexOf(quote, index + 1)) {
    if (++seen > 64) return null;
    const next = anchored(subrangeAt(range, quote, index), within, 0);
    if (!next) continue;
    if (location) return null;
    location = next;
  }
  return location;
}

export function locatePdfCitationPassages(surface, viewport, pattern, { saved, inspect, includeNumbers } = {}) {
  const layer = surface.querySelector('.textLayer');
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const parts = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE && node.length) {
      parts.push({ node, start: text.length, end: text.length + node.length });
      text += node.data;
    } else if (node.nodeName === 'BR') text += '\n';
  }
  const matches = [];
  let seen = 0;
  let index = 0;
  const [left, bottom, right, top] = viewport.viewBox;
  function spanAt(start, end, quote) {
    let firstIndex = index;
    while (parts[firstIndex]?.end <= start) firstIndex++;
    const first = parts[firstIndex];
    let lastIndex = firstIndex;
    while (parts[lastIndex]?.end < end) lastIndex++;
    const last = parts[lastIndex];
    if (!first || !last || start < first.start || end <= last.start) return null;
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    return nativeAnchor(surface, viewport, range, quote);
  }
  for (const found of text.matchAll(new RegExp(pattern, 'gu'))) {
    if (++seen > 64) return { status: 'too-many', matches: [] };
    const start = found.index;
    const end = start + found[0].length;
    while (parts[index]?.end <= start) index++;
    const quote = found[0].replace(/\s+/gu, ' ');
    const anchor = spanAt(start, end, quote);
    if (!anchor) continue;
    const { bounds, rectangles } = anchor;
    const [x0, y0, x1, y1] = bounds;
    if (x0 < left - .5 || y0 < bottom - .5 || x1 > right + .5 || y1 > top + .5 ||
        saved && !overlapsArchivedLines(rectangles, saved.rectangles)) continue;
    inspect?.(anchor);
    const from = Math.max(0, start - 44);
    const to = Math.min(text.length, end + 68);
    const before = (from ? '…' : '') + text.slice(from, start).replace(/\s+/gu, ' ');
    const after = text.slice(end, to).replace(/\s+/gu, ' ') + (to < text.length ? '…' : '');
    const tokens = includeNumbers && numberedCitationParts(found[0])?.tokens;
    const numbers = tokens?.length > 1 && tokens.slice(0, numberedCitationLimit)
      .map(({ number, from, to }) => ({ number, bounds: spanAt(start + from, start + to, number)?.bounds }));
    matches.push({ quote, bounds, rectangles, context: { before, after }, ...(numbers && { numbers }) });
  }
  return { matches, status: matches.length ? 'located' : seen ? 'unlocated' : 'absent' };
}

export function readPdfSelection(surface, viewport, selection = window.getSelection()) {
  if (!surface || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const layer = surface.querySelector('.textLayer');
  const range = selection.getRangeAt(0);
  if (!layer?.contains(range.startContainer) || !layer.contains(range.endContainer)) return null;
  const text = selection.toString().trim();
  return text && text.length <= selectionLimit ? nativeAnchor(surface, viewport, range, text) : null;
}

export function usePdfLinkSelection() {
  const drag = useRef(null);
  useEffect(() => () => drag.current?.abort(), []);
  return (event) => {
    if (event.button !== 0 || !event.target.closest?.('.textLayer span:not(.markedContent)')) return;
    const page = event.currentTarget;
    drag.current?.abort();
    const controller = new AbortController();
    drag.current = controller;
    const { signal } = controller;
    const stop = () => controller.abort();
    page.setAttribute('data-selecting-text', '');
    signal.addEventListener('abort', () => page.removeAttribute('data-selecting-text'), { once: true });
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, stop, { capture: true, signal });
    window.addEventListener('blur', stop, { signal });
  };
}

export function pdfContextSelection() {
  let prepared = null;
  function capture(event) {
    prepared = null;
    const platform = navigator.userAgentData?.platform ?? navigator.platform ?? '';
    const controlClick = event.button === 0 && event.ctrlKey && platform.startsWith('Mac');
    if (event.button !== 2 && !controlClick) return;
    const selection = window.getSelection();
    const range = selection && !selection.isCollapsed ? {
      anchor: selection.anchorNode, start: selection.anchorOffset, focus: selection.focusNode, end: selection.focusOffset,
    } : null;
    prepared = { x: event.clientX, y: event.clientY, range };
  }

  function restore(event) {
    // The native word selection can run before contextmenu or before mouseup, depending on the browser.
    if (!prepared || Math.abs(event.clientX - prepared.x) > 2 || Math.abs(event.clientY - prepared.y) > 2) return;
    const selection = window.getSelection();
    const { range } = prepared;
    if (!selection) return;
    if (!range?.anchor?.isConnected || !range.focus?.isConnected) {
      if (!selection.isCollapsed) selection.removeAllRanges();
    } else if (selection.anchorNode !== range.anchor || selection.anchorOffset !== range.start ||
        selection.focusNode !== range.focus || selection.focusOffset !== range.end) {
      selection.setBaseAndExtent(range.anchor, range.start, range.focus, range.end);
    }
  }

  return { capture, restore };
}

export function linkedCitationSelection(surface, viewport, link, event) {
  if (!link || event.defaultPrevented) return null;
  const rect = link.getBoundingClientRect();
  // Keyboard context menus can omit the pointer position.
  const position = event.clientX || event.clientY ? event : {
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    preventDefault: () => event.preventDefault(),
  };
  const hits = [];
  const result = locatePdfCitationPassages(surface, viewport, numberedCitationPattern, {
    inspect: (anchor) => { if (anchor.containsPoint(position)) hits.push(anchor); },
  });
  return result.status === 'located' && hits.length === 1 ? { anchor: hits[0], position } : null;
}
