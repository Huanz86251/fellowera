import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown, Download, Link2, LocateFixed } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import relayNetwork from './relay-network.json';
import { connectWorkspaceReview, localReviewPermission, reviewConnectionIssue } from '../app/assistant-connection.js';
import { downloadBlob } from '../shared/io.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, number, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { AttachedPdfPassage } from './AttachedPdfPassage.jsx';
import { statusText, WebEvidenceCitation } from './EvidenceFindings.jsx';
import { calculate } from './calculation.js';
import { describePublicationSource, publicationSource, withPublicationCrop } from './publication-sources.js';
import { ReviewRunControls, reviewInstructionLimit } from './ReviewRunControls.jsx';
import { assistantPageLimit, openReviewSource, pdfSourceContent, prepareDocumentPages, prepareReviewSource, ReviewSources, reviewSourceKey,
  worksheetSnapshotKey } from './ReviewSources.jsx';
import { bibliographyProposalTypes, createEvidenceTools } from './review-tools.js';
import { CalculationDetails } from './WorkbookCalculation.jsx';
import { WorksheetExcerpt, worksheetMeasureLabel } from './WorksheetEvidence.jsx';
import { worksheetContent } from './worksheet-scope.js';
import { listWorkspaceActions } from './workspace-actions.js';
import { WorkspaceActionsDialog } from './WorkspaceActionsDialog.jsx';

const toolName = (name) => name.replaceAll('_', ' ');

function reviewErrorText(error, t) {
  switch (error?.code) {
    case reviewConnectionIssue.address: return t('请填写本机评审服务在终端中显示的地址。', error.message);
    case reviewConnectionIssue.receipt: return t('本机服务未确认结果。请重新授权并连接。', error.message);
    default: return error && <FailureMessage failure={error} />;
  }
}

function RelayPermission({ failed }) {
  const { locale } = useLanguage();
  const copy = relayNetwork[webLocale(locale).id] ?? relayNetwork.en;
  const [state, setState] = useState();
  useEffect(() => {
    let active = true;
    let permission;
    const update = () => setState(permission.state);
    localReviewPermission().then(status => {
      if (!active || !status) return;
      permission = status;
      update();
      permission.addEventListener?.('change', update);
    });
    return () => {
      active = false;
      permission?.removeEventListener?.('change', update);
    };
  }, []);
  if (failed || state === 'granted') return null;
  return <p className="muted">{state === 'denied' ? copy.retry : copy.prompt}</p>;
}

function selectedContent(record, kind, recognition) {
  if (kind === 'workbook') return worksheetContent(record.source);
  if (kind === 'diagram') return { status: 'direct', ...record.source };
  if (kind === 'structured') return { status: 'direct', text: record.source.text };
  const pdf = record.source.source ?? record.source.result?.proof;
  const tex = record.source.result?.source ?? record.source.result?.citationSource;
  return { ...pdfSourceContent(pdf, recognition),
    ...(tex && { tex: { path: tex.path, kind: tex.kind, line: tex.line, start: tex.from, end: tex.to,
      text: tex.raw.slice(0, 9000), truncated: tex.raw.length > 9000,
      ...(tex.kind === 'citation' && { readOnly: true }) } }) };
}

function WorksheetDimensions({ dimensions }) {
  const { t } = useLanguage();
  return <dl className="evidence-worksheet-counts" aria-label={t('工作表范围统计', 'Worksheet range counts')}>
    {Object.entries(dimensions).map(([measure, value]) => <div key={measure}><dt>{worksheetMeasureLabel(measure, t)}</dt><dd>{value}</dd></div>)}
  </dl>;
}

function PdfCitationHeading({ file, location, text, anchored }) {
  const { t } = useLanguage();
  const region = location.bounds?.length === 4;
  const type = location.requestedQuote ? t('待重新定位', 'Needs relocation') :
    anchored ? t('标记位置', 'Marked passage') : region ? t('页内片段', 'Page excerpt') : t('整页', 'Whole page');
  const quote = location.requestedQuote || (region ? text : '');
  const characters = quote ? Array.from(quote.trim().replace(/\s+/gu, ' ')) : [];
  const preview = characters.length > 108
    ? characters.slice(0, 74).join('') + '…' + characters.slice(-32).join('')
    : characters.join('');
  return <>
    <span>{file} · {location.page}</span>
    <small className="evidence-source-scope">{type}</small>
    {preview && <span className="evidence-source-quote">{preview}</span>}
  </>;
}

