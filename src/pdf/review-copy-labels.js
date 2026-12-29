const kinds = {
  Highlight: ['高亮', 'Highlight'], Underline: ['下划线', 'Underline'], StrikeOut: ['删除线', 'Strikeout'],
  Squiggly: ['波浪线', 'Squiggly underline'], FreeText: ['文字批注', 'Text annotation'], Ink: ['手写笔迹', 'Ink'],
  Stamp: ['印章或签名', 'Stamp or signature'], Square: ['矩形', 'Rectangle'], Circle: ['椭圆', 'Ellipse'],
  Line: ['线条', 'Line'], Polygon: ['多边形', 'Polygon'], PolyLine: ['折线', 'Polyline'], Text: ['便签', 'Sticky note'],
};

export function reviewCopyLabel(kind) {
  return kinds[kind] ?? ['批注', 'Annotation'];
}

// A printed byline needs a noun ("Reply"), while the interface uses a verb for the same key.
function discussion(continued, [comment, reply, unnamed], [accepted, rejected, cancelled, completed, none, marked, unmarked]) {
  return { continued, comment, reply, unnamed, states: { accepted, rejected, cancelled, completed, none, marked, unmarked } };
}

const english = discussion(' (continued)', ['Comment', 'Reply', 'Unnamed reviewer'],
  ['Accepted', 'Rejected', 'Cancelled', 'Resolved', 'Reopened', 'Marked', 'Unmarked']);
const chinese = discussion('（续）', ['批注', '回复', '未署名'],
  ['已接受', '已拒绝', '已取消', '已解决', '重新打开', '已标记', '已取消标记']);

export function defaultReviewDiscussion(language) {
  return language === 'zh' ? chinese : english;
}

// These report languages fit the bundled print faces and the native left-to-right text path.
const spanish = discussion(' (continuación)', ['Comentario', 'Respuesta', 'Autor anónimo'],
  ['Aceptado', 'Rechazado', 'Cancelado', 'Resuelto', 'Reabierto', 'Marcado', 'Sin marcar']);
const reports = {
  'zh-Hant': discussion('（續）', ['註解', '回覆', '未署名'],
    ['已接受', '已拒絕', '已取消', '已解決', '已重新開啟', '已標記', '已取消標記']),
  fr: discussion(' (suite)', ['Commentaire', 'Réponse', 'Auteur anonyme'],
    ['Accepté', 'Rejeté', 'Annulé', 'Résolu', 'Rouvert', 'Marqué', 'Non marqué']),
  'es-ES': spanish, 'es-AR': spanish,
  'pt-PT': discussion(' (continuação)', ['Comentário', 'Resposta', 'Autor anónimo'],
    ['Aceite', 'Rejeitado', 'Cancelado', 'Resolvido', 'Reaberto', 'Marcado', 'Desmarcado']),
  'pt-BR': discussion(' (continuação)', ['Comentário', 'Resposta', 'Autor anônimo'],
    ['Aceito', 'Rejeitado', 'Cancelado', 'Resolvido', 'Reaberto', 'Marcado', 'Desmarcado']),
  vi: discussion(' (tiếp theo)', ['Nhận xét', 'Phản hồi', 'Người đánh giá ẩn danh'],
    ['Đã chấp nhận', 'Đã từ chối', 'Đã hủy', 'Đã giải quyết', 'Đã mở lại', 'Đã đánh dấu', 'Đã bỏ đánh dấu']),
  'fil-PH': discussion(' (karugtong)', ['Komento', 'Tugon', 'Walang pangalan'],
    ['Tinanggap', 'Tinanggihan', 'Kinansela', 'Nalutas', 'Muling binuksan', 'Minarkahan', 'Inalis ang marka']),
  'ms-MY': discussion(' (sambungan)', ['Komen', 'Balasan', 'Pengulas tanpa nama'],
    ['Diterima', 'Ditolak', 'Dibatalkan', 'Diselesaikan', 'Dibuka semula', 'Ditandai', 'Tidak ditandai']),
  de: discussion(' (Fortsetzung)', ['Kommentar', 'Antwort', 'Anonym'],
    ['Angenommen', 'Abgelehnt', 'Abgebrochen', 'Erledigt', 'Wieder geöffnet', 'Markiert', 'Nicht markiert']),
  it: discussion(' (continua)', ['Commento', 'Risposta', 'Autore anonimo'],
    ['Accettato', 'Rifiutato', 'Annullato', 'Risolto', 'Riaperto', 'Contrassegnato', 'Non contrassegnato']),
  ja: discussion('（続き）', ['コメント', '返信', '匿名'],
    ['承認済み', '却下済み', 'キャンセル済み', '解決済み', '再開', 'マークあり', 'マークなし']),
  ko: discussion(' (계속)', ['댓글', '답글', '익명'],
    ['수락됨', '거부됨', '취소됨', '해결됨', '다시 열림', '표시됨', '표시 해제됨']),
  id: discussion(' (lanjutan)', ['Komentar', 'Balasan', 'Peninjau anonim'],
    ['Diterima', 'Ditolak', 'Dibatalkan', 'Diselesaikan', 'Dibuka kembali', 'Ditandai', 'Tidak ditandai']),
  ru: discussion(' (продолжение)', ['Комментарий', 'Ответ', 'Автор не указан'],
    ['Принято', 'Отклонено', 'Отменено', 'Решено', 'Открыто повторно', 'Отмечено', 'Без отметки']),
  tr: discussion(' (devamı)', ['Yorum', 'Yanıt', 'Anonim'],
    ['Kabul edildi', 'Reddedildi', 'İptal edildi', 'Çözüldü', 'Yeniden açıldı', 'İşaretlendi', 'İşaret kaldırıldı']),
  nl: discussion(' (vervolg)', ['Opmerking', 'Reactie', 'Anonieme beoordelaar'],
    ['Geaccepteerd', 'Afgewezen', 'Geannuleerd', 'Opgelost', 'Heropend', 'Gemarkeerd', 'Niet gemarkeerd']),
  pl: discussion(' (ciąg dalszy)', ['Komentarz', 'Odpowiedź', 'Autor anonimowy'],
    ['Zaakceptowano', 'Odrzucono', 'Anulowano', 'Rozwiązano', 'Otwarto ponownie', 'Oznaczono', 'Usunięto oznaczenie']),
  uk: discussion(' (продовження)', ['Коментар', 'Відповідь', 'Автора не вказано'],
    ['Прийнято', 'Відхилено', 'Скасовано', 'Вирішено', 'Відкрито повторно', 'Позначено', 'Без позначки']),
  sw: discussion(' (inaendelea)', ['Maoni', 'Jibu', 'Mhakiki asiyejulikana'],
    ['Imekubaliwa', 'Imekataliwa', 'Imeghairiwa', 'Imetatuliwa', 'Imefunguliwa tena', 'Imewekewa alama', 'Haina alama']),
};

export function reviewSummaryCopy(t, locale) {
  if (!Object.hasOwn(reports, locale)) return undefined;
  return {
    locale, ...reports[locale],
    title: locale === 'zh-Hant' ? '審閱摘要' : t('审阅摘要', 'Review summary'),
    page: t('第 {page} 页', 'Page {page}'),
    labels: Object.fromEntries(Object.entries(kinds).map(([kind, value]) => [kind, t(...value)])),
    annotation: t(...reviewCopyLabel(null)),
  };
}
