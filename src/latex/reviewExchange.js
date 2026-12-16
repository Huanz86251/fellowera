import { engines, projectPath, reviewThreadLimit, texFile, validLocalId } from './project.js';
import { isPrivateAssetReference } from './privateAssetReference.js';

export function reviewExchange(data) {
  if (data?.version !== 1 || !['request', 'response'].includes(data.kind) || !validLocalId(data.id)
    || typeof data.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(data.fingerprint)
    || !Number.isSafeInteger(data.time) || data.time < 0 || data.time > 8.64e15) return null;
  const { version, kind, id, fingerprint, time } = data;
  const reviewer = typeof data.reviewer === 'string' ? data.reviewer.trim().slice(0, 80) : '';
  return { version, kind, id, fingerprint, time, ...(kind === 'response' && reviewer && { reviewer }) };
}

function commentPath(path) {
  try { return projectPath(path); }
  catch { return null; }
}

export function portableReviews(comments) {
  if (!Array.isArray(comments)) return [];
  return comments.slice(0, reviewThreadLimit).filter((item) => item && commentPath(item.path)
    && Number.isSafeInteger(item.line) && item.line > 0 && item.line <= 2_000_000
    && typeof item.body === 'string' && item.body.length <= 4000).map((item) => ({
    ...(validLocalId(item.id) && { id: item.id }),
    path: item.path, line: item.line, body: item.body,
    author: typeof item.author === 'string' ? item.author.slice(0, 80) : '',
    resolved: item.resolved === true,
    ...(item.sourceUnavailable === true && { sourceUnavailable: true }),
    replies: Array.isArray(item.replies) ? item.replies.slice(0, 2000).filter((reply) => typeof reply?.body === 'string').map((reply) => ({
      ...(validLocalId(reply.id) && { id: reply.id }),
      body: reply.body.slice(0, 4000), author: typeof reply.author === 'string' ? reply.author.slice(0, 80) : '',
    })) : [],
  }));
}

const encoder = new TextEncoder();

export async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('Open the LaTeX workbench on localhost or HTTPS to verify a review ZIP.');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function fileFingerprints(project) {
  const items = [];
  for (const path of Object.keys(project.files).sort()) {
    const value = project.files[path];
    if (isPrivateAssetReference(value)) {
      items.push([path, 'file', value.sha256]);
      continue;
    }
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    items.push([path, typeof value === 'string' ? 'text' : 'file', await sha256(bytes)]);
  }
  return items;
}

export async function typesettingFingerprint(project) {
  const items = await fileFingerprints(project);
  const description = [project.main, project.engine, project.regenerateBibliography === true, items];
  if (project.publicFont !== undefined) description.push(project.publicFont);
  return sha256(encoder.encode(JSON.stringify(description)));
}

export async function reviewFingerprint(project) {
  const items = await fileFingerprints(project);
  return sha256(encoder.encode(JSON.stringify([
    project.title, project.main, project.engine, project.regenerateBibliography === true, items, portableReviews(project.comments),
  ])));
}

export function reviewSettings(project) {
  return {
    title: typeof project.title === 'string' && project.title ? project.title.slice(0, 120) : 'Untitled project',
    main: project.main,
    engine: engines.includes(project.engine) ? project.engine : 'pdflatex',
    regenerateBibliography: project.regenerateBibliography === true,
    ...(project.publicFont && { publicFont: project.publicFont }),
  };
}

export function validReviewMain(project) {
  return typeof project.main === 'string' && texFile(project.main) && Object.hasOwn(project.files, project.main)
    && typeof project.files[project.main] === 'string';
}
