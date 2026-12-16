import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { automaticTrialPreference, rememberAutomaticTrial } from './library.js';
import { declaredEngine, languageEngine, projectDocuments, sourceEngineRequirements, sameTypesetting, snapshot } from './project.js';

const quietPeriod = 1600;

export function fileTrialDraft(project, path, engine) {
  const source = project.files[path];
  if (!path || path === project.main || !projectDocuments({ [path]: source }).roots.length) return null;
  return { ...project, main: path, engine: engine || languageEngine(sourceEngineRequirements(source)) || declaredEngine(source) || project.engine };
}

export function matchesFileTrial(draft, path, engine) {
  return Boolean(draft && draft.main === path && draft.engine === engine);
}

export function useFileTrials(id, doc, project, compile, busy) {
  const [pin, setPin] = useState(() => automaticTrialPreference(id));
  const [entries, setEntries] = useState([]);
  const [pending, setPending] = useState(null);
  const selectedPin = useRef(pin);
  const job = useRef(null);
  const pinnedDraft = useMemo(() => pin && fileTrialDraft(project, pin.path, pin.engine), [project, pin]);
  const pinnedEntry = pin && entries.find(({ attempt }) => matchesFileTrial(attempt.project, pin.path, pin.engine));

  useEffect(() => () => {
    job.current?.controller.abort();
    job.current = null;
  }, []);

  const cancel = useCallback((manualOnly = false) => {
    const active = job.current;
    if (!active || (manualOnly && active.automatic)) return;
    job.current = null;
    active.controller.abort();
    setPending(null);
  }, []);
  const cancelManual = useCallback(() => cancel(true), [cancel]);

  function setAutomatic(draft) {
    if (job.current?.automatic) cancel();
    const next = draft ? { path: draft.main, engine: draft.engine } : null;
    selectedPin.current = next;
    setPin(next);
    rememberAutomaticTrial(id, next);
  }

  const start = useCallback(async (draft, automatic = false) => {
    if (job.current && (automatic || !job.current.automatic)) return null;
    if (job.current) cancel();
    const active = { draft, automatic, controller: new AbortController() };
    job.current = active;
    setPending(active);
    try {
      const build = await compile(draft, active.controller.signal, automatic, { retryPackages: !automatic });
      if (job.current !== active) return null;
      if (build) {
        const pinned = selectedPin.current;
        setEntries((previous) => {
          const matches = ({ attempt }) => matchesFileTrial(attempt.project, draft.main, draft.engine);
          const old = previous.find(matches);
          const remaining = previous.filter((entry) => !matches(entry));
          const other = (pinned && remaining.find(({ attempt }) => matchesFileTrial(attempt.project, pinned.path, pinned.engine))) || remaining[0];
          const entry = { attempt: build, result: build.result || old?.result };
          return other ? [entry, other] : [entry];
        });
      }
      return build;
    } finally {
      if (job.current === active) {
        job.current = null;
        setPending(null);
      }
    }
  }, [cancel, compile]);

  useEffect(() => {
    if (!pinnedDraft || busy || pending || sameTypesetting(pinnedEntry?.attempt.project, pinnedDraft)) return;
    const timer = setTimeout(() => {
      // Check the live draft in case a peer edit has arrived before React renders it.
      if (selectedPin.current !== pin) return;
      const draft = fileTrialDraft(snapshot(doc), pin.path, pin.engine);
      if (sameTypesetting(draft, pinnedDraft)) void start(draft, true);
    }, quietPeriod);
    return () => clearTimeout(timer);
  }, [busy, doc, pending, pin, pinnedDraft, pinnedEntry, start]);

  return { pin, pinnedDraft, entries, pending, start, cancel, cancelManual, setAutomatic };
}
