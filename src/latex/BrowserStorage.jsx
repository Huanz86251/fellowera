import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { localProjectBytes } from './library.js';
import { clearCompilerCache } from './compilerStorage.js';

function bytes(size, locale) {
  const unit = size >= 1e9 ? 'gigabyte' : size >= 1e6 ? 'megabyte' : size >= 1e3 ? 'kilobyte' : 'byte';
  const scale = { byte: 1, kilobyte: 1000, megabyte: 1e6, gigabyte: 1e9 }[unit];
  return new Intl.NumberFormat(locale, { style: 'unit', unit, maximumFractionDigits: 1 }).format(size / scale);
}

export function DraftSize({ id, modified }) {
  const { locale, t } = useLanguage();
  const [size, setSize] = useState();
  const box = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      localProjectBytes(id, controller.signal).then(value => {
        if (!controller.signal.aborted) setSize(value);
      }).catch(() => {});
    };
    // Only scan the update log of a visible row, and stop if it is filtered out.
    let observer;
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      });
      observer.observe(box.current);
    } else load();
    return () => { observer?.disconnect(); controller.abort(); };
  }, [id, modified]);
  return <span ref={box} title={t('草稿存储空间', 'Draft storage')}>{size != null ? ' · ≈' + bytes(size, locale) : null}</span>;
}

export function BrowserStorage({ copy, retained }) {
  const { t, locale } = useLanguage();
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState(null);
  const [persisted, setPersisted] = useState();
  const [state, setState] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    navigator.storage?.estimate?.().then(({ usage }) => { if (active) setUsage(usage); }).catch(() => {});
    navigator.storage?.persisted?.().then(value => { if (active) setPersisted(value); }).catch(() => {});
    return () => { active = false; };
  }, [open, retained, state]);
  const clearing = state === 'clearing';
  async function clear() {
    setState('clearing');
    setState(await clearCompilerCache() ? 'cleared' : 'failed');
  }
  return <details className="latex-device-storage" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{copy.storage}</summary>
    {open && <>
      <p className="latex-help">
        {usage != null && <strong>≈{bytes(usage, locale)} · </strong>}
        {retained || persisted ? copy.retained : copy.temporary}
      </p>
      {state === 'confirm' ? <div className="latex-inline-actions">
        <p className="latex-help">{copy.confirm}</p>
        <Button autoFocus onClick={() => setState('')}>{t('取消', 'Cancel')}</Button>
        <Button variant="danger" onClick={clear}>{copy.clear}</Button>
      </div> : <div className="latex-inline-actions">
        <Button disabled={clearing} onClick={() => setState('confirm')}>{copy.clear}</Button>
        <span role="status">{clearing ? t('正在加载…', 'Loading…') : state === 'cleared' ?
          t('完成', 'Done') : state === 'failed' ? t('存储不可用', 'Storage unavailable') : null}</span>
      </div>}
    </>}
  </details>;
}
