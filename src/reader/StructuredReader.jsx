import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ChevronRight, CircleAlert, ClipboardPaste, Ellipsis, GitCompareArrows, GitFork, ListChecks, MessageCircle, Move, PanelLeft, Plus, Replace, SquareSplitHorizontal, Table2, X } from 'lucide-react';
import { StructuredIssue } from '../data/diagnostics.js';
import { pathLabel } from '../data/json.js';
import { hasQuery } from '../data/search.js';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDigits } from '../shared/locale-number.js';
import { Button, Dialog, Empty, IconButton, Loader, ResizeHandle, useFocusRequest, useRemote } from '../shared/ui.jsx';
import { BrowseRail, FilterDialog, OrderDialog, containsRef, initialQuery, outlineRows, resultSize, rowName } from './Browse.jsx';
import { EditDialog } from './EditDialog.jsx';
import { DiffDialog } from './DiffDialog.jsx';
import { FileTools } from './FileTools.jsx';
import { JsonFormatter } from './JsonFormatter.jsx';
import { SchemaDialog } from './SchemaDialog.jsx';
import { Graph } from './Graph.jsx';
import { Inspector } from './Inspector.jsx';
import { Source } from './Source.jsx';
import { Table, TablePreview } from './Table.jsx';
import { Transcript } from './Transcript.jsx';
import { Tree } from './Tree.jsx';
import { isBranch, isIssue, itemName, recordLabel, refKey } from './value.jsx';
import { ReaderViewChoices } from './ReaderViewChoices.jsx';
import { ReaderFailure } from './ReaderFeedback.jsx';

const root = Object.freeze({ path: [] });
const baseName = (name) => name.replace(/\.(?:json|jsonl|ndjson|ldjson|jsonlines|txt)$/i, '') || name;
const recoveryViews = ['list', 'table', 'text', 'diagram', 'chat'];
const recoveryOffset = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;

function recoveryRef(ref) {
  return Array.isArray(ref?.path) &&
    ref.path.every((part) => typeof part === 'string' || Number.isSafeInteger(part) && part >= 0) &&
    (ref.row === undefined || Number.isSafeInteger(ref.row) && ref.row >= 0);
}

function followRenamedBranch(ref, { from, to }) {
  const depth = from.path.length;
  if (!ref || ref.row !== from.row || ref.path.length < depth ||
      !from.path.every((key, index) => String(key) === String(ref.path[index]))) return ref;
  return { ...ref, path: [...ref.path.slice(0, depth - 1), to.path.at(-1), ...ref.path.slice(depth)] };
}

function followArrayEdit(ref, parent, at, shift) {
  if (!containsRef(parent, ref)) return ref;
  const depth = parent.path.length;
  const part = ref.path[depth];
  const index = typeof part === 'string' && /^(0|[1-9]\d*)$/.test(part) ? Number(part) : part;
  if (!Number.isSafeInteger(index) || index < at) return ref;
  if (shift < 0 && index === at) return null;
  return { ...ref, path: [...ref.path.slice(0, depth), index + shift, ...ref.path.slice(depth + 1)] };
}

function parentRef(ref) {
  return { ...ref, path: ref.path.slice(0, -1) };
}

function followMovedBranch(ref, { from, to }) {
  if (containsRef(from, ref)) return { ...ref, ...to, path: [...to.path, ...ref.path.slice(from.path.length)] };
  const removed = from.path.at(-1);
  const inserted = to.path.at(-1);
  // The destination is already expressed in the coordinates after removing the source.
  const surviving = Number.isSafeInteger(removed) ? followArrayEdit(ref, parentRef(from), removed, -1) : ref;
  return Number.isSafeInteger(inserted) ? followArrayEdit(surviving, parentRef(to), inserted, 1) : surviving;
}

function followEditedView(nav, follow, parent) {
  return { ...nav, target: nav.target ? follow(nav.target) ?? parent : nav.target, table: follow(nav.table) ?? parent,
    scope: follow(nav.scope), transcript: follow(nav.transcript) };
}

export function StructuredReader(props) {
  return props.session.initialAction === 'format-json' ? <JsonFormatter {...props} /> : <StructuredReading {...props} />;
}

