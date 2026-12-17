function reviewFlow(review, decision, yes, publish, no, revise) {
  return `flowchart TD
  A["${review}"] --> B{"${decision}"}
  B -->|${yes}| C["${publish}"]
  B -->|${no}| D["${revise}"]
  D --> A`;
}

export default {
  zh: {
    heading: '用 Mermaid 绘制审稿流程图',
    steps: [
      '复制这五行代码，在文本编辑器中以 UTF-8 纯文本格式保存为 review.mmd。',
      '进入「绘图工作台」，用「打开本地文件」选择 review.mmd，再点「检查并预览」。',
      '确认预览中有 4 个节点和 4 条连线后，点「插入流程图」。在「导出」中选择 SVG，再点「下载图像」。',
    ],
    example: reviewFlow('审稿', '通过？', '是', '发表', '否', '修改'),
    result: '菱形引出两条路径。通过的稿件直接发表，修改后的稿件重新送审。如果想让流程在「修改」处结束，预览前删掉最后一行即可。',
  },
  en: {
    heading: 'Map a draft review in Mermaid',
    steps: [
      'Copy all five lines into a text editor and save them as a plain UTF-8 text file named review.mmd.',
      'In Diagram Studio, choose “Open drawing file”, select review.mmd and click “Review and preview”.',
      'Check for 4 nodes and 4 connectors, then choose “Insert flowchart”. Under “Export”, select SVG and click “Download figure”.',
    ],
    example: reviewFlow('Review draft', 'Approved?', 'Yes', 'Publish', 'No', 'Revise'),
    result: 'The diamond splits the flow into two paths. Approved drafts go to publication. The last line sends revised drafts back for review. Delete that line before previewing to end the second path at “Revise”.',
  },
  'zh-hant': {
    heading: '用 Mermaid 畫出審稿流程',
    steps: [
      '將這五行程式碼複製到文字編輯器，以 UTF-8 純文字格式儲存為 review.mmd。',
      '進入「繪圖工作區」，按「開啟繪圖檔案」選取 review.mmd，再按「檢查並預覽」。',
      '確認預覽中有 4 個節點和 4 條連線，再按「插入流程圖」。在「匯出」中選擇 SVG，然後按「下載圖稿」。',
    ],
    example: reviewFlow('審稿', '通過？', '是', '刊登', '否', '修改'),
    result: '流程從菱形分成兩條路徑。通過的稿件直接刊登，修改後的稿件則會重新送審。如果希望第二條路徑停在「修改」，請在預覽前刪除最後一行。',
  },
  fr: {
    heading: 'Représenter la relecture d’un article avec Mermaid',
    steps: [
      'Copiez les cinq lignes dans un éditeur de texte et enregistrez le fichier sous le nom review.mmd au format texte brut UTF-8.',
      'Dans « Atelier de dessin », cliquez sur « Ouvrir un fichier de dessin », choisissez review.mmd puis cliquez sur « Vérifier et afficher l’aperçu ».',
      'Vérifiez que l’aperçu compte 4 nœuds et 4 flèches, puis cliquez sur « Insérer l’organigramme ». Dans « Exporter », choisissez SVG puis « Télécharger la figure ».',
    ],
    example: reviewFlow('Relire l’article', 'Validé ?', 'Oui', 'Publier', 'Non', 'Corriger'),
    result: 'Au niveau du losange, l’article validé part en publication. La dernière ligne renvoie l’article corrigé en relecture. Supprimez-la avant de lancer l’aperçu pour que la seconde branche s’arrête à « Corriger ».',
  },
  'es-es': {
    heading: 'Dibuja el proceso de revisión de un artículo con Mermaid',
    steps: [
      'Copia las cinco líneas en un editor de texto y guárdalas como texto sin formato, con codificación UTF-8 y el nombre review.mmd.',
      'En «Estudio de diagramas», pulsa «Abrir archivo de dibujo», elige review.mmd y pulsa «Revisar y previsualizar».',
      'Comprueba que haya 4 nodos y 4 flechas. Pulsa «Insertar diagrama de flujo». En «Exportar», elige SVG y pulsa «Descargar figura».',
    ],
    example: reviewFlow('Revisar artículo', '¿Aprobado?', 'Sí', 'Publicar', 'No', 'Corregir'),
    result: 'Del rombo salen dos ramas. El artículo aprobado pasa a publicación. La última línea devuelve el artículo corregido a revisión. Bórrala antes de la vista previa para que esa rama termine en «Corregir».',
  },
  'es-ar': {
    heading: 'Armá un diagrama de revisión de un artículo con Mermaid',
    steps: [
      'Copiá las cinco líneas en un editor de texto y guardalas como texto plano en UTF-8 con el nombre review.mmd.',
      'En «Estudio de diagramas», hacé clic en «Abrir archivo de dibujo», elegí review.mmd y seleccioná «Revisar y previsualizar».',
      'Verificá que haya 4 nodos y 4 flechas. Hacé clic en «Insertar diagrama de flujo». En «Exportar», elegí SVG y hacé clic en «Descargar figura».',
    ],
    example: reviewFlow('Revisar borrador', '¿Aprobado?', 'Sí', 'Publicar', 'No', 'Corregir'),
    result: 'El rombo marca la decisión. Si se aprueba el borrador, se publica. Si hay que corregirlo, la última línea lo manda otra vez a revisión. Borrá esa línea antes de la vista previa para que la segunda rama termine en «Corregir».',
  },
  'pt-pt': {
    heading: 'Crie um fluxograma de revisão de um artigo com Mermaid',
    steps: [
      'Copie as cinco linhas para um editor de texto e guarde o ficheiro como review.mmd em texto simples com codificação UTF-8.',
      'No «Estúdio de diagramas», clique em «Abrir ficheiro de desenho», escolha review.mmd e clique em «Rever e pré-visualizar».',
      'Confirme que há 4 nós e 4 setas e clique em «Inserir fluxograma». Em «Exportar», escolha SVG e clique em «Transferir figura».',
    ],
    example: reviewFlow('Rever artigo', 'Aprovado?', 'Sim', 'Publicar', 'Não', 'Corrigir'),
    result: 'O losango separa os dois percursos. O artigo aprovado segue para publicação. A última linha envia o artigo corrigido para nova revisão. Apague-a antes de pré-visualizar para terminar o segundo percurso em «Corrigir».',
  },
  'pt-br': {
    heading: 'Monte um fluxograma de revisão de texto com Mermaid',
    steps: [
      'Copie as cinco linhas em um editor de texto. Salve o arquivo como review.mmd em texto simples com codificação UTF-8.',
      'No “Estúdio de diagramas”, clique em “Abrir arquivo de desenho”, selecione review.mmd e clique em “Revisar e ver a prévia”.',
      'Confira se a prévia mostra 4 nós e 4 setas e clique em “Inserir fluxograma”. Em “Exportar”, escolha SVG e clique em “Baixar figura”.',
    ],
    example: reviewFlow('Revisar texto', 'Aprovado?', 'Sim', 'Publicar', 'Não', 'Corrigir'),
    result: 'O losango divide o fluxo em dois caminhos. O texto aprovado segue para publicação. A última linha manda o texto corrigido de volta para revisão. Para encerrar o segundo caminho em “Corrigir”, apague essa linha antes de ver a prévia.',
  },
  vi: {
    heading: 'Vẽ quy trình duyệt bài bằng Mermaid',
    steps: [
      'Sao chép cả năm dòng vào trình soạn thảo văn bản. Lưu dưới dạng văn bản thuần với mã hóa UTF-8 và đặt tên tệp là review.mmd.',
      'Trong “Xưởng sơ đồ”, chọn “Mở tệp sơ đồ”, mở review.mmd rồi nhấn “Kiểm tra và xem trước”.',
      'Kiểm tra xem bản xem trước có đủ 4 nút và 4 mũi tên rồi nhấn “Chèn lưu đồ”. Trong mục “Xuất”, chọn SVG rồi nhấn “Tải hình xuống”.',
    ],
    example: reviewFlow('Đọc bản thảo', 'Duyệt?', 'Có', 'Đăng bài', 'Không', 'Sửa bài'),
    result: 'Từ hình thoi có hai nhánh. Bài được duyệt sẽ được đăng. Dòng cuối đưa bài đã sửa trở lại bước đọc bản thảo. Xóa dòng này trước khi xem trước nếu bạn muốn nhánh thứ hai dừng ở “Sửa bài”.',
  },
  'fil-ph': {
    heading: 'Iguhit ang proseso ng pagsusuri ng artikulo sa Mermaid',
    steps: [
      'Kopyahin ang limang linya sa isang text editor. I-save ang mga ito bilang plain text na UTF-8 sa file na review.mmd.',
      'Sa “Studio ng mga diagram”, piliin ang “Buksan ang file ng diagram”, buksan ang review.mmd at pindutin ang “Suriin at i-preview”.',
      'Tiyaking may 4 na hugis at 4 na arrow sa preview. Piliin ang “Magsingit ng flowchart”. Sa “I-export”, piliin ang SVG at pindutin ang “I-download ang diagram”.',
    ],
    example: reviewFlow('Suriin ang artikulo', 'Aprubado?', 'Oo', 'Ilathala', 'Hindi', 'Iwasto'),
    result: 'Dalawa ang sangay mula sa hugis diyamante. Ilalathala ang aprubadong artikulo. Ibinabalik ng huling linya ang naiwastong artikulo para suriin muli. Alisin ang linyang iyon bago mag-preview kung gusto mong magtapos ang ikalawang sangay sa “Iwasto”.',
  },
  'ms-my': {
    heading: 'Lukis carta alir semakan artikel dengan Mermaid',
    steps: [
      'Salin kelima-lima baris ke dalam penyunting teks. Simpan sebagai fail teks biasa bernama review.mmd dengan pengekodan UTF-8.',
      'Dalam “Studio rajah”, pilih “Buka fail rajah”, buka review.mmd dan klik “Semak dan pratonton”.',
      'Pastikan pratonton menunjukkan 4 nod dan 4 anak panah. Klik “Sisip carta alir”. Dalam “Eksport”, pilih SVG dan klik “Muat turun rajah”.',
    ],
    example: reviewFlow('Semak artikel', 'Lulus?', 'Ya', 'Terbitkan', 'Tidak', 'Betulkan'),
    result: 'Aliran bercabang dua pada bentuk berlian. Artikel yang lulus akan diterbitkan. Baris terakhir menghantar artikel yang dibetulkan untuk semakan semula. Padamkan baris itu sebelum melihat pratonton jika anda mahu cabang kedua berakhir pada “Betulkan”.',
  },
  ar: {
    heading: 'رسم خطوات مراجعة مقال باستخدام Mermaid',
    steps: [
      'انسخ الأسطر الخمسة إلى محرر نصوص واحفظها في ملف نص عادي بترميز UTF-8 باسم review.mmd.',
      'في «استوديو المخططات»، اختر «فتح ملف رسم» وافتح ملف review.mmd ثم اضغط على «مراجعة ومعاينة».',
      'تأكد من ظهور ٤ عُقد و٤ أسهم ثم اختر «إدراج مخطط التدفق». من «تصدير» اختر SVG ثم اضغط على «تنزيل الرسم».',
    ],
    example: reviewFlow('مراجعة المقال', 'مقبول؟', 'نعم', 'النشر', 'لا', 'التعديل'),
    result: 'يتفرع المسار عند المعيّن. ينتقل المقال المقبول إلى النشر، ويعيد السطر الأخير المقال بعد تعديله إلى المراجعة. احذف هذا السطر قبل المعاينة إذا أردت أن ينتهي المسار الثاني عند «التعديل».',
  },
  de: {
    heading: 'Die Freigabe eines Artikels mit Mermaid darstellen',
    steps: [
      'Kopieren Sie die fünf Zeilen in einen Texteditor und speichern Sie sie als reine Textdatei mit dem Namen review.mmd und der Kodierung UTF-8.',
      'Klicken Sie im „Diagrammstudio“ auf „Zeichnungsdatei öffnen“. Wählen Sie review.mmd und klicken Sie auf „Prüfen und Vorschau anzeigen“.',
      'Prüfen Sie, ob die Vorschau 4 Knoten und 4 Pfeile zeigt. Klicken Sie auf „Flussdiagramm einfügen“. Wählen Sie unter „Exportieren“ das Format SVG und klicken Sie auf „Abbildung herunterladen“.',
    ],
    example: reviewFlow('Artikel prüfen', 'Freigabe?', 'Ja', 'Veröffentlichen', 'Nein', 'Überarbeiten'),
    result: 'An der Raute verzweigt sich der Ablauf. Freigegebene Artikel werden veröffentlicht. Die letzte Zeile schickt überarbeitete Artikel erneut zur Prüfung. Löschen Sie diese Zeile vor der Vorschau, wenn der zweite Zweig bei „Überarbeiten“ enden soll.',
  },
  it: {
    heading: 'Rappresenta la revisione di un articolo con Mermaid',
    steps: [
      'Copia le cinque righe in un editor di testo e salvale come testo semplice con codifica UTF-8 in un file chiamato review.mmd.',
      'In “Studio diagrammi”, scegli “Apri file di disegno”, apri review.mmd e fai clic su “Controlla e mostra l’anteprima”.',
      'Verifica che ci siano 4 nodi e 4 frecce, poi scegli “Inserisci diagramma di flusso”. In “Esporta”, seleziona SVG e fai clic su “Scarica la figura”.',
    ],
    example: reviewFlow('Rivedi articolo', 'Approvato?', 'Sì', 'Pubblica', 'No', 'Correggi'),
    result: 'Il flusso si divide in due rami a partire dal rombo. Se il testo è approvato, si passa alla pubblicazione. L’ultima riga rimanda il testo corretto in revisione. Eliminala prima di aprire l’anteprima per concludere il secondo ramo con “Correggi”.',
  },
  ja: {
    heading: 'Mermaid で原稿の確認手順を図にする',
    steps: [
      '5 行のコードをテキストエディターにコピーし、文字コードを UTF-8 にして、プレーンテキスト形式で review.mmd として保存します。',
      '「作図」で「作図ファイルを開く」を選び、review.mmd を開いて「確認してプレビュー」を押します。',
      'ノードが 4 個、矢印が 4 本あることを確認し、「フローチャートを挿入」を押します。「エクスポート」で SVG を選び、「図をダウンロード」を押します。',
    ],
    example: reviewFlow('原稿を確認', '承認？', 'はい', '公開', 'いいえ', '修正'),
    result: 'ひし形で流れが 2 つに分かれます。承認された原稿は公開に進み、修正した原稿は最後の 1 行で確認の段階に戻ります。「修正」で終了させるには、プレビューの前に最後の 1 行を削除します。',
  },
  ko: {
    heading: 'Mermaid로 원고 검토 절차 그리기',
    steps: [
      '코드 다섯 줄을 텍스트 편집기에 복사하세요. 파일 이름을 review.mmd로 지정하고 UTF-8 인코딩의 일반 텍스트로 저장하세요.',
      '‘다이어그램’에서 ‘다이어그램 파일 열기’를 선택해 review.mmd를 열고 ‘검토 및 미리 보기’를 누르세요.',
      '노드 4개와 화살표 4개가 보이면 ‘순서도 삽입’을 누르세요. ‘내보내기’에서 SVG를 선택하고 ‘그림 다운로드’를 누르세요.',
    ],
    example: reviewFlow('원고 검토', '승인 여부', '승인', '게재', '반려', '수정'),
    result: '마름모에서 두 갈래로 나뉩니다. 승인한 원고는 게재 단계로 넘어갑니다. 마지막 줄은 수정한 원고를 다시 검토 단계로 돌려보냅니다. 두 번째 경로를 ‘수정’에서 끝내려면 미리 보기 전에 마지막 줄을 지우세요.',
  },
  hi: {
    heading: 'Mermaid में लेख की समीक्षा का फ़्लोचार्ट बनाएँ',
    steps: [
      'पाँचों पंक्तियाँ किसी टेक्स्ट एडिटर में कॉपी करें। इन्हें UTF-8 एन्कोडिंग में सादे टेक्स्ट के रूप में review.mmd नाम से सहेजें।',
      '“डायग्राम स्टूडियो” में “डायग्राम फ़ाइल खोलें” चुनें। review.mmd खोलकर “जाँचें और प्रीव्यू देखें” पर क्लिक करें।',
      'प्रीव्यू में 4 नोड और 4 तीर दिखने पर “फ़्लोचार्ट जोड़ें” चुनें। “एक्सपोर्ट” में SVG चुनें और “डायग्राम डाउनलोड करें” पर क्लिक करें।',
    ],
    example: reviewFlow('लेख की समीक्षा', 'मंज़ूर?', 'हाँ', 'प्रकाशन', 'नहीं', 'संशोधन'),
    result: 'हीरे के आकार से दो रास्ते निकलते हैं। मंज़ूर हुआ लेख प्रकाशन के लिए जाता है। आखिरी पंक्ति संशोधित लेख को फिर से समीक्षा के लिए भेजती है। दूसरा रास्ता “संशोधन” पर ही रोकने के लिए प्रीव्यू देखने से पहले आखिरी पंक्ति हटा दें।',
  },
  id: {
    heading: 'Buat bagan alur peninjauan artikel dengan Mermaid',
    steps: [
      'Salin kelima baris ke editor teks. Simpan sebagai berkas teks biasa bernama review.mmd dengan pengodean UTF-8.',
      'Di “Studio Diagram”, pilih “Buka file diagram”, buka review.mmd, lalu klik “Periksa dan lihat pratinjau”.',
      'Pastikan pratinjau menampilkan 4 simpul dan 4 panah, lalu klik “Sisipkan bagan alur”. Di menu “Ekspor”, pilih SVG lalu klik “Unduh gambar”.',
    ],
    example: reviewFlow('Tinjau artikel', 'Disetujui?', 'Ya', 'Terbitkan', 'Tidak', 'Revisi'),
    result: 'Alur bercabang dua di simbol belah ketupat. Artikel yang disetujui siap terbit. Baris terakhir mengembalikan artikel yang sudah direvisi untuk ditinjau lagi. Hapus baris itu sebelum membuka pratinjau agar cabang kedua berakhir di “Revisi”.',
  },
  ru: {
    heading: 'Постройте схему согласования статьи в Mermaid',
    steps: [
      'Скопируйте все пять строк в текстовый редактор и сохраните их как обычный текст в кодировке UTF-8 под именем review.mmd.',
      'В разделе «Диаграммы» нажмите «Открыть файл диаграммы», выберите review.mmd и нажмите «Проверить и открыть предпросмотр».',
      'Убедитесь, что на схеме 4 узла и 4 стрелки, и нажмите «Вставить блок-схему». В разделе «Экспорт» выберите SVG и нажмите «Скачать рисунок».',
    ],
    example: reviewFlow('Проверка статьи', 'Одобрено?', 'Да', 'Публикация', 'Нет', 'Доработка'),
    result: 'Из ромба выходят две стрелки. Одобренная статья идёт в публикацию. Последняя строка кода возвращает статью на проверку после правок. Чтобы вторая ветвь заканчивалась на этапе «Доработка», удалите эту строку перед предпросмотром.',
  },
  th: {
    heading: 'วาดผังงานการตรวจบทความด้วย Mermaid',
    steps: [
      'คัดลอกโค้ดทั้ง 5 บรรทัดลงในโปรแกรมแก้ไขข้อความ แล้วบันทึกเป็นไฟล์ข้อความธรรมดาชื่อ review.mmd โดยใช้การเข้ารหัส UTF-8',
      'ไปที่ “แผนภาพ” เลือก “เปิดไฟล์แผนภาพ” เปิดไฟล์ review.mmd แล้วกด “ตรวจทานและดูตัวอย่าง”',
      'ตรวจดูว่ามี 4 โหนดและลูกศร 4 เส้น แล้วกด “แทรกผังงาน” ในเมนู “ส่งออก” ให้เลือก SVG แล้วกด “ดาวน์โหลดแผนภาพ”',
    ],
    example: reviewFlow('ตรวจบทความ', 'ผ่านไหม?', 'ผ่าน', 'เผยแพร่', 'ไม่ผ่าน', 'แก้ไข'),
    result: 'เส้นทางแยกเป็นสองทางที่รูปสี่เหลี่ยมขนมเปียกปูน บทความที่ผ่านจะไปยังขั้นเผยแพร่ ส่วนบรรทัดสุดท้ายจะส่งบทความที่แก้ไขแล้วกลับไปตรวจอีกครั้ง หากต้องการให้เส้นทางที่สองสิ้นสุดที่ “แก้ไข” ให้ลบบรรทัดสุดท้ายก่อนดูตัวอย่าง',
  },
  tr: {
    heading: 'Mermaid ile makale inceleme sürecini çizin',
    steps: [
      'Beş satırı bir metin düzenleyiciye kopyalayın. Dosyayı UTF-8 kodlamasıyla düz metin olarak review.mmd adıyla kaydedin.',
      '“Diyagram” bölümünde “Çizim dosyası aç” seçeneğiyle review.mmd dosyasını açın ve “İncele ve önizle” düğmesine tıklayın.',
      'Önizlemede 4 düğüm ve 4 ok olduğunu kontrol edip “Akış şeması ekle” düğmesine tıklayın. “Dışa aktar” bölümünde SVG biçimini ve ardından “Diyagramı indir” seçeneğini belirleyin.',
    ],
    example: reviewFlow('Makaleyi incele', 'Onaylandı mı?', 'Evet', 'Yayımla', 'Hayır', 'Düzelt'),
    result: 'Akış eşkenar dörtgende ikiye ayrılır. Onaylanan makale yayımlanır. Son satır, düzeltilen makaleyi yeniden incelemeye gönderir. İkinci dalın “Düzelt” adımında bitmesi için önizlemeden önce son satırı silin.',
  },
  nl: {
    heading: 'Breng de beoordeling van een artikel in kaart met Mermaid',
    steps: [
      'Kopieer alle vijf regels naar een teksteditor en sla ze op als platte tekst met UTF-8-codering. Geef het bestand de naam review.mmd.',
      'Kies in ‘Diagrammen’ de optie ‘Tekeningbestand openen’. Open review.mmd en klik op ‘Controleren en voorbeeld bekijken’.',
      'Controleer of het voorbeeld 4 knooppunten en 4 pijlen bevat en klik op ‘Stroomschema invoegen’. Kies onder ‘Exporteren’ de optie SVG en klik op ‘Afbeelding downloaden’.',
    ],
    example: reviewFlow('Artikel beoordelen', 'Akkoord?', 'Ja', 'Publiceren', 'Nee', 'Aanpassen'),
    result: 'Bij de ruit splitst het schema zich in twee takken. Een goedgekeurd artikel gaat door naar publicatie. De laatste regel stuurt een aangepast artikel terug ter beoordeling. Verwijder die regel vóór de voorbeeldweergave om de tweede tak bij ‘Aanpassen’ te laten eindigen.',
  },
  pl: {
    heading: 'Narysuj schemat recenzowania artykułu w Mermaid',
    steps: [
      'Skopiuj pięć wierszy do edytora tekstu i zapisz je jako zwykły tekst w kodowaniu UTF-8 pod nazwą review.mmd.',
      'W sekcji „Rysunki” kliknij „Otwórz plik rysunku”, wybierz review.mmd i kliknij „Sprawdź i wyświetl podgląd”.',
      'Sprawdź, czy widać 4 węzły i 4 strzałki, a następnie kliknij „Wstaw schemat blokowy”. W sekcji „Eksportuj” wybierz SVG i kliknij „Pobierz rysunek”.',
    ],
    example: reviewFlow('Recenzja tekstu', 'Zgoda?', 'Tak', 'Publikacja', 'Nie', 'Poprawki'),
    result: 'Od rombu odchodzą dwie strzałki. Zaakceptowany tekst trafia do publikacji. Ostatni wiersz kieruje poprawiony tekst do ponownej recenzji. Usuń go przed wyświetleniem podglądu, aby druga gałąź kończyła się na etapie „Poprawki”.',
  },
  uk: {
    heading: 'Побудуйте схему рецензування статті в Mermaid',
    steps: [
      'Скопіюйте всі п’ять рядків у текстовий редактор і збережіть їх як звичайний текст у кодуванні UTF-8 під назвою review.mmd.',
      'У розділі «Креслення» натисніть «Відкрити файл креслення», виберіть review.mmd і натисніть «Перевірити й показати попередній перегляд».',
      'Переконайтеся, що на схемі 4 вузли й 4 стрілки, і натисніть «Вставити блок-схему». У розділі «Експорт» виберіть SVG і натисніть «Завантажити зображення».',
    ],
    example: reviewFlow('Рецензування', 'Схвалено?', 'Так', 'Публікація', 'Ні', 'Доопрацювання'),
    result: 'Від ромба відходять дві стрілки. Схвалену статтю публікують. Останній рядок повертає доопрацьований текст на повторне рецензування. Щоб друга гілка завершувалася на етапі «Доопрацювання», видаліть цей рядок перед попереднім переглядом.',
  },
  bn: {
    heading: 'Mermaid দিয়ে নিবন্ধ পর্যালোচনার ফ্লোচার্ট আঁকুন',
    steps: [
      'পাঁচটি লাইনই একটি টেক্সট এডিটরে কপি করুন। UTF-8 এনকোডিংয়ে সাধারণ টেক্সট হিসেবে review.mmd নামে ফাইলটি সংরক্ষণ করুন।',
      '“ডায়াগ্রাম” থেকে “ডায়াগ্রাম ফাইল খুলুন” বেছে নিন। review.mmd খুলে “যাচাই করে প্রিভিউ দেখুন” চাপুন।',
      'প্রিভিউতে ৪টি নোড ও ৪টি তীর আছে কি না দেখে “ফ্লোচার্ট সন্নিবেশ করুন” চাপুন। “রপ্তানি” থেকে SVG বেছে নিয়ে “ডায়াগ্রাম ডাউনলোড করুন” চাপুন।',
    ],
    example: reviewFlow('লেখা পর্যালোচনা', 'অনুমোদিত?', 'হ্যাঁ', 'প্রকাশ', 'না', 'সংশোধন'),
    result: 'রম্বস থেকে দুটি পথ বেরিয়েছে। অনুমোদিত লেখা প্রকাশের ধাপে যায়। শেষ লাইনটি সংশোধিত লেখা আবার পর্যালোচনার জন্য পাঠায়। দ্বিতীয় পথটি “সংশোধন” ধাপে শেষ করতে চাইলে প্রিভিউ দেখার আগে শেষ লাইনটি মুছে দিন।',
  },
  fa: {
    heading: 'رسم روند بررسی مقاله با Mermaid',
    steps: [
      'هر پنج خط را در یک ویرایشگر متن کپی کنید و به‌صورت متن ساده با کدگذاری UTF-8 و نام review.mmd ذخیره کنید.',
      'در بخش «طراحی»، با انتخاب «باز کردن فایل طراحی» فایل review.mmd را باز کنید و روی «بازبینی و پیش‌نمایش» بزنید.',
      'بررسی کنید که پیش‌نمایش ۴ گره و ۴ پیکان داشته باشد. «درج فلوچارت» را بزنید. در بخش «خروجی گرفتن» قالب SVG و سپس «بارگیری طرح» را انتخاب کنید.',
    ],
    example: reviewFlow('بررسی مقاله', 'تأیید شد؟', 'بله', 'انتشار', 'خیر', 'اصلاح'),
    result: 'مسیر در لوزی به دو شاخه تقسیم می‌شود. مقالهٔ تأییدشده به مرحلهٔ انتشار می‌رود. خط آخر مقالهٔ اصلاح‌شده را برای بررسی دوباره برمی‌گرداند. اگر می‌خواهید شاخهٔ دوم به «اصلاح» ختم شود، پیش از دیدن پیش‌نمایش خط آخر را پاک کنید.',
  },
  ur: {
    heading: 'Mermaid میں مضمون کے جائزے کا فلوچارٹ بنائیں',
    steps: [
      'پانچوں سطریں کسی ٹیکسٹ ایڈیٹر میں کاپی کریں۔ فائل کو سادہ متن کی صورت میں UTF-8 انکوڈنگ کے ساتھ review.mmd کے نام سے محفوظ کریں۔',
      '«خاکہ سازی» میں «خاکے کی فائل کھولیں» منتخب کریں۔ review.mmd کھول کر «جائزہ لیں اور پیش منظر دیکھیں» پر کلک کریں۔',
      'پیش منظر میں ۴ نوڈ اور ۴ تیر دیکھ کر «فلوچارٹ داخل کریں» پر کلک کریں۔ «برآمد کریں» میں SVG منتخب کریں اور «خاکہ ڈاؤن لوڈ کریں» پر کلک کریں۔',
    ],
    example: reviewFlow('مضمون کا جائزہ', 'منظور؟', 'ہاں', 'اشاعت', 'نہیں', 'ترمیم'),
    result: 'ہیرے کی شکل سے دو راستے نکلتے ہیں۔ منظور شدہ مضمون اشاعت کے لیے جاتا ہے۔ آخری سطر ترمیم شدہ مضمون کو دوبارہ جائزے کے لیے بھیجتی ہے۔ دوسرا راستہ «ترمیم» پر ختم کرنے کے لیے پیش منظر دیکھنے سے پہلے آخری سطر حذف کر دیں۔',
  },
  he: {
    heading: 'איך לשרטט תהליך של אישור מאמר בעזרת Mermaid',
    steps: [
      'מעתיקים את כל חמש השורות לעורך טקסט ושומרים אותן כקובץ טקסט פשוט בקידוד UTF-8 בשם review.mmd.',
      'במסך „תרשימים” בוחרים ב„פתיחת קובץ תרשים”, פותחים את review.mmd ולוחצים על „בדיקה ותצוגה מקדימה”.',
      'מוודאים שבתצוגה המקדימה מופיעים 4 צמתים ו־4 חצים ולוחצים על „הוספת תרשים זרימה”. ב„ייצוא” בוחרים בפורמט SVG ולוחצים על „הורדת תרשים”.',
    ],
    example: reviewFlow('בדיקת המאמר', 'אושר?', 'כן', 'פרסום', 'לא', 'תיקון'),
    result: 'המסלול מתפצל במעוין. מאמר שאושר עובר לפרסום. השורה האחרונה מחזירה את המאמר המתוקן לבדיקה נוספת. כדי שהמסלול השני יסתיים ב„תיקון”, מוחקים את השורה האחרונה לפני פתיחת התצוגה המקדימה.',
  },
  sw: {
    heading: 'Chora hatua za kukagua makala kwa kutumia Mermaid',
    steps: [
      'Nakili mistari yote mitano kwenye kihariri cha maandishi. Hifadhi kama faili ya maandishi ya kawaida yenye usimbaji wa UTF-8 na jina review.mmd.',
      'Katika “Michoro”, chagua “Fungua faili ya mchoro”, fungua review.mmd kisha ubofye “Kagua na uone hakikisho”.',
      'Hakikisha unaona maumbo 4 na mishale 4, kisha ubofye “Ingiza chati ya mtiririko”. Katika “Hamisha”, chagua SVG kisha ubofye “Pakua mchoro”.',
    ],
    example: reviewFlow('Kagua makala', 'Imekubaliwa?', 'Ndiyo', 'Chapisha', 'Hapana', 'Rekebisha'),
    result: 'Njia mbili zinatoka kwenye umbo la almasi. Makala iliyokubaliwa inachapishwa. Mstari wa mwisho unarudisha makala iliyorekebishwa ikaguliwe tena. Futa mstari huo kabla ya kuona hakikisho ili njia ya pili iishie kwenye “Rekebisha”.',
  },
  ta: {
    heading: 'Mermaid மூலம் கட்டுரை மதிப்பாய்வுக்கான பாய்வுப்படம் வரையுங்கள்',
    steps: [
      'ஐந்து வரிகளையும் உரைத் திருத்தியில் நகலெடுத்து ஒட்டுங்கள். UTF-8 குறியாக்கத்தில் எளிய உரைக் கோப்பாக review.mmd என்ற பெயரில் சேமியுங்கள்.',
      '“வரைபடம்” பகுதியில் “வரைபடக் கோப்பைத் திற” என்பதைத் தேர்ந்தெடுத்து review.mmd கோப்பைத் திறக்கவும். பிறகு “சரிபார்த்து முன்னோட்டம் காண்” என்பதைக் கிளிக் செய்யவும்.',
      'முன்னோட்டத்தில் 4 முனைகளும் 4 அம்புகளும் இருப்பதை உறுதிசெய்து “பாய்வுப்படத்தைச் செருகு” என்பதைக் கிளிக் செய்யவும். “ஏற்றுமதி” பகுதியில் SVG வடிவத்தைத் தேர்ந்தெடுத்து “வரைபடத்தைப் பதிவிறக்கவும்” என்பதைக் கிளிக் செய்யவும்.',
    ],
    example: reviewFlow('மதிப்பாய்வு', 'ஒப்புதலா?', 'ஆம்', 'வெளியீடு', 'இல்லை', 'திருத்தம்'),
    result: 'சாய்சதுரத்தில் பாதை இரண்டாகப் பிரிகிறது. ஒப்புதல் பெற்ற கட்டுரை வெளியீட்டுக்குச் செல்கிறது. கடைசி வரி திருத்திய கட்டுரையை மீண்டும் மதிப்பாய்வுக்கு அனுப்புகிறது. இரண்டாவது பாதை “திருத்தம்” என்பதோடு முடிய வேண்டுமெனில் முன்னோட்டத்தைப் பார்க்கும் முன் கடைசி வரியை நீக்கவும்.',
  },
};
