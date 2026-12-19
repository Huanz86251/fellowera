export function missingFormulaNotice(t, cell) {
  return t('部分公式未保存结果（如 {cell}），导出时这些单元格会留空。请用 Excel 或 LibreOffice 重新计算并保存工作簿，再在这里重新打开。',
    'Some formulas have no saved result (e.g. {cell}). Those cells will be blank on export. Recalculate and save the workbook in Excel or LibreOffice, then reopen it here.',
    { cell });
}
