export const scanAngleLimit = 15;
export const scanPageLimit = 1200;

export function scanCorrectionMatrix(crop, angle, fit = true) {
  if (![crop.x, crop.y, crop.width, crop.height, angle].every(Number.isFinite) || crop.width <= 0 || crop.height <= 0 || Math.abs(angle) > scanAngleLimit) {
    throw new Error('The correction needs a valid page and an angle from -15 to 15 degrees.');
  }
  const radians = -angle * Math.PI / 180;
  const cosine = Math.cos(radians), sine = Math.sin(radians);
  const scale = fit ? Math.min(crop.width / (Math.abs(cosine) * crop.width + Math.abs(sine) * crop.height),
    crop.height / (Math.abs(sine) * crop.width + Math.abs(cosine) * crop.height)) : 1;
  const x = crop.x + crop.width / 2, y = crop.y + crop.height / 2;
  const a = scale * cosine, b = scale * sine, c = -scale * sine, d = scale * cosine;
  return [a, b, c, d, x - a * x - c * y, y - b * x - d * y];
}

