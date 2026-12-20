export default {
  'word-to-pdf': {
    title: 'Word to PDF in Your Browser – Check Page Breaks | FellowEra',
    description: 'Convert DOCX, ODT or RTF to PDF without uploading. Check fonts, page numbers and tables in the preview, or create a PDF/A-2b copy for an archive.',
    updated: '2026-12-19',
    sections: [
      {
        heading: 'Save a PDF of a finished Word document',
        paragraphs: [
          'Before converting a job application, open Print Preview in Word and note the last line on each page. A two-page letter can still fit on two pages after a font change, even if the signature has moved away from the closing paragraph.',
        ],
        steps: [
          'Save a copy with the edits you intend to share. Resolve tracked changes in that copy and remove private comments.',
          'Select “Choose an Office file” and open your DOCX, ODT or RTF. Leave “Output format” on PDF for an ordinary attachment.',
          'Choose “Convert to PDF”. On a phone you may see “Download and convert”. The first conversion downloads about 97 MB of LibreOffice and fonts to your device.',
          'Open “Preview PDF”. Compare the last lines with the original, check the signature and choose “Download PDF”.',
        ],
      },
      {
        heading: 'Keep a heading with the paragraph below it',
        paragraphs: [
          'Suppose a four-page report ends page two with “Recommendations” and starts page three with the first recommendation. In Word, select the heading and open the Paragraph dialog. Under Line and Page Breaks, turn on “Keep with next”. Save the document and convert it again.',
          'If every chapter should start on a fresh page, apply “Page break before” to the chapter heading style. Several empty paragraphs can push the heading onto an extra page when the typeface changes.',
        ],
      },
      {
        heading: 'Check the first page, the appendix and the footer',
        paragraphs: [
          'A cover without a page number and a landscape appendix often have separate layout settings. In Word, display formatting marks and check the section breaks on either side of the appendix. In Writer, check the page style assigned to the first appendix page and the one that follows it.',
          'In the PDF, check the last column of the widest table. Then turn one page and make sure the body returns to portrait orientation and the footer continues the right numbering sequence.',
        ],
      },
      {
        heading: 'When a name wraps or an image disappears',
        paragraphs: [
          'The browser uses LibreOffice to lay out the document. If a typeface is unavailable, substitute letters can have different widths. Check long surnames, accented characters and any address that sits close to the right margin. Try a different font in the original if the line breaks change.',
          'If a letterhead vanishes, check whether the original links to an image on a shared drive. Insert the image from a file and save it inside the document. The converter does not fetch linked files.',
        ],
      },
    ],
    faq: [
      ['Can I convert an older DOC file?', 'Open it in a word processor, save a DOCX copy and check its layout before conversion. Renaming the extension alone leaves the old format intact.'],
      ['When should I pick PDF/A-2b?', 'Choose it when the receiving archive accepts that profile. Select “Create PDF/A-2b”, then validate the downloaded copy against the archive’s requirements.'],
      ['Does my document leave my device?', 'Conversion runs locally. The browser downloads the software and fonts while the document stays on your device.'],
      ['Can I keep editing the text?', 'Keep the original Word file for revisions. After editing, export a fresh PDF and check any page references again.'],
    ],
    related: ['pdf-to-word', 'compare-pdf', 'merge-pdf'],
  },
  'excel-to-pdf': {
    title: 'Excel to PDF – Print Areas or One Page per Sheet | FellowEra',
    description: 'Convert XLSX or ODS to PDF locally. Keep the print layout or fit each sheet on one page. Check hidden sheets, totals and columns before sharing.',
    updated: '2026-12-20',
    sections: [
      {
        heading: 'Choose a layout for paper or for a screen',
        paragraphs: [
          'A stock list for a clipboard needs legible rows on standard paper. A floor plan drawn across a worksheet might work better as one wide page you can zoom into. Start with the saved print layout for paper. Use the whole sheet option for a continuous view on screen.',
          'Check a copy of the workbook before you start. This Excel converter starts with “Fit each sheet to one page” on. It includes hidden sheets and can show cells outside your print areas. Remove confidential data from the copy and check any formulas that depend on it.',
        ],
      },
      {
        heading: 'Print a table without the working columns',
        paragraphs: [
          'Imagine a delivery schedule with dates in column A, addresses in B, quantities through H and internal calculations in I through T. The driver needs only A1:H84.',
        ],
        steps: [
          'In Excel, select A1:H84. Under Page Layout, choose Print Area and then Set Print Area. Set the paper size you plan to use.',
          'Set the width to one page and leave the height automatic. Use Print Titles to repeat the header row on later pages. Save your XLSX.',
          'Click “Choose an Office file” and open the workbook. Turn off “Fit each sheet to one page”. Choose “Convert to PDF”.',
          'Open “Preview PDF”. Check the heading on page two, find the address in the last row and compare its quantity with H84. Choose “Download PDF” when the pages are ready.',
        ],
      },
      {
        heading: 'See a wide worksheet on one page',
        paragraphs: [
          'For a map or a project timeline, try a copy that contains only the sheets you want to distribute. Make sure “Fit each sheet to one page” is on and convert again. In a test with a 20-column workbook, two worksheets that took five printed pages became two PDF pages.',
          'The pages can have different dimensions. A complete timeline can look clear when enlarged on screen and tiny when a printer scales the page to A4. For a paper copy, go back to the print layout and divide the timeline at month boundaries.',
        ],
      },
      {
        heading: 'Check figures as well as page breaks',
        paragraphs: [
          'Compare the grand total and one subtotal with the saved workbook. If a total comes from another workbook, update the source first. The converter cannot fetch an external price list. For a fixed report, consider pasting the verified results as values into a separate copy.',
          'A row of hash marks where you expect a date often means the column is too narrow. Widen it in the spreadsheet and check the next page break after converting again.',
        ],
      },
    ],
    faq: [
      ['Can I convert ODS or an older XLS workbook?', 'ODS and XLSX open directly. Save an XLS file as XLSX in a spreadsheet application first.'],
      ['How can I share only one tab?', 'Prepare a separate workbook with that sheet and verify its totals. Hiding the other tabs is unsafe for whole sheet export.'],
      ['Can I convert several budgets together?', 'Yes. Select the files together and check each preview. “Download ZIP” keeps the PDFs separate. For a single standard PDF, arrange the files in order and choose “Combine PDFs”.'],
      ['Where does conversion happen?', 'Your browser runs LibreOffice locally. The first conversion downloads about 97 MB of software and fonts.'],
    ],
    related: ['excel-viewer', 'excel-to-csv', 'split-pdf'],
  },
  'powerpoint-to-pdf': {
    title: 'PowerPoint to PDF – Choose Slides and Speaker Notes | FellowEra',
    description: 'Save selected PPTX or ODP slides as a PDF in your browser. Prepare an audience handout, make a copy with speaker notes and check charts before sharing.',
    updated: '2026-12-19',
    sections: [
      {
        heading: 'Make a handout from selected slides',
        paragraphs: [
          'A workshop deck might open with a title, a private briefing for the facilitator and three exercises. For the participants, you need the title and exercises. Open the slide thumbnails in PowerPoint or Impress and check the position of each slide before you decide which ones to include.',
        ],
        steps: [
          'Save a PPTX or ODP copy. Click “Choose an Office file” and select the presentation.',
          'In “Slide range”, enter 1, 3-5 for the title and exercises. Leave the field empty to include the full presentation.',
          'Leave “Include speaker notes” and “Handout” off for a full-page audience copy. Choose “Convert to PDF”. The initial download of LibreOffice and fonts is about 97 MB.',
          'Choose “Preview PDF”. In this example you should see four pages, starting with the title and ending with exercise three. Check the second page carefully to confirm the briefing is absent.',
          'Choose “Download PDF” and give the file a clear name such as workshop-handout.pdf.',
        ],
      },
      {
        heading: 'Prepare a separate copy for the speaker',
        paragraphs: [
          'For a rehearsal, enter the range you want to practise and turn on “Include speaker notes”. Convert again. The notes appear on additional pages after the selected slides. In a test deck with notes on all three slides, the PDF contained three slide pages followed by three notes pages.',
          'Read the last page as well as the first. A reminder to call a colleague, a private link or the answer to an exercise can travel with the notes. Save this version as workshop-speaker.pdf and double-check the filename before attaching the handout to an email.',
        ],
      },
      {
        heading: 'Make a sequence of builds readable on paper',
        paragraphs: [
          'A PDF page shows a still view of a slide. If three answers appear one click at a time over the same diagram, they can overlap in print. Duplicate the slide in a copy of the deck and arrange one stage of the explanation on each slide.',
          'Recheck the slide range after adding pages. A new slide before the exercises changes the numbers of every slide that follows it.',
        ],
      },
      {
        heading: 'Check a chart on the smallest screen your audience uses',
        paragraphs: [
          'Open the PDF at page width and read the legend and axis labels. Watch for a longer label wrapping into a neighbouring column after a font substitution. Shorten the label or widen the text box in the source.',
          'For a chart linked to another workbook, embed a copy or insert a picture of the current chart. External files stay out of the conversion. Add a caption with the date of the figures so readers know which version they have.',
        ],
      },
    ],
    faq: [
      ['Will an older PPT file work?', 'Save a PPTX copy in a presentation editor first. Check the slide order and notes after saving.'],
      ['Can I put several slides on one printed page?', 'Choose standard PDF and select “Handout · 2 slides per page, no notes”. The first slide prints above the second on an A4 sheet. Four selected slides make two pages. If the number of slides is odd, the last slide sits at the top of the last page. Check the preview before printing. This layout omits speaker notes and interactive links.'],
      ['Can I make a combined handout from several talks?', 'Select multiple decks and enter a range for each one. Check the order, convert to standard PDF, then choose “Combine PDFs”.'],
      ['Is the presentation uploaded?', 'No. Conversion takes place in the browser on your device.'],
    ],
    related: ['merge-pdf', 'pdf-to-png', 'compress-pdf'],
  },
};
