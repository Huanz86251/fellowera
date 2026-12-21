import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Crosshair, MessageSquareText, Minus, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, Segmented, scrollItemIntoView, useFocusRequest } from '../shared/ui.jsx';
import { BatchReview } from './BatchReview.jsx';
import { CitationReview } from './CitationReview.jsx';
import { ConnectedReview } from './ConnectedReview.jsx';
import { EvidenceFindings } from './EvidenceFindings.jsx';
import { createPublicationDraft } from './publication-draft.js';
import { WorkbookCalculation } from './WorkbookCalculation.jsx';
import { WorksheetExcerpt, WorksheetOriginal } from './WorksheetEvidence.jsx';
import { worksheetLocation } from './worksheet-scope.js';
import { readEvidenceTable } from './workbooks.js';
import './evidence.css';

function SelectionReview({ request, signal, open, openCalculation, field, focusQuestion, batchRequested }) {
  const { t, formatNumber } = useLanguage();
  const questionId = useId();
  const [question, setQuestion] = useState(request.initialQuestion ?? '');
  const [record, setRecord] = useState(null);
  const [pairedRecord, setPairedRecord] = useState(null);
  const [questionLocked, setQuestionLocked] = useState(false);
  const [recognition, setRecognition] = useState(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [localPublication] = useState(createPublicationDraft);
  const draft = request.publicationDraft ?? localPublication;
  const attach = request.attachPublication ?? draft.attach;
  const publicationNotes = useSyncExternalStore(draft.subscribe, draft.snapshot);
  const [cellButton, focusCellButton] = useFocusRequest();
  const [areaButton, focusAreaButton] = useFocusRequest();
  const [readResult, focusReadResult] = useFocusRequest();
  const questionDetails = useRef(null);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    const result = readResult.current;
    const pane = result?.closest('.evidence-dock-body');
    if (pane && document.activeElement === result) scrollItemIntoView(pane, result);
  }, [record, readResult]);
  const sheet = request.workbook?.info.sheets[request.workbook.info.index]?.name;
  const page = request.pdfPage && { page: formatNumber(request.pdfPage) };
  const pdfLabel = page ? request.pdfArea ?
    t('PDF 第 {page} 页 · 框选区域', 'PDF page {page} · selected area', page) :
    t('PDF 第 {page} 页', 'PDF page {page}', page) : null;
  const name = request.workbook ? sheet + '!' + request.range : pdfLabel ?? request.label;
  const target = record && (request.workbook ? worksheetLocation(record.source) :
    record.source.target ?? record.source.source?.target ?? record.source.result?.proof?.target);
  const pdfSource = record && (record.source.result ?? record.source);
  const scan = target?.region && target.ref && target.rectangles?.length && recognition?.text?.trim() && !pdfSource?.source?.layered;
  const publication = target?.kind === 'pdf' && pdfSource?.file ? pdfSource : null;
  const manuscriptNotes = request.kind === 'latex'
    ? publicationNotes.filter((note) => note.manuscript?.main === request.manuscriptMain)
    : publicationNotes;
  const notes = [
    ...(publication?.archive?.records ?? []).map(({ location, ...note }) => ({ ...note, inherited: true,
      target: { ...target, ...location } })),
    ...(request.kind === 'latex' ? (record?.source.carriedNotes ?? []).flatMap(({ location, ...note }) =>
      note.origin && manuscriptNotes.some(({ id }) => id === note.id) ? [{ ...note, target: { ...target, ...location } }] : []) : []),
    ...manuscriptNotes.filter((note) => !note.manuscript?.imported && note.target.revision === target?.revision),
  ];
  const showDelivery = publication && (target.quote || scan || notes.length ||
    publication.carriedNotes?.some(({ location }) => location.ocr));

  const prompt = question.trim();

  async function review(event) {
    event.preventDefault();
    const requestAssistant = event.nativeEvent.submitter?.value === 'assistant';
    if (questionLocked || active.current || (requestAssistant && !prompt)) return;
    const scrollBody = event.currentTarget.closest('.evidence-dock-body');
    const startScroll = scrollBody?.scrollTop;
    const startFocus = document.activeElement;
    const operation = new AbortController();
    active.current = operation;
    const running = AbortSignal.any([signal, operation.signal]);
    setWorking(true);
    setError('');
    try {
      const source = request.workbook ? await readEvidenceTable(request.workbook, request.range, running, { header: false }) :
        await request.read(running);
      running.throwIfAborted();
      setRecord({ question: prompt, source, requestAssistant });
      if (!requestAssistant && scrollBody && !scrollBody.closest('[hidden]') && scrollBody.scrollTop === startScroll &&
          (document.activeElement === startFocus || document.activeElement === document.body)) focusReadResult();
    } catch (failure) {
      if (!running.aborted) setError(failure.message);
    } finally {
      if (active.current === operation) {
        active.current = null;
        if (!signal.aborted) setWorking(false);
      }
    }
  }

  function showQuestion() {
    const details = questionDetails.current;
    if (!details) return;
    details.open = true;
    details.scrollIntoView({ block: 'start' });
    details.querySelector('summary')?.focus({ preventScroll: true });
  }

  function askAnother() {
    setPairedRecord(null);
    setQuestion('');
    focusQuestion();
  }

  const questionFields = <div className="evidence-question-fields">
    <div className="evidence-target"><strong>{name}</strong>
      <span dir="auto">{request.workbook?.info.name ?? request.name}</span>
      {request.quote && !record && <blockquote dir="auto">{request.quote}</blockquote>}
    </div>
    {request.selectArea && !record && !working && <div className="evidence-actions">
      <Button ref={areaButton} icon={Crosshair} onClick={() => request.selectArea(question, focusAreaButton)}>
        {t('框选 PDF 页区', 'Select a PDF page area')}
      </Button>
    </div>}
    <form onSubmit={review}>
      <div className="evidence-question-input">
        <label htmlFor={questionId}>{t('你想核对什么？', 'What would you like to check?')}</label>
        {!questionLocked && <small id={questionId + '-example'}>
          {t('例如，这个数量的出处是什么？', 'For example, where does this quantity come from?')}
        </small>}
        <textarea id={questionId} ref={field} rows={3} maxLength={4000} dir="auto"
          aria-describedby={questionLocked ? undefined : questionId + '-example'}
          value={questionLocked ? record.question : question} readOnly={questionLocked}
          onChange={(event) => setQuestion(event.target.value)} />
      </div>
      {!questionLocked && <div className="evidence-actions">
        <Button type="submit" value="assistant" icon={MessageSquareText} variant="primary" disabled={!prompt || working}>
          {t('交给本机助手', 'Ask a local assistant')}
        </Button>
        <Button type="submit" value="read" disabled={working}>{t('读取选区', 'Read selection')}</Button>
        {working && <Button onClick={() => active.current?.abort()}>{t('停止', 'Stop')}</Button>}
      </div>}
    </form>
    {working && <Loader>{t('正在读取原始内容…', 'Reading original content…')}</Loader>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    {record && <section className="evidence-selection-result" ref={readResult} tabIndex={-1}
      aria-label={request.workbook ? t('直接摘录', 'Direct excerpt') : t('核对结果', 'Review results')}>
      {request.workbook && <h3>{t('直接摘录', 'Direct excerpt')}</h3>}
      {record.question && <p className="muted">{record.question}</p>}
      {request.workbook ? <WorksheetExcerpt snapshot={record.source} open={open} /> : request.render?.(record.source, setRecognition)}
      {request.previewCell && <Button ref={cellButton} onClick={async () => {
        setError('');
        try { await request.previewCell(record.source, focusCellButton); }
        catch (failure) { if (!signal.aborted) setError(failure.message); }
      }}>{t('核对并修改单元格', 'Review cell change')}</Button>}
    </section>}
    {target && <details className="evidence-change">
      <summary>{t('来源版本', 'Source version')}</summary>
      <code>{target.revision}</code>
    </details>}
  </div>;
  const compact = record && pairedRecord === record;
  return <div className="evidence-selection">
    {compact ? <details ref={questionDetails} className="evidence-current-question">
      <summary>
        <MessageSquareText size={16} aria-hidden="true" />
        <span><small>{name}</small><strong>{record.question}</strong></span>
      </summary>
      {questionFields}
    </details> : questionFields}
    {target && <>
      {showDelivery && <CitationReview request={request} source={publication} target={target}
        citations={(pdfSource.source ?? pdfSource.proof).citations} notes={notes} attach={attach} draft={draft}
        remove={request.removePublication ?? draft.remove} signal={signal} />}
      {request.current?.() === false && <p className="evidence-issue" role="status">{t('文件版本已改变。请重新定位选区以再次核对。',
        'The file version changed. Locate the selection again to review it.')}</p>}
      <ConnectedReview request={request} record={record} target={target} recognition={recognition} signal={signal}
        openWorksheet={open} openCalculation={openCalculation} batchRequested={batchRequested}
        includePdfNote={publication ? attach : undefined} pdfNotes={notes} draft={draft} includeScan={Boolean(scan)}
        onConnected={() => setPairedRecord(record)} onLinkChange={setQuestionLocked}
        onQuestion={showQuestion} onAnotherQuestion={askAnother} />
      <EvidenceFindings selection={{ target }} />
    </>}
  </div>;
}

