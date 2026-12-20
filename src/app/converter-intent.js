// Read the format pair before search normalisation loses slashes and arrows.
// The query language need not be the interface language.
const office = {
  word: 'word-to-pdf', doc: 'word-to-pdf', docx: 'word-to-pdf', odt: 'word-to-pdf', rtf: 'word-to-pdf',
  excel: 'excel-to-pdf', xlsx: 'excel-to-pdf', ods: 'excel-to-pdf',
  powerpoint: 'powerpoint-to-pdf', pptx: 'powerpoint-to-pdf', ppt: 'powerpoint-to-pdf', odp: 'powerpoint-to-pdf',
  office: 'office-to-pdf',
};

function formatWords(input) {
  return input.normalize('NFKD').toLowerCase().replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC')
    .replace(/[←]|<-/gu, ' from ').replace(/[→]|->/gu, ' to ')
    .replace(/[\u200b-\u200f\u061c]/gu, ' ').replace(/[\u064b-\u065f]/gu, '')
    .replace(/\b(?:libre|open)office\b/gu, 'office')
    .replace(/power[\s-]*point|パワーポイント|パワポ|파워포인트|پاورپوینت|باوربوينت|بوربوينت|پاور پوائنٹ|पावरपॉइंट|পাওয়ারপয়েন্ট|பவர்பாயிண்ட்|พาวเวอร์พอยต์|פאוור ?פוינט|презентац(?:ию|ію|ия)|投影片|幻灯片|簡報|演示文稿/gu, 'powerpoint')
    .replace(/ワード|워드|وورد|ورد|ورڈ|वर्ड|ওয়ার্ড|வேர்ட்|เวิร์ด|ворд|וורד/gu, 'word')
    .replace(/エクセル|엑셀|إكسل|اكسل|اکسل|ایکسل|एक्सेल|এক্সেল|எக்செல்|เอ็กเซล|אקסל|эксель|ексель|电子表格|試算表/gu, 'excel')
    .replace(/пдф|पीडीएफ|পিডিএফ|பிடிஎஃப்|بي دي إف|پی دی اف|پی ڈی ایف/gu, 'pdf')
    // Spanish “PDF a Word” and English “PDF accessibility” are not PDF/A.
    .replace(/pdf(?:\s*\/\s*|-)a|pdf\s+a(?=\s*(?:-?2b\b|$))/gu, 'pdfa')
    .replace(/pdfa[\s-]*2b(?![a-z0-9])/gu, 'pdfa')
    .replace(/\b(word|office|powerpoint|docx?|excel|xlsx|pptx?|pdf|ya?ml|json)(?:2|to)(pdfa?|ya?ml|json)\b/gu, '$1 to $2')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
}

const formats = /(?<![a-z0-9])(?:powerpoint|office|docx?|word|excel|xlsx?|pptx?|odt|ods|odp|rtf|pdfa?|json|ya?ml)(?![a-z0-9])/gu;

// Prepositions before the source reverse the pair (“PDF from Word”).
// Postpositions after the source, such as Hindi से, keep the original order.
const sourceAfter = /(?:^| )(?:from|out of|(?:version|copy) of|a partir d(?:u|e|o|a)|depuis|aus|desde|из|з|uit|dari|tu|ang|من|از|מ|kutoka|จาก)(?: |$)/u;
const targetAfter = /(?:^| )(?:to|into|إلى|الى|sang|ke|به|naar|vers|para)(?: |$)/u;

function reversed(between) {
  return sourceAfter.test(between) && !targetAfter.test(between) ||
    /^(?:形式で|形式に|版的|版的?从)/u.test(between);
}

