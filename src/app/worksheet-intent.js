import { prepareToolQuery } from '../shared/tool-search.js';

// The two converters share their keywords. Keep the order of the file types
// instead of letting their order in the directory break the tie.
const worksheetFillers = new Set([
  'a', 'an', 'the', 'my', 'file', 'online', 'converter', 'change', 'convert', 'turn', 'save', 'export', 'download',
  'for', 'free', 'uk', 'ubah', 'cara', 'konversi', 'convertir', 'arquivo', 'ficheiro', 'conversor', 'transformar', 'exportar',
  'import', 'merubah', 'salvar', 'gratuito', 'gratis', 'pasar', 'guardar', 'archivo', 'formato', 'datos', 'columnas', 'un', 'de',
  'datei', 'umwandeln', 'konvertieren', 'importieren', 'kostenlos', 'speichern', 'spalten',
  'bestand', 'omzetten', 'openen', 'opslaan', 'kolommen', 'van', 'een',
  'fichier', 'gratuit', 'transformer', 'changer', 'comment', 'convertire', 'foglio', 'tabella', 'dati',
  'chuyen', 'đoi', 'đinh', 'dang', 'mien', 'phi', 'cach', 'xuat', 'mot', 'trang', 'tinh', 'tep',
  'one', 'single', 'open', 'your', 'me', 'dates',
  'faire', 'ouvrir', 'enregistrer', 'tableau', 'au', 'passa', 'salva', 'mo', 'luu', 'doi',
  'كيف', 'احول', 'ملف', 'ورقة', 'جدول', 'حفظ', 'تحويل', 'تصدير', 'مجانا', 'كيفية',
  'ไฟล์', 'แบบ', 'ออนไลน์', 'ฟรี', 'ข้อมูล',
  'aprire', 'importare', 'esportare', 'solo', 'creare', 'cartella', 'di', 'lavoro', 'una', 'estrarre', 'creer', 'onglet', 'importer', 'exporter', 'seule', 'des',
  'lam', 'sao', 'nao', 'đe', 'tao', 'bang', 'rieng', 'trong', 'ma', 'hoa', 'lay', 'nhap',
  'من', 'واحدة', 'احفظ', 'بيانات', 'مصنف', 'اصدر', 'بترميز', 'انشاء', 'فتح', 'استيراد',
  'make', 'create', 'salvare', 'trasformare', 'da', 'une', 'feuille', 'obtenir', 'passer', 'classeur', 'd',
]);

// Strip only wording that describes this conversion. Leave other constraints
// in the request so "every sheet" and "without BOM" never become promises.
function latinScriptRequest(text) {
  return text
    .replace(/^(?:how (?:can|do) i |(?:can|could) (?:i|you) |please |i (?:want|need) to )/u, '')
    .replace(/\bin excel (?:and |then )?(?:save|export) (?:it )?as (?:an? )?xlsx$/u, 'to xlsx')
    .replace(/\bcsv of (?:one |an? )?(?=excel|xlsx|xlsm)/u, 'csv from ')
    .replace(/\b(?:keep|preserve|without losing)(?: the)? leading zero(?:s|es)(?: in (?:my )?(?:codes|ids))?$/u, '')
    .replace(/ (?:as (?:displayed|shown)|with (?:the )?(?:raw|displayed) values)$/u, '')
    .replace(/^(?:come (?:si |posso |faccio a )?|comment (?:faire pour )?)/u, '')
    .replace(/ (?:senza perdere gli zeri iniziali|en gardant les zeros au debut)$/u, '')
    .replace(/ (?:without installing (?:excel|anything)|senza installare (?:excel|programmi)|sans installer excel)$/u, '')
    .replace(/ (?:sans perdre les zeros(?: initiaux)?|khong can cai (?:đat )?phan mem|(?:ma van )?giu so 0 o đau ma)$/u, '')
    .replace(/^(?:salvo|salvare|esportare) in csv /u, 'csv from ')
    .replace(/\bcsv in utf ?8\b/u, 'csv utf 8')
    .replace(/\b(csv|tsv|xlsx|excel)(?: utf ?8)? (?:da|tu) /u, '$1 from ')
    .replace(/(?:roi luu )?duoi dang/u, 'sang')
    .replace(/\b(csv|tsv) trong excel\b/u, '$1 to excel')
    .replace(/\bau format\b/u, 'en')
    .replace(/\bcsv (?:avec des points virgules|separe par des points virgules|con punto e virgola|phan cach bang dau cham phay)\b/u, 'semicolon separated csv')
    .replace(/^(?:importare in|importer dans) excel (?:un )?(semicolon separated csv|csv|tsv)$/u, '$1 to excel')
    .replace(/\bcsv avec des virgules\b/u, 'csv');
}

