export default {
  'latex-editor': {
    updated: '2026-12-19',
    title: 'Online LaTeX Editor – Free PDF Compiler, No Sign-up | FellowEra',
    description: 'Compile LaTeX to PDF online without signing in. Edit a worked equation, fix a missing brace and open a full project from a .tex file or source ZIP.',
    sections: [
      {
        heading: 'Compile a one-page report and check the equation in the PDF',
        paragraphs: [
          'A LaTeX project has a main document that sets the page layout and tells the compiler what to print. For a one-page exercise, you can put everything in that file. Try this short report to see how a change in the source affects the PDF.',
        ],
        steps: [
          'Choose Blank document, give the project a name and select Create project.',
          'Open main.tex and replace its entire contents with the example below.',
          'Choose Compile and look for a numbered heading followed by a centred equation.',
          'Change the second reading from 16 to 18 and update the mean from 14 to 15.',
          'Compile again, check both numbers and choose File → Download PDF.',
        ],
        example: String.raw`\documentclass{article}
\begin{document}
\section{Morning readings}
The mean temperature was
\[
  \frac{12 + 16}{2} = 14\,{}^{\circ}\mathrm{C}.
\]
\end{document}`,
      },
      {
        heading: 'A missing brace can hide the rest of a report',
        paragraphs: [
          'Try this in a copy of the short example. Delete the closing brace after Morning readings and compile. LaTeX keeps looking for the end of the section title. The log may report the problem several lines later, even at the end of the file.',
          'Return to the opening brace of the section heading. Close the title before the next line of prose, then compile again. The heading should contain only Morning readings. The sentence and fraction should appear below it.',
        ],
        example: String.raw`\section{Morning readings}
The mean temperature was`,
      },
      {
        heading: 'Edit the sentence beside an equation',
        paragraphs: [
          'Open the PDF editing controls and select the words “mean temperature” in the preview. Change them to “average temperature” and check the matching sentence in main.tex. To change the fraction itself, edit its numbers in the source and compile.',
          'When a phrase occurs twice, use the surrounding words and source line to identify the intended occurrence. If the text has changed since the last compile, refresh the preview before trying again.',
        ],
      },
      {
        heading: 'Open an existing .tex file or a whole project',
        paragraphs: [
          'Choose Open ZIP / .tex for a self-contained file. For a paper split into sections, put the main file, sections, figures and bibliography in one ZIP. Keep their folders intact so LaTeX can follow the paths in the manuscript.',
          'If the preview shows a covering letter instead of the paper, open the paper’s .tex file and choose Set as main document in File actions. You can now edit a separate chapter and compile the whole paper.',
        ],
      },
      {
        heading: 'Choose a template or bring a draft from Word',
        paragraphs: [
          'Research article gives you separate files for the introduction, methods and results. Thesis adds a contents page, chapters and an appendix. Try IEEE two-column to see how a wide equation fits a narrow column, or Research slides for a Beamer presentation.',
          'If a co-author has written the methods in Word, open File actions and choose Import Word manuscript. Select just that section from the .docx file, preview it in the intended .tex file and check the headings and tables before applying the import.',
        ],
      },
      {
        heading: 'Add references as you write',
        paragraphs: [
          'In Research article, find \\cite{example} in sections/introduction.tex. The word inside the braces is a key that points to an entry in references.bib. The bibliography style determines how that reference looks in print.',
          'Use Insert reference to import a BibTeX, RIS or CSL JSON file. Once the records are in the project, type part of an author’s name inside \\cite{} and press Enter on a suggestion. Check that the printed citation leads to the right work in the reference list.',
        ],
      },
      {
        heading: 'Choose a compiler and check package support',
        paragraphs: [
          'Click the engine name below the source to open Compiler settings. Keep the template’s engine for your first run. pdfLaTeX works for the example above. If your source uses fontspec, choose XeLaTeX or LuaLaTeX. For xeCJK, choose XeLaTeX.',
          'In Help, open Supported LaTeX packages and search for a package name or a missing .sty or .cls file. Check which engine ran the sample. A successful test covers that example, and your document may require other packages, fonts or external programs.',
        ],
      },
      {
        heading: 'Moving a paper from Overleaf',
        paragraphs: [
          'To try FellowEra as an Overleaf alternative, download the project’s source ZIP from Overleaf. Choose Import from Overleaf in FellowEra and review the package report. Compile the unchanged project in your browser and compare the page count, bibliography and figures with your previous PDF.',
          'The ZIP gives you a separate working copy. Overleaf comments and version history stay with the original project. Agree with co-authors where to make the next edits so two versions of the paper do not drift apart.',
        ],
      },
    ],
    faq: [
      ['Is the LaTeX editor free to use without an account?',
        'Yes. You can create a local project, compile it and download the PDF and source for free without signing in. The editor runs in a browser with JavaScript enabled. You can use it without installing a TeX distribution on your computer.'],
      ['Where are my local projects stored?',
        'Local drafts use storage in the browser where you created them. Clearing site data or leaving a private browsing session can remove that work. Download a source ZIP before changing devices, especially if the browser warns that it cannot save a draft.'],
      ['Can I compile offline?',
        'Compile the actual project while connected first. The browser downloads engines and packages as needed. Try compiling again offline before you travel. Switching engine, adding a font or using a new package may require another download, as can clearing the browser cache.'],
      ['Can I write in Chinese or Arabic?',
        'Try Chinese article for a XeLaTeX project with Chinese fonts. The Arabic starter uses LuaLaTeX, Polyglossia and Amiri. Compile a short paragraph from your own document and inspect punctuation, numerals and mixed-language lines before bringing across the rest of the text.'],
      ['How do I find a mistake I spotted in the PDF?',
        'Double-click the affected passage in the preview to jump to the corresponding source. If compilation failed, the visible PDF may be from an earlier run. Start with the first reported error and use its file and line number to inspect the current text.'],
      ['Which files should I send to a reviewer?',
        'Send the PDF for reading or choose File → Download source ZIP for someone who needs to edit the LaTeX files. To carry FellowEra comments with the manuscript, use a review ZIP. Check the included files and comments before sharing it.'],
    ],
    related: ['latex-zip-to-pdf', 'latex-templates', 'latex-citations', 'latex-word-import', 'latex-pdf-appendix'],
  },
  'latex-zip-to-pdf': {
    updated: '2026-12-17',
    title: 'LaTeX to PDF Online – Compile a .tex File or ZIP | FellowEra',
    description: 'Compile a .tex file or LaTeX project ZIP to PDF in your browser. Choose the main document, check missing files and download the PDF without signing in.',
    sections: [
      {
        heading: 'How to prepare a LaTeX project ZIP for PDF output',
        paragraphs: [
          'A .tex file can look complete in a text editor while still depending on other files. Look for commands such as \\input, \\includegraphics and \\bibliography. Each names something the compiler needs to find when it builds the PDF.',
        ],
        steps: [
          'Start with a copy of the folder that produced the last good PDF.',
          'Find the main document by looking for \\documentclass and \\begin{document}.',
          'Follow the paths in that document and its chapters to collect figures, references and supplementary text.',
          'Include any custom class and style files supplied with the template.',
          'Compress the files together without changing the relative paths. Drop the ZIP on this page. The editor starts compiling the project. If the PDF opens on the wrong chapter, check which file is set as the main document.',
        ],
      },
      {
        heading: 'Example of a paper with a missing figure',
        paragraphs: [
          'Suppose main.tex loads graphicx and contains the two commands below in the document body. The archive needs this folder structure. If you drag all three files into the top level of the ZIP, the commands still tell LaTeX to look in two subfolders.',
          'For a missing tide chart, compare the filename in the error with the project file list. Move tide.png back into figures or edit the path to match its new location. Check the capital letters and file extension too.',
        ],
        example: String.raw`% Files in the ZIP
% main.tex
% sections/methods.tex
% figures/tide.png

% In main.tex
\input{sections/methods}
\includegraphics[width=\linewidth]{figures/tide.png}`,
      },
      {
        heading: 'Choose the right main document and engine',
        paragraphs: [
          'A submission ZIP may contain a paper, a supplement and a reply to reviewers, each with its own document class. Check Main document in Compiler settings before you download. Editing a chapter alone does not tell the compiler which of those documents to build.',
          'Match the engine used by the original project. A file that loads fontspec needs XeLaTeX or LuaLaTeX. If the source names a font installed on another computer, check whether that font is available to the browser compiler.',
        ],
      },
      {
        heading: 'Check the PDF before sending it',
        paragraphs: [
          'Look for a figure near the end, the last reference and any page numbers in the contents. A PDF can compile with unresolved references. If the download option says Download last successful PDF, your latest edits may be missing. Resolve the errors and compile again.',
        ],
      },
    ],
    faq: [
      ['Can I compile one .tex file without making a ZIP?',
        'Yes. Open it directly if it contains its own document class and body and needs no other project files. A chapter that starts with \\section usually belongs inside a larger project. Ask for the complete source if that is all you received.'],
      ['How large can a project be?',
        'Allow up to 384 project files and 96 MiB in total after extraction. Each text file can be up to 2 MiB and each binary file up to 32 MiB. Remove unused originals from a copy of the project if it exceeds these limits.'],
      ['Why does a project that compiles elsewhere fail here?',
        'The browser compiler cannot run external shell commands. For example, a build that calls an external program to highlight code with minted may fail. Try the listings package for a sample listing and check the formatting before changing the rest.'],
      ['What if the log says a .cls file is missing?',
        'A .cls file defines the document class. Check the publisher’s original download for the exact file named in the log. If the class came from a standard distribution, look it up in Supported LaTeX packages and check the tested engine.'],
      ['How do I keep the fixes I made?',
        'Choose File → Download source ZIP after correcting the project. Save the new archive alongside the PDF and keep the original archive separately. Reopen the new ZIP and compile it once to check that a colleague can reproduce your result.'],
    ],
    related: ['latex-templates', 'latex-citations', 'latex-pdf-appendix', 'pdf-viewer'],
  },
  'latex-templates': {
    updated: '2026-12-17',
    title: 'LaTeX Templates for Theses, IEEE Papers and Beamer | FellowEra',
    description: 'Choose an editable LaTeX template for a thesis, research article, IEEE paper or Beamer slides. Preview the layout and download the PDF or source ZIP.',
    sections: [
      {
        heading: 'How to choose a LaTeX template',
        paragraphs: [
          'Start with the requirements for the finished document. A dissertation needs chapters and a contents page. A conference talk needs legible slides. If the organiser specifies a document class, search for that first.',
        ],
        steps: [
          'Choose Browse LaTeX templates and search by name or class, such as IEEEtran or beamer.',
          'Select a card to see the first page, compiler and document class under Details.',
          'Enter a project name and choose Create project.',
          'Compile the sample unchanged so you have a PDF to compare against as you edit.',
          'Replace the title, author and one section, then check the first page again.',
        ],
      },
      {
        heading: 'Research article or IEEE two-column?',
        paragraphs: [
          'Research article uses the article class. Start here to draft a paper with an abstract, methods and results. Its introduction already cites a sample book, so you can see how the reference list works before importing your own.',
          'IEEE two-column uses IEEEtran in journal mode. Try your longest equation and widest table in its narrower columns. Check the instructions for your venue before submission. A conference may specify different class options, author details or page limits.',
        ],
      },
      {
        heading: 'Example of adding a methods chapter to Thesis',
        paragraphs: [
          'The Thesis template uses the report class and puts each chapter in its own file. Create chapters/methods.tex and add the chapter and section commands below. In main.tex, put the input command between the existing lines for the introduction and results.',
          'Compile and inspect the contents page. Methods should appear as chapter 2, with Results following it as chapter 3. Leave the numbering to LaTeX so it stays correct when you add another chapter.',
        ],
        example: String.raw`% chapters/methods.tex
\chapter{Methods}
\section{Sampling sites}

% Insert in main.tex
\input{chapters/methods}`,
      },
      {
        heading: 'Turn a finding into a Beamer slide',
        paragraphs: [
          'Search for Research slides to open a widescreen Beamer example. Keep the title frame and edit the frame called Research question. Put one result in its heading and use the two bullet points for the evidence and its limitation. If the last line disappears, split the material across two frames.',
        ],
      },
    ],
    faq: [
      ['Where can I find an official publisher template?',
        'Open Official publisher templates in the gallery and follow the publisher’s link. Check the instructions for your journal or conference, download its source archive and choose Import template ZIP. Keep the accompanying class files and compare the compiled example with the publisher’s sample.'],
      ['Why is the old title still on the PDF?',
        'The project name identifies the draft in your project list. In Research article and Thesis, edit the text inside \\title{} near the top of main.tex. Check \\author{} too. Compile again to see the updated title block on the first page.'],
      ['Why can I see only a few templates?',
        'The Common category shows a selection. Choose Research for more academic layouts, or type a class or keyword into Search templates to search across categories. You can also search by engine name, such as LuaLaTeX, if your manuscript needs a particular compiler.'],
      ['Can I use my university’s thesis format?',
        'Check whether the university supplies its own LaTeX files. If it does, start from that ZIP. The built-in Thesis example gives you chapter structure and an appendix, but the university may require a specific title page, binding margin or declaration.'],
      ['How can I reuse my edited template?',
        'Remove names, results and references that belong only to the finished paper. Compile this clean version, then choose File → Download source ZIP. Open that archive to start a fresh draft and keep the clean ZIP for the next project.'],
    ],
    related: ['latex-word-import', 'latex-citations', 'latex-zip-to-pdf', 'latex-pdf-appendix'],
  },
  'latex-citations': {
    updated: '2026-12-19',
    title: 'LaTeX Bibliography and Citations – Import BibTeX | FellowEra',
    description: 'Import BibTeX, RIS or CSL JSON into LaTeX. Try a complete citation, trace a missing key across .tex and .bib files and check the reference in the PDF.',
    sections: [
      {
        heading: 'From a reference export to a citation in the PDF',
        paragraphs: [
          'A citation connects a sentence to a record in a .bib file. Each record has a short name called a citation key. The bibliography style turns the record into a formatted reference, so you can change styles without retyping every entry.',
        ],
        steps: [
          'Export the works you need from your reference manager as BibTeX, RIS or CSL JSON.',
          'Place the cursor after the claim you want to support and choose Insert reference.',
          'Choose Import bibliography and open the export. You can also drop the reference file on this page to start an import. Check the proposed keys and publication details.',
          'Choose a new .bib file or append to an existing one, select the records and choose Add to project.',
          'Select the work, choose Insert and compile or Link, insert and compile, then compare the citation with the printed entry.',
        ],
      },
      {
        heading: 'Example of citing a book in the Research article template',
        paragraphs: [
          'Append this record to references.bib in a fresh Research article project. Replace the example citation in sections/introduction.tex with \\cite{knuth1984} and compile. Look for a numbered citation in the introduction and a reference to The TeXbook at the end.',
          'The braces around TeX protect its capitalisation when a style changes the case of book titles. The key knuth1984 can stay the same even if you later correct the publisher or date.',
        ],
        example: `@book{knuth1984,
  author = {Knuth, Donald E.},
  title = {The {TeX}book},
  publisher = {Addison-Wesley},
  year = {1984}
}`,
      },
      {
        heading: 'Trace a question mark back to the citation key',
        paragraphs: [
          'Keep the book entry above in references.bib. Compare these three lines before changing the bibliography style. The key in the chapter and the key after @book must agree. The bibliography command names the file that holds the record.',
        ],
        comparison: {
          caption: 'The three connections in the Research article example',
          columns: ['File', 'What to find'],
          rows: [
            ['sections/introduction.tex', String.raw`\cite{knuth1984}`],
            ['references.bib', '@book{knuth1984,'],
            ['main.tex', String.raw`\bibliography{references}`],
          ],
        },
      },
      {
        heading: 'Check how the template prints references',
        paragraphs: [
          'The Research article example uses \\bibliographystyle{plain} and \\bibliography{references} in main.tex. The second command points to references.bib. A project using biblatex may instead load a file with \\addbibresource{references.bib} and print the list with \\printbibliography. Follow the existing convention to avoid mixing the two systems.',
        ],
      },
      {
        heading: 'Find an entry without memorising its key',
        paragraphs: [
          'Inside the braces of \\cite{}, type part of a title or an author’s surname. Check the year and library shown beside each match, then use the arrow keys and Enter to insert the right key. Ctrl + Space reopens suggestions in an existing citation.',
        ],
      },
    ],
    faq: [
      ['Why is there a question mark in place of a citation?',
        'Check the key against the .bib entry, including its capital letters. Then check that the main document declares the library containing that entry. A record can appear in the project search even when the compiler has no instruction to read its file.'],
      ['Can I import a whole reference library?',
        'The importer accepts one UTF-8 file of up to 2 MiB and up to 1,000 records at a time. For a larger library, export a collection for this paper. Review the converted fields carefully, particularly author names and titles containing mathematical symbols.'],
      ['What if two records have the same key?',
        'Compare the titles, authors and DOIs. If both describe one work, use Review existing reference to check the project entry. If they describe different works, give the incoming record a unique key and check which work each citation should point to.'],
      ['Why are my edits missing from the printed bibliography?',
        'An imported project can include a .bbl file containing an earlier bibliography. Open Compiler settings to see whether the compiler prefers it. If you have the original records and a compatible compiler, choose Build from project .bib files and compile.'],
      ['How can I include an uncited work?',
        'In a conventional BibTeX project, add \\nocite{knuth1984} before the bibliography command to list that book without an in-text citation. Use the actual key from your library. Check the submission rules first, as some journals accept only works cited in the text.'],
    ],
    related: ['latex-templates', 'latex-word-import', 'latex-zip-to-pdf'],
  },
  'latex-word-import': {
    updated: '2026-12-17',
    title: 'Word to LaTeX – Import a .docx into a Template | FellowEra',
    description: 'Move selected Word sections into an editable LaTeX template. Compare tracked revisions, check tables in a PDF preview and download the source ZIP.',
    sections: [
      {
        heading: 'How to import a Word draft into LaTeX',
        paragraphs: [
          'If a co-author sends a new Results section, you can bring just that section into the existing paper. The Word file supplies the content and the LaTeX template controls the typesetting. Keep the original .docx open for comparison.',
        ],
        steps: [
          'In Word, apply Heading 1 to the main sections and Heading 2 to their subheadings, then save a .docx copy.',
          'Drop the copy on this page. If your project is already open in the editor, choose File → Import Word manuscript there.',
          'If the copy contains tracked changes, choose Use revised text or Use original text.',
          'Select the sections you want and choose their destination under Append to LaTeX file.',
          'Choose Preview PDF and inspect the text, tables and new files before selecting Apply import.',
        ],
      },
      {
        heading: 'Example of importing a chapter without a duplicate heading',
        paragraphs: [
          'In the Thesis template, chapters/results.tex already has a Results heading. Suppose your Word file contains a Heading 1 called Results, a Heading 2 called Response rate and the sentence “We received 48 replies (80%).” Select just Results and append it to chapters/results.tex.',
          'The importer can reuse the matching chapter heading. Look for the following addition in Review source and added files. The backslash lets LaTeX print the percentage sign. The original template text remains above the addition, so remove the sample sentence after applying the import.',
        ],
        example: String.raw`\section{Response rate}\label{word:response-rate}

We received 48 replies (80\%).`,
      },
      {
        heading: 'Check revisions, comments and citations',
        paragraphs: [
          'If a tracked edit changes a number, preview each version and compare the value with the corresponding table. You can keep selected Word comments as source comments. Read them before sharing the source ZIP, even if they are invisible in the PDF.',
          'Word citations can arrive as ordinary text. Import the bibliography separately and replace those citations with LaTeX commands if you need the reference list to update when you edit.',
        ],
      },
      {
        heading: 'Fit a table to the new page width',
        paragraphs: [
          'A table that fits a Word page may overrun a journal column. When Table column widths is available, compare the automatic setting with Fit to contents. Check long headings, decimal places and units. If the paper has two columns, look for an option to preview full-width table pages.',
        ],
      },
    ],
    faq: [
      ['Can I open a .doc file?',
        'Save a copy in Word’s .docx format first. The importer accepts .docx files up to 24 MiB. Changing the filename extension alone leaves the original format intact. For a large manuscript, try a copy containing just the chapter and its figures.'],
      ['Why does the importer show only one section?',
        'It groups the text by the highest level of heading it finds. Bold paragraphs may look like headings in Word while still using a body style. Apply the same heading style to each main section, save the document and open the updated copy.'],
      ['Will importing replace an earlier draft?',
        'The import appends material to the chosen destination. If that file already contains an earlier draft, compare the versions and remove obsolete passages after checking the result. Save a source ZIP first so you have a copy of the earlier wording.'],
      ['What should I check in equations and figures?',
        'Read any warnings above the preview. Some equations may appear as text and some images may retain only their descriptions. Compare minus signs, subscripts and fraction bars with the original. Restore any missing figures from their source files before finalising the paper.'],
      ['Why is my preferred .tex file missing from the list?',
        'The importer looks for a suitable place in the document body. A preamble file or a section included more than once may be unavailable. Check that the main document includes the intended chapter once between \\begin{document} and \\end{document}, then review the destinations again.'],
    ],
    related: ['latex-templates', 'latex-citations', 'latex-zip-to-pdf'],
  },
};
