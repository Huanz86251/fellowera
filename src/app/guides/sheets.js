const deliverySample = { file: 'examples/leading-zeros.csv', label: 'Download the sample CSV' };
const deliveryCsv = `Ref,Address,Status,Delivery,Quantity
0017,"Flat 2, Mill Lane",Held,2026-03-06,12
17,8 Station Road,Sent,2026-03-09,3`;

export default {
  'csv-to-excel': {
    updated: '2026-12-19',
    sample: deliverySample,
    title: 'CSV to Excel Converter – Keep Leading Zeros in XLSX | FellowEra',
    description: 'Convert CSV or TSV to XLSX in your browser. Try a sample with leading zeros, quoted commas and dates, then check which cells Excel can add.',
    sections: [
      {
        heading: 'Convert CSV to Excel without turning 0017 into 17',
        paragraphs: ['A delivery reference can look like a quantity. Decide which columns you want to calculate with before you save the workbook.'],
        steps: [
          'Choose a CSV or TSV file and check that Export table shows Excel · XLSX.',
          'Leave Entire sheet selected or choose Cell range to exclude notes above your headings.',
          'For CSV, review the suggestions and tick First row is a header if the selected rows start with labels.',
          'Change any suggested number or date column to Text if you need the exact spelling.',
          'Choose Download export and open the new workbook to check a few cells.',
        ],
      },
      {
        heading: 'Example of keeping 0017 and 17 distinct in Excel',
        paragraphs: [
          'These are separate deliveries. Reading the references as numbers would turn both into 17. Open the sample CSV and leave Suggest number and date types switched on.',
          'Choose Download export and open the XLSX file. A2 should contain 0017 and A3 should contain 17, both stored as text. Column D holds dates. In Excel, enter =SUM(E2:E3) in E4. A total of 15 confirms that both quantities are numbers.',
        ],
        example: deliveryCsv,
        comparison: {
          caption: 'Checks to run on the sample XLSX in English Excel',
          columns: ['Formula in an empty cell', 'Expected result'],
          rows: [
            ['=LEN(A2)', '4. All four characters of 0017 survived.'],
            ['=ISTEXT(A3)', 'TRUE. The shorter code 17 is also text.'],
            ['=LEN(B2)', '17. The comma in Flat 2, Mill Lane belongs to the address.'],
            ['=COUNT(E2:E3)', '2. Excel sees both quantities as numbers.'],
          ],
        },
      },
      {
        heading: 'Choose how to recognise numbers',
        paragraphs: [
          'For a semicolon-separated CSV with prices such as 12,50, choose 1,23 under Decimal separator. A suggestion shows an example from your column. Check it against the original before switching the separator. The semicolon separates fields and the comma marks the fraction.',
          'For a TSV, expand Convert selected columns to numbers and enter column letters such as B, D. With a CSV you can reach the same controls by turning off Suggest number and date types.',
        ],
      },
      {
        heading: 'Workbook limits',
        paragraphs: ['An XLSX export can cover up to 2.5 million cells, including blank spaces inside the range. A single text cell can hold up to 32,767 UTF-16 code units. If a notes column exceeds that limit, keep the original CSV and export the shorter columns separately.'],
      },
    ],
    faq: [
      ['Can I recover zeros that Excel already removed?', 'Check the original CSV in a text editor. If it still says 0017, convert that file directly. If the source now contains only 17, the converter has no record of the intended length. Check the code against your original records.'],
      ['Why did a date column stay as text?', 'Dates such as 03/04/2026 have two possible readings. If every date in the column leaves the order unclear, the converter avoids guessing. Write the date as 2026-04-03 for 3 April and use the same year-first order throughout the rest of the column.'],
      ['How do I keep 7.40 exactly as written?', 'Choose Text for that column. A numeric cell in Excel can display 7.4 because the last zero adds no value to a calculation. If you need to total the column, keep Number and apply a two-decimal display format in Excel afterwards.'],
      ['Will an entry starting with an equals sign run as a formula?', 'An entry such as =1+1 in the CSV becomes text in the XLSX workbook. You will see those four characters in the cell. If you expected a calculated total, check whether the source application can export the calculated value for that field.'],
      ['Can I remove duplicate rows during conversion?', 'Expand Clean exported data and tick Remove duplicate rows. The converter compares rows after applying your chosen types. Quantities written as 2.50 and 2.5 can therefore count as equal if the other cells match. Keep text where that distinction matters.'],
    ],
    related: ['csv-viewer', 'excel-viewer', 'excel-to-csv'],
  },
  'csv-viewer': {
    updated: '2026-12-16',
    sample: deliverySample,
    title: 'CSV Viewer Online – Search and Filter CSV or TSV | FellowEra',
    description: 'Open CSV and TSV files without uploading them. Check quoted fields and text encoding, filter rows and save just the matches as CSV or Excel.',
    sections: [
      {
        heading: 'How to use the CSV viewer to check a delivery list',
        paragraphs: ['If a customer reports a missing parcel, start with the reference number. A search finds a particular cell. A filter gives you all the rows that meet a condition.'],
        steps: [
          'Choose a CSV or TSV file and check the column headings against the first record.',
          'Enter a reference in Find in this sheet and press Enter.',
          'Choose Filter, enter the letter of the reference column and select Equals.',
          'Enter the full reference under Match value, tick Keep a header row and choose Apply filter.',
          'In Export table, choose Current view and CSV, then select Download export.',
        ],
      },
      {
        heading: 'Example of finding delivery 0017 without matching 17',
        paragraphs: [
          'Open the sample CSV and check that the two references in column A are different. Filter column A with Equals and enter 0017. You should see the delivery marked Held. Change the filter value to 17 to find the one marked Sent.',
          'There are five columns. The quotes keep Flat 2, Mill Lane together in one cell, even though the address contains a comma.',
        ],
        example: deliveryCsv,
      },
      {
        heading: 'Find a misplaced field',
        paragraphs: [
          'If Held appears in column D, check the quotation marks around the address in the source. To include a double quote inside a quoted field, write it twice. A line break inside a correctly quoted field also belongs to that cell.',
        ],
      },
      {
        heading: 'When only a preview opens',
        paragraphs: ['For a file above the editing limit of 1,500,000 populated cells, you may be offered a read-only preview of the first rows. The preview cannot export a table. Download original CSV keeps the full file, including rows outside the preview.'],
      },
    ],
    faq: [
      ['Why are accented letters wrong?', 'Older systems sometimes export Windows-1252 text. If Open UTF-8 copy appears, choose the original encoding and inspect a familiar name in the preview before opening the copy. A correctly displayed name such as Müller is a useful check before you edit anything.'],
      ['Can I open a CSV that uses semicolons?', 'Yes. The viewer checks for common separators, including semicolons. A European price list can therefore contain decimal commas inside its prices. If the entire row appears in one cell, check whether the source uses a different separator such as a vertical bar.'],
      ['Can I filter on two columns at once?', 'Choose Add condition in Filter. To find held parcels for one street, use Equals for the status and Contains for the street name. Each row must satisfy every condition. Use Clear filter to return to the rest of the list.'],
      ['Why did my download include rows I had hidden?', 'Download copy saves the file as a whole. A cell range also includes rows that the filter hides between its original addresses. To share a filtered list, use Current view in Export table and check the row count in the downloaded file.'],
      ['Can I correct a single address?', 'Double-click the cell, change the text and choose Apply cell edit. Enter the address as you want it to appear in the grid. The CSV writer handles the surrounding quotes when it saves a field containing a comma or line break.'],
    ],
    related: ['csv-to-excel', 'excel-viewer', 'excel-to-csv'],
  },
  'excel-to-csv': {
    updated: '2026-12-16',
    title: 'Excel to CSV Converter – Export XLSX or XLSM to UTF-8 | FellowEra',
    description: 'Convert an Excel worksheet to comma-delimited UTF-8 CSV. Choose raw or displayed values, keep padded IDs and export a sheet, range or filtered view.',
    sections: [
      {
        heading: 'How to convert Excel to CSV for an import',
        paragraphs: ['Check the receiving system’s sample file first. An accounts package may expect a decimal amount while a delivery service may insist on a five-digit reference.'],
        steps: [
          'Choose the XLSX or XLSM workbook and check which sheet is open.',
          'To switch sheets, cancel the export, select the correct tab and reopen Export table.',
          'Select CSV and choose Entire sheet, Current view or Cell range.',
          'Under Cell values, choose the representation your importer expects.',
          'Select Download export and inspect the first few lines in a text editor.',
        ],
      },
      {
        heading: 'Raw values or displayed values',
        paragraphs: [
          'Raw values gives you the underlying number. A date stored as an Excel serial number can therefore appear as five digits. Displayed values applies the cell’s number format, which can add leading zeros, show a calendar date or round an amount.',
          'This setting applies across the export. If you need exact amounts alongside padded references, store the references as text in the workbook and export raw values.',
        ],
      },
      {
        heading: 'Example with a supplier name',
        paragraphs: [
          'Suppose A2 contains 82 with the number format 00000 and B2 contains a supplier name with a comma. Displayed values produces the row below. Raw values would start that row with 82. The quotes keep the supplier in one field in either export.',
        ],
        example: 'Reference,Supplier\n00082,"Parker, Bell and Co"',
      },
      {
        heading: 'What the CSV can carry',
        paragraphs: ['The download contains one table of text, with a UTF-8 byte-order mark and comma separators. Keep the workbook if you need formulas, charts, styles or additional sheets. To produce a tab-separated file, choose TSV as the output format.'],
      },
    ],
    faq: [
      ['Why are some formula results blank?', 'The converter reads the result saved with each formula. If the workbook has no saved result, or you changed a cell here, the result may be unavailable. Recalculate and save the workbook in Excel or LibreOffice, then open that copy for conversion.'],
      ['Why do zeros disappear when I reopen the CSV?', 'A spreadsheet can automatically interpret 00082 as the number 82. Check the downloaded text in a plain text editor. If the zeros are present, import the CSV using your spreadsheet’s text import controls and set the reference column to text.'],
      ['How do I exclude hidden columns?', 'Use Current view to export the visible columns and rows in the current order. Entire sheet and Cell range can include hidden data. Before sharing a file, check its headings and a sample row against the fields you intended to send.'],
      ['Can I convert an XLSM file without running macros?', 'Yes. The workbook opens read-only and macros stay disabled. You can still select a worksheet and export its saved data. If a macro normally refreshes the report, confirm the date of the most recent figures before using them in another system.'],
      ['Why does my import show just one column?', 'Some programs expect semicolons or tabs because of their regional settings. This CSV uses commas. Select UTF-8 and comma in the import dialogue and check the preview. If the importer requires tabs, download a fresh TSV export of the same worksheet.'],
    ],
    related: ['excel-viewer', 'csv-viewer', 'csv-to-excel'],
  },
  'excel-viewer': {
    updated: '2026-12-17',
    title: 'Excel Viewer Online – Open XLSX and Inspect Formulas | FellowEra',
    description: 'View Excel workbooks in your browser without installing Excel. Find a cell, inspect a saved formula result, edit XLSX data and download a copy.',
    sections: [
      {
        heading: 'How to check a figure in the Excel viewer',
        paragraphs: ['When a total looks wrong, trace it back to the cells that supplied it. You can inspect both the formula and the last result saved in the workbook.'],
        steps: [
          'Choose an Excel file and select the worksheet that contains the total.',
          'Type a label in Find in this sheet or enter an address in Go to cell address.',
          'Select the result cell and read the formula beside the ƒx symbol.',
          'Follow its references by switching sheets and entering the relevant cell addresses.',
          'Double-click an editable input in an XLSX file to correct it, then choose Apply cell edit.',
        ],
      },
      {
        heading: 'Example with two worksheets',
        paragraphs: [
          'A packing list allows two labels per box. In this workbook the Dispatch sheet shows 16 labels. Selecting A2 reveals that the formula uses the number of boxes on Orders. Go to B2 on that sheet to check the quantity.',
        ],
        example: 'Orders!B2       8\nDispatch!A2     =Orders!B2*2',
      },
      {
        heading: 'Recalculate after a change',
        paragraphs: [
          'Change eight boxes to nine and the expected total becomes 18. The viewer marks saved formula results as needing recalculation, even on other sheets. Choose Download copy, then open the workbook in Excel or LibreOffice to recalculate and save the new results.',
        ],
      },
      {
        heading: 'Viewing and editing limits',
        paragraphs: ['Workbooks can be up to 96 MiB. Individual sheets also have limits on populated cells. The grid focuses on cell data. If the sheet contains charts or pictures, open the downloaded workbook in a spreadsheet application to inspect those objects.'],
      },
    ],
    faq: [
      ['How do I open an older XLS file?', 'Open the file in a spreadsheet application such as LibreOffice Calc and use Save As to create an XLSX copy. Changing the filename extension alone leaves the old file structure intact. You can use the same approach for an ODS spreadsheet.'],
      ['Why is a cell read-only?', 'Formula cells, protected cells and merged areas can restrict editing. For a calculated figure, follow the formula to its inputs and check which one needs correcting. XLSM workbooks open read-only throughout, so you can inspect the data with macros disabled.'],
      ['Can I search every sheet at once?', 'Find in this sheet searches the active worksheet, including formula text. Select a different tab to search another sheet. For a common word with hundreds of hits, try a longer phrase or an order reference. You can step through the first 500 matches.'],
      ['How do I keep all the worksheets?', 'Use Download copy to save the workbook with its sheets, formulas and formatting. Export table creates a separate table of data from the active sheet, even when you choose XLSX. Use that option to share just part of the workbook.'],
      ['Can I undo a change after switching tabs?', 'Yes. Undo edit follows the order of your changes across the workbook. If it affects another worksheet, the viewer names that sheet. Switch back to check the restored value and use Redo edit if you want to reinstate the change.'],
    ],
    related: ['excel-to-csv', 'csv-viewer', 'csv-to-excel'],
  },
};
