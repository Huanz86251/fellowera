import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import { createWorkerClient } from '../data/client.js';
import { maxLiveSourceSyntaxIssues, maxLiveSourceSyntaxUnits, scanLiveSourceSyntax } from './liveSourceSyntax.js';

const checkDelay = 350;
const limited = () => ({ status: 'limited', issues: [] });
const replaceMarks = StateEffect.define();
export const refreshLiveSourceSyntaxLabels = StateEffect.define();

const liveSyntaxMarks = StateField.define({
  create: () => Decoration.none,
  update(marks, transaction) {
    if (transaction.docChanged) return Decoration.none;
    for (const effect of transaction.effects) if (effect.is(replaceMarks)) return effect.value;
    return marks;
  },
  provide: field => EditorView.decorations.from(field),
});

function reportAtDocument(doc, result) {
  if (!['complete', 'limited', 'too-large'].includes(result?.status) ||
      !Array.isArray(result.issues) || result.issues.length > maxLiveSourceSyntaxIssues ||
      (result.status === 'too-large' && result.issues.length)) return limited();
  const issues = [];
  for (const issue of result.issues) {
    const { kind, from, to, expected, actual } = issue ?? {};
    if (typeof kind !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 ||
        to <= from || to > doc.length) return limited();
    const line = doc.lineAt(from);
    issues.push({ kind, from, to, ...(typeof expected === 'string' && { expected }),
      ...(typeof actual === 'string' && { actual }), line: line.number, column: from - line.from + 1 });
  }
  return { status: result.status, issues };
}

export function createSourceLiveSyntaxScheduler({ readDocument, createClient, publish }) {
  let timer;
  let worker;
  let pending;
  let published;
  let closed = false;

  function closeWorker() {
    const client = worker;
    worker = null;
    client?.close();
  }

  function invalidate() {
    clearTimeout(timer);
    if (pending) {
      pending = null;
      closeWorker();
    }
    if (published) {
      published = null;
      publish(null);
    }
  }

  function emit(doc, result) {
    const report = { ...reportAtDocument(doc, result), isCurrent: () => published === report && readDocument() === doc };
    published = report;
    publish(report);
  }

  async function check(doc) {
    if (closed || readDocument() !== doc) return;
    if (doc.length > maxLiveSourceSyntaxUnits) {
      emit(doc, { status: 'too-large', issues: [] });
      return;
    }
    const job = {};
    pending = job;
    let result;
    try {
      // A newly opened file may finish its debounce after connectivity drops.
      // Without a worker or a service worker cache, use the same bounded scanner locally.
      if (!worker && globalThis.navigator?.onLine === false && !navigator.serviceWorker?.controller) {
        result = scanLiveSourceSyntax(doc.toString());
      } else {
        worker ??= createClient();
        result = await worker.call('scan', doc.toString());
      }
    } catch {
      if (pending !== job) return;
      closeWorker();
      result = limited();
    }
    if (pending !== job) return;
    pending = null;
    if (readDocument() === doc) emit(doc, result);
  }

  return {
    schedule() {
      invalidate();
      const doc = closed ? null : readDocument();
      if (doc) timer = setTimeout(() => void check(doc), checkDelay);
    },
    invalidate,
    close() {
      closed = true;
      invalidate();
      closeWorker();
    },
  };
}

function showMarks(view, report, label) {
  const ranges = report.issues.map(issue => {
    const title = label(issue);
    return Decoration.mark({ class: 'cm-latex-live-syntax', ...(title && { attributes: { title } }) }).range(issue.from, issue.to);
  });
  view.dispatch({ effects: replaceMarks.of(Decoration.set(ranges, true)) });
}

export function sourceLiveSyntax({ path, text, workerUrl, isActive, onReport, label }) {
  return [liveSyntaxMarks, ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.check = createSourceLiveSyntaxScheduler({
        readDocument: () => !this.composing && !view.compositionStarted && isActive() ? view.state.doc : null,
        createClient: () => createWorkerClient(new Worker(workerUrl, { type: 'module' })),
        publish: report => {
          this.report = report;
          if (report?.isCurrent()) showMarks(view, report, label);
          onReport(report && { path, text, ...report });
        },
      });
      this.check.schedule();
    }

    update(update) {
      if (update.docChanged) this.check.schedule();
      else if (update.transactions.some(tr => tr.effects.some(effect => effect.is(refreshLiveSourceSyntaxLabels)))) {
        queueMicrotask(() => { if (this.report?.isCurrent()) showMarks(this.view, this.report, label); });
      }
    }

    destroy() {
      this.closed = true;
      this.check.close();
    }
  }, { eventObservers: {
    compositionstart() {
      this.composing = true;
      this.check.invalidate();
      queueMicrotask(() => {
        if (!this.closed && this.view.state.field(liveSyntaxMarks, false)?.size) {
          this.view.dispatch({ effects: replaceMarks.of(Decoration.none) });
        }
      });
    },
    compositionend() {
      this.composing = false;
      queueMicrotask(() => { if (!this.closed) this.check.schedule(); });
    },
  } })];
}
