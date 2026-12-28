import { readFile, readdir } from 'node:fs/promises';
import { parse } from '@babel/parser';
// The release runner closes the config module loader before the first load hook.
// Resolve build-only dictionaries now, keeping them out of the browser graph.
import { shellMessages, signatureVerificationQueryKey, composeToolCopy } from '../src/app/tool-copy.js';
import * as accounts from '../src/app/workspace-account-copy.js';
import * as calculations from '../src/app/pdf-calculation-copy.js';
import * as comparisons from '../src/app/structured-diff-copy.js';

// Include labels passed via arrays, samples and action catalogs as well as literal t() calls.
async function entryKeys(watch) {
  // Search aliases for signature verification are available in a subset of locales.
  const keys = new Set([...shellMessages, signatureVerificationQueryKey]);
  const app = new URL('../src/app/', import.meta.url);
  const sources = (await readdir(app)).filter(name => name.endsWith('.jsx'));
  sources.push('../data/YamlConverter.jsx', '../shared/DownloadProgress.jsx', '../shared/AssetActivity.jsx', '../shared/ui.jsx', '../shared/samples.js', '../shared/SiteRecoveryNotice.jsx',
    '../reader/JsonFormatter.jsx', '../reader/ReaderViewChoices.jsx', '../pdf/tool-catalog.js', '../pdf/CompressionAdvice.jsx');
  for (const name of sources) {
    const file = new URL(name, app);
    watch(file);
    const source = await readFile(file, 'utf8');
    const { tokens } = parse(source, { sourceType: 'module', plugins: ['jsx'], tokens: true });
    for (const token of tokens) if (token.type.label === 'string') keys.add(token.value);
  }
  return keys;
}

// Use the same precedence as the localization audit. No browser import should carry
// supplemental dictionaries for another language, including on offline LaTeX opens.
export function webLocaleAssets() {
  let keys;
  return {
    name: 'web-locale-assets',
    enforce: 'pre',
    async load(id) {
      const match = /\/src\/app\/locales\/([a-z-]+)\.json\?(entry|workspace)(?:&|$)/u.exec(id);
      if (!match) return;
      const file = id.split('?')[0];
      this.addWatchFile(file);
      const copy = composeToolCopy(match[1], JSON.parse(await readFile(file, 'utf8')), accounts, calculations, comparisons);
      if (match[2] === 'entry') {
        const selected = await (keys ??= entryKeys(url => this.addWatchFile(url.pathname)));
        copy.messages = Object.fromEntries(Object.entries(copy.messages).filter(([key]) => selected.has(key)));
      }
      return JSON.stringify(copy);
    },
  };
}
