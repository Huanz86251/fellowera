import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { baseToolCopy, validateToolCopy } from '../src/app/tool-copy.js';
import { toolHref, webLocales } from '../src/app/web-locales.js';

test('links PDF page images to the image converter and SVG to the localised Diagram Studio guide', async () => {
  const loader = registerHooks({
    load(url, context, next) {
      if (!url.endsWith('.jsx')) return next(url, context);
      const { code } = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic' });
      return { format: 'module', source: code, shortCircuit: true };
    },
  });
  let StaticToolEntry;
  try {
    ({ StaticToolEntry } = await import('../src/app/ToolDiscovery.jsx'));
  } finally { loader.deregister(); }

  for (const locale of webLocales) {
    const { id } = locale;
    const copy = id === locale.base ? baseToolCopy(id) : validateToolCopy(id,
      JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const guide = tool => renderToStaticMarkup(createElement(StaticToolEntry, { id: tool, locale, copy }));
    const studio = renderToStaticMarkup(copy.messages?.['Diagram Studio'] ?? (id === 'zh' ? '绘图工作台' : 'Diagram Studio'));
    const converter = renderToStaticMarkup(copy.tools['image-converter'][0]);
    for (const [source, target, label] of [
      ['pdf-to-png', 'image-converter', converter],
      ['pdf-to-jpg', 'image-converter', converter],
      ['image-converter', 'diagram-editor', '<bdi dir="ltr">SVG</bdi> · ' + studio],
    ]) {
      const related = /<nav class="tool-related"[\s\S]*?<\/nav>/u.exec(guide(source))?.[0];
      assert.ok(related?.includes('href="' + toolHref(target, id) + '"><span>' + label + '</span>'), id + ' ' + source);
    }
    const launch = /<div class="tool-page-actions">[\s\S]*?<\/div>/u.exec(guide('diagram-editor'))?.[0];
    assert.ok(launch?.includes('href="' + toolHref('diagram-editor', id) + '?tool=diagram&amp;view=projects" rel="nofollow">' + studio), id);
  }
});
