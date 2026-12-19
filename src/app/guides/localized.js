import compression from './compression-locales.js';
import word from './word-locales.js';

const csv = { updated: '2026-12-16', related: ['csv-viewer', 'excel-viewer', 'excel-to-csv'] };
const pdf = { updated: '2026-12-16', related: ['ocr-pdf', 'pdf-to-text', 'batch-replace-pdf-text'] };

const labels = {
  vi: { faq: 'Câu hỏi thường gặp', related: 'Công cụ liên quan', privacy: 'Cách xử lý tệp của bạn' },
  nl: { faq: 'Veelgestelde vragen', related: 'Verwante hulpmiddelen', privacy: 'Hoe worden je bestanden verwerkt?' },
  ja: { faq: 'よくある質問', related: '関連ツール', privacy: 'ファイルの取り扱いを確認する' },
  'pt-br': { faq: 'Perguntas frequentes', related: 'Ferramentas relacionadas', privacy: 'Veja como seus arquivos são processados' },
  de: { faq: 'Häufige Fragen', related: 'Ähnliche Werkzeuge', privacy: 'So werden Ihre Dateien verarbeitet' },
  'es-es': { faq: 'Preguntas frecuentes', related: 'Herramientas relacionadas', privacy: 'Consulta cómo se tratan tus archivos' },
  zh: { faq: '常见问题', related: '相关工具', privacy: '了解文件的处理方式' },
  id: { faq: 'Pertanyaan umum', related: 'Alat terkait', privacy: 'Pelajari cara kami memproses file Anda' },
};

const updated = '2026-12-19';
function documentGuides(language) {
  const common = { updated, labels: labels[language] };
  return {
    'compress-pdf': { ...common, related: ['batch-compress-pdf', 'split-pdf', 'merge-pdf'], ...compression[language] },
    'pdf-to-word': { ...common, related: ['ocr-pdf', 'search-pdf', 'pdf-to-text'], ...word[language] },
  };
}

