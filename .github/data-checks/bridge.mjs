// One JSON line per case keeps generated data out of shell arguments.
import process from 'node:process';
import { createInterface } from 'node:readline';
import { atPath, canonicalPath, jsonPointer, readPath } from '../../src/data/json.js';
import { validateSchema } from '../../src/data/schema.js';
import { convertYamlJson } from '../../src/data/yaml-conversion.js';
import { delimitedCell, delimitedReader, delimitedRecord } from '../../src/shared/tabular.js';
import { webLocales } from '../../src/app/web-locales.js';
import { parseBibliographyInput } from '../../src/latex/bibliographyImport.js';
import { readBibliography } from '../../src/latex/bibliographyMetadata.js';
import { xmlPreview } from '../../src/reader/xml.js';
import { normalizeDecimal } from '../../src/shared/locale-number.js';

function convert({ kind, source, format, rows, separator, size, data, parts, pointer, schema, locale }) {
  switch (kind) {
    case 'locales': return webLocales.map(({ tag, dir }) => ({ tag, dir }));
    case 'decimal': return normalizeDecimal(source, locale);
    case 'bibliography': {
      const { entries } = parseBibliographyInput('sample.' + format, new TextEncoder().encode(source));
      const bib = entries.map(({ prefix, key, suffix }) => prefix + key + suffix).join('\n');
      const { details } = readBibliography({ 'library.bib': bib });
      return { bib, preview: entries.map(entry => entry.details.author),
        reopened: entries.map(entry => details.get('library.bib').get(entry.key).author) };
    }
    case 'xml': {
      const formatted = xmlPreview(source);
      return [formatted, xmlPreview(formatted)];
    }
    case 'yaml': return convertYamlJson(source, format);
    case 'csv': {
      const parsed = [];
      const reader = delimitedReader(separator, cells => parsed.push(cells));
      for (let i = 0; i < source.length; i += size) reader.write(source.slice(i, i + size));
      reader.close();
      const encoded = rows.map(row => delimitedRecord(row.map(cell => delimitedCell(cell, separator)), separator)).join('');
      return { parsed, encoded };
    }
    case 'pointer': {
      const path = canonicalPath(data, readPath(pointer));
      return { path, resolved: atPath(data, path), encoded: jsonPointer(parts) };
    }
    case 'schema': return validateSchema(JSON.stringify(data), JSON.stringify(schema)).valid;
    default: throw new Error('Unexpected test type');
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  try {
    console.log(JSON.stringify({ value: convert(JSON.parse(line)) }));
  } catch (error) {
    if (!error.issue) throw error;
    console.log(JSON.stringify({ issue: error.issue }));
  }
}
