import { clearSiteRuntimeCaches } from './site-recovery-cache.js';

const copyByLocale = {
  "en": {
    "title": "Site recovery",
    "intro": "If FellowEra doesn’t load, clear its cached app files.",
    "preserved": "Your saved projects, local drafts and sign-in data stay in place.",
    "offline": "You’ll need an internet connection to prepare the LaTeX compiler again.",
    "clear": "Clear site cache",
    "progress": "Clearing site cache…",
    "success": "Cache cleanup complete.",
    "failure": "Couldn’t finish clearing the cache. Try again.",
    "retry": "Try again",
    "home": "Return to homepage",
    "latex": "Return to the LaTeX workbench",
    "pilot": "Return to the private LaTeX pilot"
  },
  "zh": {
    "title": "恢复站点",
    "intro": "如果 FellowEra 无法打开，可以在这里清除已缓存的应用文件。",
    "preserved": "已保存的项目、本机草稿和登录数据都会保留。",
    "offline": "清除后需要联网重新准备 LaTeX 编译器。",
    "clear": "清除站点缓存",
    "progress": "正在清除站点缓存…",
    "success": "缓存清理完成。",
    "failure": "缓存清理未完成。请重试。",
    "retry": "重试",
    "home": "返回首页",
    "latex": "返回 LaTeX 工作台",
    "pilot": "返回私有 LaTeX 试点"
  },
  "zh-hant": {
    "title": "網站復原",
    "intro": "如果 FellowEra 無法載入，可在這裡清除應用程式的快取檔案。",
    "preserved": "已儲存的專案、本機草稿和登入資料會保留。",
    "offline": "清除後須連線，才能重新準備 LaTeX 編譯器。",
    "clear": "清除網站快取",
    "progress": "正在清除網站快取…",
    "success": "快取清除完成。",
    "failure": "無法完成快取清除。請再試一次。",
    "retry": "再試一次",
    "home": "返回首頁",
    "latex": "返回 LaTeX 工作台",
    "pilot": "返回私人 LaTeX 試用版"
  },
  "fr": {
    "title": "Récupération du site",
    "intro": "Si FellowEra ne se charge pas, effacez les fichiers de l’application en cache.",
    "preserved": "Vos projets enregistrés, brouillons locaux et données de connexion sont conservés.",
    "offline": "Il faudra une connexion Internet pour préparer à nouveau le compilateur LaTeX.",
    "clear": "Vider le cache du site",
    "progress": "Vidage du cache du site…",
    "success": "Le nettoyage du cache est terminé.",
    "failure": "Le nettoyage du cache n’a pas abouti. Réessayez.",
    "retry": "Réessayer",
    "home": "Retour à l’accueil",
    "latex": "Retour à l’atelier LaTeX",
    "pilot": "Retour au pilote LaTeX privé"
  },
  "es-es": {
    "title": "Recuperación del sitio",
    "intro": "Si FellowEra no carga, borra los archivos de la aplicación guardados en caché.",
    "preserved": "Tus proyectos guardados, borradores locales y datos de inicio de sesión se conservan.",
    "offline": "Necesitarás conexión a Internet para preparar de nuevo el compilador de LaTeX.",
    "clear": "Borrar la caché del sitio",
    "progress": "Borrando la caché del sitio…",
    "success": "Se ha limpiado la caché.",
    "failure": "No se pudo limpiar la caché por completo. Vuelve a intentarlo.",
    "retry": "Volver a intentar",
    "home": "Volver a la página de inicio",
    "latex": "Volver al espacio de trabajo LaTeX",
    "pilot": "Volver al piloto privado de LaTeX"
  },
  "es-ar": {
    "title": "Recuperación del sitio",
    "intro": "Si FellowEra no carga, borrá los archivos de la aplicación guardados en caché.",
    "preserved": "Tus proyectos guardados, borradores locales y datos de inicio de sesión se conservan.",
    "offline": "Vas a necesitar conexión a internet para volver a preparar el compilador de LaTeX.",
    "clear": "Borrar la caché del sitio",
    "progress": "Borrando la caché del sitio…",
    "success": "Se limpió la caché.",
    "failure": "No se pudo limpiar toda la caché. Volvé a intentarlo.",
    "retry": "Volver a intentar",
    "home": "Volver a la página de inicio",
    "latex": "Volver al espacio de trabajo LaTeX",
    "pilot": "Volver al piloto privado de LaTeX"
  },
  "pt-pt": {
    "title": "Recuperação do site",
    "intro": "Se o FellowEra não carregar, limpe os ficheiros da aplicação em cache.",
    "preserved": "Os projetos guardados, os rascunhos locais e os dados de início de sessão são mantidos.",
    "offline": "Vai precisar de uma ligação à Internet para preparar novamente o compilador LaTeX.",
    "clear": "Limpar a cache do site",
    "progress": "A limpar a cache do site…",
    "success": "A limpeza da cache foi concluída.",
    "failure": "Não foi possível concluir a limpeza da cache. Tente novamente.",
    "retry": "Tentar novamente",
    "home": "Voltar à página inicial",
    "latex": "Voltar ao espaço de trabalho LaTeX",
    "pilot": "Voltar ao piloto privado de LaTeX"
  },
  "pt-br": {
    "title": "Recuperação do site",
    "intro": "Se o FellowEra não carregar, limpe os arquivos do aplicativo em cache.",
    "preserved": "Seus projetos salvos, rascunhos locais e dados de login são mantidos.",
    "offline": "Você precisará de conexão com a internet para preparar o compilador LaTeX novamente.",
    "clear": "Limpar o cache do site",
    "progress": "Limpando o cache do site…",
    "success": "A limpeza do cache foi concluída.",
    "failure": "Não foi possível concluir a limpeza do cache. Tente novamente.",
    "retry": "Tentar novamente",
    "home": "Voltar à página inicial",
    "latex": "Voltar ao espaço de trabalho LaTeX",
    "pilot": "Voltar ao piloto privado do LaTeX"
  },
  "vi": {
    "title": "Khôi phục trang web",
    "intro": "Nếu FellowEra không tải được, hãy xóa các tệp ứng dụng đã lưu trong bộ nhớ đệm.",
    "preserved": "Dự án đã lưu, bản nháp cục bộ và dữ liệu đăng nhập vẫn được giữ lại.",
    "offline": "Bạn cần kết nối Internet để chuẩn bị lại trình biên dịch LaTeX.",
    "clear": "Xóa bộ nhớ đệm của trang web",
    "progress": "Đang xóa bộ nhớ đệm…",
    "success": "Đã hoàn tất việc xóa bộ nhớ đệm.",
    "failure": "Không thể xóa hết bộ nhớ đệm. Hãy thử lại.",
    "retry": "Thử lại",
    "home": "Về trang chủ",
    "latex": "Về không gian làm việc LaTeX",
    "pilot": "Về bản thử nghiệm LaTeX riêng tư"
  },
  "fil-ph": {
    "title": "Pagbawi ng site",
    "intro": "Kung hindi mag-load ang FellowEra, burahin ang mga naka-cache na file ng app.",
    "preserved": "Mananatili ang mga naka-save na proyekto, lokal na draft, at data sa pag-sign in.",
    "offline": "Kailangan ng internet para maihanda ulit ang LaTeX compiler.",
    "clear": "Burahin ang cache ng site",
    "progress": "Binubura ang cache ng site…",
    "success": "Tapos na ang paglilinis ng cache.",
    "failure": "Hindi nakumpleto ang pagbura sa cache. Subukan muli.",
    "retry": "Subukan muli",
    "home": "Bumalik sa home page",
    "latex": "Bumalik sa LaTeX workspace",
    "pilot": "Bumalik sa pribadong LaTeX pilot"
  },
  "ms-my": {
    "title": "Pemulihan laman",
    "intro": "Jika FellowEra tidak dapat dimuatkan, kosongkan fail aplikasi dalam cache.",
    "preserved": "Projek yang disimpan, draf setempat dan data log masuk dikekalkan.",
    "offline": "Sambungan Internet diperlukan untuk menyediakan semula pengkompil LaTeX.",
    "clear": "Kosongkan cache laman",
    "progress": "Sedang mengosongkan cache laman…",
    "success": "Cache selesai dibersihkan.",
    "failure": "Pembersihan cache tidak dapat diselesaikan. Cuba lagi.",
    "retry": "Cuba lagi",
    "home": "Kembali ke laman utama",
    "latex": "Kembali ke ruang kerja LaTeX",
    "pilot": "Kembali ke rintis LaTeX persendirian"
  },
  "ar": {
    "title": "استعادة الموقع",
    "intro": "إذا تعذّر تحميل FellowEra، امسح ملفات التطبيق المخزّنة مؤقتًا.",
    "preserved": "تبقى مشاريعك المحفوظة ومسوداتك المحلية وبيانات تسجيل الدخول كما هي.",
    "offline": "ستحتاج إلى اتصال بالإنترنت لتجهيز مترجم LaTeX من جديد.",
    "clear": "مسح ذاكرة التخزين المؤقت للموقع",
    "progress": "جارٍ مسح ذاكرة التخزين المؤقت للموقع…",
    "success": "اكتمل مسح ذاكرة التخزين المؤقت.",
    "failure": "تعذّر إكمال مسح ذاكرة التخزين المؤقت. حاول مرة أخرى.",
    "retry": "حاول مرة أخرى",
    "home": "العودة إلى الصفحة الرئيسية",
    "latex": "العودة إلى مساحة عمل LaTeX",
    "pilot": "العودة إلى النسخة التجريبية الخاصة من LaTeX"
  },
  "de": {
    "title": "Website wiederherstellen",
    "intro": "Wenn FellowEra nicht lädt, löschen Sie die zwischengespeicherten Anwendungsdateien.",
    "preserved": "Gespeicherte Projekte, lokale Entwürfe und Anmeldedaten bleiben erhalten.",
    "offline": "Um den LaTeX-Compiler erneut vorzubereiten, benötigen Sie eine Internetverbindung.",
    "clear": "Website-Cache leeren",
    "progress": "Website-Cache wird geleert…",
    "success": "Die Cache-Bereinigung ist abgeschlossen.",
    "failure": "Die Cache-Bereinigung konnte nicht abgeschlossen werden. Versuchen Sie es erneut.",
    "retry": "Erneut versuchen",
    "home": "Zurück zur Startseite",
    "latex": "Zurück zum LaTeX-Arbeitsbereich",
    "pilot": "Zurück zur privaten LaTeX-Pilotversion"
  },
  "it": {
    "title": "Ripristino del sito",
    "intro": "Se FellowEra non si carica, svuota la cache dei file dell’app.",
    "preserved": "I progetti salvati, le bozze locali e i dati di accesso vengono conservati.",
    "offline": "Serve una connessione Internet per preparare di nuovo il compilatore LaTeX.",
    "clear": "Svuota la cache del sito",
    "progress": "Svuotamento della cache del sito…",
    "success": "Pulizia della cache completata.",
    "failure": "Non è stato possibile completare la pulizia della cache. Riprova.",
    "retry": "Riprova",
    "home": "Torna alla pagina iniziale",
    "latex": "Torna all’area di lavoro LaTeX",
    "pilot": "Torna alla versione pilota privata di LaTeX"
  },
  "ja": {
    "title": "サイトの復旧",
    "intro": "FellowEra が読み込めない場合は、キャッシュされたアプリファイルをここで消去できます。",
    "preserved": "保存済みのプロジェクト、ローカルの下書き、ログイン情報は保持されます。",
    "offline": "LaTeX コンパイラを再度準備するにはインターネット接続が必要です。",
    "clear": "サイトのキャッシュを消去",
    "progress": "サイトのキャッシュを消去しています…",
    "success": "キャッシュの消去が完了しました。",
    "failure": "キャッシュの消去を完了できませんでした。もう一度お試しください。",
    "retry": "再試行",
    "home": "ホームに戻る",
    "latex": "LaTeX ワークスペースに戻る",
    "pilot": "非公開の LaTeX 試験版に戻る"
  },
  "ko": {
    "title": "사이트 복구",
    "intro": "FellowEra가 로드되지 않으면 캐시된 앱 파일을 지우세요.",
    "preserved": "저장한 프로젝트, 로컬 초안, 로그인 정보는 그대로 유지됩니다.",
    "offline": "LaTeX 컴파일러를 다시 준비하려면 인터넷에 연결해야 합니다.",
    "clear": "사이트 캐시 지우기",
    "progress": "사이트 캐시를 지우는 중…",
    "success": "캐시 정리가 완료되었습니다.",
    "failure": "캐시 정리를 완료하지 못했습니다. 다시 시도해 주세요.",
    "retry": "다시 시도",
    "home": "홈으로 돌아가기",
    "latex": "LaTeX 작업 공간으로 돌아가기",
    "pilot": "비공개 LaTeX 시범 버전으로 돌아가기"
  },
  "hi": {
    "title": "साइट की बहाली",
    "intro": "अगर FellowEra लोड नहीं होता, तो ऐप की कैश में रखी फ़ाइलें हटाएँ।",
    "preserved": "सेव किए गए प्रोजेक्ट, स्थानीय ड्राफ़्ट और साइन-इन डेटा बने रहेंगे।",
    "offline": "LaTeX कंपाइलर को फिर से तैयार करने के लिए इंटरनेट कनेक्शन चाहिए।",
    "clear": "साइट कैश साफ़ करें",
    "progress": "साइट कैश साफ़ हो रहा है…",
    "success": "कैश की सफ़ाई पूरी हुई।",
    "failure": "कैश की सफ़ाई पूरी नहीं हो सकी। फिर कोशिश करें।",
    "retry": "फिर कोशिश करें",
    "home": "होमपेज पर लौटें",
    "latex": "LaTeX कार्यक्षेत्र पर लौटें",
    "pilot": "निजी LaTeX पायलट पर लौटें"
  },
  "id": {
    "title": "Pemulihan situs",
    "intro": "Jika FellowEra gagal dimuat, hapus berkas aplikasi yang tersimpan di cache.",
    "preserved": "Proyek tersimpan, draf lokal, dan data untuk masuk tetap tersedia.",
    "offline": "Sambungkan ke internet untuk menyiapkan ulang kompiler LaTeX.",
    "clear": "Hapus cache situs",
    "progress": "Menghapus cache situs…",
    "success": "Pembersihan cache selesai.",
    "failure": "Pembersihan cache tidak selesai. Coba lagi.",
    "retry": "Coba lagi",
    "home": "Kembali ke beranda",
    "latex": "Kembali ke ruang kerja LaTeX",
    "pilot": "Kembali ke uji coba LaTeX privat"
  },
  "ru": {
    "title": "Восстановление сайта",
    "intro": "Если FellowEra не загружается, очистите кеш файлов приложения.",
    "preserved": "Сохранённые проекты, локальные черновики и данные входа сохранятся.",
    "offline": "Чтобы заново подготовить компилятор LaTeX, понадобится интернет.",
    "clear": "Очистить кеш сайта",
    "progress": "Очистка кеша сайта…",
    "success": "Очистка кеша завершена.",
    "failure": "Не удалось завершить очистку кеша. Попробуйте ещё раз.",
    "retry": "Попробовать ещё раз",
    "home": "На главную",
    "latex": "В рабочую область LaTeX",
    "pilot": "В закрытую пилотную версию LaTeX"
  },
  "th": {
    "title": "กู้คืนเว็บไซต์",
    "intro": "หาก FellowEra โหลดไม่สำเร็จ ให้ล้างไฟล์แอปที่เก็บไว้ในแคช",
    "preserved": "โปรเจกต์ที่บันทึกไว้ ฉบับร่างในเครื่อง และข้อมูลการเข้าสู่ระบบจะยังอยู่",
    "offline": "ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อตั้งค่าคอมไพเลอร์ LaTeX อีกครั้ง",
    "clear": "ล้างแคชของเว็บไซต์",
    "progress": "กำลังล้างแคชของเว็บไซต์…",
    "success": "ล้างแคชเสร็จแล้ว",
    "failure": "ล้างแคชไม่สำเร็จ โปรดลองอีกครั้ง",
    "retry": "ลองอีกครั้ง",
    "home": "กลับหน้าแรก",
    "latex": "กลับไปยังพื้นที่ทำงาน LaTeX",
    "pilot": "กลับไปยัง LaTeX รุ่นทดลองแบบส่วนตัว"
  },
  "tr": {
    "title": "Siteyi kurtarma",
    "intro": "FellowEra yüklenmiyorsa önbelleğe alınan uygulama dosyalarını temizleyin.",
    "preserved": "Kayıtlı projeleriniz, yerel taslaklarınız ve oturum verileriniz korunur.",
    "offline": "LaTeX derleyicisini yeniden hazırlamak için internet bağlantısı gerekir.",
    "clear": "Site önbelleğini temizle",
    "progress": "Site önbelleği temizleniyor…",
    "success": "Önbellek temizliği tamamlandı.",
    "failure": "Önbellek temizliği tamamlanamadı. Tekrar deneyin.",
    "retry": "Tekrar dene",
    "home": "Ana sayfaya dön",
    "latex": "LaTeX çalışma alanına dön",
    "pilot": "Özel LaTeX pilotuna dön"
  },
  "nl": {
    "title": "Websiteherstel",
    "intro": "Als FellowEra niet laadt, wist u hier de appbestanden uit de cache.",
    "preserved": "Opgeslagen projecten, lokale concepten en aanmeldgegevens blijven bewaard.",
    "offline": "U hebt internet nodig om de LaTeX-compiler opnieuw voor te bereiden.",
    "clear": "Websitecache wissen",
    "progress": "Websitecache wordt gewist…",
    "success": "Het wissen van de cache is voltooid.",
    "failure": "Het wissen van de cache is niet voltooid. Probeer het opnieuw.",
    "retry": "Opnieuw proberen",
    "home": "Terug naar de startpagina",
    "latex": "Terug naar de LaTeX-werkruimte",
    "pilot": "Terug naar de besloten LaTeX-pilot"
  },
  "pl": {
    "title": "Odzyskiwanie witryny",
    "intro": "Jeśli FellowEra się nie ładuje, wyczyść zapisane w pamięci podręcznej pliki aplikacji.",
    "preserved": "Zapisane projekty, lokalne wersje robocze i dane logowania pozostają dostępne.",
    "offline": "Ponowne przygotowanie kompilatora LaTeX wymaga połączenia z internetem.",
    "clear": "Wyczyść pamięć podręczną witryny",
    "progress": "Czyszczenie pamięci podręcznej…",
    "success": "Czyszczenie pamięci podręcznej zostało zakończone.",
    "failure": "Nie udało się zakończyć czyszczenia pamięci podręcznej. Spróbuj ponownie.",
    "retry": "Spróbuj ponownie",
    "home": "Wróć do strony głównej",
    "latex": "Wróć do obszaru roboczego LaTeX",
    "pilot": "Wróć do prywatnego pilotażu LaTeX"
  },
  "uk": {
    "title": "Відновлення сайту",
    "intro": "Якщо FellowEra не завантажується, очистьте кешовані файли застосунку.",
    "preserved": "Збережені проєкти, локальні чернетки й дані входу залишаться.",
    "offline": "Щоб знову підготувати компілятор LaTeX, потрібне підключення до інтернету.",
    "clear": "Очистити кеш сайту",
    "progress": "Очищення кешу сайту…",
    "success": "Очищення кешу завершено.",
    "failure": "Не вдалося завершити очищення кешу. Спробуйте ще раз.",
    "retry": "Спробувати ще раз",
    "home": "На головну",
    "latex": "До робочого простору LaTeX",
    "pilot": "До закритої пілотної версії LaTeX"
  },
  "bn": {
    "title": "সাইট পুনরুদ্ধার",
    "intro": "FellowEra লোড না হলে অ্যাপের ক্যাশে রাখা ফাইলগুলো মুছুন।",
    "preserved": "সংরক্ষিত প্রকল্প, স্থানীয় খসড়া ও সাইন-ইনের তথ্য অক্ষত থাকবে।",
    "offline": "LaTeX কম্পাইলার আবার প্রস্তুত করতে ইন্টারনেট সংযোগ লাগবে।",
    "clear": "সাইটের ক্যাশ মুছুন",
    "progress": "সাইটের ক্যাশ মোছা হচ্ছে…",
    "success": "ক্যাশ পরিষ্কার করা হয়েছে।",
    "failure": "ক্যাশ পরিষ্কার করা শেষ হয়নি। আবার চেষ্টা করুন।",
    "retry": "আবার চেষ্টা করুন",
    "home": "হোমপেজে ফিরুন",
    "latex": "LaTeX কর্মক্ষেত্রে ফিরুন",
    "pilot": "ব্যক্তিগত LaTeX পরীক্ষামূলক সংস্করণে ফিরুন"
  },
  "fa": {
    "title": "بازیابی سایت",
    "intro": "اگر FellowEra بارگیری نمی‌شود، فایل‌های برنامه را از حافظهٔ نهان پاک کنید.",
    "preserved": "پروژه‌های ذخیره‌شده، پیش‌نویس‌های محلی و داده‌های ورود باقی می‌مانند.",
    "offline": "برای آماده‌سازی دوبارهٔ کامپایلر LaTeX به اتصال اینترنت نیاز دارید.",
    "clear": "پاک‌کردن حافظهٔ نهان سایت",
    "progress": "در حال پاک‌کردن حافظهٔ نهان سایت…",
    "success": "پاک‌سازی حافظهٔ نهان کامل شد.",
    "failure": "پاک‌سازی حافظهٔ نهان کامل نشد. دوباره تلاش کنید.",
    "retry": "دوباره تلاش کنید",
    "home": "بازگشت به صفحهٔ اصلی",
    "latex": "بازگشت به محیط کار LaTeX",
    "pilot": "بازگشت به نسخهٔ آزمایشی خصوصی LaTeX"
  },
  "ur": {
    "title": "سائٹ کی بحالی",
    "intro": "اگر FellowEra لوڈ نہیں ہو رہا تو ایپ کی کیش میں محفوظ فائلیں صاف کریں۔",
    "preserved": "محفوظ منصوبے، مقامی مسودے اور سائن اِن کا ڈیٹا برقرار رہیں گے۔",
    "offline": "LaTeX کمپائلر کو دوبارہ تیار کرنے کے لیے انٹرنیٹ کنکشن چاہیے۔",
    "clear": "سائٹ کی کیش صاف کریں",
    "progress": "سائٹ کی کیش صاف کی جا رہی ہے…",
    "success": "کیش کی صفائی مکمل ہو گئی۔",
    "failure": "کیش کی صفائی مکمل نہیں ہو سکی۔ دوبارہ کوشش کریں۔",
    "retry": "دوبارہ کوشش کریں",
    "home": "مرکزی صفحے پر واپس جائیں",
    "latex": "LaTeX ورک اسپیس پر واپس جائیں",
    "pilot": "نجی LaTeX آزمائشی ورژن پر واپس جائیں"
  },
  "he": {
    "title": "שחזור האתר",
    "intro": "אם FellowEra לא נטען, נקו את קובצי היישום מהמטמון.",
    "preserved": "פרויקטים שמורים, טיוטות מקומיות ונתוני ההתחברות יישמרו.",
    "offline": "כדי להכין מחדש את מהדר LaTeX, צריך חיבור לאינטרנט.",
    "clear": "ניקוי מטמון האתר",
    "progress": "מטמון האתר מתנקה…",
    "success": "ניקוי המטמון הושלם.",
    "failure": "לא ניתן היה להשלים את ניקוי המטמון. נסו שוב.",
    "retry": "נסו שוב",
    "home": "חזרה לדף הבית",
    "latex": "חזרה לסביבת העבודה של LaTeX",
    "pilot": "חזרה לפיילוט הפרטי של LaTeX"
  },
  "sw": {
    "title": "Kurejesha tovuti",
    "intro": "Ikiwa FellowEra haipakii, futa faili za programu zilizohifadhiwa kwenye akiba.",
    "preserved": "Miradi iliyohifadhiwa, rasimu za kifaa hiki na data ya kuingia zitaendelea kuwepo.",
    "offline": "Utahitaji intaneti ili kutayarisha tena kikusanyaji cha LaTeX.",
    "clear": "Futa akiba ya tovuti",
    "progress": "Inafuta akiba ya tovuti…",
    "success": "Usafishaji wa akiba umekamilika.",
    "failure": "Usafishaji wa akiba haukukamilika. Jaribu tena.",
    "retry": "Jaribu tena",
    "home": "Rudi kwenye ukurasa wa mwanzo",
    "latex": "Rudi kwenye eneo la kazi la LaTeX",
    "pilot": "Rudi kwenye toleo la majaribio la faragha la LaTeX"
  },
  "ta": {
    "title": "தளத்தை மீட்டெடுத்தல்",
    "intro": "FellowEra ஏற்றப்படவில்லை என்றால், தற்காலிகச் சேமிப்பில் உள்ள செயலிக் கோப்புகளை அழிக்கவும்.",
    "preserved": "சேமித்த திட்டங்கள், சாதனத்தில் உள்ள வரைவுகள் மற்றும் உள்நுழைவுத் தரவு தொடர்ந்து இருக்கும்.",
    "offline": "LaTeX தொகுப்பியை மீண்டும் தயாரிக்க இணைய இணைப்பு தேவை.",
    "clear": "தளத்தின் தற்காலிகச் சேமிப்பை அழிக்கவும்",
    "progress": "தளத்தின் தற்காலிகச் சேமிப்பு அழிக்கப்படுகிறது…",
    "success": "தற்காலிகச் சேமிப்பை அழிக்கும் பணி முடிந்தது.",
    "failure": "தற்காலிகச் சேமிப்பை முழுமையாக அழிக்க முடியவில்லை. மீண்டும் முயலவும்.",
    "retry": "மீண்டும் முயலவும்",
    "home": "முகப்புப் பக்கத்திற்குத் திரும்பவும்",
    "latex": "LaTeX பணியிடத்திற்குத் திரும்பவும்",
    "pilot": "தனிப்பட்ட LaTeX சோதனைப் பதிப்பிற்குத் திரும்பவும்"
  }
};

