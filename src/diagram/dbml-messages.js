export const dbmlMessages = {
  dbmlSyntax: ['请检查这一行的 DBML 语法和引用的表名或字段名。', 'Check the DBML syntax and referenced tables or columns on this line.'],
  dbmlEmpty: ['这份 DBML 里没有可打开的表。', 'This DBML source has no tables to open.'],
  dbmlSize: ['每份 DBML 源文件最多 96 KB。请拆分后重试。', 'Each DBML source can be up to 96 KB. Split it and try again.'],
  dbmlCapacity: ['表格、字段和关系超出当前画布容量。请拆分 DBML 后重试。', 'The tables, columns and relationships exceed this canvas capacity. Split the DBML and try again.'],
  dbmlBounds: ['排版超出画布范围。请拆成几张图后重试。', 'The layout extends beyond the canvas. Split the schema into smaller drawings.'],
  dbmlEngine: ['暂时无法读取 DBML。请重新打开预览。', 'Could not read DBML locally. Reopen the preview to try again.'],
  dbmlTimeout: ['读取 DBML 耗时过长。请拆分源文件后重试。', 'DBML import took too long. Split the source and try again.'],
  dbmlDetails: ['示例数据、默认值、检查约束、额外索引、枚举定义、表分组和视图等请在源文件中查看。', 'Sample records, defaults, checks, additional indexes, enum definitions, table groups and views remain in the source file.'],
  dbmlLongText: ['部分名称或备注在图中已缩短。源文件中保留完整内容。', 'Some names or notes were shortened in the drawing. The source file has the full text.'],
};
