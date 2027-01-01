import { calculate, calculationOperations, validateCalculationPlan } from './calculation.js';
import { webEvidenceUrl } from './web-evidence.js';
import { inspectWorksheetScope, worksheetContent, worksheetMeasures } from './worksheet-scope.js';

const identifier = { type: 'string', minLength: 1, maxLength: 160 };
const validIdPattern = /^[\p{L}\p{N}+.:@_-]{1,160}$/u;
const formattedId = { ...identifier, pattern: validIdPattern.source };
const operationIdHelp = 'Use 1 to 160 letters, numbers, or characters from +.:@_-, for example Heading-check-1.';
const operationId = { ...formattedId, description: operationIdHelp + ' Reuse the same ID when retrying that operation.' };
const shortText = { type: 'string', minLength: 1, maxLength: 4000 };
const structuredString = { type: 'string', maxLength: 256,
  description: 'The literal replacement for the granted JSON or JSONL string. Preserve whitespace. An empty string is valid. Use up to 256 UTF-16 code units.' };
const instructionVersion = { type: 'integer', minimum: 0, description: 'Reader instruction version from read_evidence_brief. Required after the reader adds instructions.' };
const withdrawalVersionHelp = 'Read the latest instructions with read_evidence_brief. If the target has changed, use list_evidence_proposals in this review for the status and instructionVersion. Confirm the withdrawal with the reader if their latest intent is unclear.';
const record = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const argumentSchema = (properties, required) => record({ runId: identifier, ...properties }, ['runId', ...(required ?? Object.keys(properties))]);
const evidenceStatuses = ['direct', 'calculated', 'inferred', 'carried', 'insufficient', 'read-failed'];
const findingAnchors = ['quote', 'cell', 'page', 'cited-region', 'object'];
const reviewPhases = ['planning', 'checking', 'blocked', 'finished'];
const previewLimit = 6;
const proposalPageSize = 20;
export const proposalLifecycleTools = new Set(['list_evidence_proposals', 'withdraw_evidence_proposal']);
export const bibliographyProposalTypes = ['remove-unused-citation', 'remove-unused-citations'];
const bibliographyGrantHelp = 'Use list_workspace_actions to check whether this selection supports a bibliography audit. ' +
  'If supported, the reader can select "Grant a review of unused bibliography entries" before connecting to a new review.';
const bibliographyBatchLimit = 32;
const pdfSearchPages = 12;
const pdfSearchCandidates = 24;
const pdfQuoteLimit = 500;
const pdfPageNumber = { type: 'integer', minimum: 1 };
const pdfMatchOffset = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const planId = { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]{0,47}$' };
const column = { type: 'string', pattern: '^[a-zA-Z]{1,3}$', description: 'Physical worksheet column, for example B.' };
const worksheetRange = { type: 'string', minLength: 1, maxLength: 28,
  description: 'Optional physical A1 subrange, such as F38 or D37:F40, inside the authorized worksheet range.' };
const flag = { type: 'boolean' };
const list = (items, minItems, maxItems) => ({ type: 'array', items, minItems, maxItems });
const drawingCoordinate = { type: 'number', description: 'Absolute canvas coordinate in canvas-px from the selected contour read. Y increases downwards.' };
const contourKinds = ['points', 'segments'];
const style = record({
  family: { type: 'string', enum: ['', 'serif', 'sans', 'mono'] },
  weight: { type: 'string', enum: ['', 'normal', 'bold'] },
  shape: { type: 'string', enum: ['', 'upright', 'italic'] },
  size: { anyOf: [{ type: 'number', minimum: 6, maximum: 48 }, { type: 'string', enum: [''] }] },
}, []);
style.minProperties = 1;
const bibliographyEntry = { path: { type: 'string', minLength: 1, maxLength: 512 }, key: identifier };
export const evidenceChangeSchemas = {
  'replace-text': record({ type: { type: 'string', enum: ['replace-text'] }, text: { ...shortText,
    description: 'Use the exact visible text for prose and cells. Write a percentage as 13.2% without TeX escaping. ' +
      'FellowEra escapes printed text in LaTeX. For a mapped LaTeX formula, keep its LaTeX math delimiters or equation environment.' } }),
  'replace-string': record({ type: { type: 'string', enum: ['replace-string'] }, value: structuredString }),
  'format-text': record({ type: { type: 'string', enum: ['format-text'] }, style }),
  'rename-drawing-label': record({ type: { type: 'string', enum: ['rename-drawing-label'] }, objectId: formattedId, text: shortText }),
  'move-drawing-point': record({ type: { type: 'string', enum: ['move-drawing-point'] }, objectId: formattedId,
    pointId: { ...formattedId, description: 'Exact anchor or handle ID from the selected contour points.' }, x: drawingCoordinate, y: drawingCoordinate }),
  'convert-drawing-segment': record({ type: { type: 'string', enum: ['convert-drawing-segment'] }, objectId: formattedId,
    segmentId: { ...formattedId, description: 'Exact segment ID from the selected contour segments.' },
    kind: { type: 'string', enum: ['line', 'cubic'], description: 'Use line to flatten a cubic. Use cubic for a line or closing edge.' } }),
  'remove-unused-citation': record({ type: { type: 'string', enum: ['remove-unused-citation'] }, ...bibliographyEntry }),
  'remove-unused-citations': record({ type: { type: 'string', enum: ['remove-unused-citations'] },
    entries: { ...list(record(bibliographyEntry), 2, bibliographyBatchLimit), uniqueItems: true,
      description: 'Exact bibliography path and key pairs from the current audit. Preview all entries in one native trial and submit them as one proposal.' } }),
};
const calculationSchema = record({
  version: { type: 'integer', enum: [1] },
  sources: list(record({ id: planId, keys: { ...list(column, 0, 4), description: 'Use one to four physical match columns in matched sources. Use [] for a source that only supplies range counts.' }, acceptCached: flag,
    filters: list(record({ column, equals: { type: 'string', maxLength: 1000 } }), 0, 12) }, ['id', 'keys']), 1, 8),
  inputs: list(record({ id: planId, source: planId, column,
    measure: { type: 'string', enum: worksheetMeasures, description: 'An exact count over the whole authorized worksheet range. Use measure or column. dataRows excludes the declared header and includes blank rows.' },
    unit: { type: 'string', maxLength: 40 }, unitColumn: column,
    acceptCached: flag, allowTextNumbers: flag }, ['id', 'source']), 1, 32),
  steps: list(record({ id: planId, op: { type: 'string', enum: calculationOperations },
    args: { ...list(planId, 1, 16), description: 'Input or earlier step IDs. Supply exactly two for add, subtract, multiply or divide.' } }), 0, 24),
  output: { ...planId, description: 'ID of the input or step to report.' },
  display: record({ kind: { type: 'string', enum: ['number', 'percent'] }, places: { type: 'integer', minimum: 0, maximum: 12 } }),
}, ['version', 'sources', 'inputs', 'steps', 'output']);

