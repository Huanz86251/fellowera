import { previewPrefix } from '../shared/text-segments.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Archive, FolderOpen, HardDrive, LayoutTemplate, Plus, Trash2, Workflow } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, IconButton, Loader, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { bookFormat } from '../spreadsheet/format.js';
import Diagram from './Diagram.jsx';
import { DrawingFind } from './DrawingFind.jsx';
import { ReplaceDrawingText } from './ReplaceDrawingText.jsx';
import { BuiltInTemplateCard, TemplateDialog } from './StudioPanels.jsx';
import { applyDrawingReplacement } from './drawing-replace.js';
import { drawingHistory, hasSharedDrawingHistory, reconcileDrawingHistories, reduceDrawingHistory,
  stepSharedDrawingHistory } from './drawing-history.js';
import { DrawingImportDialog } from './DrawingImportDialog.jsx';
import { drawingImageSource, drawingImageType, externalDrawingFormat } from './external-drawing.js';
import { withBackgroundLayers } from './background.js';
import { defaultDiagramLayers, maxDiagramLayers, savedDiagramLayers } from './layers.js';
import { emptyFigurePanels } from './panels.js';
import { describeDiagramObjectCapacity, maxDiagramObjects } from './model.js';
import { mermaidFile } from './mermaid-source.js';
import { markdownOutlineFile } from './outline-format.js';
import { graphmlFile } from './graphml-format.js';
import { changePreferences, listLocalDrawings, loadLocalDrawing, openDrawingStore, removeLocalDrawing, saveLocalDrawings } from './local-store.js';
import { imageFile, localId, prepareImage, referencedAssets } from './media.js';
import { drawingIntakeAccept } from './intake-types.js';
import { inlineLabelResult, readInlineLabelDraft, removeInlineLabelDraft, resumeInlineLabelDraft } from './inline-label-recovery.js';
import { boardContent, changeDiagramPages, cleanPageName, documentAssets, firstPageId, maxDiagramPages, maxPageName, pageBackgrounds, projectPages } from './pages.js';
import { drawingPageDestination } from './page-links.js';
import { displayName, drawingFile, exportName, openDrawingFile, packDrawingFile, storageBudget } from './project-file.js';
import { diagramTemplates } from './templates.js';

const initial = { records: [], bytes: 0, preferences: {} };
const featuredTemplates = ['experiment', 'swimlanes', 'approval'].map((id) => diagramTemplates.find((template) => template.id === id));

function projectActionName(name, direction) {
  // Strip embedded direction controls so the title cannot end the label's isolate.
  const label = name.replace(/\p{Bidi_Control}/gu, '');
  return direction === 'rtl' || /[^\x20-\x7e]/u.test(label) ? '\u2068' + label + '\u2069' : label;
}

function replacePageBoard({ dimensionScale: previousScale, ...page }, board) {
  return { ...page, ...boardContent(board) };
}

function projectSnapshot(context, draft) {
  const { pages, activePageId, paged } = context;
  const boards = draft ? pages.map((page) => page.id === activePageId ? replacePageBoard(page, draft) : page) : pages;
  const contents = paged ? { pages: boards, activePageId } : boardContent(boards[0]);
  const assets = draft ? new Map([...context.assets, ...draft.assets]) : context.assets;
  return { kind: 'project', name: draft?.name ?? context.name, ...contents, assets };
}

function templateBoard(board, backgrounds, t) {
  const combined = withBackgroundLayers(board, backgrounds, t('底图', 'Background'));
  if (combined.objects.length > maxDiagramObjects || combined.layers?.length > maxDiagramLayers) {
    throw new Error(t('底图与页面内容超过单页模板容量。可下载可编辑图稿来保留全部页面。',
      'The background and page exceed the single-page template capacity. Download the editable project to keep every page.'));
  }
  return combined;
}

