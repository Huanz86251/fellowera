import { commonSearchTerms } from './common-search-terms.js';
import { directionalSearch } from './converter-intent.js';
import { prepareToolQuery } from '../shared/tool-search.js';

// These short tasks can be typed in a different language from the page.
// Match the complete task, so signing never takes over signature verification,
// and editing a PDF never takes over editing text or arranging pages.
const tasks = new Map();
const ignored = new Set();
function taskKey(text) {
  return text.normalize('NFC')
    .replace(/(?:^| )(?:a|the|an|my|from|of|to|de|del|du|do|da|di|un|una|el|le|in|van|uit|aus|из|з|من|с|в|на)(?= |$)/gu, '')
    .replace(/(?:给|給|把|将|將)?pdf(?:s\b)?/u, '').replaceAll(' ', '').normalize('NFKD');
}
function register(id, phrases, index = tasks) {
  for (const phrase of phrases.split('|')) {
    index.set(taskKey(prepareToolQuery(phrase, ignored).text), id);
  }
}

for (const [id, phrases] of Object.entries(commonSearchTerms)) register(id, phrases.join('|'));

register('sign-pdf', [
  'sign|signature|signing|e-sign|esignature|add signature|electronic signature|add my signature|insert signature|signature maker|sign document',
  '签名|签字|手写签名|电子签名|電子簽名|添加签名|簽名|簽字|手寫簽名|新增簽名|署名|に署名|にサイン|署名を追加|サイン|서명|서명 추가|에 서명',
  'signer|signature|ajouter une signature|firmar|firma|añadir firma|assinar|assinatura|adicionar assinatura',
  'ký|chữ ký|ký tên|pirma|pumirma|lagdaan|tandatangan|tanda tangan|tandatangani|توقيع|التوقيع|إضافة توقيع',
  'unterschreiben|unterschrift|unterschrift einfügen|signieren|unterzeichnen|firmare|firma|aggiungere firma',
  'हस्ताक्षर|हस्ताक्षर करें|पर हस्ताक्षर करें|साइन करें|подписать|подпись|ลงนาม|เซ็น|ลายเซ็น|imzala|imza|imzalama',
  'ondertekenen|handtekening|ondertekenen van|podpisz|podpis|podpisywanie|підписати|підпис',
  'স্বাক্ষর|স্বাক্ষর করুন|امضا|امضاء|امضای|دستخط|دستخط کریں|חתימה|לחתום|חתימה על|saini|weka sahihi|sahihi|கையொப்பம்|கையொப்பமிடு',
].join('|'));

// These phrases describe removing protection with the current password.
// The PDF command palette also uses this result to choose the removal form.
register('unlock-pdf', [
  'unlock|decrypt|unprotect|remove password|password remove|password removal|password remover|remove protection|remove encryption|remove security|unlock with password|unlock with known password|remove password protection',
  '去密码|去密碼|取消密码|取消密碼|解锁密码|去除保護|去掉密码|去除密码|删除密码|移除密码|解除密码|解除保护|密码解除|解密|解锁|移除密碼|刪除密碼|解除密碼|解除保護|解鎖',
  'パスワード解除|のパスワードを解除|パスワードを解除|パスワード削除|ロック解除|암호 해제|비밀번호 해제|비밀번호 제거|잠금 해제',
  'enlever mot de passe|supprimer le mot de passe|retirer le mot de passe|déverrouiller|quitar contraseña|eliminar contraseña|desbloquear|remover senha|remover palavra-passe|tirar senha',
  'xóa mật khẩu|mở khóa|alisin ang password|tanggalin ang password|buang kata laluan|hapus password|hapus kata sandi|إزالة كلمة المرور|إزالة كلمة السر|فك القفل',
  'passwort entfernen|passwort löschen|passwortschutz entfernen|entsperren|rimuovere password|rimuovi password|togliere password|sbloccare',
  'पासवर्ड हटाएं|पासवर्ड हटाएँ|पासवर्ड हटाना|убрать пароль|снять пароль|удалить пароль|разблокировать|ลบรหัสผ่าน|ปลดล็อก|şifre kaldır|şifre kaldırma|şifreyi kaldır',
  'wachtwoord verwijderen|ontgrendelen|usuń hasło|usuwanie hasła|odblokuj|видалити пароль|зняти пароль|розблокувати',
  'পাসওয়ার্ড সরান|পাসওয়ার্ড মুছুন|حذف رمز عبور|حذف رمز|پاس ورڈ ہٹائیں|הסרת סיסמה|הסר סיסמה|ondoa nenosiri|கடவுச்சொல்லை நீக்கு|கடவுச்சொல் நீக்கு',
].join('|'));

