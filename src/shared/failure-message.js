// Preserve actionable error codes across local and worker boundaries. Older
// workers can supply just a string, so known legacy messages work too.
export function failureMessage(failure, t) {
  const message = typeof failure === 'string' ? failure : failure?.message;
  switch (failure?.code || failure?.issue || message) {
    case 'pdf-working-size':
    case 'The working PDF exceeds 128 MiB.':
      return t('工作中的 PDF 超过 128 MiB。', 'The working PDF exceeds 128 MiB.');
    case 'sheet-export-size':
    case 'The exported copy exceeds 160 MiB.':
      return t('导出的副本超过 160 MiB。', 'The exported copy exceeds 160 MiB.');
    case 'review-choice':
    case 'Choose how to apply this review item.':
      return t('请选择如何采纳此审阅项。', 'Choose how to apply this review item.');
    case 'review-line':
      return t('请在修改后的文件中为 {path}:{line} 的审阅批注选择一行。',
        'Choose a line in the resulting file for the review comment on {path}:{line}.',
        { path: failure.path, line: failure.line });
  }
  return message && t.resolveMessage?.(message);
}