function StructuredReading({ session, info, onInfo, report, writing, findSignal,
  onCopyDrawing, onPasteNew, active, font = 17, recoveredView = session.recoveredView, onRecoveryView = session.onRecoveryView,
  onDraftChange }) {
  const { t, direction, formatNumber } = useLanguage();
  const { client } = session;
  const lines = info.mode === 'lines';
  const first = lines ? info.total ? { row: 0, path: [] } : null : root;
  const saved = recoveredView?.version === 1 && recoveredView.mode === info.mode && recoveredView.revision === info.revision ?
    recoveredView : {};
  const arrayRoot = !lines && info.root?.kind === 'array' && info.root?.table ? root : null;
  const [recordScope, setRecordScope] = useState(() => !lines && recoveryRef(saved.recordScope) ? saved.recordScope : null);
  const recordRef = recordScope ?? arrayRoot;
  const recordMode = lines || Boolean(recordRef);
  const recordKey = refKey(recordRef ?? root);
  const restored = saved.nav;
  const [trail, setTrail] = useState(() => {
    const nav = { target: first, view: session.initialView ?? 'list', scope: null, lang: 'json', table: root };
    if (restored && recoveryViews.includes(restored.view)) {
      nav.target = recoveryRef(restored.target) || (recordMode && restored.target === null) ? restored.target : first;
      nav.scope = recoveryRef(restored.scope) ? restored.scope : null;
      nav.lang = restored.lang === 'xml' ? 'xml' : 'json';
      nav.table = recoveryRef(restored.table) ? restored.table : root;
      nav.transcript = recoveryRef(restored.transcript) ? restored.transcript : nav.target;
      nav.view = restored.view === 'chat' && !nav.transcript ? nav.view : restored.view;
    }
    return { list: [nav], index: 0 };
  });
  const nav = trail.list[trail.index];
  const { target } = nav;
  const tableKey = refKey(nav.table);
  const [offset, setOffset] = useState(() => recoveryOffset(saved.offset));
  const [tableOffset, setTableOffset] = useState(() => recoveryOffset(saved.tableOffset));
  const [followLocation, setFollowLocation] = useState(null);
  const previousRevision = useRef(info.revision);
  const [revealTableSelection, setRevealTableSelection] = useState(0);
  const [size, setSize] = useState(() => [25, 50, 100].includes(saved.size) ? saved.size : 100);
  const [tablePreferences, setTablePreferences] = useState(() => saved.tablePreference ? { [tableKey]: saved.tablePreference } : {});
  const tablePreference = tablePreferences[tableKey];
  const removedIndex = info.removedBranch?.path.at(-1);
  const arrayEdit = Number.isSafeInteger(removedIndex) ? info.removedBranch : info.restoredBranch;
  if ((info.renamedBranch || arrayEdit || info.movedBranch) && trail.remappedRevision !== info.revision) {
    // Resolve the surviving branch before asking the worker for its records.
    const parent = arrayEdit ? parentRef(arrayEdit) : root;
    const follow = info.movedBranch ? (ref) => followMovedBranch(ref, info.movedBranch) :
      arrayEdit ? (ref) => followArrayEdit(ref, parent, arrayEdit.path.at(-1), info.removedBranch ? -1 : 1) :
        (ref) => followRenamedBranch(ref, info.renamedBranch);
    const list = trail.list.map((location) => followEditedView(location, follow, parent));
    const nextRecordScope = follow(recordScope);
    setTrail({ ...trail, list, remappedRevision: info.revision, removedRecordScope: Boolean(recordScope && !nextRecordScope) });
    if (nextRecordScope && nextRecordScope !== recordScope) setRecordScope(nextRecordScope);
    const nextKey = refKey(list[trail.index].table);
    if (arrayEdit && !follow(nav.table)) {
      const { [tableKey]: discarded, ...others } = tablePreferences;
      if (discarded) setTablePreferences(others);
    } else if (nextKey !== tableKey && tablePreference) {
      const { [tableKey]: moved, ...others } = tablePreferences;
      setTablePreferences({ ...others, [nextKey]: moved });
    }
  }
  const [width, setWidth] = useState(290);
  const [railOpen, setRailOpen] = useState(() => saved.railOpen === true);
  const [inspect, setInspect] = useState(() => saved.inspect === true && Boolean(target));
  const [previewTable, setPreviewTable] = useState(null);
  const [pins, setPins] = useState([]);
  const [moving, setMoving] = useState(null);
  const [preferConversation, setPreferConversation] = useState(() => nav.view === 'chat');
  const [messageRole, setMessageRole] = useState(() => {
    const role = saved.messageRole;
    if (typeof role === 'string' && role.length <= 60) return role;
    if (typeof role?.id === 'string' && /^[a-f0-9]{64}$/.test(role.id) &&
      typeof role.label === 'string' && role.label.length <= 60) return { id: role.id, label: role.label };
    return '';
  });
  const [focus, setFocus] = useState(0);
  const [term, setTerm] = useState(() => typeof saved.term === 'string' ? saved.term : '');
  const [request, setRequest] = useState(() => typeof saved.query?.term === 'string' && typeof saved.query.path === 'string' ?
    { id: 1, query: { ...initialQuery, ...saved.query } } : null);
  const [scan, setScan] = useState(null);
  const [order, setOrder] = useState(() => recordMode && typeof saved.order?.path === 'string' ? saved.order : null);
  const [ordered, setOrdered] = useState(null);
  const [draft, setDraft] = useState(null);
  const [dialog, setDialog] = useState(() => lines ? null : session.initialAction ?? null);
  const generatesSchema = session.initialAction === 'schema-generate';
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [mobileActions, setMobileActions] = useState(false);
  const mobileActionsButton = useRef(null);
  const mobileActionsMenu = useRef(null);
  const fileToolReturn = useRef(null);
  const [inputRef, requestFocus] = useFocusRequest();
  const drag = useRef(null);
  const editLock = useRef(false);
  const lastFind = useRef(findSignal);
  const requestCount = useRef(request?.id ?? 0);
  const selectFirstResult = useRef(null);
  const reportRecoveryView = useEffectEvent((snapshot) => onRecoveryView?.(snapshot));
  const queryKey = request ? request.id + ':' + info.revision : '';
  const state = scan?.key === queryKey ? scan : request ? { running: true } : null;
  const filterKey = recordMode && state?.result ? queryKey : '';
  const orderKey = order ? JSON.stringify([info.revision, queryKey, recordKey, order]) : '';
  const orderState = ordered?.key === orderKey ? ordered : null;
  const orderToken = orderState?.result?.token;
  const appliedOrder = orderToken ? order : null;
  const recoveryOrder = orderState?.error ? null : order;
  const orderStarting = order && !orderState && !state?.error;
  const waiting = Boolean(state?.running || orderStarting || orderState?.running);
  const currentTable = lines ? nav.table.row === undefined : recordMode && tableKey === recordKey;
  const recordId = lines ? target?.row : containsRef(recordRef, target) ? target.path[recordRef.path.length] : undefined;
  const hasRecordPosition = Number.isSafeInteger(recordId);
  const position = useRemote(client, 'linePosition', hasRecordPosition && !waiting ?
    JSON.stringify([info.revision, recordKey, filterKey, orderToken, recordId]) : null,
  { id: recordId, ref: recordRef, filtered: Boolean(filterKey), orderToken });
  const locating = followLocation && hasRecordPosition && (waiting || position.pending);
  const records = useRemote(client, 'page', recordMode && !waiting ? JSON.stringify([info.revision, recordKey, filterKey, orderToken, offset]) : null,
    { ref: recordRef ?? root, offset, limit: resultSize, records: Boolean(recordRef), filtered: Boolean(filterKey), orderToken, summaries: true });
  // The old target can be outside the results until the first ordered row is selected.
  const selectingOrderedRecord = selectFirstResult.current === 'order' && !records.error;
  const outsideResults = position.value === -1 && !selectingOrderedRecord;
  const view = nav.view === 'table' && currentTable && outsideResults ? 'list' : nav.view;

  const selection = useRemote(client, 'describe', target ? info.revision + ':' + refKey(target) : null, { ref: target, limit: 24 });
  const record = useRemote(client, 'describe', lines && target ? info.revision + ':' + target.row : null,
    { ref: target && { row: target.row, path: [] }, limit: 0 });
  const fields = useRemote(client, 'catalog', recordMode ? info.revision + ':' + recordKey : null, { ref: recordRef ?? root });
  const catalog = useRemote(client, 'catalog', view === 'table' ? info.revision + ':' + tableKey : null, { ref: nav.table });
  const source = useRemote(client, 'describe', target && view === 'text' ? info.revision + ':' + refKey(target) + ':' + nav.lang : null,
    { ref: target, source: true, original: true, expanded: nav.lang === 'xml', limit: 0 });
  const outline = useRemote(client, 'describe', !recordMode && !request ? info.revision + ':' + offset : null,
    { ref: root, offset, limit: resultSize });
  const matches = useRemote(client, 'results', !recordMode && state?.result?.available ? queryKey + ':' + offset : null,
    { offset, limit: resultSize });
  const rootView = nav.scope ?? (lines ? target && { row: target.row, path: [] } : recordMode && !target ? null : recordRef ?? root);
  const treeRootTitle = nav.scope?.path.length ? itemName(nav.scope.path.at(-1), t, formatNumber) :
    lines ? (record.value?.reading?.titleField !== 'id' && record.value?.reading?.title) ||
      recordLabel(target?.row ?? 0, t, formatNumber) : baseName(info.name);
  const rows = recordMode ? records.value?.rows ?? [] : request ? (matches.value ?? []).map((hit) => ({
    ref: hit.ref, title: hit.ref.path.length ? itemName(hit.ref.path.at(-1), t, formatNumber) : baseName(info.name), note: hit.hit ?? hit.preview,
  })) : outlineRows(outline.value, t, formatNumber);
  const total = state?.result?.total ?? records.value?.count ?? info.total;
  const blocked = writing || busy;
  const findingRecords = recordMode && Boolean(state?.running);
  const conversionWaitingForOrder = recordMode && Boolean(orderStarting || orderState?.running);

  const leaveRemovedScope = useEffectEvent((removed) => {
    // A surviving array may now occupy the deleted position.
    const lostScope = Number.isSafeInteger(removed.path.at(-1)) ? trail.removedRecordScope : containsRef(removed, recordScope);
    if (lostScope) changeRecordScope(null, parentRef(removed));
  });
  useLayoutEffect(() => {
    if (info.removedBranch) leaveRemovedScope(info.removedBranch);
  }, [info.revision, info.removedBranch]);

  useLayoutEffect(() => {
    if (active) reportRecoveryView({ version: 1, mode: info.mode, revision: info.revision, nav, term,
      query: request?.query ?? null, order: recoveryOrder, recordScope, offset, tableOffset, size, tablePreference, inspect, railOpen, messageRole });
  }, [active, info.mode, info.revision, nav, term, request, recoveryOrder, recordScope, offset, tableOffset, size, tablePreference, inspect, railOpen, messageRole]);

  useLayoutEffect(() => {
    if (previousRevision.current === info.revision) return;
    previousRevision.current = info.revision;
    // An edit, undo or redo can move the same physical record to another page.
    if (hasRecordPosition && (order || request)) setFollowLocation('record');
  }, [info.revision, hasRecordPosition, order, request]);

  useLayoutEffect(() => {
    if (!followLocation || locating) return;
    setFollowLocation(null);
    if (position.value >= 0) {
      setOffset(Math.floor(position.value / resultSize) * resultSize);
      if (currentTable && followLocation === 'record') {
        setTableOffset(Math.floor(position.value / size) * size);
        setRevealTableSelection((value) => value + 1);
      }
    }
  }, [followLocation, locating, position.value, currentTable, size]);

  function openFileTool(next, trigger) {
    fileToolReturn.current = mobileActionsMenu.current?.contains(trigger) && mobileActionsButton.current?.offsetWidth ?
      mobileActionsButton.current : trigger;
    setMobileActions(false);
    setMenu(false);
    setDialog(next);
  }

  function closeFileTool() {
    setDialog(null);
  }

  // A download can finish between frames. Wait for the modal to unmount so
  // the page is no longer inert when we restore the keyboard position.
  useLayoutEffect(() => {
    if (dialog || !fileToolReturn.current) return;
    const trigger = fileToolReturn.current;
    fileToolReturn.current = null;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }, [dialog]);

  function visit(patch, replace = false) {
    setTrail((previous) => {
      const next = { ...previous.list[previous.index], ...patch };
      if (JSON.stringify(next) === JSON.stringify(previous.list[previous.index])) return previous;
      if (replace) return { ...previous, list: previous.list.map((item, index) => index === previous.index ? next : item) };
      const list = [...previous.list.slice(Math.max(0, previous.index - 80), previous.index + 1), next];
      return { ...previous, list, index: list.length - 1 };
    });
  }
  function navigate(delta) {
    setInspect(false);
    setFocus((value) => value + 1);
    setFollowLocation('record');
    setTrail((previous) => ({ ...previous, index: Math.max(0, Math.min(previous.list.length - 1, previous.index + delta)) }));
  }
  function select(ref, type = view, reveal = true, table = nav.table) {
    const depth = ref.path.length;
    const next = { target: ref, view: type, lang: 'json', table, scope: depth > 9 ? { ...ref, path: ref.path.slice(0, depth - 6) } : null };
    if (type === 'chat') next.transcript = lines ? { row: ref.row, path: [] } : ref;
    visit(next);
    setFollowLocation('record');
    setInspect(false);
    if (reveal) setFocus((value) => value + 1);
  }

  useEffect(() => {
    if (!active || lastFind.current === findSignal) return;
    lastFind.current = findSignal;
    setRailOpen(true);
    requestFocus();
  }, [active, findSignal, requestFocus]);

  useEffect(() => {
    if (!request) return;
    let active = true;
    const startedAt = performance.now();
    setScan({ key: queryKey, running: true, startedAt });
    client.call('scan', { ...request.query, recordRef }, (progress) => {
      if (active) setScan({ key: queryKey, running: true, progress, startedAt });
    }).then((result) => {
      if (active) setScan({ key: queryKey, result });
    }, (error) => {
      if (active && error.name !== 'AbortError') setScan({ key: queryKey, error });
    });
    return () => { active = false; };
  }, [client, request, queryKey, recordRef]);

  useEffect(() => {
    if (!recordMode || !order || state?.running || state?.error) return;
    let active = true;
    const startedAt = performance.now();
    setOrdered({ key: orderKey, running: true, startedAt });
    client.call('order', { ...order, ref: recordRef, filtered: Boolean(filterKey) }, (progress) => {
      if (active) setOrdered({ key: orderKey, running: true, progress, startedAt });
    }).then((result) => {
      if (!active) return;
      if (selectFirstResult.current === 'order') {
        setOffset(0);
        setTableOffset(0);
        setFollowLocation(null);
      }
      setOrdered({ key: orderKey, result });
    }, (error) => {
      if (!active || error.name === 'AbortError') return;
      if (selectFirstResult.current === 'order') selectFirstResult.current = null;
      setOrdered({ key: orderKey, error });
    });
    return () => { active = false; };
  }, [client, recordMode, recordRef, orderKey, order, filterKey, Boolean(state?.running), state?.error]);

  useEffect(() => {
    const reason = selectFirstResult.current;
    if (!recordMode || waiting || !records.value || !reason) return;
    selectFirstResult.current = null;
    const first = records.value.rows[0];
    setInspect(false);
    if (first) pick(first, reason);
    else visit({ target: null, scope: null }, true);
  }, [recordMode, waiting, records.value]);

  useEffect(() => {
    if (lines && info.total === 0 && target) visit({ target: null, scope: null }, true);
    else if (selection.error && target?.path.length) visit({ target: { ...target, path: target.path.slice(0, -1) }, scope: null }, true);
    else if (recordMode && (!target || selection.error) && records.value?.rows[0]) visit({ target: records.value.rows[0].ref, scope: null }, true);
  }, [info.revision, info.total, lines, recordMode, selection.error, records.value, target]);

  useEffect(() => {
    if (records.value && offset >= records.value.count && offset) setOffset(Math.floor(Math.max(0, records.value.count - 1) / resultSize) * resultSize);
  }, [records.value, offset]);

  useEffect(() => {
    if (recordScope && saved.revision === info.revision && records.failure?.issue === 'path-missing') {
      changeRecordScope(null, root);
    }
  }, [recordScope, saved.revision, info.revision, records.failure]);

  function stopSearch() {
    void client.call('cancelSearch', { clear: true }).catch(() => {});
    selectFirstResult.current = null;
    setRequest(null);
    setScan(null);
    setOrdered(null);
    setFollowLocation(hasRecordPosition ? 'record' : null);
    if (!hasRecordPosition) setOffset(0);
    if (!hasRecordPosition || !currentTable) setTableOffset(0);
  }
  function clear() {
    stopSearch();
    setTerm('');
  }
  function apply(query) {
    setDialog(null);
    if (!hasQuery(query)) { clear(); return; }
    void client.call('cancelOrder').catch(() => {});
    selectFirstResult.current = recordMode ? 'filter' : null;
    setFollowLocation(null);
    setRequest({ id: ++requestCount.current, query });
    setOrdered(null);
    setOffset(0);
    setTableOffset(0);
  }
  function changeOrder(next) {
    void client.call('cancelOrder').catch(() => {});
    setOrder(next);
    selectFirstResult.current = next ? selectFirstResult.current ?? 'order' : null;
    setFollowLocation(hasRecordPosition && (!next || orderToken) ? 'record' : null);
    setOrdered(null);
    if (!next) {
      setOffset(0);
      setTableOffset(0);
    }
    setDialog(null);
  }
  function changeTableSize(next) {
    setSize(next);
    if (!currentTable) { setTableOffset(0); return; }
    const selected = position.value;
    const onPage = selected >= tableOffset && selected < tableOffset + size;
    setTableOffset(Math.floor((onPage ? selected : tableOffset) / next) * next);
    if (onPage) setRevealTableSelection((value) => value + 1);
  }
  function togglePin(row) {
    if (!pins.includes(row) && pins.length) setRailOpen(false);
    setPins((current) => current.includes(row) ? current.filter((item) => item !== row) : current.length >= 3 ? current : [...current, row]);
  }
  function pick(row, reason) {
    if (!row) return;
    const ref = row.match?.path?.length ? { ...row.ref, path: [...row.ref.path, ...row.match.path] } : row.ref;
    if (pins.length > 1 && !pins.includes(ref.row)) setPins([ref.row]);
    const keepTable = nav.view === 'table' && currentTable;
    const openUnreadableSource = row.state && row.state !== 'valid' && (reason !== 'order' || !keepTable);
    const nextView = openUnreadableSource ? 'text' : nav.view !== 'table' && lines && preferConversation ?
      row.reading?.messages ? 'chat' : 'diagram' : nav.view;
    const table = nextView === 'table' && !keepTable ? ref : nav.table;
    if (table !== nav.table) setTableOffset(0);
    select(ref, nextView, !lines || ref.path.length > 0, table);
    setRailOpen(false);
  }
  function reportError(error) {
    if (error.name !== 'AbortError') report(<ReaderFailure error={error} fallback={t('无法完成编辑。', 'The edit could not be completed.')} />, true);
  }
  async function findLocation(value) {
    const entry = value.trim();
    // Normalize numeric record addresses without changing literal field names.
    const digits = /^\p{Decimal_Number}+$/u.test(entry) ? normalizeDigits(entry) : '';
    if (lines && /^\d+$/.test(digits)) {
      const row = Number(digits) - 1;
      const index = await client.call('linePosition', { id: row, filtered: Boolean(filterKey), orderToken });
      const ref = { row, path: [] };
      const details = await client.call('describe', { ref, limit: 0 });
      return { ref, index, view: isIssue(details.node) ? 'text' : undefined };
    }
    if (!target) throw new StructuredIssue('record-unreadable', 'This line has no JSON fields.');
    return { ref: await client.call('locate', { ref: target, path: value }) };
  }
  function openLocation({ ref, index, view: nextView }) {
    if (index >= 0) setOffset(Math.floor(index / resultSize) * resultSize);
    if (index !== undefined && pins.length > 1 && !pins.includes(ref.row)) setPins([ref.row]);
    select(ref, nextView);
    setDialog(null);
    setRailOpen(false);
  }
  function show(next, lang = 'json', branch = null) {
    setMenu(false);
    setInspect(false);
    setPreferConversation(next === 'chat');
    const table = next === 'table' ? branch ?? (lines ? root : recordRef ?? target ?? root) : nav.table;
    const showsMatches = next === 'table' && refKey(table) === recordKey && outsideResults;
    if (next === 'table') {
      setTableOffset(0);
      setFollowLocation('record');
    }
    visit({ view: next, lang, table, ...(showsMatches && { target: rows[0]?.ref ?? null, scope: null }),
      transcript: next === 'chat' ? branch ?? rootView : nav.transcript });
  }
  function changeRecordScope(ref, afterRemoval = null) {
    clear();
    changeOrder(null);
    setRecordScope(ref);
    setInspect(false);
    const target = ref ?? afterRemoval ?? root;
    visit({ target, scope: null, table: target, view: 'list' }, Boolean(afterRemoval));
    if (ref) setDialog('filter');
  }
  function inspectNode(ref, move = false, showDetails = true) {
    setPreviewTable(null);
    visit({ target: ref, view });
    if (view === 'table' && currentTable) setFollowLocation('rail');
    if (move) { setMoving(ref); setInspect(false); }
    else if (showDetails) setInspect(true);
  }
  function showTablePreview(ref) {
    inspectNode(ref);
    setPreviewTable(refKey(ref));
  }
  async function save(ref, edit) {
    const result = await client.call('edit', { ref, edit });
    const next = result.target ?? (lines ? null : root);
    const renamedBranch = edit.action === 'rename' ? { from: ref, to: next } : null;
    const { movedBranch } = result.info;
    if (!movedBranch) onInfo(renamedBranch ? { ...result.info, renamedBranch } : result.info);
    setDraft(null);
    if (edit.action === 'append') {
      // select() follows the new row in the rebuilt order. A second lookup
      // in the old view could clear a search started after the dialog closed.
      if (request) {
        stopSearch();
        if (term === request.query.term) setTerm('');
      }
      setPins([]);
      select(next);
    } else if (containsRef(result.info.removedBranch, recordScope)) {
      changeRecordScope(null, next);
    } else {
      const scope = renamedBranch ? followRenamedBranch(nav.scope, renamedBranch) : nav.scope;
      const scopeAfter = movedBranch ? followMovedBranch(scope, movedBranch) : scope;
      const tablePatch = edit.action === 'remove' && tableKey === refKey(ref) ? { table: next ?? root } : {};
      visit({ target: movedBranch?.from ?? next, ...tablePatch, scope: containsRef(scopeAfter, next) ? scope : null }, true);
      if (edit.action === 'move') {
        if (movedBranch) onInfo(result.info);
        setMoving(null);
        setInspect(false);
        setFocus((value) => value + 1);
      }
      if (!next || edit.action === 'remove' && !ref.path.length) {
        setPins((current) => current.filter((row) => row !== ref.row));
      }
    }
    report(edit.action === 'move' ? t('已移动分支，可以撤销。', 'Branch moved. You can undo the change.') :
      t('已修改，下载即可保留。', 'Updated. Download a copy to keep your edits.'));
  }
  async function moveBranch(ref, destination, placement) {
    if (blocked || editLock.current) return;
    editLock.current = true;
    setBusy(true);
    try { await save(ref, { action: 'move', target: destination, placement }); }
    catch (error) { reportError(error); }
    finally { editLock.current = false; setBusy(false); }
  }
  async function edit(action, ref = selection.value?.ref) {
    if (blocked) return;
    if (action === 'append') { setDraft({ action, target: root, initial: '{\n  \n}', title: t('在末尾新增一条记录。', 'Add a record at the end of the file.') }); return; }
    if (!ref) return;
    const title = <>{lines && <>{recordLabel(ref.row, t, formatNumber)} · </>}<bdi dir="ltr">{pathLabel(ref.path)}</bdi></>;
    if (['add', 'rename', 'remove'].includes(action)) {
      setDraft({ action, target: ref, initial: 'null', title, kind: selection.value?.node.kind });
      return;
    }
    setBusy(true);
    try {
      const value = await client.call('describe', { ref, limit: 0, source: true, editDraft: action !== 'xml', expanded: action === 'xml' });
      const initial = action === 'xml' ? value.fullString : value.truncated ? '' : value.raw;
      if (initial == null) { report(t('内容太大，请选一段更小的内容。', 'Choose a smaller branch to edit.'), true); return; }
      setDraft({ action, target: value.ref, initial, title, kind: value.node.kind });
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }

  const compare = lines && pins.length > 1 && view === 'diagram';
  const graphReady = rootView && (view === 'diagram');
  const recordChat = record.value?.reading?.messages > 0 || !lines && selection.value?.reading?.messages > 0;
  const graphProps = { client, revision: info.revision, refocus: focus, selection: target, onInspect: inspectNode, onTable: showTablePreview,
    onEdit: (ref) => edit('set', ref), onCopyDrawing: !lines ? onCopyDrawing : undefined, drag, onMove: moveBranch, moving, font };
  const viewTitle = view === 'table' ? t('按表格阅读', 'Read as a table') : view === 'text' ? t('查看原文', 'Original text') :
    view === 'list' ? t('逐项阅读', 'Read item by item') : view === 'chat' ? t('按对话阅读', 'Conversation') :
      compare ? t('并排查看', 'Compare records') : t('树状图', 'Tree diagram');
  return <>
    <div className={'visual-reader' + (railOpen ? ' rail-open' : '')} dir={direction} style={{ '--rail-width': width + 'px' }}>
      <div className="reader-start">
        <Button icon={ClipboardPaste} variant="primary" className="paste-new-document" disabled={blocked} onClick={onPasteNew}>
          {t('粘贴新内容', 'Paste new content')}
        </Button>
        <ReaderViewChoices view={view} onChange={show} />
      </div>
      <aside className="record-rail" aria-label={t('文件导航', 'File navigation')}>
        <BrowseRail lines={lines} records={recordMode} diagram={view === 'diagram'} recordScope={recordScope}
          closeRecordScope={() => changeRecordScope(null)} total={total} available={state?.result?.available ?? total}
          rows={rows} target={target} pins={pins} togglePin={togglePin} pick={pick}
          term={term} setTerm={setTerm} submit={() => apply({ ...initialQuery, ...request?.query, term })} inputRef={inputRef}
          scan={state} sortState={orderState} query={request?.query} filter={() => setDialog('filter')} sort={() => setDialog('order')}
          clear={clear} cancel={stopSearch} cancelOrder={() => changeOrder(null)} offset={offset} setOffset={setOffset}
          jump={() => setDialog('jump')} close={() => setRailOpen(false)} order={appliedOrder} />
      </aside>
      <ResizeHandle label={t('调整导航宽度', 'Resize navigation')} size={width} update={setWidth} max={410} inverse={direction === 'rtl'} />
      <section className="visual-main" aria-label={t('文档内容', 'Document content')}>
        <div className="reader-topline">
          <div className="reader-workflows" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMobileActions(false);
          }} onKeyDown={(event) => {
            if (event.key === 'Escape' && mobileActions) { setMobileActions(false); mobileActionsButton.current?.focus(); }
          }}>
            <Button ref={mobileActionsButton} icon={Ellipsis} className="mobile-workflow-toggle" aria-expanded={mobileActions}
              onClick={() => setMobileActions(!mobileActions)}>{t('更多', 'More')}</Button>
            <div ref={mobileActionsMenu} className={'reader-workflow-controls' + (mobileActions ? ' is-open' : '')}>
            <Button icon={ArrowDownToLine} onClick={(event) => openFileTool('convert', event.currentTarget)}
              disabled={blocked || findingRecords || conversionWaitingForOrder}>
              {t('下载其他格式', 'Download another format')}
            </Button>
            <Button icon={Replace} onClick={(event) => openFileTool('batch', event.currentTarget)} disabled={blocked || lines && findingRecords}>
              {t('批量修改', 'Edit multiple values')}
            </Button>
            {lines ? <Button icon={ListChecks} onClick={() => { setMobileActions(false); setTerm(''); apply({ ...initialQuery, issue: 'issues' }); }}>
              {t('检查记录格式', 'Check record format')}
            </Button> : target && <Button icon={ListChecks} onClick={() => { setMobileActions(false); setDialog(generatesSchema ? 'schema-generate' : 'schema'); }}>
              {generatesSchema ? t('生成 JSON Schema', 'Generate JSON Schema') : t('按规则检查结构', 'Check against a schema')}
            </Button>}
            {(lines || target) && <Button icon={GitCompareArrows} onClick={(event) => openFileTool('diff', event.currentTarget)}>
              {t('比较内容差异', 'Compare differences')}
            </Button>}
            {lines && <>
              <Button icon={ListChecks} className="mobile-workflow-extra" onClick={() => { setMobileActions(false); setDialog('schema'); }}>
                {t('按规则检查结构', 'Check against a schema')}
              </Button>
              <Button icon={Plus} className="mobile-workflow-extra" disabled={blocked} onClick={() => { setMobileActions(false); void edit('append'); }}>
                {t('新增记录', 'Add a record')}
              </Button>
            </>}
            {lines && <div className="reading-menu" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(false); }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !menu) return;
                setMenu(false);
                event.currentTarget.querySelector('button').focus();
              }}>
                <IconButton icon={Ellipsis} label={t('更多', 'More')} aria-expanded={menu} onClick={() => setMenu(!menu)} />
                {menu && <div className="reader-dropdown">
                  <button onClick={() => { setMenu(false); setDialog('schema'); }} type="button"><ListChecks size={18} />
                    <span><strong>{t('按规则检查结构', 'Check against a schema')}</strong>
                      <small>{t('检查字段和内容类型是否符合要求', 'Check fields and value types against rules')}</small></span>
                  </button>
                  <button onClick={() => { setMenu(false); void edit('append'); }} disabled={blocked} type="button"><Plus size={18} />
                    <span><strong>{t('新增记录', 'Add a record')}</strong><small>{t('把新记录加到文件末尾', 'Append to the end of your file')}</small></span>
                  </button>
                </div>}
              </div>}
            </div>
            {(findingRecords || conversionWaitingForOrder) && <small role="status">{findingRecords ?
              t('正在查找…', 'Finding matches…') : t('正在排序…', 'Sorting…')}</small>}
          </div>
          <div className="reader-bar">
            <div className="reader-navigation">
              <IconButton icon={PanelLeft} className="open-rail" label={t('打开文件导航', 'Open file navigation')} aria-expanded={railOpen} onClick={() => setRailOpen(!railOpen)} />
              <IconButton icon={ArrowLeft} label={t('返回上一处', 'Go back')} disabled={!trail.index} onClick={() => navigate(-1)} />
              <IconButton icon={ArrowRight} className="forward-button" label={t('前往下一处', 'Go forward')}
                disabled={trail.index >= trail.list.length - 1} onClick={() => navigate(1)} />
              <h2>{viewTitle}</h2>
            </div>
            <div className="reader-actions">
              {recordChat && view !== 'chat' && !compare && <Button icon={MessageCircle} className="chat-action" onClick={() => show('chat', 'json', lines ? { row: target.row, path: [] } : target)}>
                {t('按对话读', 'Read as chat')}
              </Button>}
              {compare && <IconButton icon={GitCompareArrows} label={t('查看差异', 'Show differences')}
                onClick={(event) => openFileTool('diff-pins', event.currentTarget)} />}
              {lines && target && view === 'diagram' && <Button icon={SquareSplitHorizontal} className={pins.length ? 'active-tool' : ''} aria-pressed={Boolean(pins.length)}
                onClick={() => { setPins(pins.length ? [] : [target.row]); if (!pins.length) setRailOpen(true); }}>
                {pins.length ? t('结束并排', 'End comparison') : t('并排看', 'Compare')}
              </Button>}
            </div>
          </div>
        </div>
        {recordMode && view !== 'table' && rows.length > 0 && <div className="mobile-record-list">
          <select aria-label={t('记录', 'Records')} value={rows.find((row) => containsRef(row.ref, target))?.key ?? ''}
            onChange={(event) => pick(rows.find((row) => String(row.key) === event.target.value))}>
            {!rows.some((row) => containsRef(row.ref, target)) && <option value="" disabled>{t('记录', 'Records')}</option>}
            {rows.map((row) => <option key={row.key} value={row.key}>{rowName(row, t, formatNumber)}</option>)}
          </select>
        </div>}
        {(view === 'diagram' || view === 'table' || target?.path.length > 0 || nav.scope || lines) && <div className="reader-location">
          <span>{lines && target ? recordLabel(target.row, t, formatNumber) :
            t('整个文件', 'Entire file')}</span>
          {target?.path.map((part, index) => <span key={index}><ChevronRight size={13} />
            <button type="button" dir="auto" onClick={() => select({ ...target, path: target.path.slice(0, index + 1) })}>{itemName(part, t, formatNumber)}</button></span>)}
          {nav.scope && <button className="scope-link" type="button" onClick={() => select({ ...nav.scope, path: [] })}>{t('查看整棵树', 'Show the whole tree')}</button>}
        </div>}
        {moving && <div className="moving-notice"><Move size={16} /><span>{t('点一个目标分支，把选中的卡片移进去。', 'Choose a destination group to move this branch into.')}</span>
          <Button onClick={() => setMoving(null)}>{t('取消移动', 'Cancel move')}</Button></div>}
        <div className="reader-stage">
          <div className={'reader-body' + (compare ? ' comparing compare-' + pins.length : '')}>
            {graphReady && (compare ? pins.map((row) => <section className="tree-lane" key={row}
              aria-label={t('第 {count} 条记录的树图', 'Tree for record {count}', { count: formatNumber(row + 1) })}>
              <div className="lane-header"><bdi>{rowName(rows.find((entry) => entry.key === row) ?? { key: row }, t, formatNumber)}</bdi>
                <IconButton icon={X} label={t('将第 {count} 条记录移出比较', 'Remove record {count} from comparison', { count: formatNumber(row + 1) })}
                  onClick={() => togglePin(row)} /></div>
              <Graph {...graphProps} root={{ row, path: [] }} title={recordLabel(row, t, formatNumber)} compact />
            </section>) : <Graph {...graphProps} root={rootView} title={treeRootTitle} />)}
            {!rootView && <Empty icon={CircleAlert} title={filterKey ? t('没有符合条件的记录', 'No matching records') :
              t('没有可读的记录', 'There are no records yet')}
              action={lines && !filterKey && <Button icon={Plus} onClick={() => edit('append')}>{t('新增记录', 'Add a record')}</Button>} />}
            {view === 'list' && rootView && <Tree client={client} revision={info.revision} root={rootView} title={treeRootTitle} selected={target} previewCollections={!lines && !rootView.path.length}
              select={(ref) => inspectNode(ref)} onEdit={(ref) => edit('set', ref)} append={lines ? () => edit('append') : null} />}
            {view === 'table' && <Table client={client} fields={currentTable && (waiting || followLocation === 'record' && locating) ? {} : catalog}
              info={info} selected={target} records={Boolean(recordRef) && currentTable} revealSelection={revealTableSelection}
              select={(ref, showDetails) => inspectNode(ref, false, showDetails)} onEdit={(ref) => edit('set', ref)} tableRef={nav.table} preferences={tablePreference}
              onReadValue={(ref) => openLocation({ ref, view: 'text' })}
              setPreferences={(next) => setTablePreferences((previous) => ({ ...previous, [tableKey]: next }))}
              size={size} setSize={changeTableSize} offset={tableOffset} setOffset={setTableOffset}
              filterKey={currentTable ? filterKey : ''} orderToken={currentTable ? orderToken : undefined}
              globalSort={currentTable ? appliedOrder : undefined} onGlobalSort={currentTable ? changeOrder : undefined}
              onAdd={lines && nav.table.row === undefined ? () => edit('append') : null} />}
            {view === 'text' && <Source active={active} data={source} language={nav.lang} setLanguage={(lang) => visit({ lang })} edit={edit} report={report}
              signal={session.signal} copyOriginal={(ref) => client.call('copyOriginalSource', { ref, expectedRevision: info.revision })} />}
            {view === 'chat' && <Transcript client={client} target={nav.transcript} revision={info.revision} role={messageRole} setRole={setMessageRole}
              onSource={() => openLocation({ ref: nav.transcript, view: 'text' })} />}
          </div>
          {inspect && <aside className="detail-sheet" aria-label={t('选中内容', 'Selected content')}>
            <div className="sheet-top"><strong>{t('选中内容', 'Selected content')}</strong>
              <IconButton icon={X} label={t('关闭内容面板', 'Close details')} onClick={() => setInspect(false)} /></div>
            <Inspector active={active} details={selection} lines={lines} view={view === 'text' ? 'source' : view} report={report}
              select={(ref) => { inspectNode(ref); setFocus((value) => value + 1); }} edit={edit}
              show={(next, lang) => show(next === 'source' ? 'text' : next === 'tree' ? 'diagram' : next, lang)} writing={blocked}
              extra={selection.value && !isIssue(selection.value.node) && <>{previewTable === refKey(target) &&
                <TablePreview client={client} revision={info.revision} target={target} open={() => show('table', 'json', target)} />}
                <div className="inspect-extra">
                {isBranch(selection.value.node) && <>
                  <Button icon={Table2} onClick={() => show('table', 'json', target)}>{t('把这个分支当表格看', 'Read this branch as a table')}</Button>
                  {!lines && selection.value.node.kind === 'array' && selection.value.node.table && refKey(target) !== recordKey &&
                    <Button icon={ListChecks} onClick={() => changeRecordScope(target)}>{t('筛选这个数组', 'Filter this array')}</Button>}
                  {target.path.length > 0 && <Button icon={GitFork} onClick={() => { setInspect(false); visit({ scope: target, view: 'diagram' }); }}>
                    {t('只看这一支', 'Focus this branch')}
                  </Button>}
                </>}
                {selection.value.reading?.messages > 0 && <Button icon={MessageCircle} onClick={() => show('chat', 'json', target)}>{t('按对话读', 'Read as chat')}</Button>}
                {target.path.length > 0 && <Button icon={Move} onClick={() => { setMoving(target); setInspect(false); show('diagram'); }}>
                  {t('移动到另一个分支', 'Move to another branch')}
                </Button>}
              </div></>} />
          </aside>}
        </div>
      </section>
    </div>
    {active && <>
      {draft && <EditDialog draft={draft} session={session} onDraftChange={onDraftChange} close={() => setDraft(null)}
        save={save} repair={(text) => client.call('repair', { text })} />}
      {dialog === 'filter' && <FilterDialog query={{ ...initialQuery, ...request?.query, term }} fields={fields.value?.columns ?? []} lines={lines} records={recordMode}
        chats={recordChat || fields.value?.columns.some(({ path }) => path.length === 1 && path[0] === 'messages')}
        onApply={apply} onClose={() => setDialog(null)} />}
      {dialog === 'order' && <OrderDialog order={order} fields={fields.value?.columns ?? []} onApply={changeOrder} onClose={() => setDialog(null)} />}
      {dialog === 'jump' && <JumpDialog lines={lines} findLocation={findLocation} openLocation={openLocation} onClose={() => setDialog(null)} />}
      {(dialog === 'batch' || dialog === 'convert') && <FileTools initial={dialog} client={client} info={info} target={target} recordRef={recordRef}
        filtered={Boolean(filterKey)} orderToken={orderToken} onInfo={onInfo} onClose={closeFileTool} report={report} />}
      {(dialog === 'diff' || dialog === 'diff-pins') && <DiffDialog client={client} lines={lines} selected={target}
        rows={dialog === 'diff-pins' ? pins : []} fileName={info.name}
        close={closeFileTool} go={(ref) => { closeFileTool(); select(ref, 'diagram'); }} />}
      {(dialog === 'schema' || dialog === 'schema-generate') && <SchemaDialog client={client} target={target}
        showSyntaxResult={session.initialAction === 'schema' && !lines && !target?.path?.length}
        lines={lines} go={(ref, nextView) => openLocation({ ref, view: nextView })}
        generateOnly={dialog === 'schema-generate'} close={() => setDialog(null)} />}
    </>}
  </>;
}

