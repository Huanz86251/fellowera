import { webLocale } from '../src/app/web-locales.js';
import { accountEmailLifetimeSeconds } from './latex-account-email.mjs';

const copy = {
  en: {
    subject: 'FellowEra verification code',
    instructions: 'This code expires in {minutes} minutes. Enter it only on the official FellowEra site (fellowera.com). Do not forward or share this code.',
    unexpected: 'If you didn’t request this, you can safely ignore this email.',
    referenceLabel: 'Reference number:',
    operations: {
      'sign-in': 'Use this code to sign in to FellowEra.',
      'register-password': 'Use this code to verify your email address and finish setting up your FellowEra account and password.',
      'reset-password': 'Use this code to reset your FellowEra password.',
      'link-email': 'Use this code to add or change the verified email address on your FellowEra account.',
    },
  },
  zh: {
    subject: 'FellowEra 验证码',
    instructions: '验证码在 {minutes} 分钟后失效。请仅在 FellowEra 官方网站（fellowera.com）输入此验证码。请勿转发或分享此验证码。',
    unexpected: '如果这不是您发起的操作，可以放心忽略这封邮件。',
    referenceLabel: '参考编号：',
    operations: {
      'sign-in': '请使用此验证码登录 FellowEra。',
      'register-password': '请使用此验证码验证邮箱，完成 FellowEra 账号和密码设置。',
      'reset-password': '请使用此验证码重置您的 FellowEra 密码。',
      'link-email': '请使用此验证码为您的 FellowEra 账号绑定或更换已验证的邮箱。',
    },
  },
  'zh-hant': {
    subject: 'FellowEra 驗證碼',
    instructions: '驗證碼將在 {minutes} 分鐘後失效。請只在 FellowEra 官方網站（fellowera.com）輸入這組驗證碼。請勿轉寄或分享這組驗證碼。',
    unexpected: '如果您沒有發出這項要求，可以放心忽略這封郵件。',
    referenceLabel: '參考編號：',
    operations: {
      'sign-in': '請使用這組驗證碼登入 FellowEra。',
      'register-password': '請使用這組驗證碼驗證電子郵件地址，完成 FellowEra 帳號與密碼設定。',
      'reset-password': '請使用這組驗證碼重設您的 FellowEra 密碼。',
      'link-email': '請使用這組驗證碼新增或變更 FellowEra 帳號的已驗證電子郵件地址。',
    },
  },
  fr: {
    subject: 'Code de vérification FellowEra',
    instructions: 'Ce code expire dans {minutes} minutes. Saisissez-le uniquement sur le site officiel de FellowEra (fellowera.com). Ne transférez pas ce code et ne le communiquez à personne.',
    unexpected: 'Si vous n’avez rien demandé, vous pouvez ignorer ce message en toute sécurité.',
    referenceLabel: 'Numéro de référence :',
    operations: {
      'sign-in': 'Utilisez ce code pour vous connecter à FellowEra.',
      'register-password': 'Utilisez ce code pour vérifier votre adresse e-mail et terminer la configuration de votre compte FellowEra et de votre mot de passe.',
      'reset-password': 'Utilisez ce code pour réinitialiser votre mot de passe FellowEra.',
      'link-email': 'Utilisez ce code pour ajouter ou modifier l’adresse e-mail vérifiée de votre compte FellowEra.',
    },
  },
  'es-es': {
    subject: 'Código de verificación de FellowEra',
    instructions: 'Este código caduca en {minutes} minutos. Introdúcelo solo en el sitio oficial de FellowEra (fellowera.com). No reenvíes ni compartas este código.',
    unexpected: 'Si no lo has solicitado, puedes ignorar este correo.',
    referenceLabel: 'Número de referencia:',
    operations: {
      'sign-in': 'Usa este código para iniciar sesión en FellowEra.',
      'register-password': 'Usa este código para verificar tu correo electrónico y terminar de configurar tu cuenta de FellowEra y tu contraseña.',
      'reset-password': 'Usa este código para restablecer tu contraseña de FellowEra.',
      'link-email': 'Usa este código para añadir o cambiar el correo electrónico verificado de tu cuenta de FellowEra.',
    },
  },
  'es-ar': {
    subject: 'Código de verificación de FellowEra',
    instructions: 'Este código vence en {minutes} minutos. Ingresalo solo en el sitio oficial de FellowEra (fellowera.com). No reenvíes ni compartas este código.',
    unexpected: 'Si no lo pediste, podés ignorar este correo.',
    referenceLabel: 'Número de referencia:',
    operations: {
      'sign-in': 'Usá este código para iniciar sesión en FellowEra.',
      'register-password': 'Usá este código para verificar tu correo y terminar de configurar tu cuenta de FellowEra y tu contraseña.',
      'reset-password': 'Usá este código para restablecer tu contraseña de FellowEra.',
      'link-email': 'Usá este código para agregar o cambiar el correo verificado de tu cuenta de FellowEra.',
    },
  },
  'pt-pt': {
    subject: 'Código de verificação do FellowEra',
    instructions: 'Este código expira em {minutes} minutos. Introduza-o apenas no site oficial do FellowEra (fellowera.com). Não reencaminhe nem partilhe este código.',
    unexpected: 'Se não fez este pedido, pode ignorar este e-mail.',
    referenceLabel: 'Número de referência:',
    operations: {
      'sign-in': 'Use este código para iniciar sessão no FellowEra.',
      'register-password': 'Use este código para verificar o seu endereço de e-mail e terminar a configuração da sua conta FellowEra e da palavra-passe.',
      'reset-password': 'Use este código para redefinir a sua palavra-passe do FellowEra.',
      'link-email': 'Use este código para adicionar ou alterar o endereço de e-mail verificado da sua conta FellowEra.',
    },
  },
  'pt-br': {
    subject: 'Código de verificação do FellowEra',
    instructions: 'Este código expira em {minutes} minutos. Digite-o apenas no site oficial do FellowEra (fellowera.com). Não encaminhe nem compartilhe este código.',
    unexpected: 'Se você não fez essa solicitação, pode ignorar este e-mail.',
    referenceLabel: 'Número de referência:',
    operations: {
      'sign-in': 'Use este código para entrar no FellowEra.',
      'register-password': 'Use este código para verificar seu e-mail e concluir a configuração da sua conta FellowEra e da sua senha.',
      'reset-password': 'Use este código para redefinir sua senha do FellowEra.',
      'link-email': 'Use este código para adicionar ou alterar o e-mail verificado da sua conta FellowEra.',
    },
  },
  vi: {
    subject: 'Mã xác minh FellowEra',
    instructions: 'Mã này sẽ hết hạn sau {minutes} phút. Chỉ nhập mã trên trang web chính thức của FellowEra (fellowera.com). Đừng chuyển tiếp hoặc chia sẻ mã này.',
    unexpected: 'Nếu bạn không yêu cầu mã, bạn có thể bỏ qua email này.',
    referenceLabel: 'Mã tham chiếu:',
    operations: {
      'sign-in': 'Dùng mã này để đăng nhập vào FellowEra.',
      'register-password': 'Dùng mã này để xác minh địa chỉ email và hoàn tất việc thiết lập tài khoản FellowEra và mật khẩu.',
      'reset-password': 'Dùng mã này để đặt lại mật khẩu FellowEra.',
      'link-email': 'Dùng mã này để thêm hoặc thay đổi địa chỉ email đã xác minh trên tài khoản FellowEra của bạn.',
    },
  },
  'fil-ph': {
    subject: 'Code sa pag-verify ng FellowEra',
    instructions: 'Mag-e-expire ang code na ito pagkalipas ng {minutes} minuto. Ilagay lang ito sa opisyal na website ng FellowEra (fellowera.com). Huwag i-forward o ibahagi ang code na ito.',
    unexpected: 'Kung hindi mo ito hiniling, puwede mong balewalain ang email na ito.',
    referenceLabel: 'Numero ng sanggunian:',
    operations: {
      'sign-in': 'Gamitin ang code na ito para mag-sign in sa FellowEra.',
      'register-password': 'Gamitin ang code na ito para i-verify ang email address mo at matapos i-set up ang FellowEra account at password mo.',
      'reset-password': 'Gamitin ang code na ito para i-reset ang password mo sa FellowEra.',
      'link-email': 'Gamitin ang code na ito para idagdag o palitan ang na-verify na email address ng FellowEra account mo.',
    },
  },
  'ms-my': {
    subject: 'Kod pengesahan FellowEra',
    instructions: 'Kod ini akan tamat tempoh dalam masa {minutes} minit. Masukkan kod ini hanya di laman web rasmi FellowEra (fellowera.com). Jangan kirim semula atau kongsi kod ini.',
    unexpected: 'Jika anda tidak membuat permintaan ini, anda boleh abaikan e-mel ini.',
    referenceLabel: 'Nombor rujukan:',
    operations: {
      'sign-in': 'Gunakan kod ini untuk log masuk ke FellowEra.',
      'register-password': 'Gunakan kod ini untuk mengesahkan alamat e-mel dan melengkapkan persediaan akaun serta kata laluan FellowEra anda.',
      'reset-password': 'Gunakan kod ini untuk menetapkan semula kata laluan FellowEra anda.',
      'link-email': 'Gunakan kod ini untuk menambah atau menukar alamat e-mel yang disahkan pada akaun FellowEra anda.',
    },
  },
  ar: {
    subject: 'رمز التحقق من FellowEra',
    instructions: 'تنتهي صلاحية هذا الرمز بعد {minutes} دقائق. أدخله فقط على موقع FellowEra الرسمي (fellowera.com). لا تعِد توجيه هذا الرمز أو تشاركه.',
    unexpected: 'إذا لم تطلب هذا الرمز، يمكنك تجاهل هذه الرسالة بأمان.',
    referenceLabel: 'الرقم المرجعي:',
    operations: {
      'sign-in': 'استخدم هذا الرمز لتسجيل الدخول إلى FellowEra.',
      'register-password': 'استخدم هذا الرمز للتحقق من عنوان بريدك الإلكتروني وإكمال إعداد حسابك وكلمة مرورك في FellowEra.',
      'reset-password': 'استخدم هذا الرمز لإعادة تعيين كلمة مرورك في FellowEra.',
      'link-email': 'استخدم هذا الرمز لإضافة عنوان بريد إلكتروني موثّق إلى حسابك في FellowEra أو تغييره.',
    },
  },
  de: {
    subject: 'FellowEra-Bestätigungscode',
    instructions: 'Dieser Code ist {minutes} Minuten gültig. Geben Sie ihn nur auf der offiziellen FellowEra-Website (fellowera.com) ein. Leiten Sie diesen Code nicht weiter und geben Sie ihn nicht an andere weiter.',
    unexpected: 'Wenn Sie diesen Code nicht angefordert haben, können Sie die E-Mail einfach ignorieren.',
    referenceLabel: 'Referenznummer:',
    operations: {
      'sign-in': 'Verwenden Sie diesen Code, um sich bei FellowEra anzumelden.',
      'register-password': 'Bestätigen Sie mit diesem Code Ihre E-Mail-Adresse und schließen Sie die Einrichtung Ihres FellowEra-Kontos und Ihres Passworts ab.',
      'reset-password': 'Verwenden Sie diesen Code, um Ihr FellowEra-Passwort zurückzusetzen.',
      'link-email': 'Verwenden Sie diesen Code, um Ihrem FellowEra-Konto eine bestätigte E-Mail-Adresse hinzuzufügen oder sie zu ändern.',
    },
  },
  it: {
    subject: 'Codice di verifica FellowEra',
    instructions: 'Il codice scade tra {minutes} minuti. Inseriscilo solo sul sito ufficiale di FellowEra (fellowera.com). Non inoltrare né condividere questo codice.',
    unexpected: 'Se non hai richiesto questo codice, puoi ignorare questa email.',
    referenceLabel: 'Numero di riferimento:',
    operations: {
      'sign-in': 'Usa questo codice per accedere a FellowEra.',
      'register-password': 'Usa questo codice per verificare il tuo indirizzo email e completare la configurazione del tuo account FellowEra e della password.',
      'reset-password': 'Usa questo codice per reimpostare la tua password di FellowEra.',
      'link-email': 'Usa questo codice per aggiungere o cambiare l’indirizzo email verificato del tuo account FellowEra.',
    },
  },
  ja: {
    subject: 'FellowEra の確認コード',
    instructions: 'コードの有効期限は {minutes} 分です。FellowEra の公式サイト（fellowera.com）でのみ入力してください。このコードを他の人に転送したり共有したりしないでください。',
    unexpected: 'お心当たりがない場合は、このメールは無視していただいて構いません。',
    referenceLabel: '参照番号：',
    operations: {
      'sign-in': 'FellowEra へのログインにこのコードを使用してください。',
      'register-password': 'このコードでメールアドレスを確認し、FellowEra のアカウントとパスワードの設定を完了してください。',
      'reset-password': 'FellowEra のパスワードを再設定するには、このコードを使用してください。',
      'link-email': 'FellowEra アカウントに確認済みのメールアドレスを追加または変更するには、このコードを使用してください。',
    },
  },
  ko: {
    subject: 'FellowEra 인증 코드',
    instructions: '이 코드는 {minutes}분 후에 만료됩니다. FellowEra 공식 사이트(fellowera.com)에서만 입력하세요. 이 코드를 전달하거나 공유하지 마세요.',
    unexpected: '코드를 요청하지 않았다면 이 이메일을 무시하셔도 됩니다.',
    referenceLabel: '참조 번호:',
    operations: {
      'sign-in': '이 코드로 FellowEra에 로그인하세요.',
      'register-password': '이 코드로 이메일 주소를 인증하고 FellowEra 계정과 비밀번호 설정을 완료하세요.',
      'reset-password': '이 코드로 FellowEra 비밀번호를 재설정하세요.',
      'link-email': '이 코드로 FellowEra 계정에 인증된 이메일 주소를 추가하거나 변경하세요.',
    },
  },
  hi: {
    subject: 'FellowEra का सत्यापन कोड',
    instructions: 'यह कोड {minutes} मिनट बाद समाप्त हो जाएगा। इसे सिर्फ़ FellowEra की आधिकारिक वेबसाइट (fellowera.com) पर डालें। यह कोड किसी को फ़ॉरवर्ड या शेयर न करें।',
    unexpected: 'अगर आपने यह कोड नहीं मँगाया, तो आप इस ईमेल को नज़रअंदाज़ कर सकते हैं।',
    referenceLabel: 'संदर्भ संख्या:',
    operations: {
      'sign-in': 'FellowEra में साइन इन करने के लिए इस कोड का इस्तेमाल करें।',
      'register-password': 'इस कोड से अपना ईमेल पता सत्यापित करें और अपना FellowEra खाता और पासवर्ड सेट करें।',
      'reset-password': 'अपना FellowEra पासवर्ड रीसेट करने के लिए इस कोड का इस्तेमाल करें।',
      'link-email': 'अपने FellowEra खाते में सत्यापित ईमेल पता जोड़ने या बदलने के लिए इस कोड का इस्तेमाल करें।',
    },
  },
  id: {
    subject: 'Kode verifikasi FellowEra',
    instructions: 'Kode ini kedaluwarsa dalam {minutes} menit. Masukkan kode ini hanya di situs resmi FellowEra (fellowera.com). Jangan teruskan atau bagikan kode ini.',
    unexpected: 'Jika Anda tidak meminta kode ini, Anda dapat mengabaikan email ini.',
    referenceLabel: 'Nomor referensi:',
    operations: {
      'sign-in': 'Gunakan kode ini untuk masuk ke FellowEra.',
      'register-password': 'Gunakan kode ini untuk memverifikasi alamat email dan menyelesaikan pengaturan akun serta kata sandi FellowEra Anda.',
      'reset-password': 'Gunakan kode ini untuk mengatur ulang kata sandi FellowEra Anda.',
      'link-email': 'Gunakan kode ini untuk menambahkan atau mengubah alamat email terverifikasi di akun FellowEra Anda.',
    },
  },
  ru: {
    subject: 'Код подтверждения FellowEra',
    instructions: 'Срок действия кода истекает через {minutes} минут. Вводите его только на официальном сайте FellowEra (fellowera.com). Не пересылайте этот код и никому его не сообщайте.',
    unexpected: 'Если вы не запрашивали код, можете спокойно проигнорировать это письмо.',
    referenceLabel: 'Номер для справки:',
    operations: {
      'sign-in': 'Используйте этот код для входа в FellowEra.',
      'register-password': 'С помощью этого кода подтвердите адрес электронной почты и завершите настройку аккаунта FellowEra и пароля.',
      'reset-password': 'Используйте этот код, чтобы сбросить пароль от аккаунта FellowEra.',
      'link-email': 'Используйте этот код, чтобы добавить или изменить подтверждённый адрес электронной почты в аккаунте FellowEra.',
    },
  },
  th: {
    subject: 'รหัสยืนยัน FellowEra',
    instructions: 'รหัสนี้จะหมดอายุในอีก {minutes} นาที โปรดกรอกรหัสเฉพาะบนเว็บไซต์ทางการของ FellowEra (fellowera.com) เท่านั้น อย่าส่งต่อหรือแชร์รหัสนี้',
    unexpected: 'หากคุณไม่ได้ขอรหัสนี้ คุณสามารถละเว้นอีเมลฉบับนี้ได้',
    referenceLabel: 'หมายเลขอ้างอิง:',
    operations: {
      'sign-in': 'ใช้รหัสนี้เพื่อเข้าสู่ระบบ FellowEra',
      'register-password': 'ใช้รหัสนี้เพื่อยืนยันอีเมลและตั้งค่าบัญชี FellowEra และรหัสผ่านให้เสร็จสมบูรณ์',
      'reset-password': 'ใช้รหัสนี้เพื่อตั้งรหัสผ่าน FellowEra ใหม่',
      'link-email': 'ใช้รหัสนี้เพื่อเพิ่มหรือเปลี่ยนอีเมลที่ยืนยันแล้วในบัญชี FellowEra ของคุณ',
    },
  },
  tr: {
    subject: 'FellowEra doğrulama kodu',
    instructions: 'Bu kodun geçerliliği {minutes} dakika sonra sona erer. Kodu yalnızca FellowEra’nın resmî sitesinde (fellowera.com) girin. Bu kodu başkasına iletmeyin veya kimseyle paylaşmayın.',
    unexpected: 'Bu kodu siz istemediyseniz e-postayı güvenle yok sayabilirsiniz.',
    referenceLabel: 'Referans numarası:',
    operations: {
      'sign-in': 'FellowEra’da oturum açmak için bu kodu kullanın.',
      'register-password': 'E-posta adresinizi doğrulamak ve FellowEra hesabınızın ve parolanızın kurulumunu tamamlamak için bu kodu kullanın.',
      'reset-password': 'FellowEra parolanızı sıfırlamak için bu kodu kullanın.',
      'link-email': 'FellowEra hesabınıza doğrulanmış bir e-posta adresi eklemek veya mevcut adresi değiştirmek için bu kodu kullanın.',
    },
  },
  nl: {
    subject: 'Verificatiecode voor FellowEra',
    instructions: 'Deze code verloopt na {minutes} minuten. Voer hem alleen in op de officiële website van FellowEra (fellowera.com). Stuur deze code niet door en deel hem met niemand.',
    unexpected: 'Hebt u deze code niet aangevraagd? Dan kunt u deze e-mail gerust negeren.',
    referenceLabel: 'Referentienummer:',
    operations: {
      'sign-in': 'Gebruik deze code om in te loggen bij FellowEra.',
      'register-password': 'Gebruik deze code om uw e-mailadres te bevestigen en de instellingen voor uw FellowEra-account en wachtwoord af te ronden.',
      'reset-password': 'Gebruik deze code om uw FellowEra-wachtwoord opnieuw in te stellen.',
      'link-email': 'Gebruik deze code om het geverifieerde e-mailadres van uw FellowEra-account toe te voegen of te wijzigen.',
    },
  },
  pl: {
    subject: 'Kod weryfikacyjny FellowEra',
    instructions: 'Kod wygaśnie za {minutes} minut. Wpisz go tylko w oficjalnej witrynie FellowEra (fellowera.com). Nie przekazuj ani nie udostępniaj tego kodu.',
    unexpected: 'Jeśli prośba o ten kod nie pochodzi od Ciebie, możesz zignorować tę wiadomość.',
    referenceLabel: 'Numer referencyjny:',
    operations: {
      'sign-in': 'Użyj tego kodu, aby zalogować się do FellowEra.',
      'register-password': 'Użyj tego kodu, aby potwierdzić adres e-mail i dokończyć konfigurację konta oraz hasła FellowEra.',
      'reset-password': 'Użyj tego kodu, aby zresetować hasło do FellowEra.',
      'link-email': 'Użyj tego kodu, aby dodać lub zmienić zweryfikowany adres e-mail na koncie FellowEra.',
    },
  },
  uk: {
    subject: 'Код підтвердження FellowEra',
    instructions: 'Термін дії коду спливає через {minutes} хвилин. Вводьте його лише на офіційному сайті FellowEra (fellowera.com). Не пересилайте цей код і нікому його не повідомляйте.',
    unexpected: 'Якщо ви не запитували цей код, можете не зважати на цей лист.',
    referenceLabel: 'Номер для довідки:',
    operations: {
      'sign-in': 'Скористайтеся цим кодом, щоб увійти до FellowEra.',
      'register-password': 'За допомогою цього коду підтвердьте адресу електронної пошти й завершіть налаштування облікового запису та пароля FellowEra.',
      'reset-password': 'Скористайтеся цим кодом, щоб скинути пароль у FellowEra.',
      'link-email': 'Скористайтеся цим кодом, щоб додати або змінити підтверджену адресу електронної пошти в обліковому записі FellowEra.',
    },
  },
  bn: {
    subject: 'FellowEra যাচাইকরণ কোড',
    instructions: 'এই কোডের মেয়াদ {minutes} মিনিট পরে শেষ হবে। শুধু FellowEra-এর অফিসিয়াল ওয়েবসাইটে (fellowera.com) কোডটি লিখুন। এই কোডটি কাউকে পাঠাবেন না বা শেয়ার করবেন না।',
    unexpected: 'আপনি কোডটি না চাইলে এই ইমেইলটি উপেক্ষা করতে পারেন।',
    referenceLabel: 'রেফারেন্স নম্বর:',
    operations: {
      'sign-in': 'FellowEra-তে সাইন ইন করতে এই কোডটি ব্যবহার করুন।',
      'register-password': 'আপনার ইমেইল ঠিকানা যাচাই করতে এবং FellowEra অ্যাকাউন্ট ও পাসওয়ার্ড সেট করা শেষ করতে এই কোডটি ব্যবহার করুন।',
      'reset-password': 'আপনার FellowEra পাসওয়ার্ড রিসেট করতে এই কোডটি ব্যবহার করুন।',
      'link-email': 'আপনার FellowEra অ্যাকাউন্টে যাচাইকৃত ইমেইল ঠিকানা যোগ বা পরিবর্তন করতে এই কোডটি ব্যবহার করুন।',
    },
  },
  fa: {
    subject: 'کد تأیید FellowEra',
    instructions: 'این کد تا {minutes} دقیقه اعتبار دارد. آن را فقط در وب‌سایت رسمی FellowEra (fellowera.com) وارد کنید. این کد را برای کسی نفرستید و آن را به اشتراک نگذارید.',
    unexpected: 'اگر این کد را درخواست نکرده‌اید، می‌توانید این ایمیل را نادیده بگیرید.',
    referenceLabel: 'شمارهٔ ارجاع:',
    operations: {
      'sign-in': 'برای ورود به FellowEra از این کد استفاده کنید.',
      'register-password': 'با این کد نشانی ایمیلتان را تأیید کنید و راه‌اندازی حساب FellowEra و گذرواژه‌تان را به پایان برسانید.',
      'reset-password': 'برای بازنشانی گذرواژهٔ FellowEra از این کد استفاده کنید.',
      'link-email': 'برای افزودن یا تغییر نشانی ایمیل تأییدشدهٔ حساب FellowEra از این کد استفاده کنید.',
    },
  },
  ur: {
    subject: 'FellowEra کا تصدیقی کوڈ',
    instructions: 'یہ کوڈ {minutes} منٹ بعد ختم ہو جائے گا۔ اسے صرف FellowEra کی سرکاری ویب سائٹ (fellowera.com) پر درج کریں۔ یہ کوڈ کسی کو آگے نہ بھیجیں اور نہ بتائیں۔',
    unexpected: 'اگر آپ نے اس کوڈ کی درخواست نہیں کی تو آپ اس ای میل کو نظر انداز کر سکتے ہیں۔',
    referenceLabel: 'حوالہ نمبر:',
    operations: {
      'sign-in': 'FellowEra میں سائن اِن کرنے کے لیے یہ کوڈ استعمال کریں۔',
      'register-password': 'اپنے ای میل پتے کی تصدیق کرنے اور FellowEra اکاؤنٹ اور پاس ورڈ کی ترتیب مکمل کرنے کے لیے یہ کوڈ استعمال کریں۔',
      'reset-password': 'اپنا FellowEra پاس ورڈ دوبارہ مقرر کرنے کے لیے یہ کوڈ استعمال کریں۔',
      'link-email': 'اپنے FellowEra اکاؤنٹ میں تصدیق شدہ ای میل پتہ شامل کرنے یا بدلنے کے لیے یہ کوڈ استعمال کریں۔',
    },
  },
  he: {
    subject: 'קוד אימות של FellowEra',
    instructions: 'תוקף הקוד יפוג בעוד {minutes} דקות. יש להזין אותו רק באתר הרשמי של FellowEra (fellowera.com). אין להעביר את הקוד או לשתף אותו עם אחרים.',
    unexpected: 'אם לא ביקשת את הקוד, אפשר להתעלם מהמייל הזה.',
    referenceLabel: 'מספר אסמכתה:',
    operations: {
      'sign-in': 'הקוד הזה מיועד לכניסה לחשבון ב־FellowEra.',
      'register-password': 'אפשר להשתמש בקוד הזה כדי לאמת את כתובת המייל ולהשלים את הגדרת חשבון FellowEra והסיסמה.',
      'reset-password': 'הקוד הזה מיועד לאיפוס הסיסמה שלך ב־FellowEra.',
      'link-email': 'הקוד הזה מיועד להוספה או לשינוי של כתובת המייל המאומתת בחשבון FellowEra שלך.',
    },
  },
  sw: {
    subject: 'Msimbo wa uthibitishaji wa FellowEra',
    instructions: 'Msimbo huu utakwisha muda wake baada ya dakika {minutes}. Uweke kwenye tovuti rasmi ya FellowEra (fellowera.com) pekee. Usitume wala kushiriki msimbo huu na mtu mwingine.',
    unexpected: 'Ikiwa hukuomba msimbo huu, unaweza kupuuza barua pepe hii.',
    referenceLabel: 'Nambari ya kumbukumbu:',
    operations: {
      'sign-in': 'Tumia msimbo huu kuingia kwenye FellowEra.',
      'register-password': 'Tumia msimbo huu kuthibitisha anwani yako ya barua pepe na kukamilisha kusanidi akaunti na nenosiri lako la FellowEra.',
      'reset-password': 'Tumia msimbo huu kuweka upya nenosiri lako la FellowEra.',
      'link-email': 'Tumia msimbo huu kuongeza au kubadilisha anwani ya barua pepe iliyothibitishwa kwenye akaunti yako ya FellowEra.',
    },
  },
  ta: {
    subject: 'FellowEra சரிபார்ப்புக் குறியீடு',
    instructions: 'இந்தக் குறியீடு {minutes} நிமிடங்களுக்குப் பிறகு காலாவதியாகும். FellowEra-வின் அதிகாரப்பூர்வ இணையதளத்தில் (fellowera.com) மட்டுமே இதை உள்ளிடுங்கள். இந்தக் குறியீட்டை எவருக்கும் அனுப்பவோ பகிரவோ வேண்டாம்.',
    unexpected: 'இந்தக் குறியீட்டை நீங்கள் கோரவில்லை என்றால், இந்த மின்னஞ்சலைப் புறக்கணிக்கலாம்.',
    referenceLabel: 'குறிப்பு எண்:',
    operations: {
      'sign-in': 'FellowEra-வில் உள்நுழைய இந்தக் குறியீட்டைப் பயன்படுத்துங்கள்.',
      'register-password': 'உங்கள் மின்னஞ்சல் முகவரியைச் சரிபார்த்து, FellowEra கணக்கு மற்றும் கடவுச்சொல் அமைப்பை முடிக்க இந்தக் குறியீட்டைப் பயன்படுத்துங்கள்.',
      'reset-password': 'உங்கள் FellowEra கடவுச்சொல்லை மீட்டமைக்க இந்தக் குறியீட்டைப் பயன்படுத்துங்கள்.',
      'link-email': 'உங்கள் FellowEra கணக்கில் சரிபார்க்கப்பட்ட மின்னஞ்சல் முகவரியைச் சேர்க்கவோ மாற்றவோ இந்தக் குறியீட்டைப் பயன்படுத்துங்கள்.',
    },
  },
};

export function accountVerificationCopy(locale, code, purpose, reference) {
  const requested = webLocale(locale);
  const { id, tag, dir } = Object.hasOwn(copy, requested.id) ? requested : webLocale('en');
  const { subject, instructions, unexpected, referenceLabel, operations } = copy[id];
  const minutes = new Intl.NumberFormat(tag).format(accountEmailLifetimeSeconds / 60);
  const operation = typeof purpose === 'string' && Object.hasOwn(operations, purpose) ? operations[purpose] : '';
  const trackingNumber = typeof reference === 'string' && /^[a-f0-9]{12}$/u.test(reference) ? reference : '';
  return {
    locale: id, lang: tag, dir, subject, operation, code,
    instructions: instructions.replace('{minutes}', minutes), unexpected, referenceLabel, reference: trackingNumber,
  };
}

export function accountVerificationMessage(locale, code, purpose, reference) {
  const { subject, operation, instructions, unexpected, referenceLabel, reference: trackingNumber } =
    accountVerificationCopy(locale, code, purpose, reference);
  const trackingLine = trackingNumber ? referenceLabel + ' ' + trackingNumber : '';
  return { subject, text: [String(code), operation, instructions, unexpected, trackingLine].filter(Boolean).join('\n\n') };
}
