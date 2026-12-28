import { recordToolSuccess } from '../shared/tool-success.js';
import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { columnLayoutAnchors } from './columnLayout.js';
import { figureAnchors } from './figures.js';
import { createCompileControlProgress } from './compileControlProgress.js';
import { compileFailureLabel } from './compileFailureLabel.js';
import { createCompileDeadline } from './compileDeadline.js';
import { collectedCompileDiagnostics, compileTranscript, diagnostics } from './diagnostics.js';
import { savedCompileDiagnosticApplies, sourceErrorAnchor } from './diagnosticSourceDetails.js';
import { sameTypesetting, usesSiglum } from './project.js';
import { inspectLayoutBoxes, parseSyncTeX } from './synctex.js';
import { beginOfflineCompile, enableOffline, offlineReleaseRecovery, resumeOfflineRelease, warmOfflinePdfPreview } from './offline.js';
import { createFeatureLoader } from '../shared/feature-module.js';
import { requestSiteRecovery } from '../shared/site-recovery.js';
import { compiledOutput, reusableLocalOutput } from './compiledOutput.js';
import { openCompiledPdf } from './compiledPdf.js';
import { bindFigureDestinations, resolveFigureDestinations } from './figureMapping.js';
import { compiledReferences } from './compiledReferences.js';

const loadCompiler = createFeatureLoader('compiler', ['createCompiler'], () => import('./compiler.js'));
function taskProgress(job, stage, detail) {
  const progress = job.controlProgress(stage, detail);
  const resource = progress.stage === 'packages' || progress.stage === 'font-assets'
    ? (typeof detail === 'string' ? detail : detail?.name) : undefined;
  const phase = job.started + ':' + progress.stage + (resource ? ':' + resource : '');
  return { ...progress, detail, phase, trial: job.trial, background: job.background, ...(job.collection && { diagnostics: true }) };
}
const alreadyMaterialized = project => project;
export const RetainedCompilerContext = createContext(null);

async function compilerModule(signal) {
  try { return await loadCompiler(signal); }
  catch (error) {
    signal.throwIfAborted();
    const cause = error.cause || error;
    const recovery = await offlineReleaseRecovery().catch(() => null);
    if (!recovery) {
      const compileFailure = { code: 'compiler-unavailable', stage: 'load' };
      throw Object.assign(new Error(compileFailureLabel(compileFailure, 'en'), { cause }), { compileFailure });
    }
    const incomplete = new Error('The compiler update is incomplete.', { cause });
    incomplete.offlineRecovery = recovery;
    throw incomplete;
  }
}

async function abortableCompile(signal, work) {
  signal.throwIfAborted();
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([work(), interrupted]); }
  finally { signal.removeEventListener('abort', abort); }
}

function retainedCompileError(issues, fallback) {
  const issue = issues.find(issue => issue.severity === 'error');
  const message = issue?.message || fallback || 'Compilation failed.';
  const location = issue?.path && (issue.line ? issue.path + ':' + issue.line : issue.path);
  const error = new Error(location ? location + '\n' + message : message);
  if (issue?.compileFailure) error.compileFailure = issue.compileFailure;
  return error;
}

export async function compileRetainedVersion(project, sourceSignal, onProgress, externalPackages) {
  const controller = new AbortController();
  const signal = AbortSignal.any([sourceSignal, controller.signal]);
  const deadline = createCompileDeadline(controller, onProgress);
  const finishOffline = beginOfflineCompile();
  let compiler;
  try {
    return await abortableCompile(signal, async () => {
      deadline.update('load');
      await enableOffline();
      const { createCompiler } = await compilerModule(signal);
      signal.throwIfAborted();
      compiler = createCompiler(deadline.update, externalPackages);
      const outcome = await compiler.compile(project, signal, { retryPackages: true, freshAuxiliary: true });
      signal.throwIfAborted();
      if (!outcome.success) throw retainedCompileError(diagnostics(outcome, project), outcome.error);
      return new Blob([outcome.pdf], { type: 'application/pdf' });
    });
  } finally {
    deadline.close();
    compiler?.close();
    finishOffline();
  }
}

