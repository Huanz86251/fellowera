import { fixFormFields, inspectFixedForm } from './fixed-form.js';
import { installPdfCopyWorker } from './pdf-copy-worker.js';

installPdfCopyWorker(inspectFixedForm, (bytes, { selected, base }) => fixFormFields(bytes, selected, { base }));