// Exports from a data viewer open the source, not the output viewer. Keep
// arrow direction, and require exactly one pair without extra constraints.
function dataExport(text, input) {
  if (/\b(?:without|except|compare|validate|diff|bom|formulae?|schema|unsupported)\b/u.test(text)) return;
  const data = text.replace(/json ?lines|ndjson|ldjson/gu, 'jsonl').replace(/\bspreadsheet\b/gu, 'excel')
    .replace(/\b(jsonl?|csv|tsv|xlsx|excel)(?:2|to)(jsonl?|csv|xlsx|excel)\b/gu, '$1 to $2');
  const pair = [...data.matchAll(/(?<![a-z0-9])(?:jsonl?|csv|tsv|xlsx|xlsm|excel)(?![a-z0-9])/gu)];
  if (pair.length !== 2) return;
  const [left, right] = pair;
  const between = data.slice(left.index + left[0].length, right.index).trim();
  if (/↔|⇄|⇆|<->|\//u.test(input)) {
    // Both workflows are available for ordinary JSON and a table. Keep
    // TSV and macro workbooks out because neither format can be exported.
    const types = [left[0], right[0]];
    const table = types.find(type => ['excel', 'xlsx', 'csv'].includes(type));
    if (!types.includes('json') || !table) return;
    const toTable = { id: 'json-viewer', output: table === 'csv' ? 'CSV' : 'XLSX' };
    const toJson = { id: table === 'csv' ? 'csv-viewer' : 'excel-viewer', output: 'JSON' };
    return left[0] === 'json' ? { ...toTable, alternative: toJson } : { ...toJson, alternative: toTable };
  }
  const [source, target] = reversed(between) ? [right[0], left[0]] : [left[0], right[0]];
  const spreadsheet = ['excel', 'xlsx', 'xlsm'].includes(source);
  if (!source.startsWith('json') && !target.startsWith('json')) return;
  const output = target === 'excel' ? 'XLSX' : target.toUpperCase();
  const id = spreadsheet ? 'excel-viewer' : source === 'tsv' ? 'csv-viewer' : source + '-viewer';
  if (source !== target && ['JSON', 'JSONL', 'CSV', 'XLSX'].includes(output)) return { id, output };
}

// Match archiving, not every mention of an “archivo PDF” or “archivos PDF”.
function asksForArchive(text) {
  return /\b(?:archiv(?:e|es|er|al|age|ar|iare|iazione|ieren|ierung|eren|ering|ing)|arquiv(?:ar|amento)|long term|preservation|arkib|arsip|arsipkan|arsiv|arsivle|arsivleme|kumbukumbu|luu tru)\b/u.test(text) ||
    /归档|存档|存檔|封存|歸檔|長期保存|アーカイブ|보관|장기 보존|أرشف|ارشفة|الأرشفة|архив|архів|archiw|pengarsipan|pengarkiban|จัดเก็บ|เก็บถาวร/u.test(text) ||
    /दीर्घकालीन|संग्रह|आर्काइव|দীর্ঘমেয়াদি সংরক্ষণ|আর্কাইভ|بایگانی|آرکائیو|ארכיון|காப்பக/u.test(text);
}

function asksForOtherTask(text) {
  return /\b(?:forms?|extract|fill|edit|redact|compare|replace|find|search|look up|look for|reemplazar|tableau de donnees)\b/u.test(text) ||
    /change a word|表单|表單|比較|编辑|編輯|查找|検索|キーword|извлечь/u.test(text) ||
    /publipostage|formular|\bformu\b|đien |تعبئة|フォーム|양식|फ़ॉर्म|форм[уы]|ফর্ম|فارم|படிவ/u.test(text);
}

function asksForCells(text) {
  return /\b(?:range|column|cells?|selection|selected|rango|intervalo|zellbereich|plage|bereich|bereik|zakres|intervallo|aralık|aralik|rentang|julat|pham vi|[a-z]{1,3}\d+ [a-z]{1,3}\d+)\b/u.test(text) ||
    /範囲|范围|範圍|选区|選取|單元格|单元格|범위|セル|نطاق|диапазон|діапазон|ช่วงเซลล์|सेल|রেঞ্জ|بازه|טווח|வரம்பு/u.test(text);
}