export const evidenceTools = [
  { name: 'read_evidence_brief', description: 'Read the question, pinned target identity and current reader instructions without reading source contents. Check the instruction version before publishing progress, findings or proposed changes.',
    inputSchema: argumentSchema({}), annotations: { readOnlyHint: true } },
  { name: 'report_evidence_progress', description: 'Show a short assistant progress note as the review proceeds. Use the current instruction version. Submit findings individually when ready.',
    inputSchema: argumentSchema({
      operationId, targetId: identifier, revision: identifier, instructionVersion,
      phase: { type: 'string', enum: reviewPhases },
      message: { type: 'string', minLength: 1, maxLength: 320 },
    }, ['operationId', 'targetId', 'revision', 'phase', 'message']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'read_evidence_selection', description: 'Read the user-approved question, versioned selection and bounded text, cells or drawing objects. For a structured selection, read one selected JSON or JSONL string with its exact JSON Pointer and, for JSONL, its one-based physical line. A range narrows worksheet cells. PDF bibliography entries and candidates describe destinations in the manuscript. A numbered group can include printedNumber for the linked keys and unconfirmedNumbers for digits without a verified location. A verified LaTeX citation selection can include its scoped read-only TeX command. An explicit linked-reference grant can add one local BibTeX entry in linkedReference. Inspect a separately granted source to verify the cited work’s wording. A drawing can be read by selected objectId or offset. With an exact objectId, request contour points or segments and use its nextOffset. With a separate LaTeX index grant, the content includes the verified printedIndex row and candidate TeX positions.',
    inputSchema: argumentSchema({ range: worksheetRange, objectId: identifier, offset: { type: 'integer', minimum: 0 },
      contour: { type: 'string', enum: contourKinds, description: 'Read native contour geometry on one granted drawing object.' } }, []),
    annotations: { readOnlyHint: true } },
  { name: 'list_workspace_actions', description: 'Discover documented workspace features and the native operations available for this authorized selection. Use query to search and offset for the next page. Only actions with an MCP tool and current permission can run through this review.',
    inputSchema: argumentSchema({
      format: { type: 'string', enum: ['current', 'all', 'pdf', 'latex', 'workbook', 'diagram', 'structured', 'workspace'] },
      query: { type: 'string', maxLength: 120 },
      offset: { type: 'integer', minimum: 0 },
    }, []), annotations: { readOnlyHint: true } },
  { name: 'read_manuscript_evidence', description: 'List earlier evidence confirmed on the current selection in a FellowEra PDF or LaTeX manuscript, or read one record by noteId. When an entry has an origin, evidence.citation.page describes the recorded bibliography page. Get the current bibliography from read_evidence_selection. Requires a separate grant. Cite its evidenceId using finding status carried. Use direct after a separate read of the actual source.',
    inputSchema: argumentSchema({ noteId: identifier, offset: { type: 'integer', minimum: 0 } }, []),
    annotations: { readOnlyHint: true } },
  { name: 'list_bibliography_cleanup_candidates', description: 'List candidate unused entries in the explicitly granted current LaTeX bibliography. Use an exact path and key for remove-unused-citation or several exact pairs for remove-unused-citations. Both require a native trial and author confirmation.',
    inputSchema: argumentSchema({ offset: { type: 'integer', minimum: 0 } }, []),
    annotations: { readOnlyHint: true } },
  { name: 'list_evidence_sources', description: 'List granted source and scope IDs for this review, without reading their contents. PDF scopes report the physical page. Use read_evidence_source with the source and scope IDs, or search_evidence_pdf when the scope is marked searchable.',
    inputSchema: argumentSchema({}),
    outputSchema: record({
      runId: identifier,
      sources: { type: 'array', items: record({
        id: { ...identifier, description: 'Use as sourceId when reading or searching this source.' },
        kind: { type: 'string', enum: ['pdf', 'workbook', 'web'] },
        label: { type: 'string' },
        documentId: { type: 'string' },
        revision: { type: 'string' },
        scopes: { type: 'array', minItems: 1, items: record({
          id: { ...identifier, description: 'Use as scopeId when reading this granted range.' },
          label: { type: 'string' },
          page: { ...pdfPageNumber, description: 'One-based physical page for a PDF scope.' },
          searchable: { type: 'boolean', enum: [true], description: 'Present when PDF passage search is available for this scope.' },
          readStatus: { type: 'string', description: 'Latest full-page read status when the current PDF tracks coverage.' },
        }, ['id', 'label']) },
      }) },
    }), annotations: { readOnlyHint: true } },
  { name: 'search_evidence_pdf', description: 'Locate literal passage candidates in an attached PDF across up to 12 already granted physical pages at a time. Results show page issues, total matches on inspected pages and up to 24 candidates with nearby text. For the same sourceId and quote, pass nextWithinPage’s fromPage and matchOffset when present. Otherwise pass nextPage as fromPage to continue. Read a chosen passageId with read_evidence_source before citing it.',
    inputSchema: argumentSchema({
      sourceId: identifier,
      quote: { ...shortText, maxLength: pdfQuoteLimit, description: 'Literal text from the source. Spaces and printed line breaks can match.' },
      fromPage: { ...pdfPageNumber, description: 'Granted physical page to start from. Use nextWithinPage.fromPage with its matchOffset, or nextPage alone.' },
      matchOffset: { ...pdfMatchOffset,
        description: 'Zero-based match index on fromPage only. Copy the returned position for the same sourceId and quote.' },
    }, ['sourceId', 'quote']),
    outputSchema: record({
      sourceId: { type: 'string' },
      revision: { type: 'string' },
      inspected: list(record({ page: pdfPageNumber, status: { type: 'string' }, matches: pdfMatchOffset }), 1, pdfSearchPages),
      found: { ...pdfMatchOffset, description: 'Total matches on the inspected pages, including candidates outside this result page.' },
      truncated: { type: 'boolean' },
      nextWithinPage: { anyOf: [record({ fromPage: pdfPageNumber, matchOffset: pdfMatchOffset }), { type: 'null' }],
        description: 'Use both values for the same source and quote before moving to nextPage.' },
      candidates: list(record({
        passageId: { type: 'string' },
        scopeId: { type: 'string' },
        page: pdfPageNumber,
        quote: { type: 'string' },
        context: record({ before: { type: 'string' }, after: { type: 'string' } }, []),
      }, ['passageId', 'scopeId', 'page', 'quote']), 0, pdfSearchCandidates),
      nextPage: { anyOf: [pdfPageNumber, { type: 'null' }], description: 'First granted page after the inspected pages.' },
    }),
    annotations: { readOnlyHint: true } },
  { name: 'read_evidence_source', description: 'Read an authorized source range, a worksheet subrange or a PDF passage. Use the sourceId and scopeId returned by list_evidence_sources. If the list is empty, use read_evidence_selection for the current selection. On a granted PDF page, use a unique literal quote or one passageId from search_evidence_pdf with its returned scopeId. Cite the returned evidenceId.',
    inputSchema: argumentSchema({ sourceId: identifier, scopeId: identifier, range: worksheetRange,
      quote: { ...shortText, description: 'Exact selectable wording on the granted PDF page. Add context if it occurs more than once.' },
      passageId: { ...identifier, description: 'An exact candidate from a search in this review. Use it by itself with sourceId and scopeId.' },
    }, ['sourceId', 'scopeId']),
    annotations: { readOnlyHint: true } },
  { name: 'inspect_evidence_range', description: 'Measure worksheet rows and columns without sharing cell values. Counts are physical, with any declared header reported separately. Supply both sourceId and scopeId for an attached worksheet, or omit both for the current worksheet selection.',
    inputSchema: argumentSchema({ sourceId: identifier, scopeId: identifier, range: worksheetRange }, []), annotations: { readOnlyHint: true } },
  { name: 'calculate_evidence', description: 'Validate a deterministic worksheet plan and return the calculation and input locations for one exact match key. First add and grant a workbook with a worksheet range. Operands can read matched cells or measure that range. Use inspect_evidence_range to measure the current worksheet selection directly.',
    inputSchema: argumentSchema({
      plan: calculationSchema,
      bindings: { type: 'array', minItems: 1, maxItems: 8, items: record({ id: identifier, sourceId: identifier, scopeId: identifier }),
        description: 'Bind each plan source to the sourceId and scopeId of a granted worksheet from list_evidence_sources.' },
      key: { type: 'array', minItems: 1, maxItems: 4, items: shortText },
    }), annotations: { readOnlyHint: true } },
  { name: 'submit_evidence_finding', description: 'Attach a finding to the selection, an exact quote or cell within it, or a cited region or page in the current PDF. Cite IDs from actual reads or calculations.',
    inputSchema: argumentSchema({
      operationId, targetId: identifier, revision: identifier, instructionVersion, statement: shortText,
      status: { type: 'string', enum: evidenceStatuses, description: 'Use carried for evidence embedded by a prior reviewer. Direct requires the original material for the claim.' },
      evidenceIds: { type: 'array', maxItems: 16, items: identifier, description: 'Reads or calculations supporting the finding. The cited-region anchor can use its own verified location ID.' },
      candidate: record({ url: { type: 'string', maxLength: 2048 }, variant: { type: 'string', maxLength: 200 } }),
      anchor: record({ kind: { type: 'string', enum: findingAnchors },
        value: { ...shortText, description: 'Literal quote, physical cell, page number, or the evidence ID returned by an exact-region read on a granted page of the current manuscript PDF.' } }),
    }, ['operationId', 'targetId', 'revision', 'statement', 'status', 'evidenceIds']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'preview_evidence_change', description: 'Prepare a real working-copy or trial-compiled preview for the current target. Discover available operations with list_workspace_actions. ' +
      'Use replace-string for one granted JSON or JSONL string, including an empty string. Use printed characters in replace-text for prose and cells. Use format-text for styling and retain LaTeX delimiters for a mapped formula.',
    inputSchema: argumentSchema({
      operationId, targetId: identifier, revision: identifier, instructionVersion,
      change: { oneOf: Object.values(evidenceChangeSchemas) },
    }, ['operationId', 'targetId', 'revision', 'change']), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'submit_evidence_proposal', description: 'Send a prepared preview to the workspace review queue for the user’s decision.',
    inputSchema: argumentSchema({ operationId, targetId: identifier, revision: identifier, instructionVersion, previewId: identifier },
      ['operationId', 'targetId', 'revision', 'previewId']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'list_evidence_proposals', description: 'Read the decisions for proposals you submitted in this review. This read-only lookup requires proposal access in the same review. Status records the decision at the time it was made. Use offset for the next page.',
    inputSchema: argumentSchema({ offset: { type: 'integer', minimum: 0 } }, []),
    outputSchema: record({
      targetId: identifier, revision: identifier, instructionVersion,
      proposals: list(record({
        proposalId: identifier,
        changeType: { type: 'string', enum: Object.keys(evidenceChangeSchemas) },
        status: { type: 'string', enum: ['awaiting-user', 'applying', 'applied', 'declined', 'withdrawn'] },
        decidedAt: { type: 'string' },
        actor: { type: 'string', enum: ['reader', 'assistant'] },
        approvedBy: { type: 'string' },
      }, ['proposalId', 'changeType', 'status']), 0, proposalPageSize),
      nextOffset: { type: ['integer', 'null'], minimum: 0, description: 'Pass this as offset for the next page. Null marks the last page.' },
    }),
    annotations: { readOnlyHint: true } },
  { name: 'withdraw_evidence_proposal', description: 'Withdraw your pending proposal in this review by proposalId. Use the pinned target and latest instruction version. A proposal a reader is applying or has already decided cannot be withdrawn.',
    inputSchema: argumentSchema({ operationId, targetId: identifier, revision: identifier,
      instructionVersion: { ...instructionVersion, description: 'Required after the reader adds instructions. ' + withdrawalVersionHelp }, proposalId: identifier },
      ['operationId', 'targetId', 'revision', 'proposalId']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
];

class EvidenceToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function requireEvidence(condition, code, message) {
  if (!condition) throw new EvidenceToolError(code, message);
}

function validId(value) {
  return typeof value === 'string' && validIdPattern.test(value);
}

function encoded(value, limit = 65_536) {
  const text = JSON.stringify(value);
  requireEvidence(text && text.length <= limit, 'scope-limit', 'Choose a smaller authorized range or proposal.');
  return text;
}

function webCandidate(candidate) {
  if (!candidate || typeof candidate.url !== 'string' || candidate.url.length > 2048 || typeof candidate.variant !== 'string' ||
    candidate.variant.length > 200) return null;
  const url = webEvidenceUrl(candidate.url);
  return url ? { url, variant: candidate.variant } : null;
}

function validBibliographyEntry(entry) {
  return typeof entry?.path === 'string' && entry.path.length > 0 && entry.path.length <= 512 &&
    typeof entry.key === 'string' && /^[\p{L}\p{N}:._+/!@-]{1,160}$/u.test(entry.key);
}

function validChange(change) {
  if (change?.type === 'replace-text') {
    return typeof change.text === 'string' && change.text.trim() && change.text.length <= shortText.maxLength;
  }
  if (change?.type === 'replace-string') {
    return Object.keys(change).length === 2 && typeof change.value === 'string' && change.value.length <= structuredString.maxLength;
  }
  if (change?.type === 'rename-drawing-label') {
    return validId(change.objectId) && typeof change.text === 'string' && change.text.trim() && change.text.length <= shortText.maxLength;
  }
  if (change?.type === 'move-drawing-point') {
    return validId(change.objectId) && validId(change.pointId) && [change.x, change.y].every(Number.isFinite);
  }
  if (change?.type === 'convert-drawing-segment') {
    return validId(change.objectId) && validId(change.segmentId) && ['line', 'cubic'].includes(change.kind);
  }
  if (change?.type === 'remove-unused-citation') {
    return validBibliographyEntry(change);
  }
  if (change?.type === 'remove-unused-citations') {
    return Array.isArray(change.entries) && change.entries.length >= 2 && change.entries.length <= bibliographyBatchLimit &&
      change.entries.every(validBibliographyEntry) &&
      new Set(change.entries.map(({ path, key }) => JSON.stringify([path, key]))).size === change.entries.length;
  }
  if (change?.type !== 'format-text' || !change.style || Array.isArray(change.style)) return false;
  const entries = Object.entries(change.style);
  return entries.length > 0 && entries.every(([key, value]) => key === 'size' ?
    value === '' || Number.isFinite(value) && value >= 6 && value <= 48 :
    Object.hasOwn(style.properties, key) && style.properties[key].enum.includes(value));
}

function createProposalDecision(discardArtifact) {
  let state = { status: 'awaiting-user' };
  const listeners = new Set();
  const retraction = new AbortController();
  function update(value) {
    state = value;
    for (const listener of listeners) listener();
  }
  function decide(status, actor) {
    if (state.status !== 'awaiting-user') return false;
    discardArtifact();
    update({ status, decidedAt: new Date().toISOString(), actor });
    retraction.abort();
    return true;
  }
  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retracted: retraction.signal,
    decline: () => decide('declined', 'reader'),
    withdraw: () => decide('withdrawn', 'assistant'),
    begin() {
      if (state.status !== 'awaiting-user') return null;
      update({ status: 'applying' });
      let finished = false;
      return (applied, approvedBy) => {
        if (finished) return;
        finished = true;
        if (!applied) {
          update({ status: 'awaiting-user' });
          return;
        }
        discardArtifact();
        update({ status: 'applied', decidedAt: new Date().toISOString(), actor: 'reader',
          ...(approvedBy && { approvedBy }) });
      };
    },
  };
}

export function createEvidenceTools({ selection, sources, signal, current, disclose, receiveProgress, receiveFinding, locateFinding,
  workspaceActions, carriedNotes, bibliographyAudit, previewTypes = ['replace-text'], preparePreview, receiveProposal, makeId }) {
  const materials = new Map(sources.map((source) => [source.id, source]));
  const references = new Map();
  const pdfPassages = new Map();
  const previews = new Map();
  const operations = new Map();
  let preparing = 0;
  const proposalAccessMessage = previewTypes.length ?
    'This review has no proposal access. To allow proposals in a new review, the reader can select "Allow the assistant to prepare proposals" before connecting.' :
    'This review has no proposal access. Use list_workspace_actions to check which actions the current selection supports.';

  function active(connection, action, target, allowOlderTarget = false) {
    signal.throwIfAborted();
    connection.signal.throwIfAborted();
    requireEvidence(allowOlderTarget || current(selection), 'stale-target', 'Read the current selection and start a new review.');
    requireEvidence(connection.allows(action, target), 'out-of-scope',
      action === 'propose' ? proposalAccessMessage : 'Choose a range granted for this review.');
  }

  function sourceGrant({ id, kind, documentId, revision }, scopeId) {
    return { id, kind, documentId, revision, scopeId };
  }

  function sourceScope(connection, sourceId, scopeId) {
    const source = materials.get(sourceId);
    const scope = source?.scopes.find(({ id }) => id === scopeId);
    requireEvidence(scope, 'out-of-scope', 'Choose an authorized source and range.');
    const grant = sourceGrant(source, scopeId);
    active(connection, 'read', grant);
    return { grant, scope };
  }

  function allowedScopes(source, connection) {
    return source.scopes.filter(({ id }) => connection.allows('read', sourceGrant(source, id)));
  }

  async function searchPdf(input, connection, running) {
    const source = materials.get(input.sourceId);
    requireEvidence(source?.kind === 'pdf', 'out-of-scope', 'Choose a granted supporting PDF.');
    const query = typeof input.quote === 'string' && input.quote.trim();
    requireEvidence(query && query.length <= pdfQuoteLimit, 'invalid-quote', 'Enter a literal passage of up to ' + pdfQuoteLimit + ' characters.');
    const scopes = allowedScopes(source, connection).filter(({ search }) => search);
    const from = input.fromPage === undefined ? 0 : scopes.findIndex(({ page }) => page === input.fromPage);
    requireEvidence(scopes[from], 'out-of-scope', 'Start the search on a granted physical page of this source.');
    const { matchOffset = 0 } = input;
    requireEvidence(Number.isSafeInteger(matchOffset) && matchOffset >= 0 && (input.matchOffset === undefined || input.fromPage !== undefined),
      'invalid-offset', 'Use the returned fromPage and matchOffset for the same source and quote.');
    const batch = scopes.slice(from, from + pdfSearchPages);
    const passages = [];
    const inspected = [];
    let found = 0;
    let nextWithinPage = null;
    for (const scope of batch) {
      const grant = sourceGrant(source, scope.id);
      active(connection, 'read', grant);
      let result;
      try { result = await scope.search(query, running); }
      catch { result = { status: 'read-failed', matches: [] }; }
      active(connection, 'read', grant);
      const { status, matches } = result;
      found += matches.length;
      inspected.push({ page: scope.page, status, matches: matches.length });
      const firstPage = scope === batch[0];
      requireEvidence(!(firstPage && input.matchOffset !== undefined && status === 'read-failed'), 'read-failed',
        'The PDF page could not be read. Retry the same source and quote with the same fromPage and matchOffset.');
      const start = firstPage ? matchOffset : 0;
      requireEvidence(start === 0 || start < matches.length, 'invalid-offset',
        'Search this page again with the same source and quote, omitting matchOffset.');
      const end = Math.min(matches.length, start + (pdfSearchCandidates - passages.length));
      if (!nextWithinPage && end < matches.length) nextWithinPage = { fromPage: scope.page, matchOffset: end };
      passages.push(...matches.slice(start, end).map((position) =>
        ({ id: makeId(), reviewer: connection.author.id, grant, page: scope.page, position })));
    }
    active(connection, 'read', selection.target);
    for (const { id } of batch) active(connection, 'read', sourceGrant(source, id));
    requireEvidence(pdfPassages.size + passages.length <= 2048, 'scope-limit', 'Start another review to keep more passage candidates.');
    const result = disclosure('search_evidence_pdf', {
      sourceId: source.id, revision: source.revision, inspected, found, truncated: Boolean(nextWithinPage), nextWithinPage,
      candidates: passages.map(({ id, grant, page, position }) => ({ passageId: id, scopeId: grant.scopeId,
        page, quote: position.quote, ...(position.context && {
          context: { before: position.context.before, after: position.context.after },
        }) })),
      nextPage: scopes[from + batch.length]?.page ?? null,
    }, connection);
    for (const passage of passages) pdfPassages.set(passage.id, passage);
    return result;
  }

  function targetMatches(input) {
    requireEvidence(input.targetId === selection.target.id && input.revision === selection.target.revision,
      'stale-target', 'The target or its version has changed.');
  }

  function readerInstructions() {
    return selection.instructions?.() ?? [];
  }

  function matchInstructions(input, guidance = 'Read the latest review brief and use its instructionVersion.') {
    const version = readerInstructions().length;
    const supplied = input.instructionVersion === undefined ? 0 : input.instructionVersion;
    requireEvidence(supplied === version, 'stale-instructions', guidance);
    return version;
  }

  function disclosure(name, response, connection) {
    const value = JSON.parse(encoded(response));
    disclose({ name, value, author: { ...connection.author } });
    return value;
  }

  function remember(reference, reviewer, grants) {
    requireEvidence(references.size < 2048, 'scope-limit', 'Start another review to add more evidence.');
    const id = makeId();
    references.set(id, { reference, reviewer, grants });
    return id;
  }

  async function verifiedWorksheet(connection, grant, load, running) {
    requireEvidence(grant.kind === 'workbook' && typeof load === 'function', 'out-of-scope', 'Choose an authorized worksheet range.');
    const snapshot = await load(running);
    active(connection, 'read', grant);
    requireEvidence(snapshot?.documentId === grant.documentId && snapshot.revision === grant.revision &&
      (grant !== selection.target || grant.range === snapshot.range && grant.sheet.index === snapshot.sheet.index),
    'stale-source', 'Read the current worksheet version and range.');
    return snapshot;
  }

  function checkedSubrange(project, snapshot, range) {
    const evidence = project(snapshot, range);
    requireEvidence(evidence, 'out-of-scope', 'Choose an A1 subrange inside the authorized worksheet range.');
    return evidence;
  }

  function sourceDisclosure(name, response, evidence, grant, connection) {
    const evidenceId = remember({ kind: 'source', evidence, status: evidence.status }, connection.author.id, [grant]);
    try { return disclosure(name, { ...response, evidenceId }, connection); }
    catch (failure) { references.delete(evidenceId); throw failure; }
  }

  function authorizedReference(id, connection) {
    const stored = references.get(id);
    if (stored?.reviewer !== connection.author.id) return null;
    for (const grant of stored.grants) active(connection, 'read', grant);
    return { id, ...stored.reference };
  }

  async function apply(name, input, connection, operation) {
    const running = AbortSignal.any([signal, connection.signal]);
    if (name === 'read_evidence_brief') {
      const { id, documentId, kind, revision, page, sheet, range, pageId, objectCount, format, pointer, line } = selection.target;
      const instructions = readerInstructions();
      return disclosure(name, { runId: selection.runId, target: { id, documentId, kind, revision, page, sheet, range, pageId, objectCount,
        ...(kind === 'structured' && { format, pointer, line }) },
        question: selection.question, instructionVersion: instructions.length, instructions }, connection);
    }
    if (name === 'read_evidence_selection') {
      if (input.objectId !== undefined || input.offset !== undefined || input.contour !== undefined) {
        requireEvidence(selection.readObjects && input.range === undefined && (input.contour === undefined ||
          validId(input.objectId) && contourKinds.includes(input.contour)) &&
          (input.offset === undefined || Number.isSafeInteger(input.offset) && input.offset >= 0),
        'out-of-scope', 'Choose an object within the current authorized drawing selection.');
        const content = await selection.readObjects(input, running);
        active(connection, 'read', selection.target);
        requireEvidence(input.objectId === undefined || content.objects.length === 1,
          'out-of-scope', 'Choose a selected object ID.');
        requireEvidence(input.contour === undefined || content.contour, 'unsupported-source', 'Choose an object with a native contour.');
        const evidence = { status: 'direct', ...content, target: { ...selection.target,
          ...(input.objectId && { objectId: input.objectId }) } };
        return sourceDisclosure(name, { runId: selection.runId, target: selection.target, question: selection.question,
          instructionVersion: readerInstructions().length, content: evidence }, evidence, selection.target, connection);
      }
      const content = input.range === undefined ? await selection.read(running) :
        checkedSubrange(worksheetContent, await verifiedWorksheet(connection, selection.target, selection.table, running), input.range);
      active(connection, 'read', selection.target);
      const evidence = input.range === undefined ? { ...content, target: selection.target } : content;
      if (input.range === undefined && content.linkedReference) {
        const { key, path, fromLine, toLine } = content.linkedReference;
        evidence.linkedReference = { key, path, fromLine, toLine };
      }
      return sourceDisclosure(name, { runId: selection.runId, target: selection.target, question: selection.question,
        instructionVersion: readerInstructions().length, content },
        evidence, selection.target, connection);
    }
    if (name === 'list_workspace_actions') {
      requireEvidence(workspaceActions, 'unavailable', 'The current workspace does not describe its actions.');
      const materials = sources.flatMap((source) => {
        const scopes = allowedScopes(source, connection);
        return scopes.length ? [{ kind: source.kind, scopes }] : [];
      });
      const actions = await workspaceActions(input, { signal: running, materials, hasReadableSource: materials.length > 0,
        canPropose: Boolean(preparePreview) && connection.allows('propose', selection.target),
        hasWorksheetSource: materials.some(({ kind, scopes }) => kind === 'workbook' && scopes.some(({ table }) => typeof table === 'function')) });
      active(connection, 'read', selection.target);
      return disclosure(name, actions, connection);
    }
    if (name === 'read_manuscript_evidence') {
      requireEvidence(carriedNotes, 'out-of-scope', 'The reader has not granted evidence notes attached to this selection.');
      if (input.noteId) {
        const entry = carriedNotes.find(({ id }) => id === input.noteId);
        requireEvidence(entry, 'out-of-scope', 'Choose an evidence note on the authorized selection.');
        const { crop, ...source } = entry.evidence.source ?? {};
        const shared = crop ? { ...entry, evidence: { ...entry.evidence, source } } : entry;
        return sourceDisclosure(name, { entry: shared, target: selection.target },
          { target: selection.target, status: 'carried', method: 'archived-review-note', text: entry.text }, selection.target, connection);
      }
      const offset = input.offset ?? 0;
      requireEvidence(Number.isSafeInteger(offset) && offset >= 0, 'invalid-offset', 'Use a nonnegative list offset.');
      const records = carriedNotes.slice(offset, offset + 20).map(({ id, label, location, evidence }) =>
        ({ id, label, page: location.page, author: evidence.author, assessment: evidence.assessment, sourceKind: evidence.source?.kind }));
      return disclosure(name, { records, total: carriedNotes.length,
        nextOffset: offset + records.length < carriedNotes.length ? offset + records.length : null }, connection);
    }
    if (name === 'list_bibliography_cleanup_candidates') {
      requireEvidence(bibliographyAudit, 'out-of-scope', bibliographyGrantHelp);
      const offset = input.offset ?? 0;
      requireEvidence(Number.isSafeInteger(offset) && offset >= 0, 'invalid-offset', 'Use a nonnegative list offset.');
      const result = await bibliographyAudit(offset, running);
      active(connection, 'read', selection.target);
      return disclosure(name, { ...result, revision: selection.target.revision }, connection);
    }
    if (name === 'list_evidence_sources') {
      const list = sources.map((source) => {
        const { id, kind, label, documentId, revision } = source;
        return { id, kind, label, documentId, revision, scopes: allowedScopes(source, connection)
          .map(({ id, label, status, page, search }) => ({ id, label, ...(status && { readStatus: status() }),
            ...(page !== undefined && { page }), ...(search && { searchable: true }) })) };
      }).filter(({ scopes }) => scopes.length > 0);
      return disclosure(name, { runId: selection.runId, sources: list }, connection);
    }
    if (name === 'search_evidence_pdf') return searchPdf(input, connection, running);
    if (name === 'read_evidence_source') {
      const { grant, scope } = sourceScope(connection, input.sourceId, input.scopeId);
      let passage;
      if (input.passageId !== undefined) {
        const candidate = pdfPassages.get(input.passageId);
        requireEvidence(scope.search && input.quote === undefined && input.range === undefined &&
          candidate && candidate.reviewer === connection.author.id && candidate.grant.id === grant.id &&
          candidate.grant.scopeId === grant.scopeId && candidate.grant.documentId === grant.documentId &&
          candidate.grant.revision === grant.revision,
        'out-of-scope', 'Choose a passage candidate from this review and its exact source and page.');
        passage = candidate.position;
      }
      requireEvidence(input.quote === undefined || grant.kind === 'pdf' && input.range === undefined &&
        typeof input.quote === 'string' && input.quote.trim() && input.quote.length <= shortText.maxLength,
      'out-of-scope', 'Choose an exact quote on a granted PDF page.');
      const evidence = input.range === undefined ? await scope.read(running, input.quote?.trim(), passage) :
        checkedSubrange(worksheetContent, await verifiedWorksheet(connection, grant, scope.table, running), input.range);
      active(connection, 'read', grant);
      requireEvidence(evidence.target?.revision === grant.revision && evidence.target?.documentId === grant.documentId,
        'stale-source', 'Read the current source version.');
      if (passage) {
        const samePage = evidence.target.page === scope.page;
        requireEvidence(!(samePage && evidence.status === 'read-failed'), 'read-failed',
          'The PDF passage could not be read. Retry with the same sourceId, scopeId and passageId.');
        requireEvidence(samePage && evidence.status === 'direct' && evidence.target.quote === passage.quote &&
          evidence.target.rectangles?.length && evidence.target.bounds?.length === 4,
        'stale-source', 'The candidate could not be confirmed. Search the granted source again.');
      }
      return sourceDisclosure(name, { evidence }, evidence, grant, connection);
    }
    if (name === 'inspect_evidence_range') {
      const useSelection = input.sourceId === undefined && input.scopeId === undefined;
      const { grant, scope } = useSelection ? { grant: selection.target, scope: selection } :
        sourceScope(connection, input.sourceId, input.scopeId);
      const snapshot = await verifiedWorksheet(connection, grant, scope.table, running);
      const evidence = checkedSubrange(inspectWorksheetScope, snapshot, input.range);
      return sourceDisclosure(name, { evidence }, evidence, grant, connection);
    }
    if (name === 'calculate_evidence') {
      let plan;
      try { plan = validateCalculationPlan(input.plan); }
      catch (error) { throw new EvidenceToolError('invalid-calculation', error.message); }
      const bindings = input.bindings;
      const keyCount = plan.sources.find(({ keys }) => keys.length).keys.length;
      requireEvidence(Array.isArray(bindings) && bindings.length === plan.sources.length && Array.isArray(input.key) &&
        input.key.length === keyCount && input.key.every((text) => typeof text === 'string' && text.length <= 4000),
      'invalid-calculation', 'Supply matching bindings and one exact key.');
      const tables = [];
      const granted = [];
      for (const { id } of plan.sources) {
        const bound = bindings.find((candidate) => candidate.id === id);
        const { grant, scope } = sourceScope(connection, bound?.sourceId, bound?.scopeId);
        requireEvidence(typeof scope.table === 'function', 'invalid-calculation', 'Choose a worksheet range for each operand.');
        const table = await scope.table(running);
        active(connection, 'read', grant);
        requireEvidence(table.documentId === grant.documentId && table.revision === grant.revision,
          'stale-source', 'Read the current source version.');
        tables.push({ ...table, id });
        granted.push(grant);
      }
      for (const source of granted) active(connection, 'read', source);
      const receipt = calculate(plan, tables);
      const row = receipt.rows.find(({ id }) => id === JSON.stringify(input.key)) ?? null;
      const output = { plan: receipt.plan, sources: receipt.sources, rounding: receipt.rounding, issues: receipt.issues, row };
      encoded(output);
      const evidenceId = remember({ kind: 'calculation', evidence: output, status: row?.result ? 'calculated' : 'insufficient' },
        connection.author.id, granted);
      return disclosure(name, { evidenceId, ...output }, connection);
    }
    if (name === 'list_evidence_proposals') {
      const offset = input.offset ?? 0;
      requireEvidence(Number.isSafeInteger(offset) && offset >= 0, 'invalid-offset', 'Use a nonnegative proposal offset.');
      const own = [...previews].filter(([, stored]) => stored.queued && stored.reviewer === connection.author.id);
      const proposals = own.slice(offset, offset + proposalPageSize).map(([proposalId, stored]) => ({
        proposalId, changeType: stored.changeType, ...stored.decision.snapshot(),
      }));
      const { id, revision } = selection.target;
      return disclosure(name, { targetId: id, revision, instructionVersion: readerInstructions().length,
        proposals, nextOffset: offset + proposals.length < own.length ? offset + proposals.length : null }, connection);
    }

    targetMatches(input);
    if (name === 'withdraw_evidence_proposal') {
      matchInstructions(input, withdrawalVersionHelp);
      const stored = previews.get(input.proposalId);
      requireEvidence(stored?.submitted && stored.reviewer === connection.author.id, 'out-of-scope', 'Choose a proposal you submitted in this review.');
      await stored.submitted;
      active(connection, 'propose', selection.target, true);
      matchInstructions(input, withdrawalVersionHelp);
      operation.writing = true;
      requireEvidence(stored.decision.snapshot().status === 'withdrawn' || stored.decision.withdraw(),
        'proposal-decided', 'The proposal is ' + stored.decision.snapshot().status + '.');
      return { proposalId: input.proposalId, status: 'withdrawn' };
    }
    const version = matchInstructions(input);
    if (name === 'report_evidence_progress') {
      requireEvidence(receiveProgress && reviewPhases.includes(input.phase) &&
        typeof input.message === 'string' && input.message.trim() && input.message.length <= 320,
      'invalid-progress', 'Provide a short progress note and a supported phase.');
      operation.writing = true;
      await receiveProgress({ id: input.operationId, runId: selection.runId, instructionVersion: version,
        phase: input.phase, message: input.message.trim(), author: { ...connection.author } }, running);
      return { status: 'recorded', progressId: input.operationId };
    }
    if (name === 'submit_evidence_finding') {
      requireEvidence(typeof input.statement === 'string' && input.statement.trim() && input.statement.length <= 4000 &&
        evidenceStatuses.includes(input.status) && Array.isArray(input.evidenceIds) && input.evidenceIds.length <= 16,
      'invalid-finding', 'Enter a finding and choose a supported evidence status.');
      const read = [...new Set(input.evidenceIds)].map((id) => {
        const reference = authorizedReference(id, connection);
        requireEvidence(reference, 'out-of-scope', 'Cite evidence read during this review.');
        return reference;
      });
      const candidate = webCandidate(input.candidate);
      requireEvidence(input.candidate == null || candidate && input.status === 'inferred',
        'invalid-candidate', 'Offer a web link as an inferred source.');
      requireEvidence(!['direct', 'calculated', 'carried', 'read-failed'].includes(input.status) || read.some(({ status }) => status === input.status),
        'insufficient-evidence', 'Cite a read or calculation matching the finding status.');
      if (input.status === 'direct' && read.some(({ status }) => status === 'carried')) {
        const { documentId, page } = selection.target;
        requireEvidence(read.some(({ status, evidence }) => status === 'direct' &&
          (evidence.target?.documentId !== documentId || evidence.target?.page !== page)),
        'carried-source', 'Use carried for previously reviewed records, or read the actual source separately.');
      }
      const anchor = input.anchor;
      requireEvidence(!anchor || findingAnchors.includes(anchor.kind) && typeof anchor.value === 'string' &&
        anchor.value.trim() && anchor.value.length <= shortText.maxLength, 'invalid-anchor', 'Provide an exact quote, worksheet cell, physical page or cited region.');
      let located;
      if (anchor?.kind === 'page' || anchor?.kind === 'cited-region') {
        const { documentId, revision } = selection.target;
        const value = anchor.value.trim();
        const samePdf = ({ kind, evidence: { target } }) =>
          kind === 'source' && target?.kind === 'pdf' && target.documentId === documentId && target.revision === revision;
        if (anchor.kind === 'page') {
          const readPage = read.find((entry) => samePdf(entry) && String(entry.evidence.target.page) === value);
          if (readPage) located = { ...readPage.evidence.target, id: selection.target.id };
        } else {
          const region = authorizedReference(value, connection);
          if (region && samePdf(region) && region.evidence.target.bounds?.length === 4 && region.evidence.target.rectangles?.length) {
            located = { ...region.evidence.target, id: selection.target.id };
          }
        }
      } else if (anchor) located = await locateFinding?.(selection.target, anchor, running);
      active(connection, 'comment', selection.target);
      matchInstructions(input);
      const anchorStatus = anchor ? (located ? 'located' : 'needs-relocation') : undefined;
      const finding = { id: input.operationId, runId: selection.runId, target: located ?? selection.target, statement: input.statement.trim(),
        ...(anchor && { anchor: { ...anchor, status: anchorStatus } }),
        status: input.status, evidence: read, candidate, instructionVersion: version, author: { ...connection.author } };
      operation.writing = true;
      await receiveFinding(finding, running);
      return { status: 'recorded', findingId: finding.id, ...(anchorStatus && { anchorStatus }),
        ...(anchor?.kind === 'cited-region' && !located && {
          anchorMessage: 'Read the exact quotation on a granted page of the current manuscript and use that evidence ID as the cited-region anchor.',
        }) };
    }
    if (name === 'preview_evidence_change') {
      if (bibliographyProposalTypes.includes(input.change?.type)) {
        requireEvidence(bibliographyAudit, 'out-of-scope', bibliographyGrantHelp);
      }
      requireEvidence(preparePreview && previewTypes.includes(input.change?.type) && validChange(input.change),
        'unsupported-change', 'This editor cannot preview that change.');
      let pending = 0;
      for (const stored of previews.values()) {
        if (!stored.submitted && stored.instructionVersion !== version) {
          // Keep the ID so a later submission can explain which instructions changed.
          delete stored.preview.localArtifact;
        } else if (!stored.decision || ['awaiting-user', 'applying'].includes(stored.decision.snapshot().status)) {
          pending++;
        }
      }
      requireEvidence(preparing + pending < previewLimit, 'scope-limit', 'Decide on an existing proposal or start a new review to prepare more previews.');
      preparing++;
      try {
        const preview = await preparePreview({ target: selection.target, change: input.change, author: { ...connection.author } }, running);
        active(connection, 'propose', selection.target);
        matchInstructions(input);
        requireEvidence(preview?.summary, 'unsupported-change', 'Prepare a supported change.');
        const previewId = makeId();
        operation.writing = true;
        previews.set(previewId, { preview: { ...preview }, reviewer: connection.author.id, instructionVersion: version, changeType: input.change.type });
        return disclosure(name, { status: 'previewed', previewId, summary: preview.summary }, connection);
      } finally { preparing--; }
    }
    const stored = previews.get(input.previewId);
    requireEvidence(receiveProposal && stored && stored.reviewer === connection.author.id,
      'out-of-scope', 'Choose a preview owned by this review.');
    // A caller joining another operation's receipt cannot safely repeat it.
    // The creator can still be cancelled before it calls the workspace.
    operation.writing = Boolean(stored.submitted);
    if (!stored.submitted) {
      requireEvidence(stored.instructionVersion === version, 'stale-instructions', 'Prepare a preview for the latest reader instructions.');
      const decision = stored.decision ??= createProposalDecision(() => { delete stored.preview.localArtifact; });
      const submission = Promise.resolve().then(async () => {
        active(connection, 'propose', selection.target);
        matchInstructions(input);
        operation.writing = true;
        await receiveProposal({ id: input.previewId, runId: selection.runId, target: selection.target, preview: stored.preview, decision,
          instructionVersion: version, author: { ...connection.author } }, running);
        stored.queued = true;
      });
      stored.submitted = submission;
      void submission.catch(() => { if (stored.submitted === submission) stored.submitted = null; });
    }
    await stored.submitted;
    return { status: stored.decision.snapshot().status, proposalId: input.previewId };
  }

  async function invoke(name, input, connection) {
    requireEvidence(evidenceTools.some((tool) => tool.name === name), 'unknown-tool', 'Choose a registered evidence tool.');
    requireEvidence(input?.runId === selection.runId, 'out-of-scope', 'Choose the current review run.');
    const fingerprint = JSON.stringify(JSON.parse(encoded(input, 32_768)), (_key, value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
    });
    const comment = name === 'submit_evidence_finding' || name === 'report_evidence_progress';
    const lifecycle = proposalLifecycleTools.has(name);
    const write = comment || name.startsWith('submit_') || name === 'preview_evidence_change' || name === 'withdraw_evidence_proposal';
    const action = comment ? 'comment' : write || lifecycle ? 'propose' : 'read';
    active(connection, action, selection.target, lifecycle);
    if (!write) return apply(name, input, connection);
    requireEvidence(validId(input.operationId), 'invalid-operation', operationIdHelp);
    const key = JSON.stringify([name, connection.author.id, input.operationId]);
    const prior = operations.get(key);
    if (prior) {
      requireEvidence(prior.fingerprint === fingerprint, 'operation-conflict', 'The operation ID already belongs to a different result.');
      let previous;
      try { previous = await prior.result; }
      catch (error) {
        // A poll can deliver a cancellation and an explicit retry together. Recheck
        // the waiting caller's grant and join any replacement already in progress.
        if (!prior.cancelledBeforeWrite) throw error;
        return invoke(name, input, connection);
      }
      return name === 'submit_evidence_proposal' ?
        { ...previous, status: previews.get(input.previewId).decision.snapshot().status } : previous;
    }
    requireEvidence(operations.size < 500, 'scope-limit', 'Start another review to send more findings.');
    const operation = { fingerprint };
    operation.result = apply(name, input, connection, operation).catch((error) => {
      operation.cancelledBeforeWrite = !operation.writing && connection.signal.aborted &&
        (error === connection.signal.reason || error?.name === 'AbortError');
      operations.delete(key);
      throw error;
    });
    operations.set(key, operation);
    return operation.result;
  }

  return { invoke };
}
