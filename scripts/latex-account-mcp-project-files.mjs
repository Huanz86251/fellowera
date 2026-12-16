import { z } from 'zod/v4';
import { projectReviewArchivePath } from '../src/latex/archive.js';
import { fileByteLimit, projectPath, textByteLimit, textFile } from '../src/latex/project.js';

export const maxMcpWorkspaceInputBytes = 4 * 1024 * 1024;
export const mcpProjectPathInput = z.string().min(1).max(240);
export const mcpProjectBase64Input = z.string().max(Math.ceil(maxMcpWorkspaceInputBytes / 3) * 4);
export const mcpProjectFileInput = z.union([
  z.strictObject({ path: mcpProjectPathInput, text: z.string().max(textByteLimit) }),
  z.strictObject({ path: mcpProjectPathInput, base64: mcpProjectBase64Input }),
]);

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

export function readMcpProjectFilePath(path) {
  if (typeof path !== 'string' || !path.isWellFormed()) {
    fail('project-file-input', 'Supply a well-formed project-relative file path.');
  }
  try { projectPath(path); }
  catch (error) { fail('project-file-input', error.message); }
  if (path.toLowerCase() === projectReviewArchivePath) fail('project-file-input', 'The path is reserved for review ZIP metadata.');
  return path;
}

export function readMcpProjectBase64(value, { maxBytes, label }) {
  const invalid = () => fail('project-file-input', 'Supply standard Base64 with required padding for ' + label + '.');
  if (typeof value !== 'string' || value.length % 4 !== 0) invalid();
  const padding = value.endsWith('==') ? 2 : Number(value.endsWith('='));
  if (value.length / 4 * 3 - padding > maxBytes) {
    fail('project-file-too-large', 'The byte limit for ' + label + ' is ' + maxBytes + '.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) invalid();
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function readMcpProjectFile(input, { maxBytes = maxMcpWorkspaceInputBytes } = {}) {
  const parsed = mcpProjectFileInput.safeParse(input);
  if (!parsed.success) fail('project-file-input', 'Each file needs a path and either text or base64.');
  const { path: name, text, base64 } = parsed.data;
  const path = readMcpProjectFilePath(name);
  const label = JSON.stringify(path);
  if (textFile(path)) {
    if (typeof text !== 'string' || !text.isWellFormed()) {
      fail('project-file-input', 'Supply well-formed text for ' + label + '.');
    }
    const limit = Math.min(maxBytes, textByteLimit);
    if (Buffer.byteLength(text) > limit) fail('project-file-too-large', 'The byte limit for ' + label + ' is ' + limit + '.');
    return text;
  }
  return readMcpProjectBase64(base64, { maxBytes: Math.min(maxBytes, fileByteLimit), label });
}
