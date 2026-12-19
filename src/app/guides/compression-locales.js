// Editorial examples for the single-file compressor. The numbers describe
// upload allowances. An actual output size depends on the source document.
export default {
  'pt-br': {
    title: 'Comprimir PDF para envio com limite de 500 KB | FellowEra',
    description: 'Reduza o PDF no navegador e confira se o comprovante cabe no limite do cadastro. Compare os centavos, a data e os números antes de baixar.',
    sections: [
      {
        heading: 'Como enviar dois comprovantes quando o limite é de 500 KB',
        paragraphs: ['Veja se o cadastro aceita 500 KB por arquivo ou se a soma dos anexos precisa caber nesse espaço. Se o primeiro comprovante já ocupa 184 KB, sobram 316 KB para o segundo.'],
        steps: [
          'Abra o segundo PDF e escolha “Equilibrado”. Guarde o original para poder comparar outra versão.',
          'Em “Tamanho máximo do arquivo (opcional)”, digite 316 e selecione KB. Clique em “Preparar prévia”.',
          'Confira o tamanho da cópia. Na página do pagamento, use “Ampliar detalhes” para conferir o valor e a data.',
          'Se todos os dados estiverem legíveis, escolha “Baixar PDF compactado”. Confira a soma antes de anexar os arquivos.',
        ],
      },
      {
        heading: 'Quando o primeiro arquivo aparece com tamanho arredondado',
        paragraphs: ['Se o sistema mostrar o tamanho em bytes, faça a conta com esse valor. No exemplo abaixo, o primeiro arquivo passa um pouco de 184 KB. Para ficar dentro do limite, use 315 KB no segundo.'],
        comparison: {
          caption: 'Exemplo de um limite compartilhado',
          columns: ['Anexo', 'Tamanho em bytes'],
          rows: [['Limite total', '500.000'], ['Primeiro comprovante', '184.230'], ['Espaço disponível', '315.770']],
        },
      },
      {
        heading: 'Confira a vírgula no valor do recibo',
        paragraphs: ['Compare R$ 18,05 com o original. A vírgula pode sumir antes de os números perderem a nitidez. Se houver um aviso, teste a opção de maior qualidade sem limite de tamanho. Verifique o peso da nova cópia antes de enviá-la.'],
      },
    ],
    faq: [
      ['O arquivo tem uma assinatura digital. Posso compactá-lo?', 'Uma alteração pode invalidar a assinatura. Peça uma versão menor antes de assinar ou consulte o destinatário sobre outra forma de envio.'],
      ['Como reduzir vários PDFs sem juntar os comprovantes?', 'Use a compactação em lote quando precisar de uma cópia de cada documento. Se o limite for para todos os anexos juntos, some os tamanhos das cópias.'],
    ],
  },
  ja: {
    title: 'PDF を圧縮して応募書類を 2 MB 以内に収める | FellowEra',
    description: '履歴書と証明書をブラウザーで圧縮。添付容量の残りを計算し、写真や小さなふりがな、証明書の番号を元の PDF と見比べてから保存できます。',
    sections: [
      {
        heading: '履歴書と証明書を合わせて 2 MB 以内にするには',
        paragraphs: ['応募フォームの上限が「1 ファイルにつき 2 MB」か「合計 2 MB」かを確認します。合計で制限される場合は、先に履歴書の容量を引いてから証明書を圧縮します。'],
        comparison: {
          caption: '履歴書が 640 KB の場合',
          columns: ['項目', '容量'],
          rows: [['添付できる合計', '2,000 KB'], ['履歴書', '640 KB'], ['証明書に使える残り', '1,360 KB']],
        },
      },
      {
        heading: '証明書の小さな文字を確認する',
        paragraphs: ['ファイル一覧の表示は四捨五入されていることがあります。上の例では、少し余裕を持たせて 1,300 KB で試します。'],
        steps: [
          '元の証明書を開き、「バランス」を選びます。',
          '「最大ファイルサイズ（任意）」に 1300 と入力し、単位を KB にして「プレビューを作成」を押します。',
          '証明書番号が載っているページで「詳細を拡大」を選びます。境界線を動かし、「バ」と「パ」の違いや数字の 6 と 8 が分かるか見比べます。',
          '容量と文字の両方を確認してから「圧縮 PDF をダウンロード」を選びます。',
        ],
      },
      {
        heading: '履歴書の写真が粗くなったら',
        paragraphs: ['元のファイルに戻り、「高画質」で試します。文字だけのページと顔写真のあるページでは、同じ設定でも見え方が違います。上限を外した場合は、保存前に合計容量を計算し直します。'],
      },
    ],
    faq: [
      ['1 MB は何 KB として計算しますか？', 'このツールでは 1 MB は 1,000 KB です。提出先がバイト単位で指定しているときは、プレビューのバイト数で確認してください。'],
      ['画像を劣化させずに圧縮できますか？', '「画像を保持」を選ぶと、画像の画素を変えずに PDF の内部構造を整理します。すでに最適化されたファイルでは、容量がほとんど変わらないことがあります。'],
    ],
  },
  de: {
    title: 'PDF für ein Upload-Limit komprimieren | FellowEra',
    description: 'Verkleinern Sie eine gescannte Rechnung direkt im Browser. Prüfen Sie Dateigröße, Nachkommastellen und blasse Vermerke vor dem Download.',
    sections: [
      {
        heading: 'Eine gescannte Rechnung unter 1 MB bringen',
        paragraphs: ['Ein Portal verlangt weniger als 1 MB je Beleg. Bei einer strikten Grenze kann schon eine Datei mit genau 1.000.000 Byte scheitern. Versuchen Sie zunächst 990 KB und behalten Sie den Originalscan.'],
        steps: [
          'Öffnen Sie die Rechnung und wählen Sie „Ausgewogen“.',
          'Tragen Sie bei „Maximale Dateigröße (optional)“ den Wert 990 ein. Wählen Sie KB und dann „Vorschau erstellen“.',
          'Wechseln Sie zur Seite mit dem kleinsten Druck. Vergrößern Sie die Beträge über „Details vergrößern“ und bewegen Sie die Trennlinie über den Nettobetrag.',
          'Vergleichen Sie die tatsächliche Größe mit der Vorgabe und wählen Sie „Komprimiertes PDF herunterladen“.',
        ],
      },
      {
        heading: 'Drei Stellen, an denen der Scan lesbar bleiben muss',
        paragraphs: ['Prüfen Sie neben der gedruckten Summe auch schwache Bleistifteinträge und die Rückseite. Ein kaum sichtbarer Strich kann aus einer Gutschrift eine Forderung machen.'],
        comparison: {
          caption: 'Prüfstellen auf einer Beispielrechnung',
          columns: ['Eintrag', 'Worauf es ankommt'],
          rows: [['−12,50 €', 'Minuszeichen und Dezimalkomma'], ['Beleg 00816', 'Beide Nullen und die Schleifen der 8'], ['Geprüft am 07.04.', 'Blasse handschriftliche Ergänzung']],
        },
      },
      {
        heading: 'Wenn die Gutschrift kaum noch zu erkennen ist',
        paragraphs: ['Nutzen Sie beim entsprechenden Hinweis „Höhere Qualität ohne Größenlimit testen“. Vergleichen Sie beide Vorschauen. Prüfen Sie die neue Dateigröße erneut, da der zweite Versuch ohne das Ziel von 990 KB läuft.'],
      },
    ],
    faq: [
      ['Warum wird eine Rechnung aus dem Buchhaltungsprogramm kaum kleiner?', 'Text und Linien benötigen oft wenig Speicherplatz. Große Einsparungen sind vor allem bei hochauflösenden Scans und Fotos möglich.'],
      ['Wie behalte ich die Bildqualität bei?', 'Wählen Sie „Bilder beibehalten“. Dabei bleibt der Bildinhalt erhalten. Falls das Portal größere Dateien ablehnt, klären Sie, ob Sie Anhänge getrennt einreichen dürfen.'],
    ],
  },
  nl: {
    title: 'PDF verkleinen voor een bijlage met een limiet | FellowEra',
    description: 'Maak een gescande bouwtekening kleiner in je browser. Controleer maatlijnen en kleine cijfers in de voorvertoning en bekijk de bestandsgrootte.',
    sections: [
      {
        heading: 'Een bouwtekening als pdf van maximaal 2 MB versturen',
        paragraphs: ['Op een A3-tekening lijken de dikke buitenmuren vaak nog scherp als de dunne maatlijnen al zijn verdwenen. Zoek eerst een detail met een kleine maat en een onderbroken lijn. Gebruik dat detail om twee versies te vergelijken.'],
        steps: [
          'Open de originele pdf. Kies “Gebalanceerd” en vul bij “Maximale bestandsgrootte (optioneel)” 2 in. Kies MB.',
          'Klik op “Voorbeeld voorbereiden” en ga naar de plattegrond. Let op het aantal bytes van de kopie.',
          'Kies “Details vergroten”. Schuif de scheiding over de pijlen aan de uiteinden van de maatlijn.',
          'Zijn de cijfers en lijnen duidelijk en past de kopie binnen de limiet? Kies dan “Gecomprimeerde PDF downloaden”.',
        ],
      },
      {
        heading: 'Controleer ook de schaal en de revisie',
        paragraphs: ['Bij een gescande tekening kan een kleine letter in het titelblok verdwijnen. Controleer hetzelfde stukje in het origineel en de kopie. Loop bijvoorbeeld deze drie details na.'],
        comparison: {
          caption: 'Leesproef voor een plattegrond',
          columns: ['Op de tekening', 'Controle in de kopie'],
          rows: [['3,05 m', 'Is de komma nog zichtbaar?'], ['Schaal 1∶50', 'Kun je beide puntjes zien?'], ['Revisie B', 'Lijkt de B op een 8?']],
        },
      },
      {
        heading: 'Als een maatlijn wegvalt',
        paragraphs: ['Probeer de originele pdf opnieuw met “Hoge kwaliteit”. Haal voor deze vergelijking de limiet weg. Vallen ook dan lijnen weg, kies “Afbeeldingen behouden” en controleer hoeveel ruimte de kopie inneemt.'],
      },
    ],
    faq: [
      ['Waarom wordt een digitale lijntekening nauwelijks kleiner?', 'Losse lijnen en tekst nemen vaak minder ruimte in dan een scan. Het verkleinen van afbeeldingen heeft weinig effect als de pagina vooral uit lijnen bestaat.'],
      ['Geldt de limiet voor elke pagina?', 'De limiet geldt voor de hele pdf. Controleer bij meerdere tekeningen ook de pagina met de kleinste details.'],
    ],
  },
  vi: {
    title: 'Nén PDF xuống dưới 1 MB để nộp hồ sơ | FellowEra',
    description: 'Nén bản quét ngay trong trình duyệt. So sánh dấu tiếng Việt, số hồ sơ và chữ nhỏ trên từng trang trước khi tải bản PDF đã nén.',
    sections: [
      {
        heading: 'Nén hồ sơ hai trang xuống dưới 1 MB',
        paragraphs: ['Nếu cổng tiếp nhận yêu cầu tệp nhỏ hơn 1 MB, hãy thử mức 980 KB để chừa một khoảng trống. Giới hạn này áp dụng cho cả tệp, kể cả trang phụ lục.'],
        steps: [
          'Mở bản PDF gốc và chọn “Cân bằng”.',
          'Nhập 980 vào ô “Kích thước tệp tối đa (tùy chọn)”, chọn KB rồi bấm “Tạo bản xem trước”.',
          'Chuyển đến trang có chữ nhỏ nhất. Chọn “Phóng to chi tiết” và kéo vạch so sánh qua dòng họ tên.',
          'Kiểm tra số byte của bản mới. Nếu các dấu vẫn rõ và dung lượng đạt yêu cầu, bấm “Tải PDF đã nén”.',
        ],
      },
      {
        heading: 'Đọc lại dấu tiếng Việt trên bản quét',
        paragraphs: ['Trang đầu có thể rõ nhưng dấu ở trang thứ hai lại rất mờ. Hãy so sánh từng từ với bản gốc, nhất là khi giấy có nền xám hoặc chữ viết tay.'],
        comparison: {
          caption: 'Ba chi tiết dễ bị bỏ sót',
          columns: ['Dòng cần đọc', 'Chi tiết cần đối chiếu'],
          rows: [['Nguyễn Thị Mỹ', 'Dấu ngã và dấu nặng dưới chữ ị'], ['Mã số 00158', 'Hai số 0 ở đầu và hai vòng của số 8'], ['Điểm 8,5', 'Dấu phẩy giữa hai chữ số']],
        },
      },
      {
        heading: 'Nếu dấu bị nhòe sau khi nén',
        paragraphs: ['Khi có cảnh báo, hãy thử tăng chất lượng và bỏ giới hạn dung lượng. Kiểm tra lại dòng vừa bị nhòe rồi xem kích thước tệp mới. Bản rõ hơn có thể vượt mức 1 MB.'],
      },
    ],
    faq: [
      ['Có thể giữ nguyên ảnh trong tệp không?', 'Chọn “Giữ nguyên ảnh” để chỉ tối ưu cấu trúc PDF. Nếu phần lớn dung lượng nằm ở ảnh quét, tệp có thể chỉ giảm rất ít.'],
      ['Có cần gửi hồ sơ lên máy chủ để nén không?', 'Trình duyệt xử lý tệp ngay trên thiết bị. Sau khi tải bản nén về, bạn tự chọn tệp đó trên cổng tiếp nhận hồ sơ.'],
    ],
  },
};
