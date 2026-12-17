export default {
  'compare-pdf': {
    title: 'Compare Two PDFs Side by Side and Save a Report | FellowEra',
    description: 'Check two versions of a PDF for revised wording, moved pages and layout changes. Compare files locally in your browser and download a PDF report.',
    updated: '2026-12-16',
    image: { width: 1180, height: 439, alt: 'Booking confirmations compared side by side, with the old minutes in 10:00 am struck through and the new minutes in 10:30 am highlighted.' },
    sections: [
      {
        heading: 'How to compare an earlier PDF with a revision',
        paragraphs: [
          'When someone sends a new booking confirmation, the quickest check is often to read the changed words first. A second look at the pages can reveal a moved meeting point on a map or a new room number inside an image. FellowEra can check both in your browser.',
        ],
        steps: [
          'Select both PDFs together in the file picker or drop them onto this page.',
          'Check the filenames under Earlier and Revised. If the newest file is on the left, use “Swap versions” so additions and deletions read in the right direction.',
          'Leave “Include images and layout” selected for a visual check. For a form with the same layout in both copies, start with “By matching pages”.',
          'Choose “Compare versions”. Select a page pair to read the earlier and revised passages, then switch to “Pages” to locate the change in the document.',
          'Use the arrows to move through the findings. Check any pages under “Needs checking” before you finish.',
        ],
      },
      {
        heading: 'One revised start time can appear in two checks',
        paragraphs: [
          'We compared two one-page workshop confirmations in Chromium. Both used the same paper size and selectable text. We changed only the minutes on the start time and left the image and layout check on.',
          'The result showed one page with changes. The page appeared under both Text and Appearance. A single edit changed the characters on the page and the shape of the printed digits. The downloaded two-page report listed one wording change and one appearance region for the same page pair. Counting both as separate corrections would double the actual number of edits.',
        ],
        example: 'Earlier   18 May 2027    Start time   10:00 am\nRevised   18 May 2027    Start time   10:30 am',
      },
      {
        heading: 'Check page pairing after a cover sheet is added',
        paragraphs: [
          'A new cover can put the same chapter on page 2 in one file and page 3 in the other. Compare headings and the first sentence of each page. If two unrelated passages appear side by side, open “Adjust page pairing”, choose the corresponding revised page and select “Apply pairing”.',
          'If the typesetter changed the margins throughout a report, paragraphs can spill onto the next page. Try “Across page breaks” in the wording settings. Review the surrounding sentences where the old page ended to check whether a phrase survived the move.',
        ],
      },
      {
        heading: 'Choose what goes into the comparison report',
        paragraphs: [
          'Use “Find page or changed text” to focus on a clause, a date or a particular page. Choose “Export report” and select “All findings” or “Current filter” under “Report scope”. If you limit the report to filtered results, tell the recipient which passages you searched for so they understand the coverage.',
          'Decide whether the recipient needs page images. They can show a change in context, but they may also include unrelated names or account details. Choose “Download report PDF” and review the file before sharing it.',
        ],
      },
    ],
    faq: [
      ['Can I compare two scanned PDFs?', 'Use the appearance check for the visible pages. For a wording comparison, choose scan recognition for pages without text. Verify any changed digits against the scans because recognition errors can look like edits.'],
      ['Why does an unchanged logo appear as a difference?', 'Resizing or recompressing an image can change its pixels. Inspect both page images at the same scale and check the shape and lettering.'],
      ['How do I overlay the two pages?', 'For pages of the same size, use the Slider in the appearance comparison. Drag the divider over the area you want to inspect.'],
      ['Can I check just the wording?', 'Clear “Include images and layout” before comparing. This is useful when a document has acquired a new letterhead on every page.'],
      ['Does the report show who made an edit?', 'It shows differences between the supplied copies. To establish authorship or approval, check the revision history in the system that produced them.'],
    ],
    related: ['edit-pdf-text', 'search-pdf', 'batch-replace-pdf-text', 'ocr-pdf'],
  },
  'fill-pdf': {
    title: 'Fill Out a PDF Form Online Without Uploading It | FellowEra',
    description: 'Type in fillable PDF fields, tick checkboxes and review required answers in your browser. Save a completed copy and check it before sending.',
    updated: '2026-12-16',
    image: { width: 1180, height: 845, alt: 'Workshop registration form with Alex Reed, booking code 00217 and a tick beside Borrow a paint set. The editor shows three fields ready to apply.' },
    sections: [
      {
        heading: 'How to fill in a PDF and keep a blank original',
        paragraphs: [
          'Start with a copy of the blank PDF. A fillable form contains controls that store your answers, such as a date field or a choice of sessions. FellowEra lists the controls it finds, which makes it easier to spot a small checkbox at the foot of a long page.',
        ],
        steps: [
          'Choose the PDF and wait for “Fill forms” to open. Compare the field names with the printed questions.',
          'Click a field on the page or use the field list to locate it. Type your answer, tick the appropriate box or choose an available option.',
          'Move through the remaining fields with the arrows. Check the required field count and read any instructions printed beside the questions.',
          'Review the answers on the page, then choose “Apply all fields”. Wait for the pending entries to finish applying.',
          'Choose “Download PDF” and give the completed copy a distinct filename. Reopen that copy to check your entries before returning it.',
        ],
      },
      {
        heading: 'Try a registration with a five-character booking code',
        paragraphs: [
          'For the example shown here we opened a one-page interactive PDF in Chromium. It contained two text boxes and a checkbox. We entered a fictional name, copied the code exactly as printed on the booking confirmation and selected the option to borrow a paint set.',
          'The editor reported three edited fields. After applying the entries, we checked the fields in the downloaded PDF. It retained the name, the checked box and all five characters of the booking code. Those zeros matter when the organiser matches a registration to a booking, even though a spreadsheet might display the same code as 217.',
        ],
        example: 'Participant name     Alex Reed\nBooking code         00217\nBorrow a paint set   Checked',
      },
      {
        heading: 'What to do when a blank line will not accept typing',
        paragraphs: [
          'A line drawn on a page can look exactly like a text field. If FellowEra reports that the PDF has no fillable fields, check whether you received a scan or a printout saved as a PDF. Ask for the interactive original if the recipient needs to import your answers.',
          'For a form that will be read by a person, open the PDF editor and use “Add text” to place an answer above each line. Zoom in to align the baseline. Check the page at normal size afterwards to make sure long answers clear the next question.',
        ],
      },
      {
        heading: 'Decide whether the recipient needs editable fields',
        paragraphs: [
          'Keep an editable copy when a colleague will complete another section. If the recipient asks for a flattened PDF, use “Fixed form copy” after checking the entries. Flattening turns answers into page content and removes the interactive fields from that copy.',
          'Look at the completed form in the viewer the recipient uses, especially if you entered accented letters, long addresses or several lines of text. Check the very last character in each box. A field can hold a longer value than fits in the visible area.',
        ],
      },
    ],
    faq: [
      ['Does filling in the form submit it?', 'The editor processes the file on your device. Return the completed PDF through the channel specified by the form issuer.'],
      ['Why did another box change when I typed?', 'Some forms display the same underlying field in multiple places. Check each occurrence. If the boxes require different answers, ask the issuer for a corrected form.'],
      ['How should I enter a date?', 'Follow the format printed on the form. For a date such as 4 May, check whether the day or the month comes first before typing the numbers.'],
      ['What if a required question does not apply?', 'Check the instructions for an authorised response such as “N/A”. Ask the issuer if a mandatory checkbox would require you to make an inaccurate declaration.'],
      ['Can I still change a fixed copy?', 'The original form controls are gone. Reopen your editable copy, correct the answer and create a fresh fixed copy.'],
    ],
    related: ['flatten-pdf-form-fields', 'compare-pdf', 'edit-pdf-text', 'search-pdf'],
  },
  'edit-pdf-text': {
    title: 'Edit Existing PDF Text and Preview a Replacement | FellowEra',
    description: 'Correct a name, date or time in selectable PDF text. Preview the page, check how the replacement fits and save an edited copy without uploading.',
    updated: '2026-12-16',
    image: { width: 736, height: 628, alt: 'Replacement preview showing the original time of 10:00 am, the new time of 10:30 am and the Confirm replacement button.' },
    sections: [
      {
        heading: 'How to change one occurrence of existing PDF text',
        paragraphs: [
          'Suppose a class starts half an hour later, but the organiser asks everyone to check in at the usual time. Both times on the booking confirmation currently say 10:00 am. Select just the time beside the class so the arrival instructions stay intact.',
        ],
        steps: [
          'Open the PDF. Click the line you want to edit or type the exact phrase into “Find original text” and choose “Find”.',
          'Select the result with the right page number and surrounding words. For a time, check whether the label says arrival, start or finish.',
          'Read the contents of “Replacement text” before typing. Keep any part of the selected passage that should stay on the page.',
          'Choose “Replace this match”. Inspect the detail view and use “Show full page” to check the position in the surrounding layout.',
          'Choose “Confirm replacement” when the preview looks right. Select “Download PDF” to save a separate copy.',
        ],
      },
      {
        heading: 'Check a time correction in the saved file',
        paragraphs: [
          'For this test in Chromium we used a one-page confirmation with a single time in selectable text. The start time sat in its own column beside a green label. We searched for the whole time, including the space before “am”, and selected the match on page 1.',
          'After confirming the change, we extracted the text from the downloaded PDF. The new time appeared once and the old time was gone. The booking code still read 00217. To repeat this check in a viewer, search the saved copy for both times and inspect any remaining matches in context.',
        ],
        example: 'Find original text   10:00 am\nReplacement text     10:30 am',
      },
      {
        heading: 'Fit longer wording into a fixed space',
        paragraphs: [
          'A PDF stores the positions of marks on a page. A longer name can reach the next column even when it contains the same number of letters. Wide characters such as W need more room than narrow ones such as i.',
          'If the new wording does not fit, return to editing and try a shorter equivalent. In a paragraph, drag over adjacent lines of the same paragraph to give the wording more space. Preserve every sentence that belongs in the selection. For changes that move several paragraphs onto another page, revise the source document and export it again.',
        ],
      },
      {
        heading: 'Distinguish a printed word from a scan or a form answer',
        paragraphs: [
          'Try selecting a few characters on the page. If the whole page behaves like a photograph, the letters may be pixels. OCR can help you locate the words in a scan, but a searchable layer can sit over the original picture of the letters. Check the visible page after every change.',
          'For an answer inside an interactive box, use “Forms”. To put a note in an empty margin, choose “Add text”. Each task changes a different part of the PDF.',
        ],
      },
    ],
    faq: [
      ['Will this replace all matching dates?', '“Replace this match” targets the selected occurrence. For a repeated correction, open “Find and replace across pages” and review the matching locations.'],
      ['Why does search miss a phrase I can see?', 'The PDF may split the words across lines or store unusual space characters. Try the most distinctive short word, then inspect the surrounding text.'],
      ['Can I change my mind in the preview?', 'Choose “Back to editing” to revise the wording before you confirm it. Check the original and edited views again after making the adjustment.'],
      ['How can I check that the rest of the page stayed the same?', 'Compare the original and downloaded copies with both wording and appearance checks enabled. Pay particular attention to neighbouring columns and line endings.'],
      ['Can I use a text correction to remove confidential information?', 'Use a dedicated redaction workflow for sensitive content. A search for the old wording alone cannot rule out copies in annotations, embedded files or document history.'],
    ],
    related: ['search-pdf', 'batch-replace-pdf-text', 'compare-pdf', 'fill-pdf', 'ocr-pdf'],
  },
  'jsonl-viewer': {
    title: 'JSONL and NDJSON Viewer — Find and Fix Bad Lines | FellowEra',
    description: 'Open JSON Lines in your browser, isolate unreadable records and repair a line. Download a corrected copy or export filtered rows to CSV or Excel.',
    updated: '2026-12-17',
    image: { width: 1180, height: 608, alt: 'JSONL format check showing four readable records and one invalid line. Record 2 contains a trailing comma after the pending status.' },
    sections: [
      {
        heading: 'How to find a broken record in a JSON Lines file',
        paragraphs: [
          'A delivery log can contain thousands of entries and fail to import because of a single extra comma. In JSON Lines each physical line holds one complete JSON value. That gives you a way to examine the broken entry while keeping the rest of the log available for comparison.',
        ],
        steps: [
          'Open a .jsonl or .ndjson file, or choose “Paste JSONL/NDJSON” and paste several complete lines.',
          'Choose “Check record format”. Read the counts for readable and invalid records, then select an unreadable line.',
          'Check the line and column beside the error. If a field name is missing quotes, compare it with the same key in the previous record before making a correction.',
          'Choose “Edit”. Correct the text yourself or select “Suggest a repair” and check the proposed value. Choose “Apply edit” when the record is complete.',
          'Review the updated counts. Choose “Reset” to clear the filter, then choose “Download copy” to save the corrected log.',
        ],
      },
      {
        heading: 'Try five deliveries with a trailing comma on line 2',
        paragraphs: [
          'Paste the five lines below as a single block. In Chromium the format check found four readable records and one invalid record. The East delivery for parcel 00301 has a comma between the closing quote of “pending” and the closing brace. A comma in that position promises another field.',
          'Remove only that last comma. Keep the commas between fields and the quotes around the parcel number. We applied the suggested repair. The sidebar now showed “Readable (5)” and “Invalid (0)”. The empty results list meant there were no invalid records left. In the downloaded copy all five lines parsed as JSON in their original order, and the repaired parcel number kept its two leading zeros.',
        ],
        example: [
          '{"route":"West","parcel":"00217","status":"delivered"}',
          '{"route":"East","parcel":"00301","status":"pending",}',
          '{"route":"West","parcel":"00218","status":"pending"}',
          '{"route":"East","parcel":"00302","status":"delivered"}',
          '{"route":"East","parcel":"00303","status":"pending"}',
        ].join('\n'),
      },
      {
        heading: 'Check the meaning of the repaired values',
        paragraphs: [
          'A successful format check tells you that a line can be parsed. A record with “pendng” as its status would still pass. Switch to “Read as a table” and scan down the status column for unexpected spellings or missing values.',
          'Enter “pending” in “Find records” and press Enter. We found three parcels in records 2, 3 and 5, two on the East route and one on the West route. If only two appear, check whether the repaired East record is visible and whether an earlier filter is still active.',
        ],
      },
      {
        heading: 'Export matching rows without losing the rest of the log',
        paragraphs: [
          'Choose “Download another format” for a spreadsheet. With a filter applied, check the scope before saving. “Current results” includes the matching records. Choose “Entire file” when the recipient needs all readable records. Leave the columns box empty to include all top-level fields, choose “Create download” and check that the number of data rows agrees with the selected scope.',
          'Conversion skips blank and unreadable records. Use “Download copy” to keep those lines for later inspection. When opening a CSV in a spreadsheet, import the parcel column as text so the program keeps its leading zeros. If a record contains nested arrays, inspect one of them in the original before relying on its representation in a table.',
        ],
      },
    ],
    faq: [
      ['Can I open an NDJSON file here?', 'Yes. Both extensions are used for newline-delimited records. Check that each value fits on a single physical line.'],
      ['Should I put commas between records?', 'The line break separates records. Inside each object, commas still separate the fields.'],
      ['What if my file starts with a square bracket?', 'A single array spread across several lines belongs in the JSON viewer. A complete array on one line is also a valid individual JSON Lines record.'],
      ['How do I keep a line break inside a message?', 'Write the escape sequence \\n inside the quoted string. An actual newline in the middle of a string splits the value across two records.'],
      ['Can a repair recover missing text?', 'Punctuation can sometimes be reconstructed. If a record ends halfway through a message, retrieve the original from the producing system before accepting a suggested ending.'],
    ],
    related: ['json-viewer', 'json-validator', 'json-diff', 'csv-viewer', 'excel-viewer'],
  },
};
