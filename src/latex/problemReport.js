import { accountApiRequest } from '../shared/account-api.js';
import { webLocale } from '../app/web-locales.js';
import copy from './problemReportCopy.json' with { type: 'json' };

const logBytes = 8 * 1024;
const browsers = [
  ['Edge', /\b(?:Edg|EdgA|EdgiOS)\/(\d{1,4})(?=[.\s]|$)/u],
  ['Opera', /\bOPR\/(\d{1,4})(?=[.\s]|$)/u],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d{1,4})(?=[.\s]|$)/u],
  ['Chromium', /\b(?:Chrome|HeadlessChrome|Chromium|CriOS)\/(\d{1,4})(?=[.\s]|$)/u],
  ['Safari', /\bVersion\/(\d{1,4})(?=[.\s]|$).*?\bSafari\//u],
];

export function latexProblemCopy(locale) {
  return copy[webLocale(locale).id] ?? copy.en;
}

export function latexProblemContext({ compiling, failed, runtimeUnavailable }) {
  if (compiling) return { stage: 'compile', code: 'LTX-001' };
  if (runtimeUnavailable) return { stage: 'runtime', code: 'LTX-102' };
  if (failed) return { stage: 'compile', code: 'LTX-101' };
  return { stage: 'workbench', code: 'LTX-000' };
}

export function latexLoadedBuild(moduleUrl = import.meta.url) {
  const path = new URL(moduleUrl).pathname;
  return /\/assets\/([A-Za-z0-9_-]{1,72}-[A-Za-z0-9_-]{8})\.js$/u.exec(path)?.[1] ?? 'development';
}

export function latexProblemMetadata({ stage, code }, userAgent, moduleUrl = import.meta.url) {
  const build = latexLoadedBuild(moduleUrl);
  for (const [name, token] of browsers) {
    const major = token.exec(userAgent)?.[1];
    if (major) return { build, browser: name + ' ' + major, stage, code };
  }
  return { build, browser: 'unknown', stage, code };
}

function compilerLogExcerpt(log) {
  const bytes = new TextEncoder().encode(log.slice(-logBytes));
  let start = Math.max(0, bytes.length - logBytes);
  while ((bytes[start] & 0xc0) === 0x80) start++;
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(start));
}

function reportFields({ build, browser, stage, code }, description) {
  const report = { build, browser, stage, code };
  if (description?.trim()) report.description = description.trim();
  return report;
}

export function latexProblemReportText(metadata, log, description) {
  const report = reportFields(metadata, description);
  if (log) report.compilerLogExcerpt = compilerLogExcerpt(log);
  // Keep directional formatting visible in the preview and in the copied JSON.
  return JSON.stringify(report, null, 2).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
    (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')) + '\n';
}

// Local copies can include a compiler excerpt. Never use that JSON as the wire payload.
export async function sendProblemReport(metadata, description, operationId, signal) {
  const response = await accountApiRequest(fetch, '/api/latex/problem-reports', {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId, ...reportFields(metadata, description) }),
  });
  if (response.status === 429) return { error: 'limited' };
  if (response.status !== 201 && response.status !== 200) return { error: 'failed' };
  const { reportId } = await response.json();
  return typeof reportId === 'string' && /^FE-[0-9A-F]{16}$/u.test(reportId) ? { reportId } : { error: 'failed' };
}
