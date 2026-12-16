const retainedMatches = 160;

export function citationSearchState(files) {
  return { sources: files.map(({ name }) => ({ name, status: 'waiting', read: 0, issues: {}, issuePages: [] })),
    candidates: [], found: 0 };
}

export function pendingCitationSearch(search) {
  return search.sources.some(({ status }) => status === 'waiting' || status === 'scanning');
}

export async function searchCitationSources({ files, page, quote, current, open, update, signal }) {
  let state = current;
  function publish(index, source, hits = []) {
    const sources = state.sources.slice();
    sources[index] = source;
    const slots = retainedMatches - state.candidates.length;
    state = { sources, candidates: slots && hits.length ? [...state.candidates, ...hits.slice(0, slots)] : state.candidates,
      found: state.found + hits.length };
    update(state);
  }

  for (let index = 0; index < files.length; index++) {
    signal.throwIfAborted();
    let scope = state.sources[index];
    if (scope.status === 'done' || scope.status === 'unavailable') continue;
    let reader;
    try {
      ({ reader } = await open(files[index], signal));
      signal.throwIfAborted();
      if (scope.revision && scope.revision !== reader.revision) {
        publish(index, { ...scope, status: 'unavailable', issue: 'changed' });
        continue;
      }
      if (page && page > reader.total) {
        publish(index, { ...scope, status: 'unavailable', physicalPages: reader.total, issue: 'outside' });
        continue;
      }
      const start = page ?? 1;
      const last = page ?? reader.total;
      scope = { ...scope, status: 'scanning', revision: reader.revision, physicalPages: reader.total,
        from: start, last, next: scope.next ?? start };
      publish(index, scope);
      for (let physical = scope.next; physical <= last; physical++) {
        signal.throwIfAborted();
        let result;
        try { result = await reader.passages(physical, quote, signal); }
        catch (error) { result = { status: 'read-failed', matches: [], error: error.message }; }
        signal.throwIfAborted();
        if (result.status === 'layered') {
          publish(index, { ...scope, status: 'unavailable', issue: 'layered' });
          break;
        }
        const inspected = { ...scope, status: physical === last ? 'done' : 'scanning', read: scope.read + 1, next: physical + 1 };
        if (result.status !== 'absent' && result.status !== 'located') {
          inspected.issues = { ...scope.issues, [result.status]: (scope.issues[result.status] ?? 0) + 1 };
          inspected.issuePages = scope.issuePages.length < 12 ? [...scope.issuePages, { page: physical, status: result.status,
            ...(result.error && { error: result.error }) }] : scope.issuePages;
        }
        const repeated = result.matches.length > 1;
        const hits = result.matches.map(({ context, quote, ...position }, occurrence) => ({ id: `${index}:${physical}:${occurrence}`,
          file: index, name: scope.name, page: physical, revision: scope.revision, quote, position, context, repeated, occurrence: occurrence + 1 }));
        scope = inspected;
        publish(index, scope, hits);
        if ((physical - start) % 8 === 7) await new Promise((resume) => setTimeout(resume, 0));
      }
    } catch (error) {
      signal.throwIfAborted();
      publish(index, { ...scope, status: 'unavailable', issue: 'read-failed', error: error.message });
    } finally { reader?.close(); }
  }
}
