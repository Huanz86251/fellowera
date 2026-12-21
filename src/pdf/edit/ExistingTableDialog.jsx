import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { Crosshair, ScanSearch } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, number, useFocusRequest } from '../../shared/ui.jsx';
import { DeliveryComparison } from '../DeliveryComparison.jsx';
import { pdfCopyByteLimit } from '../pdf-copy-worker.js';
import { runPdfTask } from '../pdf-task-client.js';
import { TableRegionFields, TableReviewGrid, TableSourcePreview } from '../TableExtractView.jsx';
import { tableCellBox, tableRegionLimit } from '../table-grid.js';
import { extractPdfTables, tablePagePreview } from '../table-source.js';
import { usePdfCopyOperation } from '../usePdfCopyOperation.js';
import { usePdfExtractionSource } from '../usePdfExtractionSource.js';
import { overlapArea } from '../viewport.js';
import { existingTableTitle } from '../tool-catalog.js';
import { editableTableRegions, existingCellChange, existingTableChangeLimit, existingTableTextLimit } from './existing-table-plan.js';
import { makeTextEditWorker } from './replacement-client.js';
import '../table-extract.css';
import './existing-table.css';

const labels = { section: ['对照表格更正', 'Compare table corrections'], copy: ['更正后', 'Corrected'],
  divider: ['原件与表格更正分界', 'Original and corrected table divider'] };

