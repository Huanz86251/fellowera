import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { baseToolCopy, searchPublicToolPages, validateToolCopy } from '../src/app/tool-copy.js';
import { searchHelp } from '../src/app/search-help.js';
import { webLocales } from '../src/app/web-locales.js';
import { toolPages } from '../src/app/tool-pages.js';

// Use real word order and script, including languages where the source
// follows the destination and languages that attach particles to file types.
const tasks = {
  en: ['Export JSON to CSV', 'Sign a PDF', 'Remove a PDF password', 'Edit PDF', 'Mind map', 'Translate PDF'],
  zh: ['JSON转CSV', 'PDF 签名', '去掉 PDF 密码', '编辑 PDF', '思维导图', '翻译 PDF'],
  'zh-hant': ['將 JSON 轉成 CSV', 'PDF 簽名', '移除 PDF 密碼', '編輯 PDF', '心智圖', '翻譯 PDF'],
  fr: ['CSV à partir de JSON', 'Signer un PDF', 'Supprimer le mot de passe du PDF', 'Modifier le PDF', 'Carte mentale', 'Traduire un PDF'],
  'es-es': ['JSON a CSV', 'Firmar PDF', 'Quitar contraseña del PDF', 'Editar PDF', 'Mapa mental', 'Traducir PDF'],
  'es-ar': ['Pasar JSON a CSV', 'Firma PDF', 'Eliminar contraseña PDF', 'Editar PDF', 'Mapa mental', 'Traducir PDF'],
  'pt-pt': ['JSON para CSV', 'Assinar PDF', 'Remover palavra-passe do PDF', 'Editar PDF', 'Mapa mental', 'Traduzir PDF'],
  'pt-br': ['Salvar JSON como CSV', 'Assinatura PDF', 'Remover senha do PDF', 'Editar PDF', 'Mapa mental', 'Traduzir PDF'],
  vi: ['Chuyển JSON sang CSV', 'Ký PDF', 'Xóa mật khẩu PDF', 'Chỉnh sửa PDF', 'Sơ đồ tư duy', 'Dịch PDF'],
  'fil-ph': ['Gawing CSV ang JSON', 'Pirma PDF', 'Alisin ang password', 'I-edit PDF', 'Mapa ng isip', 'Isalin PDF'],
  'ms-my': ['Tukar JSON kepada CSV', 'Tandatangan PDF', 'Buang kata laluan PDF', 'Sunting PDF', 'Peta minda', 'Terjemah PDF'],
  ar: ['تحويل JSON إلى CSV', 'توقيع PDF', 'إزالة كلمة المرور من PDF', 'تحرير PDF', 'خريطة ذهنية', 'ترجمة PDF'],
  de: ['JSON in CSV', 'PDF unterschreiben', 'Passwort entfernen', 'PDF bearbeiten', 'Mindmap', 'PDF übersetzen'],
  it: ['Da JSON a CSV', 'Firmare PDF', 'Rimuovere password PDF', 'Modificare PDF', 'Mappa mentale', 'Tradurre PDF'],
  ja: ['JSON CSV 変換', 'PDF に署名', 'パスワード 解除', 'PDF 編集', 'マインドマップ', 'PDFを翻訳'],
  ko: ['JSON을 CSV로 변환', 'PDF 서명', 'PDF 암호 해제', 'PDF 편집', '마인드맵', 'PDF 번역'],
  hi: ['JSON से CSV', 'PDF पर हस्ताक्षर करें', 'PDF पासवर्ड हटाएँ', 'PDF संपादित करें', 'माइंड मैप', 'PDF अनुवाद'],
  id: ['Ubah JSON ke CSV', 'Tanda tangan PDF', 'Hapus kata sandi PDF', 'Edit PDF', 'Peta pikiran', 'Terjemahkan PDF'],
  ru: ['CSV из JSON', 'Подписать ПДФ', 'Убрать пароль PDF', 'Редактировать ПДФ', 'Интеллект-карта', 'Перевести PDF'],
  th: ['แปลง JSON เป็น CSV', 'เซ็น PDF', 'ลบรหัสผ่าน PDF', 'แก้ไข PDF', 'แผนผังความคิด', 'แปล PDF'],
  tr: ["JSON'dan CSV'ye", 'PDF imzala', 'PDF şifre kaldırma', 'PDF düzenle', 'Zihin haritası', 'PDF çevir'],
  nl: ['JSON naar CSV', 'PDF ondertekenen', 'Wachtwoord verwijderen', 'PDF bewerken', 'Mindmap', 'PDF vertalen'],
  pl: ['JSON na CSV', 'Podpisz PDF', 'Usuń hasło PDF', 'Edytuj PDF', 'Mapa myśli', 'Przetłumacz PDF'],
  uk: ['CSV з JSON', 'Підписати PDF', 'Видалити пароль PDF', 'Редагувати PDF', 'Мапа думок', 'Перекласти PDF'],
  bn: ['JSON থেকে CSV', 'PDF স্বাক্ষর', 'PDF পাসওয়ার্ড সরান', 'PDF সম্পাদনা', 'মাইন্ড ম্যাপ', 'PDF অনুবাদ'],
  fa: ['تبدیل JSON به CSV', 'امضای PDF', 'حذف رمز عبور PDF', 'ویرایش PDF', 'نقشه ذهنی', 'ترجمه PDF'],
  ur: ['JSON سے CSV', 'PDF دستخط', 'پاس ورڈ ہٹائیں', 'PDF ترمیم', 'ذہنی نقشہ', 'PDF ترجمہ'],
  he: ['המרת JSON ל-CSV', 'חתימה על PDF', 'הסרת סיסמה', 'עריכת PDF', 'מפת חשיבה', 'תרגום PDF'],
  sw: ['Badilisha JSON kuwa CSV', 'Saini PDF', 'Ondoa nenosiri', 'Hariri PDF', 'Ramani ya mawazo', 'Tafsiri PDF'],
  ta: ['JSON இலிருந்து CSV ஆக மாற்று', 'PDF கையொப்பம்', 'கடவுச்சொல்லை நீக்கு', 'PDF திருத்து', 'மன வரைபடம்', 'PDF மொழிபெயர்'],
};

