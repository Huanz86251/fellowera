export const graphmlNamespace = 'http://graphml.graphdrawing.org/xmlns';
export const yEdNamespace = 'http://www.yworks.com/xml/graphml';
export const maxGraphmlBytes = 2 * 1024 * 1024;
export const graphmlFile = (name) => /\.graphmlz?$/i.test(name);

export function graphmlSelection(objects) {
  const nodes = objects.filter((item) => item.kind === 'text' || item.kind === 'shape' && !item.lanePool);
  const ids = new Set(nodes.filter(({ kind }) => kind === 'shape').map(({ id }) => id));
  const edges = objects.filter((item) => item.kind === 'edge' && !item.dimension && ids.has(item.from.port?.id) && ids.has(item.to.port?.id));
  return { nodes, edges, omitted: objects.length - nodes.length - edges.length };
}

export const graphmlShapes = new Map([
  ['rectangle', 'rectangle'], ['roundrectangle', 'rounded'], ['roundrect', 'rounded'],
  ['ellipse', 'ellipse'], ['diamond', 'diamond'], ['triangle', 'triangle'], ['triangle2', 'triangle-down'],
  ['parallelogram', 'parallelogram'], ['parallelogram2', 'parallelogram-left'],
  ['hexagon', 'hexagon'], ['octagon', 'octagon'], ['trapezoid', 'trapezoid'], ['trapezoid2', 'trapezoid-inverted'],
  ['star5', 'star'], ['doublecircle', 'double-circle'], ['stadium', 'terminator'], ['pill', 'pill'],
]);
export const yEdShapes = new Map([
  ['rectangle', 'rectangle'], ['rounded', 'roundrectangle'], ['ellipse', 'ellipse'], ['diamond', 'diamond'],
  ['triangle', 'triangle'], ['parallelogram', 'parallelogram'], ['hexagon', 'hexagon'], ['octagon', 'octagon'],
  ['trapezoid', 'trapezoid'], ['trapezoid-inverted', 'trapezoid2'], ['terminator', 'roundrectangle'], ['pill', 'roundrectangle'],
  ['double-circle', 'ellipse'], ['triangle-down', 'triangle'],
]);

export const yEdPatterns = { solid: 'line', dash: 'dashed', dot: 'dotted', 'dash-dot': 'dashed_dotted', double: 'line' };
const patterns = new Map(Object.entries(yEdPatterns).filter(([id]) => id !== 'double').map(([id, name]) => [name, id]));
export const graphmlPattern = (name) => patterns.get(name?.toLowerCase());

export const yEdMarkers = {
  none: 'none', triangle: 'standard', open: 'plain', hollow: 'white_delta', classic: 'standard',
  diamond: 'diamond', 'hollow-diamond': 'white_diamond', circle: 'transparent_circle', dot: 'circle',
  bar: 't_shape', 'double-open': 'plain', crow: 'crows_foot_many', cross: 't_shape',
  'er-exact-one': 'crows_foot_one_mandatory', 'er-zero-one': 'crows_foot_one_optional',
  'er-one-many': 'crows_foot_many_mandatory', 'er-zero-many': 'crows_foot_many_optional',
};
export function graphmlMarker(name) {
  const key = name?.toLowerCase().replace(/[- ]/g, '_');
  if (!key) return undefined;
  const alternate = new Map([
    ['standard', 'triangle'], ['triangle', 'triangle'], ['delta', 'triangle'], ['default', 'triangle'],
    ['plain', 'open'], ['open', 'open'], ['arrow', 'open'], ['white_delta', 'hollow'], ['hollow_triangle', 'hollow'],
    ['filled_diamond', 'diamond'], ['circle', 'dot'], ['oval', 'dot'], ['transparent_circle', 'circle'], ['bar', 'bar'],
    ['dash', 'bar'], ['short', 'triangle'], ['cross', 'cross'], ['crows_foot', 'crow'],
  ]);
  return alternate.get(key) ?? Object.keys(yEdMarkers).find((id) => yEdMarkers[id] === key);
}