function FindingSources({ finding, snapshots, pdfProofs, openWorksheet, openCalculation, signal, chosen, adopt, publication }) {
  const { t } = useLanguage();
  const [opened, setOpened] = useState(null);
  return finding.evidence.map(({ id, kind, evidence }) => {
    const location = evidence.target;
    const snapshot = location?.kind === 'workbook' &&
      snapshots.get(worksheetSnapshotKey({ ...location, range: evidence.scopeRange ?? location.range }));
    const sheets = kind === 'calculation' ? evidence.sources.map((source) => {
      const sheet = snapshots.get(worksheetSnapshotKey(source));
      return sheet && { ...sheet, id: source.id, header: source.header ?? true };
    }) : [];
    const isCarried = evidence.method === 'archived-review-note';
    const excerpt = isCarried ? undefined : pdfProofs.get(reviewSourceKey(location));
    const View = excerpt?.View;
    const expanded = opened === id;
    const worksheetLabel = snapshot && location.sheet.name + '!' + location.range;
    const exportSource = publication && expanded && (location?.documentId !== finding.target.documentId || kind === 'calculation') &&
      publicationSource(evidence, excerpt?.proof, t);
    const wholePage = publication && !publication.scan && !exportSource && excerpt?.passages && evidence.status === 'direct';
    const scan = publication?.scan && expanded && evidence.method === 'ocr' && evidence.text?.trim() && evidence.language &&
      reviewSourceKey(location) === reviewSourceKey(finding.target) ? evidence : null;
    const recorded = publication?.included(id);
    return <details key={id} className="evidence-change evidence-source" open={expanded} onToggle={(event) => {
      if (event.target !== event.currentTarget) return;
      const open = event.currentTarget.open;
      setOpened((previous) => open ? id : previous === id ? null : previous);
    }}>
      <summary>{kind === 'calculation' ? t('计算步骤和出处', 'Calculation and original cells') :
        isCarried ? t('随稿证据', 'Carried evidence') : evidence.capture ? evidence.capture.title : excerpt ? <PdfCitationHeading file={excerpt.proof.fileName}
          location={location} text={evidence.text} anchored={finding.anchor?.kind === 'cited-region' && finding.anchor.value === id} /> :
        evidence.dimensions ? t('范围统计', 'Range counts') + (worksheetLabel ? ' · ' + worksheetLabel : '') :
        worksheetLabel || t('助手读取的原文', 'Source read by the assistant')}</summary>
      {expanded && <div className="evidence-source-body">
        {evidence.capture ? <WebEvidenceCitation capture={evidence.capture} /> :
          View ? <View compact markPassage source={excerpt.proof} pdf={excerpt.pdf} optionalContent={excerpt.optionalContent} signal={signal}
            assetBase={excerpt.assetBase} recordedRecognition={evidence.method === 'ocr' ? evidence : undefined} /> :
          evidence.text && <blockquote>{evidence.text}</blockquote>}
        {evidence.tex && <p><code>{evidence.tex.path}:{evidence.tex.line}</code><code className="evidence-tex-source">{evidence.tex.text}</code></p>}
        {evidence.message && <p>{statusText('read-failed', t)} · <FailureMessage failure={evidence.message} /></p>}
        {evidence.dimensions && <WorksheetDimensions dimensions={evidence.dimensions} />}
        {kind === 'calculation' && evidence.row && <CalculationDetails row={evidence.row} sheets={sheets.filter(Boolean)} open={openWorksheet} />}
        {sheets.length > 0 && sheets.every(Boolean) && <Button onClick={() => openCalculation({
          id, row: evidence.row?.id, receipt: calculate(evidence.plan, sheets), sheets,
        })}>{t('打开复算和折线图', 'Open calculation and chart')}</Button>}
        {snapshot && <WorksheetExcerpt snapshot={snapshot} location={location} open={openWorksheet} />}
        {wholePage && <AttachedPdfPassage excerpt={excerpt} recorded={recorded} busy={publication.busy}
          include={(source, target) => publication.add(id, source, null, (running) => excerpt.captureCrop(running, target))}
          signal={signal} />}
        {(exportSource || scan) && <Button disabled={recorded || publication.busy} onClick={() => publication.add(id, exportSource, scan, excerpt?.captureCrop)}>
          {recorded ? t('已加入证据稿', 'Included in evidence PDF') : scan ?
            t('将发现与这处扫描原图加入证据稿', 'Include finding and this scan') :
            t('将发现与这份出处加入证据稿', 'Include finding and this source')}</Button>}
        {finding.status === 'inferred' && <Button aria-pressed={chosen === id} onClick={() => adopt(id)}>
          {chosen === id ? t('已选出处', 'Chosen source') : t('采用这份出处', 'Use this source')}</Button>}
      </div>}
    </details>;
  });
}

function FindingCard({ finding, selected, unplaced, select, children }) {
  const { t } = useLanguage();
  const id = useId();
  const target = finding.target;
  const place = target.kind === 'workbook' ? target.sheet.name + '!' + target.range :
    target.kind === 'structured' ? target.pointer || t('根值', 'Root value') :
      target.objectId ?? (Number.isInteger(target.page) ? t('第 {page} 页', 'Page {page}', { page: target.page }) : '');
  const ambiguous = finding.anchor?.status === 'needs-relocation';
  const status = finding.status === 'insufficient' && !finding.evidence.length ? t('未找到', 'No evidence found') :
    statusText(finding.status, t);
  return <article className="evidence-answer" data-selected={selected}>
    <button type="button" className="evidence-answer-select" onClick={(event) => {
      event.currentTarget.focus({ preventScroll: true });
      select();
    }}
      aria-pressed={selected} aria-controls={id}>
      <span className="evidence-answer-meta">
        <span className="evidence-answer-status" data-status={finding.status}>{status}</span>
        {place && <code title={place}>{place}</code>}
        <small>{finding.author.client}</small>
        <ChevronDown aria-hidden="true" size={15} />
      </span>
      <span className="evidence-answer-text">{finding.statement}</span>
    </button>
    {(ambiguous || unplaced) && <p className="evidence-issue" role="status">
      {t('需要重新定位这条发现。', 'This finding needs relocation.')} {ambiguous && <q>{finding.anchor.value}</q>}
    </p>}
    <div id={id} className="evidence-answer-body" hidden={!selected}>{selected && children}</div>
  </article>;
}

const disclosurePageSize = 10;

function DisclosureLocation({ path, fromLine, toLine = fromLine }) {
  const { t, formatNumber } = useLanguage();
  return <><bdi>{path}</bdi>{' · '}{fromLine === toLine
    ? t('第 {line} 行', 'Line {line}', { line: formatNumber(fromLine) })
    : t('第 {from}–{to} 行', 'Lines {from}–{to}', { from: formatNumber(fromLine), to: formatNumber(toLine) })}</>;
}

function ReviewDisclosures({ entries }) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState(null);

  return <details className="evidence-change evidence-disclosures" onToggle={(event) => {
    if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
  }}>
    <summary>{t('已发送给助手的内容', 'Shared with the assistant')} ({entries.length})</summary>
    {expanded && <div className="evidence-disclosure-list">
      {entries.length > disclosurePageSize && <Pagination offset={offset} total={entries.length} size={disclosurePageSize}
        onChange={setOffset} countLabel={t('次发送', 'disclosures')} />}
      {entries.slice(offset, offset + disclosurePageSize).map(({ name, value, author, deliveredAt }, index) => {
        const key = offset + index;
        const target = value.evidence?.target ?? value.content?.target ?? value.target;
        const selection = name === 'read_evidence_selection' ? value.content : undefined;
        const tex = selection?.tex;
        const reference = selection?.linkedReference;
        const inspected = name === 'search_evidence_pdf' ? value.inspected : null;
        const pages = inspected?.length === 1 ? inspected[0].page :
          inspected?.length > 1 ? inspected[0].page + '–' + inspected.at(-1).page : null;
        const place = target?.sheet?.name && target.range ? target.sheet.name + '!' + target.range :
          Number.isInteger(target?.page) ? t('第 {page} 页', 'Page {page}', { page: target.page }) :
          pages ? t('第 {pages} 页', 'Pages {pages}', { pages }, 'Page {pages}', inspected.length) : '';
        const open = selected === key;
        return <details key={key} open={open} onToggle={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.currentTarget.open) setSelected(key);
          else setSelected((previous) => previous === key ? null : previous);
        }}>
          <summary><span>{toolName(name)} · {author.client}</span>
            {place && <>{' '}<code>{place}</code></>}{' '}
            {tex && <code className="evidence-disclosure-location">
              {tex.kind === 'citation' ? t('TeX 引文命令', 'TeX citation command') : t('TeX 源码', 'TeX source')}{' · '}
              <DisclosureLocation path={tex.path} fromLine={tex.line} />
            </code>}{' '}
            {reference && <code className="evidence-disclosure-location">
              {t('BibTeX 条目', 'BibTeX entry')}{' · '}<bdi>{reference.key}</bdi>{' · '}
              <DisclosureLocation path={reference.path} fromLine={reference.fromLine} toLine={reference.toLine} />
            </code>}{' '}
            <time dateTime={deliveredAt} title={deliveredAt}>
              {new Date(deliveredAt).toLocaleTimeString(undefined, { hourCycle: 'h23' })}
            </time>
          </summary>
          {open && <pre tabIndex="0">{JSON.stringify(value, null, 2)}</pre>}
        </details>;
      })}
    </div>}
  </details>;
}

