import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Calculator, FileText, Table2 } from 'lucide-react';
import { watchWorkspaceAccountChanges } from '../app/workspaceAccount.js';
import { EvidenceProposalDetails } from './CloudEvidenceProposals.jsx';
import { SavedEvidenceImage } from './CloudSavedTextEvidence.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { PageEvidenceCapsule } from './WorksheetEvidenceCapsule.jsx';
import { WorksheetCells } from './SavedWorksheetCells.jsx';

export function useCloudPassageEvidence({ room, doc, build, enabled, loadEvidence }) {
  const latest = useRef(null);
  latest.current = { room, doc, build, enabled };
  const active = useRef(null);
  const [placed, setPlaced] = useState(null);
  useLayoutEffect(() => {
    if (active.current && !active.current.isCurrent()) active.current.close();
  }, [room, doc, build, enabled]);
  useEffect(() => () => active.current?.close(), []);

  async function locate(request, signal) {
    if (!enabled || document.hidden) return null;
    const isActive = () => latest.current.enabled && latest.current.room === room && latest.current.doc === doc &&
      latest.current.build === build && !document.hidden;
    const { beginPassageEvidencePlacement } = await import('./cloud-passage-evidence.js');
    if (signal.aborted || !isActive()) return null;
    active.current?.close();
    const job = beginPassageEvidencePlacement({ ...request, room, doc, build, isActive, async locate(input, workSignal) {
      const { locateCloudEvidencePassage } = await loadEvidence(workSignal);
      return locateCloudEvidencePassage(input, workSignal);
    } }, signal, () => {
      if (active.current === job) active.current = null;
      setPlaced((value) => value?.job === job ? null : value);
    });
    if (!job) return null;
    active.current = job;
    signal.addEventListener('abort', job.close, { once: true });
    const accountChanged = watchWorkspaceAccountChanges(job.close);
    const visibilityChanged = () => { if (document.hidden) job.close(); };
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('offline', job.close);
    job.signal.addEventListener('abort', () => {
      accountChanged();
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('offline', job.close);
    }, { once: true });
    let keep = false;
    try {
      const result = await job.placement;
      if (!result || signal.aborted || !job.isCurrent()) return null;
      const marker = { page: result.target.page, nativeRects: result.target.rectangles, cloudPassageEvidence: true };
      const next = { ...result, job, marker };
      setPlaced(next);
      keep = true;
      return next;
    } finally {
      signal.removeEventListener('abort', job.close);
      if (!keep) job.close();
    }
  }

  return { locate, placed: placed?.job.isCurrent() ? placed : null };
}

function EvidenceRecordDisclosure({ title, initiallyOpen, children }) {
  const [open, setOpen] = useState(initiallyOpen);
  return <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary dir="auto" onClick={(event) => {
      event.preventDefault();
      setOpen((value) => !value);
    }}>{title}</summary>
    {open && children}
  </details>;
}

export function CloudPassageEvidenceCapsule({ placement, painted }) {
  const { t, formatNumber } = useLanguage();
  const { records, selectedId, target, job } = placement;
  const [worksheetCells, setWorksheetCells] = useState(null);
  const grouped = records.length > 1;
  const worksheet = records[0].kind === 'worksheet_range';
  const calculation = !grouped && records[0].kind === 'calculation';
  const proposalsOnly = !worksheet && records.every(record => !record.binary);
  const title = worksheet ? t('已保存工作表证据', 'Saved worksheet evidence') :
    calculation ? t('计算结果', 'Calculation') : t('共享的稿件证据', 'Shared manuscript evidence');
  async function validateWorksheet() {
    try {
      const detail = await job.readWorksheet();
      if (detail && job.isCurrent()) {
        setWorksheetCells({ job, cells: detail.cells });
        return true;
      }
    } catch { /* The active receipt is no longer verified. */ }
    job.close();
    return false;
  }
  function details(record) {
    if (record.kind === 'worksheet_range') return <>
      <p><bdi>{record.sheet.name}</bdi> · <bdi dir="ltr">{record.range}</bdi></p>
      {record.actor.displayName && <p><bdi>{record.actor.displayName}</bdi></p>}
      {worksheetCells?.job === job && <WorksheetCells cells={worksheetCells.cells} title={t('已共享的单元格', 'Shared cells')} />}
    </>;
    if (record.binary) return <>
      <p>{record.actor.displayName && <><bdi>{record.actor.displayName}</bdi> · </>}
        {t('{width} × {height} 像素', '{width} × {height} pixels', {
          width: formatNumber(record.width), height: formatNumber(record.height),
        })}</p>
      <p><strong>{t('为什么这条证据相关', 'Why this evidence belongs here')}</strong></p>
      <p className="latex-cloud-task-instructions" dir="auto">{record.why}</p>
      <SavedEvidenceImage path={record.path} binary={record.binary} width={record.width} height={record.height} />
    </>;
    return <>
      <p>{record.submittedBy.displayName && <><bdi>{record.submittedBy.displayName}</bdi> · </>}<bdi>{record.mcpClient.name}</bdi>
        {!proposalsOnly && <> · {t('未核验', 'Unverified')}</>}</p>
      <EvidenceProposalDetails record={record} />
    </>;
  }
  const headerStatus = <p>{t('已共享', 'Shared')}{proposalsOnly && <> · {t('未核验', 'Unverified')}</>} · {' '}
    {t('云端版本 {revision}', 'Cloud version {revision}', { revision: formatNumber(records[0].revision) })}</p>;
  return <PageEvidenceCapsule title={title} icon={worksheet ? Table2 : calculation ? Calculator : FileText}
    count={grouped ? formatNumber(records.length) : undefined} isCurrent={job.isCurrent} passagePage={target.page} canOpen={painted}
    validateOpen={worksheet ? validateWorksheet : undefined} headerStatus={headerStatus}>
    {() => <>
      <blockquote dir="auto">{target.quote}</blockquote>
      {records.map(record => <article key={record.id} aria-label={record.title}>
        {grouped ? <EvidenceRecordDisclosure title={record.title} initiallyOpen={record.id === selectedId}>
          {details(record)}
        </EvidenceRecordDisclosure> : <>
          <strong dir="auto">{record.title}</strong>
          {details(record)}
        </>}
      </article>)}
    </>}
  </PageEvidenceCapsule>;
}
