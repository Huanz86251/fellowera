import { webLocale } from '../src/app/web-locales.js';
import { projectInvitationEmailContext } from './latex-account-invitations.mjs';

export const invitationFrom = 'FellowEra <invite@fellowera.com>';

const messages = {
  en: ['You are invited to a FellowEra project',
    'You have been invited to a private FellowEra LaTeX project. Open the invitation and sign in using this email address.'],
  zh: ['您收到了 FellowEra 项目邀请',
    '您受邀加入一个私有的 FellowEra LaTeX 项目。请打开邀请链接，并用此邮箱地址登录。'],
  'zh-hant': ["FellowEra 專案邀請",
    "你受邀加入 FellowEra 的非公開 LaTeX 專案。請開啟邀請連結，並用收到邀請的電子郵件地址登入。"],
  fr: ['Invitation à un projet FellowEra',
    'Vous êtes invité à rejoindre un projet LaTeX privé sur FellowEra. Ouvrez le lien et connectez-vous avec cette adresse e-mail.'],
  'es-es': ['Invitación a un proyecto de FellowEra',
    'Te han invitado a un proyecto privado de LaTeX en FellowEra. Abre el enlace e inicia sesión con esta dirección de correo.'],
  'es-ar': ['Invitación a un proyecto de FellowEra',
    "Te invitaron a un proyecto privado de LaTeX en FellowEra. Abrí el enlace e iniciá sesión con esta dirección de correo."],
  'pt-pt': ['Convite para um projeto no FellowEra',
    "Recebeu um convite para um projeto privado de LaTeX no FellowEra. Abra a ligação e inicie sessão com este endereço de e-mail."],
  'pt-br': ['Convite para um projeto no FellowEra',
    'Você recebeu um convite para um projeto privado de LaTeX no FellowEra. Abra o link e entre com este endereço de e-mail.'],
  vi: ['Lời mời tham gia dự án FellowEra',
    'Bạn được mời tham gia một dự án LaTeX riêng tư trên FellowEra. Mở liên kết và đăng nhập bằng địa chỉ email này.'],
  'fil-ph': ['Imbitasyon sa isang proyekto sa FellowEra',
    'Iniimbitahan kang sumali sa isang pribadong proyekto sa LaTeX sa FellowEra. Buksan ang link at mag-sign in gamit ang email address na ito.'],
  'ms-my': ['Jemputan ke projek FellowEra',
    "Anda menerima jemputan ke projek LaTeX persendirian di FellowEra. Buka pautan dan log masuk dengan alamat e-mel ini."],
  ar: ['دعوة إلى مشروع على FellowEra',
    'تلقيت دعوة للانضمام إلى مشروع LaTeX خاص على FellowEra. افتح الرابط وسجّل الدخول باستخدام عنوان البريد الإلكتروني هذا.'],
  de: ['Einladung zu einem FellowEra-Projekt',
    'Sie wurden zu einem privaten LaTeX-Projekt auf FellowEra eingeladen. Öffnen Sie den Link und melden Sie sich mit dieser E-Mail-Adresse an.'],
  it: ['Invito a un progetto FellowEra',
    'Hai ricevuto un invito a un progetto LaTeX privato su FellowEra. Apri il link e accedi con questo indirizzo email.'],
  ja: ['FellowEra プロジェクトへの招待',
    'FellowEra の非公開 LaTeX プロジェクトに招待されました。リンクを開き、このメールアドレスでログインしてください。'],
  ko: ['FellowEra 프로젝트 초대',
    'FellowEra의 비공개 LaTeX 프로젝트에 초대되었습니다. 링크를 열고 이 이메일 주소로 로그인하세요.'],
  hi: ['FellowEra प्रोजेक्ट का आमंत्रण',
    'आपको FellowEra के एक निजी LaTeX प्रोजेक्ट में आमंत्रित किया गया है। लिंक खोलें और इसी ईमेल पते से साइन इन करें।'],
  id: ['Undangan ke proyek FellowEra',
    'Anda diundang untuk bergabung dengan proyek LaTeX privat di FellowEra. Buka tautan dan masuk dengan alamat email ini.'],
  ru: ["Приглашение в проект на FellowEra",
    'Вас пригласили в закрытый проект LaTeX на FellowEra. Откройте ссылку и войдите с этим адресом электронной почты.'],
  th: ['คำเชิญเข้าร่วมโครงการบน FellowEra',
    'คุณได้รับเชิญให้เข้าร่วมโครงการ LaTeX ส่วนตัวบน FellowEra เปิดลิงก์แล้วลงชื่อเข้าใช้ด้วยอีเมลนี้'],
  tr: ['FellowEra projesine davet',
    'FellowEra’da özel bir LaTeX projesine davet edildiniz. Bağlantıyı açın ve bu e-posta adresiyle oturum açın.'],
  nl: ['Uitnodiging voor een FellowEra-project',
    'Je bent uitgenodigd voor een besloten LaTeX-project op FellowEra. Open de link en meld je aan met dit e-mailadres.'],
  pl: ['Zaproszenie do projektu w FellowEra',
    'Otrzymujesz zaproszenie do prywatnego projektu LaTeX w FellowEra. Otwórz link i zaloguj się przy użyciu tego adresu e-mail.'],
  uk: ['Запрошення до проєкту FellowEra',
    'Вас запросили до приватного проєкту LaTeX у FellowEra. Відкрийте посилання й увійдіть із цією адресою електронної пошти.'],
  bn: ['FellowEra প্রকল্পে আমন্ত্রণ',
    'আপনাকে FellowEra-র একটি ব্যক্তিগত LaTeX প্রকল্পে আমন্ত্রণ জানানো হয়েছে। লিংকটি খুলুন এবং এই ইমেইল ঠিকানা দিয়ে সাইন ইন করুন।'],
  fa: ['دعوت به پروژه‌ای در FellowEra',
    'شما به یک پروژهٔ خصوصی LaTeX در FellowEra دعوت شده‌اید. پیوند را باز کنید و با همین نشانی ایمیل وارد شوید.'],
  ur: ["FellowEra پر پروجیکٹ میں شامل ہونے کی دعوت",
    'آپ کو FellowEra کے ایک نجی LaTeX پروجیکٹ میں شامل ہونے کی دعوت دی گئی ہے۔ لنک کھولیں اور اسی ای میل پتے سے سائن ان کریں۔'],
  he: ['הזמנה לפרויקט ב־FellowEra',
    'קיבלת הזמנה לפרויקט LaTeX פרטי ב־FellowEra. יש לפתוח את הקישור ולהיכנס עם כתובת הדוא״ל הזו.'],
  sw: ['Mwaliko wa mradi kwenye FellowEra',
    'Umealikwa kujiunga na mradi wa faragha wa LaTeX kwenye FellowEra. Fungua kiungo na uingie kwa kutumia anwani hii ya barua pepe.'],
  ta: ['FellowEra திட்டத்திற்கான அழைப்பு',
    'FellowEra-வில் உள்ள ஒரு தனிப்பட்ட LaTeX திட்டத்தில் சேர உங்களுக்கு அழைப்பு வந்துள்ளது. இணைப்பைத் திறந்து இந்த மின்னஞ்சல் முகவரியுடன் உள்நுழையுங்கள்.'],
};

