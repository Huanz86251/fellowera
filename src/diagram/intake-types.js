import { externalDrawingAccept } from './external-drawing.js';
import { imageAccept } from './media.js';
import { markdownOutlineAccept } from './outline-format.js';

export const drawingIntakeAccept = [
  imageAccept, '.xlsx,.xlsm,.xls,.csv,.tsv', '.mmd,.mermaid,.graphml,.graphmlz',
  '.strata-diagram,.strata-template,.strata-library', externalDrawingAccept, markdownOutlineAccept,
].join(',');
