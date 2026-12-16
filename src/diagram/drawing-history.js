export function drawingHistory(board) {
  return { past: [], board, future: [] };
}

export function reduceDrawingHistory(state, action) {
  const { past, board, future } = state;
  if (action.type === 'commit') return { past: [...past, board].slice(-60), board: action.board, future: [] };
  if (action.type === 'undo' && past.length) return { past: past.slice(0, -1), board: past.at(-1), future: [board, ...future] };
  if (action.type === 'redo' && future.length) return { past: [...past, board], board: future[0], future: future.slice(1) };
  return state;
}

export function nextDrawingEdit(state, direction) {
  return direction === 'undo' ? state.past.length && state.board.edit : state.future[0]?.edit;
}

export function hasSharedDrawingHistory({ past, board, future }) {
  return (past.length > 0 && Boolean(board.edit?.group || past.slice(1).some(({ edit }) => edit?.group))) ||
    future.some(({ edit }) => edit?.group);
}

function sharedEdits(histories) {
  const entries = new Map();
  function register(pageId, board, direction) {
    const group = board.edit?.group;
    if (!group) return;
    const sites = entries.get(group) ?? new Map();
    sites.set(pageId, direction);
    entries.set(group, sites);
  }
  for (const [pageId, state] of histories) {
    for (const board of [...state.past, state.board].slice(1)) register(pageId, board, 'undo');
    for (const board of state.future) register(pageId, board, 'redo');
  }
  return entries;
}

function retireSharedEdit(histories, group) {
  for (const [pageId, state] of histories) {
    const past = [...state.past, state.board];
    const before = past.findIndex(({ edit }) => edit?.group === group);
    const after = state.future.findIndex(({ edit }) => edit?.group === group);
    if (before < 0 && after < 0) continue;
    histories.set(pageId, { ...state, past: before < 0 ? state.past : past.slice(before, -1),
      future: after < 0 ? state.future : state.future.slice(0, after) });
  }
}

const sharedHistoryBudget = 24 * 1024 * 1024;

export function reconcileDrawingHistories(histories) {
  let shared = sharedEdits(histories);
  for (;;) {
    const expired = [...shared].find(([group, sites]) => group.pageIds.some((id) => !sites.has(id)) ||
      new Set(sites.values()).size !== 1);
    if (expired) {
      retireSharedEdit(histories, expired[0]);
    } else {
      const ordered = [...shared.keys()].sort((a, b) => a.order - b.order);
      const total = ordered.reduce((sum, group) => sum + group.bytes, 0);
      if (ordered.length < 2 || total <= sharedHistoryBudget) return histories;
      retireSharedEdit(histories, ordered[0]);
    }
    shared = sharedEdits(histories);
  }
}

export function stepSharedDrawingHistory(histories, pageId, direction) {
  reconcileDrawingHistories(histories);
  const undo = direction === 'undo';
  for (;;) {
    const state = histories.get(pageId);
    if (!state || !(undo ? state.past.length : state.future.length)) return pageId;
    const edit = nextDrawingEdit(state, direction);
    if (!edit?.group) {
      histories.set(pageId, reduceDrawingHistory(state, { type: direction }));
      return pageId;
    }
    const { group } = edit;
    const prerequisites = group.pageIds.flatMap((member) => {
      const next = nextDrawingEdit(histories.get(member), direction);
      return next?.group === group ? [] : [{ pageId: member, order: next.order }];
    });
    if (!prerequisites.length) {
      for (const member of group.pageIds) {
        histories.set(member, reduceDrawingHistory(histories.get(member), { type: direction }));
      }
      return pageId;
    }
    prerequisites.sort((a, b) => undo ? b.order - a.order : a.order - b.order);
    pageId = prerequisites[0].pageId;
  }
}