const languageAliases = new Map([
  ['zh-hans', 'zh'], ['zh-tw', 'zh-hant'], ['zh-hk', 'zh-hant'], ['zh-mo', 'zh-hant'],
  ['es', 'es-es'], ['pt', 'pt-pt'], ['fil', 'fil-ph'], ['tl', 'fil-ph'], ['ms', 'ms-my'],
]);
const languageTags = {
  zh: 'zh-CN', 'zh-hant': 'zh-Hant', 'es-es': 'es-ES', 'es-ar': 'es-AR', 'pt-pt': 'pt-PT',
  'pt-br': 'pt-BR', 'fil-ph': 'fil-PH', 'ms-my': 'ms-MY',
};
const rtl = new Set(['ar', 'fa', 'he', 'ur']);

function selectedLocale(hint) {
  const subtags = hint?.trim().toLowerCase().split('-') ?? [];
  while (subtags.length) {
    const code = subtags.join('-');
    const locale = languageAliases.get(code) ?? code;
    if (Object.hasOwn(copyByLocale, locale)) return locale;
    subtags.pop();
  }
  return 'en';
}

const params = new URLSearchParams(location.search);
const locale = selectedLocale(params.get('lang'));
const copy = copyByLocale[locale];
document.documentElement.lang = languageTags[locale] ?? locale;
document.documentElement.dir = rtl.has(locale) ? 'rtl' : 'ltr';
document.title = copy.title + ' · FellowEra';

