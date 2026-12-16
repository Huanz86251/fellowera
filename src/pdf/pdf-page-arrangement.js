export function pageArrangement(mode) {
  return {
    flow: mode === 'OneColumn' || mode === 'TwoColumnLeft' || mode === 'TwoColumnRight',
    pair: mode?.startsWith('Two') || false,
    cover: mode?.endsWith('Right') || false,
  };
}

export function layoutRow(page, { pair, cover }) {
  return pair ? Math.floor((page - (cover ? 0 : 1)) / 2) : page - 1;
}

export function layoutPages(row, total, { pair, cover }) {
  const first = pair ? row * 2 + (cover ? 0 : 1) : row + 1;
  return (pair ? [first, first + 1] : [first]).map((page) => page >= 1 && page <= total ? page : null);
}