async function compileBuild(outcome, project, started, signal, options, previous) {
  const issues = diagnostics(outcome, project, options);
  const recovery = outcome.bibliographyRecovery || null;
  let transcript = outcome.log || outcome.error || '';
  const bibliographyLog = (outcome.bibliographyLog || '').slice(-120_000);
  let result = null;
  if (outcome.success) {
    const indexes = outcome.indexContext?.files;
    const generated = new Set(Object.keys(indexes || {}).filter((path) => path.endsWith('.ind')));
    let map = parseSyncTeX(outcome.syncTexData, project.files, project.main,
      outcome.syncTexData ? columnLayoutAnchors(project.files) : null,
      outcome.syncTexData && !outcome.figureDestinations ? figureAnchors(project) : null, outcome.sourcePrefixLength || 0, generated, project.engine);
    const pdf = await compiledOutput(outcome.pdf, project, previous, signal);
    if (outcome.figureDestinations?.length) {
      const reader = openCompiledPdf(pdf, signal);
      try {
        await reader.info;
        map = bindFigureDestinations(map, await resolveFigureDestinations(reader, outcome.figureDestinations, signal));
      } catch { signal.throwIfAborted(); }
      finally { reader.close(); }
    }
    let references = null;
    try { references = compiledReferences(outcome.referencesAux, outcome.referenceCommand, project, issues, outcome.externalReferences); }
    catch { transcript += '\nReference verification is unavailable; the generated PDF is retained.\n'; }
    result = {
      project, pdf,
      references,
      bibliography: outcome.generatedBibliography,
      indexes,
      bibliographyCanRebuild: outcome.bibliographyCanRebuild,
      bibliographyRecovery: recovery,
      issues, bibliographyLog, map, layoutIssues: inspectLayoutBoxes(map.layoutBoxes),
      completedAt: Date.now(),
      duration: performance.now() - started,
    };
  }
  const retained = compileTranscript(transcript);
  return { project, issues, recovery, result: result && { ...result, ...retained }, ...retained, bibliographyLog,
    duration: result?.duration ?? performance.now() - started };
}

function heldRuntimeBuild(project, runtimeDownload) {
  const message = 'The compiler runtime is temporarily unavailable. Return to the editor and retry using Compile.';
  return { project, result: null, ...compileTranscript(message), bibliographyLog: '', recovery: null, runtimeDownload,
    issues: [{ severity: 'error', message, runtime: true, runtimeDownload }] };
}

function automaticSource({ read, isCurrent }, context) {
  if (read !== context.readDiagnosticSource || isCurrent && !isCurrent()) return null;
  return read ? read() : context.project;
}

function sameManualScope(request, context) {
  return request?.scope != null && request.scope === context.manualScope && request.read === context.readDiagnosticSource;
}

