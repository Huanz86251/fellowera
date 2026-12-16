import { useEffect, useState } from 'react';
import { annotationKey, pageTransform } from '@embedpdf/engine';
import { canvasPng, pagePng, paintInteractivePage, startPdf } from '../engine.js';
import { cancellable, fitRenderScale } from './session.js';

export async function needsFontPreview(doc, signal) {
  const { fonts } = await cancellable(doc.fonts.list(), signal);
  return fonts.some((font) => font.source === 'document' && font.programs.some((program) => program.embedded === 'none'));
}

function matchStaticStamps(stamps, viewport, transform, annotations) {
  const horizontal = transform.width / viewport.width;
  const vertical = transform.height / viewport.height;
  const matches = new Map();
  for (const { id, box } of stamps) {
    const note = annotations.find(({ ref }) => ref.kind === 'objectNumber' && id === ref.objectNumber + 'R');
    if (!note) return null;
    const rect = { x: box.x * horizontal, y: box.y * vertical, width: box.width * horizontal, height: box.height * vertical };
    const anchor = transform.pageToPixels({ ...note.rect, width: 0, height: 0 });
    const bounds = transform.pageToPixels(note.rect);
    const turned = viewport.rotation % 180 !== 0;
    if (Math.abs(rect.x - anchor.x) > 1 || Math.abs(rect.y - anchor.y) > 1 ||
      Math.abs(rect.width - (turned ? bounds.height : bounds.width)) > 1 ||
      Math.abs(rect.height - (turned ? bounds.width : bounds.height)) > 1) return null;
    matches.set(annotationKey(note.ref), rect);
  }
  return matches;
}

export async function renderPageImage(doc, page, width, signal, alternate,
  { pixelRatio = window.devicePixelRatio, uprightStamps, compatible = Boolean(alternate) } = {}) {
  const scale = fitRenderScale(page, width, pixelRatio);
  const options = { rotation: page.rotation, viewport: { kind: 'scale', scale } };
  async function nativePicture() {
    const result = await cancellable(doc.page(page.ref).render.image({ ...options, maxOutputPixels: 8_000_000, format: 'png' }), signal);
    const blob = await cancellable(result.blob(), signal);
    return { ...result, blob };
  }
  if (!alternate) return nativePicture();
  const canvas = document.createElement('canvas');
  try {
    const source = await alternate.page(page.index + 1);
    const transform = pageTransform(page, options);
    if (uprightStamps?.length) {
      let stampBoxes;
      const physicalScale = scale / source.userUnit;
      const { stamps } = await paintInteractivePage(source, canvas, physicalScale, 1, signal, page.rotation, alternate.layerView,
        { acceptStaticStamps: (marks, viewport) => Boolean(stampBoxes = matchStaticStamps(marks, viewport, transform, uprightStamps)) });
      if (stamps.length) return { width: transform.width, height: transform.height, transform, stampBoxes, blob: await canvasPng(canvas, signal) };
      if (!compatible && !alternate.layerView) return nativePicture();
    }
    const blob = await pagePng(source, canvas, scale, signal, page.rotation, 'display', alternate.layerView);
    return { width: transform.width, height: transform.height, transform, blob };
  } finally { canvas.width = 0; canvas.height = 0; }
}

export function useEditPreview(alternateSource, doc, revision, saveMode) {
  const [snapshot, setSnapshot] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!alternateSource || !revision) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, alternateSource.signal]);
    const input = { alternateSource, doc, revision, saveMode, attempt, signal };
    let reader;
    (async () => {
      const bytes = await cancellable(doc.download({ mode: saveMode }), signal);
      const blob = new Blob([bytes], { type: 'application/pdf' });
      reader = startPdf(blob, signal, (submit, retry) => {
        if (signal.aborted) return;
        if (retry || !alternateSource.password) {
          setSnapshot({ ...input, error: 'The edited PDF could not be opened for the compatible preview.' });
          reader.close();
        } else submit(alternateSource.password);
      }, { sharedPreview: true });
      await reader.info;
      if (!signal.aborted) setSnapshot({ ...input, pdf: reader, blob });
    })().catch((error) => {
      if (!signal.aborted) setSnapshot({ ...input, error: error.message });
    });
    return () => { controller.abort(); reader?.close(); };
  }, [alternateSource, doc, revision, saveMode, attempt]);
  if (!alternateSource) return { ready: true };
  if (!revision) return { ready: true, pdf: alternateSource.pdf };
  if (snapshot?.alternateSource !== alternateSource || snapshot.doc !== doc || snapshot.revision !== revision ||
      snapshot.saveMode !== saveMode || snapshot.attempt !== attempt || snapshot.signal.aborted) return { ready: false };
  const { pdf, blob, error } = snapshot;
  return { ready: Boolean(pdf), pdf, blob, error, retry: () => setAttempt((value) => value + 1) };
}
