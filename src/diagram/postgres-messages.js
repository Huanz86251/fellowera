export const postgresMessages = {
  postgresSyntax: ['请检查这一行的 SQL 语法。这里支持 PostgreSQL 建表文件。', 'Check the SQL syntax on this line. This import reads PostgreSQL schema files.'],
  postgresEmpty: ['没有找到 PostgreSQL 建表语句。可用仅含结构的 .sql 文件。', 'No PostgreSQL table definitions were found. Choose a schema-only .sql file.'],
  postgresSize: ['每份 SQL 导入最多 512 KB。可将建表语句分成几份。', 'A SQL import can be up to 512 KB. Split the table definitions into separate files.'],
  postgresCapacity: ['表、字段和关系超出当前画布容量。可按数据库模块分开导入。', 'The tables, columns and relationships exceed this canvas capacity. Import smaller groups of tables.'],
  postgresBounds: ['排版超出画布范围。可将源文件拆成几张图。', 'The layout extends beyond the canvas. Split the schema into smaller drawings.'],
  postgresEngine: ['本地 SQL 读取器暂不可用。请重新打开导入。', 'The local SQL reader is unavailable. Reopen the import to try again.'],
  postgresTimeout: ['读取 SQL 耗时过长。可将建表语句分成几份。', 'Reading the SQL took too long. Try importing smaller groups of tables.'],
  postgresBinding: ['部分约束找不到对应的表或字段。请核对 SQL 中的定义。', 'Some constraints could not be matched to their tables or columns. Check the definitions in the SQL file.'],
  postgresDetails: ['部分 SQL 内容保留在源文件中，例如数据行、视图、默认值和高级约束。', 'Some SQL details stay in the source file, including rows, views, defaults and advanced constraints.'],
  postgresPartitions: ['共享同一结构的分区记在主表备注里。可双击表头查看分区名称。', 'Partitions with the same structure are listed in their parent table notes. Open the table label to read their names.'],
  postgresLongText: ['部分名称或备注在图中已缩短。源文件中保留完整内容。', 'Some names or notes were shortened in the drawing. The source file has the full text.'],
};
