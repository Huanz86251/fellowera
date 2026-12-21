const entries = {
  declaration: ['文件声明的标准', 'Declared standard', '核对交付方要求的版本，并在源文件导出时写入准确的标准声明。',
    'Confirm the version your recipient needs and use the matching export profile in the source application.'],
  encryption: ['文件加密', 'File encryption', '归档用 PDF/A 文件需要保持未加密。', 'PDF/A requires an unencrypted file.'],
  identifier: ['文件标识', 'File identifier', '归档要求源文件带有完整的文件标识对。', 'The selected archive profile requires a pair of file identifiers.'],
  xfa: ['动态表单', 'Dynamic forms', '当前检查要求 PDF 使用标准表单结构。请核对源文件中是否有 XFA 动态表单。',
    'This profile requires standard form structures. Check the source for a dynamic XFA form.'],
  color: ['归档颜色与色彩配置', 'Archive color and color profile', '确认页面颜色在不同设备和长期保存时能按设计呈现。',
    'Verify that page colors will render as intended on other devices and in long-term storage.'],
  'page-transparency-group': ['页面透明组', 'Page transparency groups',
    'PDF/A-1 不允许在页面字典中设置透明组。', 'PDF/A-1 does not allow transparency groups in page dictionaries.'],
  'paint-blend-mode': ['绘制时使用的混合模式', 'Blend modes used for painting',
    '所列页面在绘制时使用了 Normal 和 Compatible 之外的混合模式。PDF/A-1 仅允许这两种模式。',
    'The listed pages use a blend mode other than Normal or Compatible for painting. PDF/A-1 permits only those two modes.'],
  attachments: ['嵌入附件', 'Embedded files', '核对所选归档版本对附件格式与关联方式的要求。', 'Check the selected archive profile’s rules for embedded and associated files.'],
  scripts: ['文件中的脚本', 'Scripts in the file', '文档带有 JavaScript 动作，请按所选归档版本检查。', 'Review the document’s JavaScript actions against the selected archive profile.'],
  tags: ['文档结构标签', 'Document structure tags', '结构标签告诉阅读器哪里是标题、列表、正文和表格。',
    'Structure tags identify headings, lists, paragraphs and tables for readers.'],
  language: ['主要语言', 'Primary language', '核对默认语言，并检查多语言段落的标签是否带有正确语言。',
    'Confirm the default language and check language tags in multilingual passages.'],
  title: ['文档标题', 'Document title', '在 XMP 中填入能辨认文档用途的标题。', 'Set a descriptive title in the document’s XMP metadata.'],
  'display-title': ['标题显示设置', 'Show the document title', '将阅读器首选项设为显示文档标题。', 'Set the viewer preference to display the document title.'],
  'figure-description': ['插图说明', 'Figure descriptions', '检查图表和有意义的图片是否有足以传达信息的替代文字。',
    'Check whether meaningful images and charts have descriptions that convey the same information.'],
  'tag-coverage': ['标签检查范围', 'Tag coverage', '标签数量超出本机检查范围，建议从相应页面查阅。',
    'The document has more tags than this inspection could cover. Review its individual pages.'],
  'accessible-copy': ['辅助技术的读取权限', 'Assistive reading permission', '核对文件保护设置，让辅助技术能访问页面内容。',
    'Check the file protection settings so assistive technology can access the page content.'],
  'reading-order': ['阅读顺序', 'Reading order', '对照原页与标签顺序，确认跨栏段落、标题、表格和注释的先后。',
    'Compare the source page and tag sequence to review columns, headings, tables and notes.'],
  'table-headers': ['表头关联', 'Table headers'],
  'table-header-coverage': ['表格检查范围', 'Table inspection coverage', '部分表格过大或结构无法识别。缩小检查范围，或在原页上复核。',
    'Some table structures could not be checked in this range. Check a shorter range or review the original page.'],
  contrast: ['文字与背景对比度', 'Text and background contrast', '核对彩色文字、图片上的字及表格底色是否清楚易读。',
    'Check colored text, text over images and shaded table cells for readable contrast.'],
  fonts: ['字体嵌入', 'Embedded fonts', '交付时带上实际用于显示文字的字体，以保留接收方看到的效果。',
    'Embed fonts used to show text so the recipient can see the intended appearance.'],
  'partial-page': ['页面检查范围', 'Page inspection coverage', '以下页面还有未能完成检查的内容。', 'Some content on these pages could not be inspected.'],
  'document-unreadable': ['文件结构检查范围', 'Document structure coverage', '部分文件结构无法读取。页面仍可在预览中复核。',
    'Some document structures could not be read. The pages remain available for visual review.'],
  'image-text': ['只有图片的页面', 'Image-only pages', '确认扫描件有可读文字或准确的替代说明。', 'Check scans for readable text or accurate alternative descriptions.'],
  'tab-order': ['制表键跳转次序', 'Tab order', '用 Tab 键逐个访问链接与表单，确认跳转顺序与阅读顺序一致。',
    'Use Tab to visit links and fields and confirm they follow the intended order.'],
  'field-descriptions': ['表单字段说明', 'Form field descriptions', '确认表单控件有辅助技术可读的名称或说明。',
    'Confirm that assistive technology can read a meaningful name or description for each field.'],
  'widget-descriptions': ['表单控件说明', 'Form control descriptions'],
  'field-labels-ua2': ['表单控件标签', 'Form control labels', '逐个复核标签或控件说明是否讲清了该控件的用途。',
    'Review whether each control’s label or description explains its purpose.'],
  'field-description-coverage': ['表单字段检查范围', 'Form field coverage', '部分表单关系无法核对。页面仍可人工复核。',
    'Some form relationships could not be inspected. The pages are available for manual review.'],
  'widget-description-coverage': ['表单控件检查范围', 'Form control coverage', '部分控件关系无法核对。请在页面中复核。',
    'Some control relationships could not be inspected. Review them on the relevant pages.'],
};

