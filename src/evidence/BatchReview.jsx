import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';

function pageStatus(row, t) {
  if (row.status === 'read-failed') return t('读取失败', 'Read failed');
  if (row.status === 'insufficient') return t('证据不足', 'Insufficient evidence');
  return row.status === 'recognized' ? t('扫描识别值', 'Recognized text') : t('直接摘录', 'Direct excerpt');
}

export function BatchReview({ adapter, signal, askAssistant }) {
  const { t } = useLanguage();
  const [coverage, setCoverage] = useState({ count: 0, failed: 0 });
  const [running, setRunning] = useState(false);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState(null);
  const [previewHeading, focusPreview] = useFocusRequest();
  const collected = useRef([]);
  const concerns = useRef([]);
  const scanner = useRef(null);
  const previewTask = useRef(null);
  useEffect(() => () => {
    scanner.current?.abort();
    previewTask.current?.abort();
  }, []);

  async function scan() {
    if (scanner.current || collected.current.length >= adapter.total) return;
    const operation = new AbortController();
    scanner.current = operation;
    const scanSignal = AbortSignal.any([operation.signal, signal]);
    setRunning(true);
    let failed = coverage.failed;
    const first = collected.current.length + 1;
    let next = first;
    const pending = new Map();
    async function read(index) {
      try { return await adapter.readPage(index, scanSignal); }
      catch (error) { return { status: 'read-failed', error: error.message }; }
    }
    try {
      for (let index = first; index <= adapter.total; index++) {
        scanSignal.throwIfAborted();
        // Overlap worker reads, then publish completed pages in physical order.
        while (pending.size < 3 && next <= adapter.total) {
          pending.set(next, read(next));
          next++;
        }
        const row = await pending.get(index);
        pending.delete(index);
        scanSignal.throwIfAborted();
        if (row.status === 'read-failed') failed++;
        const result = { ...row, index };
        collected.current.push(result);
        if (row.status === 'read-failed' || row.status === 'insufficient') concerns.current.push(result);
        setCoverage({ count: index, failed });
        if (index % 8 === 0) await new Promise((resume) => setTimeout(resume, 0));
      }
    } catch (error) {
      if (!scanSignal.aborted) throw error;
    } finally {
      if (scanner.current === operation) {
        scanner.current = null;
        if (!signal.aborted) setRunning(false);
      }
    }
  }

  async function peek(index) {
    previewTask.current?.abort();
    const operation = new AbortController();
    previewTask.current = operation;
    const peekSignal = AbortSignal.any([operation.signal, signal]);
    setPreview({ index, pending: true });
    try {
      const source = await adapter.openPage(index, peekSignal);
      if (!peekSignal.aborted) { setPreview({ index, source }); focusPreview(); }
    } catch (error) {
      if (!peekSignal.aborted) setPreview({ index, error: error.message });
    }
  }

  const caption = (index) => t('第 {page} 页', 'Page {page}', { page: index });
  const rows = issuesOnly ? concerns.current : collected.current;
  return <section className="evidence-batch" aria-label={t('逐页提取文字', 'Extract text by page')}>
    <p className="muted">{t('逐页提取 PDF 文字。请对照原页核实公式，扫描页可在设备上使用 OCR。', 'Extract PDF text page by page. Check equations against the original. For scans, use OCR on this device.')}</p>
    <div className="evidence-actions">
      {!running && coverage.count < adapter.total && <Button variant="primary" onClick={scan}>
        {coverage.count ? t('继续提取', 'Resume extraction') : t('逐页提取文字', 'Extract text by page')}</Button>}
      {running && <Button onClick={() => scanner.current?.abort()}>{t('停止', 'Stop')}</Button>}
      <Button onClick={askAssistant}>{t('让助手核对这些页', 'Ask an assistant about these pages')}</Button>
      {coverage.count > 0 && <label className="evidence-check">
        <input type="checkbox" checked={issuesOnly} onChange={(event) => { setIssuesOnly(event.target.checked); setOffset(0); }} />
        {t('只看待核对项', 'Only show issues')}</label>}
    </div>
    <div role="status" className="evidence-coverage">
      {t('已读取 {count} / {total} 页', 'Read {count} of {total} pages', { count: coverage.count, total: adapter.total })}
      {coverage.failed > 0 && <span>{t('{failed} 页读取失败', '{failed} unreadable pages', { failed: coverage.failed })}</span>}
      <progress value={coverage.count} max={adapter.total} aria-label={t('进度', 'Progress')} />
    </div>
    <ul className="evidence-page-results">{rows.slice(offset, offset + 8).map((row) => (
      <li key={row.index}>
        <Button aria-expanded={preview?.index === row.index} onClick={() => peek(row.index)}>
          <strong>{caption(row.index)}</strong><span>{pageStatus(row, t)}</span>
        </Button>
        {row.error && <p className="muted"><FailureMessage failure={row.error} fallback="" /></p>}
        {row.text && <p>{row.text}</p>}
      </li>
    ))}</ul>
    {rows.length > 8 && <Pagination offset={offset} total={rows.length} size={8} onChange={setOffset} countLabel="pages" />}
    {preview && <div className="evidence-page-preview">
      <h3 tabIndex="-1" ref={previewHeading}>{caption(preview.index)}</h3>
      {preview.pending && <Loader>{t('正在读取页区…', 'Reading the page…')}</Loader>}
      {preview.error && <p role="alert" className="error-text"><FailureMessage failure={preview.error} /></p>}
      {preview.source && adapter.render(preview.source)}
    </div>}
  </section>;
}
