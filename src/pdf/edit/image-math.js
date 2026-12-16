const clamp = (number, min, max) => Math.max(min, Math.min(max, number));

function edgeWhite(data, width, height) {
  const size = Math.max(1, Math.round(Math.min(width, height) * .055));
  const step = Math.max(1, Math.floor(Math.sqrt(width * height / 31_000)));
  const histogram = Array.from({ length: 3 }, () => new Uint32Array(256));
  let count = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (x >= size && y >= size && x < width - size && y < height - size) continue;
      const index = (y * width + x) * 4;
      if (data[index + 3] < 230) continue;
      const low = Math.min(data[index], data[index + 1], data[index + 2]);
      const high = Math.max(data[index], data[index + 1], data[index + 2]);
      if (low < 158 || high - low > 67) continue;
      for (let channel = 0; channel < 3; channel++) histogram[channel][data[index + channel]]++;
      count++;
    }
  }
  if (count < 12) return [1, 1, 1];
  return histogram.map((channel) => {
    let seen = 0;
    for (let index = 0; index < 256; index++) {
      if ((seen += channel[index]) >= count * .72) return clamp(248 / index, .97, 1.42);
    }
    return 1;
  });
}

function sharpen(data, width, height, amount) {
  const source = data.slice();
  const stride = width * 4;
  const weight = amount / 100 * 1.45;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const index = (y * width + x) * 4;
      if (source[index + 3] < 220) continue;
      for (let channel = 0; channel < 3; channel++) {
        const i = index + channel;
        const mean = (source[i] * 4 + (source[i - 4] + source[i + 4] + source[i - stride] + source[i + stride]) * 2 +
          source[i - stride - 4] + source[i - stride + 4] + source[i + stride - 4] + source[i + stride + 4]) / 16;
        const difference = source[i] - mean;
        if (Math.abs(difference) > 2) data[i] = source[i] + clamp(difference * weight, -64, 64);
      }
    }
  }
}

export function balanceImage(data, width, height, { balance = 0, paper = 0, sharpness = 0 } = {}) {
  if (balance > 0 || paper > 0) {
    const gains = balance > 0 ? edgeWhite(data, width, height).map((gain) => 1 + (gain - 1) * balance / 100) : [1, 1, 1];
    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      for (let channel = 0; channel < 3; channel++) data[index + channel] *= gains[channel];
      if (paper) {
        const low = Math.min(data[index], data[index + 1], data[index + 2]);
        const high = Math.max(data[index], data[index + 1], data[index + 2]);
        const strength = clamp((low - 155) / 85, 0, 1) * clamp((75 - (high - low)) / 55, 0, 1) * paper / 100;
        for (let channel = 0; channel < 3; channel++) data[index + channel] += (255 - data[index + channel]) * strength;
      }
    }
  }
  if (sharpness > 0 && width > 2 && height > 2) sharpen(data, width, height, sharpness);
  return data;
}

export function paperBounds(data, width, height) {
  const rows = new Uint32Array(height);
  const columns = new Uint32Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      if (data[index + 3] >= 24 && Math.min(data[index], data[index + 1], data[index + 2]) < 243) {
        rows[y]++;
        columns[x]++;
      }
    }
  }
  function edges(values, matching) {
    const minimum = Math.max(1, Math.floor(matching * .006));
    const first = values.findIndex((value) => value >= minimum);
    const last = values.findLastIndex((value) => value >= minimum);
    if (first < 0 || last - first + 1 < values.length * .2) return [0, values.length];
    const maxTrim = Math.floor(values.length * .28);
    return [Math.min(first, maxTrim), Math.max(last + 1, values.length - maxTrim)];
  }
  const [x, right] = edges(columns, height);
  const [y, bottom] = edges(rows, width);
  return { x, y, width: right - x, height: bottom - y };
}
