import { useLanguage } from '../shared/locale.jsx';
import { DiagnosticDetails, sizeLabel } from '../shared/ui.jsx';
import { maxCells, maxColumns, maxExportRangeCells, maxRows, maxText } from './cells.js';
import { workbookInputBytes, worksheetPdfLimits } from './format.js';

function issueMessage({ issue, details }, t, locale, formatNumber) {
  switch (issue) {
    case 'workbook-legacy': return t('对于 .xls 或 .ods，请用 LibreOffice 等免费软件另存为 .xlsx 副本。',
      'For .xls or .ods, save an .xlsx copy with a free app such as LibreOffice.');
    case 'workbook-size': return t('请选择不超过 {size} 的工作簿或分隔文本文件。', 'Choose a workbook or delimited file up to {size}.',
      { size: sizeLabel(workbookInputBytes, locale, { exact: true }) });
    case 'workbook-cell-limit': return t('这份工作表超过 {count} 个非空单元格的完整打开上限。请选择较小的文件。',
      'This worksheet exceeds the full opening limit of {count} populated cells. Choose a smaller file.', { count: formatNumber(maxCells) });
    case 'workbook-row-limit': return t('这份工作表超过 {count} 行的完整打开上限。请选择较小的文件。',
      'This worksheet exceeds the full opening limit of {count} rows. Choose a smaller file.', { count: formatNumber(maxRows) });
    case 'workbook-column-limit': return t('此文件超过 {count} 列的编辑上限。可以预览前面的列，也可以下载原件。',
      'This file exceeds the limit of {count} columns for editing. You can preview the first columns and download the original.',
      { count: formatNumber(maxColumns) });
    case 'workbook-preview-readonly': return t('只读预览', 'Read-only preview');
    case 'workbook-tsv-encoding': return t('无法确定 TSV 的字节序。请另存为 UTF-8，或另存为带字节顺序标记的 UTF-16，然后重新打开。',
      'The TSV byte order is unclear. Save a UTF-8 copy or a UTF-16 copy with a byte-order mark, then reopen it.');
    case 'workbook-source-copy-size': return t('UTF-8 副本超过 {size} 的打开上限。', 'The UTF-8 copy exceeds the {size} opening limit.',
      { size: sizeLabel(workbookInputBytes, locale, { exact: true }) });
    case 'workbook-source-encoding': return t('无法用所选编码读取原文件。', 'The original file could not be decoded with this encoding.');
    case 'workbook-protected': return t('此工作簿受保护。', 'This workbook is protected.');
    case 'sheet-export-size': return t('导出的副本超过 160 MiB。', 'The exported copy exceeds 160 MiB.');
    case 'sheet-missing': return t('请选择现有的工作表。', 'Choose an existing worksheet.');
    case 'sheet-range': return t('请输入类似 A1:D20 的单元格或范围地址。', 'Use a cell or range such as A1:D20.');
    case 'sheet-range-extent': return t('所选范围超出此工作表。', 'The selected range is outside this worksheet.');
    case 'sheet-view-no-columns': return t('当前视图没有可见列。请选择其他导出范围。',
      'No columns are visible. Choose a different export scope.');
    case 'sheet-column-type-range': return t('列类型检测最多可检查 {count} 个单元格。请选择较小的范围。',
      'Column type detection can inspect up to {count} cells. Choose a smaller range.', { count: formatNumber(maxExportRangeCells) });
    case 'sheet-paste-extent': return t('粘贴超出工作表范围。请换一个起始单元格，或减少粘贴的行列。',
      'The paste goes beyond the worksheet. Choose another starting cell or paste fewer rows and columns.');
    case 'sheet-paste-size': return t('每次粘贴最多 {cells} 个单元格和 {characters} 个字符。请分批粘贴。',
      'Paste up to {cells} cells and {characters} characters at a time.', { cells: formatNumber(10_000), characters: formatNumber(1_000_000) });
    case 'sheet-cell-limit': return t('单元格最多可包含 {count} 个字符。请缩短内容。',
      'A cell can hold up to {count} characters. Shorten the value.', { count: formatNumber(details?.limit ?? maxText) });
    case 'sheet-json-open-size': return t('JSON 副本超出 {size} 的打开上限。可按 JSONL 打开，或下载 JSON 副本。',
      'This JSON copy exceeds the {size} opening limit. Open as JSONL or download the JSON copy.',
      { size: sizeLabel(details.limit, locale, { exact: true }) });
    case 'sheet-jsonl-open-line-size': return t('这行超出了 8 MiB 的解析上限。', 'This line exceeds the 8 MiB parsing limit.');
    case 'sheet-xlsx-cell-text-limit': return t('Excel 单元格最多可包含 {count} 个字符。要保留更长的值，请导出 CSV 或 JSONL。',
      'An Excel cell can contain up to {count} characters. Export CSV or JSONL to keep longer values.',
      { count: formatNumber(maxText) });
    case 'sheet-pdf-content-limit': return t('导出 PDF 时，请选择非空范围，每个单元格最多 {characters} 个字符。',
      'Choose a nonempty range with up to {characters} characters per cell for PDF export.',
      { characters: formatNumber(worksheetPdfLimits.characters) });
    case 'sheet-pdf-extent': return t('导出 PDF 时，请选择不超过 {rows} 行、{columns} 列和 {cells} 个单元格的范围。',
      'For PDF export, choose up to {rows} rows, {columns} columns, and {cells} cells.', {
        rows: formatNumber(worksheetPdfLimits.rows), columns: formatNumber(worksheetPdfLimits.columns),
        cells: formatNumber(worksheetPdfLimits.cells ?? worksheetPdfLimits.rows * worksheetPdfLimits.columns),
      });
    case 'sheet-filter': return t('请为这个筛选条件选择有效的列和数字。', 'Choose a valid column and number for this filter.');
    case 'sheet-filter-hidden': return t('筛选隐藏了这个单元格。', 'The filter hides this cell.');
    case 'sheet-number': return t('请输入有限的数字。', 'Enter a finite number.');
    case 'sheet-boolean': return t('请输入 TRUE 或 FALSE。', 'Enter TRUE or FALSE.');
    case 'sheet-date-time': return t('日期或时间无效', 'Invalid date or time');
    case 'sheet-copy-range': return t('请缩小范围后再复制。', 'Choose a smaller range to copy.');
    default: return null;
  }
}

export function WorkbookFailure({ error, action }) {
  const { t, locale, formatNumber } = useLanguage();
  const message = issueMessage(error, t, locale, formatNumber);
  const fallback = action === 'open' ? t('无法打开工作簿。', 'The workbook could not be opened.') :
    action === 'save' ? t('无法生成工作簿副本。', 'The workbook copy could not be created.') :
    action === 'types' ? t('无法读取列类型。', 'Could not read column types.') :
    t('无法编辑工作表。', 'The worksheet could not be edited.');
  return <><p>{message ?? fallback}</p>
    {!message && error.message && <DiagnosticDetails label={t('技术详情', 'Technical details')} message={error.message} />}</>;
}
