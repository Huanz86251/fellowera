const iconFamilies = {
  '3Arrows': ['arrow-down-red', 'arrow-right-amber', 'arrow-up-green'],
  '3ArrowsGray': ['arrow-down-gray', 'arrow-right-gray', 'arrow-up-gray'],
  '3Flags': ['flag-red', 'flag-amber', 'flag-green'],
  '3TrafficLights1': ['circle-red', 'circle-amber', 'circle-green'],
  '3TrafficLights2': ['light-red', 'light-amber', 'light-green'],
  '3Signs': ['diamond-red', 'triangle-up-amber', 'circle-green'],
  '3Symbols': ['badge-cross', 'badge-warning', 'badge-check'],
  '3Symbols2': ['cross-red', 'warning-amber', 'check-green'],
  '4Arrows': ['arrow-down-red', 'arrow-downright-amber', 'arrow-upright-amber', 'arrow-up-green'],
  '4ArrowsGray': ['arrow-down-gray', 'arrow-downright-gray', 'arrow-upright-gray', 'arrow-up-gray'],
  '4RedToBlack': ['circle-black', 'circle-gray', 'circle-pink', 'circle-red'],
  '4Rating': ['rating-1', 'rating-2', 'rating-3', 'rating-4'],
  '4TrafficLights': ['circle-black', 'circle-red', 'circle-amber', 'circle-green'],
  '5Arrows': ['arrow-down-red', 'arrow-downright-amber', 'arrow-right-amber', 'arrow-upright-amber', 'arrow-up-green'],
  '5ArrowsGray': ['arrow-down-gray', 'arrow-downright-gray', 'arrow-right-gray', 'arrow-upright-gray', 'arrow-up-gray'],
  '5Rating': ['rating-0', 'rating-1', 'rating-2', 'rating-3', 'rating-4'],
  '5Quarters': ['quarters-0', 'quarters-1', 'quarters-2', 'quarters-3', 'quarters-4'],
  '3Stars': ['star-0', 'star-1', 'star-2'],
  '3Triangles': ['triangle-down-red', 'dash-amber', 'triangle-up-green'],
  '5Boxes': ['boxes-0', 'boxes-1', 'boxes-2', 'boxes-3', 'boxes-4'],
  NoIcons: ['none'],
};

const enabled = (flag) => flag === '1' || flag === 'true';
const disabled = (flag) => flag === '0' || flag === 'false';

export function readWorksheetIconSet({ iconSet, points, extended }, rightToLeft) {
  if (!iconSet || points.length < 3 || points.length > 5) return null;
  const family = iconSet.iconSet ?? '3TrafficLights1';
  if (!Object.hasOwn(iconFamilies, family)) return null;
  const custom = extended && enabled(iconSet.custom);
  const marks = custom ? iconSet.icons.map(({ iconSet: name, iconId }) =>
    Object.hasOwn(iconFamilies, name) && /^\d+$/u.test(iconId ?? '') ? iconFamilies[name][Number(iconId)] : undefined) :
    iconFamilies[family];
  if (marks.length !== points.length || marks.some((mark) => !mark)) return null;
  return {
    marks: !custom && enabled(iconSet.reverse) ? marks.toReversed() : marks,
    inclusive: points.slice(1).map(({ gte }) => !disabled(gte)),
    showValue: !disabled(iconSet.showValue),
    rtl: Boolean(rightToLeft),
  };
}

export function projectWorksheetIconSet({ marks, inclusive, showValue, rtl }, thresholds) {
  return (value) => {
    if (typeof value !== 'number') return undefined;
    const band = thresholds.findLastIndex((threshold, index) => value > threshold || inclusive[index] && value === threshold) + 1;
    return { mark: marks[band], showValue, rtl };
  };
}
