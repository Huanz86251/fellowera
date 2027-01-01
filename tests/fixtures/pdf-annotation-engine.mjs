// The browser patches the pinned engine at build time. Exercise the same
// import and write paths with the local WASM worker in this test process.
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';

const configFile = fileURLToPath(new URL('../../vite.config.js', import.meta.url));
const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configFile);
const { transform } = config.plugins.find((plugin) => plugin.name === 'embedpdf-compatibility');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@embedpdf/') && /(?:\?|&)url(?:&|$)/u.test(specifier)) {
      return { url: 'data:text/javascript,export default undefined', shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const result = next(url, context);
    if (!url.includes('/node_modules/@embedpdf/') || !url.endsWith('.js')) return result;
    const source = transform(result.source.toString(), fileURLToPath(url));
    return source === undefined ? result : { ...result, source };
  },
});

export const { localEngine } = await import('@embedpdf/engine');
export const { copyMark, pasteMark } = await import('../../src/pdf/edit/annotation-clipboard.js');
export const { reversePdfChanges } = await import('../../src/pdf/edit/session.js');
export const { importPdfReview } = await import('../../src/pdf/review-exchange-native.js');
