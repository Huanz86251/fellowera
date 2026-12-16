import { bibliographyProposalTypes, evidenceChangeSchemas, evidenceTools, proposalLifecycleTools } from './review-tools.js';

const formats = new Map([['pdf', 'pdf'], ['latex', 'latex'], ['spreadsheet', 'workbook'], ['diagram', 'diagram'],
  ['workspace', 'workspace'], ['evidence', 'workspace'], ['data', 'workspace'], ['reader', 'workspace'], ['shared', 'workspace']]);
const proposalTools = new Set(['preview_evidence_change', 'submit_evidence_proposal']);
const workbookTools = new Set(['inspect_evidence_range', 'calculate_evidence']);
const pageSize = 20;
const summaryLength = 420;
const shownAliases = 12;

function matchingTerms(value, terms) {
  const text = value.toLowerCase();
  return terms.reduce((total, term) => total + Number(text.includes(term)), 0);
}

function featureExcerpt(action, terms) {
  const { description, aliases } = action;
  let excerpt = description.slice(0, summaryLength);
  if (description.length > summaryLength && terms.length) {
    let best = matchingTerms(excerpt, terms);
    for (const sentence of description.split(/(?<=[.!?])\s+/u)) {
      const score = matchingTerms(sentence, terms);
      if (score <= best) continue;
      best = score;
      excerpt = sentence.slice(0, summaryLength);
    }
  }
  const ordered = aliases && (terms.length ?
    [...aliases].sort((a, b) => matchingTerms(b, terms) - matchingTerms(a, terms)) : aliases);
  return { ...action, description: excerpt, aliases: ordered?.slice(0, shownAliases) };
}

function operationAvailability(name, context) {
  if (name === 'read_evidence_source') {
    if (context.request.kind === 'structured') return 'unavailable';
    if (!context.hasReadableSource) return 'requires-source';
  }
  if (proposalLifecycleTools.has(name)) return context.previewTypes.length ?
    (context.canManageProposals ?? context.canPropose) ? 'authorized' : 'requires-grant' : 'unavailable';
  if (proposalTools.has(name)) return context.previewTypes.length ?
    context.canPropose ? 'authorized' : 'requires-grant' : 'unavailable';
  if (workbookTools.has(name)) {
    if (name === 'calculate_evidence' && context.request.kind === 'structured') return 'unavailable';
    const canUseSelection = name === 'inspect_evidence_range' && context.target.kind === 'workbook';
    const attached = context.hasWorksheetSource ?? context.materials.some(({ kind }) => kind === 'workbook');
    if (!canUseSelection && !attached) return 'requires-source';
  }
  if (name === 'search_evidence_pdf') return context.materials.some(({ kind, scopes }) =>
    kind === 'pdf' && (!scopes || scopes.some(({ search }) => search))) ?
    context.connected === false ? 'requires-grant' : 'authorized' : 'requires-source';
  if (name === 'read_manuscript_evidence') return context.carriedNotes ?
    context.allowCarriedNotes ? 'authorized' : 'requires-grant' : 'unavailable';
  if (name === 'list_bibliography_cleanup_candidates') return context.request.bibliographyAudit ?
    context.allowBibliography ? 'authorized' : 'requires-grant' : 'unavailable';
  return context.connected === false ? 'requires-grant' : 'authorized';
}

