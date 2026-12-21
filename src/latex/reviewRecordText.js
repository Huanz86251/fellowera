const singleLine = (text) => String(text).replace(/[\r\n\t]/g, ' ');

export function compileStatus(status, t) {
  return {
    verified: t('已采纳通过试编译的 PDF', 'Verified trial PDF applied'),
    failed: t('试编译失败后采纳源码', 'Source applied after a failed trial'),
    skipped: t('直接采纳源码，未试编译', 'Source applied without a trial'),
    unchanged: t('排版内容保持一致', 'No typesetting changes'),
    unconfirmed: t('已采纳源码，PDF 校验不可用', 'Source applied with PDF proof unavailable'),
  }[status];
}

export function recordText(entry, t) {
  const field = (label, value) => label + '  ' + singleLine(value);
  const lines = [
    t('FellowEra 审阅采纳记录 v1', 'FellowEra review application record v1'),
    field(t('采纳时间（UTC）', 'Applied (UTC)'), new Date(entry.time).toISOString()),
    field(t('记录编号', 'Record ID'), entry.id),
    field(t('项目', 'Project'), entry.title),
    ...(entry.name ? [field(t('记录名称', 'Record name'), entry.name)] : []),
    ...(entry.reviewer ? [field(t('审阅人', 'Reviewer'), entry.reviewer)] : []),
    ...(entry.approvedBy ? [field(t('采纳者', 'Approved by'), entry.approvedBy)] : []),
    field(t('送审编号', 'Request ID'), entry.requestId),
    field(t('原始送审稿 SHA-256', 'Original request SHA-256'), entry.requestSha256),
    field(t('主文件', 'Main document'), entry.main),
    field(t('编译器', 'Engine'), entry.engine),
    field(t('重建参考文献', 'Rebuild bibliography'), entry.rebuildBibliography ? t('是', 'Yes') : t('否', 'No')),
    field(t('编译结果', 'Build outcome'), compileStatus(entry.status, t)),
    field(t('排版源码 SHA-256', 'Typesetting source SHA-256'), entry.sourceSha256),
    ...(entry.pdfSha256 ? [field(t('已采纳 PDF 的 SHA-256', 'Applied PDF SHA-256'), entry.pdfSha256)] : []),
  ];
  const summary = entry.summary;
  if (summary) {
    lines.push('', t('通过试编译的诊断', 'Verified trial diagnostics'),
      field(t('试稿警告条目', 'Reported trial warnings'), summary.trialWarnings),
      field(t('用法数量有变化的引用键', 'Reference keys with changed use counts'), summary.referenceCount));
    if (summary.comparison === 'available') {
      lines.push(field(t('新增／消除／频次变化／保留的警告组', 'Warning groups added / cleared / count changed / retained'),
        [summary.added, summary.cleared, summary.frequency, summary.retained].join(' / ')));
      if (summary.engineChanged) lines.push(t('当前稿与试稿使用不同编译器。', 'The current and trial builds use different engines.'));
    } else lines.push(summary.comparison === 'limited'
      ? t('编译报告达到诊断上限。', 'A build report reached the diagnostic limit.')
      : t('当前稿没有成功的编译可供对照。', 'A successful baseline build was unavailable.'));
  }
  lines.push('', field(t('采纳的选择', 'Selected choices applied'), entry.acceptedCount + ' / ' + entry.choiceCount),
    field(t('修改的文件', 'Files changed'), entry.appliedFileCount),
    field(t('采纳的讨论变更', 'Discussion changes applied'), entry.discussionCount));
  const modes = { keep: t('保留当前稿', 'Keep'), manual: t('自定义', 'Manual'), accept: t('采纳', 'Accept') };
  const kinds = {
    file: t('文件', 'File'), text: t('文本', 'Text'), setting: t('设置', 'Setting'),
    thread: t('批注', 'Comment'), reply: t('回复', 'Reply'), status: t('讨论状态', 'Discussion status'),
  };
  for (const { kind, mode, key, path, line } of entry.choices) {
    lines.push('• ' + modes[mode] + ' · ' + kinds[kind] + ' · ' + singleLine(path || key) + (line ? ':' + line : ''));
  }
  if (entry.choices.length < entry.choiceCount) {
    const omitted = entry.choiceCount - entry.choices.length;
    lines.push(t('另有 {count} 项选择已计入总数。', 'Additional choices counted: {count}.', { count: omitted }));
  }
  if (entry.repairs.length) {
    lines.push('', field(t('诊断修复（试稿位置）', 'Guided repairs (trial locations)'), entry.repairCount));
    for (const repair of entry.repairs) {
      const name = repair.kind === 'replace' ? t('更正引用键', 'Replace key')
        : repair.kind === 'link' ? t('声明书目', 'Register bibliography') : t('保留原定义或文件', 'Keep original definition or file');
      const detail = repair.kind === 'replace' ? repair.key + ' → ' + repair.replacement : repair.library || repair.key;
      lines.push('• ' + name + ' · ' + singleLine(repair.path) + (repair.line ? ':' + repair.line : '')
        + (detail ? ' · ' + singleLine(detail) : ''));
      lines.push('  ' + (repair.kind === 'replace'
        ? field(t('本处改动／保留的同键用法', 'Literal use changed / other uses unchanged'), '1 / ' + (repair.uses - 1))
        : field(t('涉及的源码用法', 'Related literal uses'), repair.uses)));
    }
    if (entry.repairs.length < entry.repairCount) {
      const omitted = entry.repairCount - entry.repairs.length;
      lines.push(t('另有 {count} 项修复已计入总数。', 'Additional repairs counted: {count}.', { count: omitted }));
    }
  }
  return lines.join('\n') + '\n';
}
