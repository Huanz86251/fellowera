// Each article follows one document from page selection to a check in Word.
export default {
  'pt-br': {
    title: 'Converter PDF em Word e conferir tabelas | FellowEra',
    description: 'Transforme páginas de uma proposta em DOCX editável. Compare os totais com o PDF e confira se as colunas vazias continuam no lugar certo.',
    sections: [
      {
        heading: 'Como levar só o orçamento de uma proposta para o Word',
        paragraphs: ['Uma proposta de seis páginas pode ter uma capa, duas páginas de preços e três de condições gerais. Para revisar o orçamento, comece pelas páginas 2 e 3. Isso facilita a conferência dos valores antes de mexer no texto.'],
        steps: [
          'Abra o PDF e digite 2-3 em “Páginas a converter”. Conte a capa como página 1.',
          'Se o orçamento veio do scanner, ative “Reconhecer texto em páginas e tabelas digitalizadas” e selecione o idioma do documento.',
          'Escolha “Converter e ver prévia”. Use “Mostrar PDF original” para comparar a primeira e a última linha de cada página.',
          'Clique em “Baixar documento do Word” e abra o DOCX. Confira os valores antes de editar a proposta.',
        ],
      },
      {
        heading: 'Confira o desconto que ficou em branco',
        paragraphs: ['Na linha do frete, o total precisa ficar debaixo de Total, mesmo sem desconto. No Word, clique entre o nome do item e o valor. Verifique se existe uma célula vazia nessa posição.'],
        comparison: {
          caption: 'Trecho de um orçamento em reais',
          columns: ['Item', 'Desconto', 'Total'],
          rows: [['Peças', '10,00', '90,00'], ['Frete', '', '12,50']],
        },
      },
      {
        heading: 'Como corrigir uma coluna deslocada',
        paragraphs: ['Se o PDF tiver texto selecionável e aparecer “Selecionar áreas das tabelas”, marque a tabela desde o cabeçalho até o frete. Deixe a legenda de fora. Confira as divisórias e escolha “Aplicar ao Word”. O total dos dois itens deve ser R$ 102,50.'],
      },
    ],
    faq: [
      ['A conversão cria fórmulas para os totais?', 'Não conte com fórmulas no arquivo convertido. Refaça os cálculos antes de enviar o orçamento revisado.'],
      ['Por que o texto mudou de página?', 'O Word ajusta as linhas à fonte e às margens. Para separar os blocos como no original, teste “Manter as quebras de página do original”.'],
    ],
  },
  de: {
    title: 'PDF in Word umwandeln und Absätze prüfen | FellowEra',
    description: 'Übernehmen Sie ausgewählte PDF-Seiten in eine bearbeitbare DOCX-Datei. Prüfen Sie Überschriften, Aufzählungen und die Lesereihenfolge in Word.',
    sections: [
      {
        heading: 'Ein Sitzungsprotokoll aus einer PDF in Word weiterbearbeiten',
        paragraphs: ['Das Anschreiben und die Anwesenheitsliste brauchen Sie für die nächste Sitzung nicht. Liegen die Beschlüsse auf den Seiten 3 bis 5, können Sie diesen Abschnitt einzeln übernehmen. Zählen Sie dabei auch das Deckblatt mit.'],
        steps: [
          'Öffnen Sie die PDF und geben Sie unter „Zu konvertierende Seiten“ den Bereich 3-5 ein.',
          'Bei einem Scan aktivieren Sie die Texterkennung für die Sprache des Protokolls. Wählen Sie „Konvertieren und Vorschau ansehen“.',
          'Wechseln Sie über „Original-PDF anzeigen“ zwischen dem Original und der Vorschau. Prüfen Sie, wo jeder neue Tagesordnungspunkt beginnt.',
          'Wählen Sie „Word-Datei herunterladen“. Öffnen Sie die DOCX-Datei und blenden Sie in Word über das Zeichen ¶ die Absatzmarken ein.',
        ],
      },
      {
        heading: 'Bleibt der zweite Beschluss ein eigener Absatz?',
        paragraphs: ['Im Beispiel beginnt jede Aufgabe mit „TOP“. Fügen Sie in Word am Ende der ersten Aufgabe einen kurzen Satz ein. Der zweite Tagesordnungspunkt sollte weiterhin in einem eigenen Absatz beginnen.'],
        example: 'TOP 4   Angebote bis 12. Mai einholen.\nTOP 5   Entwurf am 19. Mai vorlegen.',
      },
      {
        heading: 'Wenn eine Überschrift zur Listennummer wird',
        paragraphs: ['Öffnen Sie „Konvertierungseinstellungen ändern“ und probieren Sie die Umwandlung ohne automatische Rekonstruktion von Listen aus dem Seitenlayout. Vergleichen Sie die Nummern mit dem Original. Behalten Sie die feste Nummer eines Beschlusses bei, wenn andere Dokumente darauf verweisen.'],
      },
    ],
    faq: [
      ['Warum ist der Text im Scan nicht markierbar?', 'Manche PDFs enthalten nur Seitenbilder. Lassen Sie die Schrift erkennen und prüfen Sie anschließend besonders Datumsangaben, Namen und Umlaute.'],
      ['Kann ich das Deckblatt übernehmen und Seite 2 auslassen?', 'Geben Sie 1, 3-5 ein. Die Vorschau sollte das Deckblatt und die drei Seiten mit den Beschlüssen enthalten.'],
    ],
  },
  ja: {
    title: 'PDF を Word に変換して表と改ページを確認 | FellowEra',
    description: 'PDF の必要なページだけを編集可能な Word 文書に変換します。申込書の氏名欄や日付、空のセルを原本と比較し、スキャンした文字の読み違いも確認できます。',
    sections: [
      {
        heading: '案内文を除いて申込書だけを Word に変換する',
        paragraphs: ['1 ページ目が記入例、2 ページ目が申込書、3 ページ目が確認票なら、後ろの 2 ページだけを取り出せます。紙に印刷された番号ではなく、PDF の先頭から数えます。'],
        steps: [
          'PDF を開き、「変換するページ」に 2-3 と入力します。',
          '紙から取り込んだ場合は「スキャンしたページや表の文字を認識」を有効にし、日本語を選びます。',
          '「変換してプレビュー」を押し、「元の PDF を表示」で各欄の見出しと記入内容を比べます。',
          '「Word をダウンロード」を選び、保存した DOCX を Word で開きます。',
        ],
      },
      {
        heading: '郵便番号と日付の読み違いを見つける',
        paragraphs: ['次のような数字は、前後の文字を含めて原本と照らし合わせます。空欄がある行では、次の項目が左の列にずれていないかも確認します。'],
        comparison: {
          caption: '申込書で見落としやすい箇所',
          columns: ['記入例', '変換後の確認点'],
          rows: [['060-0001', '先頭の 0 とハイフンが残っているか'], ['令和 8 年 10 月 1 日', '10 月が 1 月に変わっていないか'], ['サトウ ケイ', '姓と名の区切りが分かるか']],
        },
      },
      {
        heading: '確認票を別のページから始める',
        paragraphs: ['「元の改ページを保持」を有効にして再度変換します。Word で住所欄に 1 行追加し、確認票の見出しが用紙の先頭に残るか、印刷プレビューで確認してください。'],
      },
    ],
    faq: [
      ['表の一部だけ列がずれる場合は？', '文字を選択できる PDF で「表の範囲を選択」が使える場合は、見出しと最終行を含めて範囲を指定します。列の区切りを確認して「Word に反映」を押します。'],
      ['元の PDF も書き換わりますか？', '変換結果は別の DOCX ファイルとして保存されます。記入内容を照合できるよう、元の PDF も保管してください。'],
    ],
  },
  nl: {
    title: 'PDF naar Word omzetten met bewerkbare tekst | FellowEra',
    description: 'Zet de gewenste pagina’s van een pdf om naar DOCX. Vergelijk een offerte met het origineel en controleer de volgorde van kolommen en bedragen.',
    sections: [
      {
        heading: 'Een offerte uit een pdf bewerken in Word',
        paragraphs: ['Stel dat een offerte op pagina 1 een samenvatting heeft, op pagina 2 een foto en op pagina 3 en 4 een prijslijst. Laat de foto weg als je alleen de tekst en de bedragen wilt bijwerken.'],
        steps: [
          'Open de pdf en vul bij “Te converteren pagina’s” de reeks 1, 3-4 in.',
          'Schakel bij een scan tekstherkenning in en kies de taal van de offerte.',
          'Klik op “Converteren en voorbeeld bekijken”. Kies “Oorspronkelijke PDF tonen” om de volgorde van de tekst aan beide kanten van de pagina te controleren.',
          'Klik op “Word-document downloaden”. Open het DOCX-bestand en wijzig één omschrijving bij wijze van proef.',
        ],
      },
      {
        heading: 'Blijft de prijs bij het juiste artikel staan?',
        paragraphs: ['Een lange omschrijving kan in de pdf twee regels beslaan. In Word hoort het tweede deel in dezelfde cel te staan. Controleer of de prijs bij de juiste rij blijft als de omschrijving langer wordt.'],
        comparison: {
          caption: 'Voorbeeld van een prijslijst',
          columns: ['Artikel', 'Omschrijving', 'Prijs'],
          rows: [['A-07', 'Beugel met twee bevestigingspunten', '€ 18,50'], ['A-08', 'Losse bout', '€ 1,25']],
        },
      },
      {
        heading: 'Een kopregel buiten de tabel houden',
        paragraphs: ['Kun je de tekst in de pdf selecteren? Kies dan, als die optie beschikbaar is, “Tabelgebieden selecteren”. Neem de kolomnamen mee en laat het offertenummer erboven buiten de selectie. Controleer de kolomgrenzen en kies “Toepassen op Word”.'],
      },
    ],
    faq: [
      ['Kan ik ook een papieren offerte omzetten?', 'Scan de offerte eerst als pdf. Laat de tekst herkennen en controleer daarna vooral de komma’s in prijzen en het verschil tussen een nul en de letter O.'],
      ['Hoe laat ik de prijslijst op een nieuwe pagina beginnen?', 'Probeer “Pagina-einden uit de bron behouden”. Controleer het resultaat nogmaals in Word zodra je lettertype of marges hebt aangepast.'],
    ],
  },
  vi: {
    title: 'Chuyển PDF sang Word và kiểm tra bảng điểm | FellowEra',
    description: 'Chọn trang PDF để chuyển thành tệp DOCX có thể chỉnh sửa. Đối chiếu dấu tiếng Việt, mã môn học và điểm số trên bản quét trước khi tải về.',
    sections: [
      {
        heading: 'Chuyển riêng hai trang bảng điểm sang Word',
        paragraphs: ['Nếu trang đầu là bìa, trang 2 và 3 là bảng điểm, hãy chọn đúng hai trang này trước. Với bản quét, nên thử trang có nhiều hàng nhất để xem điểm có nằm đúng cột hay không.'],
        steps: [
          'Mở PDF rồi nhập 2-3 vào ô “Các trang cần chuyển đổi”.',
          'Nếu trang là ảnh quét, bật “Nhận dạng văn bản trên trang quét và bảng quét” rồi chọn tiếng Việt.',
          'Bấm “Chuyển đổi và xem trước”. Chọn “Hiển thị PDF gốc” để đối chiếu từng hàng với bản gốc.',
          'Bấm “Tải tài liệu Word”. Mở tệp DOCX và thử đặt con trỏ vào từng ô điểm để kiểm tra cấu trúc bảng.',
        ],
      },
      {
        heading: 'Phân biệt ô trống với điểm 0',
        paragraphs: ['Ở hàng thứ hai trong ví dụ, cột lần 1 để trống. Điểm 7,5 thuộc lần 2. Nếu mất ô trống, điểm có thể bị đẩy sang trái một cột dù các chữ số đều đúng.'],
        comparison: {
          caption: 'Hai hàng dữ liệu mẫu',
          columns: ['Mã môn', 'Lần 1', 'Lần 2'],
          rows: [['MH001', '8,0', ''], ['MH002', '', '7,5']],
        },
      },
      {
        heading: 'Khi đường phân cách cắt qua điểm số',
        paragraphs: ['Với trang có thể chọn chữ, nếu công cụ cho phép chọn vùng bảng, hãy khoanh từ hàng tiêu đề đến hàng cuối. Đặt đường phân cách giữa hai cột điểm rồi chọn “Áp dụng vào Word”. Đối chiếu cả mã môn và dấu phẩy thập phân.'],
      },
    ],
    faq: [
      ['Vì sao có chữ bị sai dấu sau khi chuyển?', 'Mực nhạt và ảnh nghiêng có thể khiến phần nhận dạng bỏ sót dấu. Hãy so sánh họ tên với bản gốc và dùng bản quét rõ hơn nếu có.'],
      ['Có thể giữ mỗi học kỳ trên một trang riêng không?', 'Nếu PDF đã chia trang theo học kỳ, hãy thử “Giữ ngắt trang của tệp nguồn”. Kiểm tra lại bố cục trong Word sau khi đổi phông chữ hoặc lề.'],
    ],
  },
};