export default {
  vi: {
    ...documentGuides('vi'),
    'csv-to-excel': {
      ...csv, updated, labels: labels.vi,
      title: 'Chuyển CSV sang Excel giữ số 0 ở đầu mã đơn | FellowEra',
      description: 'Đổi CSV sang XLSX ngay trên trình duyệt. Giữ mã đơn hàng dưới dạng văn bản, chọn dấu phẩy thập phân và kiểm tra tổng tiền trong Excel.',
      sections: [
        {
          heading: 'Giữ nguyên hai mã đơn 0007 và 7 khi mở bằng Excel',
          paragraphs: ['Hai mã đơn này có thể thuộc về hai khách hàng khác nhau. Nếu cùng chuyển thành số, cả hai sẽ hiển thị là 7. Hãy dùng tệp CSV gốc để giữ đủ ký tự.'],
          steps: [
            'Mở CSV và chọn Excel · XLSX trong mục “Xuất bảng”. Chọn “Toàn bộ trang tính”.',
            'Bật “Gợi ý kiểu dữ liệu số hoặc ngày tháng cho các cột”. Nếu hàng đầu ghi tên cột, chọn “Dùng hàng đầu làm tiêu đề cột”.',
            'Đặt “Dấu phân cách thập phân” thành 1,23 khi giá trị dùng dấu phẩy. Giữ mã đơn dưới dạng “Văn bản” nếu cột này xuất hiện trong danh sách.',
            'Chọn “Tải tệp đã xuất” rồi mở bản XLSX trong Excel.',
          ],
        },
        {
          heading: 'Kiểm tra hai khoản phí giao hàng',
          paragraphs: ['Trong ví dụ này, dấu chấm phẩy ngăn cách các cột. Dấu phẩy nằm trong số tiền. Sau khi chuyển đổi, ô A2 phải còn đủ bốn ký tự 0007. Nhập =SUM(C2:C3) vào ô C4 để kiểm tra tổng phí là 30 nghìn đồng.'],
          example: 'Mã đơn;Quận;Phí (nghìn đồng)\n0007;Ba Đình;18,50\n7;Hoàn Kiếm;11,50',
        },
        {
          heading: 'Nếu tổng bằng 0 thay vì 30',
          paragraphs: ['Quay lại bản CSV, kiểm tra xem phí có bị tách thành hai cột hay không. Nếu mỗi khoản vẫn nằm trong một ô, hãy xác nhận dấu thập phân rồi chọn kiểu “Số” cho cột phí. Giữ đơn vị tiền ở tiêu đề để các ô bên dưới chỉ chứa số.'],
        },
      ],
      faq: [
        ['Tại sao mã đơn không có trong danh sách gợi ý?', 'Công cụ chỉ gợi ý những cột có thể chuyển thành số hoặc ngày tháng. Mã 0007 có số 0 ở đầu nên cột này được giữ dưới dạng văn bản.'],
        ['Nếu tệp CSV đã mất số 0 thì sao?', 'Mở bản gốc bằng trình soạn thảo văn bản. Nếu chỉ còn số 7, hãy đối chiếu với danh sách đơn hàng trước khi thêm lại số 0.'],
      ],
    },
    'search-pdf': {
      ...pdf, updated, labels: labels.vi,
      title: 'Tìm tên và mã hồ sơ trong PDF tiếng Việt | FellowEra',
      description: 'Tìm chữ trong PDF có dấu hoặc không dấu. Kiểm tra kết quả theo từng trang, tìm mã bị ngắt bằng khoảng trắng và nhận dạng chữ trên bản quét.',
      sections: [
        {
          heading: 'Tìm họ tên trong danh sách PDF khi chưa rõ cách viết dấu',
          paragraphs: ['Nếu bạn chỉ nhớ tên An và họ Nguyễn, hãy thử tìm theo tên trước. Với danh sách có nhiều người trùng tên, hãy đối chiếu thêm mã hồ sơ cùng hàng.'],
          steps: [
            'Mở PDF và nhập An vào ô tìm kiếm. Bật “Chỉ khớp từ hoàn chỉnh” để tránh các tên dài hơn như Anh.',
            'Bấm “Tìm kiếm” rồi chọn một trang trong danh sách kết quả. Đọc cả dòng được đánh dấu.',
            'Nếu chưa thấy tên, thử tìm Nguyen với “Bỏ qua dấu”. Tắt tùy chọn này khi cần phân biệt những tên chỉ khác nhau ở dấu thanh.',
          ],
        },
        {
          heading: 'Tìm mã bị tách thành hai phần',
          paragraphs: ['Tìm HS-0048 và bật “Bỏ qua khoảng trắng”. Trong ví dụ dưới đây, bạn sẽ thấy kết quả ở trang 2 và 7. Mã ở trang 9 dùng dấu gạch chéo nên cần tìm riêng.'],
          example: 'Trang 2   HS-0048\nTrang 7   HS-00 48\nTrang 9   HS/0048',
        },
        {
          heading: 'Khi nhìn thấy tên nhưng tìm kiếm không ra',
          paragraphs: ['Thử chọn một từ trên trang. Nếu cả trang là ảnh, hãy dùng “Cho phép tìm kiếm trong các trang quét” khi tùy chọn này xuất hiện. Chọn tiếng Việt, nhận dạng chữ rồi tìm lại. Đối chiếu mã và dấu thanh trực tiếp với ảnh gốc.'],
        },
      ],
      faq: [
        ['Vì sao số kết quả lớn hơn số trang?', 'Một tên có thể xuất hiện ở nhiều dòng trên cùng một trang. Dùng “Kết quả tiếp theo” để kiểm tra từng vị trí.'],
        ['Có thể kết luận hồ sơ bị thiếu nếu không tìm thấy mã không?', 'Hãy kiểm tra cảnh báo về những trang không đọc được và thử một đoạn mã ngắn hơn. Bản quét mờ hoặc ký tự bị nhận dạng sai có thể khiến tìm kiếm bỏ sót kết quả.'],
      ],
    },
  },
  id: {
    'csv-to-excel': {
      ...csv, labels: labels.id,
      title: 'Ekspor CSV ke Excel tanpa kehilangan nol di depan | FellowEra',
      description: 'Ubah CSV menjadi XLSX di browser. Pertahankan nomor telepon dan kode pesanan, pilih pemisah desimal, lalu cek jumlah penjualan di Excel.',
      sections: [
        {
          heading: 'Cara ekspor CSV ke Excel untuk merekap pesanan',
          paragraphs: ['Nomor pesanan 0042 dan 42 bisa merujuk pada dua transaksi berbeda. Buka file CSV asli di sini sebelum menyimpannya lewat Excel agar angka nol di depan tetap ada.'],
          steps: [
            'Pilih file CSV. Di “Ekspor tabel”, pilih format Excel · XLSX.',
            'Pilih “Seluruh lembar”. Jika dua baris pertama hanya berisi catatan, pilih “Rentang sel” dan mulai dari baris judul, misalnya A3:D80.',
            'Aktifkan “Sarankan jenis data angka dan tanggal”. Centang “Baris pertama adalah judul kolom” jika baris pertama yang dipilih berisi nama kolom.',
            'Untuk harga seperti 12,50 pilih 1,23 di “Pemisah desimal”. Periksa usulan untuk kolom jumlah dan harga. Jika nomor telepon muncul dalam daftar, pilih “Teks”.',
            'Klik “Unduh hasil ekspor”, lalu buka file XLSX di Excel.',
          ],
        },
        {
          heading: 'Cek stok dan ongkos kirim dalam satu lembar',
          paragraphs: [
            'Salin tiga baris ini ke file pesanan.csv dengan pengodean UTF-8. Titik koma memisahkan kolom. Setiap baris data mencatat satu pesanan dan ongkos kirimnya dalam ribuan rupiah.',
            'Di Excel, periksa apakah A2 masih berisi 0042 dan A3 berisi 42. Ketik =C2+C3 di C4 untuk mendapatkan 5 barang. Hasil =D2+D3 di D4 seharusnya 20, setara dengan Rp20.000.',
          ],
          example: 'Pesanan;Kota;Jumlah;Ongkir (ribu rupiah)\n0042;Bandung;2;12,50\n42;Bogor;3;7,50',
        },
        {
          heading: 'Jika harga terbaca sebagai teks',
          paragraphs: [
            'Lihat kembali isi kolom di CSV. Jika satu sel berisi “belum dibayar”, kolom yang sama memuat angka dan catatan. Pindahkan catatan ke kolom status dalam salinan CSV dan kosongkan nilai yang belum diketahui.',
            'Untuk nilai seperti Rp12.500, tulis 12500 bila satuannya rupiah. Cantumkan satuannya di judul kolom dan terapkan format rupiah di Excel setelah mengunduh file.',
          ],
        },
      ],
      faq: [
        ['Mengapa kode pesanan tidak ada di daftar saran?', 'Daftar hanya menampilkan kolom yang dapat diubah menjadi angka atau tanggal. Kolom dengan kode seperti 0042 tetap berupa teks. Periksa hasilnya di bilah rumus Excel.'],
        ['Bagaimana cara mempertahankan angka nol pada nomor ponsel?', 'Periksa file asli di editor teks. Jika awalan 08 masih ada, gunakan file itu dan pertahankan kolom sebagai teks. Jika nol sudah hilang, cocokkan dengan data kontak asli.'],
        ['Bagaimana cara menulis tanggal 3 April agar terbaca dengan benar?', 'Gunakan 2026-04-03 untuk 3 April 2026 dan gunakan urutan tahun, bulan, hari di seluruh kolom. Angka 03/04/2026 saja juga bisa berarti 4 Maret.'],
        ['Apakah file TSV juga bisa diekspor?', 'Ya. Buka file TSV, pilih Excel · XLSX, lalu buka “Ubah kolom yang dipilih menjadi angka”. Masukkan huruf kolom yang akan dihitung, misalnya C, D.'],
      ],
    },
  },
  nl: {
    ...documentGuides('nl'),
    'csv-to-excel': {
      ...csv, updated, labels: labels.nl,
      title: 'CSV omzetten naar Excel met behoud van voorloopnullen | FellowEra',
      description: 'Maak een XLSX-bestand van je CSV in de browser. Bewaar artikelnummers als tekst en controleer of Excel bedragen met een decimale komma kan optellen.',
      sections: [
        {
          heading: 'Van een CSV met puntkomma’s naar een Excel-bestand',
          paragraphs: ['Bij een kassa-export geeft de puntkomma vaak de grens tussen twee velden aan. De komma in 4,95 hoort bij de prijs. Controleer beide tekens voordat je de omzet optelt.'],
          steps: [
            'Open het oorspronkelijke CSV-bestand. Controleer bij “Tabel exporteren” of Excel · XLSX is gekozen.',
            'Kies “Hele werkblad” of geef bij “Celbereik” alleen de tabel op, bijvoorbeeld A2:C48 als de eerste regel een rapporttitel bevat.',
            'Laat “Getal en datum als kolomtypen voorstellen” aanstaan. Vink “Eerste rij bevat kolomkoppen” aan als het gekozen bereik met de veldnamen begint.',
            'Kies bij “Decimaalteken” de optie 1,23. Laat de bedragen als “Getal” staan. Krijg je een voorstel voor een artikelnummer, kies dan “Tekst”.',
            'Klik op “Export downloaden” en open het XLSX-bestand in Excel.',
          ],
        },
        {
          heading: 'Controleer de kassabon van twee artikelen',
          paragraphs: [
            'Sla deze regels op als bon.csv en open het bestand hier. De prijzen horen in kolom C te staan. De twee artikelnummers verschillen alleen in het aantal tekens.',
            'Controleer of A2 nog 0008 bevat en A3 precies 8. Typ =C2+C3 in C4. Het totaal is 7 euro. In Excel kun je vervolgens voor de prijskolom de valutanotatie met twee decimalen kiezen.',
          ],
          example: 'Artikel;Omschrijving;Prijs\n0008;Notitieboek;4,95\n8;Potloodset;2,05',
        },
        {
          heading: 'Als een huisnummer een extra kolom oplevert',
          paragraphs: ['Gebruikt je CSV komma’s tussen de velden, zet dan een adres zoals "Markt 4, Delft" in dubbele aanhalingstekens. Controleer ook de regels met een toevoeging. Een extra komma op één regel kan de prijs van die bestelling een kolom opschuiven.'],
        },
        {
          heading: 'Controleer of artikel 0008 echt vier tekens telt',
          paragraphs: ['Typ in een lege cel van de Nederlandse Excel-versie =LENGTE(A2). De uitkomst hoort 4 te zijn. Staat er 1, kijk dan naar de formulebalk. Met een getalnotatie kan een losse 8 er in de cel toch uitzien als 0008.'],
        },
      ],
      faq: [
        ['Waarom staat kolom A niet bij de voorstellen?', 'Alleen kolommen die als getal of datum herkend zijn, krijgen een keuzelijst. De waarde 0008 zorgt ervoor dat de artikelkolom in het voorbeeld tekst blijft.'],
        ['Hoe behoud ik de laatste nul in 7,40?', 'Kies “Tekst” als de schrijfwijze exact moet blijven. Wil je prijzen optellen, laat ze dan als getal staan en stel in Excel twee decimalen in.'],
        ['Wat als er al nullen verdwenen zijn?', 'Bekijk de CSV in een teksteditor. Staat daar 0008, gebruik dan die versie voor de omzetting. Staat er alleen 8, zoek dan het volledige nummer op in je artikelbestand.'],
        ['Waarom wordt 03/04/2026 geen datum?', 'Zonder andere aanwijzingen kan dit 3 april of 4 maart betekenen. Schrijf voor 3 april 2026 de waarde 2026-04-03 en gebruik dezelfde volgorde in de hele kolom.'],
      ],
    },
    'search-pdf': {
      ...pdf, updated, labels: labels.nl,
      title: 'Tekst zoeken in een PDF en alle vindplaatsen bekijken | FellowEra',
      description: 'Zoek in je browser naar een woord, zin of factuurnummer in een PDF. Ga naar de juiste pagina en controleer of scans ook doorzoekbaar zijn.',
      sections: [
        {
          heading: 'Zo vind je de opzegtermijn in een huurcontract',
          paragraphs: ['Met “huur” vind je vaak tientallen bepalingen. Begin met “opzegtermijn”. Controleer ook wie er in de bepaling wordt genoemd. Voor de verhuurder kan een andere termijn gelden dan voor de huurder.'],
          steps: [
            'Open de PDF en typ opzegtermijn in het zoekvak.',
            'Klik op “Zoeken” en kies een pagina uit de resultaten.',
            'Lees ook de zin vóór de markering. Daar staat vaak op wie de regel van toepassing is.',
            'Ga met “Volgend resultaat” en “Vorig resultaat” de overige vindplaatsen langs. Kijk ook in eventuele bijlagen.',
          ],
        },
        {
          heading: 'Zoek een factuurnummer met een extra spatie',
          paragraphs: [
            'Bij het kopiëren uit een PDF kan er tussen twee cijfers een spatie verschijnen. Zet “Spaties negeren” aan en zoek naar NL-5082. Met de tekst hieronder vind je de eerste twee regels. Op de derde regel ontbreekt het koppelteken.',
          ],
          example: 'Bladzijde 2    NL-5082\nBladzijde 6    NL-50 82\nBladzijde 9    NL5082',
        },
        {
          heading: 'Controleer het bereik van de zoekopdracht',
          paragraphs: ['Let op waarschuwingen over pagina’s zonder selecteerbare tekst of met gedeeltelijk uitgelezen tekst. Probeer op zo’n pagina een woord te selecteren. Bij een ingescande bijlage kun je, als die optie verschijnt, “Gescande pagina’s doorzoekbaar maken” kiezen en de taal voor tekstherkenning controleren. Vergelijk bedragen daarna met de scan.'],
        },
        {
          heading: 'Controleer of een bijlage de termijn wijzigt',
          paragraphs: ['Zoek na de eerste treffer ook op “aanvulling” en “wijziging”. Noteer bij iedere termijn het artikelnummer, de datum en de partij die wordt genoemd. Zo kun je de bepaling in het contract naast de tekst in de bijlage leggen.'],
        },
      ],
      faq: [
        ['Hoe zoek ik op “huur” zonder “huurprijs” mee te nemen?', 'Zet “Hele woorden” aan. Wil je ook samenstellingen zoals “huurverhoging” zien, zet die optie dan weer uit.'],
        ['Waarom zijn er vijf resultaten op twee pagina’s?', 'De lijst groepeert vindplaatsen per pagina. Een pagina met vier markeringen staat één keer in de lijst. Gebruik de pijlen om de vier passages afzonderlijk te bekijken.'],
        ['Kan ik zonder muis zoeken?', 'Druk in de lezer op Ctrl+F of op de Mac op Command+F. Gebruik in het zoekvak Enter voor de volgende vindplaats en Shift+Enter voor de vorige.'],
        ['Hoe zoek ik naar een naam als ik het accent niet weet?', 'Zet “Accenten negeren” aan en zoek bijvoorbeeld op Rene om ook René te vinden. Controleer de achternaam voordat je de passage overneemt.'],
      ],
    },
  },
  ja: {
    ...documentGuides('ja'),
    'csv-to-excel': {
      ...csv, updated, labels: labels.ja,
      title: 'CSV を Excel に変換して郵便番号の先頭の 0 を残す | FellowEra',
      description: 'ブラウザで CSV から Excel 用の XLSX ファイルを作成。郵便番号や会員番号の先頭の 0 を残し、日付や数量が正しく変換されたかを確認できます。',
      sections: [
        {
          heading: '発送先リストを Excel で使えるようにする',
          paragraphs: ['郵便番号は 7 桁のまま残し、発送数は合計できるようにします。先頭の 0 が消えるのを防ぐため、発送システムから出力した元の CSV を用意してください。'],
          steps: [
            'CSV を開き、「表をエクスポート」で Excel · XLSX を選びます。',
            '一覧をすべて出力する場合は「シート全体」を選びます。先頭に集計期間などがある場合は「セル範囲」で A3:D50 のように見出し行から指定します。',
            '「数値型と日付型を提案」をオンにし、選んだ範囲の先頭が項目名なら「1 行目を見出しにする」をオンにします。',
            '発送数の候補は「数値」のままにします。会員番号などが候補に出た場合は「文字列」に変更します。',
            '「出力ファイルをダウンロード」を押し、Excel で開きます。',
          ],
        },
        {
          heading: '札幌と東京への発送数を確かめる',
          paragraphs: [
            '次の 3 行を UTF-8 で保存し、拡張子を .csv にして試せます。A2 の郵便番号は 0600001、B2 の会員番号は 0012 のままです。B3 の 12 と区別できることを確認してください。',
            'D4 に =D2+D3 と入力すると発送数の合計は 7 になります。発送日の表示を変えたい場合は Excel で C 列の日付の表示形式を指定してください。',
          ],
          example: '郵便番号,会員番号,発送日,発送数\n0600001,0012,2026-04-02,3\n1000001,12,2026-04-03,4',
        },
        {
          heading: '日本語が文字化けするとき',
          paragraphs: ['変換前の画面で宛名と住所を確認します。すでに文字が崩れている場合は、出力元の設定で文字コードを UTF-8 にして CSV を出し直してください。文字化けした状態で上書きすると元の漢字を復元できないことがあります。'],
        },
        {
          heading: '表示だけでなく値の桁数を確認する',
          paragraphs: ['空いているセルに =LEN(A2) と入力します。札幌の郵便番号 0600001 なら結果は 7 です。表示形式で 0 を補っただけなら、数式バーには短い数値が表示されます。会員番号も 0012 と 12 が別の値になっているか確認します。'],
        },
      ],
      faq: [
        ['郵便番号が変換候補に出ないのはなぜですか？', '候補には数値や日付として扱える列だけが表示されます。「郵便番号」という見出しの列は文字列として残るので、そのまま出力できます。'],
        ['金額の 12,800 が 2 列に分かれました。どう直せますか？', '区切り文字がカンマの CSV では、金額を 12800 と書くと計算に使えます。桁区切りは変換後に Excel の表示形式で設定します。'],
        ['消えてしまった先頭の 0 を戻せますか？', 'テキストエディターで元の CSV を開いてください。すでに 12 と記録されている場合、元が 012 か 0012 かは判定できません。会員台帳で照合してください。'],
      ],
    },
    'search-pdf': {
      ...pdf, updated, labels: labels.ja,
      title: 'PDF 内の文字を検索して該当ページに移動 | FellowEra',
      description: 'ブラウザで PDF のキーワードや品番を検索。空白が入った文字列を探す方法や、スキャンしたページを文字認識する手順も紹介します。',
      sections: [
        {
          heading: '取扱説明書で交換手順を探す',
          paragraphs: ['フィルターの交換時期を調べるなら、まず「交換の目安」で検索します。「フィルター」だけでは、お手入れ方法や部品一覧にも多数の候補が出ます。'],
          steps: [
            'PDF を開き、検索欄に「交換の目安」と入力して「検索」を押します。',
            '検索結果からページを選び、強調表示された箇所の前後を読みます。',
            '「次の検索結果」と「前の検索結果」で同じページ内の候補も確認します。',
            '見つからない場合は「交換」だけで検索し、「交換時期」「交換頻度」といった表現も探します。',
          ],
        },
        {
          heading: '品番の途中に空白がある場合',
          paragraphs: ['「空白を無視」をオンにして AB-120 を検索すると、下の例では 3 ページと 8 ページが該当します。12 ページの品番にはハイフンがないため、AB120 でもう一度検索してください。'],
          example: '3 ページ    AB-120\n8 ページ    AB-1 20\n12 ページ   AB120',
        },
        {
          heading: 'スキャンした保証書だけ検索できない場合',
          paragraphs: ['本文で検索できても、巻末の保証書は画像で貼り付けられている場合があります。該当ページの文字を選択できるか確認します。「スキャンしたページを検索可能にする」が表示されたら、認識言語を確認して文字認識（OCR）を行います。品番の O と 0 は原本と照合してください。'],
        },
        {
          heading: '旧型と新型で同じ品番が出てきたら',
          paragraphs: ['交換部品の一覧と作業手順に同じ品番が出る場合があります。該当ページの上部にある対象機種と、図の下にある注記を確認します。改訂版を見比べるときは、ページ番号と一緒に説明書の版も控えてください。'],
        },
      ],
      faq: [
        ['日本語の一部だけを検索できますか？', '「単語全体に一致」をオフにして、探したい箇所の漢字を数文字入力します。縦書きや段組みで長い文が見つからない場合にも有効です。'],
        ['英字の大文字と小文字を区別できますか？', '「大文字と小文字を区別」をオンにします。例えば mA と MA のように、大文字にすると意味が変わる単位を調べるときに使えます。'],
        ['ページ数より検索件数が多いのはなぜですか？', '結果はページごとにまとまります。同じページに 3 か所ある場合、一覧には 1 ページ分が表示されます。検索欄で Enter を押すと次の箇所に進み、Shift+Enter で戻れます。'],
      ],
    },
  },
  'pt-br': {
    ...documentGuides('pt-br'),
    'csv-to-excel': {
      ...csv, updated, labels: labels['pt-br'],
      title: 'Converter CSV para Excel sem perder os zeros do CEP | FellowEra',
      description: 'Converta CSV em XLSX no navegador. Mantenha os oito dígitos do CEP, confira valores com vírgula decimal e some os fretes no Excel.',
      sections: [
        {
          heading: 'Como levar uma lista de entregas para o Excel',
          paragraphs: ['Um CEP de São Paulo pode começar com zero. Para conferir o custo das entregas por bairro, mantenha o CEP como texto e use números na coluna de frete. Comece pelo CSV original da transportadora.'],
          steps: [
            'Abra o CSV. Em “Exportar tabela”, selecione Excel · XLSX.',
            'Escolha “Planilha inteira” ou use “Intervalo de células” para deixar de fora as linhas de observações acima do cabeçalho.',
            'Ative as sugestões de tipos de dados. Marque “A primeira linha é o cabeçalho” se o intervalo começar com os nomes das colunas.',
            'Para valores como 18,90, escolha 1,23 em “Separador decimal”. Deixe o frete como “Número”. Se houver uma sugestão para o código do pedido, escolha “Texto”.',
            'Clique em “Baixar arquivo exportado” e confira o resultado no Excel.',
          ],
        },
        {
          heading: 'Confira o CEP e a soma de dois fretes',
          paragraphs: [
            'Salve as três linhas abaixo em entregas.csv. O ponto e vírgula separa os campos e a vírgula separa os reais dos centavos. Ao abrir o XLSX, confira se A2 contém 01001000 e se a coluna B distingue 007 de 7.',
            'Em C4, digite =C2+C3. O total deve ser R$ 30,00. Se o Excel mostrar 30, aplique o formato de moeda com duas casas decimais.',
          ],
          example: 'CEP;Pedido;Frete\n01001000;007;18,90\n20040002;7;11,10',
        },
        {
          heading: 'O que fazer quando o frete fica como texto',
          paragraphs: ['Procure células como “a combinar” ou “R$ 18,90” misturadas com valores simples. Em uma cópia, separe as observações em outra coluna, mantenha os valores em reais sem o símbolo e confira a vírgula decimal. Deixe em branco um frete que ainda depende de cotação.'],
        },
        {
          heading: 'Confira se o CEP continua com oito dígitos',
          paragraphs: ['Na planilha do exemplo, clique em A2 e leia o valor na barra de fórmulas. O CEP deve começar com 0. Em uma célula livre, use =NÚM.CARACT(A2) no Excel em português para confirmar o resultado 8. Um formato visual de oito casas pode esconder a perda do zero no valor real.'],
        },
      ],
      faq: [
        ['Por que o CEP não aparece nas sugestões?', 'O conversor reconhece o cabeçalho CEP e preserva a coluna como texto. A lista exibe apenas as sugestões de número e data.'],
        ['Posso manter o hífen do CEP?', 'Sim. Quando o arquivo de origem contém 01001-000, a coluna permanece como texto. O conversor também preserva a grafia sem hífen quando ela já vem assim no arquivo.'],
        ['Como evitar confusão entre dia e mês?', 'Para 5 de junho de 2026, use 2026-06-05 em vez de depender da interpretação de 05/06/2026. Use a mesma ordem na coluna inteira.'],
        ['Posso retirar entregas repetidas?', 'Em “Limpar os dados exportados”, marque “Remover linhas duplicadas”. Confira se cada entrega tem uma referência própria. Duas viagens para o mesmo endereço podem ter fretes iguais.'],
      ],
    },
    'search-pdf': {
      ...pdf, updated, labels: labels['pt-br'],
      title: 'Pesquisar palavras e nomes em um PDF online | FellowEra',
      description: 'Busque nomes com ou sem acento, confira cada ocorrência no PDF e saiba como pesquisar uma lista digitalizada usando reconhecimento de texto.',
      sections: [
        {
          heading: 'Como procurar seu nome em uma lista de convocação',
          paragraphs: ['Se a lista tem centenas de páginas, comece pelo sobrenome menos comum. Depois confira o número de inscrição e o cargo na mesma linha. Outra pessoa pode ter o mesmo nome.'],
          steps: [
            'Abra o PDF no navegador e digite o sobrenome no campo de busca.',
            'Selecione “Ignorar acentos” se o edital usar grafias diferentes. Clique em “Buscar”.',
            'Escolha uma página nos resultados e verifique o título da lista. A classificação geral e o cadastro de reserva podem estar em páginas diferentes.',
            'Use “Próximo resultado” e “Resultado anterior” para conferir as demais ocorrências.',
          ],
        },
        {
          heading: 'Quando a lista traz João e Joao',
          paragraphs: ['Pesquise Joao com “Ignorar acentos” e “Palavras inteiras” ativados. Nas linhas abaixo, a busca encontra as inscrições 0102 e 0310. A palavra Joaozinho fica de fora. Confira qual número aparece no comprovante de inscrição.'],
          example: '0102    João Costa\n0310    Joao Martins\n0488    Joaozinho Alves',
        },
        {
          heading: 'Se a página do anexo for uma imagem',
          paragraphs: ['Tente selecionar uma palavra do anexo. Se a página vier de um scanner, procure a opção “Tornar pesquisáveis as páginas digitalizadas”. Confira o idioma antes de iniciar o reconhecimento de texto (OCR). Compare o número encontrado com a imagem para distinguir o algarismo 1 da letra I.'],
        },
        {
          heading: 'Desempate duas inscrições com o mesmo nome',
          paragraphs: ['Se houver dois João Costa, anote o número da primeira inscrição e pesquise 0102 com o zero inicial. Compare a coluna do cargo e o cabeçalho da lista. Uma página pode trazer o resultado preliminar e outra, uma retificação.'],
        },
      ],
      faq: [
        ['Como localizar um número com espaços no meio?', 'Ative “Ignorar espaços” e digite 12345 para incluir também 12 345. Se o edital usar 12-345, pesquise a versão com hífen separadamente.'],
        ['Por que aparecem três resultados em uma página?', 'A lista agrupa as ocorrências por página. Use as setas para ver cada trecho, inclusive quando o mesmo nome aparece no cabeçalho e no corpo da lista.'],
        ['Qual é o atalho para buscar no PDF?', 'Com o leitor ativo, pressione Ctrl+F ou Command+F no Mac. No campo de busca, Enter avança e Shift+Enter volta ao resultado anterior.'],
        ['Se a busca ficar vazia, meu nome está fora da lista?', 'Confira os avisos sobre páginas com texto incompleto ou ilegível. Tente outro sobrenome e verifique também se o PDF corresponde à versão mais recente da convocação.'],
      ],
    },
  },
  de: {
    ...documentGuides('de'),
    'csv-to-excel': {
      ...csv, updated, labels: labels.de,
      title: 'CSV in Excel umwandeln und führende Nullen behalten | FellowEra',
      description: 'Erstellen Sie im Browser eine XLSX-Datei aus einer CSV mit Semikolon. Behalten Sie Postleitzahlen als Text und prüfen Sie Beträge mit Dezimalkomma.',
      sections: [
        {
          heading: 'Eine Versandliste mit deutschen Postleitzahlen umwandeln',
          paragraphs: ['Für eine Auswertung nach Liefergebiet muss die Postleitzahl 01067 fünf Stellen behalten. Beim Porto möchten Sie dagegen die Summe bilden. Prüfen Sie deshalb vor dem Export, welche Spalten Excel als Zahlen übernehmen soll.'],
          steps: [
            'Öffnen Sie die ursprüngliche CSV-Datei und wählen Sie unter „Tabelle exportieren“ das Format Excel · XLSX.',
            'Belassen Sie die Auswahl bei „Gesamtes Blatt“. Für einen Ausschnitt wählen Sie „Zellbereich“ und geben zum Beispiel A2:C80 ein.',
            'Aktivieren Sie „Zahl und Datum als Spaltentypen vorschlagen“. Beginnt der Ausschnitt mit den Feldnamen, markieren Sie „Erste Zeile als Kopfzeile“.',
            'Wählen Sie bei „Dezimaltrennzeichen“ die Schreibweise 1,23. Lassen Sie das Porto als „Zahl“ stehen. Wählen Sie für vorgeschlagene Kundennummern „Text“.',
            'Klicken Sie auf „Export herunterladen“ und öffnen Sie die Arbeitsmappe in Excel.',
          ],
        },
        {
          heading: 'Zwei Sendungen nach Dresden und Berlin prüfen',
          paragraphs: [
            'Speichern Sie diese drei Zeilen als versand.csv. Das Semikolon trennt die Spalten. Das Komma bleibt jeweils Teil des Portobetrags.',
            'In der fertigen Datei sollte A2 den Wert 01067 enthalten. Geben Sie in C4 die Formel =C2+C3 ein. Für beide Sendungen ergibt sich ein Porto von 10 Euro. Stellen Sie in Excel das Währungsformat ein, um auch die Centstellen zu sehen.',
          ],
          example: 'PLZ;Ort;Porto\n01067;Dresden;4,85\n10115;Berlin;5,15',
        },
        {
          heading: 'Wenn Excel das Porto nicht addiert',
          paragraphs: ['Prüfen Sie in der CSV, ob einzelne Einträge wie „frei Haus“ zwischen den Beträgen stehen. Legen Sie dafür eine eigene Spalte an. Tragen Sie nur dann 0 ein, wenn der Versand tatsächlich kostenlos war. Ein noch unbekannter Betrag kann leer bleiben.'],
        },
        {
          heading: 'Führende Null oder nur ein Zahlenformat?',
          paragraphs: ['Geben Sie in einer freien Zelle =LÄNGE(A2) ein. Für die Dresdner Postleitzahl 01067 muss das Ergebnis 5 sein. Erscheint eine 4, prüfen Sie die Bearbeitungsleiste. Ein benutzerdefiniertes Zahlenformat kann eine fehlende Null in der Anzeige ergänzen.'],
        },
      ],
      faq: [
        ['Warum fehlt die PLZ in der Auswahlliste?', 'Der Konverter erkennt die Überschrift PLZ und belässt die Werte als Text. In der Liste stehen nur Vorschläge für Zahlen und Datumswerte.'],
        ['Kann ich eine bereits entfernte Null wiederherstellen?', 'Öffnen Sie die CSV mit einem Texteditor. Ist 01067 noch vorhanden, wandeln Sie diese Datei direkt um. Bei 1067 gleichen Sie die Anschrift mit den ursprünglichen Versanddaten ab.'],
        ['Wie gebe ich ein Datum eindeutig an?', 'Schreiben Sie für den 6. Mai 2026 den Wert 2026-05-06. Verwenden Sie diese Reihenfolge in der ganzen Spalte. Bei 06/05/2026 allein bleibt offen, ob der 5. Juni gemeint ist.'],
        ['Wie übernehme ich eine TSV-Datei?', 'Öffnen Sie die Datei und wählen Sie Excel · XLSX. Klappen Sie „Werte angegebener Spalten in Zahlen umwandeln“ auf und tragen Sie die Spaltenbuchstaben ein. Im Versandbeispiel wäre das C.'],
      ],
    },
    'search-pdf': {
      ...pdf, updated, labels: labels.de,
      title: 'PDF nach Wörtern und Rechnungsnummern durchsuchen | FellowEra',
      description: 'Durchsuchen Sie eine PDF im Browser. Springen Sie zu einzelnen Treffern, finden Sie Nummern mit Leerzeichen und prüfen Sie gescannte Belege.',
      sections: [
        {
          heading: 'Die Zahlungsfrist in einer PDF finden',
          paragraphs: ['Auf einer Rechnung mit angehängten Geschäftsbedingungen können mehrere Fristen stehen. Suchen Sie zuerst nach „zahlbar“ und prüfen Sie, ob sich der Abschnitt auf den Rechnungsbetrag oder auf einen Skontoabzug bezieht.'],
          steps: [
            'Öffnen Sie die PDF und geben Sie den Suchbegriff in das Suchfeld ein.',
            'Klicken Sie auf „Suchen“ und wählen Sie eine Seite in der Ergebnisliste.',
            'Lesen Sie die Zeilen vor und nach der Markierung. Achten Sie auf das Datum, ab dem die Frist läuft.',
            'Wechseln Sie mit „Nächster Treffer“ und „Vorheriger Treffer“ zwischen den Fundstellen. Prüfen Sie bei Bedarf auch „Zahlungsziel“ und „Fälligkeit“.',
          ],
        },
        {
          heading: 'Eine Rechnungsnummer mit Lücken abgleichen',
          paragraphs: ['Suchen Sie mit „Leerzeichen ignorieren“ nach RE-2407. In diesem Auszug finden Sie die Nummer auf Seite 1 und 4. Der Schrägstrich auf Seite 6 bleibt beim Vergleich erhalten. Prüfen Sie diese Nummer deshalb gesondert.'],
          example: 'Seite 1    RE-2407\nSeite 4    RE-24 07\nSeite 6    RE/2407',
        },
        {
          heading: 'Wenn die Suche einen sichtbaren Betrag überspringt',
          paragraphs: ['Versuchen Sie, die Ziffern auf der Seite zu markieren. Eine eingescannte Quittung kann als Bild in einer ansonsten durchsuchbaren Datei stecken. Wählen Sie „Gescannte Seiten durchsuchbar machen“, sofern angeboten, und prüfen Sie die Sprache der Texterkennung. Vergleichen Sie Komma und Centbetrag anschließend mit dem Scan.'],
        },
        {
          heading: 'Rechnung und Storno auseinanderhalten',
          paragraphs: ['Eine zweite Fundstelle für RE-2407 kann eine Stornorechnung sein. Prüfen Sie den Belegtyp über der Trefferzeile und den Betrag darunter. Suchen Sie dann gezielt nach „Storno“ und vergleichen Sie das Ausstellungsdatum beider Belege.'],
        },
      ],
      faq: [
        ['Wie schließe ich zusammengesetzte Wörter aus?', 'Aktivieren Sie „Ganze Wörter“. Bei der Suche nach „Preis“ bleibt dann „Einzelpreis“ außen vor. Für „Preise“ brauchen Sie eine eigene Suche.'],
        ['Wie springe ich mit der Tastatur zum nächsten Treffer?', 'Drücken Sie im Suchfeld Enter und für den Weg zurück Umschalt+Enter. Mit Strg+F oder auf dem Mac mit Command+F kehren Sie im PDF-Leser zum Suchfeld zurück.'],
        ['Wieso gibt es mehr Treffer als Seiten in der Liste?', 'Die Liste fasst Fundstellen nach Seiten zusammen. Steht die Nummer dreimal auf der ersten Seite, sehen Sie dort einen Seiteneintrag mit drei Treffern.'],
      ],
    },
  },
  'es-es': {
    'csv-to-excel': {
      ...csv, labels: labels['es-es'],
      title: 'Convertir CSV a Excel y conservar los ceros iniciales | FellowEra',
      description: 'Pasa de CSV a XLSX en el navegador. Mantén los códigos postales de cinco cifras y comprueba que Excel suma bien los importes con coma decimal.',
      sections: [
        {
          heading: 'Cómo pasar un listado de pedidos de CSV a Excel',
          paragraphs: ['Si agrupas los pedidos por código postal, perder el cero de 08001 puede impedir que encuentres la zona de reparto. Abre el CSV original y reserva el formato numérico para las cantidades y los importes.'],
          steps: [
            'Abre el CSV y elige Excel · XLSX en «Exportar tabla».',
            'Selecciona «Hoja completa». Si hay dos líneas de información antes de los encabezados, elige «Rango de celdas» y señala el intervalo, por ejemplo A3:C90.',
            'Activa «Sugerir qué columnas contienen números o fechas». Marca «La primera fila contiene los encabezados» si el intervalo empieza con los nombres de los campos.',
            'En «Separador decimal», elige 1,23 para los importes en euros con coma. Si aparece el número de pedido entre las sugerencias, selecciona «Texto».',
            'Pulsa «Descargar archivo exportado» y abre el libro en Excel.',
          ],
        },
        {
          heading: 'Prueba con dos envíos a Barcelona',
          paragraphs: [
            'Copia estas líneas en un archivo llamado pedidos.csv. El punto y coma separa los tres campos. La coma de 6,75 separa los euros de los céntimos.',
            'Comprueba que A2 conserva las cinco cifras y que B2 contiene 003 mientras B3 contiene 3. Al escribir =C2+C3 en C4, el resultado debe ser 10 euros. Puedes aplicar el formato de moneda para ver los dos decimales.',
          ],
          example: 'Código postal;Pedido;Portes\n08001;003;6,75\n08002;3;3,25',
        },
        {
          heading: 'Si la dirección se reparte entre dos columnas',
          paragraphs: ['En un CSV que usa comas entre campos, encierra la dirección completa entre comillas dobles, por ejemplo "Calle Mayor, 12". Revisa la fila siguiente antes de guardar. Si solo se desplazan los importes de algunas filas, busca comas dentro de direcciones o notas.'],
        },
      ],
      faq: [
        ['¿Por qué no aparece el código postal entre las sugerencias?', 'La cabecera «Código postal» identifica una columna que se conserva como texto. Solo verás sugerencias para las columnas que se pueden convertir a números o fechas.'],
        ['¿Cómo conservo un importe como 4,50?', 'Si quieres sumar los importes, mantenlos como números y aplica dos decimales en Excel. Si necesitas copiar la cadena exacta, selecciona «Texto» para esa columna.'],
        ['¿Cómo indico que 03/04/2026 es el 3 de abril?', 'Escribe 2026-04-03 en el CSV y sigue el mismo orden en toda la columna. Así evitas que se confunda con el 4 de marzo.'],
        ['¿Se pueden eliminar las filas repetidas?', 'Abre «Limpiar los datos antes de exportar» y marca «Quitar filas duplicadas». Incluye una referencia por envío si dos pedidos distintos pueden compartir dirección e importe.'],
      ],
    },
    'search-pdf': {
      ...pdf, labels: labels['es-es'],
      title: 'Buscar palabras, nombres y frases en un PDF online | FellowEra',
      description: 'Localiza un apellido con o sin tilde en un PDF, salta a cada coincidencia y comprueba si las páginas escaneadas necesitan reconocimiento de texto.',
      sections: [
        {
          heading: 'Cómo buscar un apellido en una lista de admitidos',
          paragraphs: ['Empieza por el apellido menos frecuente. Si el listado ordena los apellidos antes del nombre, buscar el nombre completo en el orden habitual puede dejar fuera la fila que necesitas.'],
          steps: [
            'Abre el PDF y escribe el apellido en el cuadro de búsqueda.',
            'Activa «Ignorar acentos» si la lista mezcla nombres con y sin tilde. Pulsa «Buscar».',
            'Selecciona una página de los resultados. Comprueba el número de solicitud y el encabezado de la tabla.',
            'Usa «Resultado siguiente» y «Resultado anterior» para recorrer las coincidencias. Fíjate en si la página corresponde a la lista provisional o a la definitiva.',
          ],
        },
        {
          heading: 'Cómo distinguir Martín de Martínez',
          paragraphs: ['Escribe Martin y activa «Ignorar acentos» y «Palabras completas». En este ejemplo aparecen las solicitudes 018 y 024. La 031 queda fuera porque el apellido continúa después de la n.'],
          example: '018    Martín Ruiz\n024    Martin Pérez\n031    Martínez Soto',
        },
        {
          heading: 'Qué hacer si falta una página en los resultados',
          paragraphs: ['Intenta seleccionar una palabra del anexo. Si se trata de una imagen, usa «Habilitar la búsqueda en páginas escaneadas» cuando esté disponible. Comprueba el idioma antes de iniciar el reconocimiento de texto (OCR) y contrasta el número de solicitud con el original. Revisa también los avisos de extracción parcial.'],
        },
      ],
      faq: [
        ['¿Cómo localizo un número con espacios intercalados?', 'Activa «Ignorar espacios». Al buscar EXP-0814 también encontrarás EXP-08 14. El guion sigue formando parte de la referencia.'],
        ['¿Por qué veo dos páginas si hay cuatro coincidencias?', 'La lista agrupa las coincidencias por página. Con las flechas puedes recorrer cada una, incluso si el mismo apellido se repite varias veces en la misma tabla.'],
        ['¿Qué atajo de teclado abre la búsqueda?', 'Con el lector activo, pulsa Ctrl+F o Command+F en el Mac. En el cuadro de búsqueda, pulsa Intro para avanzar y Mayús+Intro para volver.'],
      ],
    },
  },
  zh: {
    'csv-to-excel': {
      ...csv, labels: labels.zh,
      title: 'CSV 转 Excel，保留工号和编号开头的零 | FellowEra',
      description: '在浏览器中将 CSV 转成 XLSX 文件。按列核对工号、日期和金额，用具体例子检查前导零、中文显示和 Excel 求和结果。',
      sections: [
        {
          heading: '把报销明细转成 Excel，保留完整工号',
          paragraphs: ['工号 0016 和 16 可能属于两个人。请直接选取报销系统导出的原始 CSV。如果先用 Excel 打开再保存，文件里的前导零可能已经丢失。'],
          steps: [
            '打开 CSV，在“导出表格”中确认文件格式为 Excel · XLSX。',
            '保留“完整工作表”。如果前两行是报表标题和导出时间，可以选“指定单元格范围”，从列名所在行开始填写，例如 A3:D80。',
            '开启“建议数字和日期类型”。如果所选范围的第一行写着工号、日期等列名，勾选“首行是表头”。',
            '报销金额写成 26.50 时，“小数分隔符”选 1.23。金额列保留“数字”。如果某列编号被建议转成数字，改选“文本”。',
            '点击“下载导出文件”，在 Excel 中打开保存的 XLSX。',
          ],
        },
        {
          heading: '用两笔报销核对转换结果',
          paragraphs: [
            '把下面三行复制到文本编辑器，用 UTF-8 编码保存为报销.csv。第二行的英文逗号是备注的一部分，保留两侧的英文双引号，备注就会放在同一个单元格里。',
            '转换后，A2 应为 0016，A3 应为 16。检查两笔金额是否都在 D 列，再在 D4 输入 =D2+D3，合计应为 40 元。',
          ],
          example: '工号,日期,备注,金额\n0016,2026-04-03,"地铁,往返",26.50\n16,2026-04-05,公交,13.50',
        },
        {
          heading: '遇到中文乱码或金额无法求和时',
          paragraphs: [
            '先看导出前的表格预览。如果中文已经显示异常，回到生成报表的系统，选择 UTF-8 编码重新导出一份 CSV。保留原文件，方便核对人名和地址。',
            '如果金额列里混有“待审核”等文字，把状态移到单独一列，未知金额留空。将单位写进表头，例如“金额（元）”，再检查整列是否都采用相同的小数写法。',
          ],
        },
      ],
      faq: [
        ['工号没有出现在类型建议里，怎么办？', '建议列表只显示可以转换为数字或日期的列。以“工号”为表头的列会保留为文本，直接下载再核对即可。'],
        ['原文件里的编号只剩 16，还能自动补成 0016 吗？', '只凭 16 无法判断原来的位数。用文本编辑器检查原始 CSV，如果里面仍是 0016，就从该文件重新转换。否则需要查原系统的记录。'],
        ['为什么 03/04/2026 仍是文本？', '单看这个值，无法判断日期是 3 月 4 日还是 4 月 3 日。如果表示 4 月 3 日，写成 2026-04-03，并让整列采用相同的年月日顺序。'],
        ['怎样把制表符分隔的 TSV 转成 Excel？', '打开 TSV 后选择 Excel · XLSX，展开“将选定列转成数字”，输入需要计算的列字母。以上面的报销表为例，只需填 D。'],
      ],
    },
    'search-pdf': {
      ...pdf, labels: labels.zh,
      title: '在线搜索 PDF 文字，查找关键词和合同编号 | FellowEra',
      description: '在浏览器中搜索 PDF，跳到每处匹配并核对上下文。了解如何查找被空格拆开的编号，以及扫描件搜不到文字时怎样做 OCR 识别。',
      sections: [
        {
          heading: '怎么在合同里快速找到验收期限',
          paragraphs: ['直接搜“验收”可能会找到很多表格和附件。可以先搜“验收期限”，再看附近有没有“工作日”“自然日”等说法。计算截止日期前，先确认期限从交付当天还是收到通知后开始。'],
          steps: [
            '打开 PDF，在搜索框输入“验收期限”，点击“搜索”。',
            '在结果列表中选择一页，查看第一处高亮文字和前后条款。',
            '用“下一处匹配”和“上一处匹配”逐条核对，同一页出现多次也可以依次查看。',
            '如果没有找到完整短语，改搜“验收”，再查看小标题和相邻内容。也可以试试“交付后”或“签收之日”。',
          ],
        },
        {
          heading: '编号中间多了空格，怎样一次查到',
          paragraphs: ['打开“忽略空格”，再搜索 HT-0027。下面的第 2 页和第 5 页都能匹配。第 8 页没有连字符，需要另搜 HT0027。引用条款时，仍要以原页印出的编号为准。'],
          example: '第 2 页    HT-0027\n第 5 页    HT-00 27\n第 8 页    HT0027',
        },
        {
          heading: '正文能搜到，附件却搜不到',
          paragraphs: ['试着在附件上选中一段文字。有的合同正文带文字层，签字页和附件却是扫描图片。如果出现“让扫描页可搜索”，请核对识别语言后再运行文字识别（OCR）。对照原图检查字母 O 和数字 0、金额的小数点以及日期。', '留意搜索区关于页面读取不完整的提示。重要条款可能刚好落在这些页面上，最好再逐页看一遍。'],
        },
      ],
      faq: [
        ['为什么列表只有两页，却显示四处匹配？', '列表按页汇总。例如第 3 页有三处、第 7 页有一处，列表就只有两页。用箭头可以逐个查看第 3 页的三处内容。'],
        ['怎样只搜英文缩写 QA？', '同时打开“区分大小写”和“仅匹配完整词”，可以排除小写的 qa 和更长的编号 QA12。要查编号的一部分时，关掉“仅匹配完整词”。'],
        ['键盘能切换到下一处吗？', '在阅读器中按 Ctrl+F，Mac 上按 Command+F，定位到搜索框。在框内按 Enter 前往下一处，按 Shift+Enter 返回上一处。'],
        ['发送原 PDF 时，对方也会看到搜索高亮吗？', '搜索高亮只用于当前阅读。想保留标记，可以在 PDF 编辑器中给相关文字添加高亮，再下载标注后的副本。'],
      ],
    },
  },
};