export function EvidenceWorkbench({ request, workbook, signal, dismiss, focusOrigin, active = true, dockSide = 'right' }) {
  const { t, direction } = useLanguage();
  const [section, setSection] = useState(request.whole ? 'batch' : 'selection');
  const [minimized, setMinimized] = useState(false);
  const [original, setOriginal] = useState(null);
  const [shared, setShared] = useState(null);
  const [batchKey, requestBatch] = useState(null);
  const batchRequested = batchKey === request.id;
  const [top, setTop] = useState(0);
  const [field, focusQuestion] = useFocusRequest();
  const [titleRef, focusTitle] = useFocusRequest();
  const [returnButton, focusReturnButton] = useFocusRequest();
  const title = useId();
  const label = t('证据核对', 'Evidence review');
  const structured = request.kind === 'structured';
  const tabs = [
    { id: 'selection', label: t('选区', 'Selection') },
    ...(!structured ? [{ id: 'calculation', label: t('跨表复算', 'Compare workbooks') }] : []),
    ...(request.batch ? [{ id: 'batch', label: t('全文检查', 'Whole document') }] : []),
  ];
  useLayoutEffect(() => {
    setSection(request.whole ? 'batch' : 'selection');
    setMinimized(false);
    const origin = focusOrigin?.current;
    const focused = document.activeElement;
    if (origin?.request === request && focused && focused !== document.body && focused !== origin.element) return;
    if (request.keyboard && !request.whole) focusQuestion();
    else focusTitle();
  }, [request, focusOrigin, focusQuestion, focusTitle]);
  useLayoutEffect(() => {
    const boundary = request.boundary?.current;
    if (!active || !boundary) return;
    const reader = structured ? boundary.closest('.reader-shell') : null;
    const measure = () => {
      if (boundary.isConnected) setTop(Math.ceil(boundary.getBoundingClientRect().bottom + 8));
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(boundary);
    window.addEventListener('resize', measure);
    reader?.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      reader?.removeEventListener('scroll', measure);
    };
  }, [request.boundary, active, structured]);
  const selectionKey = request.workbook ?
    [request.workbook.documentId, request.workbook.info.index, request.workbook.info.dataRevision, request.range].join(':') : request.id;

  function openOriginal(snapshot, location, restore) {
    setOriginal({ snapshot, location, restore });
  }
  return <>
    {active && minimized && <div className="evidence-return" dir={direction} data-side={dockSide}>
      <Button ref={returnButton} icon={MessageSquareText} onClick={() => { setMinimized(false); focusTitle(); }}>
        {t('返回证据核对', 'Return to evidence review')}
      </Button>
    </div>}
    <aside className="evidence-dock" dir={direction} data-side={dockSide} data-structured={structured || undefined}
      aria-labelledby={title} hidden={!active || minimized} style={{ '--evidence-top': top + 'px' }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.target.closest('dialog[open]')) { event.stopPropagation(); dismiss(); }
      }}>
      <header className="evidence-dock-header">
        <h2 id={title} tabIndex="-1" ref={titleRef}>{label}</h2>
        <div>
          <IconButton icon={Minus} label={t('收起证据核对', 'Minimize evidence review')} onClick={() => {
            setMinimized(true);
            focusReturnButton();
          }} />
          <IconButton icon={X} label={t('关闭证据核对', 'Close evidence review')} onClick={dismiss} />
        </div>
      </header>
      {tabs.length > 1 && <div className="evidence-tabs"><Segmented items={tabs} value={section} onChange={setSection} label={label} /></div>}
      <div key={'selection:' + selectionKey} className="evidence-dock-body" hidden={section !== 'selection'}>
        <SelectionReview request={request} signal={signal} batchRequested={batchRequested}
          openCalculation={(calculation) => { setShared(calculation); setSection('calculation'); }}
          open={openOriginal} field={field} focusQuestion={focusQuestion} />
      </div>
      {!structured && <div className="evidence-dock-body" hidden={section !== 'calculation'}>
        <WorkbookCalculation workbook={workbook} initialRange={request.workbook ? request.range : undefined} signal={signal}
          manuscript={request.manuscript} shared={shared} clearShared={() => setShared(null)}
          open={openOriginal} />
      </div>}
      {request.batch && <div key={'batch:' + request.id} className="evidence-dock-body" hidden={section !== 'batch'}>
        <BatchReview adapter={request.batch} signal={signal} askAssistant={() => {
          requestBatch(request.id);
          setSection('selection');
          focusQuestion();
        }} />
      </div>}
      {original && <WorksheetOriginal {...original} live={workbook} signal={signal} dismiss={() => {
        setOriginal(null);
        original.restore();
      }} />}
    </aside>
  </>;
}
