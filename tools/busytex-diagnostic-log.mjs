import { busytexDiagnosticLogBytes, busytexDiagnosticProjectionBytes } from '../src/latex/runtime-config.js';

// Keep configuration local to the serialized classic worker even after Vite transforms module imports.
const logByteLimit = busytexDiagnosticLogBytes;
const projectionByteLimit = busytexDiagnosticProjectionBytes;
const duplicateFontMapWarning = /^pdfTeX warning: \/bin\/busytex \(file \/texlive\/texmf-dist\/texmf-var\/fonts\/map\/pdftex\/updmap\/pdftex\.map\): fontmap entry for `[A-Za-z0-9_.+-]{1,64}' already exists, duplicates ignored\r?$/u;

const hasDuplicateFontMapWarning = new RegExp(duplicateFontMapWarning.source, 'mu');

function projectDiagnosticLog(FS, stream, size, now) {
  const chunk = new Uint8Array(16 * 1024);
  const inputLimit = Math.min(size, 2 * 1024 * 1024);
  const lineLimit = 65_536;
  const deadline = now() + 50;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const kept = [];
  let pending = '';
  let position = 0;
  let outputBytes = 0;
  let lines = 0;
  let removed = false;

  function append(line, newline) {
    const omit = newline && duplicateFontMapWarning.test(line);
    const text = omit ? (line.endsWith('\r') ? '\r\n' : '\n') : line + (newline ? '\n' : '');
    const bytes = /[^\x00-\x7f]/u.test(text) ? encoder.encode(text).length : text.length;
    if (lines === lineLimit || outputBytes + bytes > projectionByteLimit) return false;
    kept.push(text);
    lines++;
    outputBytes += bytes;
    removed ||= omit;
    return true;
  }

  const result = (truncated) => removed ? { log: kept.join(''), truncated } : undefined;
  while (position < inputLimit && now() <= deadline) {
    const read = FS.read(stream, chunk, 0, Math.min(chunk.length, inputLimit - position), position);
    if (read <= 0) return result(true);
    position += read;
    const text = pending + decoder.decode(chunk.subarray(0, read), { stream: position !== size });
    let from = 0;
    for (let end; (end = text.indexOf('\n', from)) !== -1; from = end + 1) {
      if (!append(text.slice(from, end), true)) return result(true);
    }
    pending = text.slice(from);
    if (pending.length > chunk.length) return result(true);
  }

  if (position !== size) return result(true);
  return result(Boolean(pending && !append(pending, false)));
}

export function readBusytexDiagnosticLog(FS, path, result, engine, now = () => performance.now()) {
  const limit = logByteLimit;
  try {
    const size = FS.stat(path).size;
    const bytes = new Uint8Array(Math.min(size, limit));
    const stream = FS.open(path, 'r');
    try {
      const read = FS.read(stream, bytes, 0, bytes.length, 0);
      const logTruncated = read < size;
      const log = new TextDecoder().decode(bytes.subarray(0, read), { stream: logTruncated });
      const output = { log, logTruncated };
      if (engine === 'pdflatex' && logTruncated && hasDuplicateFontMapWarning.test(log)) {
        // A failed supplemental read must not replace the existing raw prefix.
        try {
          const projection = projectDiagnosticLog(FS, stream, size, now);
          if (projection) output.projection = projection;
        } catch { /* Keep the original raw result. */ }
      }
      return output;
    } finally { FS.close(stream); }
  } catch {
    const stdout = result.stdout || '', stderr = result.stderr || '';
    const log = stdout.slice(0, limit) + (stderr ? '\n' + stderr.slice(0, limit) : '');
    return { log: log.slice(0, limit), logTruncated: stdout.length + (stderr ? 1 + stderr.length : 0) > limit };
  }
}

export const busytexDiagnosticLogWorkerSource = [
  'const logByteLimit = ' + logByteLimit + ';',
  'const projectionByteLimit = ' + projectionByteLimit + ';',
  'const duplicateFontMapWarning = ' + duplicateFontMapWarning + ';',
  'const hasDuplicateFontMapWarning = ' + hasDuplicateFontMapWarning + ';',
  String(projectDiagnosticLog), String(readBusytexDiagnosticLog),
].join('\n') + '\n';
