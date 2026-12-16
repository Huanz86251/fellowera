const viewLimit = 64;

export const emptyPdfViewHistory = { back: [], forward: [], revision: 0 };

function appendView(views, location) {
  return [...views.slice(1 - viewLimit), location];
}

export function recordPdfView(history, location) {
  return { ...history, back: appendView(history.back, location), forward: [] };
}

export function stepPdfView(history, direction, current) {
  const location = history[direction].at(-1);
  if (!location) return null;
  const reverse = direction === 'back' ? 'forward' : 'back';
  return { location, history: {
    [direction]: history[direction].slice(0, -1),
    [reverse]: appendView(history[reverse], current),
    revision: history.revision + 1,
  } };
}
