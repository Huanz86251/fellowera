import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Table2, X } from 'lucide-react';
import { describePublicationSource } from '../evidence/publication-sources.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { keepEvidencePanelClear } from './pageEvidencePosition.js';

export function PageEvidenceCapsule({ title, icon, count, isCurrent, passagePage, canOpen = true, validateOpen, headerStatus, children }) {
  const { t } = useLanguage();
  const id = useId();
  const [shown, setShown] = useState(false);
  const [checking, setChecking] = useState(false);
  const [opener, focusOpener] = useFocusRequest({ preventScroll: true });
  const [heading, focusHeading] = useFocusRequest({ preventScroll: true });
  const panel = useRef(null);
  const pinnedHeading = useRef(null);
  const hasHeaderStatus = Boolean(headerStatus);
  useLayoutEffect(() => {
    if (shown && passagePage) return keepEvidencePanelClear(panel.current, passagePage);
  }, [shown, passagePage]);
  useLayoutEffect(() => {
    if (!shown || !hasHeaderStatus) return;
    const detail = panel.current;
    const header = pinnedHeading.current;
    let pinnedSize = 0;
    function measure() {
      const height = header.offsetHeight;
      const size = detail.clientHeight - height >= 44 ? height : 0;
      if (size === pinnedSize) return;
      pinnedSize = size;
      header.toggleAttribute('data-pinned', Boolean(size));
      detail.style.setProperty('--latex-evidence-pinned-size', size + 'px');
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(detail);
    observer.observe(header);
    return () => {
      observer.disconnect();
      header.removeAttribute('data-pinned');
      detail.style.removeProperty('--latex-evidence-pinned-size');
    };
  }, [shown, hasHeaderStatus]);
  const label = count ? title + ' · ' + count : title;
  useLayoutEffect(() => {
    const trigger = opener.current;
    return () => {
      const document = trigger.ownerDocument;
      const focused = document.activeElement;
      if (focused !== trigger && !document.getElementById(id)?.contains(focused)) return;
      trigger.closest('.latex-preview')?.querySelector('.latex-stage')?.focus({ preventScroll: true });
    };
  }, [id, opener]);
  function close() {
    setShown(false);
    focusOpener();
  }
  async function toggle() {
    if (shown) { close(); return; }
    if (checking || !canOpen || !isCurrent()) return;
    if (validateOpen) {
      setChecking(true);
      try {
        if (!await validateOpen() || !isCurrent()) return;
      } finally { setChecking(false); }
    }
    setShown(true);
    focusHeading();
  }
  const titleRow = <div className="latex-cloud-panel-heading">
    <h2 ref={heading} tabIndex={-1} id={id + '-title'}>{title}</h2>
    <IconButton label={t('关闭窗口', 'Close dialog')} icon={X} onClick={close} />
  </div>;
  return <>
    <Button ref={opener} icon={icon} className="latex-worksheet-evidence" title={label} aria-label={label} data-counted={count ? true : undefined}
      disabled={!canOpen && !shown} aria-busy={checking || undefined} aria-disabled={checking || undefined} aria-haspopup="dialog"
      aria-expanded={shown} aria-controls={shown ? id : undefined} onClick={() => void toggle()}>
      <span>{title}</span>{count && <bdi>{count}</bdi>}</Button>
    {shown && <section ref={panel} role="dialog" aria-modal="false" aria-labelledby={id + '-title'} id={id} className="latex-worksheet-evidence-detail"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}>
      {hasHeaderStatus ? <header ref={pinnedHeading} className="latex-worksheet-evidence-heading">
        {titleRow}
        {headerStatus}
      </header> : titleRow}
      {children(focusHeading)}
    </section>}
  </>;
}

export function WorksheetEvidenceCapsule({ notes, isCurrent, remove }) {
  const { t } = useLanguage();
  const [removing, setRemoving] = useState(false);
  async function removeRecord(note, focusHeading) {
    if (removing || !isCurrent()) return;
    setRemoving(true);
    try {
      if (await remove(note) && notes.length > 1) focusHeading();
    } finally { setRemoving(false); }
  }
  return <PageEvidenceCapsule title={t('工作表证据', 'Worksheet evidence')} icon={Table2} isCurrent={isCurrent}>
    {(focusHeading) => notes.map((note) => <article key={note.id} aria-label={note.target.quote}>
        <div className="latex-worksheet-evidence-claim">
          <blockquote dir="auto">{note.target.quote}</blockquote>
          <button type="button" className="latex-link-button" disabled={removing}
            aria-label={t('移除', 'Remove') + ' · ' + note.target.quote} onClick={() => void removeRecord(note, focusHeading)}>{t('移除', 'Remove')}</button>
        </div>
        {note.evidence.statement && <p dir="auto">{note.evidence.statement}</p>}
        <ul>{describePublicationSource(note.evidence.source, t).lines.map((line, index) => <li key={index}><bdi>{line}</bdi></li>)}</ul>
      </article>)}
  </PageEvidenceCapsule>;
}
