import { createFeatureLoader } from '../shared/feature-module.js';

export const drawioAccept = '.drawio,.dio,.mxfile,.xml,.drawio.png,.drawio.svg';
export const drawioFile = (name) => /\.(?:drawio(?:\.(?:png|svg))?|dio|mxfile|xml)$/i.test(name);
export const loadDrawioFile = createFeatureLoader('drawio-file', ['locateDrawio', 'readDrawioFile'], () => import('./drawio-file.js'));
