import { parse } from 'libpg-query';
import { planDatabaseDrawing } from './database-drawing.js';
import { maxDiagramObjects } from './model.js';
import { maskPgDumpEnvelope } from './postgres-format.js';
import { postgresSchema } from './postgres-schema.js';

const messages = { empty: 'postgresEmpty', capacity: 'postgresCapacity', bounds: 'postgresBounds', longText: 'postgresLongText' };

function sourceLocations(source) {
  const encoder = new TextEncoder();
  const starts = [0], offsets = [0];
  const lineBreaks = /\r\n?|\n/g;
  let index = 0;
  for (const match of source.matchAll(lineBreaks)) {
    const end = match.index + match[0].length;
    starts.push(starts.at(-1) + encoder.encode(source.slice(index, end)).length);
    offsets.push(end);
    index = end;
  }
  const lineIndex = (byte) => {
    let low = 0, high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= byte) low = middle;
      else high = middle;
    }
    return low;
  };
  const bytes = encoder.encode(source);
  const decoder = new TextDecoder();
  const space = /^(?:\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/)+/;
  return {
    byteLine: (byte) => lineIndex(byte) + 1,
    statementLine(byte) {
      const line = lineIndex(byte);
      const offset = offsets[line] + decoder.decode(bytes.subarray(starts[line], byte)).length;
      const prefix = source.slice(offset).match(space)?.[0] ?? '';
      return line + prefix.split(/\r\n?|\n/).length;
    },
  };
}

export async function planPostgresDrawing(source, available = maxDiagramObjects) {
  let ast;
  try {
    ast = await parse(maskPgDumpEnvelope(source));
  } catch (failure) {
    if (!failure.sqlDetails) return { issue: { code: 'postgresEngine' } };
    const position = failure.sqlDetails.cursorPosition;
    const line = position >= 0 ? [...source].slice(0, position).join('').split(/\r\n?|\n/).length : undefined;
    return { issue: { code: 'postgresSyntax', ...(line && { line }) } };
  }
  return planDatabaseDrawing(postgresSchema(ast.stmts ?? [], sourceLocations(source)), available, messages);
}
