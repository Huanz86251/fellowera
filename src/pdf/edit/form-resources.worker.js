import { installPdfTaskWorker } from '../pdf-copy-worker.js';
import { openQpdf } from '../qpdf-engine.js';
import { prepareProtectedFormWidgetAppearances } from './form-protected-widget-appearance.js';
import { completePlainFormResources, completeProtectedFormResources } from './form-resources.js';

installPdfTaskWorker(async (action, { bytes, password, engine, selected }) => {
  if (action === 'isolate-widgets') {
    return { bytes: prepareProtectedFormWidgetAppearances(await openQpdf(engine), bytes, password, selected) };
  }
  try {
    const fixed = password === undefined ? await completePlainFormResources(bytes) :
      completeProtectedFormResources(await openQpdf(engine), bytes, password);
    return { bytes: fixed };
  } catch {
    throw new Error('The PDF annotation resources could not be verified.');
  }
});
