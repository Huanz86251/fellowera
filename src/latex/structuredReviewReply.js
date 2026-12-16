import { projectPath } from './projectPaths.js';
import { isReviewEventId } from './cloudReviewAudience.js';

// Omission leaves the choice to the assistant. No mode extends an existing grant.
export const validReviewTaskMode = mode => mode === undefined || ['comments', 'propose', 'edit'].includes(mode);

export const structuredReviewReplyLimits = Object.freeze({
  body: 4_000,
  total: 6_000,
  summary: 480,
  conclusion: 120,
  points: 8,
  sections: 6,
  nestedSections: 4,
  totalSections: 12,
  evidence: 4,
  totalEvidence: 12,
  topic: 96,
  option: 240,
  point: 1_800,
  title: 120,
  section: 2_800,
});

const limits = structuredReviewReplyLimits;
const invalidControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
export const reviewReplyPositions = Object.freeze(['agree', 'disagree', 'partial']);

export function normalizeReviewReplyConclusion(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { conclusion, position, agreesWithReplyId, disagreesWithReplyId } = value;
  if (conclusion === undefined && position === undefined && agreesWithReplyId === undefined && disagreesWithReplyId === undefined) return undefined;
  if (typeof conclusion !== 'string' || conclusion.length > limits.conclusion || !conclusion.trim() ||
      !conclusion.isWellFormed() || invalidControl.test(conclusion) || /[\r\n\t\p{Bidi_Control}]/u.test(conclusion) ||
      (position !== undefined && !reviewReplyPositions.includes(position)) ||
      (agreesWithReplyId !== undefined && (!isReviewEventId(agreesWithReplyId) || !['agree', 'partial'].includes(position))) ||
      (disagreesWithReplyId !== undefined && (!isReviewEventId(disagreesWithReplyId) || position !== 'disagree')) ||
      (agreesWithReplyId !== undefined && disagreesWithReplyId !== undefined)) return null;
  return { conclusion: conclusion.trim(), ...(position !== undefined && { position }), ...(agreesWithReplyId !== undefined && { agreesWithReplyId }),
    ...(disagreesWithReplyId !== undefined && { disagreesWithReplyId }) };
}

function invalid() {
  throw new TypeError('Invalid structured review reply.');
}

function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).every(key => allowed.includes(key))) invalid();
  return value;
}

function list(value, maximum, read) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maximum) invalid();
  return Array.from(value, read);
}

export function normalizeStructuredReviewReply(value) {
  let units = 0;
  let sections = 0;
  let references = 0;

  function text(value, maximum) {
    if (typeof value !== 'string' || value.length > maximum || !value.isWellFormed() || invalidControl.test(value)) invalid();
    const present = value.trim();
    if (!present || (units += present.length) > limits.total) invalid();
    return present;
  }

  function evidence(raw) {
    return list(raw, limits.evidence, value => {
      const { path, fromLine, toLine } = fields(value, ['path', 'fromLine', 'toLine']);
      if (++references > limits.totalEvidence || !Number.isSafeInteger(fromLine) || !Number.isSafeInteger(toLine) ||
          fromLine < 1 || toLine < fromLine || !projectPath(path).isWellFormed() || (units += path.length) > limits.total) invalid();
      return { path, fromLine, toLine };
    });
  }

  function section(raw) {
    const { title, text: body, evidence: refs } = fields(raw, ['title', 'text', 'evidence']);
    if (++sections > limits.totalSections) invalid();
    const result = { title: text(title, limits.title), text: text(body, limits.section) };
    const verified = evidence(refs);
    return { ...result, ...(verified.length && { evidence: verified }) };
  }

  function point(raw) {
    const { stance, text: body, topic, option, evidence: refs, sections } = fields(raw, ['stance', 'text', 'topic', 'option', 'evidence', 'sections']);
    if (stance !== 'agree' && stance !== 'disagree') invalid();
    const result = { stance, text: text(body, limits.point),
      ...(topic !== undefined && { topic: text(topic, limits.topic) }), ...(option !== undefined && { option: text(option, limits.option) }) };
    const verified = evidence(refs);
    const nested = list(sections, limits.nestedSections, section);
    return { ...result, ...(verified.length && { evidence: verified }), ...(nested.length && { sections: nested }) };
  }

  try {
    const { summary, points, sections } = fields(value, ['summary', 'points', 'sections']);
    const result = text(summary, limits.summary);
    const positions = list(points, limits.points, point);
    const detail = list(sections, limits.sections, section);
    return { summary: result, ...(positions.length && { points: positions }), ...(detail.length && { sections: detail }) };
  } catch {
    return null;
  }
}

export function structuredReviewReplyEvidence({ points = [], sections = [] }) {
  return [...sections.flatMap(section => section.evidence ?? []),
    ...points.flatMap(point => [...(point.evidence ?? []), ...(point.sections ?? []).flatMap(section => section.evidence ?? [])])];
}

export function filterStructuredReviewReplyEvidence({ summary, points, sections }, visible) {
  const filter = ({ evidence, ...value }) => {
    const current = evidence?.filter(visible);
    return { ...value, ...(current?.length && { evidence: current }) };
  };
  return { summary, ...(points && { points: points.map(({ sections, ...point }) => ({ ...filter(point),
    ...(sections && { sections: sections.map(filter) }) })) }), ...(sections && { sections: sections.map(filter) }) };
}
