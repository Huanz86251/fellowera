import { boxItem, diagramDefaults } from './model.js';

export function entityRowBoxes({ x, y, width }, header, height, fields) {
  return fields.map((field, index) => ({ ...field, x, y: y + header + index * height, width, height }));
}

const entityStyle = { ...diagramDefaults, color: '#374a64', fill: '#e8edf8', textColor: '#172a43',
  weight: 1.7, bold: true, fontSize: 17 };
const fieldStyle = { ...diagramDefaults, color: '#aab8ce', fill: '#ffffff', textColor: '#263955', weight: 1, fontSize: 15 };

function fieldText({ type, name, keys, comment }) {
  const text = [name, type, keys.length ? '[' + keys.join(', ') + ']' : '', comment].filter(Boolean).join('  ·  ');
  return text.length > 160 ? { label: text.slice(0, 159).replace(/[\ud800-\udbff]$/, '') + '…', note: text } :
    { label: text, ...(comment && { note: comment }) };
}

const estimatedWidth = (value) => Math.max(...value.split('\n').map((line) => [...line].reduce((width, char) =>
  width + (char.codePointAt(0) > 0x2ff ? 14 : 9), 0)));

export function entityBox(item, id, path, nextId) {
  const fields = item.fields.map(fieldText);
  const labels = [item.label, ...fields.map(({ label }) => label)];
  const preferredWidth = Math.max(184, Math.ceil(Math.max(...labels.map(estimatedWidth)) * 1.12 + 24));
  const header = fields.length ? 44 : 66;
  const rowHeight = 32;
  const rowsPerColumn = Math.floor((1800 - header) / rowHeight);
  const columns = Math.max(1, Math.ceil(fields.length / rowsPerColumn));
  const rows = Math.ceil(fields.length / columns);
  const width = Math.min(2360, preferredWidth * columns);
  const geometry = { x: 0, y: 0, width, height: header + rows * rowHeight };
  const groupIds = fields.length ? [...path, id] : path;
  const box = { ...boxItem(id, 'shape', 'rectangle', geometry, { ...entityStyle, ...item.style }, item.label),
    ...(item.note && { note: item.note }),
    ...(groupIds.length && { groupIds }), ...(fields.length && { groupFrame: true }) };
  const members = [box];
  const columnWidth = width / columns;
  for (let column = 0; column < columns && fields.length; column++) {
    const values = fields.slice(column * rows, (column + 1) * rows);
    for (const row of entityRowBoxes({ x: column * columnWidth, y: 0, width: columnWidth }, header, rowHeight, values)) {
      members.push({ ...boxItem(nextId(), 'shape', 'rectangle', row, fieldStyle, row.label),
        groupIds, ...(row.note && { note: row.note }) });
    }
  }
  return { box, members };
}
