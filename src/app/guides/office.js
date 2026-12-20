export default {
  'office-to-pdf': {
    title: 'Convert Office Files to PDF or PDF/A in Your Browser | FellowEra',
    description: 'Convert Word, Excel, PowerPoint, OpenDocument and RTF files locally. Save separate PDFs in a ZIP, combine them in order or create PDF/A-2b copies.',
    updated: '2026-12-20',
    sections: [
      {
        heading: 'Put a report, a budget and slides in reading order',
        paragraphs: [
          'Suppose you have a two-page field report, a spreadsheet with two sheets and a three-slide briefing. The grant committee wants one PDF. Your colleagues want the three documents separately. You can prepare both versions from the same list of files.',
        ],
        steps: [
          'Click “Choose an Office file” and select the three originals together. For files in different folders, choose the report first and use “Add files” for the others.',
          'Use the arrows to move the budget between the report and the briefing. Leave the output set to PDF.',
          'Choose “Convert to PDF”. The converter handles one file at a time. Open “Preview PDF” beside each result and check where the pages break.',
          'Choose “Download ZIP” to save the separate PDFs. For the committee, choose “Combine PDFs”, check the preview and click “Download combined PDF”.',
        ],
      },
      {
        heading: 'Check the page count before sending the packet',
        paragraphs: [
          'In our test, a workbook with 20 columns on its first sheet and a short summary on its second used five printed pages. The table continued across several pages. Choosing “Fit each sheet to one page” produced two pages of different sizes, one for each sheet.',
          'With that setting, the packet above should have seven pages. Page 3 should show the entire table and page 4 the summary. Zoom in on the last column and compare its heading and total with the original.',
          'Whole-sheet export can include hidden sheets and cells outside the print area. Remove private data from a copy before using it. For a paper handout, keep the original print settings if the table looks too small. Leave “Include speaker notes” off unless the audience should see those notes.',
        ],
      },
      {
        heading: 'Allow time for the first conversion',
        paragraphs: [
          'The first conversion downloads about 100 MB of LibreOffice components and fonts. Use Wi-Fi if data is limited. The progress bar shows the current file and bytes received. The browser may reuse cached components on later visits.',
          'Your documents stay on this device. The converter cannot fetch pictures linked to a shared drive. If a logo is missing, embed the picture in the source, save a copy and convert it again.',
        ],
      },
      {
        heading: 'Choose an archive copy when one is required',
        paragraphs: [
          'Check the exact format named by the receiving institution. If it accepts PDF/A-2b, select that option and choose “Create PDF/A-2b”. Starting from the editable original lets LibreOffice preserve searchable text where possible.',
          'Download the archive files individually or in a ZIP. Combining pages into an ordinary PDF would lose the archive metadata. Before submission, search for a distinctive phrase, check accented names and validate each file with a PDF/A checker such as veraPDF.',
        ],
      },
    ],
    faq: [
      ['Which files can I open?', 'Use DOCX, XLSX, PPTX, ODT, ODS, ODP or RTF. For older DOC, XLS or PPT files, open the original in your office application and save a copy in the corresponding modern format. Changing the filename alone will not convert it.'],
      ['How many files can I convert together?', 'Choose up to 20 files totaling at most 200 MB. ZIP and combined downloads also have a 200 MB total limit on the converted files. If the PDFs exceed it, download them separately or split the batch.'],
      ['What if one document fails?', 'Download any completed results from their rows. Check whether the original opens correctly. For a protected file, use an unprotected copy you have permission to convert.'],
      ['Can I close the tab and collect the PDFs later?', 'Download the results before closing the tab. Conversion takes place in the browser and there is no server queue to retrieve them from later.'],
      ['Will the fonts match?', 'The converter includes fallback fonts for several writing systems. A substitute font can change line breaks. Check the last line on each page and the position of captions before sharing.'],
    ],
    related: ['pdf-to-pdfa', 'merge-pdf', 'search-pdf'],
  },
};
