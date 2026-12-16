import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { readProjectCompilationSuccess, postProjectCompilationSuccess } from './accountCompilationSuccess.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { newId } from './project.js';

const idle = { notify: false, scope: null, receipt: null, status: 'idle', error: null, shareDigest: undefined, retryingShare: false };

function currentScope(room) {
  const { project, connection, saver } = room;
  const { checkpoint } = connection;
  const capability = checkpoint.getCapability();
  const saved = saver.getState();
  if (project.sharedAccess || (project.role !== 'owner' && project.role !== 'editor') ||
      connection.getStatus() !== 'synced' || capability?.compilationSuccess !== true ||
      !isCheckpointOwner(capability.checkpointOwner) || !capability.roomEpoch ||
      checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue?.() ||
      !['saved', 'changed'].includes(saved.status) || saved.available === false ||
      !Number.isSafeInteger(saved.revision) || saved.revision <= 0 || capability.revision > saved.revision) return null;
  return { projectId: project.id, capability, revision: saved.revision };
}

function sameScope(a, b) {
  return a === b || Boolean(a && b && a.projectId === b.projectId && a.capability === b.capability && a.revision === b.revision);
}

export function canShareProjectCompilation(view, build) {
  const { scope, shareDigest } = view;
  return Boolean(scope && build?.projectId === scope.projectId && build.capability === scope.capability &&
    build.revision === scope.revision && isSavedDigest(shareDigest) && build.savedDigest === shareDigest);
}