function localWorksheetRequest(input) {
  // NFKD in directory search separates Hangul syllables and Thai SARA AM.
  const text = input.normalize('NFC');
  if (/\p{Script=Arabic}/u.test(text)) {
    return text.replace(/[\u064b-\u065f]/gu, '').replace(/[أإآ]/gu, 'ا').replace(/اكسل/gu, 'excel')
      .replace(/ (?:من )?دون فقدان الاصفار (?:في البداية|البادئة)$/u, '')
      .replace(/ (?:مع الاحتفاظ بالاصفار على اليسار|بنفس شكل التواريخ)$/u, '')
      .replace(/csv بفاصلة منقوطة/u, 'semicolon separated csv')
      // In "CSV من ورقة في Excel", من marks the source and في describes it.
      .replace(/\b(csv|tsv|xlsx|excel) من /u, '$1 from ')
      .replace(/ورقة (?:واحدة )?في /u, 'ورقة ');
  }
  if (/\p{Script=Thai}/u.test(text)) {
    return text.replace(/\u0e4d\u0e32/gu, 'ำ')
      .replace(/^(?:วิธี *)?(?:อยาก)?(?:แปลง|ทำ|บันทึก|ส่งออก|เปิด|สร้าง|ได้)(?:ไฟล์|ชีตในไฟล์|ชีต|แค่ชีตเดียวใน)? */u, '')
      .replace(/ (?:ยังไงให้เลขศูนย์ข้างหน้าไม่หาย|ต้องทำอย่างไร|คั่นด้วยจุลภาค|แค่ชีตเดียว)$/u, '')
      .replace(/เอ็กเซล/gu, 'excel').replace(/ ใน(?=excel|xlsx)/u, ' to ')
      .replace(/^จาก /u, '').replace(/เป็น(?:ไฟล์)?/u, ' to ').replace(/จาก/u, ' from ');
  }
  if (/\p{Script=Katakana}|\p{Script=Hiragana}/u.test(text)) {
    return text.replace(/エクセル/gu, 'excel').replace(/utf ?8の/u, 'utf 8 ')
      .replace(/^(?:タブ区切りの|先頭のゼロを残して)/u, '')
      .replace(/^セミコロン区切りの/u, 'semicolon separated ')
      .replace(/シートを1枚だけ/u, '').replace(/(?:の)?(?:ファイル|ワークシート|シート|ブック|形式)/gu, '')
      .replace(/(?:に(?:変換|する|したい)|を(?:作成|作る|作りたい)|で(?:保存|開く)|へ)(?:する方法|する|したい|には|方法)?$/u, '')
      .replace(/(?:を|から)/u, ' to ');
  }
  if (/\p{Script=Hangul}/u.test(text)) {
    return text.replace(/엑셀/gu, 'excel')
      .replace(/^(?:앞자리|맨 앞) 0 (?:유지해서|유지) /u, '')
      .replace(/^세미콜론으로 구분된 /u, 'semicolon separated ')
      .replace(/(?:에서|을|를)? (?:날짜 형식 유지해서|시트 하나만 골라) /u, ' ')
      .replace(/ *(?:파일)?로 excel (?:통합 문서|파일) 만들기$/u, ' to excel')
      .replace(/excel에서 열기$/u, 'excel')
      .replace(/(?:에서|을|를) *(?:파일|한 시트만|시트)?/gu, ' to ').replace(/ *(?:파일|시트)(?= )/gu, ' ')
      .replace(/ *(?:파일)? *(?:으)?로 *(?:변환|저장|바꾸기|내보내기|불러오기)(?:하는 방법|하려면 어떻게 하나요)?$/u, '');
  }
  return latinScriptRequest(text);
}

// In a longer English request, identify two formats and one direction
// between them. "Export one sheet from Excel to CSV" and "get CSV from an
// Excel sheet" put "from" in different places. Decline unrecognised terms
// instead of dropping a requirement such as a delimiter, formula or script.
const englishWorksheetWords = new Set([
  'i', 'my', 'your', 'a', 'an', 'the', 'please', 'just', 'how', 'can', 'do', 'could', 'you',
  'change', 'convert', 'copy', 'create', 'download', 'export', 'extract', 'get', 'import', 'load', 'make', 'open', 'save', 'turn',
  'from', 'out', 'of', 'to', 'as', 'into', 'in', 'for', 'on', 'with', 'using', 'and', 'online', 'free',
  'one', 'single', 'first', 'tab', 'file', 'data', 'table', 'sheet', 'worksheet', 'spreadsheet', 'workbook',
  'csv', 'tsv', 'excel', 'xlsx', 'xlsm', 'comma', 'semicolon', 'delimited', 'separated', 'utf8',
  'id', 'ids', 'code', 'codes', 'product', 'staff', 'bank', 'statement', 'account', 'number', 'numbers',
  'text', 'leading', 'zeros', 'zeroes', 'keep', 'kept', 'keeping', 'intact', 'preserve', 'preserving',
  'value', 'values', 'date', 'dates', 'format', 'displayed', 'shown', 'raw', 'underlying',
]);

