// Build equivalent decks with an independent writer. A section refers to
// existing slides, even when every slide has its own section.
import assert from 'node:assert/strict';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import PptxGenJS from 'pptxgenjs';
import { convertOffice } from '../../src/app/office/convert-office.js';
import { inspectOffice } from '../../src/app/office/office-input.js';

async function presentation(count, perSection, compression) {
  const deck = new PptxGenJS();
  let sectionTitle;
  for (let i = 0; i < count; i++) {
    if (perSection && i % perSection === 0) {
      sectionTitle = 'Review & discussion ' + (i + 1);
      deck.addSection({ title: sectionTitle });
    }
    const slide = deck.addSlide(sectionTitle ? { sectionTitle } : undefined);
    slide.addText('Observation ' + (i + 1), { x: 1, y: 1, w: 4, h: 1 });
  }
  const bytes = await deck.write({ outputType: 'nodebuffer', compression });
  const file = new File([bytes], `deck-${count}-${perSection}-${compression}.pptx`);
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = await zip.getEntries();
    assert.equal(entries.filter(e => /^ppt\/slides\/slide\d+\.xml$/u.test(e.filename)).length, count);
    const part = entries.find(e => e.filename === 'ppt/presentation.xml');
    const xml = await part.getData(new TextWriter());
    // Detect a writer change that would silently remove the section coverage.
    assert.equal((xml.match(/<p14:sldId\s/gu) ?? []).length, perSection ? count : 0);
  } finally {
    await zip.close();
  }
  return file;
}

// Exercise only local validation. Even the successful control must stop
// before loading the Office engine or accessing any external resource.
globalThis.crossOriginIsolated = true;
globalThis.fetch = () => assert.fail('Slide preflight attempted a download');
let checked = 0;
for (const count of [1, 3, 8]) {
  for (const perSection of [0, 1, 3]) {
    for (const compression of [false, true]) {
      const file = await presentation(count, perSection, compression);
      const info = await inspectOffice(file);
      assert.equal(info.slides, count, file.name);
      const abort = new AbortController();
      let confirmations = 0;
      const run = pageRange => convertOffice({
        file, pageRange, signal: abort.signal,
        confirmDownload() { confirmations++; abort.abort(); },
      });
      await assert.rejects(run(String(count + 1)), { code: 'range' });
      await assert.rejects(run('1-' + (count + 1)), { code: 'range' });
      assert.equal(confirmations, 0);
      await assert.rejects(run('1-' + count), { name: 'AbortError' });
      assert.equal(confirmations, 1);
      checked++;
    }
  }
}
console.log(`PptxGenJS verified ${checked} decks and ${checked * 3} slide range decisions before download.`);
