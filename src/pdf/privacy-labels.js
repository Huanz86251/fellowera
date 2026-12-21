import labels from './privacy-labels.json';

export function privacyLabels(language, t) {
  return {
    ...(labels[language] ?? labels.en),
    notes: t('审阅便签及回复', 'Review notes and replies'),
    tags: t('结构标签中的说明', 'Descriptions in structure tags'),
    layers: t('隐藏图层与图层开关', 'Hidden layer content and layer controls'),
    properties: t('文档属性与 XMP', 'Document properties and XMP'),
    attachments: t('内嵌和关联附件', 'Embedded and associated files'),
    other: t('技术细节', 'Technical details'),
  };
}
