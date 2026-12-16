import './promise-compat.js';

// Loaded before the reader and LaTeX entry modules. Only fill missing APIs:
// older WebKit can create a project but otherwise fail on the first room edit.
function provide(target, key, value) {
  if (typeof target[key] !== 'function') {
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
  }
}

provide(AbortSignal, 'any', function any(signals) {
  const sources = new Set(signals);
  const controller = new AbortController();
  for (const source of sources) {
    if (source.aborted) {
      controller.abort(source.reason);
      return controller.signal;
    }
  }
  function abort(event) {
    for (const source of sources) source.removeEventListener('abort', abort);
    controller.abort(event.currentTarget.reason);
  }
  for (const source of sources) source.addEventListener('abort', abort);
  return controller.signal;
});

// In Unicode mode a valid surrogate pair is one code point outside this range.
provide(String.prototype, 'isWellFormed', function isWellFormed() {
  return !/[\uD800-\uDFFF]/u.test(this);
});
provide(String.prototype, 'toWellFormed', function toWellFormed() {
  return String(this).replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
});

provide(Map, 'groupBy', function groupBy(items, keyFor) {
  const groups = new Map();
  let index = 0;
  for (const item of items) {
    const key = keyFor(item, index++);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
});