export function ExistingTableDialog({ source, loadFile, page, pages, workbookCodec, writing, close, apply }) {
  const { t, formatNumber } = useLanguage();
  const snapshot = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [regions, setRegions] = useState([]);
  const [active, setActive] = useState(null);
  const [drawing, setDrawing] = useState(false);
  const [selection, setSelection] = useState(null);
  const [scanned, setScanned] = useState(false);
  const [picture, setPicture] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [drafts, setDrafts] = useState(new Map());
  const [cell, setCell] = useState(null);
  const [candidate, setCandidate] = useState(null);
  const [ready, setReady] = useState(false);
  const [previewFocus, requestPreviewFocus] = useFocusRequest();
  const [backFocus, requestBackFocus] = useFocusRequest();
  const job = usePdfCopyOperation(source.signal);
  const { opened, locked, sourceError } = usePdfExtractionSource({ source, attempt, loadFile: async () => {
    const file = await loadFile();
    if (file.size > pdfCopyByteLimit) throw new Error(t('请使用不超过 128 MiB 的 PDF。', 'Choose a PDF up to 128 MiB.'));
    snapshot.current = file;
    return file;
  } });
  const region = regions.find(({ id }) => id === active);
  const rectangle = drawing ? selection : region?.box;
  const focused = !drawing && cell && region ? tableCellBox(region.box, region.grid, ...cell) : null;
  const count = drafts.size;
  const grid = region && { ...region.grid, cells: region.grid.cells.map((row, r) => row.map((original, c) => {
    const changed = drafts.get(`${active}/${r}/${c}`);
    return { ...original, text: changed?.value ?? original.text, edited: Boolean(changed), readOnly: original.crossing };
  })) };

  function choose(id) { setActive(id); setCell(null); }

  function scan(box) {
    return job.run('scan', async (signal) => {
      const answer = await extractPdfTables({ reader: opened, selected: [page], regionForPage: () => box,
        ocrMode: 'never', signal, progress: () => {} });
      if (answer.results[0]?.error) throw new Error(answer.results[0].error);
      const tables = editableTableRegions(answer.results, box);
      setScanned(true);
      if (box) {
        if (!tables.length) throw new Error(t('这一范围内没有可核对的原生表格。请框住完整的行和列。',
          'No editable grid was confirmed in this area. Draw around complete rows and columns.'));
        const found = tables[0];
        const existing = regions.find((item) => overlapArea(item.box, found.box) >=
          Math.min(item.box.width * item.box.height, found.box.width * found.box.height) * .75);
        if (existing) choose(existing.id);
        else {
          if (regions.length >= tableRegionLimit) throw new Error(t('此页已达到表格区域上限。', 'This page has reached the table area limit.'));
          const next = { ...found, id: `area:${regions.length + 1}`, table: regions.length + 1 };
          setRegions([...regions, next]);
          choose(next.id);
        }
        setDrawing(false);
      } else {
        setRegions(tables);
        setDrafts(new Map());
        choose(tables[0]?.id ?? null);
      }
    });
  }
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    setPreviewError('');
    setPicture(null);
    tablePagePreview(opened, page, signal).then((blob) => { if (!signal.aborted) setPicture(blob); })
      .catch((issue) => { if (!signal.aborted) setPreviewError(issue.message); });
    void scan();
    return () => controller.abort();
  }, [opened, page]);

  function update(row, col, value) {
    setDrafts((previous) => {
      const next = new Map(previous), key = `${active}/${row}/${col}`;
      const before = region.grid.cells[row][col].text;
      if (value === before) next.delete(key);
      else next.set(key, { id: active, row, col, value });
      return next;
    });
  }
  function selectArea(box) { setSelection(box); if (!job.busy) void scan(box); }
  function preview() {
    return job.run('prepare', async (signal) => {
      const involved = new Set();
      const changes = [...drafts.values()].map(({ id, row, col, value }) => {
        const table = regions.find((item) => item.id === id);
        involved.add(table);
        const address = workbookCodec.address(row, col);
        return existingCellChange(table, row, col, value, regions.length === 1 ? address : `${table.table} · ${address}`);
      });
      const file = snapshot.current;
      const result = await runPdfTask(makeTextEditWorker,
        'The original text worker stopped.', 'replace-cells', { file, original: file === source.file ? undefined : source.file,
          pageIndex: page - 1, changes, base: document.baseURI }, signal);
      if (result.status !== 'ready') throw new Error(result.status === 'signed' ? t('已签署的 PDF 需要保留原签名。', 'Keep the digitally signed original PDF.') :
        t('此文件的大小或保护设置限制了原页更正。', 'This file’s size or protection restricts page corrections.'));
      const area = involved.size === 1 ? [...involved][0].input.area : undefined;
      const copy = new Blob([result.bytes], { type: 'application/pdf' });
      setCandidate({ copy, area, file, reduced: result.reduced });
      requestPreviewFocus();
    });
  }
  const unavailable = locked || Boolean(sourceError);
  return <Dialog wide title={t(...existingTableTitle)} dismiss={() => { if (!writing) close(); }}
    className="table-extract-dialog existing-table-dialog">
    {sourceError && <p className="table-extract-error error-text" role="alert"><FailureMessage failure={sourceError} /></p>}
    {locked && <p className="table-warning">{t('此 PDF 限制读取正文。', 'This PDF restricts access to its page text.')}</p>}
    {job.error && <p className="table-extract-error error-text" role="alert"><FailureMessage failure={job.error} /></p>}
    {!candidate && <>
      <div className="table-extract-layout is-review">
        <section className="table-source-side" aria-label={t('原页表格位置', 'Table positions on the original page')}>
          <div className="table-source-bar"><strong>{t('原页 · 第 {page} 页', 'Original · Page {page}', { page: number(page) })}</strong>
            <Button icon={Crosshair} aria-pressed={drawing} disabled={!picture || Boolean(job.busy)} onClick={() => { setDrawing(!drawing); setSelection(region?.box ?? null); }}>
              {drawing ? t('结束框选', 'Stop selecting') : t('框选区域', 'Select area')}</Button></div>
          <TableSourcePreview picture={picture} loading={!picture && !previewError && !unavailable} previewError={previewError} number={page}
            box={rectangle} grid={drawing ? undefined : grid} activeCell={focused} areas={drawing ? [] : regions} activeArea={active}
            onDraw={drawing && !job.busy ? selectArea : undefined} />
        </section>
        <section className="table-extract-panel table-extract-review" aria-label={t('表格单元格', 'Table cells')}>
          {job.busy === 'scan' && <Loader>{t('正在核对本页表格…', 'Finding tables on this page…')}</Loader>}
          {drawing && <div className="table-region-card">
            <p>{t('框住完整的表格行列。可同时识别对齐清楚的无框表格。', 'Draw around complete rows and columns. Clearly aligned tables without borders can also be read.')}</p>
            <TableRegionFields area={selection} change={setSelection} />
            <div><Button disabled={Boolean(job.busy) || !selection} onClick={() => void scan(selection)}>{t('读取所选区域', 'Read selected area')}</Button></div>
          </div>}
          {region && <>
            <div className="table-review-choice">
              {regions.length > 1 ? <label className="field">{t('本页表格', 'Table on this page')}
                <select value={active} disabled={Boolean(job.busy)} onChange={(event) => choose(event.target.value)}>
                  {regions.map(({ id, table, grid: found }) => <option key={id} value={id}>{t('表格 {table}', 'Table {table}', { table: formatNumber(table) })}
                    {' · ' + found.cells.length + ' × ' + (found.columns.length + 1)}</option>)}
                </select></label> : <strong>{t('当前表格', 'Current table')}{' · ' + grid.cells.length + ' × ' + (grid.columns.length + 1)}</strong>}
            </div>
            <fieldset className="table-review-controls" disabled={Boolean(job.busy)}>
              <TableReviewGrid key={active} grid={grid} codec={{ ...workbookCodec, maxText: existingTableTextLimit }}
                update={update} onFocusCell={(row, col) => setCell([row, col])} />
            </fieldset>
            {grid.cells.some((row) => row.some(({ crossing }) => crossing)) && <p className="table-warning">
              {t('跨列文字已标出。可重新框选或用「编辑文字」编辑。', 'Text spanning a column guide is marked. Select the area again or use Edit text.')}</p>}
          </>}
          {!region && !job.busy && scanned && <p className="muted">{t('没有找到有边框的表格。可在原页框选区域。', 'No bordered table was found. Select the table area on the original page.')}</p>}
          {!region && !job.busy && !scanned && opened && <Button icon={ScanSearch} onClick={() => void scan()}>{t('查找表格', 'Find tables')}</Button>}
          {job.busy === 'prepare' && <Loader>{t('正在验证更正后的 PDF…', 'Verifying the corrected PDF…')}</Loader>}
        </section>
      </div>
      {count > existingTableChangeLimit && <p className="table-warning" role="alert">
        {t('单次最多应用 96 个单元格，请减小这一批更正。', 'Apply up to 96 cell changes at a time. Reduce this set of corrections.')}</p>}
    </>}
    {candidate && <>
      {candidate.reduced > 0 && <p className="table-warning">{t('为保留表格边框，部分更正的字号已缩小。请核对。',
        'Some corrected text became smaller to fit the original cells. Review the result.')}</p>}
      <DeliveryComparison original={candidate.file} copy={candidate.copy} reader={opened} signal={source.signal} initialPage={page}
        pages={pages} region={candidate.area} ready={setReady} labels={labels} focusRef={previewFocus} initialSplit={0} />
    </>}
    <div className="table-extract-footer existing-table-footer">
      <span role="status">{count ? t('{count} 个单元格已修改', '{count} cells changed', { count }, '{count} cell changed') : ''}</span>
      <div className="table-extract-actions">
        {job.busy ? <Button onClick={job.stop}>{t('停止', 'Stop')}</Button> : <Button disabled={writing} onClick={close}>{t('取消', 'Cancel')}</Button>}
        {unavailable && !job.busy && <Button onClick={() => setAttempt(attempt + 1)}>{t('重试', 'Retry')}</Button>}
        {candidate ? <>
          <Button disabled={writing} onClick={() => { setCandidate(null); setReady(false); job.setError(''); requestBackFocus(); }}>
            {t('返回单元格', 'Back to cells')}</Button>
          <Button variant="primary" disabled={!ready || writing} onClick={() => apply(candidate, count, job.setError)}>{t('应用更正', 'Apply corrections')}</Button>
        </> : <Button ref={backFocus} variant="primary" disabled={!count || count > existingTableChangeLimit || Boolean(job.busy)} onClick={preview}>
          {t('预览更正', 'Preview corrections')}</Button>}
      </div>
    </div>
  </Dialog>;
}
