import { drawingImageType, excalidrawFile } from './external-drawing.js';
import { byteString, drawingSourceLimit, locateDrawingImage } from './embedded-drawing.js';
import { assembleExcalidrawDrawing } from './excalidraw-drawing.js';
import { decodeSourceBase64, inflateSource, sourceIssue } from './source-xml.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

function json(text) {
  try { return JSON.parse(text); }
  catch { throw sourceIssue('sceneJson'); }
}

async function imageScene({ source, carrier }, signal) {
  if (!source) throw sourceIssue('imageData');
  if (carrier === 'legacySvg') return json(utf8.decode(decodeSourceBase64(source)));
  const data = json(carrier === 'svg' ? byteString(decodeSourceBase64(source)) : source);
  if (data?.type === 'excalidraw') return data;
  if (data?.encoding !== 'bstring' || typeof data.encoded !== 'string' || typeof data.compressed !== 'boolean' ||
      /[^\u0000-\u00ff]/.test(data.encoded)) throw sourceIssue('sceneEncoding');
  const bytes = Uint8Array.from(data.encoded, (character) => character.charCodeAt(0));
  const content = data.compressed ? await inflateSource(new Blob([bytes]), 'deflate', drawingSourceLimit, signal) : bytes;
  if (!content) throw sourceIssue('size');
  return json(utf8.decode(content));
}

export async function readExcalidrawFile(file, located, signal, names) {
  signal.throwIfAborted();
  try {
    let scene;
    if (located || drawingImageType(file)) {
      const image = located ?? await locateDrawingImage(file, signal, excalidrawFile(file.name) ? 'excalidraw' : null);
      if (image?.issue) return image;
      if (image?.format !== 'excalidraw') throw sourceIssue('imageData');
      try { scene = await imageScene(image, signal); }
      catch (error) {
        signal.throwIfAborted();
        throw error.sourceIssue ? error : sourceIssue('sceneEncoding');
      }
    } else {
      if (file.size > drawingSourceLimit) throw sourceIssue('size');
      let input;
      try { input = utf8.decode(await file.arrayBuffer()); }
      catch { throw sourceIssue('encoding'); }
      scene = json(input);
    }
    signal.throwIfAborted();
    return await assembleExcalidrawDrawing(file.name, scene, signal, names);
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}
