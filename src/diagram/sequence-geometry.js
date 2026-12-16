export function sequenceSections(start, length, limit) {
  const count = Math.ceil(length / limit);
  return Array.from({ length: count }, (_, index) => ({
    start: start + index * length / count,
    length: length / count,
  }));
}
