import { prepareToolQuery } from '../shared/tool-search.js';

// These short tasks can be typed in a different language from the page.
// Match the complete task, so signing never takes over signature verification,
// and editing a PDF never takes over editing text or arranging pages.
const tasks = new Map();
const ignored = new Set();
function taskKey(text) {
  return text.normalize('NFC')
    .replace(/(?:^| )(?:a|the|an|my|from|of|de|del|du|do|da|di|un|una|el|le|in|van|uit|aus|из|з|من)(?= |$)/gu, '')
    .replace(/pdf(?:s\b)?/u, '').replaceAll(' ', '').normalize('NFKD');
}
function register(id, phrases) {
  for (const phrase of phrases.split('|')) {
    tasks.set(taskKey(prepareToolQuery(phrase, ignored).text), id);
  }
}

register('sign-pdf', [
  'sign|signature|signing|e-sign|esignature|add signature|add my signature|insert signature|sign document',
  '签名|签字|手写签名|添加签名|簽名|簽字|手寫簽名|新增簽名|署名|に署名|にサイン|署名を追加|サイン|서명|서명 추가|에 서명',
  'signer|signature|ajouter une signature|firmar|firma|añadir firma|assinar|assinatura|adicionar assinatura',
  'ký|chữ ký|ký tên|pirma|pumirma|lagdaan|tandatangan|tanda tangan|tandatangani|توقيع|التوقيع|إضافة توقيع',
  'unterschreiben|unterschrift|unterschrift einfügen|signieren|unterzeichnen|firmare|firma|aggiungere firma',
  'हस्ताक्षर|हस्ताक्षर करें|पर हस्ताक्षर करें|साइन करें|подписать|подпись|ลงนาม|เซ็น|ลายเซ็น|imzala|imza|imzalama',
  'ondertekenen|handtekening|ondertekenen van|podpisz|podpis|podpisywanie|підписати|підпис',
  'স্বাক্ষর|স্বাক্ষর করুন|امضا|امضاء|امضای|دستخط|دستخط کریں|חתימה|לחתום|חתימה על|saini|weka sahihi|sahihi|கையொப்பம்|கையொப்பமிடு',
].join('|'));

// These phrases describe removing protection with the current password.
// The PDF command palette also uses this result to choose the removal form.
register('protect-pdf', [
  'unlock|decrypt|unprotect|remove password|password remove|password removal|remove protection|remove encryption|remove security|unlock with password|unlock with known password|remove password protection',
  '去掉密码|去除密码|删除密码|移除密码|解除密码|解除保护|密码解除|解密|解锁|移除密碼|刪除密碼|解除密碼|解除保護|解鎖',
  'パスワード解除|のパスワードを解除|パスワードを解除|パスワード削除|ロック解除|암호 해제|비밀번호 해제|비밀번호 제거|잠금 해제',
  'supprimer le mot de passe|retirer le mot de passe|déverrouiller|quitar contraseña|eliminar contraseña|desbloquear|remover senha|remover palavra-passe|tirar senha',
  'xóa mật khẩu|mở khóa|alisin ang password|tanggalin ang password|buang kata laluan|hapus kata sandi|إزالة كلمة المرور|إزالة كلمة السر|فك القفل',
  'passwort entfernen|passwort löschen|passwortschutz entfernen|entsperren|rimuovere password|rimuovi password|togliere password|sbloccare',
  'पासवर्ड हटाएं|पासवर्ड हटाएँ|पासवर्ड हटाना|убрать пароль|снять пароль|удалить пароль|разблокировать|ลบรหัสผ่าน|ปลดล็อก|şifre kaldır|şifre kaldırma|şifreyi kaldır',
  'wachtwoord verwijderen|ontgrendelen|usuń hasło|usuwanie hasła|odblokuj|видалити пароль|зняти пароль|розблокувати',
  'পাসওয়ার্ড সরান|পাসওয়ার্ড মুছুন|حذف رمز عبور|حذف رمز|پاس ورڈ ہٹائیں|הסרת סיסמה|הסר סיסמה|ondoa nenosiri|கடவுச்சொல்லை நீக்கு|கடவுச்சொல் நீக்கு',
].join('|'));

register('pdf-editor', [
  'edit|editor|editing|修改|编辑|编辑器|編輯|編輯器|編集|を編集|エディタ|エディター|편집|편집기',
  'modifier|éditeur|éditer|editar|modificar|chỉnh sửa|i-edit|mag-edit|sunting|تحرير|تعديل|محرر',
  'bearbeiten|bearbeitung|ändern|modifica|modificare|संपादित करें|एडिट|редактировать|редактор|редактирование',
  'แก้ไข|düzenle|düzenleme|bewerken|bewerker|edytuj|edycja|редагувати|редагування|সম্পাদনা|ویرایش|ترمیم|עריכה|עריכת|hariri|திருத்து',
].join('|'));

register('translate-pdf', [
  'translate|translator|translation|翻译|翻譯|翻訳|を翻訳|번역|traduire|traduction|traducir|traducción|traduzir|tradução',
  'dịch|isalin|terjemah|terjemahkan|ترجمة|ترجم|übersetzen|übersetzung|tradurre|traduci|अनुवाद|अनुवाद करें|перевести|перевод',
  'แปล|çevir|çeviri|vertalen|przetłumacz|tłumaczenie|перекласти|অনুবাদ|ترجمه|ترجمہ|תרגום|tafsiri|மொழிபெயர்',
].join('|'));

const diagram = new Set();
for (const phrase of [
  'diagram studio|mind map|mind maps|mind mapping|mind map editor|create mind map|create a mind map|draw mind map|mind map maker|free mind|xmind|visio|microsoft visio|draw.io|思维导图|思維導圖|心智圖|マインドマップ|마인드맵',
  'carte mentale|carte heuristique|mapa mental|sơ đồ tư duy|mapa ng isip|peta minda|خريطة ذهنية|الخريطة الذهنية|mappa mentale',
  'माइंड मैप|peta pikiran|интеллект карта|ментальная карта|แผนผังความคิด|แผนที่ความคิด|zihin haritası|mapa myśli|мапа думок|ментальна карта',
  'মাইন্ড ম্যাপ|نقشه ذهنی|ذہنی نقشہ|מפת חשיבה|ramani ya mawazo|மன வரைபடம்',
].join('|').split('|')) diagram.add(prepareToolQuery(phrase, ignored).compact);

export function searchTask({ text, compact }) {
  if (text.length > 320) return;
  if (/(?:^|[^a-z])hei[cf](?![a-z])/u.test(text)) return 'heic';
  if (/\b(?:bibtex|biblatex|bib|ris|csl json)\b/u.test(text)) return 'latex-citations';
  if (/^(?:import docx|docx import|(?:docx|word)(?: to| into| in| a| en| para|转|轉)? ?latex|latex docx)$/u.test(text)) {
    return 'latex-word-import';
  }
  if (/\boverleaf\b/u.test(text)) return compact.includes('pdf') ? 'latex-zip-to-pdf' : 'latex-workbench';
  if (diagram.has(compact) || /\b(?:xmind|visio|vsdx|freemind)\b/u.test(text)) return 'diagram-editor';
  const name = text.normalize('NFC').replace(/пдф|पीडीएफ|পিডিএফ|பிடிஎஃப்|بي دي إف|پی دی اف|پی ڈی ایف/gu, 'pdf');
  const task = tasks.get(taskKey(name));
  if (task === 'pdf-editor' && !name.includes('pdf')) return;
  return task;
}