export async function listWorkspaceActions({ format = 'current', query = '', offset = 0 }, context) {
  const currentFormat = context.request.kind;
  const requestedFormat = format === 'current' ? currentFormat : format;
  const { default: capabilities } = await import('virtual:strata-workspace-actions');
  const { signal, request, target, previewTypes } = context;
  signal.throwIfAborted();
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Use a nonnegative action offset.');
  const actions = [];
  if (requestedFormat === currentFormat || requestedFormat === 'all' || requestedFormat === 'workspace') {
    actions.push(...evidenceTools.map(({ name, description }) => ({ id: 'assistant.' + name, format: currentFormat,
      kind: 'mcp-tool', label: name.replaceAll('_', ' '), description, tool: name, state: operationAvailability(name, context) })));
    if (currentFormat === 'latex') actions.push({
      id: 'assistant.read_printed_index', format: currentFormat, kind: 'mcp-tool',
      label: 'Read printed index and candidate TeX markers', labelZh: '读取印刷索引词条及候选 TeX 标记',
      description: 'Read the printedIndex field from the current selection with the separate index grant. Markers are candidate source positions.',
      tool: 'read_evidence_selection',
      state: context.printedIndex ? context.allowPrintedIndex ? 'authorized' : 'requires-grant' : 'unavailable',
    });
    if (currentFormat === 'structured') actions.push({
      id: 'assistant.read_structured_selection', format: currentFormat, kind: 'mcp-tool',
      label: 'Read the selected JSON or JSONL string', labelZh: '读取所选 JSON 或 JSONL 字符串',
      description: 'Read one granted string with its JSON Pointer and physical line for JSONL.',
      tool: 'read_evidence_selection', state: operationAvailability('read_evidence_selection', context),
    });
    const listedTypes = request.bibliographyAudit && request.assistantEdit ?
      new Set([...previewTypes, ...bibliographyProposalTypes]) : previewTypes;
    for (const type of listedTypes) {
      const [label, labelZh] = { 'replace-text': ['Replace selected text or cell value', '替换所选文字或单元格值'],
        'replace-string': ['Replace the selected JSON or JSONL string', '替换所选 JSON 或 JSONL 字符串'],
        'format-text': currentFormat === 'pdf' ? ['Format selected PDF text', '调整所选 PDF 文字格式'] :
          ['Format selected TeX text', '调整所选 TeX 文字格式'],
        'rename-drawing-label': ['Rename a selected drawing label', '修改所选工程图标签'],
        'remove-unused-citation': ['Review removal of an unused bibliography entry', '审阅删除未引用的文献条目'],
        'remove-unused-citations': ['Review a batch of unused bibliography entries', '批量审阅未引用的文献条目'],
        'move-drawing-point': ['Move a selected contour point or handle', '移动所选轮廓的锚点或控制点'],
        'convert-drawing-segment': ['Convert a selected contour segment', '转换所选轮廓的线段'] }[type];
      const changeSchema = evidenceChangeSchemas[type];
      const description = type === 'format-text' && currentFormat === 'pdf' ?
        'Preview a font family, weight, shape or point size for one visible line of original PDF text. The native preview checks space and glyph coverage with the wording and baseline held in place.' :
        (changeSchema.properties.entries ?? changeSchema.properties.text ?? changeSchema.properties.value)?.description;
      actions.push({ id: 'assistant.preview.' + type, format: currentFormat, kind: 'proposal', label, labelZh, description,
        ...(type === 'remove-unused-citations' && { aliases: ['batch reference cleanup', '清理参考文献', '删除未引用文献', '批量清理书目'] }),
        state: bibliographyProposalTypes.includes(type) && !context.allowBibliography ? 'requires-grant' :
          operationAvailability('preview_evidence_change', context), tool: 'preview_evidence_change',
        changeSchema, decision: 'human-review' });
    }
  }
  if (requestedFormat === currentFormat || requestedFormat === 'all') actions.push(...(request.workspaceActions?.() ?? []));
  for (const { id, module, title, state, summary, aliases } of capabilities) {
    const namespace = requestedFormat === 'structured' && (module === 'data' || module === 'reader') ? 'structured' : formats.get(module);
    if (!namespace || requestedFormat !== 'all' && requestedFormat !== namespace) continue;
    actions.push({ id, format: namespace, kind: 'workbench-feature', label: title, description: summary, aliases,
      state: state === 'planned' ? 'planned' : 'workbench-only', implementationState: state });
  }
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const results = actions.filter(({ id, label, labelZh, description, aliases }) => {
    const search = [id, label, labelZh, description, ...(aliases ?? [])].filter(Boolean).join(' ').toLowerCase();
    return terms.every((term) => search.includes(term));
  });
  const matching = results.slice(offset, offset + pageSize)
    .map((action) => action.kind === 'workbench-feature' ? featureExcerpt(action, terms) : action);
  return { version: 1, current: { format: currentFormat, documentId: target.documentId, revision: target.revision },
    actions: matching, total: results.length, nextOffset: offset + matching.length < results.length ? offset + matching.length : null };
}
