export default {
  'search-pdf': {
    updated: '2026-12-16',
    title: 'Search a PDF for Words, Phrases and Numbers | FellowEra',
    description: 'Search one PDF in your browser, jump between matches and check the surrounding text. Match whole words, ignore accents or use OCR for scanned pages.',
    sections: [
      {
        heading: 'How to search a PDF for a word or phrase',
        paragraphs: [
          'Start with the most distinctive part of the text you remember. In a tenancy agreement, searching for “fair wear” will usually take you closer to the relevant clause than searching for “property”.',
        ],
        steps: [
          'Open the PDF or try the example document.',
          'Enter your phrase in “Find PDF text”, or type “layout” in the example.',
          'Choose “Search” and check how many pages contain a match.',
          'Select a page in the results to see the first occurrence on that page.',
          'Use “Next match” and “Previous match” to read each occurrence in context.',
        ],
      },
      {
        heading: 'Choose which spellings count',
        paragraphs: [
          'Use “Whole words” to find “rent” without also picking up “rental”. Turn on “Match case” when capital letters change the meaning, for instance when looking for the country abbreviation “US” in a report that also contains “us”.',
          'If you are unsure how a name is spelt, “Ignore accents” lets you try “Jose” for “José”. Check the names on the page before assuming that two similar results refer to the same person.',
        ],
      },
      {
        heading: 'Example of a reference split by spaces',
        paragraphs: [
          'An invoice number may look continuous on screen even when the PDF stores spaces between the digits. Turn on “Ignore spaces” to look for both versions in one pass. Keep any punctuation that belongs to the reference.',
        ],
        example: 'Search for  INV-0428\nPage 2      INV-0428\nPage 7      INV-04 28',
      },
      {
        heading: 'Check which pages the reader could search',
        paragraphs: [
          'The reader accepts one PDF up to 180 MiB. Look below the search controls for warnings about pages with no selectable text, pages the reader could only partly extract and pages it could not read. Check those pages separately before relying on a result of zero matches.',
        ],
      },
    ],
    faq: [
      [
        'Which keyboard shortcuts move between matches?',
        'With the PDF reader active, press Ctrl+F or Command+F on a Mac to reach the search box. Press F3 to move forwards and Shift+F3 to move backwards. With the cursor in the box, you can also use Enter and Shift+Enter to step through results.',
      ],
      [
        'Why are there more matches than matching pages?',
        'The results list groups occurrences by page. If a reference appears three times on page 4 and once on page 9, you will see two matching pages and four matches. Use the arrows to check all three places on page 4.',
      ],
      [
        'How do I search a scanned PDF?',
        'Try selecting a word on the scan. If the page is just an image, choose “Make scanned pages searchable” when offered. Check the recognition language and create a copy using optical character recognition (OCR). Compare important figures with the scan, especially zeros and the letter O.',
      ],
      [
        'Why does a phrase fail when I can see it on the page?',
        'A printed hyphen, a line break or a change of column can split a phrase. Try the most unusual word on either side, then read the surrounding lines. If you copied the phrase from another document, check the spelling and punctuation against this PDF.',
      ],
      [
        'Can I save the search highlights?',
        'Search highlights help you follow the current result while reading. Reset clears the search and its highlights. To send a marked passage to someone else, open the PDF editor, add a highlight to the relevant words and download the edited copy.',
      ],
    ],
    related: ['ocr-pdf', 'batch-replace-pdf-text', 'pdf-to-text'],
  },
  'remove-pdf-metadata': {
    updated: '2026-12-16',
    title: 'Remove Metadata from a PDF and Check the Copy | FellowEra',
    description: 'Remove author, title, file identifiers and XMP metadata from a PDF in your browser. Check the findings and compare pages before saving a separate copy.',
    sections: [
      {
        heading: 'How to remove metadata from a PDF',
        paragraphs: [
          'A report can carry the name of the person who created the original template even if their name appears nowhere on the pages. Check the properties before sending a report for anonymous review or publishing a final version.',
        ],
        steps: [
          'Choose an unsigned, unencrypted PDF on your device.',
          'Under “Findings”, check the count beside “Document properties and XMP” and open “See examples” if available.',
          'Keep that category selected and choose “Prepare reviewed copy”.',
          'Check that the count has fallen to zero and use “Preview file” to compare the copy with the source.',
          'Choose “Download reviewed PDF” and check the filename before sharing it.',
        ],
      },
      {
        heading: 'What the metadata check covers',
        paragraphs: [
          'The PDF can store a title, author, subject, keywords and custom properties in its document information. It can also carry file identifiers and separate metadata in a format called XMP. Some applications attach XMP to individual pages.',
          'FellowEra removes these properties together in your browser. It reopens the rewritten copy, checks the page count against the original and looks again for the selected category. The original file stays available for comparison.',
        ],
      },
      {
        heading: 'Example of an anonymous review copy',
        paragraphs: [
          'Suppose the author saved a paper as Taylor-draft.pdf. The author property disappears from the reviewed copy, but the suggested download name still gives a clue to the author’s identity. Choose a neutral filename before submitting it.',
        ],
        example: 'Source file       Taylor-draft.pdf\nSuggested copy    Taylor-draft.reviewed.pdf\nSubmission name   Paper-104.pdf',
      },
      {
        heading: 'What a zero count means',
        paragraphs: [
          'Zero means the check found no remaining items in the selected category. A byline, acknowledgements, answers in a form and names in scanned images can still identify someone. Read the pages and review attachments and comments separately.',
        ],
      },
    ],
    faq: [
      [
        'Can I remove just the author and keep the title?',
        'The metadata tool clears the category as a whole. If a meaningful title is useful for readers, remove the metadata first, then use the PDF document title tool on the reviewed copy. Check the properties once more after saving the title.',
      ],
      [
        'How do I remove a name printed on the page?',
        'Use PDF redaction for sensitive text or images on a page. Check each place the name appears, including headers and footers. After redaction, inspect the resulting pages and search the saved file for the name. Check the metadata on that final version too.',
      ],
      [
        'Why does the tool still report findings in other categories?',
        'Attachments, review notes and hidden layers have their own checks. Choose “Check PDF privacy” to inspect those categories and decide which material to keep. Review the result carefully, particularly if readers need an attachment or use layers to switch between views.',
      ],
      [
        'Can I clean a digitally signed or encrypted PDF?',
        'You can inspect metadata findings for a digitally signed PDF, but the tool leaves the signed file intact. Request an unsigned copy if you need to make changes before signing. For an encrypted file, open an authorised, unencrypted copy to run the check.',
      ],
      [
        'Why did metadata reappear after I saved the PDF again?',
        'A PDF editor can add its own software name, modification date or other properties when saving a file. If the document needs further edits, finish those first. Run the metadata check on the exact copy you plan to send, then avoid saving it again in another application.',
      ],
    ],
    related: ['redact-pdf', 'pdf-document-title', 'extract-pdf-attachments'],
  },
  'batch-replace-pdf-text': {
    updated: '2026-12-16',
    title: 'Find and Replace Text Across PDF Pages | FellowEra',
    description: 'Find and replace selectable text across pages of one PDF. Choose matches by page and wording, preview the changes and download an edited copy.',
    sections: [
      {
        heading: 'How to find and replace text in a PDF',
        paragraphs: [
          'Use a batch replacement when the same correction belongs in several places. A new project code might belong in every current heading while the old code still belongs in a quotation or a change log.',
        ],
        steps: [
          'Open one PDF with selectable text and enter the old wording in “Find original text”.',
          'Enter the correction in “Replace with”.',
          'Leave “Search pages” blank for the whole document or enter a range such as “1, 3-5”.',
          'Choose “Find matches” and untick any occurrences you want to keep.',
          'Choose “Preview selected replacements” and check the wording and spacing on each affected page.',
          'Choose “Apply selected replacements”, then “Download PDF” to save a copy.',
        ],
      },
      {
        heading: 'Match a complete code or keep capital letters',
        paragraphs: [
          '“Whole words” helps distinguish a short code from a longer one. Use “Match case” if letter case distinguishes two references. Read the snippets beside the matches, especially when a code also forms part of a longer reference with punctuation.',
          'For a word such as “branch”, turn off “Match case” and try “Preserve capitalization”. Entering “office” can then change “Branch” to “Office” and “BRANCH” to “OFFICE” in the same edit.',
        ],
      },
      {
        heading: 'Example of a selective correction',
        paragraphs: [
          'Search for KIT-014 and enter KIT-021 as the replacement. Select “Whole words” to exclude KIT-0140. Untick the historical reference in the dispatch log so that it keeps the original code.',
        ],
        example: 'Current order    KIT-014    → KIT-021\nLarger pack      KIT-0140   → KIT-0140\nDispatch log     KIT-014    → KIT-014',
      },
      {
        heading: 'Limits on batch edits',
        paragraphs: [
          'A search shows up to 500 matches. Narrow the page range to reach later occurrences. Enter one line of replacement text. Some layouts, fonts and scripts cannot be rewritten reliably, even when you can select the original words.',
        ],
      },
    ],
    faq: [
      [
        'Can I replace text in a scanned image?',
        'The batch tool needs editable page text. Optical character recognition can help you locate a word in a scan, but the printed letters may still be part of the underlying image. For a corrected scan, edit the source document or image and export a new PDF.',
      ],
      [
        'Why is a match unavailable for selection?',
        'A result can already use the replacement wording, or the editor may be unable to isolate the letters from nearby content. Check the message beside the match. If it says “Edit this location individually”, try the single text edit tool on that occurrence.',
      ],
      [
        'What if the replacement is longer than the original?',
        'Review the ends of lines, nearby numbers and any change of typeface in the preview. A heading may have room for the new wording while a table cell does not. Choose “Back to matches” to shorten the correction or omit a tight occurrence.',
      ],
      [
        'Can I delete repeated words by leaving the replacement empty?',
        'Yes. Leave “Replace with” empty, select the occurrences and preview the removals. Check for double spaces and stranded punctuation before confirming. For confidential material, use the PDF redaction tool and review the resulting copy for other places where the information appears.',
      ],
      [
        'How can I check that I changed the right references?',
        'Search the downloaded copy for both codes. Each remaining old code should have a reason to stay. Check the new code against the source order and compare the PDFs if needed. In the editor, Undo reverses the applied batch in one step.',
      ],
    ],
    related: ['edit-pdf-text', 'search-pdf', 'compare-pdf', 'redact-pdf'],
  },
  'flatten-pdf-form-fields': {
    updated: '2026-12-29',
    title: 'Flatten PDF Form Fields and Keep Others Fillable | FellowEra',
    description: 'Flatten selected PDF form fields into page content and leave others fillable. Compare answers with the original before downloading the fixed copy.',
    sections: [
      {
        heading: 'How to flatten PDF form fields selectively',
        paragraphs: [
          'Flattening turns the visible answer in a selected field into part of the PDF page. This is useful when one person completes the first half of a form and a colleague still needs to fill in the rest.',
        ],
        steps: [
          'Open the PDF containing the answers you want to keep.',
          'Review the preselected filled fields and untick any answers the recipient may need to revise.',
          'Check the page numbers beside each field, especially when a name appears on several pages.',
          'Choose “Prepare fixed copy” and compare the answers with the original.',
          'Choose “Download fixed copy”, reopen it and try entering text in a field you left editable.',
        ],
      },
      {
        heading: 'Choose between filled fields and all fields',
        paragraphs: [
          '“Select filled” picks eligible fields with values. Check tick boxes and lists individually to make sure the selection reflects the answers you mean to fix. “Select all fields” also includes eligible blanks, so a recipient could lose the space intended for a later answer.',
          'For a long form, use “Find fields” to search by name or value. If you only need to fix one or two answers, start with “Clear selection” and tick those fields individually.',
        ],
      },
      {
        heading: 'Example of a travel claim awaiting approval',
        paragraphs: [
          'An employee has entered a claim reference and destination. The manager still needs to add a cost centre and approve the claim. Check the reference on both the cover sheet and the expenses page.',
        ],
        example: 'Claim reference   TR-1082   Fixed on pages 1 and 2\nDestination       Leeds     Fixed on page 2\nCost centre       Blank     Fillable on page 2\nApproved          Unticked  Fillable on page 2',
      },
      {
        heading: 'Which PDFs can I flatten?',
        paragraphs: [
          'Use an unsigned, unencrypted PDF up to 128 MiB with interactive AcroForm fields. A scan of a paper form may have printed boxes without any controls to flatten. XFA forms need a compatible reader. Password fields stay in the form.',
          'Some forms show a reference number only on paper. If any copy of a field is print-only, FellowEra leaves the whole field in the form, even when you choose “Select all fields”. Check the number in print preview before sending the PDF.',
          'If a field is hidden everywhere, flattening it removes the field and its value from the form. Leave it unselected if the recipient needs that data.',
        ],
      },
    ],
    faq: [
      [
        'Can I flatten just one appearance of a repeated field?',
        'A single field can display its value in several places. If the field list shows pages 1 and 2 for one answer, selecting it fixes both appearances. Leave that field editable if the recipient needs to update the answer from either page.',
      ],
      [
        'Why does my selection trigger a calculation warning?',
        'A total may need the values in quantity and price fields. Flattening those inputs can leave the formula without the values it reads. Keep the inputs editable if the total must update, or check the final figures and select the dependent result as well.',
      ],
      [
        'Will flattening prevent someone from changing the PDF?',
        'The selected answers lose their interactive form controls. Someone with a PDF editor may still change the page content. Keep the original fillable file for corrections and use an appropriate signing process if the recipient needs to verify the integrity of the document.',
      ],
      [
        'What should I look for in the comparison?',
        'Check the last line of long addresses, the selected option in each list and the marks in small tick boxes. When the tool rebuilds an appearance from a stored value, compare the wording and the way it fits inside the available space.',
      ],
      [
        'Does this also flatten comments and highlights?',
        'Form fields and review annotations have separate controls. To fix visible marks such as highlights, use the PDF annotation flattening tool. If your document needs both operations, reopen the final copy and check that the fields reserved for the next person still work.',
      ],
    ],
    related: ['fill-pdf', 'flatten-pdf-annotations', 'pdf-editor'],
  },
  'add-pdf-table-of-contents': {
    updated: '2026-12-16',
    title: 'Add a Clickable Table of Contents to a PDF | FellowEra',
    description: 'Turn PDF bookmarks into printable contents pages with clickable links. Choose which levels to include, where to insert them and how to show page numbers.',
    sections: [
      {
        heading: 'How to add a table of contents to a PDF',
        paragraphs: [
          'A bookmark helps someone reading on screen. A contents page also gives someone holding a printed copy a way to find a chapter. FellowEra uses the bookmark titles and destinations to build linked pages that you can print with the document.',
        ],
        steps: [
          'Open a PDF with at least one bookmark pointing to a page in the document.',
          'Set “Contents title” and choose where the new pages belong under “Insert at”.',
          'Choose “Bookmark levels” and untick entries you want to leave out.',
          'Select the page numbering style, paper size and font size.',
          'Choose “Preview contents” and check long chapter titles and page numbers.',
          'Choose “Download PDF”, reopen the copy and try a link near the end of the list.',
        ],
      },
      {
        heading: 'Choose the numbers readers will see',
        paragraphs: [
          'Use “Original page labels” when the PDF already has navigation labels that match the printed pages. This can preserve a Roman numeral such as iv for a preface or a label such as A-2 for an appendix.',
          'Use “Physical pages after insertion” when readers count from the first page of the new PDF. Inserting pages shifts the positions of later chapters. Any numbers already printed in the original footers stay in place.',
        ],
      },
      {
        heading: 'Example of a handbook with a cover',
        paragraphs: [
          'The first chapter starts on the third page of a handbook, where the PDF page label is 1. Insert two contents pages after the cover. Both numbering options link to the same chapter, now on the fifth page.',
        ],
        example: 'Original page labels              Getting started    1\nPhysical pages after insertion    Getting started    5',
      },
      {
        heading: 'Document and contents limits',
        paragraphs: [
          'Use an unsigned, unencrypted PDF up to 128 MiB without XFA forms. A copy can include up to 5,000 contents entries across at most 200 generated pages. Reduce the number of levels or select fewer entries if the list is too long.',
        ],
      },
    ],
    faq: [
      [
        'How can I create contents if my PDF has no bookmarks?',
        'Add bookmarks for the chapters first. Where available, choose “Create bookmarks from headings” to review possible chapter titles, or “Create bookmarks from a contents page” if a printed list already exists. Check each proposed destination and save the bookmarked PDF before generating the new pages.',
      ],
      [
        'Can I include chapters without every subsection?',
        'Choose “Top level only” under “Bookmark levels” if the chapter bookmarks sit at the top of the outline. For a more detailed list, include another level and remove unwanted entries individually. Check the preview in case an important chapter sits under a part heading.',
      ],
      [
        'Why is a bookmark unavailable or missing from the list of links?',
        'A contents link needs a destination inside the current PDF. A bookmark pointing to a website or a missing destination cannot supply one. A grouping heading can still appear above the selected chapters it contains, even if the heading itself has no page to open.',
      ],
      [
        'Can I insert the contents after several introductory pages?',
        'Choose “Before a chosen page” under “Insert at”. For a cover and two introductory pages, choose the fourth page of the original file. Confirm a typed destination with “Use page” and check the PDF page number shown beneath the generated preview.',
      ],
      [
        'Can readers jump back to the contents?',
        'Select “Add a bookmark for the contents” before generating the copy. Readers can then open that bookmark from the navigation panel of a compatible PDF reader. Try it after following a chapter link to check that it returns to the start of the contents.',
      ],
    ],
    related: ['add-pdf-bookmarks', 'pdf-page-labels', 'add-page-numbers-to-pdf'],
  },
  'pdf-bates-numbering': {
    updated: '2026-12-16',
    title: 'Bates Numbering for Multiple PDF Files | FellowEra',
    description: 'Add continuous Bates numbers across selected PDF pages. Set a prefix, skip covers and preview the sequence, then download separate PDFs and a CSV index.',
    sections: [
      {
        heading: 'How to add Bates numbering across PDFs',
        paragraphs: [
          'Bates numbers give each selected page a distinct reference across a set of documents. A reviewer can cite CASE-000053 even when several files have a page 3. Each PDF stays separate and the index records which file contains each range.',
        ],
        steps: [
          'Choose or drop the PDFs and check that every expected file appears under “File order”.',
          'Move files into the order in which you want the sequence to run.',
          'Enter the pages to number for each file or leave the range blank to use the default.',
          'Set “Prefix”, “Starting number”, “Minimum digits” and “Page position”.',
          'Choose “Prepare and preview” and check the first and last numbered pages of each file.',
          'Choose “Download ZIP” to save all the numbered PDFs and numbering-index.csv together.',
        ],
      },
      {
        heading: 'Choose a reference format and position',
        paragraphs: [
          'Use a prefix for a case or project and a suffix if you need a fixed ending on every reference. “Minimum digits” adds leading zeros to the numeric part. With six digits, a starting number of 50 appears as 000050.',
          'Choose a position with room for the longest reference. Compare a landscape page and a portrait page if the set contains both. Check for existing footers, stamps and handwritten notes near the chosen edge.',
        ],
      },
      {
        heading: 'Example of two volumes with covers',
        paragraphs: [
          'Volume A has three pages and volume B has four. Enter “2-” for each volume to leave both covers clear. With the prefix CASE- and a starting number of 50, the five numbered pages form one continuous sequence.',
        ],
        example: 'Volume A   Pages 2–3   CASE-000050 to CASE-000051\nVolume B   Pages 2–4   CASE-000052 to CASE-000054\nNext reference        CASE-000055',
      },
      {
        heading: 'Batch limits',
        paragraphs: [
          'Use unsigned, unencrypted PDFs without XFA forms. Each PDF can be up to 128 MiB. One batch supports up to 40 files and 12,000 numbered pages. The 256 MiB batch limit applies separately to the total size of the original files and the total size of the numbered copies.',
        ],
      },
    ],
    faq: [
      [
        'Can I skip covers and still number a single-page letter?',
        'Yes. “Skip page 1 in multi-page files by default” leaves the first page clear in longer documents and includes a single-page letter. An explicit page range overrides the default for that file. Check the planned first and last references after changing any range.',
      ],
      [
        'Do skipped pages leave gaps in the numbering?',
        'Only selected pages use numbers. If you enter “1, 3-5”, the tool assigns four consecutive references in page order. Page 2 stays in the PDF without a new reference. The next file starts with the number immediately after the one assigned to page 5.',
      ],
      [
        'How do I continue numbering in a second batch?',
        'Record the “Next reference” shown after preparation. For CASE-000055, set the next starting number to 55 and use the same prefix and six-digit minimum. Compare the new first reference with the last one in the previous CSV before distributing either set.',
      ],
      [
        'What does the CSV index contain?',
        'Each row lists the output and source filenames, total pages, numbered page ranges, first and last references and a SHA-256 checksum of the numbered PDF. Use “Download index” to save the CSV on its own. Keep it with the matching version of the files.',
      ],
      [
        'When should I use ordinary page numbers instead?',
        'For a report that starts at page 1 after the cover, use the page numbering tool. For Roman numerals or different labels in a reader’s navigation box, use PDF page labels. Bates numbering suits a collection where the same reference must identify one page across multiple files.',
      ],
    ],
    related: ['add-page-numbers-to-pdf', 'pdf-page-labels', 'search-pdf'],
  },
};