export function useCompile(project, externalPackages, auto, readDiagnosticSource, captureWorksheetVersion,
  { startManual, manualScope, materializeProject, getBibliographyCache, retainPreview, captureSavedCompile } = {}) {
  const [result, setResult] = useState(null);
  const [task, setTask] = useState(null);
  const [manualQueued, setManualQueued] = useState(false);
  const [log, setLog] = useState('');
  const [logTruncated, setLogTruncated] = useState(false);
  const [bibliographyLog, setBibliographyLog] = useState('');
  const [bibliographyRecovery, setBibliographyRecovery] = useState(null);
  const [issues, setIssues] = useState([]);
  const [failed, setFailed] = useState(false);
  const [runtimeDownload, setRuntimeDownload] = useState(null);
  const [collectionResult, setCollectionResult] = useState(null);
  const runtimeHold = useRef(null);
  const runner = useRef(null);
  const current = useRef(null);
  const queuedManual = useRef(null);
  const stoppedDraft = useRef(null);
  const attempted = useRef(null);
  const publishedBuild = useRef(null);
  const collectableFailure = useRef(null);
  const diagnosticContext = useRef(null);
  diagnosticContext.current = { readDiagnosticSource, externalPackages, project, startManual, manualScope, getBibliographyCache, retainPreview, captureSavedCompile };

  const collectionIsCurrent = useCallback(({ failure, read }) => collectableFailure.current === failure &&
    diagnosticContext.current.readDiagnosticSource === read && diagnosticContext.current.externalPackages === failure.externalPackages &&
    sameTypesetting(failure.project, read()), []);

  const automaticIsCurrent = useCallback(({ automatic, project: compiled, externalPackages: packages }) => !automatic ||
    diagnosticContext.current.externalPackages === packages &&
    sameTypesetting(compiled, automaticSource(automatic, diagnosticContext.current)), []);

  const stop = useCallback((announce = true) => {
    const active = current.current;
    current.current = null;
    queuedManual.current = null;
    active?.controller.abort();
    runner.current?.compiler.close();
    runner.current = null;
    if (announce) {
      setManualQueued(false);
      setTask(null);
    }
  }, []);

  const stopRequested = useCallback(() => {
    const active = current.current;
    if (!active || (active.background && !active.nextCompile)) return;
    if (!active.trial || active.nextCompile) {
      const { readDiagnosticSource: read, manualScope: scope, project: currentProject } = diagnosticContext.current;
      // The user may have edited since this job started. Stop applies to the draft they can see now.
      const draft = read ? read() : currentProject;
      stoppedDraft.current = draft?.main ? { project: draft, read, scope } : null;
      if (attempted.current === active.project) attempted.current = null;
    }
    stop();
  }, [stop]);

  const isStoppedDraft = useCallback((candidate) => {
    const stopped = stoppedDraft.current;
    return sameManualScope(stopped, diagnosticContext.current) && sameTypesetting(stopped.project, candidate);
  }, []);

  useLayoutEffect(() => () => stop(false), [stop]);

  useEffect(() => {
    if (queuedManual.current && !sameManualScope(queuedManual.current.manual, diagnosticContext.current)) {
      queuedManual.current = null;
      setManualQueued(false);
    }
    if (stoppedDraft.current && !sameManualScope(stoppedDraft.current, diagnosticContext.current)) stoppedDraft.current = null;
  }, [manualScope, readDiagnosticSource]);

  useEffect(() => {
    const active = current.current;
    if (!active?.collection || collectionIsCurrent(active.collection)) return;
    // A source edit invalidates the report, not the warm compiler. The result
    // handler checks the exact source again before displaying diagnostics.
    if (active.background && sameManualScope(active.manual, diagnosticContext.current) &&
        active.externalPackages === externalPackages) return;
    stop();
  }, [collectionIsCurrent, externalPackages, manualScope, project, readDiagnosticSource, stop]);

  const publishBuild = useCallback((build, retainedResult, collectable = null, retain = diagnosticContext.current.retainPreview) => {
    publishedBuild.current = build;
    collectableFailure.current = collectable;
    setCollectionResult(null);
    attempted.current = build.project;
    setIssues(build.issues);
    setLog(build.log);
    setLogTruncated(Boolean(build.logTruncated));
    setBibliographyLog(build.bibliographyLog);
    setBibliographyRecovery(build.recovery);
    setFailed(!build.result);
    if (build.result) {
      build.result.worksheetBindings ??= captureWorksheetVersion(build.result.project);
      if (retain === diagnosticContext.current.retainPreview) retain?.(build.result);
      setResult(build.result);
      resumeOfflineRelease(usesSiglum(build.project.engine));
    } else if (retainedResult !== undefined) setResult(retainedResult);
  }, [captureWorksheetVersion]);

  const runBuild = useCallback(async (job, trialSignal) => {
    const { project: data, trial, externalPackages, retryPackages, freshAuxiliary, collection, automatic, bibliographyCache } = job;
    const { signal } = job.controller;
    const bibliographyIsCurrent = () => current.current === job && !signal.aborted &&
      bibliographyCache === diagnosticContext.current.getBibliographyCache?.();
    const cancelTrial = () => job.controller.abort(trialSignal.reason);
    trialSignal?.addEventListener('abort', cancelTrial, { once: true });
    setTask(taskProgress(job, 'load', ''));
    if (!trial) {
      collectableFailure.current = null;
      setCollectionResult(null);
      attempted.current = data;
      setIssues([]);
      setBibliographyRecovery(null);
      setFailed(false);
    }
    function canPublish() {
      if (automaticIsCurrent(job)) return true;
      if (attempted.current === data) attempted.current = null;
      return false;
    }
    const deadline = createCompileDeadline(job.controller, (stage, detail) => {
      setTask(taskProgress(job, stage, detail));
      job.retainedProgress?.(stage, detail);
    });
    job.progress = (stage, detail, activity) => {
      if (current.current !== job || signal.aborted) return;
      // The native worker mounts files after the initial TeX bundles arrive.
      if (stage === 'mount' && data.engine === 'pdflatex' && !collection) warmOfflinePdfPreview();
      deadline.update(stage, detail, activity);
    };
    const finishOffline = beginOfflineCompile();
    let compiler;
    let abortHandler;
    try {
      const work = (async () => {
        await enableOffline();
        const materialize = job.materializeProject ?? materializeProject;
        let inputs = data;
        if (materialize) {
          let preparingAttachments = false;
          const onProgress = detail => {
            if (detail.phase !== 'attachments') return;
            preparingAttachments = true;
            job.progress?.('attachments', detail);
          };
          try {
            inputs = await materialize(data, { signal, onProgress });
          } catch (error) {
            signal.throwIfAborted();
            if (!preparingAttachments) throw error;
            throw Object.assign(new Error(error.message, { cause: error }), { compileFailure: { code: 'attachments-unavailable' } });
          }
          signal.throwIfAborted();
          if (preparingAttachments) job.progress('load', '');
        }
        const prior = publishedBuild.current;
        const sameDraft = !trial && !freshAuxiliary && bibliographyCache && bibliographyIsCurrent() &&
          prior?.localDraft === bibliographyCache && prior.packageAccess === externalPackages &&
          prior.project.main === data.main && prior.project.engine === data.engine;
        if (sameDraft && job.requested && prior.project.title === data.title &&
            sameTypesetting(prior.project, data) && reusableLocalOutput(prior.result)) {
          return { previous: prior };
        }
        const module = await compilerModule(signal);
        signal.throwIfAborted();
        if (runner.current?.externalPackages !== externalPackages) {
          runner.current?.compiler.close();
          const instance = module.createCompiler((stage, detail, activity) => {
            if (runner.current?.compiler === instance) current.current?.progress?.(stage, detail, activity);
          }, externalPackages);
          runner.current = { compiler: instance, externalPackages };
        }
        compiler = runner.current.compiler;
        try {
          return await (collection ? compiler.collectDiagnostics(inputs, signal) :
            compiler.compile(inputs, signal, { retryPackages, freshAuxiliary, bibliographyCache: bibliographyCache && {
              read: bibliographyCache.read, isCurrent: bibliographyIsCurrent,
              indexes: sameDraft && prior.result?.indexes,
              previous: sameDraft && prior.biberOutput && Object.keys(prior.project.files).every(path =>
                !/\.bib$/i.test(path) || prior.project.files[path] === data.files[path]) ? prior.biberOutput : null,
            } }));
        }
        finally { if (signal.aborted) compiler.close(); }
      })();
      const interrupted = new Promise((_, reject) => {
        abortHandler = () => reject(signal.reason);
        signal.addEventListener('abort', abortHandler, { once: true });
      });
      const outcome = await Promise.race([work, interrupted]);
      if (current.current !== job || trialSignal?.aborted) return;
      if (collection) {
        if (!signal.aborted && collectionIsCurrent(collection)) {
          const { failure } = collection;
          const reviewed = collectedCompileDiagnostics(failure, outcome);
          failure.completed = reviewed.status !== 'unavailable';
          // Preview-only output cannot enter saved builds, source mapping, sharing or evidence.
          const partial = reviewed.status !== 'unavailable' && outcome.partialPdf?.byteLength ? {
            partial: true, project: failure.project, pdf: new Blob([outcome.partialPdf], { type: 'application/pdf' }),
            map: parseSyncTeX(null, failure.project.files, failure.project.main),
            errorCount: (reviewed.issues ?? failure.issues).filter(issue => issue.severity === 'error').length,
          } : null;
          setCollectionResult({ failure, ...reviewed, partial });
        }
        return;
      }
      if (!canPublish()) return;
      if (outcome.previous) {
        const duration = performance.now() - job.started;
        const build = { ...outcome.previous, project: data, duration,
          result: { ...outcome.previous.result, project: data, duration, worksheetBindings: job.worksheetBindings } };
        publishBuild(build, undefined, null, job.retainPreview);
        return build;
      }
      if (outcome.success) job.progress('preview', '');
      const build = await compileBuild(outcome, data, job.started, signal, { packageMirrorOff: !trial && externalPackages === false },
        trial ? null : publishedBuild.current?.result);
      signal.throwIfAborted();
      if (current.current !== job || trialSignal?.aborted || !canPublish()) return;
      const anchor = sourceErrorAnchor(data, outcome, build.issues);
      if (!trial) {
        if (build.result) build.result.worksheetBindings = job.worksheetBindings;
        if (build.result && bibliographyCache && bibliographyIsCurrent()) {
          build.localDraft = bibliographyCache;
          build.packageAccess = externalPackages;
          build.biberOutput = outcome.biberDraftOutput;
        }
        publishBuild(build, undefined, anchor ? { project: data, issues: build.issues, externalPackages, anchor,
          collectAutomatically: job.requested } : null, job.retainPreview);
        if (build.biberOutput && !outcome.reusedBiberOutput) {
          void bibliographyCache.write(outcome.biberDraftOutput).catch(() => {});
        }
      } else if (anchor && savedCompileDiagnosticApplies(anchor, data.files)) {
        build.reportableSourceFailure = true;
      }
      return build;
    } catch (error) {
      if (current.current !== job) return;
      if (runner.current?.compiler === compiler) {
        compiler?.close();
        runner.current = null;
      }
      if (trialSignal?.aborted) return;
      if (collection) {
        if (collectionIsCurrent(collection)) setCollectionResult({ failure: collection.failure, status: 'unavailable' });
        return;
      }
      if (!trial && error.assetRecovery && (!automatic || usesSiglum(automaticSource(automatic, diagnosticContext.current)?.engine))) {
        requestSiteRecovery();
      }
      if (error.runtimeDownload) {
        runtimeHold.current = error.runtimeDownload;
        setRuntimeDownload(error.runtimeDownload);
      }
      if (!canPublish()) return;
      // The XeLaTeX worker returns a DOMException whose numeric code is reserved.
      const fontIssue = error.issue ?? error.code;
      const failure = error.compileFailure ?? (['public-font-unavailable', 'public-font-integrity'].includes(fontIssue)
        ? { code: fontIssue, stage: 'font-assets' } : undefined);
      const build = { project: data, ...compileTranscript(error.cause?.message || error.message || ''), bibliographyLog: '', recovery: null, result: null,
        ...(error.runtimeDownload && { runtimeDownload: error.runtimeDownload }),
        issues: [{ severity: 'error', message: error.message, runtime: true, offlineRecovery: error.offlineRecovery,
          ...(error.runtimeDownload && { runtimeDownload: error.runtimeDownload }),
          ...(failure && { compileFailure: failure }) }] };
      if (!trial) publishBuild(build);
      return build;
    } finally {
      deadline.close();
      job.progress = null;
      trialSignal?.removeEventListener('abort', cancelTrial);
      signal.removeEventListener('abort', abortHandler);
      if (current.current === job) {
        current.current = null;
        setTask(null);
        if (queuedManual.current === job) {
          queuedManual.current = null;
          setManualQueued(false);
          const context = diagnosticContext.current;
          // Workbench captures the current source and saved proof at execution, not at the shortcut.
          if (sameManualScope(job.manual, context)) void context.startManual?.();
        }
      }
      finishOffline();
    }
  }, [automaticIsCurrent, collectionIsCurrent, materializeProject, publishBuild]);

  const run = useCallback(async (data, supersede = false, trial = null, { requested = false, freshAuxiliary = false, automatic, onSavedSuccess } = {}) => {
    if (!data?.main || !automaticIsCurrent({ automatic, project: data, externalPackages })) return;
    const background = trial?.background === true;
    const trialSignal = trial?.signal;
    trialSignal?.throwIfAborted();
    const held = data.engine !== 'xelatex' && runtimeHold.current;
    if (held && (!requested || held.retryAt > Date.now())) return heldRuntimeBuild(data, held);
    const checking = current.current;
    if (!trial && checking?.background && checking.collection && checking.externalPackages === externalPackages &&
        sameManualScope(checking.manual, diagnosticContext.current)) {
      // A correction can arrive while TeX is looking for more errors. Killing
      // this worker would require downloading it again on an offline tab.
      // Allow only the most recent request to continue after the pass.
      const request = {};
      checking.nextCompile = request;
      setManualQueued(true);
      await checking.completion;
      if (checking.nextCompile !== request) return;
      setManualQueued(false);
      const context = diagnosticContext.current;
      if (checking.controller.signal.aborted || current.current || !sameManualScope(checking.manual, context) ||
          context.externalPackages !== externalPackages || !sameTypesetting(data, context.readDiagnosticSource()) ||
          !automaticIsCurrent({ automatic, project: data, externalPackages })) return;
    }
    if (current.current) {
      if (!supersede && (background || !current.current.background)) return;
      stop(false);
      setManualQueued(false);
    }
    if (held) {
      runtimeHold.current = null;
      setRuntimeDownload(null);
    }
    if (!trial) stoppedDraft.current = null;
    const { manualScope: scope, readDiagnosticSource: read, getBibliographyCache, retainPreview } = diagnosticContext.current;
    const job = { controller: new AbortController(), started: performance.now(), project: data,
      controlProgress: createCompileControlProgress(data.engine),
      trial: Boolean(trial), background, manual: { scope, read }, externalPackages: !trial?.localPackagesOnly && externalPackages,
      retryPackages: requested || trial?.retryPackages === true, materializeProject: trial?.materializeProject,
      automatic, requested, freshAuxiliary, collection: trial?.collection, retainedProgress: trial?.retainedProgress,
      // Retain the exact room and revision from the start of this build. A later save cannot certify an earlier run.
      onSavedCompile: !trial && (requested || automatic) ? diagnosticContext.current.captureSavedCompile?.(data, onSavedSuccess) : null,
      bibliographyCache: !trial && !automatic?.isCurrent && getBibliographyCache?.(),
      retainPreview,
      worksheetBindings: !trial && captureWorksheetVersion(data) };
    current.current = job;
    job.completion = runBuild(job, trialSignal);
    const build = await job.completion;
    if (build && publishedBuild.current === build) {
      job.onSavedCompile?.(build);
      if (job.requested && !job.trial && build.result?.pdf) recordToolSuccess();
    }
    return build;
  }, [automaticIsCurrent, captureWorksheetVersion, externalPackages, runBuild, stop]);

  const runRequested = useCallback((data, { freshAuxiliary, onSavedSuccess } = {}) =>
    run(data, false, null, { requested: true, freshAuxiliary, onSavedSuccess }), [run]);
  const requestManual = useCallback(() => {
    const context = diagnosticContext.current;
    if (context.manualScope == null || !context.startManual) return;
    const active = current.current;
    if (!active || active.background) return context.startManual();
    if (active.trial || !sameManualScope(active.manual, context)) return;
    queuedManual.current = active;
    setManualQueued(true);
  }, []);
  const runVerified = useCallback((data, isCurrent, { idleOnly = false } = {}) => {
    if (idleOnly && current.current) return;
    return run(data, false, null, { automatic: { read: diagnosticContext.current.readDiagnosticSource, isCurrent } });
  }, [run]);

  const collectMoreErrors = useCallback((background = false) => {
    const failure = collectableFailure.current;
    const read = diagnosticContext.current.readDiagnosticSource;
    if (!failure || failure.completed || !read || current.current || runtimeHold.current) return;
    const collection = { failure, read };
    if (!collectionIsCurrent(collection)) return;
    if (background) {
      if (!failure.collectAutomatically || failure.automaticStarted || isStoppedDraft(failure.project)) return;
      failure.automaticStarted = true;
    }
    setCollectionResult(null);
    return run(failure.project, false, { collection, background });
  }, [collectionIsCurrent, isStoppedDraft, run]);

  const compileForPreview = useCallback(async (data, wanted, onQueue) => {
    while (wanted()) {
      const active = current.current;
      if (!active || active.background) {
        onQueue(false);
        return run(data);
      }
      const sameBuild = !active.trial && active.externalPackages === externalPackages && sameTypesetting(active.project, data);
      onQueue(!sameBuild);
      const result = await active.completion;
      if (sameBuild) return result;
    }
  }, [externalPackages, run]);

  // An explicit preview or Retry can follow an offline package miss. Only
  // background refreshes should reuse the automatic package backoff.
  const trialCompile = useCallback((candidate, signal, background = false, { retryPackages = !background, materializeProject } = {}) =>
    run(candidate, false, { signal, background, retryPackages, materializeProject }), [run]);
  const compileLocalTrial = useCallback((candidate, signal, { materializeProject } = {}) =>
    run(candidate, false, { signal, background: true, localPackagesOnly: true, materializeProject }, { freshAuxiliary: true }), [run]);

  const compileHistorical = useCallback(async (draft, signal, onProgress) => {
    while (current.current && !(current.current.collection && current.current.background)) {
      const previous = current.current;
      onProgress('queue');
      await abortableCompile(signal, () => previous.completion);
    }
    onProgress('load');
    // The retained source and attachments are already verified. Reuse the editor's single compiler without publishing its output.
    const build = await run(draft, false, { signal, retainedProgress: onProgress, materializeProject: alreadyMaterialized },
      { requested: true, freshAuxiliary: true });
    signal.throwIfAborted();
    if (!build?.result?.pdf) throw retainedCompileError(build?.issues ?? []);
    return build.result.pdf;
  }, [run]);

  useEffect(() => {
    if (!auto || task || !project.main || isStoppedDraft(project) ||
        !failed && sameTypesetting(result?.project, project)) return;
    if (project.engine !== 'xelatex' && runtimeDownload) return;
    const automatic = { read: readDiagnosticSource };
    let timer;
    const schedule = () => {
      timer = setTimeout(() => {
        if (!isStoppedDraft(project)) void run(project, false, null, { automatic });
      }, 1200);
    };
    // Cached compilers still work offline. Only pause after an actual module
    // failure, and let the latest draft resume on reconnect. Manual retry stays available.
    if (navigator.onLine === false && issues.some(issue => issue.compileFailure?.code === 'compiler-unavailable')) {
      window.addEventListener('online', schedule, { once: true });
      return () => {
        window.removeEventListener('online', schedule);
        clearTimeout(timer);
      };
    }
    if (!sameTypesetting(attempted.current, project)) schedule();
    return () => clearTimeout(timer);
  }, [auto, project, result, run, task, failed, issues, manualScope, readDiagnosticSource, runtimeDownload, isStoppedDraft]);

  const eligible = collectableFailure.current;
  const currentFailure = eligible && eligible.externalPackages === externalPackages && sameTypesetting(eligible.project, project);
  // Keep the completed pass with its original build as the draft changes.
  // Only the current source can start another pass or navigate to a location.
  const collected = collectionResult?.failure === eligible ? collectionResult : null;
  const collectionScheduled = currentFailure && eligible.collectAutomatically && !eligible.automaticStarted &&
    !eligible.completed && !task && !isStoppedDraft(eligible.project);
  useEffect(() => {
    if (!collectionScheduled) return;
    // Yield to the editor after the initial error becomes visible.
    const timer = setTimeout(() => { void collectMoreErrors(true); }, 0);
    return () => clearTimeout(timer);
  }, [collectMoreErrors, collectionScheduled, eligible]);
  const diagnosticsAction = currentFailure && readDiagnosticSource && !runtimeDownload ? {
    scheduled: collectionScheduled,
    run: collectMoreErrors, disabled: Boolean(task) || eligible.completed === true,
    collecting: current.current?.collection?.failure === eligible,
    stop: () => { if (current.current?.collection?.failure === eligible) stop(); },
    status: collected?.status, limited: collected?.limited,
  } : null;
  const waitingForDiagnostics = Boolean(current.current?.nextCompile && manualQueued);
  const visibleTask = current.current?.retainedProgress ? null :
    waitingForDiagnostics && task ? { ...task, background: false, trial: false } : task;
  return { result, partial: currentFailure ? collected?.partial : null, publishedBuild: publishedBuild.current, task: visibleTask?.background ? null : visibleTask,
    backgroundTask: visibleTask?.background ? visibleTask : null,
    manualQueued: waitingForDiagnostics || (manualQueued && sameManualScope(queuedManual.current?.manual, diagnosticContext.current)), stopped: isStoppedDraft(project),
    log: collected?.log ?? log, logTruncated: collected?.logTruncated ?? logTruncated, logTruncatedAtEnd: Boolean(collected?.logTruncated),
    bibliographyLog, bibliographyRecovery, issues: collected?.issues ?? issues, failed, diagnosticsAction,
    collectedProject: collected?.issues ? eligible.project : null,
    runtimeDownload: project.engine === 'xelatex' ? null : runtimeDownload,
    current: sameTypesetting(attempted.current, project),
    foregroundBusy: () => Boolean(current.current && !current.current.background),
    idle: () => !current.current,
    run, runRequested, requestManual, runVerified, stop, stopRequested, compileForPreview, trialCompile, compileLocalTrial, compileHistorical, publishBuild };
}