function englishConversion(text) {
  const words = text.replace(/\bout of\b/u, 'from').replace(/\butf 8\b/u, 'utf8').replace(/\bmacro enabled excel\b/u, 'xlsm').split(' ');
  const formats = words.filter(word => ['csv', 'tsv', 'excel', 'xlsx', 'xlsm'].includes(word));
  if (formats.length !== 2 || words.some(word => !englishWorksheetWords.has(word))) return;
  const [left, right] = formats;
  const middle = words.slice(words.indexOf(left) + 1, words.lastIndexOf(right));
  const directions = middle.filter(word => ['from', 'to', 'into', 'as', 'in'].includes(word));
  if (directions.length !== 1) return;
  const [input, output] = directions[0] === 'from' ? [right, left] : [left, right];
  if (words.includes('semicolon') && input !== 'csv') return;
  if (/\btab (?:delimited|separated)\b/u.test(text) && input !== 'tsv') return;
  if (/\b(?:comma|utf8)\b/u.test(text) && !formats.includes('csv')) return;
  if ((input === 'csv' || input === 'tsv') && (output === 'xlsx' || output === 'excel')) return 'csv-to-excel';
  if ((input === 'excel' || input === 'xlsx' || input === 'xlsm') && output === 'csv') return 'excel-to-csv';
}

function worksheetFormat(part) {
  const format = part.split(' ').filter(word => !worksheetFillers.has(word)).join(' ');
  if (/^tab (?:separated|delimited) tsv$/u.test(format)) return 'tsv';
  if (/^comma (?:separated|delimited) csv$/u.test(format)) return 'csv';
  if (/^xlsm(?: sheet| worksheet| workbook| tab)$/u.test(format)) return 'xlsm';
  if (format === 'planilha') return 'xlsx';
  if (format === 'planilha csv' || format === 'csv separado por virgula' || format === 'csv con virgola') return 'csv';
  if (/^(?:xlsx|xlxs|excel|exel|excle)(?: spreadsheet| sheet| worksheet| workbook| tab)?$/u.test(format) ||
      /^(?:spreadsheet|sheet|worksheet|workbook)(?: xlsx| excel)?$/u.test(format)) return 'xlsx';
  if (/^csv(?: (?:utf ?8|format))?(?: comma delimited)?$|^utf ?8 csv$/u.test(format)) return 'csv';
  return format;
}

export function worksheetConversion(input, query) {
  if (!/[ct]sv|cvs/u.test(query.text)) return;
  if (/↔|⇄|⇆|<->|\//u.test(input)) return;
  const directed = input.replace(/←|<-/gu, ' from ').replace(/→|->/gu, ' to ')
    .replace(/\b(csv|tsv|xlsx|excel)2(csv|xlsx|excel)\b/giu, '$1 to $2');
  const request = input === directed ? query.text : prepareToolQuery(directed, worksheetFillers).text;
  const text = localWorksheetRequest(request).trim().replace(/ +/gu, ' ');
  const english = englishConversion(text);
  if (english) return english;
  // Read the main direction before ambiguous words such as the article in
  // “save a spreadsheet as CSV”. Leave qualifiers like “without BOM” intact.
  let parts = text.split(/ (to|into|as|from|para|em|ke|en|vers|sang|thanh|ra|a partir) /u);
  if (parts.length === 1) parts = text.split(/ (in|als|naar|como|come|zu|dans|الى|كملف|بصيغة|في|vao) /u);
  if (parts.length === 1) parts = text.split(/ (a|con) /u);
  if (parts.length === 1) {
    const pair = text.match(/^(csv|tsv|xlsx|excel) (csv|xlsx|excel)(?: converter)?$/u);
    if (pair) parts.splice(0, 1, pair[1], 'to', pair[2]);
  }
  if (parts.length !== 3) return;
  const left = worksheetFormat(parts[0]);
  const right = worksheetFormat(parts[2]);
  const [source, target] = ['from', 'a partir'].includes(parts[1]) ? [right, left] : [left, right];
  // A semicolon can be read on import. CSV downloads always use commas.
  if (/^semicolon(?: separated| delimited)? csv$/u.test(source) && target === 'xlsx') return 'csv-to-excel';
  if ((source === 'csv' || source === 'tsv') && target === 'xlsx') return 'csv-to-excel';
  if ((source === 'xlsx' || source === 'xlsm') && (target === 'csv' || target === 'cvs')) return 'excel-to-csv';
  if ((source === 'xls' || source === 'ods') && target === 'csv') return 'legacy-workbook';
  if ((source === 'csv' || source === 'tsv') && ['xls', 'xlsm', 'ods'].includes(target)) return 'unsupported-output';
}
