import { useEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { useBlobUrl } from '../../shared/ui.jsx';
import { renderPageImage } from './preview.js';
import { pageKey } from './session.js';
import './page-thumbnails.css';

export function PageThumbnail({ doc, page, revision, preview, width = 57, sourceKey, render, initialBlob, eager = false }) {
  const slot = useRef(null);
  const [visible, setVisible] = useState(false);
  const key = [sourceKey ?? doc.id, page.ref ? pageKey(page.ref) : page.index, page.rotation, revision, width].join(':');
  const [thumb, setThumb] = useState(() => initialBlob ? { key, blob: initialBlob } : null);
  const ready = Boolean(render || preview?.ready);
  const url = useBlobUrl(thumb?.key === key ? thumb.blob : null);
  useEffect(() => {
    if (eager) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(slot.current);
    return () => observer.disconnect();
  }, [eager]);
  useEffect(() => {
    if ((!visible && !eager) || !ready || thumb?.key === key) return;
    const controller = new AbortController();
    function paint() {
      const pending = render ? render(page.index, width, controller.signal) :
        renderPageImage(doc, page, width, controller.signal, preview.pdf, eager ? { pixelRatio: 1 } : undefined);
      pending.then(({ blob }) => {
        if (!controller.signal.aborted) setThumb({ key, blob });
      }, () => {});
    }
    if (eager) paint();
    const delayed = eager ? null : setTimeout(paint, 120 + page.index % 8 * 40);
    return () => { clearTimeout(delayed); controller.abort(); };
  }, [visible, key, ready, preview?.pdf, render, eager]);
  return <span className="edit-page-symbol" ref={slot} aria-hidden="true">
    {url ? <img src={url} alt="" draggable={false} /> : <FileText size={21} />}
  </span>;
}
