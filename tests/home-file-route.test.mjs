import test from 'node:test';
import assert from 'node:assert/strict';
import { homeConverterAccept, homeFileRoute } from '../src/app/home-file-route.js';
import { latexWorkbenchHref, toolHref, webLocales } from '../src/app/web-locales.js';
import { localTransferKey } from '../src/shared/local-file-transfer.js';

const input = (ext, size = 15) => ({ name: 'My notes.١.' + ext, size });

test('the home picker and drop target choose the right converter in every locale', () => {
  const formats = {
    'word-to-pdf': ['DOCX', 'rtf', 'ODT'],
    'powerpoint-to-pdf': ['PpTx', 'odp'],
    'excel-to-pdf': ['ODS'],
    'yaml-json': ['yaml', 'yml'],
    latex: ['tex', 'ZIP', 'bib', 'bibtex', 'ris'],
  };
  const accepted = homeConverterAccept.split(',');
  for (const [tool, extensions] of Object.entries(formats)) {
    for (const ext of extensions) {
      assert.ok(accepted.includes('.' + ext.toLowerCase()));
      for (const { id } of webLocales) {
        const expected = tool === 'latex' ? { kind: 'file', href: latexWorkbenchHref(id) } :
          tool === 'yaml-json' ? { kind: 'yaml', href: toolHref(tool, id) } :
            { kind: 'office', href: toolHref(id === 'en' ? tool : 'office-to-pdf', id) };
        assert.deepEqual(homeFileRoute([input(ext)], id), expected);
      }
    }
  }
});

test('native readers and existing batch actions keep their files', () => {
  for (const ext of ['xlsx', 'xlsm', 'pdf', 'jpg', 'jpeg', 'png', 'json', 'jsonl', 'tsv', 'csv', 'txt', 'drawio', 'graphml']) {
    assert.equal(homeFileRoute([input(ext)], 'en'), undefined);
  }
  assert.equal(homeFileRoute([input('pdf'), input('png')], 'en'), undefined);
  assert.equal(homeFileRoute([input('docx.pdf')], 'en'), undefined);
});

test('give conversion advice and validate limits before staging any local files', () => {
  for (const ext of ['DOC', 'XLS', 'PPT']) {
    assert.deepEqual(homeFileRoute([input(ext)], 'en'), { issue: 'legacy', from: ext, to: ext + 'X' });
  }
  for (const file of [input('heic'), input('heif'), { name: 'photo', type: 'image/heic' }]) {
    assert.equal(homeFileRoute([file], 'en').issue, 'heic');
  }
  for (const extensions of [['docx', 'yml'], ['tex', 'pdf'], ['bib', 'ris'], ['yaml', 'yaml']]) {
    assert.equal(homeFileRoute(extensions.map(ext => input(ext)), 'en').issue, 'multiple');
  }
  assert.equal(homeFileRoute([input('yaml', 2 ** 21)], 'en').kind, 'yaml');
  assert.equal(homeFileRoute([input('yaml', 2 ** 21 + 1)], 'en').issue, 'large-yaml');
  const batch = Array.from({ length: 20 }, () => input('odt', 10_000_000));
  assert.equal(homeFileRoute(batch, 'en').href, toolHref('word-to-pdf', 'en'));
  assert.equal(homeFileRoute([...batch, input('docx')], 'en').issue, 'batch');
  assert.equal(homeFileRoute([input('ods', 200_000_000), input('xlsx')], 'en').issue, 'batch');
  assert.equal(homeFileRoute([input('xlsx'), input('rtf'), input('odp')], 'en').href, toolHref('office-to-pdf', 'en'));
});

test('one-use local transfers are scoped to their intended tool', () => {
  const id = '1797732000000-a9bb7d6c-fe51-419e-94b1-c7195ef63bcf';
  for (const kind of ['file', 'office', 'yaml']) {
    const hash = '#local-' + kind + '=' + id;
    assert.equal(localTransferKey(hash, kind), kind === 'file' ? id : id + ':' + kind);
    assert.equal(localTransferKey(hash, kind === 'file' ? 'office' : 'file'), undefined);
    assert.equal(localTransferKey(hash + '&other', kind), undefined);
  }
});

test('ZIP preflight checks names without expanding files or trusting a .zip suffix', async () => {
  const { hasLatexSource } = await import('../src/app/home-file-route.js');
  const { BlobWriter, ZipWriter, TextReader } = await import('@zip.js/zip.js');
  async function archive(...paths) {
    const zip = new ZipWriter(new BlobWriter());
    for (const path of paths) await zip.add(path, new TextReader('sample'), { level: 0 });
    return zip.close();
  }
  assert.equal(await hasLatexSource(await archive('images/a.jpg', 'notes.bib', 'book/._main.tex', '__MACOSX/test.tex')), false);
  assert.equal(await hasLatexSource(await archive('notes.tex.pdf', 'source.tex/readme')), false);
  assert.equal(await hasLatexSource(await archive('figure.svg', '原稿/Main.TEX')), true);
  await assert.rejects(hasLatexSource(new Blob(['broken ZIP'])));
});