function JumpDialog({ lines, findLocation, openLocation, onClose }) {
  const { t, direction, formatNumber } = useLanguage();
  const [value, setValue] = useState('');
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);
  const input = useRef(null);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  function dismiss() { active.current = false; onClose(); }
  async function submit(event) {
    event.preventDefault();
    if (!value.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      const found = await findLocation(value);
      if (active.current) openLocation(found);
    } catch (failure) {
      if (active.current && failure.name !== 'AbortError') setError(failure);
    } finally {
      if (active.current) setPending(false);
    }
  }
  return <Dialog className="structured-dialog" dir={direction} initialFocus={input}
    title={lines ? t('跳转到记录或字段', 'Jump to a record or field') : t('跳转到字段', 'Jump to a field')} dismiss={dismiss}>
    <form onSubmit={submit}>
      <label className="field">{lines ? t('记录编号或当前记录的字段', 'Record number or field in the current record') : t('字段名称或路径', 'Field name or path')}
        <input ref={input} dir="ltr" readOnly={pending} aria-invalid={Boolean(error) || undefined} value={value}
          onChange={(event) => { setValue(event.target.value); setError(null); }}
          placeholder={lines ? t('例如 {count} 或 预算.餐饮', 'For example, {count} or budget.meals', { count: formatNumber(200) }) :
            t('例如 养护.浇水', 'For example, care.watering')} />
      </label>
      {pending && <Loader>{t('正在准备…', 'Preparing…')}</Loader>}
      {error && <div role="alert" className="error-text structured-error"><ReaderFailure error={error}
        fallback={t('无法找到这个位置。', 'Could not find this location.')} /></div>}
      <div className="dialog-actions"><Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <button className="button primary" type="submit" disabled={pending || !value.trim()}>{t('前往', 'Jump')}</button></div>
    </form>
  </Dialog>;
}