export function ConnectedReview({ request, record, target, recognition, signal, openWorksheet, openCalculation, batchRequested,
  onConnected, onLinkChange, onQuestion, onAnotherQuestion, includePdfNote, includeScan, pdfNotes, draft }) {
  const { t, locale } = useLanguage();
  const [expanded, setExpanded] = useState(batchRequested || record.requestAssistant);
  const [endpoint, setEndpoint] = useState('');
  const [code, setCode] = useState('');
  const [sources, setSources] = useState([]);
  const [session, setSession] = useState(null);
  const clipboard = useScopedCopy(session?.runId, { signal });
  const [changingAccess, setChangingAccess] = useState(false);
  const [runRecords, setRunRecords] = useState({});
  const [pendingCalls, setPendingCalls] = useState([]);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [findings, setFindings] = useState([]);
  const [selectedFinding, setSelectedFinding] = useState(null);
  const [unplaced, setUnplaced] = useState(null);
  const [shares, setShares] = useState([]);
  const [allowProposal, setAllowProposal] = useState(false);
  const [allowCarriedNotes, setAllowCarriedNotes] = useState(false);
  const [grantedIndex, setGrantedIndex] = useState(null);
  const [grantedReference, setGrantedReference] = useState(null);
  const [allowBibliography, setAllowBibliography] = useState(false);
  const [catalog, setCatalog] = useState(null);
  const [catalogButton, focusCatalog] = useFocusRequest();
  const [proposals, setProposals] = useState([]);
  const [adopted, setAdopted] = useState({});
  const [savingNote, setSavingNote] = useState(false);
  const [opening, setOpening] = useState('');
  const [includePages, setIncludePages] = useState(batchRequested);
  const [pageFrom, setPageFrom] = useState('1');
  const [pageTo, setPageTo] = useState(() => request.batch ? String(Math.min(request.batch.total, assistantPageLimit)) : '');
  const [pageGrant, setPageGrant] = useState(null);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [statusRef, focusStatus] = useFocusRequest();
  const [findingsHeading, focusFindings] = useFocusRequest();
  const [proposalsHeading, focusProposals] = useFocusRequest();
  const findingsId = useId();
  const proposalsId = useId();
  const referenceScopeId = useId();
  const [relayAddress, focusRelay] = useFocusRequest();
  const [pairingCode, focusPairingCode] = useFocusRequest();
  const enteredGrant = useRef(null);
  const locating = useRef(null);
  const loaded = useRef(new Set());
  const snapshots = useRef(new Map());
  const pdfProofs = useRef(new Map());
  const pageReads = useRef(new Map());
  const active = useRef(null);
  const operation = useRef(null);
  const stoppedOperation = useRef(null);
  const latestRecord = useRef(record);
  const structured = request.kind === 'structured';
  const carriedNotes = record.source.carriedNotes;
  const index = record.source.result?.printedIndex;
  const printedIndex = index?.status === 'verified-print' ? index : null;
  const allowPrintedIndex = Boolean(printedIndex && grantedIndex === printedIndex);
  const linkedReference = request.kind === 'latex' ? record.source.result?.linkedReference : undefined;
  const allowLinkedReference = Boolean(linkedReference && grantedReference?.record === record && grantedReference.reference === linkedReference);
  const previewTypes = request.assistantEdit ? [...(request.assistantEdit.previewTypes?.(record.source) ?? ['replace-text']),
    ...(allowBibliography && request.bibliographyAudit ? bibliographyProposalTypes : [])] : [];
  function openCatalog() {
    const paired = Boolean(session && !session.paused);
    const connected = paired && request.current?.() !== false;
    setCatalog(() => (options, running) => listWorkspaceActions(options, { request, target, signal: running,
      materials: sources, previewTypes, connected,
      hasReadableSource: session?.hasReadableSource ?? (sources.length > 0 || Boolean(includePages && request.batch)), canPropose: connected && allowProposal,
      canManageProposals: paired && allowProposal, carriedNotes: carriedNotes?.length ?? 0,
      allowCarriedNotes: connected && allowCarriedNotes, allowBibliography: connected && allowBibliography,
      printedIndex, allowPrintedIndex: connected && allowPrintedIndex }));
  }
  latestRecord.current = record;
  useEffect(() => () => {
    operation.current?.abort();
    locating.current?.abort();
    active.current?.close();
    for (const close of loaded.current) close();
  }, []);
  useEffect(() => {
    stoppedOperation.current = null;
    setNotice('');
    setGrantedReference(null);
    operation.current?.abort();
    active.current?.close();
  }, [record]);
  useEffect(() => {
    if (batchRequested) { setExpanded(true); setIncludePages(true); }
  }, [batchRequested]);
  useLayoutEffect(() => {
    setAllowProposal(false);
  }, [record.question]);
  useLayoutEffect(() => {
    if (!record.requestAssistant || session || enteredGrant.current === record) return;
    enteredGrant.current = record;
    setExpanded(true);
    focusRelay();
  }, [record, session, focusRelay]);

  function showReturned(heading, focus) {
    if (!heading) return;
    const dock = heading.closest('.evidence-dock-body');
    const controls = statusRef.current?.closest('.evidence-run-header');
    if (dock && controls) {
      dock.scrollTop += heading.getBoundingClientRect().top - dock.getBoundingClientRect().top - controls.offsetHeight - 8;
    }
    focus();
  }

  function stopOperation(event) {
    const job = operation.current;
    if (!job) return;
    stoppedOperation.current = { job, trigger: event.currentTarget };
    job.abort();
  }

  function finishOperation(job) {
    operation.current = null;
    if (signal.aborted) return;
    setPending('');
    const stopped = stoppedOperation.current;
    if (stopped?.job !== job) return;
    stoppedOperation.current = null;
    if (latestRecord.current !== record) return;
    setNotice('stopped');
    const document = stopped.trigger.ownerDocument;
    if (document.activeElement === stopped.trigger || document.activeElement === document.body) focusRelay();
  }

  async function stage(kind, files) {
    if (operation.current || active.current || !files.length) return false;
    if (sources.length + files.length > 6) {
      setError(t('每次评审最多六份资料。', 'Choose up to six source files per review.'));
      return false;
    }
    const job = new AbortController();
    operation.current = job;
    const running = AbortSignal.any([signal, job.signal]);
    setPending(t('正在本机准备资料…', 'Preparing the local sources…'));
    setError('');
    setNotice('');
    try {
      for (const file of files) {
        const source = await openReviewSource(kind, file, running, request.openAssistantPdfSource);
        if (source.close) loaded.current.add(source.close);
        running.throwIfAborted();
        setSources((current) => [...current, source]);
      }
      return true;
    } catch (failure) {
      if (!running.aborted) setError(failure.message);
      return false;
    }
    finally { finishOperation(job); }
  }

  async function connect(event) {
    event.preventDefault();
    if (operation.current || active.current || !record.question || request.current?.() === false) return;
    const sharedReference = allowLinkedReference ? linkedReference : null;
    setGrantedReference(null);
    onLinkChange(true);
    const job = new AbortController();
    operation.current = job;
    const running = AbortSignal.any([signal, job.signal]);
    const runId = crypto.randomUUID();
    const selected = { ...target, id: crypto.randomUUID() };
    const documentGrant = includePages && request.batch ? {
      from: Number(pageFrom), to: Number(pageTo), total: request.batch.total, revision: target.revision,
    } : null;
    const instructions = [];
    const disclosures = new WeakMap();
    const updateRun = (update) => setRunRecords((previous) => {
      const initial = { runId, question: record.question, target: selected, ...(documentGrant && { pageScope: documentGrant }) };
      return { ...previous, [runId]: update(previous[runId] ?? initial) };
    });
    const selection = { runId, target: selected, question: record.question,
      read: () => ({ ...selectedContent(record, request.kind, recognition),
        ...(allowPrintedIndex && { printedIndex }),
        ...(sharedReference && { linkedReference: sharedReference }),
        ...(allowCarriedNotes && carriedNotes?.length && { carriedEvidence: { count: carriedNotes.length, tool: 'read_manuscript_evidence' } }) }),
      instructions: () => instructions,
      ...(request.readObjects && { readObjects: (input) => request.readObjects(input) }),
      ...(request.workbook && { table: () => record.source }) };
    setPending(t('正在准备已授权的范围…', 'Preparing the granted ranges…'));
    setError('');
    setNotice('');
    try {
      const materials = await Promise.all(sources.map((source, index) => prepareReviewSource(source, index,
        { signal: running, snapshots: snapshots.current, pdfProofs: pdfProofs.current })));
      running.throwIfAborted();
      const pageKey = (page) => target.revision + ':' + page;
      if (documentGrant) {
        materials.push(prepareDocumentPages({ request, target, from: documentGrant.from, to: documentGrant.to, pdfProofs: pdfProofs.current,
          status: (page) => pageReads.current.get(pageKey(page)),
          record(page, status) {
            pageReads.current.set(pageKey(page), status);
            updateRun((prior) => ({ ...prior, pageReads: { ...prior.pageReads, [page]: status } }));
          },
        }));
      }
      if (request.workbook) snapshots.current.set(worksheetSnapshotKey(record.source), record.source);
      if (record.source.View) pdfProofs.current.set(reviewSourceKey(target), {
        View: record.source.View, proof: record.source.source, pdf: record.source.pdf, optionalContent: record.source.optionalContent,
      });
      const hasReadableSource = materials.some(({ scopes }) => scopes.length > 0);
      const review = createEvidenceTools({
        selection, sources: materials, signal: running,
        current: () => latestRecord.current === record && request.current?.() !== false,
        previewTypes,
        bibliographyAudit: allowBibliography ? request.bibliographyAudit?.list : undefined,
        carriedNotes: allowCarriedNotes && carriedNotes?.length ? carriedNotes : undefined,
        workspaceActions: (options, permission) => listWorkspaceActions(options, { ...permission,
          request, target: selected, previewTypes, carriedNotes: carriedNotes?.length ?? 0, allowCarriedNotes, allowBibliography,
          printedIndex, allowPrintedIndex }),
        makeId: () => crypto.randomUUID(),
        disclose: (entry) => disclosures.set(entry.value, entry),
        receiveProgress: (entry) => updateRun((prior) => ({ ...prior,
          progress: [...(prior.progress ?? []), { ...entry, recordedAt: new Date().toISOString() }] })),
        receiveFinding: (entry) => setFindings((previous) => [...previous, entry]),
        locateFinding: request.locateFinding,
        ...(allowProposal && previewTypes.length > 0 && {
          preparePreview: ({ target, change, author }, operationSignal) => request.assistantEdit.prepare(target, change, operationSignal, record.source, author),
          receiveProposal: (entry) => setProposals((previous) => [...previous, entry]),
        }),
      });
      const paired = await connectWorkspaceReview({ endpoint, code, runId, signal: running,
        async dispatch({ id, tool, input, client }, remote) {
          const receivedAt = new Date().toISOString();
          updateRun((prior) => prior.firstCall ? prior :
            { ...prior, firstCall: { client, tool, receivedAt } });
          const material = materials.find((item) => item.id === input?.sourceId);
          setPendingCalls((prior) => [...prior, { id, runId, tool, source: material?.label }]);
          try {
            return await review.invoke(tool, input, {
              signal: remote, author: { id: client, client },
              allows(action, grant) {
                if (grant === selected) return action === 'read' || action === 'comment' || action === 'propose' && allowProposal;
                return action === 'read' && materials.some((source) => source.id === grant.id && source.documentId === grant.documentId &&
                  source.revision === grant.revision && source.scopes.some(({ id }) => id === grant.scopeId));
              },
            });
          } finally {
            if (!signal.aborted) setPendingCalls((prior) => prior.filter((call) => call.id !== id));
          }
        },
        delivered({ tool, value, client }) {
          const entry = value && disclosures.get(value);
          if (entry) {
            const deliveredAt = new Date().toISOString();
            setShares((previous) => [...previous, { ...entry, deliveredAt }]);
          }
          if (tool === 'read_evidence_brief' && value) updateRun((prior) =>
            value.instructionVersion < (prior.briefRead?.version ?? 0) ? prior :
              { ...prior, briefRead: { version: value.instructionVersion, client } });
        },
        disconnected: (reason, issue) => {
          active.current = null;
          if (!signal.aborted) {
            setSession(null);
            onLinkChange(false);
            setPendingCalls((prior) => prior.filter((call) => call.runId !== runId));
            if (reason) setError({ message: reason, code: issue });
          }
        },
      });
      running.throwIfAborted();
      updateRun((prior) => prior);
      active.current = { ...paired, runId, addInstruction(text) {
        if (instructions.length >= reviewInstructionLimit || paired.signal.aborted) return false;
        instructions.push({ version: instructions.length + 1, text, actor: 'reader', at: new Date().toISOString() });
        const retained = instructions.slice();
        updateRun((prior) => ({ ...prior, instructions: retained }));
        return true;
      } };
      setSession({ runId, hasReadableSource, paused: false, pausable: Boolean(paired.setPaused), instructions: paired.instructions });
      setSelectedFinding(null);
      setUnplaced(null);
      onConnected();
      setPageGrant(documentGrant);
      setCode('');
      focusStatus();
    } catch (failure) { if (!running.aborted) setError(failure); }
    finally {
      finishOperation(job);
      if (!signal.aborted && !active.current) onLinkChange(false);
    }
  }

  function disconnect() {
    clipboard.cancel();
    const connection = active.current;
    if (!connection) return;
    connection.close();
    setNotice('revoked');
    focusPairingCode();
  }

  function askAnother() {
    active.current?.close();
    setAllowProposal(false);
    onAnotherQuestion();
  }

  function prepareNextPages(from, to) {
    active.current?.close();
    setIncludePages(true);
    setPageFrom(String(from));
    setPageTo(String(to));
    focusPairingCode();
  }

  async function changeAccess(next) {
    const connection = active.current;
    if (!connection?.setPaused || changingAccess) return;
    setChangingAccess(true);
    setError('');
    try {
      const paused = await connection.setPaused(next);
      setSession((current) => current?.runId === connection.runId ? { ...current, paused } : current);
    } catch (failure) {
      if (!connection.signal.aborted) setError(failure.message);
    } finally { if (!signal.aborted) setChangingAccess(false); }
  }

  function updateSource(id, patch) {
    setSources((current) => current.map((source) => source.id === id ? { ...source, ...patch } : source));
  }

  function removeSource(id) {
    const source = sources.find((entry) => entry.id === id);
    if (source?.close && ![...pdfProofs.current.values()].some(({ proof }) => proof.target.documentId === id)) {
      source.close();
      loaded.current.delete(source.close);
    }
    setSources((current) => current.filter((entry) => entry.id !== id));
  }

  function download() {
    const records = findings.map((finding) => ({ ...finding, chosenSource: adopted[reviewItemKey(finding)] }));
    const body = { version: 1, runs: Object.values(runRecords), findings: records,
      proposals: proposals.map(({ id, runId, target, preview, author, instructionVersion, decision }) => {
        const recorded = decision.snapshot();
        return { id, runId, target, summary: preview.summary, author, instructionVersion, decision: recorded,
          ...(recorded.status === 'applied' && { appliedAt: recorded.decidedAt, approvedBy: recorded.approvedBy }) };
      }) };
    downloadBlob(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }), 'assistant-review.json');
  }

  function proposalState(proposal) {
    if (request.current?.() !== false) return 'current';
    return request.assistantEdit?.canRecheck?.(proposal) ? 'recheck' : 'stale';
  }

  async function openProposal(proposal, restore) {
    if (proposal.decision.snapshot().status !== 'awaiting-user') return;
    if (opening || proposalState(proposal) === 'stale') {
      if (!opening) setError(t('文件版本已改变，请重新定位后核对。', 'The file version changed. Locate the target again.'));
      return;
    }
    const key = reviewItemKey(proposal);
    setOpening(key);
    setError('');
    try {
      await request.assistantEdit.open(proposal, restore);
    }
    catch (failure) { if (!signal.aborted && !proposal.decision.retracted.aborted) setError(failure.message); }
    finally { if (!signal.aborted) setOpening(''); }
  }

  const concerns = (finding) => ['insufficient', 'inferred', 'read-failed'].includes(finding.status) || finding.anchor?.status === 'needs-relocation';
  const visibleFindings = issuesOnly ? findings.filter(concerns) : findings;
  const runs = Object.values(runRecords);
  const latestQuestion = runs.at(-1)?.question;
  const currentFindings = visibleFindings.filter(({ runId }) => runRecords[runId]?.question === latestQuestion);
  const selectedAnswer = visibleFindings.find((finding) => reviewItemKey(finding) === selectedFinding) ?? currentFindings[0];

  async function selectFinding(finding, focus = false) {
    locating.current?.abort();
    const key = reviewItemKey(finding);
    setSelectedFinding(key);
    setUnplaced(null);
    if (!request.highlight || finding.anchor?.status === 'needs-relocation') return;
    const controller = new AbortController();
    locating.current = controller;
    const running = AbortSignal.any([signal, controller.signal]);
    try {
      const located = await request.highlight(finding.target, { focus, signal: running });
      if (!running.aborted && located === false) setUnplaced(key);
    } catch (failure) {
      if (!running.aborted) setError(failure.message);
    } finally {
      if (locating.current === controller) locating.current = null;
    }
  }

  function answerCard(finding) {
    const key = reviewItemKey(finding);
    const citedRegion = finding.anchor?.kind === 'cited-region' && finding.anchor.status === 'located';
    const scanTarget = includeScan && !finding.target.quote && finding.target.region &&
      reviewSourceKey(finding.target) === reviewSourceKey(target);
    const asNote = includePdfNote && finding.target.revision === target.revision &&
      finding.target.documentId === target.documentId && (finding.target.page === target.page || citedRegion) &&
      (finding.target.quote || scanTarget) && finding.target.rectangles?.length && finding.anchor?.status !== 'needs-relocation' &&
      request.current?.() !== false;
    const unresolved = concerns(finding);
    const bareNoteId = unresolved ? 'unresolved' : 'finding';
    const noteIdentity = (id) => 'assistant:' + key + ':' + id;
    const included = (id) => pdfNotes?.some((note) => note.identity === noteIdentity(id));
    async function add(id, source, scan, captureCrop) {
      if (!asNote || savingNote || request.current?.() === false || (scanTarget && !scan)) return;
      const noteTarget = scan ? { ...finding.target, quote: scan.text.trim().slice(0, 4000),
        ocr: { language: scan.language, truncated: Boolean(scan.truncated || scan.text.trim().length > 4000) } } : finding.target;
      const { label, lines } = scan ? { label: t('扫描页区', 'Scanned region') + ' · ' + request.name, lines: [] } :
        describePublicationSource(source, t);
      const recordedAt = new Date().toISOString();
      const text = [scan ? t('扫描识别值', 'Recognized text') : t('所核对的论断', 'Reviewed claim'), noteTarget.quote,
        t('助手发现', 'Assistant finding') + ' · ' + finding.author.client + ' · ' + statusText(finding.status, t), finding.statement,
        ...lines, t('纳入审阅稿时间', 'Included in review PDF at') + ' ' + recordedAt].join('\n');
      setSavingNote(true);
      setError('');
      try {
        const accepted = await draft.track(async () => {
          const approvedSource = await withPublicationCrop(source, captureCrop, signal);
          if (request.current?.() === false) return false;
          return includePdfNote({ label: source || scan || unresolved ? label : t('核对发现', 'Review finding'),
            text, target: noteTarget, identity: noteIdentity(id),
            evidence: { author: 'assistant', client: finding.author.client, recordedAt,
              assessment: finding.status, statement: finding.statement, ...(approvedSource && { source: approvedSource }) } }, { citedRegion });
        });
        if (accepted === false && !signal.aborted) {
          setError(t('文件版本已改变。请重新定位这条发现。', 'The file version changed. Locate this finding again.'));
        }
        return accepted !== false && !signal.aborted;
      } catch (failure) {
        if (!signal.aborted) setError(failure.message);
      } finally {
        if (!signal.aborted) setSavingNote(false);
      }
    }
    return <FindingCard key={key} finding={finding} selected={finding === selectedAnswer} unplaced={unplaced === key}
      select={() => selectFinding(finding)}>
      {request.highlight && finding.anchor?.status !== 'needs-relocation' && <Button icon={LocateFixed}
        onClick={() => selectFinding(finding, true)}>{t('标出发现的位置', 'Highlight finding location')}</Button>}
      {finding.candidate && <>
        <WebEvidenceCitation candidate={finding.candidate} />
        <Button aria-pressed={adopted[key] === 'candidate'} onClick={() =>
          setAdopted((previous) => ({ ...previous, [key]: 'candidate' }))}>
          {adopted[key] === 'candidate' ? t('已选出处', 'Chosen source') : t('采用候选出处', 'Use suggested source')}</Button>
      </>}
      <FindingSources finding={finding} snapshots={snapshots.current} pdfProofs={pdfProofs.current}
        openWorksheet={openWorksheet} openCalculation={openCalculation} signal={signal} chosen={adopted[key]}
        publication={asNote ? { add, included, scan: scanTarget, busy: savingNote } : null}
        adopt={(id) => setAdopted((previous) => ({ ...previous, [key]: id }))} />
      {asNote && !scanTarget && (unresolved || citedRegion) && <Button disabled={savingNote || included(bareNoteId)}
        onClick={() => add(bareNoteId)}>
        {included(bareNoteId) ? t('已加入证据稿', 'Included in evidence PDF') : unresolved ?
          t('将待核对发现加入证据稿', 'Include as unresolved evidence') :
          t('仅将发现加入证据稿', 'Include finding in evidence PDF')}</Button>}
    </FindingCard>;
  }

  const feedback = notice === 'stopped' ? t('操作已停止。', 'Stopped.') : notice === 'revoked' ?
    t('已断开并撤销授权。', 'Disconnected and access revoked.') : '';
  const unreachable = error?.code === reviewConnectionIssue.unreachable;
  const errorText = unreachable ? (relayNetwork[webLocale(locale).id] ?? relayNetwork.en).retry : reviewErrorText(error, t);
  return <section className="evidence-assistant" aria-label={t('本机助手', 'Local assistant')}>
    <Button ref={catalogButton} className="evidence-catalog-button" onClick={openCatalog}>{t('工具与授权', 'Tools and access')}</Button>
    {catalog && <WorkspaceActionsDialog list={catalog} signal={signal} dismiss={() => { setCatalog(null); focusCatalog(); }} />}
    {!expanded ? <Button icon={Link2} onClick={() => setExpanded(true)}>{t('连接本机助手', 'Connect a local assistant')}</Button> : <>
      <p role="status" className={feedback ? 'muted' : 'sr-only'}>{feedback}</p>
      {!session ? <form className="evidence-change-form" onSubmit={connect}>
        <RelayPermission failed={unreachable} />
        <label>{t('本机服务地址', 'Local relay address')}
          <input ref={relayAddress} type="url" required value={endpoint} placeholder="http://127.0.0.1:4300" disabled={Boolean(pending)}
            onChange={(event) => setEndpoint(event.target.value)} /></label>
        <label>{t('浏览器配对码', 'Browser pairing code')}
          <input ref={pairingCode} type="password" required value={code} autoComplete="off" disabled={Boolean(pending)}
            onChange={(event) => setCode(event.target.value)} /></label>
        <details className="evidence-change">
          <summary>{t('启动本机服务', 'Start the local relay')}</summary>
          <code>npm run review:relay -- --origin {location.origin}</code>
        </details>
        <p className="muted">{structured
          ? t('助手可以读取此字符串和你的问题。修改须由你确认，文件留在浏览器中。',
            'The assistant can read this string and your question. You confirm any change. The file stays in this browser.')
          : t('模型可读取问题、选区和已授权范围。源文件留在浏览器中。',
            'The model receives the question, selection and granted ranges. Source files stay in this browser.')}</p>
        {(previewTypes.length > 0 || request.bibliographyAudit) && <label className="evidence-check"><input type="checkbox" checked={allowProposal}
          disabled={Boolean(pending)} onChange={(event) => setAllowProposal(event.target.checked)} />
          {t('允许助手准备修改提案', 'Allow the assistant to prepare proposals')}</label>}
        {carriedNotes?.length > 0 && <label className="evidence-check"><input type="checkbox" checked={allowCarriedNotes}
          disabled={Boolean(pending)} onChange={(event) => setAllowCarriedNotes(event.target.checked)} />
          {t('授权助手读取选区内的随稿证据', 'Grant access to the evidence attached to this selection')}</label>}
        {printedIndex && <label className="evidence-check"><input type="checkbox" checked={allowPrintedIndex}
          disabled={Boolean(pending)} onChange={(event) => setGrantedIndex(event.target.checked ? printedIndex : null)} />
          {t('授权读取此印刷索引词条及显示的候选 TeX 标记', 'Grant this printed index entry and displayed candidate TeX markers')}</label>}
        {linkedReference && <div>
          <label className="evidence-check"><input type="checkbox" checked={allowLinkedReference} aria-describedby={referenceScopeId}
            disabled={Boolean(pending)} onChange={(event) => setGrantedReference(event.target.checked ? { record, reference: linkedReference } : null)} />
            {t('授权读取此已关联 BibTeX 条目', 'Grant this linked BibTeX entry')}</label>
          <p id={referenceScopeId} className="muted evidence-reference-scope"><bdi>{linkedReference.key}</bdi>{' · '}
            <DisclosureLocation path={linkedReference.path} fromLine={linkedReference.fromLine} toLine={linkedReference.toLine} />
          </p>
        </div>}
        {request.bibliographyAudit && <>
          <label className="evidence-check"><input type="checkbox" checked={allowBibliography}
            disabled={Boolean(pending)} onChange={(event) => setAllowBibliography(event.target.checked)} />
            {t('授权检查当前书目的未用条目', 'Grant a review of unused bibliography entries')}</label>
          {allowBibliography && <p className="muted">{request.bibliographyAudit.files.join(' · ')}</p>}
        </>}
        {request.batch && <fieldset className="evidence-source-fields" disabled={Boolean(pending)}>
          <legend>{t('从当前 PDF 读取更多页', 'Pages in the current PDF')}</legend>
          <label className="evidence-check"><input type="checkbox" checked={includePages}
            onChange={(event) => setIncludePages(event.target.checked)} />
            {t('授权此 PDF 的页码范围', 'Grant a page range in this PDF')}</label>
          {includePages && <div className="evidence-fields">
            <label>{t('起始物理页', 'First physical page')}
              <input value={pageFrom} required min="1" max={request.batch.total} type="number" onChange={(event) => setPageFrom(event.target.value)} /></label>
            <label>{t('结束物理页', 'Last physical page')}
              <input value={pageTo} required min="1" max={request.batch.total} type="number" onChange={(event) => setPageTo(event.target.value)} /></label>
          </div>}
        </fieldset>}
        {!structured && <ReviewSources sources={sources} pending={pending} stage={stage} update={updateSource} remove={removeSource}
          allowPdf={Boolean(request.openAssistantPdfSource)} />}
        {!record.question && <p className="muted">{t('填写问题并读取选区后连接。', 'Enter a question and read the selection before connecting.')}</p>}
        <Button type="submit" variant="primary" disabled={!record.question || Boolean(pending) || request.current?.() === false}>
          {t('授权并连接', 'Grant access and connect')}</Button>
        {pending && <><Loader>{pending}</Loader><Button onClick={stopOperation}>{t('停止', 'Stop')}</Button></>}
      </form> : <ReviewRunControls key={session.runId} session={session} statusRef={statusRef} changing={changingAccess}
        request={pendingCalls.find((call) => call.runId === session.runId)} log={runRecords[session.runId]} onPause={changeAccess}
        onQuestion={onQuestion} onAnotherQuestion={askAnother}
        reviewLinks={[
          { id: findingsId, label: t('发现', 'Findings'), action: t('查看发现', 'View findings'), count: findings.length,
            open: () => showReturned(findingsHeading.current, focusFindings) },
          ...(!structured || previewTypes.length > 0 ? [{ id: proposalsId, label: t('提案', 'Proposals'), action: t('查看提案', 'View proposals'), count: proposals.length,
            open: () => showReturned(proposalsHeading.current, focusProposals) }] : []),
        ]}
        onInstruction={(text) => active.current?.addInstruction(text)}
        onCopy={async (text) => {
          try { return await clipboard.copy(text); }
          catch (failure) { setError(failure.message); return false; }
        }}
        onDisconnect={disconnect} />}
      {errorText && <p role="alert" className="error-text">{errorText}</p>}
      {pageGrant && <PageCoverage grant={pageGrant} reads={pageReads.current} wholeDocument={batchRequested} active={Boolean(session)}
        prepareNext={batchRequested && session && !pending && request.current?.() !== false ? prepareNextPages : undefined} />}
      {findings.length > 0 && <section className="evidence-answers" id={findingsId} aria-label={t('助手发现', 'Assistant findings')}>
        <div className="evidence-answers-heading">
          <h3 tabIndex="-1" ref={findingsHeading}>{t('助手发现', 'Assistant findings')}</h3>
          <span aria-live="polite">{issuesOnly ?
            t('显示 {count} / {total} 项', 'Showing {count} of {total}', { count: visibleFindings.length, total: findings.length }) :
            t('{count} 项', '{count} findings', { count: findings.length }, '{count} finding')}</span>
        </div>
        {findings.some(concerns) && <label className="evidence-check"><input type="checkbox" checked={issuesOnly}
          onChange={(event) => setIssuesOnly(event.target.checked)} />{t('只看待核对的发现', 'Only show findings to review')}</label>}
        {currentFindings.map(answerCard)}
        {runs.filter(({ question }) => question !== latestQuestion).reverse().map(({ runId, question }) => {
          const earlier = visibleFindings.filter((finding) => finding.runId === runId);
          return earlier.length > 0 && <details className="evidence-change evidence-earlier-question" key={runId}>
            <summary><small>{t('先前的问题', 'Earlier question')}</small>{question}</summary>
            <div>{earlier.map(answerCard)}</div>
          </details>;
        })}
      </section>}
      {proposals.length > 0 && <section className="evidence-proposals" id={proposalsId} aria-label={t('提案', 'Proposals')}>
        <h3 tabIndex="-1" ref={proposalsHeading}>{t('提案', 'Proposals')}</h3>
        {proposals.map((proposal) => <ProposalCard key={reviewItemKey(proposal)} proposal={proposal}
          state={proposalState(proposal)} busy={Boolean(opening)} open={openProposal} />)}
      </section>}
      {shares.length > 0 && <ReviewDisclosures entries={shares} />}
      {(shares.length > 0 || findings.length > 0 || proposals.length > 0 || Object.values(runRecords).some((run) =>
        run.progress?.length || run.instructions?.length || run.pageReads)) && <Button icon={Download} onClick={download}>
        {t('下载助手核对记录', 'Download assistant review')}</Button>}
    </>}
  </section>;
}