register('protect-pdf', [
  'protect|lock|encrypt|password protect|password protection|add password|set password|change password|change protection|password lock|secure with password|protect with password|password',
  '加密|密码|密碼|密码保护|加密码|设置密码|设密码|添加密码|密碼保護|加密碼|設定密碼|新增密碼|パスワード設定|にパスワードを設定|暗号化|암호 설정|암호화|비밀번호 설정',
  'mit passwort schützen|passwort hinzufügen|verschlüsseln|protéger par mot de passe|ajouter un mot de passe|proteger con contraseña|poner contraseña|cifrar|colocar senha|colocar senha no PDF|proteger com senha|proteger com palavra-passe|proteggere con password',
  'поставить пароль на|защитить паролем|установить пароль|встановити пароль|wachtwoord instellen|ustaw hasło|szyfruj|şifrele|şifre koyma|حماية بكلمة مرور|تشفير|رمزگذاری|پاس ورڈ لگائیں|הוספת סיסמה',
  'đặt mật khẩu|kunci dengan password|beri kata sandi|tetapkan kata laluan|lagyan ng password|ตั้งรหัสผ่าน|weka nenosiri|पर पासवर्ड लगाएं|पासवर्ड लगाएं|পাসওয়ার্ড দিন|கடவுச்சொல் அமை',
].join('|'));

register('pdf-editor', [
  'edit|modify|editor|editing|修改|编辑|编辑器|編輯|編輯器|編集|を編集|エディタ|エディター|편집|편집기',
  'modifier|éditeur|éditer|editar|modificar|chỉnh sửa|i-edit|mag-edit|sunting|تحرير|تعديل|محرر',
  'bearbeiten|bearbeitung|ändern|modifica|modificare|संपादित करें|एडिट करें|एडिट|редактировать|редактор|редактирование',
  'แก้ไข|düzenle|düzenleme|bewerken|bewerker|edytuj|edycja|редагувати|редагування|সম্পাদনা|ویرایش|ترمیم|עריכה|עריכת|hariri|திருத்து',
].join('|'));

register('translate-pdf', [
  'translate|translator|translation|翻译|翻譯|翻訳|を翻訳|번역|traduire|traduction|traducir|traducción|traduzir|tradução',
  'dịch|isalin|terjemah|terjemahkan|ترجمة|ترجم|übersetzen|übersetzung|tradurre|traduci|अनुवाद|अनुवाद करें|перевести|перевод',
  'แปล|çevir|çeviri|vertalen|przetłumacz|tłumaczenie|перекласти|অনুবাদ|ترجمه|ترجمہ|תרגום|tafsiri|மொழிபெயர்',
].join('|'));