export function createProjectCompilationSuccess(room, { request = fetch } = {}) {
  let view = idle;
  let active = false;
  let running;
  let pending;
  let notification;
  let queuedSuccess;
  let seenNotice = false;
  let readAgain = false;
  const listeners = new Set();
  const { connection, saver } = room ?? {};
  const checkpoint = connection?.checkpoint;

  function render(next) {
    view = next;
    for (const listener of listeners) listener();
  }

  function set(patch) {
    const status = patch.status ?? view.status;
    render({ ...view, ...patch, retryingShare: status === 'retry' && Boolean(pending) });
  }

  function current(scope) {
    return active && scope === view.scope && sameScope(scope, currentScope(room));
  }

  function updateScope() {
    const scope = currentScope(room);
    const capability = checkpoint.getCapability();
    if (notification && (capability !== notification.capability || checkpoint.hasSessionChanged() ||
        connection.getStatus() !== 'synced')) {
      notification = queuedSuccess = undefined;
    }
    const shareDigest = scope ? saver.getConfirmedSavedDigest() : undefined;
    if (sameScope(scope, view.scope)) {
      if (view.receipt && shareDigest && view.receipt.savedDigest !== shareDigest) {
        set({ shareDigest, receipt: null, status: 'error', error: versionChanged() });
      } else if (shareDigest !== view.shareDigest) set({ shareDigest });
      return;
    }
    running?.abort();
    running = pending = queuedSuccess = undefined;
    seenNotice = readAgain = false;
    render(scope ? { ...idle, scope, shareDigest, notify: Boolean(notification), status: 'checking' } : idle);
    if (scope) void send('read');
  }

  function setNotify(enabled) {
    const { scope } = view;
    if (enabled && (!scope || !current(scope) || view.status === 'unavailable')) return;
    notification = enabled ? { capability: scope.capability } : undefined;
    queuedSuccess = undefined;
    set({ notify: enabled });
  }

  // Capture this explicit preference at the start of one foreground build. A
  // later opt-in (even off then on) must never authorize an earlier result.
  function captureNotification() {
    const permission = notification;
    const { scope, shareDigest } = view;
    if (!permission || !scope || !current(scope) || !isSavedDigest(shareDigest) ||
        !['ready', 'checking'].includes(view.status)) return;
    function report(build) {
      if (permission !== notification || !current(scope) || build.savedDigest !== shareDigest ||
          !canShareProjectCompilation(view, build)) return;
      if (view.status === 'checking') {
        queuedSuccess = () => report(build);
      } else if (view.status === 'ready') return send('share', build);
    }
    return report;
  }

  function notice(revision, capability) {
    const { scope, receipt, status } = view;
    if (!scope || !current(scope) || scope.capability !== capability || scope.revision !== revision ||
        seenNotice || receipt || status === 'unavailable' || status === 'error') return;
    // A future revision is read when the saver observes it. A same-revision hint can race an older empty read.
    seenNotice = true;
    if (running) readAgain = true;
    else void send('read');
  }

  function versionChanged() {
    return Object.assign(new Error('The saved version changed.'), { code: 'compilation-success-version', status: 409 });
  }

  function checkReceipt(receipt, scope) {
    const digest = saver.getConfirmedSavedDigest();
    if (receipt && (receipt.revision !== scope.revision || digest && receipt.savedDigest !== digest)) {
      throw versionChanged();
    }
  }

  async function send(action, build) {
    const { scope, error: previousError } = view;
    if (running || !scope || !current(scope)) return;
    const controller = new AbortController();
    running = controller;
    const { projectId, capability } = scope;
    const options = () => ({ request, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) });
    const wanted = (action === 'share' || action === 'retry' && pending) && build;
    set({ status: wanted ? 'sharing' : 'checking', error: null });
    try {
      let receipt = action === 'share' ? null : await readProjectCompilationSuccess(projectId, capability, options());
      if (!current(scope)) return;
      checkReceipt(receipt, scope);

      if (!receipt && wanted && canShareProjectCompilation({ ...view, shareDigest: saver.getConfirmedSavedDigest() }, build)) {
        pending ??= { id: newId(), revision: build.revision, savedDigest: build.savedDigest };
        receipt = await postProjectCompilationSuccess(projectId, capability, pending, options());
        if (!current(scope)) return;
        checkReceipt(receipt, scope);
      } else if (!receipt && action === 'read' && pending) {
        // A hint may not settle an interrupted POST that still needs an explicit retry.
        set({ status: 'retry', error: previousError });
        return;
      }

      pending = undefined;
      set({ receipt, status: receipt ? 'shared' : 'ready' });
    } catch (error) {
      if (!current(scope)) return;
      const status = error.status === 404 ? 'unavailable' :
        !error.status || error.status === 429 || error.status >= 500 ? 'retry' : 'error';
      if (status !== 'retry') pending = undefined;
      set({ receipt: null, status, error });
    } finally {
      if (running === controller) {
        running = undefined;
        const refresh = readAgain && !view.receipt && view.status !== 'unavailable' && view.status !== 'error';
        readAgain = false;
        if (refresh) void send('read');
        else if (queuedSuccess) {
          const submit = queuedSuccess;
          queuedSuccess = undefined;
          if (view.status === 'ready') void submit();
        }
      }
    }
  }

  return {
    start() {
      if (!checkpoint) return;
      active = true;
      const disposers = [checkpoint.subscribe(updateScope), connection.subscribe(updateScope), saver.subscribe(updateScope),
        checkpoint.subscribeCompilationSuccess?.(notice)];
      updateScope();
      return () => {
        active = false;
        for (const dispose of disposers) dispose?.();
        running?.abort();
        running = pending = notification = queuedSuccess = undefined;
        seenNotice = readAgain = false;
        render(idle);
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => view,
    setNotify, captureNotification,
    share: (build) => view.status === 'ready' && canShareProjectCompilation(view, build) ? send('share', build) : undefined,
    retry: (build) => view.status === 'retry' ? send('retry', build) : undefined,
  };
}

export function useProjectCompilationSuccess(room, reportedBuild) {
  const flow = useMemo(() => createProjectCompilationSuccess(room), [room]);
  const state = useSyncExternalStore(flow.subscribe, flow.snapshot, () => idle);
  useEffect(() => flow.start(), [flow]);
  const { receipt, status, error, retryingShare } = state;
  return { receipt, status, error, retryingShare,
    notify: state.notify, setNotify: state.scope && status !== 'unavailable' ? flow.setNotify : null,
    captureNotification: flow.captureNotification,
    canShare: status === 'ready' && canShareProjectCompilation(state, reportedBuild),
    share: () => flow.share(reportedBuild), retry: () => flow.retry(reportedBuild) };
}
