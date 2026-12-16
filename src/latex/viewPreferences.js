import { useCallback, useEffect, useRef, useState } from 'react';
import { latexDefaultRailWidth, latexDefaultReviewWidth, latexRailWidths, latexReviewWidths } from './workbenchLayout.js';

const key = 'strata.latex.view.v1';
const sourceFontSize = 15;
export const sourceZoomLevels = [80, 90, 100, 110, 125, 150, 175, 200, 250, 300];
export const sourceLineHeights = [1.4, 1.6, 1.8];
const defaults = { rail: latexDefaultRailWidth, railOpen: true, reviewWidth: latexDefaultReviewWidth,
  split: 0.5, fontSize: sourceFontSize, lineHeight: 1.6, sourceWheelZoom: true, wrap: true,
  autoCompleteSource: true, autoCloseSourceBrackets: true, liveSyntax: true, autoCompile: false, followSource: false,
  spelling: false, externalPackages: true, figurePreview: { mode: 'fit', expanded: false } };
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function sourceZoom({ editorZoom, fontSize }) {
  if (editorZoom === undefined) return { percent: fontSize * 100 / sourceFontSize, pixels: fontSize };
  return { percent: editorZoom, pixels: sourceFontSize * editorZoom / 100 };
}

export function stepSourceZoom(percent, direction) {
  return direction > 0
    ? sourceZoomLevels.find((level) => level > percent)
    : sourceZoomLevels.findLast((level) => level < percent);
}

export function previewCenter(view, fallback) {
  return {
    x: view.scrollWidth > view.clientWidth ? (view.scrollLeft + view.clientWidth / 2) / view.scrollWidth : fallback.x,
    y: view.scrollHeight > view.clientHeight ? (view.scrollTop + view.clientHeight / 2) / view.scrollHeight : fallback.y,
  };
}

export function scrollToPreviewCenter(view, { x, y }) {
  view.scrollTo(x * view.scrollWidth - view.clientWidth / 2, y * view.scrollHeight - view.clientHeight / 2);
}

export function normalizeViewPreferences(saved) {
  if (!saved) return defaults;
  return {
    rail: Number.isFinite(saved.rail) ? clamp(saved.rail, ...latexRailWidths) : defaults.rail,
    railOpen: saved.railOpen !== false,
    reviewWidth: Number.isFinite(saved.reviewWidth) ? clamp(saved.reviewWidth, ...latexReviewWidths) : defaults.reviewWidth,
    split: Number.isFinite(saved.split) ? clamp(saved.split, 0, 1) : defaults.split,
    fontSize: Number.isFinite(saved.fontSize) ? clamp(saved.fontSize, 12, 23) : defaults.fontSize,
    ...(sourceZoomLevels.includes(saved.editorZoom) && { editorZoom: saved.editorZoom }),
    lineHeight: sourceLineHeights.includes(saved.lineHeight) ? saved.lineHeight : defaults.lineHeight,
    sourceWheelZoom: saved.sourceWheelZoom !== false,
    wrap: saved.wrap !== false,
    autoCompleteSource: saved.autoCompleteSource !== false,
    autoCloseSourceBrackets: saved.autoCloseSourceBrackets !== false,
    liveSyntax: saved.liveSyntax !== false,
    autoCompile: saved.autoCompile === true,
    followSource: saved.followSource === true,
    spelling: saved.spelling === true,
    externalPackages: saved.externalPackages !== false,
    figurePreview: { mode: saved.figurePreview?.mode === 'width' ? 'width' : 'fit', expanded: saved.figurePreview?.expanded === true },
  };
}

export function readViewPreferences() {
  try { return normalizeViewPreferences(JSON.parse(localStorage.getItem(key))); }
  catch { return defaults; }
}

export function useViewPreferences() {
  const [preferences, setPreferences] = useState(readViewPreferences);
  const pending = useRef({});
  const timer = useRef(null);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = null;
    const changes = pending.current;
    pending.current = {};
    if (!Object.keys(changes).length) return;
    try { localStorage.setItem(key, JSON.stringify({ ...readViewPreferences(), ...changes })); }
    catch { /* The current layout still works. */ }
  }, []);
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);
  function update(patch) {
    pending.current = { ...pending.current, ...patch };
    setPreferences((current) => ({ ...current, ...patch }));
    if ('rail' in patch || 'split' in patch || 'reviewWidth' in patch) {
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 100);
    } else flush();
  }
  return [preferences, update];
}
