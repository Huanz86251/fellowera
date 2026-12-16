import { compileWarningTopic } from './diagnostics.js';
import { referenceVerification } from './referenceTools.js';

export function formattedReferenceIssue(plan, build, baselineIssues = []) {
  const issue = build?.issues.find(({ severity }) => severity === 'error');
  if (issue || !build?.result) return { type: 'failed', ...issue };
  const verification = referenceVerification(plan.draft, build.result);
  const proof = ['verified', 'conflict'].includes(verification) ? build.result.references : null;
  const equation = plan.mode === 'equation';
  const supported = proof?.formats?.[equation ? 'equation' : 'named'];
  const targets = new Map((proof?.rows || []).filter((row) => !row.duplicate && (equation
    ? row.counter === 'equation' || row.origin && row.anchor?.startsWith('equation.') : typeof row.namedType === 'string'))
    .map(({ name, namedType }) => [name, namedType]));
  const selectedTypes = new Set(plan.keys.map((key) => targets.get(key)));
  const warningKey = (message) => message.replace(/\s+on input line \d+\.?$/, '');
  const earlierWarnings = new Set(baselineIssues.map(({ message }) => warningKey(message)));
  const warnings = build.issues.filter(({ message }) => {
    const { type, key } = compileWarningTopic(message);
    return type === 'reference' && plan.keys.includes(key)
      || !equation && type === 'reference-format' && (selectedTypes.has(key) || !earlierWarnings.has(warningKey(message)));
  });
  const undefinedReference = warnings.find(({ path, line }) => (!path || path === plan.path) && line === plan.focus?.line) || warnings[0];
  if (undefinedReference) return { type: 'failed', ...undefinedReference };
  return supported && plan.keys.every((key) => targets.has(key)) ? null : { type: 'unverified' };
}
