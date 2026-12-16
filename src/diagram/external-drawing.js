import { createFeatureLoader } from '../shared/feature-module.js';
import { dbmlAccept, dbmlFile } from './dbml-format.js';
import { sqlAccept, sqlFile } from './postgres-format.js';
import { d2Accept, d2File } from './d2-format.js';
import { drawioAccept, drawioFile } from './drawio-format.js';
import { plantUmlAccept, plantUmlFile } from './plantuml-format.js';

export const excalidrawMime = 'application/vnd.excalidraw+json';
export const excalidrawFile = (name) => /\.excalidraw(?:\.(?:svg|png))?$/i.test(name);
import { graphvizAccept, graphvizFile } from './graphviz-format.js';

export const externalDrawingAccept = drawioAccept + ',.dxf,.svg,.vsdx,.excalidraw,.excalidraw.png,.excalidraw.svg,.tldr,.mm,.xmind,.opml,.bpmn,.bpmn.xml,' + graphvizAccept + ',' + d2Accept + ',' + dbmlAccept + ',' + sqlAccept + ',' + plantUmlAccept;
export function externalDrawingFormat(name) {
  if (/\.dxf$/iu.test(name)) return 'dxf';
  if (excalidrawFile(name)) return 'excalidraw';
  if (/\.tldr$/i.test(name)) return 'tldraw';
  if (/\.vsdx$/i.test(name)) return 'visio';
  if (/\.mm$/i.test(name)) return 'mind-map';
  if (/\.xmind$/i.test(name)) return 'xmind';
  if (/\.opml$/i.test(name)) return 'opml';
  if (/\.bpmn(?:\.xml)?$/i.test(name)) return 'bpmn';
  if (dbmlFile(name)) return 'dbml';
  if (sqlFile(name)) return 'postgres';
  if (plantUmlFile(name)) return 'plantuml';
  if (d2File(name)) return 'd2';
  if (graphvizFile(name)) return 'graphviz';
  if (drawioFile(name)) return 'drawio';
  return /\.svg$/i.test(name) ? 'svg' : null;
}
export function drawingImageType({ name, type }) {
  if (/\.svg$/i.test(name) || type === 'image/svg+xml') return 'svg';
  if (/\.png$/i.test(name) || type === 'image/png') return 'png';
  return null;
}
export const loadEmbeddedDrawing = createFeatureLoader('embedded-drawing', ['locateDrawingImage'], () => import('./embedded-drawing.js'));
export const loadDxfFile = createFeatureLoader('dxf-file', ['readDxfFile'], () => import('./dxf-file.js'));
export const loadSvgFile = createFeatureLoader('svg-file', ['readSvgFile', 'svgFreeEndpoints'], () => import('./svg-file.js'));

export async function drawingImageSource(file, signal, expected) {
  const generic = drawingImageType(file) === 'svg' && (!expected || expected === 'svg') ? { format: 'svg', image: true } : null;
  try {
    const { locateDrawingImage } = await loadEmbeddedDrawing(signal);
    return await locateDrawingImage(file, signal, expected) ?? generic;
  } catch (error) {
    signal.throwIfAborted();
    if (generic) return generic;
    throw error;
  }
}
export const loadExcalidrawFile = createFeatureLoader('excalidraw-file', ['readExcalidrawFile'], () => import('./excalidraw-file.js'));
export const loadTldrawFile = createFeatureLoader('tldraw-file', ['readTldrawFile'], () => import('./tldraw-file.js'));
export const loadVisioFile = createFeatureLoader('visio-file', ['readVisioFile'], () => import('./visio-file.js'));
export const loadMindMapFile = createFeatureLoader('mind-map-file', ['readMindMapFile'], () => import('./mind-map-file.js'));
export const loadXmindFile = createFeatureLoader('xmind-file', ['readXmindFile'], () => import('./xmind-file.js'));
export const loadPostgres = createFeatureLoader('postgres-file', ['readPostgresFile', 'readPostgresText'], () => import('./postgres-file.js'));
export const loadDbml = createFeatureLoader('dbml-file', ['readDbmlFile', 'readDbmlText'], () => import('./dbml-file.js'));
export const loadD2 = createFeatureLoader('d2-file', ['readD2File', 'readD2Text'], () => import('./d2-file.js'));
export const loadPlantUml = createFeatureLoader('plantuml-sequence', ['readPlantUmlFile', 'planPlantUmlSequence'], () => import('./plantuml-sequence.js'));
export const loadGraphviz = createFeatureLoader('graphviz-file', ['readGraphvizFile', 'readGraphvizText'], () => import('./graphviz-file.js'));
export const loadOpmlFile = createFeatureLoader('opml-file', ['readOpmlFile'], () => import('./opml-file.js'));
export const loadBpmnFile = createFeatureLoader('bpmn-file', ['readBpmnFile'], () => import('./bpmn-file.js'));
