// Filter hand tremor in distance space so mouse event frequency does not set the amount of smoothing.
export function smoothPenPoints(points, width) {
  if (points.length < 3) return points;
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths.at(-1) + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const radius = Math.max(6, Math.min(17, 2.4 * width));
  return points.map(([x, y, pressure], i) => {
    if (!i || i === points.length - 1) return points[i];
    let left = i;
    let right = i;
    while (left && lengths[i] - lengths[left - 1] < radius) left--;
    while (right + 1 < points.length && lengths[right + 1] - lengths[i] < radius) right++;
    if (left === i || right === i) return points[i];
    const inX = x - points[left][0];
    const inY = y - points[left][1];
    const outX = points[right][0] - x;
    const outY = points[right][1] - y;
    const cosine = (inX * outX + inY * outY) / (Math.hypot(inX, inY) * Math.hypot(outX, outY) || 1);
    const strength = .28 + .72 * Math.max(0, cosine);
    let sum = 0;
    let sx = 0;
    let sy = 0;
    let sp = 0;
    for (let index = left; index <= right; index++) {
      const influence = (1 - Math.abs(lengths[index] - lengths[i]) / radius) ** 2;
      sum += influence;
      sx += points[index][0] * influence;
      sy += points[index][1] * influence;
      sp += points[index][2] * influence;
    }
    const dx = sx / sum - x;
    const dy = sy / sum - y;
    const amount = Math.min(strength, Math.max(1.5, width * .76) / (Math.hypot(dx, dy) || 1));
    return [x + dx * amount, y + dy * amount, pressure + (sp / sum - pressure) * .5];
  });
}
