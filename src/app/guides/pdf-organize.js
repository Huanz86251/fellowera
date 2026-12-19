export default {
  'batch-compress-pdf': {
    title: 'Batch Compress PDFs and Download a ZIP | FellowEra',
    description: 'Compress up to 20 PDFs in your browser without uploading them. Compare pages, inspect savings per file and choose which originals to keep in the ZIP.',
    updated: '2026-12-16',
    image: {
      width: 830, height: 512,
      alt: 'Batch results for two inlet scans and field notes, with individual size savings, Compare pages controls and three PDFs ready to download in a ZIP.',
    },
    sections: [
      {
        heading: 'How to compress multiple PDFs and keep them separate',
        paragraphs: [
          'A grant application may require a separate PDF for every receipt, even when you send them all together. Batch compression gives each file its own result. You can check a single receipt, save that copy for an upload form and download the complete set for your records.',
        ],
        steps: [
          'Select several PDFs together or drop them here. Use “Add PDFs” for files in another folder.',
          'Check the number of files against your list. If a file was skipped, read the notice before starting the batch.',
          'Choose one image quality setting for the group. Start with “Balanced” for ordinary scans.',
          'Select the compression button showing your file count. Wait for the rows to show their results.',
          'Open “Compare pages” for a smaller copy. Inspect fine print and pale markings, then use the download icon on that row or choose “Download ZIP”.',
        ],
      },
      {
        heading: 'Group files by the detail you need to preserve',
        paragraphs: [
          'Put documents from the same scanner in one batch. Try a separate run for floor plans, where a thin wall or a small dimension can disappear at the resolution that works for letters. Use “High quality” for the plans or “Preserve images” when every image pixel matters.',
          'Open “Image settings” to see which values a preset applies. If you adjust them, test a few representative files first. Include the faintest scan and the page with the smallest type. A sharp cover page can hide a poor result deeper in the document.',
        ],
      },
      {
        heading: 'What happened to three field survey files',
        paragraphs: [
          'We ran “Balanced” in Chromium on two simulated scans, each containing a single 1,440 × 1,920 pixel JPEG, and an eleven-page workbook drawn with text and vector shapes. The scans contained textured paper, a chart and a table. We downloaded the ZIP and checked each entry against its result row.',
        ],
        example: 'North-inlet.pdf    ≈ 1.15 MB → 145.5 KB\nSouth-inlet.pdf    ≈ 1.15 MB → 146.1 KB\nField-notes.pdf    ≈ 9.2 KB  →   6.5 KB',
      },
      {
        heading: 'Check the archive before sending it',
        paragraphs: [
          'The scans accounted for almost all of the roughly 2 MB saved in this example. A folder of small text documents might show very little improvement. Look at each final size if the recipient sets a limit per attachment.',
          'Some rows may keep the original, including signed or encrypted files and documents that did not shrink. If “Include kept originals in the ZIP” appears, clear it to collect only smaller copies. Compare the ZIP count with your original list again. Extract the archive and open the files you plan to send.',
        ],
      },
    ],
    faq: [
      [
        'How many PDFs can I add at once?',
        'A batch accepts up to 20 PDFs, at most 134.217728 MB each and 268.435456 MB in total. For example, three 100 MB files fit individually but need two batches.',
      ],
      [
        'Can I set a 2 MB limit for every PDF?',
        'The batch shares an image preset. Use the single PDF compressor for each file that still exceeds your limit. Start that pass from the original to avoid encoding an already compressed image twice.',
      ],
      [
        'Why is my ZIP almost as large as the PDFs inside?',
        'JPEG images and many PDF streams already use compression. A ZIP makes the group easier to transport even when packing the finished copies saves very few additional bytes.',
      ],
      [
        'Can I download just one result on my phone?',
        'Use the download icon beside that file. Open the result from your downloads folder and check that the smallest numbers are readable at the zoom level you normally use.',
      ],
      [
        'Do the files leave my computer during compression?',
        'The browser processes the batch locally. You can work without an account. Save the results before closing the tab, and choose a private download folder on a shared computer.',
      ],
    ],
    related: ['compress-pdf', 'merge-pdf', 'split-pdf'],
  },
  'compress-pdf': {
    title: 'Compress a PDF Online with a Size Limit | FellowEra',
    description: 'Compress a PDF to a KB or MB target in your browser. Check a scan under 500 KB, compare fine print page by page and verify the saved size.',
    updated: '2026-12-19',
    image: {
      width: 780, height: 1026,
      alt: 'The North inlet scan under a 500 KB limit, with a movable comparison divider across the chart and a compressed size of 145,509 bytes.',
    },
    sections: [
      {
        heading: 'How to compress a PDF for a 500 KB upload limit',
        paragraphs: [
          'Read the size rule on the form first. A limit of 500 KB per document and a limit of 500 KB for all attachments call for different targets. If two files must share the allowance, reserve enough space for the second before compressing the first.',
        ],
        steps: [
          'Choose one unsigned, unencrypted PDF. Keep the original for another attempt if the first copy loses detail.',
          'Start with “Balanced” for a scan. If the pictures must stay at their original resolution and quality, choose “Preserve images”.',
          'For a 500 KB limit, enter 500 in “Maximum file size (optional)” and leave the unit set to KB. You can leave this field empty when you only want a smaller copy.',
          'Choose “Prepare preview”. Read the actual byte count and check whether the copy fits.',
          'Move the comparison divider across small text and use “Zoom detail” to inspect it. Choose “Download compressed PDF” once you are happy with the result.',
        ],
      },
      {
        heading: 'A measured example with a scanned chart',
        paragraphs: [
          'We made a one-page field log with a chart, probe numbers and temperature readings on a textured background. The PDF contained one simulated scan, a 1,440 × 1,920 pixel JPEG. We tested it in Chromium with “Balanced” and a 500 KB maximum. The preview reported one image reduced in resolution. The downloaded file matched the displayed byte count.',
        ],
        example: 'Original      1,121,412 bytes\nLimit           500,000 bytes\nSaved copy      145,509 bytes   (87% smaller)',
      },
      {
        heading: 'Check the faintest page before you upload',
        paragraphs: [
          'On a two-page application the first page may be a clean form and the second a faded receipt. Switch to the receipt and slide the divider across a small amount such as 18.05. Losing the point changes the amount even when every digit survives.',
          'A detail warning is a reason to inspect the scan. If you choose “Try higher quality without the size limit”, check the byte count again. The clearer copy may exceed the allowance.',
        ],
        comparison: {
          caption: 'What fits a 500 KB allowance?',
          columns: ['Upload rule', 'Bytes available for this PDF'],
          rows: [
            ['One PDF up to 500 KB', '500,000 bytes. A copy of 500,001 bytes is over the limit.'],
            ['500 KB shared with a 162,000-byte attachment', '338,000 bytes remain. Set the PDF target to 338 KB or less.'],
          ],
        },
      },
      {
        heading: 'Choose what to trade for a smaller file',
        paragraphs: [
          'Open “Image settings” to separate two decisions. JPEG quality controls how much image detail survives encoding. The maximum image edge limits the pixel count along the longer side. Leave the edge field blank to keep the dimensions when testing JPEG quality alone. Clear the size target for this comparison, as the compressor may try lower settings to reach a target.',
          'On the field log, check that a decimal point remains visible between two digits. On a photograph, look at smooth areas such as the sky for blocks or bands. If fine marks blur, try “High quality” on the original and compare again.',
        ],
      },
      {
        heading: 'When the copy still exceeds the limit',
        paragraphs: [
          'Try “Smaller” if some loss of image detail is acceptable. It allows JPEG conversion for lossless colour scans. If that makes labels unreadable, check whether the recipient accepts separate parts. Splitting at a chapter boundary can preserve the detail required to interpret a map or a technical drawing.',
        ],
      },
    ],
    faq: [
      [
        'Can I compress a PDF without losing image quality?',
        '“Preserve images” compacts the PDF structure while leaving the pictures intact. Savings depend on how the file was created. Keep the original if the tool reports no smaller copy.',
      ],
      [
        'Why is 500 KB different from 500 KiB?',
        'The target uses 1,000 bytes per KB. A file shown as 500 KiB contains 512,000 bytes, which exceeds a 500,000 byte limit. Use B if the form gives an exact byte count.',
      ],
      [
        'Why did a long report shrink less than a one-page scan?',
        'A page of typed text can occupy very little space. Scanned pages store entire pictures, including the paper texture. There can be far more data to reduce in one large image.',
      ],
      [
        'Can compression make the words in a scan searchable?',
        'A smaller image still contains pixels. Use PDF OCR to add a searchable text layer. Check the size again after recognition because the extra layer changes the file.',
      ],
      [
        'Do I need to upload my PDF or sign in?',
        'No. Compression and the page comparison run in your browser. Save your copy locally before closing the page. You decide where to send the finished document.',
      ],
    ],
    related: ['batch-compress-pdf', 'split-pdf', 'ocr-pdf'],
  },
  'merge-pdf': {
    title: 'Merge PDF Files and Select Page Ranges Online | FellowEra',
    description: 'Merge selected PDF pages, photos and spreadsheet ranges in your browser. Alternate front and back scans and check the final order before saving.',
    updated: '2026-12-19',
    image: {
      width: 1120, height: 858,
      alt: 'Review combined PDF shows Field-packet.pdf with five pages from three files. The preview identifies the cover as page one of Field-notes.pdf.',
    },
    sections: [
      {
        heading: 'Merge page ranges from three PDFs into one five-page packet',
        paragraphs: [
          'Take the cover and two pages from a field workbook, then add two one-page scans. You should have five pages in all. Counting them before you begin makes it easy to spot an extra cover or a missing scan in the review.',
        ],
        steps: [
          'Choose the source files together. Use “Add files” to bring in another PDF, a photo or a worksheet from a different folder.',
          'Choose “File by file” and drag the entries into reading order. Put the document containing the cover first.',
          'Select a file to see its source pages. To keep pages one, two and six, enter 1-2, 6 in the range box and choose “Select by range”.',
          'Read the page order and selected count for each file. Choose how bookmarks should appear in the result.',
          'Select “Review combined PDF”. Check the total, step through the pages and give the finished PDF a distinctive file name. Choose “Download combined PDF”.',
        ],
      },
      {
        heading: 'A five-page field packet from three files',
        paragraphs: [
          'We tried this in Chromium with an eleven-page field workbook and two one-page scan PDFs. We kept the cover, the location list and the equipment chart from the workbook. We placed the north and south readings after those pages. The downloaded PDF had five pages. The equipment chart moved from source position six to position three.',
        ],
        example: 'Source                Selection    Final positions\nField-notes.pdf       1-2, 6       1, 2, 3\nNorth-inlet.pdf       1            4\nSouth-inlet.pdf       1            5',
      },
      {
        heading: 'Pair the front and back of scanned sheets',
        paragraphs: [
          'If you scanned all the fronts in one pass and all the backs in another, put the fronts first and choose “Alternate pages”. Read the first two pairs in the preview. A feeder can return the backs in reverse order, so the back of the last sheet may appear behind the first front.',
          'Check the two source sequences independently. For a three-sheet example, you could select 3, 2, 1 in the backs file to reverse that sequence. A missing blank back can also shift every later pair. Check the final sheet as well as the first.',
        ],
        comparison: {
          caption: 'Three sheets when the backs come out in reverse order',
          columns: ['Sheet', 'Source pages to pair', 'Pages in the merged PDF'],
          rows: [
            ['First', 'Front 1 with back 3', '1 and 2'],
            ['Second', 'Front 2 with back 2', '3 and 4'],
            ['Third', 'Front 3 with back 1', '5 and 6'],
          ],
        },
      },
      {
        heading: 'Make a long packet easier to navigate',
        paragraphs: [
          'Choose “One bookmark per source file” to give readers a short list of documents. “Group bookmarks by source file” is useful when several reports each have an introduction and an appendix. Review the opening page and test the bookmarks in the downloaded copy, especially after omitting a page that used to start a section.',
        ],
      },
    ],
    faq: [
      [
        'Can I fix the order after I see the preview?',
        'Choose “Back to files”, move the source or adjust its page range, then review again. The source name and page number below the preview help you identify the exact page to change.',
      ],
      [
        'Can I include just one table from Excel?',
        'Add an XLSX file, select the worksheet and choose the cell range containing the table. Include the heading row and check the rightmost column in the preview. If a formula has no saved result, recalculate and save the workbook in Excel, then add it again. CSV and TSV files also work.',
      ],
      [
        'Why does the page number printed on my chart still say six?',
        'The printed number belongs to the original page artwork. Moving that page changes its position in the packet. Use the new position when writing directions for readers.',
      ],
      [
        'Will the merged PDF be small enough to email?',
        'Look at the size in the review. Large scan images often dominate the result. Try compressing the combined PDF if it exceeds the attachment allowance, then check that labels are still legible.',
      ],
      [
        'Where are the source files processed?',
        'The browser assembles the packet on your device without an account or a file upload. Save the combined file under a new name so you can repeat the selection from the original documents.',
      ],
    ],
    related: ['split-pdf', 'compress-pdf', 'search-pdf'],
  },
  'split-pdf': {
    title: 'Split PDF by Pages, Bookmarks or File Size | FellowEra',
    description: 'Split a PDF in your browser without uploading it. Choose page breaks, chapter bookmarks or a size limit, then download the separate PDFs together in a ZIP.',
    updated: '2026-12-16',
    image: {
      width: 470, height: 578,
      alt: 'Split PDF preview for an eleven-page workbook, with five pages per PDF and three output ranges covering pages 1–5, 6–10 and 11.',
    },
    sections: [
      {
        heading: 'How to divide a PDF into equal groups of pages',
        paragraphs: [
          'Use a fixed page count for repeated sets such as two-page statements or five-page worksheets. First check whether the scanner added a cover or skipped any blank backs. One extra page at the beginning moves every later break and can mix two recipients’ statements.',
        ],
        steps: [
          'Open a PDF with at least two pages, or choose “Try an example” to explore the controls.',
          'Select “By page count”. Enter the number of pages that belong together in “Pages per PDF”. Enter 1 for a separate PDF per page.',
          'Review the proposed file names and ranges. Check that the first page of each new part begins where you expect.',
          'Review “Keep matching bookmarks” and “Keep reading structure”. Leave them selected if you want to retain that information where available.',
          'Choose “Download ZIP”. Extract the files and check each boundary before sharing the parts separately.',
        ],
      },
      {
        heading: 'What happens when the count leaves one page over',
        paragraphs: [
          'We opened an eleven-page PDF called Field-notes.pdf in Chromium, entered 5 and downloaded the ZIP. The preview listed three files. We opened each PDF from the archive and counted five pages, five pages and one page. The last file contained the workbook’s final page, “Next visit”.',
        ],
        example: 'Field-notes-pages-01-05.pdf    Pages 1–5\nField-notes-pages-06-10.pdf    Pages 6–10\nField-notes-page-11.pdf        Page 11',
      },
      {
        heading: 'Make breaks at specific pages or chapter headings',
        paragraphs: [
          'For unequal sections, select “Choose cut points”. Each number in “Cut after pages” ends a part. To keep the last page of our workbook with the previous two, enter 5, 8. The resulting ranges are 1–5, 6–8 and 9–11. You can also choose the thumbnails of the pages that should end each part.',
          'If the document has a navigable outline, try “By top-level bookmarks”. Each distinct starting page at that level can begin a new part. A bookmark on page four leaves pages one through three together as front matter if there is no earlier bookmark. Check that the bookmarks point to chapter openings.',
        ],
      },
      {
        heading: 'Stay within a per-file upload limit',
        paragraphs: [
          'Use “By file size” and enter the “Maximum size per PDF”. For a 2,000,000-byte allowance, enter 2 and select MB. For an exact limit in bytes, choose B and enter the whole number. Select “Prepare ZIP” to check the actual sizes before downloading.',
          'A full-page photograph can take more space than a whole chapter of text. Expect uneven page counts with this method. If a single page exceeds the allowance, try compressing a copy of the source and splitting that copy again.',
        ],
      },
    ],
    faq: [
      [
        'How do I save only pages three to seven?',
        'Choose “Extract page range · One PDF” and enter 3-7. Splitting covers the entire document, so extraction saves you sorting through the other pages.',
      ],
      [
        'Why are my chapter titles missing from the split options?',
        'A printed contents page can exist without PDF bookmarks. The bookmark method needs a top-level destination after page one. Use cut points if the chapter headings only appear as page text.',
      ],
      [
        'Do I enter the page number printed in the footer?',
        'Count from the first page of the PDF, including the cover and preliminary pages. If the printed numbering starts later, use the thumbnails to locate the actual break.',
      ],
      [
        'Will a link to another chapter still work?',
        'Page links can stay active within the same output PDF. A destination in a separate part is outside that file. Test important links and send a list of the relevant file names with the chapters.',
      ],
      [
        'Can I split a private document without an upload?',
        'Yes. The browser prepares the files on your device without an account. Remember that the ZIP includes every part. Send only the extracted PDF intended for each recipient.',
      ],
    ],
    related: ['merge-pdf', 'compress-pdf', 'search-pdf'],
  },
};
