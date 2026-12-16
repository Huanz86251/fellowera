export function comparisonScale({ width, height }, edge) {
  return Math.min(edge / Math.max(width, height), Math.sqrt(2_600_000 / width / height));
}