const reviewItemKey = ({ runId, author, id }) => runId + ':' + author.id + ':' + id;

function PageCoverage({ grant, reads, wholeDocument, active, prepareNext }) {
  const { t } = useLanguage();
  const { from, to, total, revision } = grant;
  const granted = to - from + 1;
  const prefix = revision + ':';
  const present = [...reads].flatMap(([key, value]) => key.startsWith(prefix) ?
    [{ page: Number(key.slice(prefix.length)), value }] : []);
  const scoped = present.filter(({ page }) => page >= from && page <= to);
  const coverage = wholeDocument ? present : scoped;
  const issues = coverage.filter(({ value }) => value !== 'direct').sort((a, b) => a.page - b.page);
  const nextFrom = to + 1;
  const nextTo = Math.min(total, to + assistantPageLimit);
  return <section className="evidence-coverage" aria-label={t('助手读取进度', 'Assistant page coverage')}>
    <p role="status">{t('已读取 {count} / {total} 个授权页面', 'Read {count} of {total} granted pages', { count: scoped.length, total: granted })}</p>
    <progress value={scoped.length} max={granted} aria-label={t('助手读取进度', 'Assistant page coverage')} />
    {granted !== total && <small>{active ? t('本次授权第 {first}–{last} 页', 'Granted pages {first}–{last}', { first: from, last: to }) :
      t('上次授权第 {first}–{last} 页', 'Previous grant covered pages {first}–{last}', { first: from, last: to })}</small>}
    {wholeDocument && granted !== total && <p>{t('文档累计读取 {count} / {total} 页', 'Document coverage {count} of {total} pages', { count: coverage.length, total })}</p>}
    {issues.length > 0 && <details className="evidence-change">
      <summary>{t('{count} 个页面待核对', '{count} pages need review', { count: issues.length }, '{count} page needs review')}</summary>
      <ul>{issues.map(({ page, value }) => <li key={page}>{t('第 {page} 页', 'Page {page}', { page })} · {statusText(value, t)}</li>)}</ul>
    </details>}
    {prepareNext && scoped.length === granted && nextFrom <= nextTo && <Button
      onClick={() => prepareNext(nextFrom, nextTo)}>{t('准备第 {first}–{last} 页的授权', 'Prepare pages {first}–{last}', { first: nextFrom, last: nextTo })}</Button>}
  </section>;
}

