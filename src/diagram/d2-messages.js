export const d2Messages = {
  d2Syntax: ['D2 源码有误。请检查该行的名称、括号或连线。', 'Check the D2 source on this line, including names, braces and connections.'],
  d2Engine: ['本地 D2 排版暂不可用。请重新打开预览。', 'The local D2 layout is unavailable. Reopen the preview to try again.'],
  d2Timeout: ['D2 排版耗时过长。请拆分图稿后重试。', 'D2 layout took too long. Split the drawing and try again.'],
  d2Size: ['每个 D2 源文件最多 96 KB。请拆分图稿后重试。', 'Each D2 source can be up to 96 KB. Split the drawing and try again.'],
  d2Empty: ['这个 D2 图稿没有可打开的图形。', 'This D2 drawing has no shapes to open.'],
  d2Capacity: ['图稿超出单页容量。可减少这一页的图形、字段或连线。', 'This page has too many shapes, fields or connections. Reduce the page contents and try again.'],
  d2Pages: ['图稿包含太多页面。请拆分成几个文件。', 'The drawing has too many pages. Split it into several files.'],
  d2ExtraPages: ['已预览第一张图。可打开完整的 .d2 文件查看全部页面。', 'The preview shows the first drawing. Open the full .d2 file to use all pages.'],
  d2Shape: ['部分特殊图形已转换成可编辑的基本图形。', 'Some specialized shapes were converted to editable basic shapes.'],
  d2Style: ['部分视觉样式和特殊箭头已简化。', 'Some visual styles and special arrowheads were simplified.'],
  d2Label: ['部分富文本或超长标签已简化。', 'Some rich text or long labels were simplified.'],
  d2Resources: ['图中的外部图片或链接请在源文件中查看。', 'External images or links can be viewed in the source file.'],
  d2Ports: ['部分连线改为连接整个表格。请在预览中核对。', 'Some connections attach to their table outlines. Check them in the preview.'],
  d2Routes: ['部分曲线已转换为简化的可编辑路线。', 'Some curves were converted to simplified editable routes.'],
  d2Bounds: ['布局超出画布。请缩小源图或拆分后重试。', 'The layout exceeds the canvas. Reduce its size or split the source.'],
  sizes: ['部分尺寸已调整以适合画布。', 'Some sizes were adjusted to fit the canvas.'],
};

export function describeD2(t, { nodeCount, tableCount, fieldCount, edgeCount }) {
  return tableCount > 0 ? t(
    tableCount + ' 张表 · ' + fieldCount + ' 个字段 · ' + edgeCount + ' 条连线',
    tableCount + (tableCount === 1 ? ' table' : ' tables') + ' · ' + fieldCount + (fieldCount === 1 ? ' field' : ' fields') +
      ' · ' + edgeCount + (edgeCount === 1 ? ' connector' : ' connectors')) : t(
    nodeCount + ' 个节点 · ' + edgeCount + ' 条连线', nodeCount + (nodeCount === 1 ? ' node' : ' nodes') +
      ' · ' + edgeCount + (edgeCount === 1 ? ' connector' : ' connectors'));
}

export function describeD2Progress(t, phase) {
  if (phase === 'layout') return t('正在启动本地 D2 引擎并排版…', 'Starting the local D2 engine and laying out the drawing…');
  if (phase === 'objects') return t('正在准备可编辑图稿…', 'Preparing the editable drawing…');
  if (phase === 'preview') return t('正在本机准备预览…', 'Preparing the preview on this device…');
  return t('正在本地读取图稿…', 'Reading the drawing locally…');
}
