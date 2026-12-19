export default {
  'pdf-to-word': {
    title: 'Convert PDF to Editable Word (DOCX) Without Uploading | FellowEra',
    description: 'Convert a PDF to editable Word in your browser. Preview scanned pages with OCR and check table columns, lists and reading order before saving the DOCX.',
    updated: '2026-12-19',
    image: { width: 690, height: 470, alt: 'Word preview of Orchard field notes with five instructions in one editable paragraph and a button to show the original PDF.' },
    sections: [
      {
        heading: 'Convert one difficult PDF page to Word first',
        paragraphs: [
          'If you need to revise a report, try a page with a heading, a list and a table first. A PDF records where each item appears on paper. Word needs to know which words belong to the same paragraph and which numbers belong in the same column. A short test shows how much editing to expect.',
        ],
        steps: [
          'Open your PDF and enter the pages you want in “Pages to convert”. For a cover sheet and three pages of notes, try 1, 3-5.',
          'For scanned pages, leave “Recognize text on scanned pages and tables” on and choose the language printed on the page.',
          'Choose “Convert and preview”. Use “Preview page” to visit each selected page and “Show original PDF” to compare the reading order.',
          'Check the preview, then choose “Download Word”. Open the DOCX in Word and try inserting a sentence in the middle of a paragraph.',
        ],
      },
      {
        heading: 'What happens to separate lines of text',
        paragraphs: [
          'In our browser test, page 1 of a three-page PDF contained five instructions on separate lines with no bullets. The Word preview joined them into one paragraph. The heading and reference number stayed separate. We checked the downloaded DOCX and found all five sentences in their original order.',
          'For a field checklist, put each instruction in its own paragraph in Word and apply a numbered list. For a narrative report, keep the joined paragraph so the lines wrap when you change the margins.',
        ],
        example: 'Source lines on page 1\nCount each tree only once.\nRecord the total before leaving the plot.\n\nIn the Word paragraph\nCount each tree only once. Record the total before leaving the plot.',
      },
      {
        heading: 'Keep a table together when a column goes missing',
        paragraphs: [
          'Check a row with an empty cell. If a blank discount column disappears, the total can end up under the wrong heading. On a page with selectable text, choose “Select table areas” when available. Mark the table from the header through the last row, leaving the caption outside.',
          'Compare the column dividers with the original, especially where a heading spans two columns. Choose “Apply to Word” and check both the first and last amounts in the updated preview. A misplaced divider can split a decimal number even if the headings look right.',
        ],
        comparison: {
          caption: 'Two invoice rows to check in the editable Word table',
          columns: ['Item', 'Discount', 'Total'],
          rows: [
            ['Paper', '2.50', '17.50'],
            ['Ink', '', '32.00'],
          ],
        },
      },
      {
        heading: 'Test the blank cell in Word',
        paragraphs: [
          'In the example above, put the cursor in the empty discount cell beside Ink. Enter 0.00. The total should stay under Total and the Paper row should stay unchanged. Undo the test. An empty discount field may mean the supplier never supplied a value.',
          'If pressing Tab jumps straight from Ink to 32.00, compare the column boundaries again before you send the DOCX. The amount can look aligned on screen even when it occupies the wrong cell.',
        ],
      },
      {
        heading: 'Choose which parts of the layout to keep',
        paragraphs: [
          'Turn on “Keep source page breaks” for forms or short letters that should start on separate pages. Leave it off when you want a chapter to flow across page boundaries as you edit. The final page count can change with the fonts and margins in Word.',
          'Try “Change conversion settings” if numbered headings turn into list items. Disable “Rebuild lists from page layout” and compare the two previews before converting the rest of the document.',
        ],
      },
    ],
    faq: [
      ['Can I convert a scan directly to DOCX?', 'Yes. Choose the recognition language and check names, dates and totals. Where “Review scan text” appears, compare individual words with the scan before export.'],
      ['Why is a page in Word a picture?', '“Include pictures and unreadable pages” can preserve a page as an image when text extraction fails. Try a clearer scan if you need to edit the words.'],
      ['How many pages can I convert at once?', 'Select up to 200 pages per conversion. For a longer book, use chapter boundaries so a table or list stays in one file.'],
      ['What if the PDF restricts extraction?', 'Ask the document owner for a copy that allows text extraction or for the original document.'],
      ['Does conversion send my report to a server?', 'Conversion runs in your browser on this device. You can open a local PDF and download the Word file without an account.'],
    ],
    related: ['ocr-pdf', 'edit-pdf-text', 'search-pdf'],
  },
  'pdf-to-jpg': {
    title: 'PDF to JPG Online – Choose Pages, Quality and DPI | FellowEra',
    description: 'Save a PDF page as a JPG or download selected pages in a ZIP. Adjust JPEG quality and resolution, preview page order and convert locally in your browser.',
    updated: '2026-12-16',
    image: { width: 980, height: 680, alt: 'JPEG export preview showing the illustrated third page first, followed by page 1, at 150 DPI and 90% quality.' },
    sections: [
      {
        heading: 'Save a page as a JPG for sharing',
        paragraphs: [
          'A JPG works well for an illustrated cover, a property brochure or a photo spread that someone will open on a phone. The export includes the page margins, captions and artwork in one image. To reuse a photograph on its own, look for the original image or use a PDF image extraction tool.',
        ],
        steps: [
          'Open the PDF. In “Pages to export”, select “Page range” and enter the physical page numbers. Count the cover as page 1 even if the printed numbering starts later.',
          'Check that “Image format” is JPEG. Start at 150 DPI and 90% quality. Use the preview arrows to check the order of the pages.',
          'For one page, choose “Download image”. For a longer selection, choose “Download previewed page” to inspect a single JPG before saving the set.',
          'Open the sample at its intended display size. If the smallest caption is clear, choose “Download image ZIP” to save the selection.',
        ],
      },
      {
        heading: 'Put the cover first even when it comes last in the PDF',
        paragraphs: [
          'We tried this in Chromium with a three-page US Letter PDF called Orchard notes.pdf. The illustration was on page 3 and the instructions were on page 1. Entering 3, 1 gave us a ZIP with these two files at 150 DPI and 90% quality. The chart on page 2 was left out.',
          'The leading numbers record the chosen order. The number at the end records the source page. Sort the extracted files by name to keep the illustration ahead of the instructions.',
        ],
        example: '01 - Orchard notes - page 3.jpg\n02 - Orchard notes - page 1.jpg',
      },
      {
        heading: 'Decide whether to reduce quality or resolution',
        paragraphs: [
          'Resolution sets the pixel dimensions. At 150 DPI our illustration measured 1,275 by 1,650 pixels and the JPG took 65,335 bytes. We kept quality at 90% and tried the 72 DPI preset. The same page measured 612 by 792 pixels and took 26,354 bytes. That smaller image may suit a thumbnail. Try your own page before choosing a setting for the whole document, since the file size depends on the artwork.',
          'JPEG quality controls how much detail the encoder keeps at those dimensions. If a site requires a particular width and your file is too large, leave the resolution alone and move the quality slider down a little. Inspect a face, a smooth patch of sky and the edges of the lettering before lowering it again.',
        ],
      },
      {
        heading: 'Check what recipients will see',
        paragraphs: [
          'Review “Include visible annotations and form values” before sharing a marked-up brochure. A handwritten price or a filled contact field could appear in the image. Open the downloaded JPG to check the result. Text already printed into the page will still be visible when the option is off.',
          'Keep the source PDF for future exports. Repeatedly opening, editing and saving a JPEG can introduce more compression artefacts. Go back to the PDF whenever you need another size.',
        ],
      },
    ],
    faq: [
      ['Are JPG and JPEG different formats?', 'Both names refer to JPEG images. The format selector says JPEG and the downloaded files use the .jpg extension.'],
      ['Can I make a black and white copy?', 'Choose “Grayscale” under “Color”. The result retains intermediate shades of grey, which can help preserve detail in photographs.'],
      ['Why are there speckles around the letters?', 'JPEG compression can blur sharp colour boundaries. Raise the quality or switch to PNG for text-heavy pages, diagrams and small labels.'],
      ['Can someone click links in the JPG?', 'The image shows how a link looks on the page. Share the PDF as well if readers need to follow links or select text.'],
      ['Does the PDF need to be uploaded?', 'Your browser renders the pages locally. You can download the images without signing in or uploading the source document.'],
    ],
    related: ['pdf-to-png', 'split-pdf', 'compress-pdf'],
  },
  'pdf-to-png': {
    title: 'Convert PDF Pages to PNG for Charts and Diagrams | FellowEra',
    description: 'Export crisp PDF pages as lossless PNG images in your browser. Pick a page, set the resolution and check the pixel dimensions before you download.',
    updated: '2026-12-16',
    image: { width: 980, height: 680, alt: 'PDF to PNG settings for page 2 with a colour bar chart and an output size of 1,275 by 1,650 pixels at 150 DPI.' },
    sections: [
      {
        heading: 'How to export a chart page as a PNG',
        paragraphs: [
          'Use PNG for a chart, floor plan or diagram with thin lines and small labels. PNG preserves the pixels the browser draws, including sharp edges between colours. The resulting image has a fixed resolution, so choose a size that will hold up where you plan to use it.',
        ],
        steps: [
          'Open the PDF and choose “Page range” under “Pages to export”. Enter the number of the page with the chart. The first physical page counts as 1.',
          'Leave “Image format” set to PNG. Keep “Color” if the legend uses different colours to identify each series.',
          'Pick a resolution or type a value in “Resolution (DPI)”. Read the output dimensions below the preview.',
          'Choose “Download image”. Insert the PNG in your slide or document at its intended size and check the smallest axis label.',
        ],
      },
      {
        heading: 'Work backwards from the width you need',
        paragraphs: [
          'A US Letter page is 8.5 inches wide in portrait orientation. To get a full-page image at least 1,200 pixels wide, divide 1,200 by 8.5 and round up to 142 DPI. The 150 DPI preset gives a little extra room.',
          'We tested the preset in Chromium with a three-page PDF. Page 2 contained a colour bar chart of pear, plum and apple trees. The downloaded PNG matched the preview dimensions. The result included the title, caption and margins around the chart.',
        ],
        example: 'Orchard notes.pdf  ·  page 2\nWidth     8.5 inches × 150 DPI = 1,275 pixels\nHeight     11 inches × 150 DPI = 1,650 pixels\nSaved as  Orchard notes - page 2.png',
      },
      {
        heading: 'Allow for cropping and enlargement',
        paragraphs: [
          'If the diagram occupies half the page width, cropping away the margins leaves roughly half the pixels across. For a chart that needs 1,200 pixels after that crop, aim for a page at least 2,400 pixels wide. When we exported the same page at 300 DPI, the PNG measured 2,550 by 3,300 pixels, enough for a half-width crop.',
          'Zoom in on the exported image to check thin grid lines and superscripts. A large PDF preview can look sharp because the viewer redraws vector lines as you zoom. For a larger PNG, export again from the original PDF at a higher resolution.',
        ],
      },
      {
        heading: 'Handle pages of different sizes in one PDF',
        paragraphs: [
          'An appendix may contain a wide engineering drawing alongside ordinary portrait pages. Use the preview arrows to check dimensions for both shapes. One resolution applies to the whole selection. If the drawing exceeds the limit, export it separately at a lower DPI.',
          'The converter accepts 36 to 600 DPI. Each image can be up to 8,192 pixels on its longest edge and 20 million pixels in total. Doubling DPI quadruples the pixel count, so reducing the resolution can help with a large poster.',
        ],
      },
    ],
    faq: [
      ['Can I export several diagrams together?', 'Yes. Enter the pages in the order you need, such as 4, 2-3. Choose “Download image ZIP” to get a separate PNG for each selected page.'],
      ['Why is there no quality slider?', 'PNG compression is lossless. Adjust the pixel dimensions with the DPI control. For a photograph where file size matters, try JPEG and compare the result.'],
      ['Will a higher DPI sharpen a blurry scan?', 'A higher setting can render fine vector detail. A low-resolution source scan already has a fixed amount of detail, so extra pixels may just enlarge the blur.'],
      ['Can I copy the text from the PNG?', 'A PNG stores pixels. Keep the PDF available for text selection and provide a text description of the chart for readers using assistive technology.'],
      ['Where does the conversion happen?', 'The browser renders the selected PDF pages on your device. You can use the converter without an upload or a sign-in.'],
    ],
    related: ['pdf-to-jpg', 'split-pdf', 'ocr-pdf'],
  },
  'ocr-pdf': {
    title: 'PDF OCR – Make Scans Searchable in Your Browser | FellowEra',
    description: 'Add searchable text to a scanned PDF while keeping the page images. Choose the scan language, check uncertain words and save a corrected copy locally.',
    updated: '2026-12-16',
    image: { width: 1130, height: 872, alt: 'OCR review showing a search for 5284, the matching number highlighted on the original scan and the field for correcting it.' },
    sections: [
      {
        heading: 'How to make a scanned PDF searchable',
        paragraphs: [
          'Try selecting a few words in the middle of the page. If the whole page acts like one picture, optical character recognition (OCR) can add a layer of text for searching and copying. The scanned page stays visible, so you can still check a match against the original print.',
        ],
        steps: [
          'Open an unencrypted PDF without a digital signature, up to 128 MiB. For a long scan, test a representative page first.',
          'Under “Pages to recognize”, choose “Page range” and enter a page number or a selection such as 2, 4-7. The saved copy keeps all pages.',
          'Set “Recognition language” to the language of the printed text. Add a second language for bilingual pages, then choose “Recognize scanned text”.',
          'Select a page marked “Text added”. Check the words against the scan, make any corrections and choose “Download searchable PDF”.',
          'Open the downloaded copy and search for a distinctive name or number that you can see on the original page.',
        ],
      },
      {
        heading: 'Check an archive number from start to finish',
        paragraphs: [
          'For our Chromium test we turned a page of English field notes into a 150 DPI image and placed that image alone in a one-page PDF. The reference number was visible near the bottom, but the source had no text to copy.',
          'After recognition we typed 5284 into “Find recognized text”. The review highlighted the number in the original scan. We downloaded the PDF and checked that its text layer contained the same four digits. Try this with a reference you already know before relying on search across a larger archive.',
        ],
        example: 'Field scan.pdf             Image only\nPrinted reference          5284\nField scan.searchable.pdf  5284 in the text layer',
      },
      {
        heading: 'Correct a word when searching for it fails',
        paragraphs: [
          'A misread digit can make an exact search miss the very word you want to fix. Clear the search field and try a shorter fragment, or select the word on the scan. Compare similar characters such as a zero and a capital O, then type the right value in “Correct recognized word”.',
          'Use “Only uncertain words” to narrow the review. Clear that filter before checking important names, amounts and dates. Even a confident reading can be wrong. If you mistype a correction, choose “Restore recognized word” to recover the first reading.',
        ],
      },
      {
        heading: 'When a page has a searchable heading and a scanned body',
        paragraphs: [
          'A report can have a selectable header above a scanned receipt. Leave “Include scan areas on pages with selectable text” enabled to check the image areas too. When several areas are detected, use “Scan area to review” to inspect them in turn.',
          'Look for “Some areas skipped” in the page results. Search for a word from the receipt itself. Finding the report heading alone tells you very little about whether you can find the receipt later.',
        ],
      },
    ],
    faq: [
      ['Does correcting a word change the visible scan?', 'Corrections affect the searchable text layer. The photographed letters stay visible. Clearing a word from the layer cannot hide sensitive information on the page.'],
      ['What does “Already searchable” mean?', 'The page already contains selectable text. Try searching the downloaded copy for a phrase in the body and check any skipped areas separately.'],
      ['Why does a page say “No text found”?', 'Check the language, orientation and print quality. If the letters are faint or cut off, try a clearer scan of that page.'],
      ['Can I get an editable Word file instead?', 'Use PDF to Word and enable recognition for scanned pages. That tool rebuilds paragraphs so you can change the wording and layout.'],
      ['Is my scan sent to an OCR service?', 'Recognition runs locally in your browser. The browser may need to download recognition data for the selected language. Keep the tab open while it processes your file.'],
    ],
    related: ['search-pdf', 'pdf-to-word', 'split-pdf'],
  },
};
