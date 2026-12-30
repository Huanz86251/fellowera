import { boxItem, inkItem } from '../diagram/model.js';
import { measureFigureText } from '../diagram/scene.js';
import { exportFigure } from '../diagram/export.js';
import { layoutLineChart } from './line-chart.js';

const textColor = '#30433b';
const axisColor = '#596c63';
const gridColor = '#dce4df';

export function chartDrawing(chart) {
  const { height, bounds, xTicks, yTicks, series, legend } = layoutLineChart(chart);
  const objects = [];
  const nextId = () => objects.length + 1;
  function line(points, color, weight = 1, strokeStyle) {
    objects.push(inkItem(nextId(), points, { color, weight, strokeStyle }, false, false));
  }
  function text(value, x, y, { size = 13, anchor = 'center', bold = false } = {}) {
    if (!value) return;
    const measured = measureFigureText(value, size, { bold });
    const cx = anchor === 'left' ? x + measured / 2 : anchor === 'right' ? x - measured / 2 : x;
    objects.push(boxItem(nextId(), 'text', null,
      { x: cx - (measured / .85 + 3) / 2, y: y - size * 1.04, width: measured / .85 + 3, height: size * 1.4 },
      { color: textColor, weight: 1, fontSize: size, bold }, value));
  }
  function marker(x, y, color, fill = color) {
    const radius = 3.7;
    objects.push(boxItem(nextId(), 'shape', 'ellipse',
      { x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius },
      { color, fill, weight: 1, fontSize: 10 }));
  }
  const { title, xLabel, yLabel } = chart.settings;
  const displayUnit = chart.unit === '%' ? '%' : '';
  text(title, bounds.left, 24, { size: 19, anchor: 'left', bold: true });
  text([yLabel, chart.unit !== '%' || yLabel ? chart.unit : ''].filter(Boolean).join(' · '),
    bounds.left, bounds.top - 7, { anchor: 'left' });
  for (const tick of yTicks) {
    line([[bounds.left, tick.y], [bounds.right, tick.y]], gridColor);
    text(tick.label + displayUnit, bounds.left - 9, tick.y + 4, { anchor: 'right' });
  }
  for (const tick of xTicks) {
    line([[tick.x, bounds.bottom], [tick.x, bounds.bottom + 5]], axisColor);
    text(tick.label, tick.x, bounds.bottom + 20);
  }
  line([[bounds.left, bounds.top], [bounds.left, bounds.bottom], [bounds.right, bounds.bottom]], axisColor);
  text(xLabel, (bounds.left + bounds.right) / 2, height - 12);
  for (const item of series) {
    for (const segment of item.segments) {
      if (segment.length > 1) line(segment.map(({ px, py }) => [px, py]), item.color, 2);
    }
    for (const { from, to, points } of item.interpolations) {
      line([from, ...points, to].map(({ px, py }) => [px, py]), item.color, 2, 'dash');
      for (const point of points) marker(point.px, point.py, item.color, '#ffffff');
    }
    for (const point of item.points) {
      if (point.py !== null) marker(point.px, point.py, item.color);
    }
  }
  for (const entry of legend.entries) {
    const { x, y, color, lines, strokeStyle } = entry;
    line([[x, y], [x + legend.sampleWidth, y]], color, 2, strokeStyle);
    for (const { value, y: baseline } of lines) {
      text(value, x + legend.labelInset, baseline, { size: legend.fontSize, anchor: 'left' });
    }
  }
  return objects;
}

export function exportChartPdf(chart, signal, assetBase) {
  return exportFigure(chartDrawing(chart), {
    format: 'pdf', scope: 'drawing', widthMm: 110, title: chart.settings.title || 'Evidence line chart', assetBase,
  }, signal);
}