export const preflightStatus = {
  problem: ['发现问题', 'Issues found'],
  review: ['人工复核', 'Review by hand'],
  limited: ['检查受限', 'Limited checks'],
  ok: ['已通过的检查项', 'Checks passed'],
};

export function preflightLabel(id, t) {
  const [zh, en] = entries[id];
  return t(zh, en);
}

export function preflightDescription(row, t) {
  const { id, state, detail } = row;
  if (id === 'declaration') {
    if (state === 'ok') return t('文件声明 {detail}。', 'The document declares {detail}.', { detail });
    if (state === 'review') return t('文件声明 {detail}，与所选版本不同。', 'The document declares {detail}, a different profile from the selection.', { detail });
    if (state === 'problem') return t('找不到有效的标准声明。', 'A valid profile declaration was not found.');
    return t('无法核对标准声明。', 'The profile declaration could not be inspected.');
  }
  if (id === 'fonts') {
    if (state === 'ok') return t('已检查的页面未发现未嵌入的显示字体。', 'No missing font programs were found in the inspected page content.');
    if (state === 'problem') return t('页面使用了未嵌入的字体。', 'Page content uses a font without an embedded program.') + (detail ? ' ' + detail : '');
    return t('无法完整检查这一范围的字体。', 'Font inspection was incomplete in this scope.');
  }
  if (id === 'color') return t('找到 {detail} 个带嵌入色彩配置的 PDF/A 输出意图。仍需检查页面使用的颜色空间。',
    '{detail} PDF/A output intents with embedded profiles found. Review the page color spaces.',
    { detail });
  if (id === 'figure-description') return t('发现 {count} 个插图标签缺少替代说明与替换文字。',
    '{count} figure tags lack alternate or replacement text.',
    { count: detail }, 'One figure tag lacks alternate or replacement text.');
  if (id === 'table-headers') {
    const { count, missing, unresolved, implicit } = detail;
    const checked = t('找到 {count} 个带标签的表格。', 'Found {count} tagged tables.', { count }, 'Found one tagged table.');
    const unlinked = !missing ? '' : implicit ? t(' 请复核 {missing} 个数据格的表头推断。', ' Review the inferred headers of {missing} data cells.', { missing }) :
      t(' 有 {count} 个数据格缺少可识别的表头。',
        ' {count} data cells have no identifiable headers.',
        { count: missing }, ' One data cell has no identifiable header.');
    const invalid = !unresolved ? '' : t(' 另有表头方向或引用需要复核。', ' Review the unresolved header links or directions.');
    return checked + unlinked + invalid;
  }
  if (id === 'field-descriptions') return t('有 {count} 个字段缺少共用说明，且至少有一个位置没有标签说明。',
    '{count} fields lack a shared description and have an undescribed placement.',
    { count: detail }, '{count} field lacks a shared description and has an undescribed placement.');
  if (id === 'widget-descriptions') {
    const { count, actionCount } = detail;
    const missing = t('有 {count} 个控件需要补充说明。', '{count} controls need their own descriptions.', { count }, 'One control needs a description.');
    return actionCount ? missing + t(' 其中 {count} 个带有动作，请说明触发后会发生什么。',
      ' Explain the actions on {count} of these controls.',
      { count: actionCount }, ' One has an action. Explain what it does.') : missing;
  }
  if (id === 'tab-order' && state === 'problem') return t('这些页面含有交互控件，需要把 Tab 跳转顺序设为标签顺序。',
    'These pages have interactive controls and need their tab order set to follow the tags.');
  if (state === 'ok' && detail) return String(detail);
  const [, , zh, en] = entries[id];
  return t(zh, en);
}

const profilesUrl = 'https://github.com/veraPDF/veraPDF-validation-profiles/wiki/';
const archiveTransparencyRules = { 'page-transparency-group': '3', 'paint-blend-mode': '4' };

export function preflightReference(id, profile) {
  const transparencyRule = archiveTransparencyRules[id];
  if (profile.kind === 'archive' && profile.part === '1' && transparencyRule) return {
    label: 'ISO 19005-1 §6.4, rule ' + transparencyRule,
    url: profilesUrl + 'PDFA-Part-1-rules#rule-64-' + transparencyRule,
  };
  if (profile.kind === 'archive' && (profile.part === '2' || profile.part === '3') && id === 'fonts') return {
    label: 'ISO 19005-' + profile.part + ' §6.2.11.4.1',
    url: profilesUrl + 'PDFA-Parts-2-and-3-rules#rule-621141-1',
  };
  if (profile.id === 'ua1') {
    if (id === 'figure-description') return { label: 'ISO 14289-1 §7.3', url: profilesUrl + 'PDFUA-Part-1-rules/#rule-73-1' };
    if (id === 'tab-order') return { label: 'ISO 14289-1 §7.18.3', url: profilesUrl + 'PDFUA-Part-1-rules/#rule-7183-1' };
    if (id === 'field-descriptions') return { label: 'ISO 14289-1 §7.18.1', url: profilesUrl + 'PDFUA-Part-1-rules#rule-7181-3' };
    if (id === 'table-headers') return { label: 'ISO 14289-1 §7.5', url: profilesUrl + 'PDFUA-Part-1-rules#rule-75-1' };
  }
  if (profile.id === 'ua2' && id === 'widget-descriptions') return {
    label: 'ISO 14289-2 §8.10.2.3', url: profilesUrl + 'PDFUA-Part-2-rules#rule-81023-1',
  };
  return null;
}