const diagram = new Set();
for (const phrase of [
  'mermaid|mermaid mind map|mermaid mindmap|mermaid gantt|gantt|gantt chart|mermaid timeline|timeline|甘特图|ガントチャート|diagrama de gantt',
  'diagram studio|mind map|mind maps|mind mapping|mind map editor|create mind map|create a mind map|draw mind map|mind map maker|free mind|xmind|visio|microsoft visio|draw.io|思维导图|思維導圖|心智圖|マインドマップ|마인드맵',
  'carte mentale|carte heuristique|mapa mental|sơ đồ tư duy|mapa ng isip|peta minda|خريطة ذهنية|الخريطة الذهنية|mappa mentale',
  'माइंड मैप|peta pikiran|интеллект карта|ментальная карта|แผนผังความคิด|แผนที่ความคิด|zihin haritası|mapa myśli|мапа думок|ментальна карта',
  'মাইন্ড ম্যাপ|نقشه ذهنی|ذہنی نقشہ|מפת חשיבה|ramani ya mawazo|மன வரைபடம்',
].join('|').split('|')) diagram.add(prepareToolQuery(phrase, ignored).compact);

// Remove only optional search wording. Retain qualifiers such as "blank",
// "duplicate", "watermark removal" and "compare" that imply a different task.
export function conciseSearchText(text) {
  return text.replace(/\b(?:online|free|gratis|gratuit|kostenlos|converter|maker|tool|tools|for free)\b/gu, '')
    .replace(/(?:在线|線上|免费|免費|工具|转换器|轉換器|オンライン|無料)/gu, '')
    .replace(/ +/gu, ' ').trim();
}

export function latexSearchView({ text }) {
  if (/\b(?:mcp|claude|chat ?gpt|ai|copilot|grok|gemini|review)(?:\b|稿)|审稿|審稿|论文评审|論文評審|人工智能|査読|논문 리뷰/u.test(text)) {
    if (!/\b(?:pdf|csv|json|excel|image)\b/u.test(text)) return 'review';
  }
  if (/\b(?:collaborate|collaboration|collaborative|coauthor|co author|coediting|co editing|collaborer|colaborar|zusammenarbeit)\b|share (?:a |my )?(?:latex )?project|share latex|latex (?:project )?shar(?:e|ing)|协作|協作|共同編集|공동 편집/u.test(text)) return 'collaboration';
  if (/\boverleaf\b/u.test(text) && !/pdf|alternative|替代/u.test(text)) return 'overleaf';
}

export function searchTask(query, input = query.text) {
  const { text, compact } = query;
  if (text.length > 320) return;
  if (/(?:^|[^a-z])hei[cf](?![a-z])/u.test(text)) return 'heic';
  if (/^(?:convert |compile )?(?:latex|tex|latex zip) (?:to|into|as) pdf$/u.test(text) ||
      /^(?:latex|tex)(?:转|轉|から|を|에서)pdf(?:に変換)?$/u.test(compact)) return 'latex-zip-to-pdf';
  if (latexSearchView(query)) return 'latex-workbench';
  if (/\b(?:bibtex|biblatex|bib|ris|csl json)\b/u.test(text)) return 'latex-citations';
  if (/^(?:import docx|docx import)$/u.test(text)) {
    return 'latex-word-import';
  }
  if (/\boverleaf\b/u.test(text)) return compact.includes('pdf') ? 'latex-zip-to-pdf' : 'latex-workbench';
  if (diagram.has(compact) || /\b(?:xmind|visio|vsdx|freemind)\b/u.test(text)) return 'diagram-editor';
  const name = text.normalize('NFC').replace(/пдф|पीडीएफ|পিডিএফ|பிடிஎஃப்|بي دي إف|پی دی اف|پی ڈی ایف/gu, 'pdf');
  const basic = conciseSearchText(name);
  const canonical = taskKey(basic);
  const task = tasks.get(taskKey(name)) ?? tasks.get(canonical) ??
    (canonical.includes('latex') ? tasks.get(canonical.replace('latex', '')) : undefined);
  if (task === 'pdf-editor' && !name.includes('pdf')) return;
  // Do not strip the PDF source from a conversion, e.g. PDF to JSON.
  if (task && /^(?:json|latex)/u.test(task) && name.includes('pdf')) return;
  if (task) return task;
  return directionalSearch(input);
}

