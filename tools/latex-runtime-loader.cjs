// This import runs in Node even after Vite has closed its configuration loader.
module.exports = () => import('./latex-runtime.mjs');