function ProposalCard({ proposal, state, busy, open }) {
  const { t } = useLanguage();
  const [trigger, restore] = useFocusRequest();
  const { before, after, reviewer, objectId, formatting, bibliographyEntries, format, pointer, line } = proposal.preview.summary;
  const { status, approvedBy } = useSyncExternalStore(proposal.decision.subscribe, proposal.decision.snapshot);
  const pending = status === 'awaiting-user';
  const labels = {
    current: t('待核对的提案', 'Proposal awaiting review'),
    recheck: t('需要按当前稿复核的提案', 'Proposal needs a fresh source review'),
    stale: t('较早版本的提案', 'Proposal for an earlier version'),
    applying: t('正在应用提案', 'Applying proposal'),
    applied: t('已应用到工作副本', 'Applied to the working copy'),
    withdrawn: t('已由助手撤回', 'Withdrawn by assistant'),
    declined: t('已由审阅者拒绝', 'Declined by reader'),
  };
  const label = labels[pending ? state : status];
  return <article aria-label={label} className="evidence-excerpt">
    <strong ref={pending ? undefined : trigger} tabIndex={pending ? undefined : -1} role={pending ? undefined : 'status'}>{label}</strong>
    <small>{t('提案来自 ', 'Proposed by ')}{reviewer ?? proposal.author.client}</small>
    {approvedBy && <small>{t('采纳者 ', 'Approved by ')}{approvedBy}</small>}
    {objectId && <code>{objectId}</code>}
    {format === 'structured' ? <>
      <bdi>{line !== undefined && <>{t('原文第 {line} 行', 'Source line {line}', { line: number(line) })} · </>}
        {pointer ? <code dir="ltr">{JSON.stringify(pointer)}</code> : t('根值', 'Root value')}</bdi>
      <pre className="evidence-tex-source" dir="auto">{JSON.stringify(before)} → {JSON.stringify(after)}</pre>
    </> : formatting ? <>
      <p>{before}</p>
      <p className="muted">{formatting.before.font} · {number(formatting.before.size)} pt → {formatting.after.font} · {number(formatting.after.size)} pt</p>
    </> : bibliographyEntries?.length > 1 ? <details className="evidence-bibliography-proposal" onToggle={({ currentTarget }) => {
      if (currentTarget.open) currentTarget.querySelector('li')?.scrollIntoView({ block: 'nearest' });
    }}>
      <summary>{t('{count} 条书目条目', '{count} bibliography entries', { count: bibliographyEntries.length })}</summary>
      <ul className="evidence-bibliography-entries">{bibliographyEntries.map(({ path, key, line }) =>
        <li key={JSON.stringify([path, key])}><strong>{key}</strong>
          <small>{path} · {t('第 {line} 行', 'line {line}', { line: number(line) })}</small></li>)}</ul>
    </details> : <p>{before} → {after}</p>}
    {pending && state === 'recheck' && <p className="muted">
      {t('当前稿已有改动。请重新试编译后确认。', 'The source has changed. Review the current draft and trial-compile before confirming.')}</p>}
    {pending && <div className="evidence-actions">
      <Button ref={trigger} disabled={busy} aria-disabled={state === 'stale' || undefined}
        onClick={() => open(proposal, restore)}>{t('打开原生预览', 'Open native preview')}</Button>
      <Button onClick={() => { if (proposal.decision.decline()) restore(); }}>
        {t('拒绝提案', 'Decline proposal')}</Button>
    </div>}
  </article>;
}