// A short noun often describes a complete PDF task. Keep these full-phrase
// matches separate from prefix searches so reversed conversions stay distinct.
const shortcuts = new Map();
function shortcut(id, words) { register(id, words, shortcuts); }
shortcut('pdf-form-responses-to-excel', 'form responses|export form responses|form responses to excel');
shortcut('organize-pdf', 'reverse|reverse pages|reverse page order|reverse order|reverse all pages|倒序|反转页面|颠倒页序|反转页序|反轉頁面|seitenreihenfolge umkehren|inverser les pages|invertir páginas|ページを逆順にする');
shortcut('compress-pdf', 'grayscale|greyscale|convert to grayscale|convert to greyscale|gray scale|grey scale|black and white|convert to black and white|灰度|转灰度|轉灰階|graustufen|niveaux de gris|escala de grises|グレースケール|تدرج الرمادي');
shortcut('pdf-viewer', 'open pdf|read pdf|view pdf|打开PDF|查看PDF|開啟PDF|ouvrir pdf|abrir pdf|pdf öffnen|pdfを開く');
shortcut('remove-pdf-metadata', 'metadata|remove metadata|strip metadata|delete metadata|clear metadata|元数据|移除元数据|删除元数据|元資料|metadaten|metadatos|métadonnées|metadados|メタデータ');
shortcut('add-pdf-bookmarks', 'bookmark|bookmarks|add bookmarks|add bookmark|edit bookmarks|书签|添加书签|書籤|lesezeichen|signets|marcadores|しおり');
shortcut('add-pdf-table-of-contents', 'table of contents|add table of contents|create table of contents|contents page|toc|目录页|目錄頁|inhaltsverzeichnis');
shortcut('straighten-pdf', 'deskew|straighten|deskew pages|straighten pages|straighten scans|校正倾斜|纠偏|傾き補正');
shortcut('create-pdf-booklet', 'booklet|make booklet|create booklet|booklet printing|print booklet|小册子|小冊子|broschüre|livret|folleto');
shortcut('extract-pdf-attachments', 'attachments|attachment|extract attachments|embedded files|附件|提取附件|anhänge|pièces jointes|archivos adjuntos');
shortcut('remove-blank-pdf-pages', 'blank pages|empty pages|find blank pages|remove blank pages|空白页|空白頁|空白ページ|leere seiten');
shortcut('remove-duplicate-pdf-pages', 'find duplicate pages|repeated pages|remove duplicates|remove duplicate pages|重复页|重複頁|doppelte seiten');
shortcut('insert-pdf-pages', 'insert pages|insert page|插入页面|插入頁面|seiten einfügen');
shortcut('replace-pdf-pages', 'replace pages|replace page|替换页面|替換頁面|seiten ersetzen');
shortcut('extract-images-from-pdf', 'extract images|extract embedded images|extract all images|提取图片|提取圖片|bilder extrahieren');
shortcut('flatten-pdf-annotations', 'flatten annotations|flatten comments|flatten markups|扁平化批注');
shortcut('resize-pdf-pages', 'resize|resize pages|resize page|resize to a4|a4|a4 size|page size|paper size|纸张尺寸|紙張尺寸');
shortcut('split-pdf-spreads', 'split spreads|split scanned spreads|split double pages|拆开跨页|拆開跨頁');

export function pdfShortcut({ text }) {
  const phrase = conciseSearchText(text);
  const id = shortcuts.get(taskKey(phrase));
  if (id === 'pdf-viewer' && !phrase.includes('pdf')) return;
  return id;
}

