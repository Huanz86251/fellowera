export const replacementOrderNotice = ['此文件的部分替换文字在复制或提取时可能排到页尾。',
  'Some replacements in this file may appear at the end of the page when copied or extracted.'];
export const retainedReadingTags = ['已保留原阅读标签。', 'The original reading tags were preserved.'];
export const originalTextComparisonLabels = { section: ['原文修改预览', 'Text edit preview'], copy: ['修改后', 'Edited'],
  divider: ['原页与修改后页面的分界', 'Original and edited page divider'] };

const sourceMessages = {
  encrypted: ['请用未加密的 PDF 修改原文。', 'Use an unencrypted PDF to edit the original text.'],
  signed: ['此 PDF 有数字签名。请保留已签署的原件。', 'This PDF is digitally signed. Keep the signed original.'],
  xfa: ['动态 XFA 表单中的原文目前无法修改。', 'Original text editing is unavailable in dynamic XFA forms.'],
  'too-large': ['原文修改支持不超过 128 MiB 的 PDF。', 'Original text editing supports PDFs up to 128 MiB.'],
};

const translations = {
  'Unchanged': '未改变',
  'Choose a font family for this PDF text.': '请为这段 PDF 文字选择字体。',
  'This font style cannot draw the selected PDF text. Try upright, regular sans serif.': '该字体样式无法显示所选文字。请尝试使用常规、正体的无衬线字体。',
  'The selected text already has this font and point size.': '所选文字已经使用此字体和字号。',
  'The requested font would overlap nearby page content. Try a smaller size or a narrower font.': '所选字体会与其他页面内容重叠。请减小字号或选择更窄的字体。',
  'The new text does not fit these lines. Shorten it or select more of this paragraph.': '新文字在这些行里放不下。请缩短内容，或多选几行同一段的文字。',
  'The paragraph needs more room. Shorten the wording or increase its width.': '页面内剩余空间不足。请缩短段落，或调宽换行区域。',
  'The new lines would overlap other page content. Shorten the paragraph or change its width.': '新段落会与页面上的其他内容重叠。请缩短段落，或调整宽度。',
  'The new lines would cover a link, note or form field. Try a shorter paragraph or use Text selection.': '新段落会盖住链接、批注或表单字段。请缩短段落，或用「选中文字」修改局部。',
  'This paragraph uses several text styles. Use Text selection to edit one part.': '这段内有不同的字体、字号或颜色。请用「选中文字」修改局部。',
  'This match uses several text styles. Edit it separately.': '这一处混用了不同的字体、字号或颜色。请单独编辑。',
  'Choose fewer lines or enter less text for one edit.': '请减少行数，或分次修改。',
  'Choose text within one paragraph or column.': '请选择同一段或同一列里的文字。',
  'This selection contains styled, hidden or tagged content that cannot be changed safely.': '这段内容含有特殊显示或辅助阅读标签。请缩小选择范围。',
  'This reading tag has shared or alternate text. Select another section.': '这段阅读标签含有共享内容或替代文字。请选择另一段。',
  'The selection crosses reading tags. Select one reading section at a time.': '选择范围跨越了不同阅读标签。请一次选择一个阅读段落。',
  'The PDF reading tags could not be verified. Try a different selection.': '无法核对这段文字的阅读标签。请调整选择范围。',
  'The new paragraph would leave its reading area. Shorten it or adjust its width.': '新段落会超出原阅读区域。请缩短内容或调整宽度。',
  'The text is inside a shared PDF object.': '这段文字位于共享内容中。请选择页面上的普通正文。',
  'The surrounding text would change. Narrow the selection and try again.': '这次修改会影响周围的文字。请缩小选择范围。',
  'The new text could not be verified after saving.': '无法核对生成后的文字。请换一段或缩短内容。',
  'The text selection changed. Select it again.': '所选文字已改变。请重新选择。',
  'This edit would alter the page geometry or annotations.': '这次修改会影响页面尺寸或批注。请选择其他文字。',
  'The original text processor stopped.': '原文修改中断。请重新生成预览。',
  'Original text editing supports PDFs up to 128 MiB.': '原文修改支持不超过 128 MiB 的 PDF。',
};

export function replacementIssue(t, error) {
  if (error === 'The surrounding text changed after saving.') error = 'The surrounding text would change. Narrow the selection and try again.';
  const missing = /^The PDF font could not draw these replacement text characters: (.+)$/u.exec(error) ??
    /^The PDF font cannot draw “(.+)”\.$/u.exec(error);
  if (missing) return t('当前 PDF 字体无法显示「{characters}」。', 'The PDF font cannot draw “{characters}”.', { characters: missing[1] });
  const labels = Object.hasOwn(sourceMessages, error) && sourceMessages[error];
  if (labels) return t(...labels);
  return Object.hasOwn(translations, error) ? t(translations[error], error) : null;
}

export function replacementMessageKeys() {
  return new Set([
    ...Object.values(originalTextComparisonLabels).map(([, english]) => english),
    ...Object.values(sourceMessages).map(([, english]) => english),
    ...Object.keys(translations),
    replacementOrderNotice[1],
    retainedReadingTags[1],
  ]);
}