const invitationCopy = {
  en: ['{inviter} invited you to “{project}”', '{inviter} via FellowEra', 'Project', 'Invited by', 'Role', 'Editor', 'Viewer', 'Open invitation',
    'A project owner invited this email address on FellowEra. If you do not recognize the invitation, you can ignore this message.'],
  zh: ['{inviter} 邀请你加入「{project}」', '{inviter}（通过 FellowEra）', '项目', '邀请人', '角色', '编辑者', '查看者', '打开邀请',
    '项目所有者在 FellowEra 中邀请了这个邮箱地址。如果你不认识这份邀请，可以忽略此邮件。'],
  'zh-hant': ['{inviter} 邀請你加入「{project}」', '{inviter}（透過 FellowEra）', '專案', '邀請人', '角色', '編輯者', '檢視者', '開啟邀請',
    "專案擁有者透過 FellowEra 向這個電子郵件地址發出邀請。若不確定邀請的來由，可以忽略這封郵件。"],
  fr: ['{inviter} vous invite à rejoindre « {project} »', '{inviter} via FellowEra', 'Projet', 'Invitation de', 'Rôle', "Éditeur", "Lecteur", 'Ouvrir l’invitation',
    "Le propriétaire d’un projet FellowEra a envoyé une invitation à cette adresse e-mail. Si vous ne reconnaissez pas cette invitation, vous pouvez ignorer ce message."],
  'es-es': ['{inviter} te ha invitado a «{project}»', '{inviter} a través de FellowEra', 'Proyecto', 'Invitación de', "Rol", "Editor", "Lector", 'Abrir la invitación',
    "La persona propietaria del proyecto ha enviado esta invitación a tu dirección de correo. Si no reconoces la invitación, puedes ignorar este mensaje."],
  'es-ar': ['{inviter} te invitó a «{project}»', '{inviter} a través de FellowEra', 'Proyecto', 'Invitación de', "Rol", "Editor", "Lector", 'Abrir la invitación',
    "La persona dueña del proyecto envió esta invitación a tu dirección de correo. Si no reconocés la invitación, podés ignorar este mensaje."],
  'pt-pt': ["Convite de {inviter} para «{project}»", '{inviter} através do FellowEra', 'Projeto', 'Convite de', "Função", "Editor", "Leitor", 'Abrir o convite',
    "O proprietário de um projeto no FellowEra enviou um convite para este endereço de e-mail. Se não reconhecer o convite, pode ignorar esta mensagem."],
  'pt-br': ['{inviter} convidou você para “{project}”', '{inviter} pelo FellowEra', 'Projeto', 'Convite de', "Função", "Editor", "Leitor", 'Abrir convite',
    "O proprietário de um projeto no FellowEra enviou um convite para este endereço de e-mail. Se você não reconhecer o convite, pode ignorar esta mensagem."],
  vi: ['{inviter} mời bạn tham gia “{project}”', '{inviter} qua FellowEra', 'Dự án', 'Người mời', "Vai trò", "Người chỉnh sửa", "Người xem", 'Mở lời mời',
    "Chủ dự án đã gửi lời mời đến địa chỉ email này qua FellowEra. Nếu không nhận ra lời mời, bạn có thể bỏ qua email này."],
  'fil-ph': ['Inimbitahan ka ni {inviter} sa “{project}”', '{inviter} sa pamamagitan ng FellowEra', 'Proyekto', 'Nag-imbita', "Papel", "Taga-edit", "Tagabasa", 'Buksan ang imbitasyon',
    "Ipinadala ng may-ari ng proyekto ang imbitasyong ito sa email address mo. Kung hindi mo inaasahan ang imbitasyong ito, puwede mong balewalain ang mensaheng ito."],
  'ms-my': ['{inviter} menjemput anda ke “{project}”', '{inviter} melalui FellowEra', 'Projek', 'Dijemput oleh', 'Peranan', 'Penyunting', "Pembaca", 'Buka jemputan',
    "Pemilik projek di FellowEra menghantar jemputan kepada alamat e-mel ini. Jika anda tidak mengenali jemputan ini, anda boleh mengabaikan mesej ini."],
  ar: ["دعوة من {inviter} للانضمام إلى «{project}»", '{inviter} عبر FellowEra', 'المشروع', 'الدعوة من', 'الدور', 'محرّر', 'مشاهد', 'فتح الدعوة',
    "أرسل مالك مشروع على FellowEra دعوةً إلى عنوان البريد الإلكتروني هذا. إذا لم تتعرّف على الدعوة، يمكنك تجاهل هذه الرسالة."],
  de: ['{inviter} hat Sie zu „{project}“ eingeladen', '{inviter} über FellowEra', 'Projekt', 'Eingeladen von', "Rolle", "Bearbeiter", "Betrachter", 'Einladung öffnen',
    "Der Projektinhaber hat über FellowEra eine Einladung an diese E-Mail-Adresse gesendet. Falls Ihnen diese Einladung nichts sagt, können Sie diese Nachricht ignorieren."],
  it: ['{inviter} ti ha invitato a «{project}»', '{inviter} tramite FellowEra', 'Progetto', 'Invito da', "Ruolo", "Editor", "Visualizzatore", 'Apri l’invito',
    "Il proprietario di un progetto FellowEra ha usato questo indirizzo email per invitarti. Se non riconosci l’invito, puoi ignorare il messaggio."],
  ja: ['{inviter} さんから「{project}」への招待', '{inviter} さん（FellowEra 経由）', 'プロジェクト', '招待者', "役割", '編集者', '閲覧者', '招待を開く',
    "プロジェクトの所有者が、FellowEra でこのメールアドレス宛てに招待を送りました。この招待に心当たりがなければ、このメールは無視してかまいません。"],
  ko: ['{inviter} 님이 “{project}”에 초대했습니다', '{inviter} 님(FellowEra를 통해)', '프로젝트', '초대한 사람', '역할', '편집자', "열람자", '초대 열기',
    "프로젝트 소유자가 FellowEra에서 이 이메일 주소로 초대장을 보냈습니다. 어떤 초대인지 모르겠다면 이 이메일을 무시해도 됩니다."],
  hi: ['{inviter} ने आपको “{project}” में आमंत्रित किया है', 'FellowEra के ज़रिए {inviter}', 'प्रोजेक्ट', "आमंत्रक", 'भूमिका', 'संपादक', 'दर्शक', 'आमंत्रण खोलें',
    "FellowEra के एक प्रोजेक्ट के मालिक ने इस ईमेल पते पर आमंत्रण भेजा है। अगर आप इस आमंत्रण को नहीं पहचानते, तो इस ईमेल को अनदेखा कर सकते हैं।"],
  id: ['{inviter} mengundang Anda ke “{project}”', '{inviter} melalui FellowEra', 'Proyek', "Diundang oleh", 'Peran', "Penyunting", 'Pembaca', 'Buka undangan',
    "Pemilik proyek mengirim undangan FellowEra ke alamat email ini. Jika undangan ini tidak Anda kenali, Anda dapat mengabaikan email ini."],
  ru: ['{inviter} приглашает вас в проект «{project}»', '{inviter} через FellowEra', 'Проект', 'Приглашение от', 'Роль', 'Редактор', 'Читатель', 'Открыть приглашение',
    "Владелец проекта отправил приглашение на ваш адрес электронной почты. Если приглашение вам незнакомо, можете проигнорировать сообщение."],
  th: ['{inviter} เชิญคุณเข้าร่วม “{project}”', '{inviter} ผ่าน FellowEra', 'โครงการ', 'ผู้เชิญ', 'บทบาท', 'ผู้แก้ไข', "ผู้มีสิทธิ์ดู", 'เปิดคำเชิญ',
    'เจ้าของโครงการได้ส่งคำเชิญไปยังอีเมลนี้ผ่าน FellowEra หากคุณไม่รู้จักคำเชิญนี้ ก็สามารถละเว้นข้อความนี้ได้'],
  tr: ['{inviter} sizi “{project}” projesine davet etti', 'FellowEra üzerinden {inviter}', 'Proje', 'Davet eden', 'Rol', 'Düzenleyici', 'Görüntüleyici', 'Daveti aç',
    "Bir proje sahibi FellowEra üzerinden bu e-posta adresine davet gönderdi. Davet size tanıdık gelmiyorsa bu e-postayı yok sayabilirsiniz."],
  nl: ["{inviter} heeft je uitgenodigd voor ‘{project}’", '{inviter} via FellowEra', 'Project', 'Uitgenodigd door', "Rol", "Bewerker", "Lezer", 'Uitnodiging openen',
    "Een projecteigenaar heeft via FellowEra een uitnodiging naar dit e-mailadres gestuurd. Herken je de uitnodiging niet, dan kun je dit bericht negeren."],
  pl: ['{inviter} zaprasza Cię do projektu „{project}”', '{inviter} za pośrednictwem FellowEra', 'Projekt', 'Zaproszenie od', "Rola", "Edytor", "Czytelnik", 'Otwórz zaproszenie',
    "Właściciel projektu w FellowEra wysłał zaproszenie na ten adres e-mail. Jeśli nie rozpoznajesz zaproszenia, możesz zignorować tę wiadomość."],
  uk: ['{inviter} запрошує вас до проєкту «{project}»', '{inviter} через FellowEra', 'Проєкт', 'Запрошення від', 'Роль', 'Редактор', 'Читач', 'Відкрити запрошення',
    "Власник проєкту надіслав запрошення на цю електронну адресу через FellowEra. Якщо запрошення вам незнайоме, можете проігнорувати цей лист."],
  bn: ['{inviter} আপনাকে “{project}” প্রকল্পে আমন্ত্রণ জানিয়েছেন', 'FellowEra-এর মাধ্যমে {inviter}', 'প্রকল্প', 'আমন্ত্রণ পাঠিয়েছেন', 'ভূমিকা', 'সম্পাদক', 'দর্শক', 'আমন্ত্রণ খুলুন',
    "প্রকল্পের মালিক FellowEra-এর মাধ্যমে এই ইমেইল ঠিকানায় আমন্ত্রণ পাঠিয়েছেন। আমন্ত্রণটি চিনতে না পারলে বার্তাটি উপেক্ষা করতে পারেন।"],
  fa: ['{inviter} شما را به «{project}» دعوت کرده است', '{inviter} از طریق FellowEra', 'پروژه', 'دعوت‌کننده', 'نقش', 'ویرایشگر', 'بیننده', 'باز کردن دعوت‌نامه',
    "مالک پروژه‌ای در FellowEra به این نشانی ایمیل دعوت‌نامه فرستاده است. اگر این دعوت‌نامه را نمی‌شناسید، می‌توانید این پیام را نادیده بگیرید."],
  ur: ['{inviter} نے آپ کو ”{project}“ میں مدعو کیا ہے', 'FellowEra کے ذریعے {inviter}', 'پروجیکٹ', "دعوت دینے والا", 'کردار', "ترمیم کار", "دیکھنے والا", 'دعوت کھولیں',
    "پروجیکٹ کے مالک نے یہ دعوت آپ کے ای میل پتے پر بھیجی ہے۔ اگر آپ کو اس دعوت کی توقع نہیں تھی تو آپ اس پیغام کو نظر انداز کر سکتے ہیں۔"],
  he: ["הזמנה מאת {inviter} להצטרף לפרויקט „{project}”", '{inviter} דרך FellowEra', 'פרויקט', 'הזמנה מאת', "תפקיד", "עורך", "צופה", 'פתיחת ההזמנה',
    "בעל הפרויקט ב־FellowEra שלח הזמנה לכתובת הדוא״ל הזו. אם ההזמנה אינה מוכרת לך, אפשר להתעלם מהודעה זו."],
  sw: ['{inviter} amekualika kwenye “{project}”', '{inviter} kupitia FellowEra', 'Mradi', 'Mwaliko kutoka kwa', 'Jukumu', 'Mhariri', "Msomaji", 'Fungua mwaliko',
    "Mmiliki wa mradi ametuma mwaliko kwa anwani hii ya barua pepe kupitia FellowEra. Ikiwa huutambui mwaliko huu, unaweza kupuuza ujumbe huu."],
  ta: ['{inviter} உங்களை “{project}” திட்டத்திற்கு அழைத்துள்ளார்', 'FellowEra வழியாக {inviter}', 'திட்டம்', 'அழைத்தவர்', 'பங்கு', "திருத்துநர்", 'பார்வையாளர்', 'அழைப்பைத் திறக்கவும்',
    "FellowEra திட்டத்தின் உரிமையாளர் இந்த மின்னஞ்சல் முகவரிக்கு அழைப்பை அனுப்பியுள்ளார். இந்த அழைப்பைப் பற்றி உங்களுக்குத் தெரியாவிட்டால், இந்த மின்னஞ்சலைப் புறக்கணிக்கலாம்."],
};