const elements = {
  'recovery-title': copy.title,
  'recovery-intro': copy.intro,
  'recovery-preserved': copy.preserved,
  'recovery-offline': copy.offline,
};
for (const [id, text] of Object.entries(elements)) document.getElementById(id).textContent = text;

const action = document.getElementById('clear-site-cache');
const status = document.getElementById('recovery-status');
const returnLink = document.getElementById('recovery-return');
const suffix = '?' + new URLSearchParams({ lang: locale });
const returns = {
  latex: ['./latex/' + suffix, copy.latex],
  pilot: ['./latex-pilot/' + suffix, copy.pilot],
};
const source = params.get('from');
const from = source === 'latex-pilot' ? 'pilot' : source;
const [href, label] = Object.hasOwn(returns, from)
  ? returns[from]
  : [locale === 'en' ? './' : './' + locale + '.html', copy.home];
returnLink.href = href;
returnLink.textContent = label;

let clearing = false;
action.addEventListener('click', async () => {
  if (clearing) return;
  clearing = true;
  action.setAttribute('aria-disabled', 'true');
  status.removeAttribute('data-error');
  status.textContent = copy.progress;
  try {
    await clearSiteRuntimeCaches();
    const restoreFocus = document.activeElement === action;
    status.textContent = copy.success;
    action.hidden = true;
    returnLink.hidden = false;
    if (restoreFocus) returnLink.focus();
  } catch {
    status.setAttribute('data-error', '');
    status.textContent = copy.failure;
    action.textContent = copy.retry;
    action.removeAttribute('aria-disabled');
    clearing = false;
  }
});
action.textContent = copy.clear;
action.disabled = false;
