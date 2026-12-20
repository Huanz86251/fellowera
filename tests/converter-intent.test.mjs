import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { baseToolCopy, searchPublicToolPages, validateToolCopy } from '../src/app/tool-copy.js';
import { webLocales } from '../src/app/web-locales.js';

// Real query word order matters, especially when the source follows the
// output or the two formats are separated by unspaced particles.
const queries = {
  en: ['Save a Word document as PDF', 'PDF version of an Excel workbook', 'make a PDF from PowerPoint slides', 'Archive a PDF', 'Convert YAML to JSON'],
  zh: ['把 Word 文档转成 PDF', '电子表格另存为 PDF', '幻灯片转PDF', 'PDF 长期存档', '把 YAML 转为 JSON'],
  'zh-hant': ['將 Word 文件轉成 PDF', '試算表轉PDF', '投影片另存為 PDF', 'PDF 歸檔', 'YAML 轉成 JSON'],
  fr: ['Convertir un document Word en PDF', 'Excel vers PDF', 'Créer un PDF à partir de PowerPoint', 'Archiver un PDF', 'Convertir YAML en JSON'],
  'es-es': ['Pasar un archivo Word a PDF', 'Guardar Excel como PDF', 'PowerPoint a PDF', 'Archivar un PDF', 'Convertir YAML a JSON'],
  'es-ar': ['Pasá Word a PDF', 'Convertí una planilla Excel a PDF', 'Guardá PowerPoint en PDF', 'Archivar PDF', 'Pasá de YAML a JSON'],
  'pt-pt': ['Converter um ficheiro Word em PDF', 'Excel para PDF', 'Guardar PowerPoint como PDF', 'Arquivar um PDF', 'Converter YAML em JSON'],
  'pt-br': ['Transformar Word em PDF', 'Salvar Excel como PDF', 'PDF a partir de PowerPoint', 'Arquivamento de PDF', 'YAML para JSON'],
  vi: ['Chuyển Word sang PDF', 'Xuất Excel ra PDF', 'Tạo PDF từ PowerPoint', 'Lưu trữ PDF', 'Chuyển YAML sang JSON'],
  'fil-ph': ['Gawing PDF ang Word', 'Excel papuntang PDF', 'I-save ang PowerPoint bilang PDF', 'I-archive ang PDF', 'Gawing JSON ang YAML'],
  'ms-my': ['Tukar Word kepada PDF', 'Excel ke PDF', 'Simpan PowerPoint sebagai PDF', 'Arkib PDF', 'Tukar YAML ke JSON'],
  ar: ['تحويل وورد إلى PDF', 'حفظ إكسل بصيغة PDF', 'تحويل باوربوينت إلى PDF', 'أرشفة ملف PDF', 'تحويل YAML إلى JSON'],
  de: ['Word in PDF umwandeln', 'Excel als PDF speichern', 'PDF aus PowerPoint erstellen', 'PDF archivieren', 'YAML in JSON umwandeln'],
  it: ['Convertire Word in PDF', 'Salvare Excel come PDF', 'Da PowerPoint a PDF', 'Archiviare PDF', 'Da YAML a JSON'],
  ja: ['ワード文書をPDFに変換', 'エクセルからPDFを作成', 'パワポをPDFで保存', 'PDFを長期保存', 'YAMLからJSONに変換'],
  ko: ['워드를 PDF로 변환', '엑셀을 PDF로 저장', '파워포인트에서 PDF 만들기', 'PDF 장기 보관', 'YAML을 JSON으로 변환'],
  hi: ['वर्ड से पीडीएफ', 'एक्सेल को पीडीएफ में बदलें', 'पावरपॉइंट से PDF बनाएं', 'PDF संग्रह', 'YAML से JSON में बदलें'],
  id: ['Ubah Word ke PDF', 'Simpan Excel sebagai PDF', 'Buat PDF dari PowerPoint', 'Arsipkan PDF', 'Ubah YAML ke JSON'],
  ru: ['Ворд в ПДФ', 'Создать PDF из Excel', 'Сохранить презентацию в PDF', 'Архивный PDF', 'Преобразовать YAML в JSON'],
  th: ['แปลงเวิร์ดเป็น PDF', 'บันทึก Excel เป็น PDF', 'สร้าง PDF จาก PowerPoint', 'เก็บถาวร PDF', 'แปลง YAML เป็น JSON'],
  tr: ["Word belgesini PDF'ye dönüştür", "Excel'i PDF olarak kaydet", "PowerPoint'ten PDF oluştur", 'PDF arşivleme', "YAML'den JSON'a dönüştür"],
  nl: ['Word omzetten naar PDF', 'Excel opslaan als PDF', 'PDF maken uit PowerPoint', 'PDF archiveren', 'YAML naar JSON omzetten'],
  pl: ['Zamień Word na PDF', 'Zapisz Excel jako PDF', 'PowerPoint do PDF', 'Archiwizacja PDF', 'Zamień YAML na JSON'],
  uk: ['Зберегти Word як PDF', 'Створити PDF з Excel', 'Перетворити презентацію на PDF', 'Архівний PDF', 'Перетворити YAML на JSON'],
  bn: ['ওয়ার্ড থেকে পিডিএফ', 'এক্সেল থেকে PDF', 'পাওয়ারপয়েন্ট থেকে PDF', 'PDF আর্কাইভ', 'YAML থেকে JSON'],
  fa: ['تبدیل ورد به PDF', 'اکسل به PDF', 'ساخت PDF از پاورپوینت', 'بایگانی PDF', 'تبدیل YAML به JSON'],
  ur: ['ورڈ سے پی ڈی ایف', 'ایکسل کو PDF میں تبدیل کریں', 'پاور پوائنٹ سے PDF', 'PDF آرکائیو', 'YAML سے JSON'],
  he: ['המרת וורד ל-PDF', 'שמירת אקסל בתור PDF', 'המרת פאוורפוינט ל-PDF', 'PDF לארכיון', 'המרת YAML ל-JSON'],
  sw: ['Badilisha Word kuwa PDF', 'Hifadhi Excel kama PDF', 'Unda PDF kutoka PowerPoint', 'PDF ya kumbukumbu', 'Badilisha YAML kuwa JSON'],
  ta: ['வேர்ட் ஆவணத்தை PDF ஆக மாற்று', 'எக்செல் கோப்பை PDF ஆக சேமி', 'பவர்பாயிண்ட் முதல் PDF வரை', 'PDF காப்பகம்', 'YAML இலிருந்து JSON ஆக மாற்று'],
};