// Workspace-only commands never imply a new public page. Both search boxes
// recognise these complete phrases, including in another language's UI.
const workspaceTasks = new Map();
function command(id, words) {
  register(id, words, workspaceTasks);
}
command('repair', 'repairpdf|repair|fix broken pdf|fix corrupted pdf|repair damaged pdf|repair corrupted pdf|修复pdf|修復pdf|pdf修復|réparer pdf|reparar pdf|pdf reparieren|ripara pdf|pdf 복구|إصلاح pdf');
command('marks', [
  'remove watermark|remove watermarks|delete watermark|erase watermark|watermark removal|watermark remover|clear watermark',
  '去水印|去除水印|移除水印|删除水印|去掉水印|清除水印|去浮水印|移除浮水印|刪除浮水印|移除浮水印與清理頁面',
  'supprimer le filigrane|supprimer filigrane|enlever filigrane|retirer le filigrane|quitar marca de agua|eliminar marca de agua|quitar la marca de agua',
  'remover marca d’água|tirar marca d’água|remover marca de água|xóa hình mờ|xóa watermark|alisin ang watermark|buang tera air|padam tanda air',
  'إزالة العلامة المائية|إزالة علامة مائية|حذف العلامة المائية|wasserzeichen entfernen|wasserzeichen löschen|rimuovere filigrana|togliere filigrana',
  '透かし削除|透かしを削除|透かしを消す|ウォーターマークを削除|ウォーターマーク削除|워터마크 제거|워터마크 삭제|वॉटरमार्क हटाएं|वॉटरमार्क हटाएँ',
  'hapus watermark|hapus tanda air|удалить водяной знак|убрать водяной знак|ลบลายน้ำ|filigran kaldır|filigran sil|watermerk verwijderen',
  'usuń znak wodny|видалити водяний знак|прибрати водяний знак|ওয়াটারমার্ক সরান|حذف واترمارک|واٹر مارک ہٹائیں|הסרת סימן מים|הסר סימן מים|ondoa alama ya maji|நீர்க்குறியை அகற்று',
].join('|'));
command('privacy', 'privacy|check privacy|privacy check|inspect hidden data|sanitize pdf|检查隐私|隐私检查|隱私檢查');
command('preflight', 'preflight|delivery check|check delivery|accessibility check|check accessibility|交付检查|送达检查|无障碍检查');
command('verify-signatures', 'verify signature|verify signatures|verify digital signature|validate signature|check signature|验证签名|驗證簽名|署名を検証|signatur prüfen|verificar firma');
command('certificate-sign', 'certificate signature|certificate signing|certificate sign|sign with certificate|sign digitally|证书签名|憑證簽署');
command('review-exchange', 'import comments|export comments|import annotations|export annotations|xfdf|导出批注|导入批注');
command('review', 'annotations|add comment|comments|comment|annotate|annotation|添加批注|批注|註解');
command('highlight-text', 'highlight|highlighter|highlight text|highlight words|mark text|高亮|高亮文字|標記文字|surligner|resaltar|markieren|ハイライト|تمييز النص');
command('sticky-note', 'sticky notes|add note|add sticky note|post it|便笺|便利贴|便條|付箋');
command('links', 'edit links|edit link|links|hyperlinks|add link|add hyperlink|edit hyperlinks|编辑链接|添加链接');
command('detect-fields', 'detect fields|detect fillable fields|form field detection|检测表单|检测表单字段');
command('design', 'create form|create fillable form|make fillable|create fillable pdf|制作表单');
command('add-blank-page', 'add blank page|insert blank page|insert blank pages|插入空白页|添加空白页');
command('heading-bookmarks', 'bookmarks from headings|generate bookmarks|create bookmarks from headings');
command('bookmark-transfer', 'transfer bookmarks|export bookmarks|import bookmarks');
command('underline', 'underline text');
command('strikeout', 'strikethrough|cross out text');

export function pdfWorkspaceIntent(query) {
  return workspaceTasks.get(taskKey(conciseSearchText(query.text)));
}

// The static 404 is served at arbitrary paths. Publish a self-contained
// complete-phrase matcher with no app or translation bundle dependency.
export function pdfWorkspaceAliases() {
  return { entries: [...workspaceTasks], key: taskKey };
}
