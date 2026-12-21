const executionLimit = 90_000;
const preparationLimit = 300_000;
const downloadIdleLimit = 20_000;
const executing = new Set(['compile', 'bibliography', 'index']);
const transfers = new Set(['attachments', 'runtime-download', 'font-assets', 'packages', 'bibliography-assets']);
const messages = {
  'attachments-unavailable': 'Could not read the project attachments. Check your connection and project access, then compile again.',
  'download-stalled': 'The compiler download stopped receiving data. Check the connection and retry Compile.',
  'preparation-timeout': 'The local compiler took more than five minutes to prepare. Check the connection and retry Compile.',
  'execution-timeout': 'Local typesetting exceeded 90 seconds. Check for a recursive macro, an infinite loop or a very large file. Try commenting out recent changes and compile again.',
};

export function createCompileDeadline(controller, onProgress, schedule = {
  now: () => performance.now(), set: (run, wait) => setTimeout(run, wait), clear: (timer) => clearTimeout(timer),
}) {
  let phase = 'preparing';
  let started = schedule.now();
  let download;
  let timer;
  let closed = false;
  const budget = { preparing: preparationLimit, running: executionLimit };

  function expire() {
    const code = download?.stage === 'attachments' ? 'attachments-unavailable'
      : phase === 'download' ? 'download-stalled' : phase === 'running' ? 'execution-timeout' : 'preparation-timeout';
    controller.abort(Object.assign(new Error(messages[code]), {
      compileFailure: { code, ...(download && { stage: download.stage, ...(download.name && { name: download.name }) }) },
    }));
  }

  function arm(wait) {
    schedule.clear(timer);
    if (wait <= 0) expire();
    else timer = schedule.set(expire, wait);
  }

  function move(next, resource) {
    if (phase === next && next !== 'download') return;
    const now = schedule.now();
    if (phase !== 'download') {
      budget[phase] -= now - started;
      if (budget[phase] <= 0) { expire(); return; }
    }
    phase = next;
    started = now;
    download = resource;
    arm(next === 'download' ? downloadIdleLimit : budget[next]);
  }

  arm(budget.preparing);
  return {
    update(stage, detail, activity) {
      if (closed || controller.signal.aborted) return;
      const actual = activity ?? stage;
      if (transfers.has(actual) && Number.isSafeInteger(detail?.value) && detail.value >= 0 && !detail.downloadComplete) {
        const { value, name } = detail;
        if (download?.stage !== actual || download.name !== name) move('download', { stage: actual, name, value });
        else if (value > download.value) {
          download.value = value;
          arm(downloadIdleLimit);
        }
      } else {
        move(actual === 'execution' || executing.has(actual) ? 'running' : 'preparing');
      }
      if (actual === 'runtime-ready' || controller.signal.aborted) return;
      onProgress?.(stage === 'runtime-preparing' ? 'init' : stage, detail);
    },
    close() { closed = true; schedule.clear(timer); },
  };
}
