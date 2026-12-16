import { newId, sameTypesetting } from './project.js';
import { sha256, typesettingFingerprint } from './reviewExchange.js';
import { reviewTrialImpact } from './reviewTrialImpact.js';

const detailLimit = 60;

function warningSummary(current, before, trial) {
  const { warnings, limited, references } = reviewTrialImpact(current, before, trial);
  return {
    comparison: limited ? 'limited' : warnings ? 'available' : 'no-baseline',
    referenceCount: references.length,
    trialWarnings: trial.issues.filter(({ severity }) => severity === 'warning').length,
    ...(warnings && {
      engineChanged: warnings.engineChanged,
      added: warnings.added.length,
      cleared: warnings.cleared.length,
      frequency: warnings.frequency.length,
      retained: warnings.retained.length,
    }),
  };
}

export async function makeReviewRecord({ plan, applied, published, context, discussions, time = Date.now() }) {
  const { trial, exchange, rows, decisions, approvedBy } = context;
  const chosen = new Map(plan.chosen.map(({ row, choice }) => [row.id, choice.mode]));
  const locations = new Map(discussions.map(({ id, path, line }) => [id, { path, line }]));
  const actions = new Map(plan.reviewActions.map((action) => [action.id, action]));
  const repairs = rows.flatMap(({ id }) => decisions.get(id)?.repairs || []);
  const choices = rows.slice(0, detailLimit).map(({ id, kind, path, line, key }) => {
    const action = actions.get(id);
    const location = action && locations.get(action.thread);
    const mode = chosen.get(id) || 'keep';
    return { kind, mode, key, path: location?.path || path, line: location?.line || line };
  });
  const status = published ? 'verified' : sameTypesetting(plan.current, applied) ? 'unchanged'
    : !trial ? 'skipped' : !trial.trial.result ? 'failed' : 'unconfirmed';
  const summary = published && warningSummary(plan.current, trial.baseline, published.result);
  const [sourceSha256, pdfSha256] = await Promise.all([
    typesettingFingerprint(applied),
    published && published.result.pdf.arrayBuffer().then(sha256),
  ]);
  return {
    version: 1, id: newId(), time, title: applied.title,
    reviewer: exchange.reviewer, requestId: exchange.id, requestSha256: exchange.fingerprint,
    ...(approvedBy && { approvedBy }),
    main: applied.main, engine: applied.engine, rebuildBibliography: applied.regenerateBibliography === true,
    status, sourceSha256, pdfSha256, summary,
    choiceCount: rows.length, acceptedCount: plan.chosen.length,
    appliedFileCount: plan.changes.length, discussionCount: plan.reviewActions.length,
    repairCount: repairs.length, repairs: repairs.slice(0, detailLimit), choices,
  };
}