for (const [id, examples] of Object.entries(tasks)) {
  test('discovers common workflows and explains unavailable formats in ' + id, async () => {
    const locale = webLocales.find(locale => locale.id === id);
    const copy = id === locale.base ? baseToolCopy(id) : validateToolCopy(id,
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const find = query => searchPublicToolPages(query, copy);
    const [pair, sign, unlock, edit, map, translate] = examples;
    for (const [query, expected] of [
      [sign, 'sign-pdf'], [unlock, 'protect-pdf'], [edit, 'pdf-editor'], [map, 'diagram-editor'],
      ['edit pdf text', 'edit-pdf-text'], ['Overleaf', 'latex-workbench'], ['import Overleaf ZIP', 'latex-workbench'],
      ['BibTeX', 'latex-citations'], ['.bib', 'latex-citations'], ['XMind', 'diagram-editor'], ['Visio', 'diagram-editor'],
      ['.mm', 'diagram-editor'], ['.vsdx', 'diagram-editor'], ['DOC to PDF', 'office-to-pdf'], ['DOCX', 'office-to-pdf'],
    ]) assert.equal(find(query).results[0]?.id, expected, query);
    assert.equal(find('DOC to PDF').conversion.legacy, 'DOC');
    for (const [source, target, expected, output] of [
      ['JSON', 'CSV', 'json-viewer', 'CSV'], ['JSON', 'Excel', 'json-viewer', 'XLSX'],
      ['CSV', 'JSON', 'csv-viewer', 'JSON'], ['XLSX', 'JSON', 'excel-viewer', 'JSON'],
      ['Excel', 'JSONL', 'excel-viewer', 'JSONL'], ['JSONL', 'Excel', 'jsonl-viewer', 'XLSX'],
    ]) {
      const query = pair.replace(/JSON|CSV/gu, type => type === 'JSON' ? source : target);
      const result = find(query);
      assert.equal(result.results[0]?.id, expected, query);
      assert.equal(result.conversion?.output, output, query);
      assert.ok(toolPages[expected].exportFormats.includes(output));
    }
    for (const [query, reason, alternative] of [
      ['HEIC to PDF', 'heic', 'jpg-to-pdf'], ['.heif', 'heic', 'image-converter'], [translate, 'translate-pdf', 'pdf-to-text'],
    ]) {
      const result = find(query);
      assert.equal(result.unsupported, reason, query);
      assert.deepEqual(result.results, [], query);
      const help = searchHelp(reason, id, query);
      assert.equal(help.tool, alternative);
      if (id !== 'en') assert.notEqual(help.message, searchHelp(reason, 'en', query).message);
      assert.deepEqual(searchHelp(reason, 'xx', query), searchHelp(reason, 'en', query));
    }
  });
}

test('cross-language input keeps direction, unsupported constraints and specialised actions distinct', () => {
  const copy = baseToolCopy('en');
  const find = query => searchPublicToolPages(query, copy);
  for (const [expected, queries] of [
    ['json-viewer', ['json csv', 'json2csv', 'csv from json', 'excel ← json', 'JSONをエクセルに変換']],
    ['csv-viewer', ['convert csv to json', 'CSV → JSON', 'TSV to JSON']],
    ['excel-viewer', ['json from excel', 'json <- xlsx', '엑셀을 JSON으로 변환']],
    ['protect-pdf', ['decrypt PDF', 'pdf password remove', 'remove password', 'unlock pdf', 'パスワード解除']],
    ['sign-pdf', ['pdf unterschreiben', 'PDF 署名', 'signature']],
    ['pdf-editor', ['pdf bearbeiten', 'pdf 編集']],
    ['latex-word-import', ['import DOCX into a LaTeX template', 'import DOCX', 'DOCX to LaTeX']],
    ['pdf-to-word', ['PDF to DOCX', 'PDF to DOC', 'DOC from PDF']],
    ['diagram-editor', ['create a mind map', 'mind map editor', 'diagram studio']],
  ]) for (const query of queries) assert.equal(find(query).results[0]?.id, expected, query);
  for (const query of ['JSON to CSV without BOM', 'JSON to CSV to XLSX', 'JSONL to TSV', 'JSON to XLS', 'JSON to XLSM']) {
    assert.equal(find(query).conversion, undefined, query);
  }
  assert.equal(find('PDF from XLS').unsupported, 'legacy-workbook');
  assert.equal(find('PDF to XLS').conversion.modern, 'XLSX');
  assert.deepEqual(find('JSON ↔ CSV').results.map(item => item.id), ['json-viewer', 'csv-viewer']);
  assert.deepEqual(find('XLSX ↔ JSON').results.map(item => item.id), ['excel-viewer', 'json-viewer']);
  assert.deepEqual(find('word to pdf').results.map(item => item.id), ['office-to-pdf']);
  assert.notEqual(find('verify PDF digital signature online').results[0]?.id, 'sign-pdf');
});
