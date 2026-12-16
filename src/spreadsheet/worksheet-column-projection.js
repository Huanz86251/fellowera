export function worksheetColumnProjection(width, hidden) {
  const columns = [];
  const positions = new Int32Array(width).fill(-1);
  let nextHidden = 0;
  for (let col = 0; col < width; col++) {
    while (hidden?.[nextHidden]?.[1] < col) nextHidden++;
    if (hidden?.[nextHidden]?.[0] <= col) continue;
    positions[col] = columns.length;
    columns.push(col);
  }
  return { columns, positions };
}
