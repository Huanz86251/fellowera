const kinds = {
  Highlight: ['高亮', 'Highlight'], Underline: ['下划线', 'Underline'], StrikeOut: ['删除线', 'Strikeout'],
  Squiggly: ['波浪线', 'Squiggly underline'], FreeText: ['文字批注', 'Text annotation'], Ink: ['手写笔迹', 'Ink'],
  Stamp: ['印章或签名', 'Stamp or signature'], Square: ['矩形', 'Rectangle'], Circle: ['椭圆', 'Ellipse'],
  Line: ['线条', 'Line'], Polygon: ['多边形', 'Polygon'], PolyLine: ['折线', 'Polyline'], Text: ['便签', 'Sticky note'],
};

export function reviewCopyLabel(kind) {
  return kinds[kind] ?? ['批注', 'Annotation'];
}

// These report languages fit the bundled print faces and the native left-to-right text path.
const continuation = {
  'zh-Hant': '（續）', fr: ' (suite)', 'es-ES': ' (continuación)', 'es-AR': ' (continuación)',
  'pt-PT': ' (continuação)', 'pt-BR': ' (continuação)', vi: ' (tiếp theo)', 'fil-PH': ' (karugtong)',
  'ms-MY': ' (sambungan)', de: ' (Fortsetzung)', it: ' (continua)', ja: '（続き）', ko: ' (계속)',
  id: ' (lanjutan)', ru: ' (продолжение)', tr: ' (devamı)', nl: ' (vervolg)', pl: ' (ciąg dalszy)',
  uk: ' (продовження)', sw: ' (inaendelea)',
};

export function reviewSummaryCopy(t, locale) {
  const continued = continuation[locale];
  if (!continued) return undefined;
  return {
    locale, continued,
    title: locale === 'zh-Hant' ? '審閱摘要' : t('审阅摘要', 'Review summary'),
    page: t('第 {page} 页', 'Page {page}'),
    labels: Object.fromEntries(Object.entries(kinds).map(([kind, value]) => [kind, t(...value)])),
    annotation: t(...reviewCopyLabel(null)),
  };
}