export default function DrawingHub({ session, onDirty, report, intakeRef, projectControls, onProjectChange }) {
  const { t, direction, formatNumber, locale } = useLanguage();
  const [library, setLibrary] = useState(initial);
  const [ready, setReady] = useState(false);
  const [active, setActive] = useState(null);
  const [pageInfo, setPageInfo] = useState(null);
  const [saving, setSaving] = useState(null);
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState(null);
  const [leavePending, setLeavePending] = useState(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [drawingSource, setDrawingSource] = useState(null);
  const [findPages, setFindPages] = useState(null);
  const [replacement, setReplacement] = useState(null);
  const [findTarget, setFindTarget] = useState(null);
  const [formatClipboard, setFormatClipboard] = useState(null);
  const [drawingClipboard, setDrawingClipboard] = useState(null);
  const [retryDownloadId, setRetryDownloadId] = useState(null);
  const [findInput, requestFindFocus] = useFocusRequest();
  const [findButton, requestFindButtonFocus] = useFocusRequest();
  const [retryDownload, requestRetryDownloadFocus] = useFocusRequest();
  const [pendingDownloadButton, focusPendingDownload] = useFocusRequest();
  const pendingDownload = useRef(null);
  const database = useRef(null);
  const areaInput = useRef(null);
  const templatePicker = useRef(null);
  const chooser = useRef(null);
  const capture = useRef(null);
  const owner = useRef(null);
  const intake = useRef(null);
  const running = useRef(false);
  const live = useRef(true);
  const stateRef = useRef({ library, onDirty, onProjectChange, report, t });
  stateRef.current = { library, onDirty, onProjectChange, report, t };
  const conflictMessage = t('另一个标签页改过这个项目。', 'Another tab changed this project.');

  const pageName = (index) => t('第 {page} 页', 'Page {page}', { page: index });
  function describePages(context) {
    const byId = new Map(context.pages.map((page) => [page.id, page]));
    const backgrounds = pageBackgrounds(byId, context.activePageId);
    const backgroundAssets = new Map([...documentAssets({ pages: backgrounds })].map((id) => [id, context.assets.get(id)]));
    setPageInfo({ pages: context.pages.map(({ id, name, backgroundPageId }) => ({ id, name, backgroundPageId })),
      activeId: context.activePageId, paged: context.paged, previousLinkPage: context.linkHistory.at(-1), backgrounds, backgroundAssets });
  }

  function hasIncomingPageLinks(targetId) {
    const pages = owner.current?.pages ?? [];
    const byId = new Map(pages.map((page) => [page.id, page]));
    return pages.some(({ id, objects }) => id !== targetId &&
      objects.some((item) => drawingPageDestination(item, id, byId)?.id === targetId));
  }

  function mountPage(context, { focusPages = false, focusCanvas = false, selection, initialTemplate, labelDraft, pendingPen } = {}) {
    // Unfinished paths live with their open project and page, outside the saved drawing and history.
    if (pendingPen && context.pages.some(({ id }) => id === pendingPen.pageId)) {
      context.penDrafts.set(pendingPen.pageId, pendingPen.draft);
    }
    context.pageController?.abort();
    context.pageController = new AbortController();
    context.pageSignal = AbortSignal.any([context.controller.signal, context.pageController.signal, session.signal]);
    const page = context.pages.find(({ id }) => id === context.activePageId);
    const penDraft = context.penDrafts.get(page.id);
    context.penDrafts.delete(page.id);
    const memory = context.history.get(page.id);
    context.history.delete(page.id);
    const ordinary = [...context.history].filter(([, { history }]) => !hasSharedDrawingHistory(history));
    for (const [id] of ordinary.slice(0, Math.max(0, ordinary.length - 8))) context.history.delete(id);
    const assets = new Map([...referencedAssets(page.objects)].map((key) => [key, context.assets.get(key)]));
    for (const [key, asset] of memory?.assets ?? []) assets.set(key, asset);
    setActive({ ...boardContent(page), name: context.name, id: context.id, pageId: page.id, assets, history: memory?.history,
      revision: context.revision || Number(context.paged), signal: context.pageSignal, focusPages, focusCanvas, selection, initialTemplate, labelDraft, penDraft, mount: ++context.mount });
    describePages(context);
  }

  function activate(record, focusPages = false, initialTemplate, labelDraft) {
    dismissTemplates();
    resetPendingSave();
    setReplacement(null);
    setFindPages(null);
    setFindTarget(null);
    owner.current?.controller.abort();
    const context = {
      id: record.id ?? localId(), name: record.name, revision: record.revision ?? 0, assets: record.assets,
      pages: projectPages(record, pageName(1)), activePageId: record.activePageId ?? firstPageId, paged: Boolean(record.pages),
      history: new Map(), penDrafts: new Map(), linkHistory: [], mount: 0, editOrder: 0, controller: new AbortController(),
    };
    if (inlineLabelResult(labelDraft, record)) {
      removeInlineLabelDraft(window, context.id);
      labelDraft = null;
    }
    if (labelDraft && context.pages.some(({ id }) => id === labelDraft.pageId)) context.activePageId = labelDraft.pageId;
    owner.current = context;
    mountPage(context, { focusPages, focusCanvas: Boolean(initialTemplate), initialTemplate, labelDraft });
    setSaving(context.revision ? 'saved' : null);
    stateRef.current.onDirty(false);
    stateRef.current.onProjectChange?.(context.revision ? context.id : null);
    if (context.revision && database.current) void changePreferences(database.current, { lastProject: context.id }).catch(() => {});
    if (!context.revision && context.paged) persist(context, projectSnapshot(context));
  }

  function activateBlank(initialTemplate, name = t('未命名绘图', 'Untitled drawing')) {
    activate({ name, objects: [], settings: {}, assets: new Map() }, false, initialTemplate);
  }

  function openTemplates() {
    templatePicker.current = {};
    setTemplatesOpen(true);
  }

  function dismissTemplates() {
    templatePicker.current = null;
    setTemplatesOpen(false);
  }

  function startSavedTemplate(id, repeat) {
    const picker = templatePicker.current;
    return action(async () => {
      const entry = await loadLocalDrawing(requireStore(), id);
      session.signal.throwIfAborted();
      if (templatePicker.current === picker) activateBlank({ entry, repeat });
    });
  }

  useEffect(() => {
    live.current = true;
    let cancelled = false;
    const projectId = session.diagram?.projectId;
    if (!session.diagram?.resume) stateRef.current.onProjectChange?.(null);
    const unavailable = () => report(t('此本地绘图不可用。', 'This local drawing is unavailable.'), true);
    async function open() {
      try {
        const db = await openDrawingStore();
        if (cancelled || session.signal.aborted) { db.close(); return; }
        database.current = db;
        const latest = await listLocalDrawings(db);
        if (cancelled) return;
        setLibrary(latest);
        if (session.diagram?.resume && !session.diagram.file) {
          const previous = projectId ?? latest.preferences.lastProject;
          if (latest.records.some(({ id, kind }) => id === previous && kind === 'project')) {
            const project = await loadLocalDrawing(db, previous);
            if (!cancelled) activate(project, false, undefined, projectId === project.id ? resumeInlineLabelDraft(window, project.id) : null);
          } else if (projectId != null) {
            unavailable();
          }
        }
      } catch {
        if (!cancelled) {
          setSaving('unavailable');
          if (projectId != null) unavailable();
        }
      } finally { if (!cancelled) setReady(true); }
      if (!cancelled && session.diagram?.file) {
        const { file, image } = session.diagram;
        if (image) setDrawingSource({ file, format: image.format, located: image });
        else routeFiles([file]);
      }
    }
    void open();
    return () => {
      cancelled = true;
      live.current = false;
      owner.current?.controller.abort();
      const db = database.current;
      database.current = null;
      db?.close();
    };
  }, [session]);

  useEffect(() => {
    if (!ready || active) return;
    const controller = new AbortController();
    let frame;
    let reading = false;
    let trailing = false;
    let lastRefresh;
    function refresh() {
      if (controller.signal.aborted || document.hidden || owner.current) return;
      if (reading) { trailing = true; return; }
      if (frame === undefined) frame = requestAnimationFrame(readDirectory);
    }
    async function readDirectory() {
      frame = undefined;
      const db = database.current;
      if (!db || owner.current || document.hidden || session.signal.aborted) return;
      const before = stateRef.current.library;
      reading = true;
      try {
        const latest = await listLocalDrawings(db);
        if (!controller.signal.aborted && !session.signal.aborted && database.current === db && !owner.current) {
          // A trailing read can start before React renders the first refresh.
          const previousRefresh = lastRefresh;
          lastRefresh = latest;
          setLibrary((current) => current === before || current === previousRefresh ? latest : current);
        }
      } catch { /* Keep the last known gallery when a foreground read fails. */ }
      finally {
        reading = false;
        if (trailing) { trailing = false; refresh(); }
      }
    }
    const options = { signal: controller.signal };
    window.addEventListener('focus', refresh, options);
    window.addEventListener('pageshow', refresh, options);
    document.addEventListener('visibilitychange', refresh, options);
    return () => { controller.abort(); if (frame !== undefined) cancelAnimationFrame(frame); };
  }, [ready, active, session]);

  function indicate(context, state) {
    if (live.current && owner.current === context) {
      setSaving(state);
      stateRef.current.onDirty(['quota', 'conflict', 'unavailable', 'failed'].includes(state) &&
        Boolean(context.latest?.pages || context.latest?.objects?.length || context.latest?.layers?.length || context.latest?.panels?.length || context.revision));
    }
  }

  const flush = useCallback((context) => {
    if (context.task) return context.task;
    if (!database.current) { indicate(context, 'unavailable'); return Promise.resolve(false); }
    context.task = (async () => {
      while (context.pending) {
        const snapshot = context.pending;
        context.pending = null;
        indicate(context, 'saving');
        try {
          const firstSave = !context.revision;
          const saved = await saveLocalDrawings(database.current, [{ ...snapshot, id: context.id, kind: 'project', revision: context.revision }], snapshot.assets, { last: true });
          context.revision = saved.headers[0].revision;
          if (inlineLabelResult(readInlineLabelDraft(window, context.id), snapshot)) removeInlineLabelDraft(window, context.id);
          if (live.current) {
            setLibrary(saved);
            if (firstSave && owner.current === context) stateRef.current.onProjectChange?.(context.id);
          }
        } catch (error) {
          context.pending ??= snapshot;
          indicate(context, error.name === 'QuotaExceededError' ? 'quota' : error.name === 'VersionError' ? 'conflict' : 'failed');
          if (live.current && database.current) {
            try { setLibrary(await listLocalDrawings(database.current)); } catch { /* Keep the last known library. */ }
          }
          return false;
        }
      }
      indicate(context, 'saved');
      return true;
    })().finally(() => { context.task = null; });
    return context.task;
  }, []);

  const persist = useCallback((context, record) => {
    const used = documentAssets(record);
    context.assets = new Map([...record.assets].filter(([id]) => used.has(id)));
    context.latest = context.pending = { ...record, assets: context.assets };
    void flush(context);
  }, [flush]);

  const saveSnapshot = useCallback((snapshot, signal) => {
    const context = owner.current;
    if (!context || signal.aborted || signal !== context.pageSignal) return;
    const record = projectSnapshot(context, snapshot);
    context.pages = record.pages ?? [replacePageBoard(context.pages[0], snapshot)];
    context.name = snapshot.name;
    setFindPages((current) => current && (current.length !== context.pages.length || context.pages.some((page, index) => {
      const prior = current[index];
      return prior.id !== page.id || prior.name !== page.name || prior.objects !== page.objects || prior.layers !== page.layers;
    })) ? context.pages : current);
    persist(context, record);
  }, [persist]);

  function editPages(action) {
    const context = owner.current;
    if (!context || context.pageSignal.aborted) return;
    const cached = capture.current?.({ applyLabel: true });
    if (cached === null) return;
    const activeId = context.activePageId;
    if (action.type === 'add') {
      let index = context.pages.length + 1;
      while (context.pages.some(({ name }) => name === pageName(index))) index++;
      action = { ...action, name: pageName(index) };
    } else if (action.type === 'duplicate') {
      const page = context.pages.find(({ id }) => id === activeId);
      const suffix = t(' 副本', ' copy');
      action = { ...action, name: cleanPageName(previewPrefix(page.name, maxPageName - suffix.length) + suffix) };
    }
    const { type } = action;
    if (type === 'follow' || type === 'back') {
      action = { type: 'open', id: type === 'back' ? context.linkHistory.at(-1) : action.id };
    }
    const next = changeDiagramPages(context.pages, activeId, action);
    if (!next) return;
    if (type === 'follow') context.linkHistory = [...context.linkHistory, activeId].slice(-maxDiagramPages);
    else if (type === 'back') context.linkHistory.pop();
    else if (activeId !== next.activePageId) context.linkHistory = [];
    context.pages = next.pages;
    context.activePageId = next.activePageId;
    context.paged = true;
    if (activeId !== next.activePageId) {
      context.history.delete(activeId);
      if (action.type !== 'remove' && (cached?.history.past.length || cached?.history.future.length)) {
        const { history, selection, assets } = cached;
        context.history.set(activeId, { history, selection, assets });
      }
      if ([...context.history.values()].some(({ history }) => hasSharedDrawingHistory(history))) {
        const histories = new Map([...context.history].map(([id, { history }]) => [id, history]));
        reconcileDrawingHistories(histories);
        for (const [id, history] of histories) context.history.get(id).history = history;
      }
      mountPage(context, { focusPages: action.focus !== false, pendingPen: cached?.pendingPen });
    } else describePages(context);
    setFindPages((current) => current ? context.pages : null);
    persist(context, projectSnapshot(context));
  }

  const openFind = useCallback(() => {
    capture.current?.();
    const context = owner.current;
    if (!context) return;
    setFindPages(context.pages);
    requestFindFocus();
  }, [requestFindFocus]);

  const clearFindTarget = useCallback(() => setFindTarget(null), []);

  function closeFind() {
    setFindPages(null);
    clearFindTarget();
    requestFindButtonFocus();
  }

  function revealFindTarget(match) {
    const context = owner.current;
    if (!context?.pages.some(({ id }) => id === match.pageId)) return;
    if (match.pageId !== context.activePageId) editPages({ type: 'open', id: match.pageId, focus: false });
    setFindTarget({ pageId: match.pageId, itemId: match.itemId });
  }

  const openReplace = useCallback((text = '') => {
    const cached = capture.current?.();
    const context = owner.current;
    if (!context || !cached || context.pageSignal.aborted) return;
    setReplacement({ projectId: context.id, pageId: context.activePageId, pages: context.pages,
      selection: new Set(cached.selection), text, returnToFind: Boolean(findPages) });
  }, [findPages]);

  const nextEditOrder = useCallback(() => ++owner.current.editOrder, []);

  function drawingHistories(context, current) {
    const histories = new Map([...context.history].map(([id, { history }]) => [id, history]));
    histories.set(context.activePageId, current.history);
    return histories;
  }

  function installDrawingHistories(context, current, histories, pageId, focusCanvas) {
    const before = context.activePageId;
    context.history = new Map([...histories].map(([id, history]) => [id, { history,
      assets: id === before ? current.assets : context.history.get(id)?.assets }]));
    context.pages = context.pages.map((page) => {
      const board = histories.get(page.id)?.board;
      if (!board || page.objects === board.objects && page.layers === savedDiagramLayers(board.layers) &&
          page.panels === (board.panels.length ? board.panels : undefined) && page.dimensionScale === board.dimensionScale) return page;
      return { ...page, objects: board.objects, layers: savedDiagramLayers(board.layers),
        panels: board.panels.length ? board.panels : undefined, dimensionScale: board.dimensionScale };
    });
    context.activePageId = pageId;
    if (pageId !== before) context.linkHistory = [];
    setFindPages((snapshot) => snapshot ? context.pages : null);
    mountPage(context, { focusCanvas, selection: pageId === before ? current.selection : undefined, pendingPen: current.pendingPen });
    persist(context, projectSnapshot(context));
  }

  function applyReplacement(changes) {
    const context = owner.current;
    if (!context || replacement?.projectId !== context.id || context.pageSignal.aborted || !changes.length) return false;
    const current = capture.current?.();
    if (!current) return false;
    const changed = applyDrawingReplacement(context.pages, changes);
    if (!changed?.size) return false;
    const histories = drawingHistories(context, current);
    const order = nextEditOrder();
    const pageIds = [...changed.keys()];
    const bytes = changes.reduce((size, { before, after }) => size + (before.length + after.length) * 2, 0);
    const edit = { order, group: pageIds.length > 1 ? { order, pageIds, bytes } : undefined };
    for (const page of context.pages) {
      if (!changed.has(page.id)) continue;
      const history = histories.get(page.id) ?? drawingHistory({ objects: page.objects,
        layers: page.layers ?? defaultDiagramLayers, panels: page.panels ?? emptyFigurePanels, dimensionScale: page.dimensionScale });
      histories.set(page.id, reduceDrawingHistory(history, { type: 'commit', board: { ...history.board, objects: changed.get(page.id), edit } }));
    }
    reconcileDrawingHistories(histories);
    const pageId = changed.has(context.activePageId) ? context.activePageId : pageIds[0];
    installDrawingHistories(context, current, histories, pageId, !replacement.returnToFind);
    setReplacement(null);
    clearFindTarget();
    stateRef.current.report(t('已应用所选文字替换。', 'Applied the selected text replacements.'));
    return true;
  }

  function stepTogether(direction) {
    const context = owner.current;
    const current = capture.current?.();
    if (!context || !current || context.pageSignal.aborted) return;
    const histories = drawingHistories(context, current);
    const pageId = stepSharedDrawingHistory(histories, context.activePageId, direction);
    installDrawingHistories(context, current, histories, pageId, true);
  }

  async function action(operation) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await operation(); }
    catch (error) {
      if (error.name === 'AbortError') return;
      if (error.sourceIssue?.capacity) {
        report(describeDiagramObjectCapacity(t, formatNumber, error.sourceIssue.capacity), true);
        return;
      }
      const eq = error.name === 'QuotaExceededError';
      report(eq ? t('本地空间不足。可下载备份或删除旧项目。', 'Local storage is full. Download a backup or delete a project.') : error.message, true);
    } finally { running.current = false; if (live.current) setBusy(false); }
  }

  function requireStore() {
    if (!database.current) throw new Error(t('浏览器没有提供本地存储。当前绘图可以下载。', 'Local storage is unavailable. You can download the drawing.'));
    return database.current;
  }

  async function finishProject() {
    if (capture.current?.({ applyLabel: true }) === null) return null;
    return !owner.current || flush(owner.current);
  }

  function resetPendingSave(open = false) {
    pendingDownload.current?.abort();
    pendingDownload.current = null;
    setLeavePending(open ? {} : null);
  }

  async function showProjectList() {
    resetPendingSave();
    owner.current?.controller.abort();
    owner.current = null;
    setActive(null);
    setPageInfo(null);
    setFindPages(null);
    setReplacement(null);
    setFindTarget(null);
    setSaving(null);
    onDirty(false);
    stateRef.current.onProjectChange?.(null);
    if (database.current) setLibrary(await listLocalDrawings(database.current));
  }

  async function park() {
    const saved = await finishProject();
    if (saved === null) return;
    if (!saved) { resetPendingSave(true); return; }
    await showProjectList();
  }

  async function importPortable(file, makeTemplate = false) {
    await action(async () => {
      const opened = await openDrawingFile(file, session.signal);
      if (opened.type === 'project' && !makeTemplate) {
        const saved = await finishProject();
        if (saved === null) return;
        if (!saved) { resetPendingSave(true); return; }
        activate({ ...opened.entries[0], assets: opened.assets });
        return;
      }
      const items = opened.type === 'project' ? opened.entries.map((entry) => {
        const byId = new Map((entry.pages ?? []).map((page) => [page.id, page]));
        const board = boardContent(byId.get(entry.activePageId) ?? entry);
        return { kind: 'template', name: entry.name, ...templateBoard(board, pageBackgrounds(byId, entry.activePageId), t) };
      }) : opened.entries;
      const saved = await saveLocalDrawings(requireStore(), items, opened.assets, { favorites: opened.favorites });
      setLibrary(saved);
      report(t('已导入到本地图形和模板库。', 'Imported into the local shape and template library.'));
    });
  }

  function canvasFiles(files, point, preparedImage) {
    if (!owner.current) {
      intake.current = { files, point, preparedImage };
      // Carry the source name only when creating a project, never on insert.
      const base = files.length === 1 && files[0].name.replace(/\.[^.]+$/u, '').replace(/[\p{Bidi_Control}\p{Cc}]/gu, '');
      activateBlank(undefined, displayName(base, t('未命名绘图', 'Untitled drawing')));
      return true;
    }
    return chooser.current?.files(files, point, preparedImage);
  }

  function openImportedDrawing(project) {
    return action(async () => {
      const saved = await finishProject();
      if (!saved) {
        const openError = saved === null ? t('取消导入后，请完成当前文字编辑。', 'Cancel the import to finish editing the label.') :
          t('当前绘图还未保存。可取消导入，先下载或重试本地保存。',
            'The current drawing is pending a save. Cancel the import to download it or retry saving.');
        setDrawingSource((pending) => pending && { ...pending, openError });
        return;
      }
      session.signal.throwIfAborted();
      activate(project, true);
      setDrawingSource(null);
    });
  }

  function insertImportedDrawing(project, point) {
    if (chooser.current?.drawing(project, point)) setDrawingSource(null);
    else setDrawingSource((pending) => pending && { ...pending, openError: t(
      '当前页无法放入这些对象。请选择「{open}」单独打开文件。',
      'The current page cannot fit these items. Choose “{open}” to open the file separately.',
      { open: t('打开为新绘图', 'Open as new drawing') }) });
  }

  function insertReviewedImage() {
    const source = drawingSource;
    return action(async () => {
      let failure;
      try {
        const image = await prepareImage(source.file, session.signal);
        if (await canvasFiles([source.file], source.point, image)) {
          setDrawingSource(null);
          return;
        }
        failure = t('当前页无法放入图片。请检查图层或画布容量。', 'The current page cannot fit the image. Check its layers or available space.');
      } catch {
        session.signal.throwIfAborted();
        failure = t('无法将原图转换为图片。可查看可编辑预览，或在原编辑器中导出为 PNG。',
          'Could not convert the original to an image. Review the editable drawing or export a PNG from the source editor.');
      }
      setDrawingSource((pending) => pending === source ? { ...pending, openError: failure } : pending);
    });
  }

  const routeFiles = useCallback((files, point) => {
    if (files.length === 1 && drawingFile(files[0].name)) { void importPortable(files[0]); return true; }
    const single = ({ name }) => {
      const format = externalDrawingFormat(name);
      return format && format !== 'svg' || mermaidFile(name) || graphmlFile(name) || markdownOutlineFile(name);
    };
    if (!files.length || !files.every((file) => single(file) || imageFile(file) || bookFormat(file.name))) return false;
    if (files.length > 1 && files.some(single)) {
      report(t('每次请选择一个绘图或提纲文件。', 'Choose one drawing or outline file at a time.'), true);
      return true;
    }
    const file = files[0];
    const format = externalDrawingFormat(file.name);
    if (files.length === 1 && format && (format === 'visio' || !drawingImageType(file))) {
      setDrawingSource({ file, format, point });
      return true;
    }
    if (files.some(drawingImageType)) {
      void action(async () => {
        for (const file of files) {
          if (!drawingImageType(file)) continue;
          const located = await drawingImageSource(file, session.signal, externalDrawingFormat(file.name));
          if (!located) continue;
          if (files.length > 1 && located.format === 'svg') continue;
          if (files.length > 1) {
            report(t('每次请选择一张带有可编辑图稿的图片。', 'Choose one image containing an editable drawing at a time.'), true);
            return;
          }
          setDrawingSource({ file, format: located.format, located, point });
          return;
        }
        session.signal.throwIfAborted();
        canvasFiles(files, point);
      });
    } else canvasFiles(files, point);
    return true;
  }, [session, ready, t, report]);

  useEffect(() => {
    intakeRef.current = routeFiles;
    return () => { if (intakeRef.current === routeFiles) intakeRef.current = null; };
  }, [intakeRef, routeFiles]);
  useEffect(() => {
    const controls = { finish: finishProject, show: () => { if (owner.current) void action(park); } };
    projectControls.current = controls;
    return () => { if (projectControls.current === controls) projectControls.current = null; };
  });

  async function download(kind, items, assets, name, signal = session.signal, onProgress) {
    signal.throwIfAborted();
    const extension = { project: 'strata-diagram', template: 'strata-template', library: 'strata-library' }[kind];
    const used = new Set(items.flatMap((item) => [...documentAssets(item)]));
    const bytes = [...used].reduce((sum, id) => sum + (assets.get(id)?.blob.size ?? 0), 0);
    const filename = `${exportName(name)}.${extension}`;
    const delivery = await saveCopy(filename, bytes, () => packDrawingFile(kind, items, assets, library.preferences, signal, onProgress), signal);
    return { filename, delivery };
  }

  async function downloadPendingDrawing(trigger) {
    if (running.current || pendingDownload.current) return;
    const context = owner.current;
    const record = context?.latest;
    if (!record) { setLeavePending({ error: true }); return; }
    const controller = new AbortController();
    pendingDownload.current = controller;
    const signal = AbortSignal.any([controller.signal, context.controller.signal, session.signal]);
    const doc = trigger.ownerDocument;
    const hadFocus = doc.activeElement === trigger;
    setLeavePending({ downloading: true });
    const updateProgress = (progress) => {
      if (signal.aborted || !Number.isFinite(progress.max)) return;
      setLeavePending((current) => pendingDownload.current === controller && current?.downloading ? { ...current, progress } : current);
    };
    let outcome;
    try {
      outcome = { download: await download('project', [record], record.assets, record.name, signal, updateProgress) };
    } catch (error) {
      outcome = { error: error?.name !== 'AbortError' };
    }
    if (pendingDownload.current !== controller) return;
    pendingDownload.current = null;
    if (signal.aborted) return;
    setLeavePending(outcome);
    if (hadFocus && trigger.isConnected && doc.hasFocus() && doc.activeElement === doc.body) focusPendingDownload();
  }

  async function downloadEntry(header, galleryButton) {
    const ownerDocument = galleryButton?.ownerDocument;
    const hadFocus = Boolean(galleryButton && ownerDocument.activeElement === galleryButton);
    let refreshed = false;
    await action(async () => {
      const db = requireStore();
      const record = await loadLocalDrawing(db, header.id);
      if (galleryButton && record.revision !== header.revision) {
        const latest = await listLocalDrawings(db);
        if (session.signal.aborted || database.current !== db || owner.current) return;
        setLibrary(latest);
        refreshed = true;
        report(conflictMessage, true);
        return;
      }
      await download(record.kind, [record], record.assets, record.name);
    });
    if (refreshed && hadFocus && ownerDocument.activeElement === ownerDocument.body) {
      setRetryDownloadId(header.id);
      requestRetryDownloadFocus();
    }
  }

  function backupLibrary() {
    return action(async () => {
      const entries = [];
      const assets = new Map();
      for (const { id, kind } of library.records) {
        if (kind === 'project') continue;
        const record = await loadLocalDrawing(requireStore(), id);
        for (const pair of record.assets) assets.set(...pair);
        entries.push(record);
      }
      await download('library', entries, assets, 'FellowEra-library');
    });
  }

  async function saveLibrary(entry, assets, { includeBackgrounds = true } = {}) {
    if (entry.kind === 'template' && includeBackgrounds) {
      entry = templateBoard(entry, pageInfo.backgrounds, t);
      assets = new Map([...pageInfo.backgroundAssets, ...assets]);
    }
    const saved = await saveLocalDrawings(requireStore(), [entry], assets);
    setLibrary(saved);
    report(entry.kind === 'symbol' ? t('已加入我的图形。', 'Added to My shapes.') : t('已保存到我的模板。', 'Saved to My templates.'));
  }

  function favorite(shape) {
    return action(async () => {
      const prefs = await changePreferences(requireStore(), (previous) => {
        const next = new Set(previous.favorites);
        if (next.has(shape)) next.delete(shape);
        else next.add(shape);
        return { favorites: [...next] };
      });
      setLibrary((latest) => ({ ...latest, preferences: prefs }));
    });
  }

  function removeEntry(record) { setRemove(record); }
  const dismissRemove = () => setRemove(null);
  const capacity = Math.min(100, library.bytes / storageBudget * 100);
  const warning = saving === 'quota' ? t('本地空间不足，当前改动还未写入。', 'Local storage is full. These changes are pending.') :
    saving === 'conflict' ? conflictMessage :
      saving === 'unavailable' || saving === 'failed' ? t('本地自动保存不可用。', 'Local autosave is unavailable.') : '';
  const workspace = {
    records: library.records, favorites: library.preferences.favorites ?? [], saveLibrary, favorite, importPortable, download, downloadEntry, backupLibrary, removeEntry,
    pageInfo, editPages, hasIncomingPageLinks, openFind, openReplace, nextEditOrder, stepTogether, findButton,
    findOpen: Boolean(findPages), findTarget, project: (draft) => projectSnapshot(owner.current, draft),
    hasSavedProject: () => Boolean(owner.current?.revision),
    formatClipboard, setFormatClipboard, drawingClipboard, setDrawingClipboard, load: (id) => loadLocalDrawing(requireStore(), id),
  };
  const projects = library.records.filter(({ kind }) => kind === 'project');
  const examples = <section className="diagram-home-examples" aria-labelledby="drawing-examples">
    <h2 id="drawing-examples">{t('可编辑示例', 'Editable examples')}</h2>
    <div className="diagram-template-grid">
      {featuredTemplates.map((template) => <BuiltInTemplateCard key={template.id} template={template} disabled={busy}
        action={t('使用此示例', 'Use this example')} select={() => activateBlank({ template }, t(...template.name))} />)}
    </div>
  </section>;
  return <div className="drawing-hub">
    {!ready ? <Loader>{t('正在查找本地项目…', 'Finding local projects…')}</Loader> : active ? <>
      {findPages && <DrawingFind pages={findPages} pageId={active.pageId} target={findTarget} input={findInput}
        close={closeFind} reveal={revealFindTarget} clear={clearFindTarget} replace={openReplace} />}
      {replacement && <ReplaceDrawingText source={replacement} close={() => setReplacement(null)} apply={applyReplacement} />}
      <Diagram key={active.id + ':' + active.mount} session={active} report={report} onSnapshot={saveSnapshot} onClose={() => void action(park)}
        storageState={saving} intakeBusy={busy} workspace={workspace} chooserRef={chooser} initialIntake={intake} routeFiles={routeFiles} captureRef={capture} />
      {warning && <div className="diagram-storage-warning" role="alert"><span>{warning} {t('可下载可编辑文件。', 'An editable download is available.')}</span>
        <Button onClick={() => void action(async () => { if (owner.current) await flush(owner.current); })}>{t('重试本地保存', 'Retry local save')}</Button>
        {saving === 'conflict' && <Button onClick={() => activate({ ...owner.current.latest, id: localId(), revision: 0, name: owner.current.latest.name + t(' 副本', ' copy') })}>
          {t('另存本机副本', 'Save as a local copy')}</Button>}
        {saving !== 'conflict' && <Button onClick={() => setRemove(projects.findLast(({ id }) => id !== active.id) ?? null)} disabled={!projects.some(({ id }) => id !== active.id)}>
          {t('清理旧项目', 'Remove an older project')}</Button>}
      </div>}
    </> : <section className="diagram-home" aria-label={t('本地绘图项目', 'Local drawing projects')}>
      <header className="diagram-home-heading"><div className="diagram-home-icon"><Workflow size={30} /></div><div>
        <h1>{t('绘图工作台', 'Diagram Studio')}</h1>
        <p>{t('新建一张图，或继续本机已有的项目。', 'Start a drawing or continue a project on this device.')}</p></div></header>
      <div className="diagram-home-actions">
        <Button variant="primary" icon={Plus} onClick={() => activateBlank()} disabled={busy}>{t('新建绘图', 'New drawing')}</Button>
        <Button icon={LayoutTemplate} onClick={openTemplates} disabled={busy}>{t('从模板新建', 'New from template')}</Button>
        <Button icon={FolderOpen} onClick={() => areaInput.current?.click()} disabled={busy}>{t('打开本地文件', 'Open drawing file')}</Button>
        <Button icon={Archive} onClick={() => void backupLibrary()} disabled={busy || (!library.records.some(({ kind }) => kind !== 'project') && !workspace.favorites.length)}>{t('备份图形和模板库', 'Back up shapes and templates')}</Button>
      </div>
      {busy && <Loader>{t('正在准备…', 'Preparing…')}</Loader>}
      {!projects.length && examples}
      <div className="diagram-home-projects">
        <div className="diagram-home-project-title"><h2>{t('本地项目', 'Local projects')}</h2>
          <span><HardDrive size={15} />{sizeLabel(library.bytes, locale)} / {sizeLabel(storageBudget, locale, { exact: true })}</span></div>
        <progress value={capacity} max={100} aria-label={t('本地绘图存储用量', 'Local drawing storage use')} />
        {capacity >= 78 && <p className="diagram-storage-note" role="status">{t('本地存储快满了。可先下载项目文件，再清理旧项目。', 'Local storage is filling up. Download your projects before removing older copies.')}</p>}
        {warning && <p className="error-text" role="alert">{warning}</p>}
        {projects.length ? <ul>{projects.map((project) => {
          const name = projectActionName(project.name, direction);
          return <li key={project.id}>
            <button type="button" className="diagram-project-open" onClick={() => void action(async () => activate(await loadLocalDrawing(requireStore(), project.id)))} disabled={busy}>
              <LayoutTemplate size={19} /><strong dir="auto">{project.name}</strong>
              <span>{project.pageCount > 1 && <>{t('{count} 页', '{count} pages', { count: formatNumber(project.pageCount) })} · </>}
                {new Date(project.updated).toLocaleString(locale)}</span></button>
            <IconButton icon={ArrowDownToLine} label={t('下载 {name}', 'Download {name}', { name })} ref={retryDownloadId === project.id ? retryDownload : undefined}
              onClick={(event) => void downloadEntry(project, event.currentTarget)} disabled={busy} />
            <IconButton icon={Trash2} label={t('删除 {name}', 'Delete {name}', { name })} onClick={() => removeEntry(project)} disabled={busy} />
          </li>;
        })}</ul> : <p className="muted">{t('还没有本地项目。新绘图会自动保存到这个浏览器。', 'No projects yet. New drawings are saved in this browser.')}</p>}
        <p className="diagram-storage-note">{t('浏览器数据清理会移除本地项目和图形库。下载的项目及库备份可再次导入。', 'Clearing this site’s data removes its projects and library. Downloaded projects and library backups can be imported again.')}</p>
      </div>
      {projects.length > 0 && examples}
    </section>}
    {templatesOpen && <TemplateDialog close={dismissTemplates} occupied={0} workspace={workspace}
      insert={(template, repeat) => activateBlank({ template, repeat })} insertSaved={startSavedTemplate}
      onError={(failure) => { if (failure.name !== 'AbortError') report(<FailureMessage failure={failure} />, true); }} />}
    <input ref={areaInput} type="file" className="sr-only" tabIndex={-1} aria-label={t('选择绘图、模板或图形库文件', 'Choose a drawing, template or library file')}
      accept={drawingIntakeAccept} onChange={(event) => {
        const files = Array.from(event.currentTarget.files);
        if (files.length && !routeFiles(files)) report(t('请选择绘图、图片、表格、模板或图形库文件。', 'Choose a drawing, image, spreadsheet, template or shape library file.'), true);
        event.currentTarget.value = '';
      }} />
    {drawingSource && <DrawingImportDialog file={drawingSource.file} format={drawingSource.format}
      located={drawingSource.located} signal={session.signal} busy={busy}
      close={() => setDrawingSource(null)} open={openImportedDrawing} openError={drawingSource.openError}
      insert={active && ['svg', 'bpmn'].includes(drawingSource.format) ? (project) => insertImportedDrawing(project, drawingSource.point) : null}
      insertImage={drawingSource.located?.image ? insertReviewedImage : null} />}
    {remove && <Dialog title={t('删除本地副本？', 'Delete local copy?')} description={remove.name} dismiss={dismissRemove}>
      <div className="dialog-actions"><Button onClick={dismissRemove}>{t('取消', 'Cancel')}</Button>
        <Button variant="danger" onClick={() => void action(async () => {
          setLibrary(await removeLocalDrawing(requireStore(), remove.id, remove.revision)); dismissRemove();
        })}>{t('删除本地副本', 'Delete local copy')}</Button></div>
    </Dialog>}
    {leavePending && <Dialog title={t('未保存到本机', 'Local save pending')} dismiss={() => resetPendingSave()}
      description={t('浏览器暂未保存当前改动。可以先下载绘图，再返回本地项目。', 'The browser has not stored the latest changes. Download the drawing before returning to local projects.') }>
      {leavePending.downloading && <Loader value={leavePending.progress?.value} max={leavePending.progress?.max}>
        {t('正在生成下载文件…', 'Creating download…')}
      </Loader>}
      {leavePending.download && <p className="muted" role="status">
        <DownloadCopyNotice name={leavePending.download.filename} written={leavePending.download.delivery === 'written'} />
      </p>}
      {leavePending.error && <p className="error-text" role="alert">{t('无法生成下载文件。', 'The download could not be created.')}</p>}
      <div className="dialog-actions"><Button onClick={() => resetPendingSave()}>{t('继续绘图', 'Keep drawing')}</Button>
        <Button ref={pendingDownloadButton} icon={ArrowDownToLine} disabled={busy || leavePending.downloading}
          onClick={({ currentTarget }) => void downloadPendingDrawing(currentTarget)}>{t('下载当前绘图', 'Download current drawing')}</Button>
        <Button variant="danger" disabled={busy || leavePending.downloading}
          onClick={() => void action(showProjectList)}>{t('返回本地项目', 'Return to local projects')}</Button>
      </div>
    </Dialog>}
  </div>;
}