const versionTwoCopy = {
  en: ['FellowEra invitation to “{project}”', 'Invitation expires',
    'Sign in with the email address that received this invitation.', 'If you do not recognize this invitation, you can ignore this email.'],
  zh: ['FellowEra 项目邀请「{project}」', '邀请有效期至',
    '请使用收到这封邀请的邮箱地址登录。', '如果你不确定这封邀请的来由，可以忽略邮件。'],
  'zh-hant': ['FellowEra 專案邀請「{project}」', '邀請有效期限',
    '請使用收到這封邀請的電子郵件地址登入。', "若不確定邀請的來由，可以忽略這封郵件。"],
  fr: ["Invitation à rejoindre « {project} » sur FellowEra", 'Invitation valable jusqu’au',
    'Connectez-vous avec l’adresse e-mail à laquelle cette invitation a été envoyée.', 'Si vous ne reconnaissez pas cette invitation, vous pouvez ignorer cet e-mail.'],
  'es-es': ['Invitación de FellowEra a «{project}»', 'Invitación válida hasta',
    "Inicia sesión con la dirección de correo a la que se envió esta invitación.", 'Si no reconoces esta invitación, puedes ignorar el correo.'],
  'es-ar': ['Invitación de FellowEra a «{project}»', 'Invitación válida hasta',
    "Iniciá sesión con la dirección de correo a la que se envió esta invitación.", 'Si no reconocés esta invitación, podés ignorar el mensaje.'],
  'pt-pt': ["Convite para «{project}» no FellowEra", 'Convite válido até',
    "Inicie sessão com o endereço de e-mail que recebeu este convite.", "Se não reconhecer este convite, pode ignorar este e-mail."],
  'pt-br': ["Convite para “{project}” no FellowEra", 'Convite válido até',
    'Entre com o endereço de e-mail que recebeu este convite.', 'Se você não reconhecer o convite, pode ignorar este e-mail.'],
  vi: ['Lời mời tham gia “{project}” trên FellowEra', "Lời mời có hiệu lực đến",
    'Đăng nhập bằng địa chỉ email đã nhận lời mời này.', 'Nếu không nhận ra lời mời, bạn có thể bỏ qua email này.'],
  'fil-ph': ['Imbitasyon ng FellowEra para sa “{project}”', 'May bisa ang imbitasyon hanggang',
    'Mag-sign in gamit ang email address na nakatanggap ng imbitasyong ito.', 'Kung hindi mo inaasahan ang imbitasyong ito, puwede mong balewalain ang email.'],
  'ms-my': ['Jemputan FellowEra untuk projek “{project}”', 'Jemputan sah sehingga',
    'Log masuk dengan alamat e-mel yang menerima jemputan ini.', 'Jika anda tidak mengenali jemputan ini, anda boleh abaikan e-mel ini.'],
  ar: ['دعوة إلى «{project}» على FellowEra', 'انتهاء صلاحية الدعوة',
    "سجّل الدخول بعنوان البريد الإلكتروني الذي أُرسلت إليه هذه الدعوة.", 'إذا لم تتعرّف على هذه الدعوة، يمكنك تجاهل هذا البريد الإلكتروني.'],
  de: ['FellowEra-Einladung zu „{project}“', 'Einladung gültig bis',
    'Melden Sie sich mit der E-Mail-Adresse an, an die diese Einladung gesendet wurde.', "Falls Ihnen diese Einladung nichts sagt, können Sie diese Nachricht ignorieren."],
  it: ['Invito a “{project}” su FellowEra', 'Scadenza dell’invito',
    "Accedi con l’indirizzo email a cui è arrivato l’invito.", 'Se non riconosci l’invito, puoi ignorare questa email.'],
  ja: ['「{project}」への招待（FellowEra）', '招待の有効期限',
    "この招待を受け取ったメールアドレスでログインしてください。", "この招待に心当たりがなければ、このメールは無視してかまいません。"],
  ko: ["FellowEra에서 ‘{project}’ 프로젝트에 초대합니다", "초대 만료 일시",
    '이 초대를 받은 이메일 주소로 로그인하세요.', "어떤 초대인지 모르겠다면 이 이메일을 무시해도 됩니다."],
  hi: ['FellowEra पर “{project}” में शामिल होने का आमंत्रण', "आमंत्रण की समय-सीमा",
    'उसी ईमेल पते से साइन इन करें जिस पर यह आमंत्रण मिला है।', 'अगर आप यह आमंत्रण नहीं पहचानते, तो इस ईमेल को अनदेखा कर सकते हैं।'],
  id: ["Undangan bergabung dengan proyek “{project}” di FellowEra", 'Undangan berlaku hingga',
    'Masuk dengan alamat email yang menerima undangan ini.', 'Jika undangan ini tidak Anda kenali, Anda dapat mengabaikan email ini.'],
  ru: ['Приглашение в проект «{project}» на FellowEra', 'Приглашение действует до',
    "Войдите с адресом электронной почты, на который пришло это приглашение.", 'Если приглашение вам незнакомо, можете проигнорировать это письмо.'],
  th: ["คำเชิญเข้าร่วมโครงการ “{project}” บน FellowEra", "คำเชิญหมดอายุเมื่อ",
    "เข้าสู่ระบบด้วยอีเมลที่ได้รับคำเชิญนี้", 'หากไม่รู้จักคำเชิญนี้ คุณสามารถละเว้นอีเมลนี้ได้'],
  tr: ['FellowEra’da “{project}” projesine davet', 'Davetin son geçerlilik tarihi',
    'Bu davetin gönderildiği e-posta adresiyle oturum açın.', "Davet size tanıdık gelmiyorsa bu e-postayı yok sayabilirsiniz."],
  nl: ['Uitnodiging voor ‘{project}’ op FellowEra', 'Uitnodiging geldig tot',
    "Log in met het e-mailadres waarop je deze uitnodiging hebt ontvangen.", "Herken je deze uitnodiging niet, dan kun je dit bericht negeren."],
  pl: ['Zaproszenie do projektu „{project}” w FellowEra', 'Zaproszenie ważne do',
    'Zaloguj się przy użyciu adresu e-mail, na który wysłano zaproszenie.', 'Jeśli nie rozpoznajesz zaproszenia, możesz zignorować tę wiadomość.'],
  uk: ['Запрошення до проєкту «{project}» у FellowEra', 'Запрошення дійсне до',
    'Увійдіть, використовуючи адресу електронної пошти, на яку надійшло це запрошення.', 'Якщо запрошення вам незнайоме, можете проігнорувати цей лист.'],
  bn: ["FellowEra-তে “{project}” প্রকল্পে যোগ দেওয়ার আমন্ত্রণ", 'আমন্ত্রণের মেয়াদ শেষ হবে',
    'যে ইমেইল ঠিকানায় এই আমন্ত্রণ পেয়েছেন, সেটি দিয়ে সাইন ইন করুন।', 'আমন্ত্রণটি চিনতে না পারলে এই ইমেইল উপেক্ষা করতে পারেন।'],
  fa: ['دعوت به «{project}» در FellowEra', 'مهلت پذیرش دعوت',
    'با همان نشانی ایمیلی وارد شوید که دعوت‌نامه به آن ارسال شده است.', 'اگر این دعوت را نمی‌شناسید، می‌توانید این ایمیل را نادیده بگیرید.'],
  ur: ["FellowEra پر ”{project}“ میں شامل ہونے کی دعوت", "دعوت کی میعاد",
    'اسی ای میل پتے سے سائن ان کریں جس پر یہ دعوت موصول ہوئی ہے۔', "اگر آپ کو اس دعوت کی توقع نہیں تھی تو آپ اس ای میل کو نظر انداز کر سکتے ہیں۔"],
  he: ["הזמנה לפרויקט „{project}” ב־FellowEra", 'ההזמנה בתוקף עד',
    'יש להיכנס עם כתובת הדוא״ל שאליה נשלחה ההזמנה.', 'אם ההזמנה אינה מוכרת לך, אפשר להתעלם מהודעת הדוא״ל הזו.'],
  sw: ["Mwaliko wa kujiunga na mradi “{project}” kwenye FellowEra", "Mwaliko ni halali hadi",
    'Ingia kwa anwani ya barua pepe iliyopokea mwaliko huu.', 'Ikiwa huutambui mwaliko huu, unaweza kupuuza barua pepe hii.'],
  ta: ['“{project}” திட்டத்திற்கான FellowEra அழைப்பு', "அழைப்பு காலாவதியாகும் நேரம்",
    "இந்த அழைப்பைப் பெற்ற மின்னஞ்சல் முகவரியைப் பயன்படுத்தி உள்நுழையுங்கள்.", "இந்த அழைப்பைப் பற்றி உங்களுக்குத் தெரியாவிட்டால், இந்த மின்னஞ்சலைப் புறக்கணிக்கலாம்."],
};