function officeGuide(types, text) {
  if (asksForOtherTask(text)) return;
  const editions = new Set(types.map(format => office[format]));
  // A cell selection is exported in the workbook viewer. Slide ranges
  // and whole-workbook conversion belong to the Office converter.
  if (editions.has('excel-to-pdf') && asksForCells(text)) return;
  // Older binary documents need a real Save As step before conversion.
  if (types.includes('doc') || types.includes('ppt')) {
    const legacy = types.includes('doc') ? 'DOC' : 'PPT';
    const edition = editions.size === 1 ? office[types[0]] : 'office-to-pdf';
    return { id: 'office-to-pdf', edition, legacy };
  }
  if (editions.size === 1) return { id: 'office-to-pdf', edition: office[types[0]] };
  return { id: 'office-to-pdf' };
}

export function converterIntent(input) {
  if (!input || input.length > 320) return;
  const text = formatWords(input);
  if (/json/u.test(text) && !/(?:pdf|yaml|yml|word|docx?|powerpoint|ppt|html|xml|svg|zip)/u.test(text)) {
    const data = dataExport(text, input);
    if (data) return data;
  }
  // Don't redirect unsupported file types or PDF/A profiles to another format.
  if (/pdfa\s*\d|pdf\s+a\s*\d|\b(?:csv|tsv|xlsm|jsonl|ndjson|latex|tex|jpg|png|html|xml|svg|zip|rar|draw io|drawio|vsdx|mermaid|graphml)\b/u.test(text)) return;
  const tokens = [...text.matchAll(formats)];
  if (!tokens.length) return;
  const types = tokens.map(match => match[0] === 'yml' ? 'yaml' : match[0]);
  let [a, b] = types;
  if (tokens.length === 1) {
    if (a === 'pdfa' || a === 'pdf' && asksForArchive(text)) return { id: 'pdf-to-pdfa' };
    if (a === 'yaml') return { id: 'yaml-json' };
    if ((a === 'doc' || a === 'ppt') && text === a) return officeGuide([a], text);
    if (office[a] && (text === a || /^(?:odt|ods|odp|rtf|pptx?|powerpoint|office)$/u.test(a))) {
      return { id: 'office-to-pdf', edition: office[a] };
    }
    return;
  }
  // A list such as “Word (DOCX) and XLSX to PDF” is one batch. Don't
  // collapse a sequence of different conversions into a single request.
  const last = types.at(-1);
  const inputs = types.slice(0, -1);
  const between = text.slice(tokens.at(-2).index + tokens.at(-2)[0].length, tokens.at(-1).index).trim();
  if (types.length > 2) {
    if (inputs.every(type => office[type]) && (last === 'pdf' || last === 'pdfa') && !sourceAfter.test(between)) {
      return officeGuide(inputs, text);
    }
    return;
  }
  if (reversed(between)) [a, b] = [b, a];
  // The old binary formats need a Save As step on import. On export,
  // offer the actual modern format rather than promising DOC or XLS output.
  if (a === 'xls' && b === 'pdf') return { id: 'legacy-workbook' };
  if (a === 'pdf' && (b === 'doc' || b === 'xls') && !asksForOtherTask(text)) {
    return { id: b === 'doc' ? 'pdf-to-word' : 'pdf-to-excel', modern: b === 'doc' ? 'DOCX' : 'XLSX' };
  }
  if (a === 'json' && b === 'yaml' || a === 'yaml' && b === 'json') {
    if (/↔|⇄|⇆|<->/u.test(input)) return { id: 'yaml-json' };
    return { id: 'yaml-json', direction: a + '-to-' + b };
  }
  if (a === 'pdf' && b === 'pdfa') return { id: 'pdf-to-pdfa' };
  if (office[a] && (b === 'pdf' || b === 'pdfa')) return officeGuide([a], text);
}
