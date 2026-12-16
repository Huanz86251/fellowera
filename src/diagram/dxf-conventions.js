export const maxDxfBytes = 8 * 1024 * 1024;

export const dxfUnitCodes = Object.freeze({ px: 0, in: 1, ft: 2, mm: 4, cm: 5, m: 6 });
export const dxfUnits = Object.fromEntries(Object.entries(dxfUnitCodes).filter(([, code]) => code).map(([unit, code]) => [code, unit]));

export function dxfIndexedColor(index) {
  const standards = ['#25323a', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#25323a', '#808080', '#c0c0c0'];
  const grays = ['#333333', '#505050', '#696969', '#828282', '#bdbdbd', '#ffffff'];
  if (!Number.isInteger(index) || index < 1 || index > 255) return undefined;
  if (index < 10) return standards[index];
  if (index >= 250) return grays[index - 250];
  const hue = Math.floor((index - 10) / 10) / 4;
  const intensity = [255, 165, 127, 76, 38][Math.floor(index % 10 / 2)];
  const minimum = index % 2 ? intensity * .5 : 0;
  const channels = [5, 3, 1].map((phase) => {
    const offset = (phase + hue) % 6;
    const level = Math.max(0, Math.min(offset, 4 - offset, 1));
    return Math.floor(intensity - (intensity - minimum) * level + 1e-8).toString(16).padStart(2, '0');
  });
  return '#' + channels.join('');
}

export const unpackDxfUnicode = (value) => value.replace(/\\\\|\\U\+([0-9a-f]{4})/giu,
  (matched, hex) => hex ? String.fromCharCode(parseInt(hex, 16)) : matched);

export const packDxfUnicode = (value) => value.replace(/[^\x20-\x7e]/g, (code) =>
  '\\U+' + code.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