const commenterCopy = {
  en: ['Commenter', 'You can view the saved source and add or reply to cloud comments.'],
  zh: ['批注者', '你可以查看已保存的源码，并添加或回复云端批注。'],
  'zh-hant': ['批註者', "你可以檢視已儲存的原始碼，並新增或回覆雲端批註。"],
  fr: ['Peut commenter', 'Vous pouvez consulter le code source enregistré, ajouter des commentaires en ligne et y répondre.'],
  'es-es': ['Comentador', 'Puedes ver el código fuente guardado, añadir comentarios en la nube y responder a ellos.'],
  'es-ar': ['Comentador', 'Podés ver el código fuente guardado, agregar comentarios en la nube y responderlos.'],
  'pt-pt': ['Pode comentar', "Pode consultar o código-fonte guardado, adicionar comentários no projeto e responder-lhes."],
  'pt-br': ['Pode comentar', "Você pode ver o código-fonte salvo, adicionar comentários no projeto e responder a eles."],
  vi: ['Người nhận xét', 'Bạn có thể xem mã nguồn đã lưu, thêm nhận xét trên đám mây và trả lời nhận xét.'],
  'fil-ph': ['Maaaring magkomento', "Maaari mong tingnan ang naka-save na source code, magdagdag ng mga komento sa cloud, at sumagot sa mga ito."],
  'ms-my': ['Boleh mengulas', "Anda boleh melihat kod sumber yang disimpan serta menulis dan membalas komen dalam projek."],
  ar: ['مشارك بالتعليقات', 'يمكنك الاطّلاع على الشيفرة المصدرية المحفوظة وإضافة تعليقات سحابية أو الردّ عليها.'],
  de: ['Mit Kommentarrecht', 'Sie können den gespeicherten Quelltext ansehen, Cloud-Kommentare hinzufügen und darauf antworten.'],
  it: ['Può commentare', 'Puoi consultare il sorgente salvato, aggiungere commenti nel cloud e rispondere ai commenti.'],
  ja: ['コメント権限', "保存済みのソースを閲覧できます。クラウドコメントの追加や返信もできます。"],
  ko: ['댓글 작성자', '저장된 소스를 볼 수 있으며 클라우드 댓글을 추가하거나 답글을 달 수 있습니다.'],
  hi: ['टिप्पणी करने वाला', "आप सहेजा गया सोर्स कोड देख सकते हैं, क्लाउड में टिप्पणी जोड़ सकते हैं या किसी टिप्पणी का जवाब दे सकते हैं।"],
  id: ['Pemberi komentar', 'Anda dapat melihat kode sumber tersimpan, menambahkan komentar cloud, dan membalasnya.'],
  ru: ['Комментатор', 'Вы можете просматривать сохранённый исходный код, добавлять комментарии в облаке и отвечать на них.'],
  th: ['ผู้แสดงความคิดเห็น', 'คุณสามารถดูซอร์สโค้ดที่บันทึกไว้ เพิ่มความคิดเห็นบนคลาวด์ และตอบกลับความคิดเห็นได้'],
  tr: ['Yorumcu', 'Kaydedilen kaynak kodu görüntüleyebilir, bulut yorumu ekleyebilir ve yorumlara yanıt verebilirsiniz.'],
  nl: ['Mag opmerkingen plaatsen', "Je kunt de opgeslagen broncode bekijken, opmerkingen in de cloud plaatsen en erop reageren."],
  pl: ['Może komentować', 'Możesz przeglądać zapisany kod źródłowy, dodawać komentarze w chmurze i na nie odpowiadać.'],
  uk: ['Коментатор', 'Ви можете переглядати збережений вихідний код, додавати коментарі в хмарі й відповідати на них.'],
  bn: ['মন্তব্যকারী', 'আপনি সংরক্ষিত সোর্স কোড দেখতে, ক্লাউড মন্তব্য যোগ করতে এবং সেগুলোর উত্তর দিতে পারবেন।'],
  fa: ['نظر‌دهنده', "می‌توانید کد منبع ذخیره‌شده را ببینید و در پروژه نظر بگذارید یا به نظرها پاسخ دهید."],
  ur: ['تبصرہ کرنے والا', "آپ محفوظ سورس کوڈ دیکھ سکتے ہیں، کلاؤڈ میں تبصرے شامل کر سکتے ہیں اور ان کا جواب دے سکتے ہیں۔"],
  he: ['עם הרשאת תגובה', 'אפשר לצפות בקוד המקור שנשמר, להוסיף הערות בענן ולהשיב עליהן.'],
  sw: ['Mtoa maoni', "Unaweza kuona msimbo chanzo uliohifadhiwa, kuongeza maoni kwenye wingu na kuyajibu."],
  ta: ['கருத்திடுபவர்', "சேமித்த மூலக் குறியீட்டைப் பார்க்கலாம். மேகக் கருத்துகளைச் சேர்க்கலாம் அல்லது கருத்துகளுக்குப் பதிலளிக்கலாம்."],
};

const htmlCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => value.replace(/[&<>"']/gu, character => htmlCharacters[character]);

export function projectInvitationMessage(link, suppliedContext) {
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.username || url.password) throw new TypeError('Invalid invitation link.');
  const requestedLocale = url.searchParams.get('lang');
  const locale = Object.hasOwn(messages, requestedLocale) ? requestedLocale : 'en';
  const [genericSubject, instructions] = messages[locale];
  const context = projectInvitationEmailContext(suppliedContext);
  if (suppliedContext?.role === 'commenter' && (context?.role !== 'commenter' || context.messageVersion !== 2)) {
    throw new TypeError('Invalid Commenter invitation context.');
  }
  if (!context) return { subject: genericSubject, text: instructions + '\n\n' + link };

  const [heading, byFellowEra, project, sender, role, editor, viewer, open, reason] = invitationCopy[locale];
  const { projectTitle, inviterName, expiresAt, messageVersion } = context;
  const optimized = messageVersion === 2 ? versionTwoCopy[locale] : null;
  let subject = genericSubject;
  if (optimized) {
    if (projectTitle) subject = optimized[0].replace('{project}', () => projectTitle);
  } else if (projectTitle && inviterName) {
    subject = heading.replace(/\{(inviter|project)\}/gu, (_, key) => key === 'inviter' ? inviterName : projectTitle);
  } else if (projectTitle || inviterName) {
    subject += ' — ' + (projectTitle ?? inviterName);
  }
  const commenter = context.role === 'commenter' ? commenterCopy[locale] : null;
  const roleLabel = commenter?.[0] ?? (context.role === 'editor' ? editor : viewer);
  const rows = [[project, projectTitle], [sender, inviterName], [role, roleLabel]].filter(([, value]) => value);
  const { tag, dir } = webLocale(locale);
  if (optimized) {
    const date = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium', calendar: 'gregory',
      timeZone: 'UTC', hourCycle: 'h23' }).format(expiresAt) + ' (UTC)';
    rows.push([optimized[1], date, new Date(expiresAt).toISOString()]);
  }
  const summary = optimized ? optimized[2] : instructions;
  const closing = optimized ? optimized[3] : reason;
  const details = rows.map(([label, value, instant]) => {
    const text = escapeHtml(value);
    const html = instant ? `<time datetime="${instant}">${text}</time>` : text;
    return `<dt>${escapeHtml(label)}</dt><dd><bdi>${html}</bdi></dd>`;
  }).join('');
  return {
    subject,
    ...(inviterName && { fromName: byFellowEra.replace('{inviter}', () => inviterName) }),
    text: [...rows.map(([label, value]) => label + '\n' + value), ...(commenter ? [commenter[1]] : []),
      summary, open + '\n' + link, closing].join('\n\n'),
    html: '<!doctype html>' + `<html lang="${tag}" dir="${dir}"><body><dl>${details}</dl>` +
      (commenter ? `<p>${escapeHtml(commenter[1])}</p>` : '') +
      `<p>${escapeHtml(summary)}</p><p><a href="${escapeHtml(optimized ? link : url.href)}" ` +
      'style="display:inline-block;background:#413428;color:#fff;padding:10px 16px;border-radius:6px">' +
      `${escapeHtml(open)}</a></p><p>${escapeHtml(closing)}</p></body></html>`,
  };
}