function conversion(copy, query, expected, properties = {}) {
  const result = searchPublicToolPages(query, copy);
  assert.equal(result.results[0]?.id, expected, query);
  assert.deepEqual(result.conversion, { id: expected, ...properties }, query);
}

test('natural conversion searches select the right Office guide, archive tool and data direction in every locale', async () => {
  const editions = ['word-to-pdf', 'excel-to-pdf', 'powerpoint-to-pdf'];
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id,
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const list = queries[id];
    for (const [index, edition] of editions.entries()) conversion(copy, list[index], 'office-to-pdf', { edition });
    conversion(copy, list[3], 'pdf-to-pdfa');
    conversion(copy, 'PDF/A-2b', 'pdf-to-pdfa');
    conversion(copy, list[4], 'yaml-json', { direction: 'yaml-to-json' });
    const reverse = list[4].replace(/YAML|JSON/gu, type => type === 'JSON' ? 'YAML' : 'JSON');
    conversion(copy, reverse, 'yaml-json', { direction: 'json-to-yaml' });
  }
});

test('prioritises Word to PDF for DOCX, preserves workbook viewers and respects conversion direction', () => {
  const copy = baseToolCopy('en');
  const docx = searchPublicToolPages('.docx', copy);
  assert.deepEqual(docx.results.map(item => item.id), ['office-to-pdf', 'latex-word-import']);
  assert.equal(docx.conversion.edition, 'word-to-pdf');
  for (const [query, first] of [['.xlsx', 'excel-viewer'], ['Excel', 'excel-viewer']]) {
    const result = searchPublicToolPages(query, copy);
    assert.equal(result.results[0]?.id, first, query);
    assert.ok(result.results.slice(1).some(item => item.id === 'office-to-pdf'), query);
  }
  for (const query of ['PDF ← DOCX', 'Word2PDF', 'wordtopdf', 'WordからPDF', 'Word a PDF']) {
    conversion(copy, query, 'office-to-pdf', { edition: 'word-to-pdf' });
  }
  for (const query of ['Word ← PDF', 'Word version of a PDF', 'PDFをワードに変換', 'PDF a Word',
    'PDF to Excel', 'PDF to PowerPoint', 'PowerPoint from PDF', 'PDF/A to PDF', 'PDF/A-3b', 'PDF/A-2u',
    'extraer archivos adjuntos de un PDF', 'comprimir varios PDF a la vez', 'search for a word in a PDF',
    'export a selected Excel range to PDF', 'Excel A1:B9 to PDF', 'التحويل من نطاق إكسل إلى PDF']) {
    const results = searchPublicToolPages(query, copy).results;
    assert.ok(results.every(item => item.id !== 'office-to-pdf' && item.id !== 'pdf-to-pdfa'), query);
  }
  conversion(copy, 'Word (DOCX) to PDF', 'office-to-pdf', { edition: 'word-to-pdf' });
  conversion(copy, 'DOCX, XLSX and PPTX to PDF', 'office-to-pdf');
  conversion(copy, 'YAML ↔ JSON', 'yaml-json');
  conversion(copy, 'YML <- JSON', 'yaml-json', { direction: 'json-to-yaml' });
  conversion(copy, 'JSON from YAML', 'yaml-json', { direction: 'yaml-to-json' });
});

test('search suggestions use only the active catalogue and never carry previous matches across locales', () => {
  const original = baseToolCopy('en');
  const phrase = 'locally configured data task';
  const custom = { ...original, searchTerms: { ...original.searchTerms, 'yaml-json': [phrase] } };
  assert.equal(searchPublicToolPages(phrase, original).results.length, 0);
  assert.equal(searchPublicToolPages(phrase, custom).results[0]?.id, 'yaml-json');
  assert.equal(searchPublicToolPages(phrase, original).results.length, 0);
});

test('each localized tool can be found using its display name', async () => {
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id,
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    for (const [tool, [title]] of Object.entries(copy.tools)) {
      const hits = searchPublicToolPages(title, copy).results;
      assert.ok(hits.some(hit => hit.id === tool), id + ' ' + title + ' → ' + tool);
    }
  }
});
