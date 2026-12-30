import { createTranslator } from '../src/shared/translator.js';
import test from 'node:test';
import { wordDestinations, wordManuscriptPlan, wordReview, wordSections } from '../src/latex/wordManuscript.js';
import { applyWordTableMetadata, readWordTableMetadata } from '../src/latex/wordTableMetadata.js';
import { wordColumnLayout } from '../src/latex/wordTableWidths.js';
import { locateWordTableReview, wordTableReviewRows, wordWidthIssue } from '../src/latex/wordTableReview.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import * as Y from 'yjs';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import nspell from 'nspell';
import americanDictionary from 'dictionary-en';
import britishDictionary from 'dictionary-en-gb';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { publicFontAssets, publicFontReference } from '../src/latex/publicFont.js';
import { exportProject, exportReviewRecordArchive, exportSubmissionZip, formatProjectEncodingError, localFiles, makeReviewRequest, makeReviewResponse, openProjectArchive, openProjectFolder, submissionPlan, verifyReviewBase } from '../src/latex/archive.js';
import { assetInsertion, assetName, figureSource, generatedTable, inlineFormat, inlineTextCaret, literalReplacement, literalTextRange, literalSource, outline, passageSourceFiles, pdfFontFamilies, printedInsertionLocation, referenceDefinitions, sourceTitle, tableSource, texEscape, visualStyleTarget, visualTarget } from '../src/latex/authoring.js';
import { compareRepositoryQuote, maxRepositoryQuoteFileBytes } from '../src/latex/repositoryQuoteComparison.js';
import { documentLoadsBooktabs, longtableFromCells, longtableInsertion, longtableSource, repeatableTableRows } from '../src/latex/tableInsertion.js';
import { createWorksheetLink, readWorksheetLink, reviewWorksheetChanges, worksheetBindingMarker, worksheetDigest, worksheetLinkLine, worksheetUpdatePlan } from '../src/latex/worksheetTable.js';
import { worksheetDisplayRows, worksheetDraftCell, worksheetDraftRows } from '../src/latex/worksheetDisplay.js';
import { worksheetColumnAlignment } from '../src/latex/worksheetColumns.js';
import { formattedClipboard, formattedPastePlan } from '../src/latex/formattedPaste.js';
import { clipboardTable, clipboardTableText, htmlTableRows, readMatrixClipboard, tableClipboardRange } from '../src/latex/clipboardTable.js';
import { nativeTable, nativeTableAtPrinted, nativeTableCell, nativeTablePlan, nativeTableRow, nativeTableSelection, pasteNativeTableRange } from '../src/latex/nativeTables.js';
import { columnFitPlan, columnLayoutAnchors, columnLayoutSource, generatedColumnLayout } from '../src/latex/columnLayout.js';
import { convertFormulaMode, fillMathParameters, formulaBody, formulaDraftSlots, formulaEditIssue, formulaEditPlan, formulaParameterCorrection, matchingMacroSource, formulaPreviewBody, formulaSource,
  inlineFormulaSource, mathPackages, matrixInsertionPlan, paragraphSource, simpleFormulaMode, sourceFormulaInsertion, sourceFormulaTarget, visualFormulaDraft,
  visualFormulaSource, visualMathSlotCount } from '../src/latex/compose.js';
import { editMathSlots, insertMathChoice, mathCatalogue, matrixMathChoice, previewMathCurrency, searchMathChoices } from '../src/latex/mathPalette.js';
import { acceptEquationTab, equationCompletion } from '../src/latex/mathCompletion.js';
import { changeNativeMatrix, matrixFromData, nativeMatrices, nativeMatrixCells, pasteNativeMatrix, retainMatrixFormatting } from '../src/latex/matrixDraft.js';
import { figureAnchors, figurePlan, generatedFigure, projectImages, suggestedFigureKey } from '../src/latex/figures.js';
import { bindFigureDestinations, figureDestinationManifest, instrumentFigureProject, resolveFigureDestinations } from '../src/latex/figureMapping.js';
import { companionAuxiliaryFiles, compiledReferences, instrumentReferenceProject } from '../src/latex/compiledReferences.js';
import { compileCompanionReferences, externalReferenceRequests } from '../src/latex/companionReferences.js';
import { observeExternalReferences } from '../src/latex/externalReferenceProof.js';
import { readBibliography } from '../src/latex/bibliographyMetadata.js';
import { createBibliographyReader } from '../src/latex/bibliographyClient.js';
import { citationSlot } from '../src/latex/citationSyntax.js';
import { bibliographyInventory, parseBibliographyInput } from '../src/latex/bibliographyImport.js';
import { bibliographyImportChange, intakeDestination, intakePath, intakeRows, intakeSelection } from '../src/latex/bibliographyPlan.js';
import { bibliographyFieldComparison, bibliographyFieldGroups } from '../src/latex/bibliographyReuse.js';
import { bibliographyOptionName, bibliographyTextParts } from '../src/latex/bibliographyText.js';
import { bibliographyKeyBindings, bibtexBlocks } from '../src/latex/bibtexEntries.js';
import { bibliographyEntryLocation, bibliographyLinkPlan, bibliographyResourceLocation, linkedBibliographies, reviewBibliographyLink } from '../src/latex/bibtexLink.js';
import { citationMatches, compiledExternalOptions, referenceAtCaret, referenceCommand, referenceKeySlot, referenceRows, referenceVerification, searchReferences } from '../src/latex/referenceTools.js';
import { anchorSection, printedSection, sectionSource, sectionUndo, sectionUndoBlocked, undoBeforeChangedSection } from '../src/latex/sectionNavigation.js';
import { documentStructure, fullDocumentPlan, headingInsertionContext, structureInsertion } from '../src/latex/structure.js';
import { compileIssueLimit, compileTranscript, diagnostics, importedBibliographyIssue } from '../src/latex/diagnostics.js';
import { compileDiagnosticCopy, compileDiagnosticMarkdown, englishCompileDiagnostics } from '../src/latex/diagnosticText.js';
import { isolatedProposalCompileOutcome, selectCompileReportDiagnostics, selectSavedCompileReportDiagnostics } from '../src/latex/compileReportDiagnostics.js';
import { sourceErrorAnchor } from '../src/latex/diagnosticSourceDetails.js';
import { latexProblemContext, latexProblemCopy, latexProblemMetadata, latexProblemReportText } from '../src/latex/problemReport.js';
import { webLocales } from '../src/app/web-locales.js';
import projectSearchCopy from '../src/latex/project-search-copy.json' with { type: 'json' };
import { indexJobs, pdfIndexSources, resolvedIndexReminder } from '../src/latex/indexing.js';
import { indexEntryPlan, indexEntryRequest } from '../src/latex/indexAuthoring.js';
import { matchingIndexRows } from '../src/latex/indexNavigation.js';
import { indexPrintStyle } from '../src/latex/indexSyntax.js';
import { printedTextKey, printedTextRuns, printedTextSlices } from '../src/latex/printedText.js';
import { locatePackageTrialPassages } from '../src/latex/packageTrialLocations.js';
import { bibliographyAvailability, bibliographySources, bibtexSourcesAvailable } from '../src/latex/bibliographyControl.js';
import { biberDraftKey, biberOutputHash } from '../src/latex/biberDraftOutput.js';
import { formulaTarget } from '../src/latex/mathEditing.js';
import { checkManuscript, manuscriptReferences } from '../src/latex/manuscript.js';
import { cachedSpellingDictionary, checkSpelling, spellingCorrection, spellingOccurrences, vocabularyWord } from '../src/latex/spelling.js';
import { findProjectMatches, selectedProjectReplacements } from '../src/latex/projectSearch.js';
import { addFiles, anchorComment, applySourceEdit, applySourcePatches, captureReviewAnchors, commentLocation, engineFor, exportReviews, fileCommentAnchors, projectMaps, putProject, reanchorFileComments, sameTypesetting, snapshot, sourceUndoManager, undoSourceBatch, visualOrigin, withSourceUndo } from '../src/latex/project.js';
import { importedMainChoice, importedProjectEngine } from '../src/latex/projectImport.js';
import { inspectLayoutBoxes, parseSyncTeX, pdfFormulaPlaces, pdfLinePlaces, pdfLineRegions, pdfLocation, reviewColumnFit, sourceCandidates } from '../src/latex/synctex.js';
import { addRecoveryPoint, changedVersionFiles, overlappingRoomDraft, restorationPlan, restoreRevision, roomOverlapRemains, sameRevision, versionFileDiff, versionInlineChanges } from '../src/latex/versionRecovery.js';
import { buildReviewProposal, cloudProposalTrialPlan, reviewDiscussionChanges, reviewProposalPlan } from '../src/latex/reviewProposal.js';
import { folderReviewBaseline, folderReviewInputs } from '../src/latex/folderReview.js';
import { findReviewText, reviewTrialLocations } from '../src/latex/reviewTrialLocations.js';
import { reviewTrialImpact } from '../src/latex/reviewTrialImpact.js';
import { compilePackageRepair, diagnosticGuidance, diagnosticSubject, filterDiagnostics } from '../src/latex/diagnosticRepairs.js';
import { keepReviewDefinition, repairedReviewDecisions, replaceReviewChoice, reviewRepairScope } from '../src/latex/reviewTrialRepairs.js';
import { makeReviewRecord } from '../src/latex/reviewRecord.js';
import { typesettingFingerprint } from '../src/latex/reviewExchange.js';
import { createSession } from '../src/latex/library.js';
import { captureRoomDraft, saveRoomDraft } from '../src/latex/useRecoveryJournal.js';
import { captureWorksheetBindings, worksheetBindings } from '../src/latex/worksheetBindings.js';

test('plans sequential verified packages as one preamble patch, preserving the source and its line endings', () => {
  const main = 'paper/main.tex';
  const chapter = 'paper/findings.tex';
  const source = ['\\documentclass{article}', '\\usepackage[locale=DE]{siunitx}', '% 保留单位设置',
    '\\begin{document}', '\\input{findings}', '\\end{document}', ''].join('\r\n');
  const project = { main, engine: 'xelatex', files: { [main]: source, [chapter]: '\\toprule\n' } };
  const issue = (command, packageName) => ({ path: chapter, line: 1, packageRepair: { command, package: packageName } });
  const first = compilePackageRepair(project, issue('\\toprule', 'booktabs'));
  assert.deepEqual(first.packages, ['booktabs']);
  assert.deepEqual([first.path, first.line, first.column], [main, 4, 1]);
  assert.equal(first.patch.insert, '\\usepackage{booktabs}\r\n');
  assert.equal(first.draft.files[main], source.replace('\\begin{document}', first.patch.insert + '\\begin{document}'));
  assert.equal(first.draft.files[chapter], project.files[chapter]);
  assert.equal(project.files[main], source);

  const second = compilePackageRepair(project, issue('\\dfrac', 'amsmath'), first);
  assert.equal(second.patch.from, first.patch.from);
  assert.equal(second.patch.to, first.patch.to);
  assert.equal(second.patch.insert, '\\usepackage{booktabs,amsmath}\r\n');
  assert.equal(compilePackageRepair(project, issue('\\numrange', 'siunitx'), first), null);
  assert.equal(compilePackageRepair(project, issue('\\midrule', 'booktabs'), first), null);
  assert.equal(compilePackageRepair(project, { path: chapter, line: 1 }), null);
});

test('offers a preamble patch only when the main has the required structure and the error is in an authored file', () => {
  const main = 'paper.tex';
  const issue = { path: main, line: 2, packageRepair: { command: '\\toprule', package: 'booktabs' } };
  const classLine = '\\documentclass[10pt]{article}\\begin{document}';
  const source = classLine + '\r\n\\toprule\r\n\\end{document}';
  const project = { main, engine: 'pdflatex', files: { [main]: source } };
  const plan = compilePackageRepair(project, issue);
  assert.equal(plan.draft.files[main], source.replace('\\begin{document}', '\r\n\\usepackage{booktabs}\r\n\\begin{document}'));
  assert.equal(plan.line, 2);
  assert.equal(compilePackageRepair(project, { ...issue, path: 'generated.tex' }), null);
  assert.equal(compilePackageRepair({ ...project, files: { [main]: '\\input{preamble}\n\\toprule' } }, issue), null);
  assert.equal(compilePackageRepair({ ...project, files: { [main]: '\\documentclass{article}\n\\toprule' } }, issue), null);
});

test('rebases a repaired command through a staged preamble that splits the original main line', () => {
  const main = 'paper.tex';
  const source = ['\\documentclass{article}\\begin{document} One \\num{72.8}.',
    '\\begin{tabular}{lr}', '\\toprule', 'A & 3 \\\\', '\\end{tabular}', '\\end{document}', ''].join('\n');
  const project = { main, engine: 'pdflatex', files: { [main]: source } };
  const first = compilePackageRepair(project, { path: main, line: 1,
    packageRepair: { command: '\\num', package: 'siunitx', offset: source.indexOf('\\num') } });
  const staged = first.draft.files[main];
  const second = compilePackageRepair(project, { path: main, line: 5,
    packageRepair: { command: '\\toprule', package: 'booktabs', offset: staged.indexOf('\\toprule') } }, first);
  assert.deepEqual(second.anchors.map(({ path, offset, command }) => [path, source.slice(offset, offset + command.length)]),
    [[main, '\\num'], [main, '\\toprule']]);
  assert.match(second.draft.files[main], /\\usepackage\{siunitx,booktabs\}/);
});

test('locates a unique actual printed range using its exact source geometry and rejects distinct duplicate renderings', async () => {
  const main = 'paper/main.tex';
  const chapter = 'paper/measurements.tex';
  const source = 'Calibrated span \\numrange{82.1}{83.2} meters.\n';
  const draft = { main, engine: 'xelatex', files: { [main]: '', [chapter]: source } };
  const plan = { path: main, patch: { from: 0, to: 0, insert: '' }, draft,
    anchors: [{ path: chapter, offset: source.indexOf('\\numrange'), command: '\\numrange', package: 'siunitx' }] };
  const records = [{ kind: 'x', page: 2, left: 60, right: 73, top: 49, bottom: 64 }];
  const map = { lines: new Map([[chapter, new Map([[1, records]])]]) };
  const controller = new AbortController();
  const hits = [];
  let items = [
    { str: '82.1', transform: [10, 0, 0, 10, 45, 735], width: 15 },
    { str: ' to ', transform: [10, 0, 0, 10, 62, 735], width: 10 },
    { str: '83.2', transform: [10, 0, 0, 10, 74, 735], width: 15 },
  ];
  const pdf = { page: async (page) => {
    hits.push(page);
    return {
      getViewport: () => ({ width: 612, height: 792, viewBox: [0, 0, 612, 792] }),
      getTextContent: () => ({ items }),
    };
  } };
  const locate = () => locatePackageTrialPassages(plan, { project: draft, map }, { pdf, total: 2 }, controller.signal);
  const [found] = await locate();
  const location = found.position;
  assert.equal(found.status, 'located');
  assert.deepEqual([location.path, location.line, location.pages[0].page], [chapter, 1, 2]);
  assert.equal(location.pages[0].wording, '82.1 to 83.2');
  assert.deepEqual(hits, [2]);
  records.push({ ...records[0], page: 1 });
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);
  records.pop();
  items = [{ str: '82.1 to 83.2 and 82.1 to 83.2', transform: [10, 0, 0, 10, 45, 735], width: 125 }];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);
  items = [{ ...items[0], str: '82.1 and 12.8 and 83.2' }];
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  map.lines.clear();
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  assert.deepEqual(printedTextRuns([{ str: '182.1 to 83.2' }], '82.1', { number: true }), []);
  assert.deepEqual(printedTextRuns([{ str: '−82.1' }], '82.1', { number: true }), []);
});

test('locates a signed range with zero-height punctuation attached to its printed digits', async () => {
  const main = 'paper/main.tex';
  const chapter = 'paper/measurements.tex';
  const source = '\\numrange[locale=DE]{-82.1}{-83.2}\n';
  const draft = { main, engine: 'xelatex', files: { [main]: '', [chapter]: source } };
  const plan = { path: main, patch: { from: 0, to: 0, insert: '' }, draft,
    anchors: [{ path: chapter, offset: 0, command: '\\numrange', package: 'siunitx' }] };
  const pageNumber = 1;
  const map = { lines: new Map([[chapter, new Map([[1, [
    { kind: 'x', page: pageNumber, left: 42, right: 350, top: 48, bottom: 64 },
  ]]])]]) };
  const part = (str, x, width, fontName = 'text', y = 735) => ({ str, width, fontName, transform: [10, 0, 0, 10, x, y] });
  const reading = (shift = 0) => [
    part('−', 45 + shift, 7, 'sign'), part('82,1', 52.01 + shift, 21),
    part(' to ', 75 + shift, 10), part('−', 88 + shift, 7, 'sign'), part('83,2', 95.01 + shift, 21),
  ];
  const styles = { sign: { ascent: 0, descent: 0 } };
  const footer = part('1', 300, 5, 'text', 90);
  let items = reading();
  const pdf = { page: async () => ({
    getViewport: () => ({ width: 612, height: 792, viewBox: [0, 0, 612, 792] }),
    getTextContent: () => ({ items, styles }),
  }) };
  const locate = () => locatePackageTrialPassages(plan, { project: draft, map }, { pdf, total: 1 }, new AbortController().signal);
  const [found] = await locate();
  assert.equal(found.status, 'located');
  assert.equal(found.position.pages[0].wording, '−82,1 to −83,2');
  assert.deepEqual(found.position.pages[0].slices.filter(({ text }) => text === '−').map(({ index }) => index), [0, 3]);
  assert.equal(found.position.pages[0].marks[0].left, 45);

  items = [part('−', 45, 7, 'sign', 750), ...reading().slice(1)];
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  items = [part('−', 10, 7, 'sign'), ...reading().slice(1)];
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  items = [...reading(), part(' versus ', 119, 27), ...reading(124), { ...part('.', 243, 3), hasEOL: true }, footer];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);
});

test('locates a raised scientific exponent and rejects the same flattened baseline arithmetic', async () => {
  const main = 'paper/main.tex';
  const chapter = 'paper/experiment.tex';
  const draft = { main, engine: 'xelatex', files: { [main]: '', [chapter]: '\\num{1.23e-4}\n' } };
  const plan = { path: main, patch: { from: 0, to: 0, insert: '' }, draft,
    anchors: [{ path: chapter, offset: 0, command: '\\num', package: 'siunitx' }] };
  const map = { lines: new Map([[chapter, new Map([[1, [
    { kind: 'x', page: 1, left: 42, right: 350, top: 48, bottom: 64 },
  ]]])]]) };
  const part = (str, x, width, size = 10, y = 735, fontName = 'text') =>
    ({ str, width, fontName, transform: [size, 0, 0, size, x, y] });
  const printed = (shift = 0, raised = true, detached = 0, power = '−4') => {
    const size = raised ? 7 : 10;
    const y = raised ? 739 : 735;
    return [
      part('Detector 12.8 showed 1.23', 38 + shift, 104), part(' ', 142 + shift, 2),
      part('×', 144 + shift, 7, 10, 735, 'symbol'), part(' ', 151 + shift, 2), part('10', 153 + shift, 10),
      ...[...power].map((character, index) => part(character, 163 + shift + detached + index * 5, 5, size, y,
        character === '−' ? 'symbol' : 'text')),
      { ...part(' near 74.9.', 173 + shift + detached, 55), hasEOL: true },
    ];
  };
  let items = printed();
  const styles = { symbol: { ascent: 0, descent: 0 } };
  const pdf = { page: async () => ({
    getViewport: () => ({ width: 612, height: 792, viewBox: [0, 0, 612, 792] }),
    getTextContent: () => ({ items, styles }),
  }) };
  const locate = () => locatePackageTrialPassages(plan, { project: draft, map }, { pdf, total: 1 }, new AbortController().signal);
  const [found] = await locate();
  assert.equal(found.status, 'located');
  const [page] = found.position.pages;
  assert.equal(page.wording, '1.23 × 10−4');
  assert.deepEqual(page.segments, [
    { text: '1.23 × 10', superscript: false }, { text: '−4', superscript: true },
  ]);
  assert.deepEqual(page.slices.filter(({ text }) => text === '−' || text === '4').map(({ index }) => index), [5, 6]);
  assert.equal(page.slices[0].text.slice(page.slices[0].from), '1.23');

  items = printed(0, false);
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  items = printed(0, true, 45);
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  items = [...printed(0, false), ...printed(150)];
  assert.equal((await locate())[0].status, 'located');
  items = [...printed(), ...printed(150)];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);

  const fixed = printed(0, true, 0, '−6');
  fixed[0] = part('Detector 12.8 showed 123', 38, 104);
  items = fixed;
  assert.equal((await locate())[0].position.pages[0].wording, '123 × 10−6');
  items = [...printed(150), ...fixed];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);
  items = [part('Detector 12.8 showed 123.1', 38, 104), ...fixed.slice(1)];
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);

  draft.files[chapter] = '\\num{1.23E0}\n';
  items = printed(0, true, 0, '0');
  assert.equal((await locate())[0].position.pages[0].wording, '1.23 × 100');
  items = [part('Detector 12.8 showed 1.23 near 74.9.', 38, 150)];
  assert.equal((await locate())[0].position.pages[0].wording, '1.23');

  const settings = 'paper/scientific-settings.tex';
  draft.files[settings] = '\\ifdefined\\sisetup\\sisetup{round-mode=places,round-precision=1}\\fi\n';
  draft.files[chapter] = '\\num{1.23e-4}\n';
  items = printed();
  map.inputs = [main, chapter];
  assert.equal((await locate())[0].status, 'located');
  map.inputs.push(settings);
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  draft.files[chapter] = '\\num[round-mode=none]{1.23e-4}\n';
  assert.equal((await locate())[0].status, 'located');

  draft.files[settings] = '% \\sisetup{round-mode=places}\n\\sisetup{locale=DE}';
  draft.files[chapter] = '\\num{1.23e-4}\n';
  assert.equal((await locate())[0].status, 'located');
  draft.files[settings] = '\\PassOptionsToPackage{round-mode=places}{siunitx}';
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);

  map.inputs.pop();
  const starred = printed(150).map((item) => ({
    ...item, str: item.str.replace('1.23', '1,23').replace('×', '∗'),
  }));
  items = [...printed(), ...starred];
  draft.files[chapter] = '\\num[locale=DE,output-decimal-marker={,},exponent-product={\\ast}]{1.23e-4}\n';
  assert.equal((await locate())[0].position.pages[0].wording, '1,23 ∗ 10−4');
  draft.files[chapter] = '\\num[exponent-product=\\ast,locale=DE]{1.23e-4}\n';
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);
  draft.files[chapter] = '\\num[exponent-product={\\diamond}]{1.23e-4}\n';
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  draft.files[chapter] = '\\num[exponent-base={2}]{1.23e-4}\n';
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);

  draft.files[chapter] = '\\num{1.234567e-4}\n';
  const grouped = printed();
  grouped[0] = part('Detector 12.8 showed 1.234 567', 38, 104);
  items = grouped;
  assert.equal((await locate())[0].position.pages[0].wording, '1.234 567 × 10−4');
  const alias = printed(150, true, 0, '−10');
  alias[0] = part('Detector 12.8 showed 1234567', 188, 104);
  items = [...alias, ...grouped];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);
  const detached = [part('Detector 12.8 showed 1.234', 38, 90), part(' ', 128, 6), part('567', 134, 8)];
  items = [...detached, ...grouped.slice(1)];
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  draft.files[chapter] = '\\num[group-separator={:}]{1.234567e-4}\n';
  items = alias;
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);

  draft.files[chapter] = '\\num{345e-4}\n';
  const tableReading = [
    part('12', 45, 10), part(' ', 55, 12), part('345', 67, 15),
    part(' ', 82, 2), part('×', 84, 7, 10, 735, 'symbol'), part(' ', 91, 2), part('10', 93, 10),
    part('−', 103, 5, 7, 739, 'symbol'), part('4', 108, 4, 7, 739),
  ];
  items = tableReading;
  assert.equal((await locate())[0].position.pages[0].wording, '345 × 10−4');
  const equivalent = printed(120, true, 0, '−2');
  equivalent[0] = part('Reference 3.45', 158, 104);
  items = [...tableReading, ...equivalent];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);

  const compact = tableReading.filter((_, index) => index !== 1).map((item, index) => {
    if (!index) return item;
    const transform = [...item.transform];
    transform[4] -= 10;
    return { ...item, transform };
  });
  items = compact;
  assert.deepEqual(await locate(), [{ status: 'unverified' }]);
  items = [...compact, ...equivalent];
  assert.deepEqual(await locate(), [{ status: 'ambiguous' }]);

  draft.files[chapter] = '\\begin{tabular}{rll}\n12 & \\num{345e-4} & Control \\\\\n\\end{tabular}\n';
  plan.anchors[0].offset = draft.files[chapter].indexOf('\\num');
  map.lines.get(chapter).set(2, map.lines.get(chapter).get(1));
  items = compact;
  assert.equal((await locate())[0].position.pages[0].wording, '345 × 10−4');
});

test('maps normalized printed matches back to whole glyph boundaries in the original text items', () => {
  const items = [{ str: '🧪 e\u0301 ﬀ 82.' }, { str: '1 to 83' }, { str: '.2 next' }];
  const find = (phrase) => {
    const [match] = printedTextRuns(items, printedTextKey(phrase), { withOffsets: true });
    return printedTextSlices(items, match.start, match.end);
  };
  assert.deepEqual(find('82.1 to 83.2').map(({ text, from, to }) => text.slice(from, to)), ['82.', '1 to 83', '.2']);
  assert.deepEqual(find('é').map(({ text, from, to }) => text.slice(from, to)), ['e\u0301']);
  assert.equal(find('f'), null);
});

test('maps PDF results through final sigma and split runs without introducing partial letter matches', () => {
  const find = (parts, phrase) => {
    const items = parts.map(str => ({ str }));
    const [match] = printedTextRuns(items, printedTextKey(phrase), { withOffsets: true });
    assert.ok(match);
    return printedTextSlices(items, match.start, match.end)?.map(({ text, from, to }) => text.slice(from, to)) ?? null;
  };
  assert.deepEqual(find(['ΟΣ 82.1'], '82.1'), ['82.1']);
  assert.deepEqual(find(['Ο', 'Σ'], 'ος'), ['Ο', 'Σ']);
  assert.deepEqual(find(['Straße 19'], 'STRAẞE'), ['Straße']);
  assert.deepEqual(printedTextRuns([{ str: 'Straße' }], 'stras'), []);
  assert.equal(printedTextRuns([{ str: 'Maßstab' }], printedTextKey('ß')).length, 1);
  assert.deepEqual(find(['Straße 19'], '19'), ['19']);
});

test('checks numerical boundaries within the printed line even when a page number follows the final period', () => {
  const items = [{ str: '83.2 and 83.' }, { str: '2.', hasEOL: true }, { str: '1' }];
  const find = (input) => printedTextRuns(input, '83.2', { number: true, withOffsets: true });
  assert.equal(find(items).length, 2);
  assert.equal(find([{ str: '83.2.1' }]).length, 0);
  assert.equal(find([{ str: '83.2. 1' }]).length, 1);
  assert.equal(find([{ str: '1' }, { str: '83.2' }]).length, 0);
  assert.equal(find([{ str: '1', hasEOL: true }, { str: '83.2' }]).length, 1);
});

test('binds package repair suggestions to direct native TeX commands and exact project inputs', () => {
  const path = 'chapters/results.tex';
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': String.raw`\documentclass{article}`,
    [path]: 'Prior line\n  ' + String.raw`\toprule` + ' % Full source line\n',
  } };
  const report = './' + path + ':2: Undefined control sequence.';
  const trace = String.raw`l.2 \toprule `;
  const issue = (log) => diagnostics({ success: false, log }, project)[0];
  assert.deepEqual(issue(report + '\n' + trace).packageRepair, { command: '\\toprule', package: 'booktabs', offset: project.files[path].indexOf('\\toprule') });
  for (const log of [
    'Package: booktabs 2020/01/12\n' + report + '\n' + trace,
    report + '\n' + String.raw`\custom ...\toprule` + '\n' + trace,
    report.replace('./', '/temporary/') + '\n' + trace,
    report + '\n' + String.raw`l.3 \toprule `,
    report + '\n' + String.raw`l.2 \bottomrule `,
    report + '\n' + String.raw`l.2 Different source \toprule`,
    report + '\n' + trace + '\n' + report + '\n' + trace,
  ]) assert.equal(issue(log).packageRepair, undefined);
});

test('proves an undefined command inside a literal TeX argument from its exact input trace', () => {
  const path = 'chapters/part.tex';
  const row = '\\frac{11}{\\mathrm{d}\\Raet{67}}';
  const prefix = 'First line\r\n';
  const command = '\\Raet';
  const message = 'Undefined control sequence.';
  const trace = ['<argument> \\mathrm {d}\\Raet ', '        {67}', 'l.2 ' + row];
  function read(engine, rows = trace, source = prefix + row, generatedTexInputs) {
    const project = { main: 'main.tex', engine, files: { 'main.tex': '\\documentclass{article}', [path]: source } };
    const report = './' + path + ':2: ' + message;
    const result = engine === 'xelatex'
      ? { log: ['! ' + message, ...rows].join('\n'), nativeErrors: [path + ':2: ' + message], generatedTexInputs }
      : { log: [report, ...rows].join('\n') };
    return diagnostics({ success: false, ...result }, project)[0];
  }
  for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
    const issue = read(engine);
    assert.equal(issue.path, path);
    assert.deepEqual(issue.commandLocation, { command, offset: prefix.length + row.indexOf(command) });
    assert.equal(issue.packageRepair, undefined);
    const header = engine === 'xelatex' ? '! ' + message : './' + path + ':2: ' + message;
    assert.equal(issue.compileExcerpt, [header, ...trace].join('\n'));
  }
  assert.equal(read('pdflatex', [trace[0], '   {19}', trace[2]]).commandLocation, undefined);
  assert.equal(read('pdflatex', [trace[0], trace[1], 'l.2 ' + row.replace('{11}', '{9}')]).commandLocation, undefined);
  assert.equal(read('xelatex', ['\\Rate #1->\\Raet ', trace[2]]).commandLocation, undefined);
  assert.equal(read('xelatex', [trace[0], '\\Rate #1->\\Raet', trace[2]]).commandLocation, undefined);
  assert.equal(read('xelatex', trace, prefix + row, [path]).commandLocation, undefined);
  const repeated = '\\[\\frac{\\Raet{67}}{\\Raet{19}}';
  assert.deepEqual(read('xelatex', ['<argument> ' + command, trace[1], 'l.2 ' + repeated], prefix + repeated).commandLocation,
    { command, offset: prefix.length + repeated.indexOf(command) });
  const ambiguous = repeated.replace('{19}', '{67}');
  assert.equal(read('xelatex', ['<argument> ' + command, trace[1], 'l.2 ' + ambiguous], prefix + ambiguous).commandLocation, undefined);
  const clipped = ambiguous.slice(ambiguous.indexOf('}{' + command));
  const truncated = ['<argument> ' + command + ' ', trace[1], 'l.2 ...' + clipped, '                         \\]', 'No pages of output.'];
  const truncatedIssue = read('xelatex', truncated, prefix + ambiguous);
  assert.equal(truncatedIssue.commandLocation, undefined);
  assert.equal(truncatedIssue.compileExcerpt, ['! ' + message, ...truncated.slice(0, -1)].join('\n'));
  const expanded = ['\\Rate #1->\\Raet ', '    {#1}', 'l.2 ' + row];
  assert.equal(read('xelatex', expanded).compileExcerpt, ['! ' + message, ...expanded].join('\n'));
  const frames = [
    '\\Inner #1->\\MissingDetector ', '                            {#1}+1',
    '\\Fifth #1->\\Inner {#1}', '                      +1',
    '\\Fourth #1->\\Fifth {#1}', '                       +1',
    '\\Third #1->\\Fourth {#1}', '                       +1',
    '\\Second #1->\\Third {#1}', '                       +1',
  ];
  const invocation = 'l.2 \\frac{\\Outer{7}}{11}';
  for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
    const header = engine === 'xelatex' ? '! ' + message : './' + path + ':2: ' + message;
    const elided = [...frames, '...', invocation, '                         +1'];
    const issue = read(engine, [...elided, 'No pages of output.'], prefix + invocation.slice(4));
    assert.equal(issue.compileExcerpt, [header, ...elided].join('\n'));
    assert.equal(issue.commandLocation, undefined);
    const clippedFrame = ['\\Inner ...a+a+a+a+\\MissingDetector ', '                            {#1}+1',
      ...frames.slice(2), '...', invocation];
    const clippedIssue = read(engine, clippedFrame);
    assert.equal(clippedIssue.compileExcerpt, [header, ...clippedFrame].join('\n'));
    assert.equal(clippedIssue.commandLocation, undefined);
    assert.equal(read(engine, [...frames, 'Package: unrelated', invocation]).compileExcerpt, undefined);
    assert.equal(read(engine, [...frames, '...', invocation.replace('l.2', 'l.3')]).compileExcerpt, undefined);
  }
  assert.equal(read('xelatex', ['Another message', trace[2]]).compileExcerpt, undefined);
  assert.equal(read('pdflatex', [trace[2].replace('l.2', 'l.3')]).compileExcerpt, undefined);
  assert.equal(read('xelatex', [...trace, '! ' + message, ...trace]).compileExcerpt, undefined);
  assert.equal(read('xelatex', trace, prefix + row, [path]).compileExcerpt, undefined);
});

test('anchors a native undefined command to a unique literal macro source range', () => {
  const path = 'calibration/rates.tex';
  const line = '  \\MissingDetector{#1}+1';
  const source = ['% Calibration rates', '\\newcommand{\\Inner}[1]{%', line, '}', ''].join('\r\n');
  const excerpt = [
    '! Undefined control sequence.', '\\Inner #1->\\MissingDetector ', '                            {#1}+1',
    '\\Outer #1->\\Inner {#1}', '                         +2', '...', 'l.9 \\Outer{7}',
  ].join('\n');
  const issue = { path: 'main.tex', compileExcerpt: excerpt };
  const main = '\\input{calibration/rates}';
  const files = (marked = source, entry = main) => ({
    main: 'main.tex', files: { 'main.tex': entry, [path]: marked, 'archive/rates.tex': source },
  });
  const match = matchingMacroSource(files(), issue);
  assert.equal(match?.path, path);
  assert.equal(match?.line, 3);
  assert.equal(match?.name, '\\Inner');
  assert.deepEqual(match?.range, { from: source.indexOf('\\MissingDetector'), to: source.indexOf('{#1}+1') });
  assert.equal(source.slice(match.range.from, match.range.to), '\\MissingDetector');
  assert.equal(matchingMacroSource(files(source, main + '\n\\input{archive/rates}'), issue), null);
  assert.equal(matchingMacroSource(files(source.replace('+1', '+2')), issue), null);
  assert.equal(matchingMacroSource(files('\\iffalse\n' + source + '\n\\fi'), issue), null);
  assert.equal(matchingMacroSource(files(source.replace('[1]', '[1][42]')), issue), null);
  const rebind = [
    '\\let\\Inner\\LiveCalibration',
    '\\futurelet\\Inner\\Continue',
    '\\RenewCommandCopy{\\Inner}{\\LiveCalibration}',
    '\\NewCommandCopy\\Inner\\LiveCalibration',
    '\\DeclareCommandCopy {\\Inner} {\\LiveCalibration}',
    '\\cs_set_eq:NN \\Inner \\LiveCalibration',
    '\\cs_gset_eq:cN {Inner} \\LiveCalibration',
    '\\csletcs{Inner}{LiveCalibration}',
    '\\@namedef{Inner}#1{\\MissingDetector{#1}+1}',
    '\\LetLtxMacro\\Inner\\LiveCalibration',
    '\\RenewDocumentCommand{\\Inner}{m}{\\MissingDetector{#1}+1}',
    '\\expandafter\\let\\csname Inner\\endcsname\\LiveCalibration',
    '\\newcommand{\\Configure}{\\let\\Inner\\LiveCalibration}',
    '\\newcommand{\\Configure}{\\renewcommand{\\Inner}[1]{\\MissingDetector{#1}+1}}',
  ];
  for (const assignment of rebind) {
    const rebound = files(source, main + '\n\\input{active}');
    rebound.files['active.tex'] = '\\newcommand{\\LiveCalibration}[1]{\\MissingDetector{#1}+1}\n' + assignment;
    assert.equal(matchingMacroSource(rebound, issue), null, assignment);
  }
  const bundledStyle = files();
  bundledStyle.files['calibration.cfg'] = '\\global\\let\\Inner\\Other';
  assert.equal(matchingMacroSource(bundledStyle, issue), null);
  assert.equal(matchingMacroSource(files(source, main + '\n\\let\\Other\\Inner\n% \\let\\Inner\\Unused'), issue)?.path, path);
  assert.equal(matchingMacroSource(files(source, main + '\n\\RenewCommandCopy{\\Other}{\\Inner}'), issue)?.path, path);
  const computed = files(source, main + '\n\\input{active}\n\\newcommand{\\SensorKey}{Inner}');
  computed.files['active.tex'] = '\\newcommand{\\LiveCalibration}[1]{\\MissingDetector{#1}+1}\n' +
    '\\cs_gset_eq:cN {\\SensorKey} \\LiveCalibration';
  assert.equal(matchingMacroSource(computed, issue), null);
  computed.files['active.tex'] = '\\cs_gset_eq:cN {UnrelatedSensor} \\LiveCalibration';
  assert.equal(matchingMacroSource(computed, issue)?.path, path);
  assert.equal(matchingMacroSource(files(source, main + '\n\\input{\\CalibrationSetup}'), issue), null);
  assert.equal(matchingMacroSource(files(source, main + '\n\\RenewCommandCopy{\\expandafter\\Other}{\\Inner}'), issue), null);
  assert.equal(matchingMacroSource(files(), { ...issue, compileExcerpt: excerpt.replace('\\MissingDetector', '...\\MissingDetector') }), null);
  assert.equal(matchingMacroSource(files(), { ...issue, path: undefined }), null);
  assert.equal(matchingMacroSource(files(), { ...issue, compileExcerpt: excerpt.replace('\\Inner #1->', '<argument> ') }), null);
  assert.equal(matchingMacroSource(files('\\def\\Inner#1{\\MissingDetector{#1}+1}'), issue)?.line, 1);
});


test('resolves the native XeTeX primary stem without choosing a same-name source', () => {
  const main = 'papers/model.v1.tex';
  const stem = 'papers/model.v1';
  const command = '\\Raet';
  const row = '\\frac{11}{\\Raet{67}}';
  const source = 'First line\n' + row;
  const message = 'Undefined control sequence.';
  const initial = { success: false, nativeErrors: ['model.v1:2: ' + message],
    log: ['! ' + message, '<argument> ' + command, '       {67}', 'l.2 ' + row].join('\n') };
  const read = (result = initial, files = { [main]: source }) => diagnostics(result, { main, engine: 'xelatex', files })[0];
  const issue = read();
  assert.equal(issue.path, main);
  assert.deepEqual(issue.commandLocation, { command, offset: source.indexOf(command) });
  assert.equal(read(initial, { [main]: source, [stem]: source }).path, undefined);
  assert.equal(read({ ...initial, generatedTexInputs: ['model.v1.tex'] }).path, undefined);
  assert.equal(read({ ...initial, nativeErrors: ['archive/model.v1:2: ' + message] }).path, undefined);
});

test('explains the native XeLaTeX conversion failure for a dotted main filename', () => {
  const main = 'papers/Field survey.2026.tex';
  const project = { main, engine: 'xelatex', files: { [main]: 'Selected paper', 'papers/Field survey.tex': 'Different paper' } };
  const missing = (filename) => 'XeTeX produced no `' + filename + '.xdv`, so there is nothing to convert to PDF';
  const message = missing('Field survey.2026');
  const [issue] = diagnostics({ success: false, error: message }, project);
  assert.deepEqual(issue, { severity: 'error', message, path: main, line: undefined, hint: 'dotted-main-filename' });
  const copy = englishCompileDiagnostics([{ issue, locations: [] }]);
  assert.ok(copy.startsWith(message + '\n' + main));
  assert.ok(copy.includes('Use desktop XeLaTeX to keep this filename'));
  assert.equal(diagnostics({ success: false, error: missing('Field survey.2026.tex') }, project)[0].hint, issue.hint);

  for (const [settings, error] of [
    [project, missing('Other.2026')],
    [{ ...project, engine: 'pdflatex' }, message],
    [{ ...project, main: 'papers/Field survey.tex' }, missing('Field survey')],
  ]) {
    assert.equal(diagnostics({ success: false, error }, settings)[0].hint, null);
  }
  const [sourceIssue] = diagnostics({ success: false, error: message,
    diagnostics: [{ severity: 'error', file: 'Field survey.2026.tex', line: 1, message: 'Undefined control sequence.' }] }, project);
  assert.equal(sourceIssue.hint, 'command');
  assert.equal(sourceIssue.line, 1);
});

test('uses the XeTeX status callback for repair evidence even when the log names a different input', () => {
  const path = 'paper/results/live.tex';
  const shadow = 'paper/archive/live.tex';
  const command = '\\midrule';
  const project = { main: 'paper/main.tex', engine: 'xelatex',
    files: { 'paper/main.tex': '\\documentclass{article}', [path]: 'A row.\n' + command, [shadow]: 'A row.\n' + command } };
  const message = 'Undefined control sequence.';
  const log = '(archive/live.tex\n! ' + message + '\nl.2 ' + command + '\n';
  const initial = { success: false, log, diagnostics: [{ message, severity: 'error', file: 'archive/live.tex', line: 2 }] };
  const nativeErrors = ['results/live.tex:2: Undefined control sequence'];
  const issue = (outcome) => diagnostics({ ...initial, ...outcome }, project)[0];
  assert.equal(issue({ nativeErrors }).path, path);
  assert.deepEqual(issue({ nativeErrors }).packageRepair, { command, package: 'booktabs', offset: project.files[path].indexOf(command) });
  const expansion = '(results/live.tex\n! ' + message + '\n\\fixture ->' + command + '\nl.2 \\fixture';
  assert.equal(issue({ nativeErrors, log: expansion }).hint, 'command-expansion');
  assert.equal(issue({ nativeErrors, log: expansion.replace('l.2', 'l.3') }).hint, 'command');
  for (const outcome of [
    { nativeErrors, generatedTexInputs: ['results/live.tex'] },
    { nativeErrors, log: expansion },
    { nativeErrors, log: 'Package: booktabs 2020/01/12\n' + log },
    { nativeErrors, log: log.replace(command, command + 'wrong') },
    { nativeErrors, log: log + '! ' + message + '\nl.2 ' + command },
    {},
  ]) assert.equal(issue(outcome).packageRepair, undefined);
  assert.equal(issue({ nativeErrors, generatedTexInputs: ['results/live.tex'] }).path, undefined);
});

test('edits a native table with merged headings while preserving rules, inherited formatting and exact unrelated source', () => {
  const source = String.raw`\begin{table}[!ht]
  \caption{Coastal flux}\label{tab:flux}
  \begin{tabular}{@{}l*{2}{r}@{}}
    \toprule
    \multicolumn{3}{l}{\textbf{Observed flux}} \\
    \cmidrule(lr){1-3}
    Site & \(q_{\mathrm{in}}\) & \(q_{\mathrm{out}}\) \\
    \midrule
    \textit{Bay \& inlet} & 0042 & 15.7 \\ % keep the observation note
    \addlinespace[2pt]
    Sea pass & 17.0 & 13.0 \\[1pt]
    \bottomrule
  \end{tabular}
\end{table}`;
  const current = { main: 'paper.tex', engine: 'pdflatex', files: { 'paper.tex': source } };
  const model = nativeTable(current.files, { path: 'paper.tex', line: 9, from: source.indexOf('0042') });
  assert.deepEqual(model.kinds, ['cell', 'cell', 'cell']);
  assert.deepEqual(model.selection, [2, 1]);
  assert.equal(model.rows[0].cells[0].span, 3);
  assert.equal(model.rows[0].cells[0].value, 'Observed flux');
  assert.equal(model.rows[1].cells[1].mode, 'latex');
  assert.equal(model.rows[2].cells[0].value, 'Bay & inlet');
  assert.equal(nativeTableSelection(model, '0042'), null);
  const literalSource = source.replace('\\(q_{\\mathrm{in}}\\)', 'Inbound').replace('\\(q_{\\mathrm{out}}\\)', 'Outbound');
  const literal = nativeTable({ 'paper.tex': literalSource }, { path: 'paper.tex', line: 9 });
  assert.deepEqual(nativeTableSelection(literal, '0042'), [2, 1]);
  assert.deepEqual(nativeTableSelection(literal, 'Observed flux'), [0, 0]);
  const from = literalSource.indexOf('0042');
  const exact = { kind: 'cell', path: 'paper.tex', line: 9, from, to: from + 4 };
  const hit = { candidates: [{ path: 'paper.tex', line: 9, left: 0, right: 8, vertical: 0, horizontal: 0 }], text: '0042' };
  const files = { 'paper.tex': literalSource };
  assert.deepEqual(nativeTableCell(files, exact).selection, [2, 1]);
  assert.equal(nativeTableCell(files, { ...exact, to: literalSource.indexOf('15.7') + 4 }), null);
  assert.equal(nativeTableAtPrinted(files, hit, exact).selection, null);
  assert.deepEqual(nativeTableAtPrinted(files, { ...hit, provePrinted: () => true }).selection, [2, 1]);
  const repeated = nativeTable({ 'paper.tex': literalSource.replace('17.0', '0042') }, { path: 'paper.tex', line: 9 });
  assert.equal(nativeTableSelection(repeated, '0042'), null);
  assert.equal(nativeTableSelection(literal, '42'), null);
  assert.throws(() => pasteNativeTableRange(model, model.rows, [0, 0], [['A', 'B']], () => 'new'), { code: 'overlap' });
  const rows = pasteNativeTableRange(model, model.rows, [2, 1], [['0007', '13.2%'], ['0134', '18.0%']], () => 'new');
  rows[0] = { ...rows[0], cells: [{ ...rows[0].cells[0], value: 'Reviewed flux' }] };
  const plan = nativeTablePlan(current, model, rows, [2, 1]);
  const expected = source.replace('Observed flux', 'Reviewed flux').replace('0042 & 15.7', '0007 & 13.2\\%')
    .replace('17.0 & 13.0', '0134 & 18.0\\%');
  assert.equal(plan.draft.files['paper.tex'], expected);
  assert.equal(plan.focus.line, 9);
  assert.equal(plan.changes['paper.tex'].length, 5);
  assert.equal(current.files['paper.tex'], source);
});

test('keeps repeated and decorated column specifications and adds rows after an unterminated native row', () => {
  const source = String.raw`\begin{tabularx}{\linewidth}{>{\raggedright\arraybackslash}X*{2}{S[table-format=2.2]}}
    Lab & {Control} & {Trial} \tabularnewline[2pt]
    Delta & 1.20 & 3.44 % note on the original row
\end{tabularx}`;
  const model = nativeTable({ 'body.tex': source }, { path: 'body.tex', line: 3, from: source.indexOf('3.44') });
  assert.deepEqual(model.kinds, ['paragraph', 'cell', 'cell']);
  assert.equal(model.rows[1].ended, false);
  const added = nativeTableRow(model.kinds, 'new');
  added.cells[0].value = '[Zulu]';
  const rows = [...model.rows, added];
  const current = { main: 'paper.tex', engine: 'pdflatex', files: { 'body.tex': source } };
  const plan = nativeTablePlan(current, model, rows, [2, 0]);
  assert.match(plan.draft.files['body.tex'], /3\.44 \\tabularnewline % note on the original row\n {4}\{\[Zulu\]\} & {2}& {2}\\tabularnewline\n/);
  const invalid = structuredClone(model.rows);
  invalid[1].cells[2] = { ...invalid[1].cells[2], value: '3.44 & stray', mode: 'latex' };
  assert.throws(() => nativeTablePlan(current, model, invalid), /inside their cells/);
});

test('keeps native row spans and rejects a rectangle over their covered cells', () => {
  const source = String.raw`\begin{tabular}{llr}
    \multicolumn{2}{l}{\multirow[t]{2}[0]{*}[.2ex]{\textit{Western shelf}}} & 12.0 \\
    & & 14.7 \\
    East bay & Outflow & 5.9 \\
  \end{tabular}`;
  const pdfLocation = { path: 'body.tex', line: 3, from: source.indexOf('14.7') };
  const current = { main: 'paper.tex', engine: 'pdflatex', files: { 'body.tex': source } };
  const table = nativeTable(current.files, pdfLocation);
  assert.deepEqual(table.selection, [1, 2]);
  assert.deepEqual(table.rows[0].cells.map(({ span, rowSpan, value }) => [span, rowSpan, value]), [[2, 2, 'Western shelf'], [1, 1, '12.0']]);
  assert.deepEqual(table.rows[1].cells.map(({ covered }) => covered), [[0, 0], [0, 0], undefined]);
  assert.throws(() => pasteNativeTableRange(table, table.rows, [1, 1], [['0', '16.30']], () => 'new'), { code: 'overlap' });
  assert.throws(() => nativeTablePlan(current, table, [table.rows[0], table.rows[2]]), /vertically merged table/);
  const rows = pasteNativeTableRange(table, table.rows, [1, 2], [['0014']], () => 'new');
  rows[0] = { ...rows[0], cells: [{ ...rows[0].cells[0], value: 'Western transect' }, rows[0].cells[1]] };
  const plan = nativeTablePlan(current, table, rows, [1, 2]);
  assert.equal(plan.draft.files['body.tex'], source.replace('Western shelf', 'Western transect').replace('14.7', '0014'));
  assert.equal(plan.focusText, '0014');
  assert.deepEqual(plan.focusCell, { row: 1, column: 2, span: 1, rowLabel: 'Western transect' });
  assert.equal(nativeTable({ 'body.tex': source.replace('& & 14.7', 'Overlap & & 14.7') }, pdfLocation), null);
  assert.equal(nativeTable({ 'body.tex': source.replace(']{2}', ']{-2}') }, pdfLocation), null);
});

test('groups native longtable rows, preserves layout commands, and verifies a printed cell within its authored row', () => {
  const path = 'parts/reads.tex';
  const body = Array.from({ length: 43 }, (_, index) =>
    'Site ' + (index + 1) + ' & ' + (index === 5 ? '\\textbf{2.10}' : '2.' + String(index).padStart(2, '0')) + ' & Ready \\\\');
  body.splice(23, 0, '\\newpage');
  const source = String.raw`\begin{longtable}[l]{@{}lrr@{}}
Width baseline & 0000 & Invisible \kill
\caption[Readings]{Survey readings}\label{tab:reads}\\
\toprule
Site & Reading & Status \\
\endfirsthead
\caption[]{Survey readings continued}\\
Site & Reading & Status \\*[1pt]
\endhead
\multicolumn{3}{r}{More data}\\
\endfoot
\multicolumn{3}{l}{End of readings} \endlastfoot
` + body.join('\n') + '\nLast site & 28.70 & Ready\n\\end{longtable}\n';
  const current = { main: 'paper.tex', engine: 'pdflatex', files: { [path]: source } };
  const position = { path, line: 18, from: source.indexOf('2.10') };
  const model = nativeTable(current.files, position);
  assert.deepEqual(model.parts.map(({ kind, count }) => [kind, count]),
    [['first-head', 1], ['head', 1], ['foot', 1], ['last-foot', 1], ['body', 44]]);
  assert.equal(model.layoutRows.length, 4);
  assert.deepEqual(model.selection, [9, 1]);
  assert.throws(() => pasteNativeTableRange(model, model.rows, [1, 1], [['A'], ['B']], () => 'new'), { code: 'table-part' });
  const candidates = [5, 8].map((line) => ({ path, line, kind: 'x', left: 0, right: 25, vertical: 0, horizontal: 0 }));
  const proof = { text: 'Reading', provePrinted: () => true };
  assert.deepEqual(nativeTableAtPrinted(current.files, { ...proof, candidates: candidates.slice(1), point: { page: 3 } }).selection, [1, 1]);
  assert.equal(nativeTableAtPrinted(current.files, { ...proof, candidates }).selection, null);
  assert.equal(nativeTableAtPrinted(current.files, { ...proof, candidates: [{ ...candidates[1], kind: '(' }] }).selection, null);

  const rows = pasteNativeTableRange(model, model.rows, [47, 1], [['0076', 'Reviewed'], ['0126', 'Extended']], () => 'new');
  rows[1] = { ...rows[1], cells: rows[1].cells.map((cell) => cell.column === 1 ? { ...cell, value: 'Measurement' } : cell) };
  const plan = nativeTablePlan(current, model, rows, [47, 1]);
  assert.match(plan.draft.files[path], /Site & Measurement & Status \\\\\*\[1pt\]\n\\endhead/);
  assert.match(plan.draft.files[path], /Last site & 0076 & Reviewed \\\\\n & 0126 & Extended \\\\\n\\end\{longtable\}/);
  assert.deepEqual(plan.focusCell, { row: 43, column: 1, span: 1, rowLabel: 'Last site', part: 'body' });
  assert.deepEqual(nativeTable(plan.draft.files, position).layoutRows, model.layoutRows);
  assert.equal(current.files[path], source);
});

test('finds spelling ranges in grouped LaTeX prose without exposing markup, formulas or metadata', () => {
  const tex = [
    '\\documentclass[typpopreamble]{article}',
    '\\title[typporunning]{An \\emph{recieve} test}',
    '\\newcommand{\\term}{typpomacro}',
    '\\begin{document}{recieve}',
    '\\section{A heading with \\emph{recieve}}',
    '\\href{https://example.com/typpourl}{recieve} 中文recieve.',
    '\\label{typpolabel}\\ref{typpolabel}\\cite[typponote]{typpokey}',
    '\\begin{table}[typpoplacement]{recieve}\\end{table}{recieve}',
    '\\begin{tabular}{typpocolumns}Ordinary text & recieve\\\\\\end{tabular}',
    "r\\'esum\\'e and co\\^{o}perate. \\texttt{typpocode}",
    '\\foreignlanguage{french}{typpoforeign} \\foreignlanguage{english}{recieve}',
    '\\begin{otherlanguage}{french}typpoblock\\end{otherlanguage}',
    '\\verb|typpoverb| \\lstinline[language=Python]!typpolist! typpoid_34 NASA',
    '% typpocomment',
    'Plain english@example.com and https://example.com/typpopath.',
    'Ordinary words $\\text{typpomath}$ and \\[\\text{typpodisplay}\\].',
    '\\begin{Verbatim}typpoverbatim\\end{Verbatim}',
    'Last recieve. $typpounclosed',
    '\\end{document}',
    'typpoafterend',
  ].join('\r\n');
  const occurrences = [...spellingOccurrences(tex)];
  assert.deepEqual(occurrences.filter(({ word }) => word === 'recieve').map(({ line }) => line), [2, 4, 5, 6, 6, 8, 8, 9, 11, 18]);
  assert.deepEqual(occurrences.filter(({ word }) => /^typpo|^(?:NASA|sum|esum|co|perate)$/i.test(word)), []);
  for (const { word, from, to, line, column } of occurrences) {
    assert.equal(tex.slice(from, to), word);
    assert.equal(tex.split('\r\n')[line - 1].slice(column - 1, column - 1 + word.length), word);
  }
});

test('checks printed prose inside margin notes and framed boxes without checking markup or keys', () => {
  const source = '\\marginpar{Check \\emph{these} tides.} \\fbox{Survey \\cite{hidden} results}';
  const hits = [...spellingOccurrences(source)];
  assert.deepEqual(hits.map(({ word }) => word), ['Check', 'these', 'tides', 'Survey', 'results']);
  for (const { from, to, word } of hits) assert.equal(source.slice(from, to), word);
});

test('skips explicitly selected non-English passages and resumes English spelling checks', () => {
  const tex = [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\selectlanguage{french}',
    'typpofrench texte.',
    '\\selectlanguage{english}',
    'recieve the signal.',
    '\\selectlanguage{german}',
    'typpogerman text.',
    '\\selectlanguage{american}',
    'recieve colour.',
    '\\end{document}',
  ].join('\n');
  assert.deepEqual([...spellingOccurrences(tex)].map(({ word }) => word), ['recieve', 'the', 'signal', 'recieve', 'colour']);
});

test('limits each local dictionary to the matching Babel scopes including nested phrases', () => {
  const tex = String.raw`\selectlanguage{english} Paper \foreignlanguage{french}{École \textenglish{results}}
\begin{otherlanguage}{dutch}universiteit \textfrench{maison}\end{otherlanguage}
\selectlanguage{polish}książka \textbrazilian{coração}
\selectlanguage{francais}bonjour \textenglish{colour} $abc$ \cite{private}`;
  const scan = (locale) => [...spellingOccurrences(tex, locale)].map(({ word }) => word);
  assert.deepEqual(scan('en-GB'), ['Paper', 'results', 'colour']);
  assert.deepEqual(scan('fr'), ['École', 'maison', 'bonjour']);
  assert.deepEqual(scan('pl'), ['książka']);
  assert.deepEqual(scan('pt-BR'), ['coração']);
  assert.deepEqual(scan('nl'), ['universiteit']);
});

test('keeps spelling inside literal groups and language environments in multilingual prose', () => {
  const tex = String.raw`\selectlanguage{english} Start {\selectlanguage{french} Bonjour \{ \}} finish.
\begin{german}Bücher \textspanish{investigación \textitalian{scienza}} \end{german}
\begingroup\selectlanguage{ngerman}Forschung\endgroup
\begin{quote}\selectlanguage{spanish}corazón\end{quote} End.
\begin{otherlanguage*}{italian}\textbf{ricerca} \label{badlabel} $ignored$\end{otherlanguage*}
\textportuguese{ficheiro} \textbrazilian{arquivo}
\selectlanguage{russian} \emph{книгга} \cite{источник} $ошибкка$ \textenglish{reference}`;
  const scan = (locale) => [...spellingOccurrences(tex, locale)].map(({ word }) => word);
  assert.deepEqual(scan('en-US'), ['Start', 'finish', 'End', 'reference']);
  assert.deepEqual(scan('fr'), ['Bonjour']);
  assert.deepEqual(scan('de'), ['Bücher', 'Forschung']);
  assert.deepEqual(scan('es'), ['investigación', 'corazón']);
  assert.deepEqual(scan('it'), ['scienza', 'ricerca']);
  assert.deepEqual(scan('pt-PT'), ['ficheiro']);
  assert.deepEqual(scan('pt-BR'), ['arquivo']);
  assert.deepEqual(scan('ru'), ['книгга']);
});

test('separates explicitly marked American and British passages while sharing unqualified English', () => {
  const source = String.raw`\selectlanguage{english} Method.
    \textbritish{colour} \textamerican{color}
    \begin{otherlanguage}{en-GB}favourite \textamerican{favorite}\end{otherlanguage}
    \selectlanguage{usenglish} center. \selectlanguage{ukenglish} centre.`;
  const scan = (locale) => [...spellingOccurrences(source, locale)].map(({ word }) => word);
  assert.deepEqual(scan('en-US'), ['Method', 'color', 'favorite', 'center']);
  assert.deepEqual(scan('en-GB'), ['Method', 'colour', 'favourite', 'centre']);
});

test('checks Cyrillic prose without correcting Latin names, mixed identifiers, or a TeX command', () => {
  const tex = 'A paper.\r\nКнига testКнигга abc_ошибка ABC книгга. \\label{книга}';
  const [hit] = [...spellingOccurrences(tex, 'ru')].filter(({ word }) => word === 'книгга');
  assert.deepEqual([...spellingOccurrences(tex, 'ru')].map(({ word }) => word), ['Книга', 'книгга']);
  assert.deepEqual([...spellingOccurrences(tex)].map(({ word }) => word), ['paper']);
  assert.equal(tex.slice(hit.from, hit.to), 'книгга');
  assert.equal(hit.line, 2);
  assert.equal(vocabularyWord('Книгга'), 'книгга');
  const hits = [{ ...hit, path: 'main.tex' }];
  assert.equal(spellingCorrection(hits, 'книга').changes['main.tex'][0].insert, 'книга');
  assert.equal(spellingCorrection(hits, '\\книга'), null);
});

test('inherits language at input sites and checks each source range once across repeated and cyclic includes', () => {
  const project = { main: 'main.tex', files: {
    'main.tex': String.raw`\selectlanguage{french}\input{resume}\include{part}
      \selectlanguage{english}recieve\input{part}\input{part}`,
    'resume.tex': String.raw`méthode Bonjor \textenglish{wrng} \input{fragments/note}`,
    'fragments/note.tex': String.raw`données \input{resume} \textspanish{investigacón}`,
    'part.tex': String.raw`shared \input{child}\begin{otherlanguage}{italian}\input{appendix}\end{otherlanguage}`,
    'child.tex': 'again',
    'appendix.tex': 'università',
    'orphan.tex': 'unreachable',
  } };
  const scan = (locale) => checkSpelling(project, null, [], { correct: () => false }, locale)
    .groups.flatMap(({ occurrences }) => occurrences.map(({ word }) => word));
  assert.deepEqual(scan('en-US'), ['recieve', 'wrng', 'shared', 'again']);
  assert.deepEqual(scan('fr'), ['méthode', 'Bonjor', 'données', 'shared', 'again']);
  assert.deepEqual(scan('es'), ['investigacón']);
  assert.deepEqual(scan('it'), ['università']);
});

test('reuses dictionary checks across revisions without reusing positions, vocabulary or language scope', () => {
  const calls = [];
  const dictionary = cachedSpellingDictionary({
    correct(word) { calls.push(word); return word === 'correct'; },
    suggest(word) { return [word.toUpperCase()]; },
  });
  const scan = (text, words = []) => checkSpelling(
    { main: 'main.tex', files: { 'main.tex': text } }, 'main.tex', words, dictionary);
  assert.equal(scan('correct typo').groups[0].occurrences[0].from, 8);
  assert.equal(scan('typo correct').groups[0].occurrences[0].from, 0);
  assert.equal(scan('typo correct', ['typo']).count, 0);
  assert.equal(scan('\\textfrench{typo} correct').count, 0);
  assert.deepEqual(calls, ['correct', 'typo']);
  assert.equal(scan('Correct typo').count, 2);
  assert.deepEqual(calls, ['correct', 'typo', 'Correct']);
  assert.deepEqual(dictionary.suggest('typo'), ['TYPO']);
  const other = cachedSpellingDictionary({ correct: () => true });
  assert.ok(other.correct('typo'));
  assert.equal(dictionary.correct('typo'), false);
});

test('bounds spelling answers and retries a failed dictionary call', () => {
  const calls = [];
  const dictionary = cachedSpellingDictionary({ correct(word) {
    calls.push(word);
    if (calls.length === 1) throw new Error('unavailable');
    return true;
  } }, 2);
  assert.throws(() => dictionary.correct('one'), /unavailable/);
  for (const word of ['one', 'one', 'two', 'three', 'two', 'one']) assert.ok(dictionary.correct(word));
  assert.deepEqual(calls, ['one', 'one', 'two', 'three', 'one']);
});

test('checks reachable files with pinned US or UK spelling and plans literal corrections with exact offsets', () => {
  const project = { main: 'main.tex', files: {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nWe recieve colour. Neuraflux.\n\\input{chapters/one}\n\\end{document}',
    'chapters/one.tex': 'We recieve a result. Scientist’s recieve.\r\n',
    'other.tex': 'Another typpounused.',
    'refs.bib': '@book{bad, title={typpolibrary}}',
  } };
  const american = nspell(americanDictionary);
  const british = nspell(britishDictionary);
  const us = checkSpelling(project, null, ['neuraflux'], american);
  assert.deepEqual(us.groups.map(({ word }) => word), ['recieve', 'colour']);
  assert.deepEqual(checkSpelling(project, null, ['Neuraflux'], british).groups.map(({ word }) => word), ['recieve']);
  assert.deepEqual(checkSpelling(project, 'other.tex', [], american).groups.map(({ word }) => word), ['typpounused']);
  assert.equal(checkSpelling(project, 'refs.bib', [], american).checked, 0);
  assert.ok(american.suggest('recieve').includes('receive'));
  const hits = us.groups[0].occurrences;
  assert.deepEqual(hits.map(({ path, line, column }) => [path, line, column]),
    [['main.tex', 3, 4], ['chapters/one.tex', 1, 4], ['chapters/one.tex', 1, 34]]);
  assert.equal(spellingCorrection(hits, 'recieve'), null);
  assert.equal(spellingCorrection(hits, '\\textbf{receive}'), null);
  const plan = spellingCorrection(hits, 'receive');
  assert.equal(plan.count, 3);
  for (const [path, patches] of Object.entries(plan.changes)) {
    const original = project.files[path];
    const revised = [...patches].reverse().reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), original);
    assert.equal(revised, original.replaceAll('recieve', 'receive'));
  }
  assert.equal(vocabularyWord(' Fermi’s '), "fermi's");
  assert.equal(vocabularyWord('broken_key'), '');
  assert.equal(spellingCorrection([{ path: 'main.tex', from: 2, to: 7, word: 're’d', line: 1 }], "red's").changes['main.tex'][0].insert, 'red’s');
});
import { captureReviewComparison, retainReviewRecords, reviewComparisonByteLimit, reviewRecordLimit, reviewRecordName } from '../src/latex/reviewRecordHistory.js';
import { createHash } from 'node:crypto';
import { compilerInputs, compilerSourcePath, supplyBusytexPaths, supplyMissingCompilerPaths } from '../src/latex/projectPaths.js';

test('project search provides localized actions, feedback and exact interpolation in every workbench language', () => {
  const english = Object.keys(projectSearchCopy.en);
  assert.equal(english.length, 36);
  assert.deepEqual(Object.keys(projectSearchCopy).sort(), webLocales.map(({ id }) => id).sort());
  assert.ok(english.every((key) => projectSearchCopy.en[key] === key));
  const placeholders = (value) => (value.match(/\{[a-z]+\}/g) ?? []).sort();
  for (const { id } of webLocales) {
    const messages = projectSearchCopy[id];
    assert.deepEqual(Object.keys(messages).sort(), [...english].sort(), id);
    for (const key of english) {
      assert.ok(messages[key].trim(), id + ': ' + key);
      assert.deepEqual(placeholders(messages[key]), placeholders(key), id + ': ' + key);
    }
    const captureHelp = messages['Use $1 or $<name> for a captured group, $& for the match, and $$ for a dollar sign.'];
    assert.ok(['$1', '$&', '$$'].every((token) => captureHelp.includes(token)), id);
    assert.match(captureHelp, /\$<[$_\p{ID_Start}][$_\p{ID_Continue}]*>/u, id);
  }
});

test('literal project search keeps marks, joiners and flag pairs with their base characters', () => {
  const files = { 'main.tex': 'e é e\u0301 ｅ E ë\r\nか が か\u3099 👩 👩‍💻 🇬 🇬🇧' };
  const search = (query, options) => findProjectMatches({ files, query, replacement: 'X', ...options }).matches;
  const ranges = matches => matches.map(({ from, to }) => [from, to]);
  assert.deepEqual(ranges(search('e')), [[0, 1], [9, 10]]);
  assert.deepEqual(ranges(search('e', { caseSensitive: true })), [[0, 1]]);
  assert.deepEqual(ranges(search('e\u0301')), [[4, 6]]);
  for (const query of ['か', '👩', '🇬']) {
    const [match, extra] = search(query);
    assert.equal(extra, undefined);
    assert.equal(match.line, 2);
    assert.equal(files['main.tex'].slice(match.from, match.to), query);
  }
  assert.equal(search('\u0301').length, 0);
  assert.deepEqual(ranges(search('\\p{M}', { regex: true })), [[5, 6], [19, 20]]);
});

test('project search retries a valid overlap when part of a character was rejected', () => {
  const search = (value, query, extra) => findProjectMatches({
    files: { 'main.tex': value }, query, replacement: 'X', ...extra,
  }).matches.map(({ from, to }) => [from, to]);
  // The first candidate straddles two flags. The next candidate is one intact flag.
  assert.deepEqual(search('🇦🇧🇧🇧', '🇧🇧'), [[4, 8]]);
  assert.deepEqual(search('\u0600aaa', 'aa'), [[2, 4]]);
  assert.deepEqual(search('aaaaa', 'aa'), [[0, 2], [2, 4]]);
  assert.deepEqual(search('🇦🇧🇧🇧', '🇧🇧', { regex: true }), [[2, 6]]);
  assert.deepEqual(search('🇦🇧🇧🇧', '(?=🇧)', { regex: true }), [[2, 2], [4, 4], [6, 6]]);
});

test('literal blank-line searches never split a single Windows line ending', () => {
  const spans = (source, query, regex = false) => findProjectMatches({
    files: { 'main.tex': source }, query, regex, replacement: 'X',
  }).matches.map(({ from, to }) => [from, to]);
  assert.deepEqual(spans('A\r\nB', '\n\n'), []);
  assert.deepEqual(spans('A\r\nB', 'A\n\nB'), []);
  for (const query of ['\n\n', '\r\n\r\n', '\r\r']) {
    assert.deepEqual(spans('A\r\nB\r\n\r\nC\n\rD\r\r\nE', query), [[4, 8], [9, 11], [12, 15]]);
  }
  assert.deepEqual(spans('A\r\nB', '\n'), [[1, 3]]);
  assert.deepEqual(spans('A\r\nB', '\\r\\n', true), [[1, 3]]);
});

test('project search uses exact UTF-16 occurrence ranges, word boundaries and literal TeX syntax', () => {
  const files = { 'a.tex': '😀报告 报告。\r\nNOTE Note notebook.\n\\textbf{Note}', 'scan.pdf': new Uint8Array([23]) };
  const search = (query, options = {}) => findProjectMatches({ files, query, ...options }).matches;
  assert.deepEqual(search('报告').map(({ from, to, line, column }) => [from, to, line, column]), [
    [2, 4, 1, 3], [5, 7, 1, 6],
  ]);
  assert.equal(search('note').length, 4);
  assert.equal(search('note', { wholeWord: true }).length, 3);
  assert.equal(search('Note', { wholeWord: true, caseSensitive: true }).length, 2);
  const [command] = search('\\textbf{Note}', { replacement: '\\emph{$1}' });
  assert.equal(files['a.tex'].slice(command.from, command.to), '\\textbf{Note}');
  assert.equal(command.insert, '\\emph{$1}');
  const [paragraph] = search('。\nNOTE', { replacement: '。\nEdited heading' });
  assert.deepEqual([paragraph.line, paragraph.column, paragraph.endLine, paragraph.endColumn], [1, 8, 2, 5]);
  assert.equal(paragraph.insert, '。\r\nEdited heading');
});

test('project replacement expands regex captures and plans only selected original ranges', () => {
  const files = { 'chapters/a.tex': 'Set 10 and Set 22', 'main.tex': 'Set 33' };
  const pattern = { files, query: '(?<word>Set) (\\d+)', regex: true, replacement: '$2 $<word> $$ [$&] $1' };
  const { matches } = findProjectMatches(pattern);
  assert.equal(matches.length, 3);
  assert.deepEqual(matches.map(({ insert }) => insert), ['10 Set $ [Set 10] Set', '22 Set $ [Set 22] Set', '33 Set $ [Set 33] Set']);
  const { changes, count, first } = selectedProjectReplacements(matches, new Set([1, 2]));
  assert.equal(count, 2);
  assert.equal(first.id, 1);
  assert.deepEqual(changes['chapters/a.tex'], [{ from: 11, to: 17, insert: '22 Set $ [Set 22] Set' }]);
  assert.deepEqual(changes['main.tex'], [{ from: 0, to: 6, insert: '33 Set $ [Set 33] Set' }]);
  assert.throws(() => findProjectMatches({ ...pattern, query: '[' }), SyntaxError);
  const noChange = findProjectMatches({ ...pattern, replacement: '$&' });
  assert.equal(selectedProjectReplacements(noChange.matches, new Set([0, 1, 2])).count, 0);
});

test('project regex advances across Unicode insertions and bounds matches and expansions', () => {
  const insertion = findProjectMatches({ files: { 'main.tex': '😀a' }, query: '(?=.)', regex: true, replacement: '!' });
  assert.deepEqual(insertion.matches.map(({ from, to }) => [from, to]), [[0, 0], [2, 2]]);
  const many = findProjectMatches({ files: { 'main.tex': 'x'.repeat(4000) }, query: 'x', replacement: 'y' });
  assert.equal(many.matches.length, 3000);
  assert.equal(many.capped, true);
  const expanded = findProjectMatches({ files: { 'a.tex': 'x'.repeat(120_000) }, query: 'x+', regex: true, replacement: '$&'.repeat(150) });
  assert.deepEqual(expanded, { matches: [], capped: true });
});

test('project replacement does not split a CRLF at either match boundary', () => {
  const files = { 'main.tex': 'A\r\nB\r\n' };
  const search = (query) => findProjectMatches({ files, query, regex: true, replacement: '!' }).matches;
  const starts = search('^');
  assert.deepEqual(starts.map(({ from }) => from), [0, 3, 6]);
  assert.deepEqual(search('$').map(({ to }) => to), [1, 4, 6]);
  assert.deepEqual(search('\\r|\\n'), []);
  assert.deepEqual(search('\\r\\n').map(({ from, to }) => [from, to]), [[1, 3], [4, 6]]);

  const picked = new Set(starts.map(({ id }) => id));
  const { changes } = selectedProjectReplacements(starts, picked);
  assert.deepEqual(applySourcePatches({ ...files }, changes), { 'main.tex': '!A\r\n!B\r\n!' });
});

test('source batch undo targets one item even when a peer has already removed its insertion', (t) => {
  const doc = new Y.Doc();
  const peer = new Y.Doc();
  t.after(() => { doc.destroy(); peer.destroy(); });
  const path = 'main.tex';
  const base = 'target\r\n';
  const prefix = 'Prior author note.\r\n';
  const insertion = 'New ';
  putProject(doc, { main: path, files: { [path]: base } });
  const text = projectMaps(doc).files.get(path);
  const manager = sourceUndoManager(text);
  applySourceEdit(doc, path, base, [{ from: 0, to: 0, insert: prefix }]);
  const prior = manager.undoStack.at(-1);

  function recordBatch(change) {
    const before = text.toString();
    withSourceUndo(manager, [text], origin => doc.transact(() => applySourceEdit(doc, path, before, [change]), origin), true);
    return manager.undoStack.at(-1);
  }

  const batch = recordBatch({ from: prefix.length, to: prefix.length, insert: insertion });
  assert.notEqual(batch, prior);
  assert.equal(undoSourceBatch(manager, prior), false);
  assert.equal(text.toString(), prefix + insertion + base);
  assert.equal(manager.undoStack.at(-1), batch);

  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  projectMaps(peer).files.get(path).delete(prefix.length, insertion.length);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), peer);
  assert.equal(text.toString(), prefix + base);
  assert.equal(manager.undoStack.at(-1), batch);
  assert.equal(undoSourceBatch(manager, batch), false);
  assert.equal(text.toString(), prefix + base);
  assert.equal(manager.undoStack.at(-1), prior);
  assert.equal(manager.redoStack.length, 0);

  const effective = recordBatch({ from: prefix.length, to: prefix.length + 'target'.length, insert: 'revision' });
  assert.equal(text.toString(), prefix + 'revision\r\n');
  assert.equal(undoSourceBatch(manager, effective), true);
  assert.equal(text.toString(), prefix + base);
  assert.equal(manager.undoStack.at(-1), prior);
  manager.redo();
  assert.equal(text.toString(), prefix + 'revision\r\n');
});

test('locates only the active citation slot with notes, multiline lists and an existing suffix', () => {
  const text = [
    '\\Citep*[see {examples [2] and [3]}][p.~{five]}]{seed, % keep this note',
    '  García coastTAIL  , last}',
  ].join('\n');
  const masks = [];
  const code = literalSource(text, (...range) => masks.push(range));
  const slot = citationSlot(text, code, text.indexOf('TAIL'), masks);
  assert.equal(slot.query, 'García coast');
  assert.equal(slot.commandFrom, 0);
  assert.equal(slot.closed, true);
  assert.equal(text.slice(slot.from, slot.to), 'García coastTAIL  ');
  assert.deepEqual(slot.siblings, ['seed', 'last']);
  assert.equal(text.slice(0, slot.from) + 'harbor2026' + text.slice(slot.to), text.replace('García coastTAIL  ', 'harbor2026'));
  assert.equal(citationSlot(text, code, text.indexOf('keep this') + 4, masks), null);
  assert.equal(citationSlot(text, code, text.indexOf('examples') + 4, masks), null);

  const unfinished = '\\textcite[see]{seed, har';
  const openSlot = citationSlot(unfinished, unfinished, unfinished.length);
  assert.equal(openSlot.query, 'har');
  assert.equal(openSlot.closed, false);
  const empty = '\\cite{first,  , last}';
  const emptyAt = empty.indexOf('  ') + 1;
  assert.deepEqual(citationSlot(empty, empty, emptyAt), {
    from: emptyAt, to: emptyAt + 1, commandFrom: 0, closed: true, join: '', query: '', siblings: ['first', 'last'], signature: empty,
  });
  for (const [suffix, expected] of [['  \n  ', 'harbor2026%\n  '], ['  % keep\n  ', 'harbor2026% keep\n  ']]) {
    const source = '\\parencite{seed,\n  har' + suffix + ', last}';
    const caret = source.indexOf('har') + 3;
    const range = citationSlot(source, literalSource(source), caret);
    assert.equal(source.slice(0, range.from) + 'harbor2026' + range.join + source.slice(range.to),
      source.replace('har' + suffix, expected));
  }
});

test('excludes masked examples and nonliteral citation arguments from completion and preserves citation use offsets', () => {
  const fixtures = [
    '% \\cite{secret|}',
    '\\verb+\\cite{secret|}+',
    '\\verb1\\cite{secret|}1',
    '\\verb_\\cite{secret|}_',
    '\\verb A\\cite{secret|}A',
    '\\verb*|\\cite{secret|}',
    '\\verb|\\cite{secret|}',
    '\\begin{verbatim}\n\\cite{secret|}\n\\end{verbatim}',
    '\\\\cite{secret|}',
    '\\cite{secret|, \\candidate}',
    '\\cite{secret|\nKeep these words in the manuscript.}',
    '\\citetext{some author|}',
  ];
  for (const fixture of fixtures) {
    const text = fixture.replace('|', '');
    const masks = [];
    const code = literalSource(text, (...range) => masks.push(range));
    assert.equal(citationSlot(text, code, fixture.indexOf('|'), masks), null, fixture);
  }
  const source = '\\begin{document}\n\\Footcite[see {table [a]}][p.~{8}]{known,\n  next}\n\\nocite{*}\n\\\\\\verb1\\cite{example}1 \\cite{actual}\n\\end{document}';
  const { references } = manuscriptReferences({ main: 'main.tex', files: { 'main.tex': source } });
  assert.deepEqual(references.map(({ key, line, from, to, inclusion }) => [key, line, source.slice(from, to), inclusion]),
    [['known', 2, 'known', false], ['next', 3, 'next', false], ['*', 4, '*', true], ['actual', 5, 'actual', false]]);
});

test('keeps particles and suffixes visible and searchable across bibliography previews and imports', () => {
  const bib = '@book{survey, author={van der Meer, Anna and de la Cruz, Jr., Luis}, title={Rain}, year={2025}}';
  const encode = source => new TextEncoder().encode(source);
  const [record] = parseBibliographyInput('library.bib', encode(bib)).entries;
  assert.equal(record.details.author, 'Anna van der Meer, Luis de la Cruz Jr.');
  assert.equal(record.prefix + record.key + record.suffix, bib);

  const files = { 'main.tex': 'Draft', 'library.bib': bib };
  const library = createBibliographyReader().forFiles(files);
  const { details } = readBibliography(files);
  for (const query of ['van der Meer', 'de la Cruz Jr.']) {
    const results = citationMatches(library.keys, details, new Set(['library.bib']), query, []);
    assert.deepEqual(results.map(({ name }) => name), ['survey']);
  }
  const source = JSON.stringify([{ id: 'test', type: 'book', title: 'Rain', author: [
    { given: 'Ana', 'dropping-particle': 'de', family: 'Vries' },
    { given: 'Lee', 'non-dropping-particle': 'van', family: 'Meer', suffix: 'III', 'comma-suffix': true },
    { literal: 'Bird and Tree Group' },
  ] }]);
  const [csl] = parseBibliographyInput('export.json', encode(source)).entries;
  assert.equal(csl.details.author, 'Ana de Vries, Lee van Meer, III, Bird and Tree Group');
  const [ris] = parseBibliographyInput('export.ris', encode('TY  - JOUR\nTI  - Rain\nAU  - de la Cruz, Luis, Jr.\nER  -\n')).entries;
  assert.equal(ris.details.author, 'Luis de la Cruz Jr.');
});

test('indexes local publication metadata once per library and suppresses duplicate and shadowed completion keys', () => {
  const files = {
    'main.tex': 'Draft',
    'refs/main.bib': [
      '@article{coast2026, title={沉积物 Coastal Sampler}, author={García, Inés}, journal={Marine Letters}, year={2026}, date={2026-04-09}, doi={10.1200/local}}',
      '@article{repeat, title={First}}',
      '@article{shadow, title={Another}}',
      '@xdata{metadata, ids={shadow}}',
    ].join('\n'),
    'refs/field.bib': '@book{Repeat, title={Second}}\n@book{coast2027, title={Project Notes}}',
  };
  const reader = createBibliographyReader();
  const library = reader.forFiles(files);
  assert.equal(reader.forFiles({ ...files, 'main.tex': 'Draft changed' }), library);
  assert.deepEqual(library.keys.map(({ name }) => name), ['coast2026', 'coast2027']);
  const { details } = readBibliography(files);
  const linked = new Set(['refs/main.bib']);
  for (const text of ['garcia coastal', '沉积物', 'marine letters', '2026-04-09', '10.1200/local']) {
    assert.deepEqual(citationMatches(library.keys, details, linked, text, []).map(({ name }) => name), ['coast2026'], text);
  }
  assert.deepEqual(citationMatches(library.keys, details, linked, 'coast', ['COAST2026']).map(({ name }) => name), ['coast2027']);
  assert.equal(library.matches({ ...files, 'refs/field.bib': 'changed' }), false);
  reader.invalidate({ ...files, 'refs/field.bib': 'changed' });
  assert.equal(library.matches(files), false);
});

test('compares writable DOI matches without treating an incoming key as an existing collision', () => {
  const files = {
    'first.bib': '@article{SameKey, title={Original}, doi={10.1200/match}}',
    'second.bib': '@article{alternate, title={Another}, doi={10.1200/match}}',
    'shadow.bib': '@article{aliasSource, title={Alias}, ids={samekey}, doi={10.1200/another}}',
  };
  const bibliography = [
    { id: 'alternate', title: 'First offer', DOI: '10.1200/match', type: 'article-journal' },
    { id: 'SameKey', title: 'Second offer', DOI: 'https://doi.org/10.1200/MATCH', type: 'article-journal' },
  ];
  const parsed = parseBibliographyInput('lookup.json', new TextEncoder().encode(JSON.stringify(bibliography)));
  const rows = intakeRows(parsed, bibliographyInventory(files));
  for (const row of rows) {
    assert.equal(row.projectMatches.length, 2);
    assert.deepEqual(row.reusable.map(({ key }) => key), ['alternate']);
    assert.equal(row.accepted, false);
  }
});

test('RIS DOI resolver URLs match existing references without saving query strings or fragments', () => {
  const inventory = bibliographyInventory({ 'refs.bib': '@article{kept, title={Study}, doi={10.1234/blue/wave.v2}}' });
  const parse = doi => parseBibliographyInput('study.ris', new TextEncoder().encode([
    'TY  - JOUR', 'ID  - incoming', 'TI  - Study', 'DO  - ' + doi, 'ER  -',
  ].join('\n')));
  for (const url of ['https://doi.org/10.1234/Blue%2FWave.v2?source=library#abstract',
    'http://dx.doi.org/10.1234/Blue/Wave.v2#page=4', 'https://doi.org/10.1234/Blue/Wave.v2?ref=mail']) {
    const [row] = intakeRows(parse(url), inventory);
    assert.equal(row.accepted, false, url);
    assert.deepEqual(row.reusable.map(match => match.key), ['kept']);
    assert.equal(row.details.doi, '10.1234/Blue/Wave.v2');
    assert.ok(row.suffix.includes('doi = {10.1234/Blue/Wave.v2},'));
  }
  // Encoded punctuation belongs to the path. Bare DOI strings are not resolver URLs.
  for (const [source, expected] of [
    ['https://doi.org/10.1234/Blue/Wave.v2%23data?ref=mail', '10.1234/Blue/Wave.v2#data'],
    ['10.1234/Blue/Wave.v2#data', '10.1234/Blue/Wave.v2#data'],
    ['10.1234/Blue%2FWave.v2', '10.1234/Blue%2FWave.v2'],
    ['https://doi.org/10.1234/path%00value', '10.1234/path%00value'],
    ['https://doi.org/10.1234/path%5Csuffix', '10.1234/path%5Csuffix'],
    ['https://doi.org/10.1234/path%7Bname%7D', '10.1234/path%7Bname%7D'],
  ]) {
    const [row] = intakeRows(parse(source), inventory);
    assert.equal(row.accepted, true, source);
    assert.equal(row.details.doi, expected);
    assert.ok(row.suffix.includes('doi = {' + expected + '},'));
  }
});

test('writes chosen literal bibliography fields while preserving native punctuation, aliases and other expressions', () => {
  const source = [
    '@string{vendor = {Estuary Press}}',
    '@article(kept,',
    '  % The key is used in two chapters.',
    '  title = "Original title" % Keep the rationale on this line',
    '  , journaltitle = {Coastal Letters},',
    '  publisher = vendor # { Ltd.},',
    '  doi = {10.1200/match},',
    '  date = {2025-02-01},',
    '  unknown = {Track {v3}},',
    ')',
  ].join('\r\n');
  const project = exchangeFixture({ 'refs/library.bib': source, 'main.tex': '\\documentclass{article}\n' });
  const match = { ...bibtexBlocks(source).find(({ key }) => key === 'kept'), path: 'refs/library.bib' };
  const incoming = { proposed: 'incoming', prefix: '@article{', suffix: ', title = {Revised}, journal = {Different}, publisher = {Replace}, year = {2026}, url = {https://example.org/doi}, doi = {10.1200/match}}' };
  const comparison = bibliographyFieldComparison(project, incoming, match);
  assert.deepEqual(comparison.fields.filter(({ available }) => !available).map(({ name }) => name), ['journal', 'publisher', 'year']);
  const choices = bibliographyFieldGroups(comparison, ['title', 'year', 'url', 'publisher']).map((group) => ({ path: match.path, group }));
  const applied = restorationPlan(project, project, choices);
  assert.equal(applied.files[match.path], source.replace('  title = "Original title"', '  url = {https://example.org/doi},\r\n  title = {Revised}'));
  assert.equal(bibtexBlocks(applied.files[match.path]).find(({ key }) => key === 'kept').type, 'article');
});

test('names scientific scripts explicitly in focused citation controls in both language choices', () => {
  const details = { titleParts: bibliographyTextParts('Tracer counts at 10<sup><i>3</i></sup> in H<sub>2</sub>O'), author: 'Inés García', year: '2026' };
  assert.equal(bibliographyOptionName(details, createTranslator()),
    'Tracer counts at 10 superscript 3 end superscript in H subscript 2 end subscript O · Inés García · 2026');
  assert.equal(bibliographyOptionName(details, createTranslator({ locale: 'zh-CN', inlineChinese: true })),
    'Tracer counts at 10 上标 3 上标结束 in H 下标 2 下标结束 O · Inés García · 2026');
  assert.equal(bibliographyOptionName({ titleParts: bibliographyTextParts('A <i>plain</i> title') }, (_, en) => en), undefined);
});

test('keeps a field with an incoming preamble binding or an unknown native macro in source review', () => {
  const store = { 'library.bib': '@book{stable, title={Original}, doi={10.1200/preamble}}' };
  const project = exchangeFixture({ ...store, 'main.tex': '\\documentclass{article}\n' });
  const native = '@preamble{"\\newcommand{\\StationName}{Sandbar} \\renewcommand{\\textsc}[1]{#1}"}\n' +
    '@book{copy, doi={10.1200/preamble}, title={Survey at \\StationName}, author={Ng, \\textsc{Kai}}, note={H\\textsubscript{2}O}}';
  const parsed = parseBibliographyInput('preamble.bib', new TextEncoder().encode(native));
  const [row] = intakeRows(parsed, bibliographyInventory(store));
  const compare = bibliographyFieldComparison(project, row, row.reusable[0]);
  assert.deepEqual(compare.fields.filter(({ localCommands }) => localCommands).map(({ name }) => name), ['title', 'author']);
  assert.deepEqual(compare.fields.filter(({ available }) => available).map(({ name }) => name), ['note']);
});

test('reviews local RIS and CSL JSON as native bibliography entries with UTF-8 text', () => {
  const ris = '\ufeffTY  - JOUR\r\nTI  - Coastal   -  Study\r\n with a continuation.\r\nAU  - García, Inés\r\nPY  - 2026\r\nDO  - 10.1100/COAST\r\nID  - stable2026\r\nER  -\r\n';
  const parsed = parseBibliographyInput('export.ris', new TextEncoder().encode(ris));
  const [entry] = parsed.entries;
  assert.equal(entry.key, 'stable2026');
  assert.equal(entry.details.title, 'Coastal   -  Study with a continuation.');
  assert.match(entry.suffix, /author = \{García, Inés\}/);
  const csl = JSON.stringify({ id: 'climate', type: 'chapter', title: '海岸 <i>Study</i> & {100%}', author: [
    { literal: '沿海联合实验室' }, { given: 'Inés', family: 'García' },
  ], issued: { 'date-parts': [[2026]] }, 'container-title': 'Field Handbook', publisher: 'Example Press',
  DOI: 'https://doi.org/10.1100/Climate', URL: 'https://example.org/path?q=soil_data%20' });
  const [chapter] = parseBibliographyInput('export.json', new TextEncoder().encode(csl)).entries;
  assert.equal(chapter.prefix, '@incollection{');
  assert.match(chapter.suffix, /title = \{\{海岸 \\emph\{Study\} \\& \\textbraceleft\{\}100\\%\\textbraceright\{\}\}\}/);
  assert.match(chapter.suffix, /author = \{\{沿海联合实验室\} and García, Inés\}/);
  assert.match(chapter.suffix, /booktitle = \{Field Handbook\}/);
  assert.match(chapter.suffix, /doi = \{10\.1100\/Climate\}/);
  assert.match(chapter.suffix, /url = \{https:\/\/example\.org\/path\?q=soil_data%20\}/);
});

test('retains publication date precision in RIS, CSL and reopened citation search', () => {
  const encode = value => new TextEncoder().encode(value);
  const rows = [
    ['legacy', 'Y1  - 2024/02/29/\nY2  - 2025/01/01/'],
    ['annual', 'Y1  - 2024///'],
    ['modern', 'PY  - 2024/02//'],
    ['explicit', 'DA  - 2024/02/29/\nY1  - 2023'],
    ['access', 'Y2  - 2025/05/05/'],
    ['priority', 'PY  - 2023\nY1  - 2024/02/29/'],
  ];
  const ris = rows.map(([id, dates]) => ['TY  - JOUR', 'ID  - ' + id, 'TI  - Tide chart', dates, 'ER  -', ''].join('\n')).join('\n');
  const entries = parseBibliographyInput('tides.ris', encode(ris)).entries;
  const csl = { id: 'daily', type: 'article-journal', title: 'Gauge', issued: { 'date-parts': [[2024, 2, 29]] } };
  entries.push(...parseBibliographyInput('gauge.json', encode(JSON.stringify(csl))).entries);
  const expected = [['2024', '2024-02-29'], ['2024', ''], ['2024', '2024-02'], ['2024', '2024-02-29'],
    ['', ''], ['2023', ''], ['2024', '2024-02-29']];
  assert.deepEqual(entries.map(({ details }) => [details.year, details.date]), expected);
  const files = { 'tides.bib': entries.map(({ prefix, key, suffix }) => prefix + key + suffix).join('\n') };
  const { details } = readBibliography(files);
  const library = createBibliographyReader().forFiles(files);
  const found = citationMatches(library.keys, details, new Set(['tides.bib']), '2024-02-29', []);
  assert.deepEqual(found.map(({ name }) => name).sort(), ['daily', 'explicit', 'legacy']);
  assert.match(entries[0].suffix, /month = feb,/u);
  assert.doesNotMatch(entries[1].suffix, /date =|month =/u);
  assert.doesNotMatch(entries[4].suffix, /year =|date =|month =/u);
});

test('does not shift missing months or emit invalid calendar dates as publication dates', () => {
  const encode = value => new TextEncoder().encode(value);
  for (const date of ['2024//05/', '2024/13/03/', '2023/02/29/', '1900/02/29/']) {
    const ris = 'TY  - JOUR\nTI  - Weather\nDA  - ' + date + '\nER  -\n';
    const [record] = parseBibliographyInput('weather.ris', encode(ris)).entries;
    assert.equal(record.details.year, date.slice(0, 4));
    assert.equal(record.details.date, '', date);
    assert.doesNotMatch(record.suffix, /date =|month =/u);
  }
  for (const parts of [[[2024, 4, 31]], [[2024, 0, 2]], [[2024, 2, 1], [2024, 3, 1]], [[2024, '1}']]]) {
    const csl = { id: 'weather', type: 'book', title: 'Weather', issued: { 'date-parts': parts } };
    const [record] = parseBibliographyInput('weather.json', encode(JSON.stringify(csl))).entries;
    assert.doesNotMatch(record.suffix, /date =|month =/u);
    assert.match(record.suffix, /year = \{2024\}/u);
  }
});

test('protects commas and standalone and in individual CSL and RIS names when generating BibTeX', () => {
  const encode = value => new TextEncoder().encode(value);
  const row = { type: 'book', id: 'coast', title: '海岸の測定', author: [
    { family: 'O’Connor', given: 'Ana and Bea' }, { family: 'Dupont', given: 'Marie, Louise' },
    { family: 'Sánchez', suffix: 'Jr., MD', given: 'Alex' }, { family: 'Andersen', given: 'André' },
  ], editor: [{ family: 'Studio, East', given: 'Lin' }, { family: 'Research AND Development', given: '東京' }] };
  const [book] = parseBibliographyInput('names.json', encode(JSON.stringify(row))).entries;
  assert.ok(book.suffix.includes('author = {O’Connor, {Ana and Bea} and Dupont, {Marie, Louise} and Sánchez, {Jr., MD}, Alex and Andersen, André},'));
  assert.ok(book.suffix.includes('editor = {{Studio, East}, Lin and {Research AND Development}, 東京},'));
  const source = book.prefix + book.key + book.suffix;
  const details = readBibliography({ 'names.bib': source }).details.get('names.bib').get('coast');
  assert.equal(details.author, book.details.author);
  assert.equal(details.title, row.title);
  const ris = 'TY  - BOOK\nAU  - Field and Water, José\nAU  - 王, 明\nTI  - Survey\nER  -\n';
  const [survey] = parseBibliographyInput('survey.ris', encode(ris)).entries;
  assert.ok(survey.suffix.includes('author = {{Field and Water}, José and 王, 明},'));
});

test('keeps CSL name particles separate from braced family and given names in BibTeX', () => {
  const row = { type: 'book', id: 'compound', title: 'Shoreline survey', author: [
    { family: 'López and Smith', 'non-dropping-particle': 'de', given: 'María' },
    { family: 'Rao', given: 'Maya' },
  ], editor: [
    { family: 'Cruz, East', 'non-dropping-particle': 'de la', given: 'João', suffix: 'III' },
    { family: 'Silva', given: 'Ana and Bea', 'dropping-particle': 'da' },
  ] };
  const [book] = parseBibliographyInput('names.json', new TextEncoder().encode(JSON.stringify(row))).entries;
  assert.ok(book.suffix.includes('author = {de {López and Smith}, María and Rao, Maya},'));
  assert.ok(book.suffix.includes('editor = {de la {Cruz, East}, III, João and Silva, {Ana and Bea} da},'));
  const source = book.prefix + book.key + book.suffix;
  const [reopened] = parseBibliographyInput('names.bib', new TextEncoder().encode(source)).entries;
  assert.equal(reopened.details.author, book.details.author);
  assert.equal(reopened.suffix, book.suffix);
});

test('keeps suffixes with family-only names without a trailing BibTeX comma or an empty initial', () => {
  const row = { type: 'book', id: 'names', title: 'Family records', author: [
    { family: 'Nguyễn', suffix: 'Jr.', 'comma-suffix': true }, { family: 'Cruz', 'non-dropping-particle': 'de la', suffix: 'III' },
    { family: 'Álvarez', given: 'Ana', suffix: 'III' }, { literal: 'Arts and Sciences, West' },
  ] };
  const [book] = parseBibliographyInput('names.json', new TextEncoder().encode(JSON.stringify(row))).entries;
  assert.ok(book.suffix.includes('author = {{Nguyễn, Jr.} and {de la Cruz III} and Álvarez, III, Ana and {Arts and Sciences, West}},'));
  const source = book.prefix + book.key + book.suffix;
  assert.equal(readBibliography({ 'names.bib': source }).details.get('names.bib').get('names').author, book.details.author);
  const ris = 'TY  - BOOK\nAU  - Li,, Jr.\nTI  - Notes\nER  -\n';
  const [notes] = parseBibliographyInput('notes.ris', new TextEncoder().encode(ris)).entries;
  assert.ok(notes.suffix.includes('author = {{Li Jr.}},'));
});

test('RIS chapter imports retain the parent book and repeated editors under alternate tags', () => {
  const chapter = ['TY  - CHAP', 'ID  - river', 'TI  - Rainfall measurement', 'AU  - Smith, Alice',
    'BT  - River studies', 'ED  - Green, Ana', 'ED  - García, Eva', 'ER  -'].join('\n');
  const parse = (text) => parseBibliographyInput('chapter.ris', new TextEncoder().encode(text)).entries[0];
  const modern = chapter.replace('BT  -', 'T2  -').replaceAll('ED  -', 'A2  -');
  for (const type of ['CHAP', 'ECHAP']) for (const tag of ['TI', 'T1']) {
    const entry = parse(chapter.replace('CHAP', type).replace('TI  -', tag + '  -'));
    assert.equal(entry.details.title, 'Rainfall measurement');
    assert.equal(entry.details.journal, 'River studies');
    assert.match(entry.suffix, /editor = \{Green, Ana and García, Eva\}/u);
    assert.match(entry.suffix, /booktitle = \{River studies\}/u);
    const library = readBibliography({ 'refs.bib': entry.prefix + entry.key + entry.suffix });
    assert.equal(library.details.get('refs.bib').get('river').journal, 'River studies');
  }
  for (const tag of ['T2', 'JF', 'JO', 'J1']) {
    const mixed = modern.replace('T2  -', tag + '  -').replace('ER  -', 'BT  - Other book\nED  - Other, Jan\nER  -');
    assert.equal(parse(mixed).suffix, parse(modern).suffix);
  }
  for (const type of ['CHAP', 'BOOK']) {
    const entry = parse(chapter.replace('CHAP', type).replace('TI  - Rainfall measurement\n', ''));
    assert.equal(entry.details.title, 'River studies');
    assert.doesNotMatch(entry.suffix, /booktitle =/u);
  }
});

test('reviews conflicting book series numbering manually and still allows journal issues', () => {
  function compare(type, existing, incoming) {
    const source = '@' + type + '{saved, title = {River}, ' + existing + '}';
    const match = { ...bibtexBlocks(source)[0], path: 'refs.bib' };
    return bibliographyFieldComparison({ files: { 'refs.bib': source } },
      { prefix: '@' + type + '{', proposed: 'new', suffix: ', ' + incoming + '}' }, match).fields;
  }
  for (const kind of ['book', 'inbook', 'incollection', 'inproceedings', 'conference', 'proceedings']) {
    const additions = compare(kind, 'volume = {3}', 'number = {8}, series = {Coast}, chapter = {7}');
    assert.deepEqual(additions.filter(field => field.available).map(field => field.name), ['chapter', 'series']);
    assert.equal(compare(kind, 'number = {2}', 'volume = {8}')[0].available, false);
  }
  assert.deepEqual(compare('book', 'year = {2025}', 'volume = {3}, number = {8}').filter(field => field.available)
    .map(field => field.name), ['volume']);
  assert.equal(compare('article', 'volume = {3}', 'number = {8}')[0].available, true);
  assert.equal(compare('book', 'volume = {3}', 'volume = {4}')[0].available, true);
});

test('retains chapter locators and distinguishes a series number from a volume', () => {
  const parse = (type, ...fields) => parseBibliographyInput('book.ris', new TextEncoder().encode(
    ['TY  - ' + type, 'ID  - tide', 'TI  - Dunes', 'T2  - Atlas', 'T3  - Tide & Wind', ...fields, 'ER  -'].join('\n'))).entries[0];
  for (const [type, tag] of [['CHAP', 'SE'], ['ECHAP', 'M1']]) {
    const entry = parse(type, tag + '  - 7', tag + '  - 7', 'VL  - 3', 'SV  - 4');
    assert.match(entry.suffix, /booktitle = \{Atlas\}/u);
    assert.match(entry.suffix, /series = \{Tide \\& Wind\}/u);
    assert.match(entry.suffix, /chapter = \{7\}/u);
    assert.match(entry.suffix, /volume = \{3\}/u);
    assert.doesNotMatch(entry.suffix, /number =/u);
  }
  const numbered = parse('CHAP', 'SE  - 7', 'SV  - 4');
  assert.match(numbered.suffix, /number = \{4\}/u);
  assert.doesNotMatch(parse('JOUR', 'SE  - 7', 'M1  - 4').suffix, /chapter =|series =/u);
  const [zero, orphan] = parseBibliographyInput('series.json', new TextEncoder().encode(JSON.stringify([
    { type: 'chapter', title: 'Preface', 'chapter-number': 0, 'collection-title': 'Tide Notes', 'collection-number': 4, number: 2 },
    { type: 'book', title: 'Wind', 'collection-number': 4 },
  ]))).entries;
  assert.match(zero.suffix, /chapter = \{0\}/u);
  assert.match(zero.suffix, /number = \{2\}/u);
  assert.doesNotMatch(orphan.suffix, /number =/u);
  const source = '@incollection{tide, title={{Dunes}}, booktitle={Atlas}}';
  const match = { ...bibtexBlocks(source)[0], path: 'refs.bib' };
  const comparison = bibliographyFieldComparison({ files: { 'refs.bib': source } }, { ...numbered, proposed: 'new' }, match);
  assert.deepEqual(comparison.fields.filter(row => row.available).map(row => row.name).sort(), ['chapter', 'number', 'series']);
});

test('RIS books retain repeated ED credits without replacing an existing editor list', () => {
  const parse = (type, ...fields) => parseBibliographyInput('tides.ris', new TextEncoder().encode(
    ['TY  - ' + type, 'ID  - tide', 'TI  - Tidal Ranges', ...fields, 'ER  -'].join('\n'))).entries[0];
  const editors = ['ED  - Shore, Anna', 'ED  - García, Eva'];
  for (const [type, tag] of [['BOOK', 'A3'], ['EBOOK', 'A2'], ['EDBOOK', 'AU']]) {
    const entry = parse(type, ...editors);
    assert.equal(entry.prefix, '@book{');
    assert.match(entry.suffix, /editor = \{Shore, Anna and García, Eva\}/u, type);
    assert.doesNotMatch(entry.suffix, /author =/u, type);
    const explicit = tag + '  - Green, Ana';
    assert.equal(parse(type, explicit, ...editors).suffix, parse(type, explicit).suffix, type);
  }
  const authored = parse('BOOK', 'AU  - Lee, Chris', ...editors);
  assert.match(authored.suffix, /author = \{Lee, Chris\}/u);
  assert.match(authored.suffix, /editor = \{Shore, Anna and García, Eva\}/u);
  assert.doesNotMatch(parse('JOUR', ...editors).suffix, /editor =/u);
});

test('RIS conference papers retain proceedings and editors in the saved bibliography', () => {
  const paper = ['TY  - CPAPER', 'ID  - coast2024', 'TI  - Measuring coastal rainfall', 'AU  - White, Maya',
    'BT  - Coastal water symposium', 'ED  - Shore, Anna', 'ED  - Hart, Leo', 'PY  - 2024', 'ER  -'].join('\n');
  const parse = source => parseBibliographyInput('coast.ris', new TextEncoder().encode(source)).entries[0];
  for (const type of ['CPAPER', 'CONF']) {
    const source = paper.replace('CPAPER', type);
    const modern = source.replace('BT  -', 'T2  -').replaceAll('ED  -', 'A2  -');
    for (const input of [source, modern, source.replace('TI  -', 'T1  -')]) {
      const entry = parse(input);
      assert.equal(entry.prefix, '@inproceedings{');
      assert.equal(entry.details.title, 'Measuring coastal rainfall');
      assert.equal(entry.details.journal, 'Coastal water symposium');
      assert.ok(entry.suffix.includes('editor = {Shore, Anna and Hart, Leo}'));
      const library = readBibliography({ 'coast.bib': entry.prefix + entry.key + entry.suffix });
      assert.equal(library.details.get('coast.bib').get('coast2024').journal, entry.details.journal);
    }
    const mixed = modern.replace('ER  -', 'ED  - Other, Jo\nBT  - Symposium proceedings\nER  -');
    const selected = parse(mixed);
    assert.equal(selected.details.journal, 'Symposium proceedings');
    assert.ok(selected.suffix.includes('editor = {Shore, Anna and Hart, Leo}'));
    assert.doesNotMatch(selected.suffix, /Other, Jo/u);
    if (type === 'CONF') {
      const explicit = mixed.replace('ER  -', 'C3  - Published proceedings\nER  -');
      assert.equal(parse(explicit).details.journal, 'Published proceedings');
    }
    const volume = parse(source.replace('TI  - Measuring coastal rainfall\n', ''));
    assert.equal(volume.details.title, 'Coastal water symposium');
    assert.doesNotMatch(volume.suffix, /booktitle =/u);
  }
});

test('repeating the same RIS scalar fields cannot erase the saved citation', () => {
  const parse = lines => parseBibliographyInput('river.ris', new TextEncoder().encode(
    ['TY  - JOUR', ...lines, 'ER  -'].join('\n'))).entries[0];
  const fields = [
    'ID  - study', 'TI  - Coast', 'JO  - River studies', 'VL  - 51', 'IS  - 7',
    'SP  - 84', 'EP  - 95', 'PY  - 2026/03/15', 'DO  - 10.1234/Study',
  ];
  const original = parse(fields);
  assert.equal(original.details.title, 'Coast');
  assert.match(original.suffix, /journal = \{River studies\}/u);
  assert.match(original.suffix, /volume = \{51\},\s+number = \{7\}/u);
  for (const line of fields) assert.deepEqual(parse([...fields, line]), original, line);
  assert.deepEqual(parse(fields.flatMap(line => [line, line])), original);
  assert.deepEqual(parse([...fields, 'DO  - https://doi.org/10.1234/%73tudy?source=export']), original);
  assert.deepEqual(parse(['TI  - Coast', 'TI  - ']), parse(['TI  - Coast']));
  for (const line of ['TI  - Tide', 'ID  - another', 'DO  - 10.1234/Other']) {
    assert.throws(() => parse([...fields, line]), /RIS line 12: .*conflicting/i);
  }
  const repeated = parse([...fields, 'AU  - Wu, Qi', 'AU  - Wu, Qi', 'N1  - A', 'N1  - A']);
  assert.match(repeated.suffix, /author = \{Wu, Qi and Wu, Qi\}/u);
  assert.match(repeated.suffix, /note = \{A; A\}/u);
});

test('RIS serial numbers retain their own ISBN and ISSN fields in books, proceedings and journals', () => {
  const parse = (type, serials) => parseBibliographyInput('study.ris', new TextEncoder().encode(
    ['TY  - ' + type, 'TI  - Coast', ...serials.map(number => 'SN  - ' + number), 'ER  -'].join('\n'))).entries[0].suffix;
  for (const type of ['CPAPER', 'CONF', 'CHAP', 'BOOK', 'JOUR']) {
    const fields = parse(type, ['2049-3630', '978-0-306-40615-7', '2434-561X', '0-8044-2957-X']);
    assert.ok(fields.includes('isbn = {978-0-306-40615-7; 0-8044-2957-X}'), type);
    assert.ok(fields.includes('issn = {2049-3630; 2434-561X}'), type);
  }
  // Keep uncertain values in the field supplied by the original converter.
  assert.ok(parse('JOUR', ['978-0-306-40615-8', 'Archived']).includes('issn = {978-0-306-40615-8; Archived}'));
  assert.ok(parse('BOOK', ['2049-3631', '2049-3630']).includes('isbn = {2049-3631}'));
  assert.doesNotMatch(parse('RPRT', ['2049-3630']), /issn|isbn/);
});

test('keeps repeated RIS notes and distinct safe URLs without treating URL text as markup', () => {
  const ris = [
    'TY  - JOUR', 'TI  - Sample', 'ID  - sample',
    'N1  - Reviewed 75%', 'N1  - <i>Draft</i> & corrections',
    'UR  - file:///private', 'UR  - https://example.org/main', 'UR  - https://example.org/main',
    'UR  - https://example.org/data_set?q=a&part=2#results', 'UR  - javascript:alert(1)',
    'AB  - First part', 'AB  - Second part', 'SN  - 0048-9697', 'SN  - 0005-4567', 'ER  -',
  ].join('\n');
  const [entry] = parseBibliographyInput('study.ris', new TextEncoder().encode(ris)).entries;
  assert.ok(entry.suffix.includes('url = {https://example.org/main},'));
  assert.ok(entry.suffix.includes('note = {Reviewed 75\\%; \\emph{Draft} \\& corrections; https://example.org/data\\_set?q=a\\&part=2\\#results},'));
  assert.doesNotMatch(entry.suffix, /file:|javascript:/);
  assert.ok(entry.suffix.includes('abstract = {First part; Second part},'));
  assert.ok(entry.suffix.includes('issn = {0048-9697; 0005-4567},'));
});

test('keeps CSL and RIS thesis degrees and scientific typography through generated BibTeX', () => {
  const encode = (source) => new TextEncoder().encode(source);
  const title = 'Tracer counts at 10<sup>3</sup> grains, H<sub>2</sub>O &amp; pH &lt; 7';
  const [masters, doctoral, unknown] = parseBibliographyInput('theses.json', encode(JSON.stringify([
    { id: 'masters', type: 'thesis', title, genre: "Master's thesis", publisher: 'Estuary Institute' },
    { id: 'doctoral', type: 'thesis', title: 'Water levels', genre: 'Ph.D. dissertation', publisher: 'Estuary Institute' },
    { id: 'unknown', type: 'thesis', title: 'Water samples', genre: 'Dissertation', publisher: 'Estuary Institute' },
  ]))).entries;
  assert.equal(masters.prefix, '@mastersthesis{');
  assert.match(masters.suffix, /title = \{\{Tracer counts at 10\\textsuperscript\{3\} grains, H\\textsubscript\{2\}O \\& pH \\textless\{\} 7\}\}/);
  assert.match(masters.suffix, /school = \{Estuary Institute\}/);
  assert.match(masters.suffix, /type = \{Master's thesis\}/);
  assert.equal(doctoral.prefix, '@phdthesis{');
  assert.equal(unknown.prefix, '@misc{');
  assert.match(unknown.suffix, /howpublished = \{Dissertation, Estuary Institute\}/);
  const details = readBibliography({ 'theses.bib': masters.prefix + masters.key + masters.suffix }).details.get('theses.bib').get('masters');
  assert.equal(details.title, 'Tracer counts at 10^3 grains, H_2O & pH < 7');
  assert.deepEqual(details.titleParts.filter((part) => typeof part === 'object').map(({ style, children }) => [style, children]), [['sup', ['3']], ['sub', ['2']]]);
  const ris = 'TY  - THES\nTI  - River Measurements\nAU  - Zhao, Wen\nM3  - Master of Science thesis\nPB  - Estuary Institute\nER  -\n';
  assert.equal(parseBibliographyInput('degree.ris', encode(ris)).entries[0].prefix, '@mastersthesis{');
});

test('rejects malformed reference files with specific locations and keeps valid inline BibTeX line positions', () => {
  const encode = (source) => new TextEncoder().encode(source);
  assert.throws(() => parseBibliographyInput('wrong.json', encode('{"title":"A setting"}')), /CSL JSON item 1/);
  assert.throws(() => parseBibliographyInput('truncated.ris', encode('TY  - JOUR\nTI  - Missing marker\n')), /RIS line \d+: The final record has no ER/);
  assert.throws(() => parseBibliographyInput('broken.bib', encode('@misc{x, title = {Missing delimiter}')), /BibTeX line 1/);
  assert.throws(() => parseBibliographyInput('wrong.pdf', encode('%PDF-1.7')), /Choose a BibTeX/);
  assert.throws(() => parseBibliographyInput('too-large.ris', new Uint8Array(2 * 1024 * 1024 + 1)), /exceeds 2 MiB/);
  const source = '% @misc{fake, title={Hidden}}\n@comment{Nested @misc{hidden,title={Hide}}}\n@misc(% multiline\n real, title={Real field, with braces {nested}})\n';
  assert.deepEqual(referenceDefinitions({ 'papers.bib': source }), [{ kind: 'cite', name: 'real', path: 'papers.bib', line: 3 }]);
});

test('keeps existing keys and DOI identities while assigning deterministic proposals to chosen records', () => {
  const parsed = parseBibliographyInput('library.json', new TextEncoder().encode(JSON.stringify([
    { id: 'stable', type: 'book', title: 'Previously stored', DOI: 'https://dx.doi.org/10.1200/Repeat' },
    { id: 'STABLE', type: 'book', title: 'Field Handbook', author: [{ family: 'Rao' }], issued: { 'date-parts': [[2025]] } },
    { id: 'Rao2025Field', type: 'book', title: 'Another title', DOI: '10.1200/new' },
    { id: 'other', type: 'book', title: 'A repeated incoming item', DOI: 'doi: 10.1200/NEW' },
  ])));
  const inventory = bibliographyInventory({ 'seed.bib': '@book{stable, title={Original entry}, doi={10.1200/repeat}}' });
  const rows = intakeRows(parsed, inventory);
  assert.equal(rows[0].accepted, false);
  assert.equal(rows[0].doiMatch.path, 'seed.bib');
  assert.equal(rows[1].proposed, 'Rao2025Field-2');
  assert.equal(rows[2].proposed, 'Rao2025Field');
  assert.equal(rows[3].accepted, false);
  assert.deepEqual(intakeSelection(rows, inventory, {}).selected.map(({ outputKey }) => outputKey), ['Rao2025Field-2', 'Rao2025Field']);
  const keep = intakeSelection(rows, inventory, { 0: { accepted: true, key: 'stable' }, 3: { accepted: true, key: 'valid-copy' } });
  assert.deepEqual(keep.issues.get(0), { type: 'collision', key: 'stable' });
  assert.equal(keep.selected.at(-1).outputKey, 'valid-copy');
});

test('preserves native directive and field expressions while protecting literal linked entries', () => {
  const definitions = '@string{port = {Port Press}}\n@preamble{"~"}';
  const parent = '@book(parent, title={Field Handbook}, publisher=port, custom={nested {format}})';
  const child = '@incollection{child, title=port # " Study", crossref={parent}, ids={studyAlias}, extra={\\textit{Keep}}}';
  const parsed = parseBibliographyInput('native.bib', new TextEncoder().encode([definitions, child, parent].join('\n')));
  const project = { main: 'doc/main.tex', files: { 'doc/main.tex': '\\documentclass{article}\n' } };
  const inventory = bibliographyInventory({});
  const rows = intakeRows(parsed, inventory);
  assert.equal(rows[0].details.title, 'Port Press Study');
  assert.equal(intakeSelection(rows, inventory, { 1: { accepted: false } }).issues.get(0).type, 'dependency');
  assert.equal(intakeSelection(rows, inventory, { 1: { key: 'renamed' } }).issues.get(0).type, 'dependency');
  const { selected, issues } = intakeSelection(rows, inventory, { 0: { key: 'study' } });
  assert.equal(issues.size, 0);
  const applied = bibliographyImportChange({ parsed, project, path: 'doc/native.bib', append: false, selected });
  assert.equal(applied.addition, definitions.replace('\n', '\n\n') + '\n\n' + child.replace('{child,', '{study,') + '\n\n' + parent + '\n');
  const withAlias = bibliographyInventory({ 'old.bib': '@misc{old, title={Old}, ids={studyAlias}}' });
  assert.deepEqual(intakeSelection(rows, withAlias, {}).issues.get(0), { type: 'alias', key: 'studyAlias' });
});

test('proposes a new bibliography path and guards append against a damaged or conflicting destination', () => {
  const project = { main: 'paper/main.tex', files: {
    'paper/main.tex': '', 'paper/Study.bib': '@misc{bad, title={Broken', 'paper/library': '',
    'paper/study-2.bib/leaf.tex': '',
  } };
  const inventory = bibliographyInventory({ 'paper/Study.bib': project.files['paper/Study.bib'] });
  assert.equal(intakePath('study.ris', project), 'paper/study-3.bib');
  assert.equal(intakeDestination(project, inventory, 'paper/Study.bib', true), 'damaged');
  assert.equal(intakeDestination(project, inventory, 'paper/Study.bib', false), 'exists');
  assert.equal(intakeDestination(project, inventory, 'paper/library/records.bib', false), 'exists');
  assert.equal(intakeDestination(project, inventory, 'paper/../new.bib', false), 'path');
  assert.equal(intakeDestination(project, inventory, 'paper/available.bib', false), '');
});


test('builds a trial for only the selected cloud proposal patches without editing the saved document', () => {
  const path = 'main.tex';
  const original = 'Use the first value.\r\nUse the second value 🧪.\r\n';
  const doc = new Y.Doc();
  try {
    putProject(doc, { main: path, files: { [path]: original, 'appendix.tex': 'Independent text.' } });
    const saved = snapshot(doc);
    const bytes = Y.encodeStateAsUpdate(doc);
    const change = (id, before, after) => {
      const from = original.indexOf(before);
      return { id, path, from, to: from + before.length, before, after };
    };
    const changes = [change(1, 'first', 'first draft'), change(2, 'second', 'median')];
    const trial = cloudProposalTrialPlan(saved, changes, [2]);
    assert.deepEqual(trial.chosen.map(({ row }) => row.id), ['2']);
    assert.equal(trial.draft.files[path], original.replace('second', 'median'));
    assert.equal(trial.draft.files['appendix.tex'], saved.files['appendix.tex']);
    assert.equal(saved.files[path], original);
    assert.deepEqual(Y.encodeStateAsUpdate(doc), bytes);
    for (const ids of [[], [3], [1, 1]]) assert.equal(cloudProposalTrialPlan(saved, changes, ids), null);
    assert.equal(cloudProposalTrialPlan(saved, [changes[0], changes[0]], [1]), null);
    assert.equal(cloudProposalTrialPlan(saved, [{ ...changes[0], before: 'stale' }], [1]), null);
    assert.equal(cloudProposalTrialPlan(saved, [change(1, '🧪'[1], 'test')], [1]), null);
    assert.throws(() => cloudProposalTrialPlan(saved, [changes[0], change(2, 'first value', 'a result')], [1, 2]), /selected source change/u);
  } finally { doc.destroy(); }
});

test('trial planning preserves exact saved bytes for cloud changes at CRLF boundaries', () => {
  const path = 'main.tex';
  const original = 'Leading line.\r\nAlpha measure.\r\nKept 🧪.\r\n';
  const appendix = 'Independent text.\r\n';
  const saved = { main: path, files: { [path]: original, 'appendix.tex': appendix } };
  const change = (id, before, after) => {
    const from = original.indexOf(before);
    return { id, path, from, to: from + before.length, before, after };
  };
  const changes = [change(1, '\nAlpha', '\nRiver'), change(2, 'measure.\r', 'reading.\r')];

  assert.equal(original[changes[0].from - 1], '\r');
  assert.equal(original[changes[1].to], '\n');
  const trial = cloudProposalTrialPlan(saved, changes, [1, 2]);
  assert.deepEqual(Buffer.from(trial?.draft.files[path] ?? ''), Buffer.from('Leading line.\r\nRiver reading.\r\nKept 🧪.\r\n'));
  assert.deepEqual(trial.draft.files['appendix.tex'], appendix);
  assert.deepEqual(saved.files, { [path]: original, 'appendix.tex': appendix });
  assert.equal(cloudProposalTrialPlan(saved, [change(1, '🧪'[0], 'x')], [1]), null);
  assert.equal(cloudProposalTrialPlan(saved, [change(1, '\nAlpha', '🧪'[1])], [1]), null);
});

test('locates accepted review groups using the current and selected result line coordinates', () => {
  const path = 'main.tex';
  const original = 'First draft.\r\n\r\nStable separator.\r\n\r\nLast draft.\r\n';
  const revised = 'First approved.\r\nExtra source line.\r\n\r\nStable separator.\r\n\r\n\\clearpage\r\nLast approved.\r\n';
  const base = exchangeFixture({ [path]: original });
  const returned = exchangeFixture({ [path]: revised, 'archive/data.bin': new Uint8Array([1, 2]) });
  const proposal = buildReviewProposal(base, returned, base, []);
  const selected = new Map(proposal.rows.map(({ id }) => [id, { mode: 'accept' }]));
  const plan = reviewProposalPlan(base, returned, proposal, selected);
  const map = (rows) => ({ map: { lines: new Map([[path, new Map(rows.map(([line, page]) => [
    line, [{ left: 34, right: 75, top: 80 + line, bottom: 92 + line, kind: 'x', page }],
  ]))]]) } });
  const current = map([[1, 1], [4, 9], [5, 1]]);
  const trial = map([[1, 1], [5, 8], [6, 1], [7, 2]]);
  const positions = reviewTrialLocations(plan, current, trial);
  const [first, last] = positions.filter(({ row }) => row.kind === 'text');
  assert.equal(first.current.pages[0].page, 1);
  assert.equal(last.current.first, 5);
  assert.deepEqual(last.current.pages.map(({ page }) => page), [1]);
  assert.equal(last.trial.last, 7);
  assert.deepEqual(last.trial.pages.map(({ page }) => page), [2]);
  const asset = positions.find(({ row }) => row.kind === 'file');
  assert.equal(asset.current, null);
  assert.equal(asset.trial, null);
  const partial = reviewProposalPlan(base, returned, proposal, new Map([[last.row.id, { mode: 'accept' }]]));
  assert.equal(reviewTrialLocations(partial, current, trial)[0].trial.last, 6);
  selected.set(first.row.id, { mode: 'manual', text: 'Manually accepted replacement.\r\n' });
  const manuallyMerged = reviewProposalPlan(base, returned, proposal, selected);
  const manualPositions = reviewTrialLocations(manuallyMerged, current, map([[1, 1], [5, 1], [6, 2]]));
  const manualLast = manualPositions.find(({ row }) => row.id === last.row.id);
  assert.equal(manualLast.trial.last, 6);
  assert.deepEqual(manualLast.trial.pages.map(({ page }) => page), [2]);

  const inline = { ...returned, files: { ...returned.files, [path]: revised.replace('\\clearpage\r\n', '\\clearpage ') } };
  const inlineProposal = buildReviewProposal(base, inline, base, []);
  const inlinePlan = reviewProposalPlan(base, inline, inlineProposal,
    new Map(inlineProposal.rows.map(({ id }) => [id, { mode: 'accept' }])));
  const inlineMap = map([[1, 1], [4, 1], [6, 2]]);
  const sameLine = inlineMap.map.lines.get(path).get(6);
  sameLine.unshift({ left: 100, right: 106, top: 700, bottom: 711, kind: 'x', page: 1 });
  const inlineLast = reviewTrialLocations(inlinePlan, current, inlineMap).filter(({ row }) => row.kind === 'text').at(-1);
  assert.deepEqual(inlineLast.trial.pages.map(({ page }) => page), [2]);
});

test('XeLaTeX resolves a unique canonically equivalent spelling without changing project files', () => {
  const main = 'manuscript/main.tex';
  const name = 'chapters/Étude du marché.tex';
  const stored = 'manuscript/' + name.normalize('NFD');
  const image = new Uint8Array([7, 5, 9]);
  const files = { [main]: 'Start.', [stored]: 'Part one.\n\\Undefined', 'media/グラフ.png': image };
  const project = { main, files, engine: 'xelatex' };
  const working = compilerInputs(project);
  const photo = '../media/グラフ.png'.normalize('NFD');
  assert.equal(supplyMissingCompilerPaths(working, ['unrelated.tex', 'main.tex']), false);
  assert.equal(supplyMissingCompilerPaths(working, [name, photo]), true);
  assert.equal(working.files[name], files[stored]);
  assert.equal(working.files[photo], image);
  const mixed = name.replace('é', 'e\u0301');
  assert.equal(supplyMissingCompilerPaths(working, [mixed]), true);
  assert.equal(working.files[mixed], files[stored]);
  assert.equal(supplyMissingCompilerPaths(working, [name, photo]), false);
  assert.deepEqual(Object.keys(files), [main, stored, 'media/グラフ.png']);
  const raw = ['SyncTeX Version:1', 'Input:1:/glyphtex-vfs/' + name, 'Unit:1', 'Magnification:1000',
    '{1', 'h1,2,3:6578176,13156352:6578176,657817,0', '}', 'Postamble:'].join('\n');
  assert.equal(parseSyncTeX(raw, files, main).lines.get(stored).get(2)[0].column, 3);
  const [issue] = diagnostics({ success: false, error: name + ':2: Undefined control sequence.' }, project);
  assert.equal(issue.path, stored);
  assert.equal(issue.line, 2);
});

test('BusyTeX only mounts requested Unicode aliases inside the project and maps them back to the stored files', () => {
  const main = 'paper/main.tex';
  const name = 'chapters/Étude du marché.tex';
  const stored = 'paper/' + name.normalize('NFD');
  const image = new Uint8Array([7, 5, 9]);
  const files = { [main]: 'Start.', [stored]: 'First.\n\\Unknown', 'media/グラフ.png': image };
  const working = { files: { [stored]: files[stored], 'media/グラフ.png': image }, originalPaths: [stored, 'media/グラフ.png'] };
  const log = "./main.tex:2: LaTeX Error: File `" + name + "' not found.";
  assert.equal(supplyBusytexPaths(working, main, { log }), true);
  assert.equal(working.files['paper/' + name], files[stored]);
  assert.equal(supplyBusytexPaths(working, main, { log }), false);
  const photo = 'media/グラフ.png'.normalize('NFD');
  for (const path of ['/' + photo, '../../' + photo, '../other/' + photo]) {
    assert.equal(supplyBusytexPaths(working, main, { log: "File `" + path + "' not found." }), false);
  }
  assert.equal(supplyBusytexPaths(working, main, { error: "I can't find file `../" + photo + "'." }), true);
  assert.equal(working.files[photo], image);
  assert.deepEqual(Object.keys(files), [main, stored, 'media/グラフ.png']);
  for (const engine of ['pdflatex', 'lualatex']) {
    for (const prefix of ['./', '/paper/']) {
      const path = prefix + name;
      const raw = ['SyncTeX Version:1', 'Input:1:' + path, 'Unit:1', 'Magnification:1000',
        '{1', 'h1,2,3:6578176,13156352:6578176,657817,0', '}', 'Postamble:'].join('\n');
      assert.equal(parseSyncTeX(raw, files, main).lines.get(stored).get(2)[0].column, 3);
      const [issue] = diagnostics({ success: false, log: path + ':2: Undefined control sequence.' }, { main, files, engine });
      assert.equal(issue.path, stored);
      assert.equal(issue.line, 2);
    }
  }
});

test('XeLaTeX never substitutes another exact name or guesses between equivalent paths', () => {
  const paths = ['é/ä.tex', 'é/ä.tex'.normalize('NFD')];
  const files = { [paths[0]]: 'First', [paths[1]]: 'Second' };
  const mixed = 'é/a\u0308.tex';
  for (const name of paths) assert.equal(compilerSourcePath(name, paths), name);
  assert.equal(compilerSourcePath(mixed, paths), undefined);
  const working = compilerInputs({ main: 'main.tex', files });
  assert.equal(supplyMissingCompilerPaths(working, [...paths, mixed, 'É/ä.tex', '../é/ä.tex']), false);
  assert.deepEqual(Object.values(files), ['First', 'Second']);
});

test('maps temporary working paths and first-line SyncTeX columns back to original project sources', () => {
  const binary = new Uint8Array([3, 8, 21]);
  const project = { main: 'paper/main.tex', files: { 'paper/main.tex': 'Start $x$ here.', 'paper/parts/notes.tex': 'Notes.', 'media/plot.pdf': binary } };
  const working = compilerInputs(project);
  assert.equal(working.main, 'main.tex');
  assert.equal(working.directory, 'paper/');
  assert.equal(working.files['../media/plot.pdf'], binary);
  assert.equal(working.files['parts/notes.tex'], 'Notes.');
  assert.deepEqual(Object.keys(project.files), ['paper/main.tex', 'paper/parts/notes.tex', 'media/plot.pdf']);
  const prefix = instrumentReferenceProject(project).prefixLength;
  const source = ['SyncTeX Version:1', 'Input:1:paper/main.tex', 'Input:2:paper/parts/notes.tex', 'Unit:1', 'Magnification:1000',
    '{1', 'h1,1,' + (prefix + 7) + ':6578176,13156352:6578176,657817,0', 'h2,1,3:6578176,14471987:6578176,657817,0', '}', 'Postamble:'].join('\n');
  const map = parseSyncTeX(source, project.files, project.main, null, null, prefix);
  assert.equal(map.lines.get(project.main).get(1)[0].column, 7);
  assert.equal(map.lines.get('paper/parts/notes.tex').get(1)[0].column, 3);
});

test('keeps separate columns and pages for an exact SyncTeX source line', () => {
  const box = (page, left, right, kind = 'x') => ({ page, left, right, top: 60, bottom: 71, kind });
  const map = { lines: new Map([['section.tex', new Map([[11, [
    box(1, 20, 240, 'h'), box(1, 20, 38), box(1, 42, 48), box(1, 101, 130), box(2, 40, 95),
  ]], [12, [box(5, 60, 75)]]])]]) };
  assert.deepEqual(pdfLineRegions(map, 'section.tex', [11]), [
    { page: 1, marks: [{ left: 20, right: 48, top: 60, bottom: 71 }, { left: 101, right: 130, top: 60, bottom: 71 }] },
    { page: 2, marks: [{ left: 40, right: 95, top: 60, bottom: 71 }] },
  ]);
  assert.deepEqual(pdfLineRegions(map, 'section.tex', [10]), []);
  assert.deepEqual(pdfLinePlaces(map.lines.get('section.tex').get(11)), [
    { page: 1, left: 20, right: 48, top: 60, bottom: 71 },
    { page: 1, left: 101, right: 130, top: 60, bottom: 71 },
    { page: 2, left: 40, right: 95, top: 60, bottom: 71 },
  ]);
  assert.deepEqual(pdfLinePlaces(), []);
  const first = { page: 1, left: 30, right: 60, top: 65, bottom: 75 };
  const second = { ...first, left: 100, right: 135 };
  const twoDisplays = [
    { ...box(1, 33, 48), displayFrame: first }, { ...box(1, 53, 63), displayFrame: first },
    { ...box(1, 105, 115), displayFrame: second }, { ...box(1, 125, 132), displayFrame: second },
  ];
  assert.deepEqual(pdfFormulaPlaces(twoDisplays), [
    { ...first, right: 63, top: 60 }, { ...second, top: 60 },
  ]);
});

test('checks the actual PDF text for literal CJK and leaves duplicate matches unresolved', async () => {
  const path = 'main.tex';
  const oldText = '河口样本的盐度保持稳定。';
  const newText = '河口样本的盐度略有下降。';
  const current = exchangeFixture({ [path]: oldText + '\n' }, { engine: 'xelatex' });
  const returned = { ...current, files: { [path]: newText + '\n' } };
  const select = buildReviewProposal(current, returned, current, []);
  const plan = reviewProposalPlan(current, returned, select, new Map(select.rows.map(({ id }) => [id, { mode: 'accept' }])));
  const indent = { kind: 'h', page: 1, left: 40, right: 55, top: 60, bottom: 71 };
  const map = { lines: new Map([[path, new Map([[1, [indent]]])]]) };
  const [location] = reviewTrialLocations(plan, { project: current, map }, { project: returned, map });
  assert.deepEqual(location.current.pages, []);
  assert.equal(location.current.literal, oldText);
  assert.equal(location.trial.literal, newText);
  const scanned = (count, partialPages = 0) => ({ search: async () => ({ matches: [{ number: 3, count }], partialPages, skipped: 0 }) });
  const { signal } = new AbortController();
  assert.equal(await findReviewText(scanned(1), newText, signal), 3);
  assert.equal(await findReviewText(scanned(2), newText, signal), null);
  assert.equal(await findReviewText(scanned(1, 1), newText, signal), null);
});


test('reopens two rows of content blocks without altering custom LaTeX inside them', () => {
  const path = 'sections/results.tex';
  const blocks = [
    { mode: 'text', value: '盐度 环境 & 误差\n位置 A\n\nAnother paragraph.' },
    { mode: 'source', value: '\\textbf{Flow}\\par\n\\[\n\\frac{1}{2}\n\\]' },
    { mode: 'text', value: '' },
    { mode: 'source', value: '  % Keep this internal comment.\n\\emph{Review}\n' },
  ];
  const layout = columnLayoutSource({ blocks, widths: 'right', spacing: 'wide' });
  const source = 'Before.\n' + layout + '\nAfter.';
  const sourceLine = source.split('\n').findIndex((line) => line === '\\frac{1}{2}') + 1;
  const reopened = generatedColumnLayout({ [path]: source }, { path, line: sourceLine });
  assert.deepEqual(reopened.blocks, blocks);
  assert.equal(reopened.selected, 1);
  assert.equal(reopened.widths, 'right');
  assert.equal(reopened.spacing, 'wide');
  assert.equal(source.slice(reopened.from, reopened.to), layout);
  assert.equal(columnLayoutSource(reopened), layout);
  const adjusted = columnLayoutSource({ ...reopened, widths: 'left', spacing: 'compact' });
  assert.ok(adjusted.includes('\\begin{minipage}[t]{0.65\\linewidth}'));
  assert.ok(adjusted.includes('\\smallskip'));
  assert.ok(adjusted.includes(blocks[3].value));
  const modified = source.replace('\\vspace{0pt}', '\\vspace{1pt}');
  assert.equal(generatedColumnLayout({ [path]: modified }, { path, line: sourceLine }), null);
  assert.equal(generatedColumnLayout({ [path]: source }, { path, line: sourceLine + 200 }), null);
  const listing = '\\begin{verbatim}\n' + source + '\n\\end{verbatim}';
  assert.equal(generatedColumnLayout({ [path]: listing }, { path, line: sourceLine + 1 }), null);
});

test('round trips custom column ratios and anchors the exact compiled blocks', () => {
  const path = 'sections/layout.tex';
  const blocks = ['Ordinary paragraph', '\\[\\frac{1}{2}\\]', 'Second row', 'Final block']
    .map((value, index) => ({ mode: index === 1 ? 'source' : 'text', value }));
  for (const [leftShare, left, right] of [
    [1, '0096', '9504'], [50, '4800', '4800'], [67.3, '6461', '3139'], [99, '9504', '0096'],
  ]) {
    const layout = columnLayoutSource({ blocks, widths: 'custom', spacing: 'standard', leftShare });
    assert.equal(layout.split('\n').filter((row) => row === '\\begin{minipage}[t]{0.' + left + '\\linewidth}').length, left === right ? 4 : 2);
    assert.equal(layout.split('\n').filter((row) => row === '\\begin{minipage}[t]{0.' + right + '\\linewidth}').length, left === right ? 4 : 2);
    const files = { [path]: layout };
    const anchors = columnLayoutAnchors(files);
    assert.equal(anchors.size, 4);
    for (const [key, anchor] of anchors) {
      assert.match(layout.split('\n')[Number(key.split(':').at(-1)) - 1], /^\\end\{minipage\}/);
      const reopened = generatedColumnLayout(files, anchor);
      assert.equal(reopened.widths, 'custom');
      assert.equal(reopened.leftShare, leftShare);
      assert.equal(reopened.selected, anchor.block);
      assert.deepEqual(reopened.blocks, blocks);
      assert.equal(columnLayoutSource(reopened), layout);
    }
    assert.equal(columnLayoutAnchors({ [path]: '\\begin{verbatim}\n' + layout + '\n\\end{verbatim}' }).size, 0);
  }
  const settings = { blocks, widths: 'custom', spacing: 'standard' };
  for (const leftShare of [NaN, Infinity, 0, 100, 67.31]) assert.throws(() => columnLayoutSource({ ...settings, leftShare }));
});

test('recognizes the original one-row content layout and preserves its formatted block bodies', () => {
  const path = 'main.tex';
  const source = [
    '\\noindent',
    '\\begin{minipage}[t]{0.64\\linewidth}', '\\raggedright', 'Left\\newline{}line',
    '\\end{minipage}\\hfill%',
    '\\begin{minipage}[t]{0.32\\linewidth}', '\\raggedright', '\\emph{Right}',
    '\\end{minipage}', '\\par',
  ].join('\n');
  const reopened = generatedColumnLayout({ [path]: source }, { path, line: 8 });
  assert.deepEqual(reopened.blocks, [{ mode: 'text', value: 'Left\nline' }, { mode: 'source', value: '\\emph{Right}' }]);
  assert.equal(reopened.selected, 1);
  assert.equal(reopened.widths, 'left');
  assert.equal(reopened.spacing, 'standard');
  assert.equal(source.slice(reopened.from, reopened.to), source);
  assert.ok(columnLayoutSource(reopened).includes('\\emph{Right}'));
});

test('reopens generated grids with escaped text and keeps custom tables out of whole-grid edits', () => {
  const path = 'chapter.tex';
  const rows = [['Cost & return', '收益  率'], ['First\nSecond', '']];
  for (const fit of [false, true]) {
    for (const border of [false, true]) {
      const table = tableSource(rows, 'Growth & cost', 'tab:growth', true, fit, border);
      const source = 'Before.\n' + table + '\nAfter.';
      const line = source.split('\n').findIndex((row) => row.includes('Cost')) + 1;
      const selection = generatedTable({ [path]: source }, { path, line });
      assert.deepEqual(selection?.rows, rows);
      assert.equal(selection.caption, 'Growth & cost');
      assert.equal(selection.label, 'tab:growth');
      assert.equal(selection.fit, fit);
      assert.equal(selection.border, border);
      assert.equal(source.slice(selection.from, selection.to), table);
      assert.equal(generatedTable({ [path]: source.replace('  \\centering', '  \\small') }, { path, line }), null);
    }
  }
});

test('checks literal project references and exact repair ranges while skipping verbatim and duplicate suggestions', () => {
  const project = {
    main: 'doc/main.tex',
    files: {
      'doc/main.tex': [
        '\\documentclass{article}', '\\newcommand{\\sample}{\\cite{template}}', '\\begin{document}',
        'Introduction 数据 $x+1$. % \\cite{comment}', '\\input{parts/section}',
        '\\verb|\\input{unrelated} \\ref{verbatim} $a$| after.',
        '\\begin{verbatim}', '\\label{wrong} \\ref{ghost} \\input{unrelated}', '\\end{verbatim}',
        '\\ref{sec:reslts} \\cite[see]{demoa, casekey} \\ref{sec:ambigous}',
        '\\input', '  {missing}', '\\end{document}', '\\ref{postamble}',
      ].join('\n'),
      'doc/parts/section.tex': '\\section{Results}\\label{sec:results}\n\\label{sec:ambiguous}\\label{sec:ambiguous}\n',
      'doc/unrelated.tex': '\\ref{notInDocument}',
      'doc/refs.bib': '@comment{ignored, not an entry}\n@article{demo, title={A source}}\n@article{CaseKey, title={A second source}}\n',
    },
  };
  const { files, issues } = checkManuscript(project);
  assert.deepEqual(files, [
    { path: 'doc/main.tex', words: 2, characters: 2, formulas: 1 },
    { path: 'doc/parts/section.tex', words: 1, characters: 0, formulas: 0 },
  ]);
  assert.deepEqual(issues.map(({ type, key, replace, path, line }) => [type, key, replace, path, line]), [
    ['duplicate', 'sec:ambiguous', undefined, 'doc/parts/section.tex', 2],
    ['missing', 'sec:reslts', 'sec:results', 'doc/main.tex', 10],
    ['missing', 'demoa', 'demo', 'doc/main.tex', 10],
    ['missing', 'casekey', 'CaseKey', 'doc/main.tex', 10],
    ['missing', 'sec:ambigous', null, 'doc/main.tex', 10],
    ['include', 'missing', undefined, 'doc/main.tex', 11],
  ]);
  for (const issue of issues.filter(({ type }) => type === 'missing')) {
    assert.equal(project.files[issue.path].slice(issue.from, issue.to), issue.key);
  }
});


test('manuscript estimates exclude complete index entries and keep adjacent body text', () => {
  const source = [
    'Weather \\index{wind!northern} reports.',
    '\\index[terms]{coast@{\\emph{海岸}}|see{shore}}',
    'Visible $x$ \\index{notation@$y$} text.',
    '\\index{unfinished',
  ].join('\n');
  const { files } = checkManuscript({ main: 'main.tex', files: { 'main.tex': source } });
  assert.deepEqual(files, [{ path: 'main.tex', words: 5, characters: 0, formulas: 1 }]);
});

test('plain prose and pasted formulas keep their boundaries in a source insertion', () => {
  assert.equal(paragraphSource('\n  Two spaces  here\nNext line\n\nAnother 100%.\n'),
    '\\ {}Two spaces here\\newline{}Next line\n\nAnother 100\\%.');
  assert.equal(formulaBody('\\[\n\\frac{x}{y}\n\\]'), '\\frac{x}{y}');
  assert.equal(formulaBody('\\begin{equation*}\n\\sqrt{x}\n\\end{equation*}'), '\\sqrt{x}');
  assert.deepEqual(formulaSource('$$\\text{gain} = x$$', true, 'eq:gain'), {
    snippet: '\\begin{equation}\n\\label{eq:gain}\n\\text{gain} = x\n\\end{equation}', neededPackage: 'amsmath',
  });
  assert.throws(() => formulaSource('x=1', true, 'eq:gain', { 'main.tex': '\\label{eq:gain}' }), /already in the project/);
  assert.throws(() => formulaSource('\\begin{align}x=1\\end{align}', false, ''), /inside one displayed formula/);
});

test('opens exact native formula wrappers and changes only unnumbered formula placement', () => {
  const path = 'main.tex';
  const literal = '\\verb|$sample$| and a percent \\%. % $comment$';
  const inline = '\\(x^2\\)';
  const displayed = '\\begin{displaymath}\\frac{x}{y}\\end{displaymath}';
  const numbered = '\\begin{equation}\\label{eq:keep} y=3\\end{equation}';
  const source = ['\\documentclass{article}', '\\begin{document}', literal, 'Before ' + inline + ' after.',
    displayed, numbered, '\\end{document}'].join('\n');
  const project = exchangeFixture({ [path]: source });
  const at = (text) => {
    const from = source.indexOf(text) + 1;
    return sourceFormulaTarget(project, { path, from, to: from });
  };
  assert.equal(at('$sample$'), null);
  assert.equal(at('$comment$'), null);
  assert.equal(at('x^2').existing.text, inline);
  assert.equal(at('x^2').display, true);
  assert.equal(at('frac').existing.text, displayed);
  assert.equal(at('y=3').existing.text, numbered);
  assert.equal(simpleFormulaMode(inline), 'inline');
  assert.equal(simpleFormulaMode('\\begin{math}q\\end{math}'), 'inline');
  assert.equal(simpleFormulaMode(displayed), 'display');
  assert.equal(simpleFormulaMode(numbered), null);
  assert.equal(simpleFormulaMode('\\[\\tag{4} r=1\\]'), null);
  assert.equal(simpleFormulaMode('\\begin{align*} q&=1\\end{align*}'), null);
  assert.equal(convertFormulaMode(inline, 'display'), '\\[\nx^2\n\\]');
  assert.equal(convertFormulaMode(displayed, 'inline'), '\\(\\frac{x}{y}\\)');
  assert.throws(() => convertFormulaMode(numbered, 'inline'), /unnumbered/);
});

test('builds one native rectangular matrix from worksheet values and protects alignment syntax', () => {
  const created = matrixFromData([['0017', '12.4%'], ['', 'A&B\nPhase B']], 'bmatrix');
  assert.equal(created.value, '\\begin{bmatrix}\n  0017 & \\text{12.4\\%} \\\\\n   & \\text{\\shortstack[l]{A\\&B\\\\Phase B}}\n\\end{bmatrix}');
  assert.deepEqual([created.nextHeight, created.nextWidth, mathPackages(created.value)], [2, 2, 'amsmath']);
  assert.equal(created.cells[1][0].incoming, '');
  const exact = matrixFromData([['x'], ['[y]'], [''], ['*z']], 'vmatrix', true);
  assert.equal(nativeMatrices(exact.value)[0].rows.length, 4);
  assert.match(exact.value, /\{\}\[y\]/);
  assert.match(exact.value, /\{\}\*z/);
  assert.deepEqual(matrixFromData([['2'], ['x&y']], 'pmatrix', true), { issue: 'cell', row: 1, column: 0 });
  assert.deepEqual(matrixFromData([['2'], ['3', '4']], 'pmatrix'), { issue: 'shape' });
  assert.deepEqual(matrixFromData([Array(11).fill('1')], 'pmatrix'), { issue: 'limit' });
});

test('locates an exact matrix insertion in a formula and preserves its structural tokens', () => {
  const matrixInsertionRange = (...args) => matrixInsertionPlan(...args).target ?? null;
  const contents = '\\begin{equation}\n\\label{eq:keep}\nLeft + x + \\frac{y}{z} + \\left( r \\right) + \\sqrt[3]{b} \\\\[3pt]\n\\tag{H}\n\\end{equation}';
  const position = contents.indexOf('x +');
  assert.deepEqual(matrixInsertionRange(contents, { from: position, to: position + 1 }, true),
    { from: position, to: position + 1, text: 'x' });
  for (const marker of ['equation', 'eq:keep', 'frac', '[3pt]', '{y}', 'tag{H}']) {
    const from = contents.indexOf(marker) + 1;
    assert.equal(matrixInsertionRange(contents, { from, to: from }, true), null, marker);
  }
  for (const token of ['\\frac', '\\left', '\\sqrt']) {
    const from = contents.indexOf(token) + token.length;
    assert.equal(matrixInsertionRange(contents, { from, to: from }, true), null, token);
  }
  const from = contents.indexOf('\\label');
  assert.equal(matrixInsertionRange(contents, { from, to: from + '\\label{eq:keep}'.length }, true), null);
  assert.deepEqual(matrixInsertionRange('', { from: 0, to: 0 }), { from: 0, to: 0, text: '' });
  assert.equal(matrixInsertionRange('x_1', { from: 2, to: 3 }), null);
  assert.equal(matrixInsertionRange('x % note', { from: 5, to: 5 }), null);
  const fenced = '\\(a+\\left(x+y\\right)+\\left(p+q\\right)+z\\)';
  function pick(text) {
    const from = fenced.indexOf(text);
    return matrixInsertionRange(fenced, { from, to: from + text.length }, true);
  }
  assert.equal(pick('\\left('), null);
  assert.equal(pick('\\right)'), null);
  assert.equal(pick('y\\right)+\\left(p'), null);
  assert.equal(pick('x+y').text, 'x+y');
  assert.equal(pick('\\left(x+y\\right)').text, '\\left(x+y\\right)');
});

test('reviews complete paired delimiter ranges and protects their neighbors', () => {
  const plan = (value, text) => {
    const from = value.indexOf(text);
    assert.ok(from >= 0);
    return matrixInsertionPlan(value, { from, to: from + text.length }, true).issue;
  };
  const grouped = '\\(a+\\left[ m+\\left\\langle x\\middle|y\\right\\rangle+n\\right]+z\\)';
  for (const selected of ['\\left\\langle', '\\right\\rangle', '\\midd']) {
    const issue = plan(grouped, selected);
    assert.deepEqual(issue.fences, ['\\left\\langle … \\right\\rangle']);
    assert.deepEqual(issue.options.map(({ kind, target }) => [kind, target.text]), [
      ['inside', ' x\\middle|y'],
      ['whole', '\\left\\langle x\\middle|y\\right\\rangle'],
    ]);
    for (const { target } of issue.options) assert.deepEqual(matrixInsertionPlan(grouped, target, true).target, target);
  }
  const sibling = '\\(a+\\left(x+y\\right)+\\left[p+q\\right]+z\\)';
  const crossing = plan(sibling, 'y\\right)+\\left[p');
  assert.deepEqual(crossing.fences, ['\\left( … \\right)', '\\left[ … \\right]']);
  assert.deepEqual(crossing.options.map(({ kind, target }) => [kind, target.text]), [
    ['expand', '\\left(x+y\\right)+\\left[p+q\\right]'],
  ]);

  const labeled = '\\begin{equation}\\left(x+1\\label{eq:keep}\\right)\\end{equation}';
  assert.deepEqual(plan(labeled, '\\left(').options, []);
  assert.deepEqual(plan(labeled, '\\label{eq:keep}'), { kind: 'metadata', command: '\\label' });
  assert.deepEqual(plan('\\(\\left(x\\)', '\\left('), { kind: 'unmatched', command: '\\left' });
  assert.deepEqual(plan('\\(x\\right)\\)', '\\right)'), { kind: 'unmatched', command: '\\right' });
  assert.deepEqual(plan('\\(x+\\frac{a}{b}\\)', 'rac'), { kind: 'command', command: '\\frac' });
  const masked = '\\(\\left(x % \\right] is a comment\n + y\\right)\\)';
  assert.deepEqual(plan(masked, '\\left(').options, []);
  assert.deepEqual(plan(masked, '\\right]'), { kind: 'literal' });

  const right = '\\begin{array}{cc}\\left[271\\right]&\\left|389\\right|\\end{array}';
  const arrays = '\\(\\begin{array}{c}\\left(137\\right)\\end{array}+' + right + '\\)';
  const crossEnvironment = plan(arrays, '137\\right)\\end{array}+' + right.slice(0, right.indexOf('271') + 3));
  assert.deepEqual(crossEnvironment.options, []);
  assert.deepEqual(crossEnvironment.blocked, { kind: 'group' });
  const crossCells = plan(arrays, '271\\right]&\\left|389');
  assert.deepEqual(crossCells.options, []);
  assert.deepEqual(crossCells.blocked, { kind: 'alignment' });
  const rows = '\\(\\begin{matrix}\\left(137\\right)\\\\[3pt]\\left[271\\right]\\end{matrix}\\)';
  assert.deepEqual(plan(rows, '137\\right)\\\\[3pt]\\left[271').blocked, { kind: 'alignment' });
  const nestedArray = '\\left(\\begin{array}{cc}1&2\\\\3&4\\end{array}\\right)';
  assert.deepEqual(plan('\\(' + nestedArray + '\\)', '\\left(').options.map(({ kind }) => kind), ['inside', 'whole']);

  for (const command of ['\\notag', '\\nonumber']) {
    const suppressed = '\\begin{align}\\left(x+' + command + '1\\right)\\\\ y=2\\end{align}';
    const issue = plan(suppressed, '\\left(');
    assert.deepEqual(issue.options, []);
    assert.deepEqual(issue.blocked, { kind: 'metadata', command });
  }
});

test('limits new source formulas to ordinary text and individual cells with balanced boundaries', () => {
  const path = 'main.tex';
  const source = ['\\documentclass{article}', '\\begin{document}', '\\section*[Short title]{Heading}',
    'Start \\textbf{solid text}, with $v$, \\cite[page]{key}, and \\verb|$v$|.', '\\begin{tabular}{cc}',
    'First cell & Second cell \\\\', 'Dose & $x+1$ \\\\', '\\end{tabular}', '% note $fake$', 'End of source $open', '\\end{document}'].join('\n');
  const project = exchangeFixture({ [path]: source });
  const hit = (selected) => {
    const from = source.indexOf(selected);
    return sourceFormulaTarget(project, { path, from, to: from + selected.length });
  };
  for (const unsafe of ['article', 'Short title', 'Heading', 'page', 'key', '$v$, \\cite', 'First cell & Second', 'fake', 'open']) {
    assert.equal(hit(unsafe), null, unsafe);
  }
  for (const literal of ['solid text', 'First cell']) {
    const target = hit(literal);
    assert.equal(target.initial, literal);
    assert.equal(target.display, false);
    assert.throws(() => sourceFormulaInsertion(project, target.anchor, formulaSource('x', false, ''), 'display'), /current TeX text/);
  }
  const plain = hit('Start ');
  assert.equal(plain.initial, 'Start');
  assert.equal(source[plain.anchor.to], ' ');
  assert.equal(plain.display, true);
  const tableFormula = hit('$x+1$').existing;
  assert.throws(() => formulaEditPlan(project, tableFormula, '\\[x+2\\]'), /Use inline math at this location/);
  const english = (_, value) => value;
  for (const [draft, inline] of [['\\[x+2\\]', '\\(x+2\\)'], ['\\begin{equation}x=3\\end{equation}', undefined], ['\\[x=4\\tag{2}\\]', undefined]]) {
    assert.throws(() => formulaEditPlan(project, tableFormula, draft), (error) => formulaEditIssue(error, english, draft).inline === inline);
  }
  assert.equal(formulaEditPlan(project, tableFormula, '\\(x+2\\)').changes[path][0].insert, '\\(x+2\\)');
  assert.throws(() => inlineFormulaSource('x\n\n y'), /paragraph breaks/);
  assert.throws(() => inlineFormulaSource('a \\label{eq:danger}'), /numbering/);
  assert.throws(() => inlineFormulaSource('a % trailing comment'), /delimiter out of comments/);
  assert.deepEqual(inlineFormulaSource('\\(\\mathbb{R}+\\text{gain}\\)'), {
    snippet: '\\(\\mathbb{R}+\\text{gain}\\)', neededPackage: 'amsmath,amssymb',
  });
});

test('frames supported visual expressions without moving native labels, tags, whitespace or delimiters', () => {
  const before = ' \\begin{equation}\n  \\label {eq:ratio}\n  ';
  const after = '\n  \\tag{A}\n\\end{equation}\n';
  const body = '\\frac{x_1}{\\sqrt[3]{x}}';
  assert.deepEqual(visualFormulaDraft(before + body + after, { requireWrapper: true }), { body, before, after });
  assert.deepEqual(visualFormulaDraft(' x^2 '), { before: ' ', body: 'x^2', after: ' ' });
  assert.deepEqual(visualFormulaDraft('\\(\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}\\)', { requireWrapper: true }), {
    body: '\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}', before: '\\(', after: '\\)',
  });
  assert.deepEqual(visualFormulaDraft(''), { before: '', body: '', after: '' });
  for (const value of ['\\begin{align}a&=b\\end{align}', '\\[x % comment\n+y\\]', '\\[x+\\label{eq:x}y\\]', '\\(x',
    '\\href{https://example.org}{x}', '\\[x\n\ny\\]', 'x'.repeat(7200)]) {
    assert.equal(visualFormulaDraft(value), null, value.slice(0, 100));
  }
  assert.equal(visualFormulaDraft('x+1', { requireWrapper: true }), null);
  const unfinished = '\\frac{\\placeholder{}}{\\placeholder{}}';
  const marked = '\\frac{\\placeholder{#?}}{\\placeholder{#?}}';
  assert.equal(visualMathSlotCount(unfinished), 2);
  assert.equal(visualFormulaSource(unfinished), marked);
  assert.deepEqual(visualFormulaDraft(before + marked + after), { body: unfinished, before, after });
  assert.equal(visualFormulaDraft(unfinished), null);
  const slots = formulaDraftSlots(marked);
  assert.deepEqual(slots.map(({ from, to }) => marked.slice(from, to)), ['\\placeholder{#?}', '\\placeholder{#?}']);
  assert.deepEqual(formulaDraftSlots('x % \\placeholder{#?}'), []);
  for (const native of ['\\placeholder{}', '\\placeholder{XYZ}', '\\placeholder[format]{37}']) {
    assert.deepEqual(formulaDraftSlots(native), []);
    assert.equal(visualFormulaDraft(native + '+' + marked), null);
  }

  const matrix = matrixMathChoice(2, 3, 'bmatrix');
  assert.equal(matrix.source, '\\begin{bmatrix}0 & 0 & 0 \\\\ 0 & 0 & 0\\end{bmatrix}');
  assert.equal(matrix.slots.length, 6);
  assert.ok(matrix.slots.every(({ from, to }) => matrix.source.slice(from, to) === '0'));
  assert.equal(matrixMathChoice(6, 6, 'Vmatrix').slots.length, 36);
  assert.throws(() => matrixMathChoice(0, 3, 'bmatrix'), /choose a matrix size/i);
  assert.throws(() => matrixMathChoice(2, 3, 'array'), /choose a matrix size/i);
});


test('patches a native matrix without rewriting its equation or surviving source cells', () => {
  const body = '\\begin{bmatrix}\n  \\frac{11}{13} & 17 \\\\[4pt]\n  19 & 23\n\\end{bmatrix}';
  const source = '\\begin{equation}\n\\label{eq:fit}\nx + ' + body + ' + y\n\\end{equation}';
  const [matrix] = nativeMatrices(source);
  assert.equal(source.slice(matrix.from, matrix.to), body);
  assert.deepEqual(nativeMatrixCells(matrix, 'column', 0).map(({ from, to }) => source.slice(from, to).trim()), ['\\frac{11}{13}', '19']);
  const slot = '\\placeholder{#?}';
  const inserted = changeNativeMatrix(source, matrix, { axis: 'column', index: 0, operation: 'after' });
  assert.equal(inserted.value, source.replace('} & 17', '} & ' + slot + ' & 17').replace('19 & 23', '19 & ' + slot + ' & 23'));
  assert.equal(inserted.value.slice(inserted.selection.from, inserted.selection.to), slot);
  assert.equal(formulaDraftSlots(inserted.value).length, 2);
  const removed = changeNativeMatrix(source, matrix, { axis: 'column', index: 0, operation: 'remove' });
  assert.equal(removed.value, source.replace('\\frac{11}{13} & 17', '17').replace('19 & 23', '23'));
  const delimiter = changeNativeMatrix(source, matrix, { axis: 'delimiters', environment: 'Vmatrix' });
  assert.equal(delimiter.value, source.replaceAll('{bmatrix}', '{Vmatrix}'));
  assert.equal(changeNativeMatrix(source, matrix, { axis: 'column', index: 2, operation: 'remove' }), null);
});

test('edits interior rows with their native break options and avoids a phantom final row', () => {
  const slot = '\\placeholder{#?}';
  const value = '\\begin{pmatrix}\n  11 & 13 \\\\*[4pt] % keep the gap\n  17 & 19 \\\\[2pt]\n  23 & 29 \\\\[1pt]\n\\end{pmatrix}';
  const [matrix] = nativeMatrices(value);
  assert.equal(matrix.rows.length, 3);
  const middle = changeNativeMatrix(value, matrix, { axis: 'row', index: 1, operation: 'before' });
  assert.equal(middle.value, value.replace('17 &', slot + ' & ' + slot + ' \\\\\n  17 &'));
  assert.equal(nativeMatrices(middle.value)[0].rows.length, 4);
  const bottom = changeNativeMatrix(value, matrix, { axis: 'row', index: 2, operation: 'after' });
  assert.equal(bottom.value, value.replace('[1pt]', '[1pt]\n  ' + slot + ' & ' + slot));
  assert.equal(nativeMatrices(bottom.value)[0].rows.length, 4);
  const removed = changeNativeMatrix(value, matrix, { axis: 'row', index: 1, operation: 'remove' });
  assert.equal(removed.value, value.replace('  17 & 19 \\\\[2pt]\n', ''));
  assert.equal(nativeMatrices(removed.value)[0].rows.length, 2);
});

test('selects individual nested matrices and preserves escaped and grouped cell content', () => {
  const inner = '\\begin{pmatrix}29 & 31 \\\\*[5pt] 37 & 41\\end{pmatrix}';
  const outer = '\\begin{bmatrix}\\mathsf{\\lbrace A\\&B\\rbrace} & ' + inner + '\\\\ 17\\iff19 & \\sqrt{53}\\end{bmatrix}';
  const value = '\\[' + outer + '+\\begin{smallmatrix}61 & 67\\end{smallmatrix}\\]';
  const targets = nativeMatrices(value);
  assert.deepEqual(targets.map(({ environment, columns, rows }) => [environment, columns, rows.length]),
    [['bmatrix', 2, 2], ['pmatrix', 2, 2], ['smallmatrix', 2, 1]]);
  assert.equal(changeNativeMatrix(value, targets[1], { axis: 'column', index: 0, operation: 'remove' }).value,
    value.replace('29 & 31', '31').replace('37 & 41', '41'));
  assert.equal(changeNativeMatrix(value, targets[2], { axis: 'row', index: 0, operation: 'remove' }), null);
  assert.equal(changeNativeMatrix(value, targets[2], { axis: 'delimiters', environment: 'pmatrix' }), null);
});

test('pastes at a matrix anchor and keeps visible spreadsheet values, row spacing and surrounding source', () => {
  const body = '\\begin{bmatrix}\n  11 & 12 \\\\[4pt] % original gap\n  21 & 22\n\\end{bmatrix}';
  const original = '\\begin{equation}\n\\label{eq:anchor}\nx+' + body + '+\\begin{pmatrix}31 & 32\\end{pmatrix}\n\\end{equation}';
  const [matrix] = nativeMatrices(original);
  const plan = pasteNativeMatrix(original, matrix, 1, 1, [['1,234', '12.4%'], ['0007', '']]);
  assert.deepEqual([plan.nextHeight, plan.nextWidth, plan.overwritten], [3, 3, 1]);
  assert.deepEqual(plan.cells.map((row) => row.map(({ before, source }) => [before, source])),
    [[['22', '\\text{1,234}'], ['', '\\text{12.4\\%}']], [['', '0007'], ['', '']]]);
  assert.equal(plan.value, original.replace(body, '\\begin{bmatrix}\n  11 & 12 &  \\\\[4pt] % original gap\n' +
    '  21 & \\text{1,234} & \\text{12.4\\%} \\\\\n  ' + ' & 0007 & ' + '\n\\end{bmatrix}'));
  assert.deepEqual(nativeMatrices(plan.value).map(({ rows, columns }) => [rows.length, columns]), [[3, 3], [1, 2]]);
});

test('retains single-column blank rows, clears cells and preserves literal multiline values', () => {
  const value = '\\begin{pmatrix}12 \\\\[2pt] 21\\end{pmatrix}';
  const [matrix] = nativeMatrices(value);
  const replaced = pasteNativeMatrix(value, matrix, 1, 0, [[''], ['']]);
  assert.equal(replaced.overwritten, 1);
  assert.deepEqual([replaced.nextHeight, replaced.nextWidth], [3, 1]);
  assert.equal(replaced.value, '\\begin{pmatrix}12 \\\\[2pt] {} \\\\ {}\\end{pmatrix}');
  const multiline = pasteNativeMatrix(value, matrix, 0, 0, [['A&B\n第二行']]);
  assert.equal(multiline.value, value.replace('12', '\\text{\\shortstack[l]{A\\&B\\\\第二行}}'));
  assert.equal(pasteNativeMatrix(value, matrix, 0, 0, [['12']]).changed, false);
});

test('validates explicit LaTeX cell boundaries before changing a matrix', () => {
  const value = '\\begin{bmatrix} 11 & 12 \\\\ 21 & 22 \\end{bmatrix}';
  const [matrix] = nativeMatrices(value);
  const local = pasteNativeMatrix(value, matrix, 1, 0,
    [['\\frac{1}{2}', '\\begin{pmatrix}3 & 4\\end{pmatrix}']], true);
  assert.equal(local.value, value.replace('21 & 22', '\\frac{1}{2} & \\begin{pmatrix}3 & 4\\end{pmatrix}'));
  for (const text of ['3 & 4', '3 \\\\ 4', '\\[x\\]', '\\label{eq:source}', '\\end{bmatrix}4', 'X % comment', 'x^{', 'x^',
    '\\frac{7}', '\\frac\\sqrt2', '\\operatorname', '\\placeholder{#?}']) {
    assert.deepEqual(pasteNativeMatrix(value, matrix, 0, 1, [[text]], true), { issue: 'cell', row: 0, column: 1 }, text);
  }
  assert.deepEqual(pasteNativeMatrix(value, matrix, 0, 2, [Array(9).fill('2')]), { issue: 'limit' });
  const literal = pasteNativeMatrix(value, matrix, 0, 0, [['\\frac{1}{2}']]);
  assert.equal(literal.cells[0][0].source, '\\text{\\textbackslash{}frac\\{1\\}\\{2\\}}');
  assert.equal(pasteNativeMatrix(value, matrix, 2, 0, [['1'.repeat(18000)]]).issue, 'length');
});

test('keeps bracket and star expressions in the first pasted cell after a row break', () => {
  const original = '\\begin{bmatrix}11 & 12 \\\\21 & 22\\end{bmatrix}';
  const [matrix] = nativeMatrices(original);
  for (const cell of ['[x]', '[4pt]', '*x']) {
    const replaced = pasteNativeMatrix(original, matrix, 1, 0, [[cell, '77']], true);
    assert.equal(replaced.value, original.replace('21 & 22', '{}' + cell + ' & 77'));
    assert.equal(pasteNativeMatrix(original, matrix, 0, 0, [[cell, '77']], true).value,
      original.replace('11 & 12', cell + ' & 77'));
    assert.equal(pasteNativeMatrix(original, matrix, 1, 1, [[cell]], true).value,
      original.replace('22', cell));
  }
  const appended = pasteNativeMatrix(original, matrix, 2, 0, [['*x', '88'], ['[4pt]', '99']], true);
  assert.equal(appended.value, original.replace('21 & 22', '21 & 22 \\\\ {}*x & 88 \\\\ {}[4pt] & 99'));

  const withGap = original.replace('21', '[2pt] % keep the gap\n  21');
  const [withGapMatrix] = nativeMatrices(withGap);
  assert.equal(pasteNativeMatrix(withGap, withGapMatrix, 1, 0, [['[x]']], true).value,
    withGap.replace('21', '{}[x]'));
});

test('shares TSV and CSV intake for matrix paste without treating ordinary text as a range', () => {
  const text = '0007\t12.4%\r\n\t17';
  assert.deepEqual(readMatrixClipboard({ text }).rows, [['0007', '12.4%'], ['', '17']]);
  assert.deepEqual(readMatrixClipboard({ text: '\t\n\t' }).rows, [['', ''], ['', '']]);
  assert.equal(readMatrixClipboard({ text: '1,234' }), null);
  assert.deepEqual(readMatrixClipboard({ text: '"1,234",12.4%\n0007,17' }, true).rows, [['1,234', '12.4%'], ['0007', '17']]);
  assert.equal(readMatrixClipboard({ text: '"incomplete,12' }, true).issue, 'clipboard');
  assert.equal(readMatrixClipboard({ text: Array(11).fill('1').join('\t') }).issue, 'clipboard');
});

test('retains source indentation and a numeric row gap when the visual editor fills matrix cells', () => {
  const before = '\\begin{equation}\n\\label{eq:fit}\n' +
    '\\begin{bmatrix}\n  137 & \\placeholder{#?} & 23 \\\\[4pt]\n  271 & \\placeholder{#?} & 83\n\\end{bmatrix}\n\\end{equation}';
  const canonical = '\\begin{equation}\n\\label{eq:fit}\n' +
    '\\begin{bmatrix}137 & 47 & 23\\\\[4 pt] 271 & 67 & 83\\end{bmatrix}\n\\end{equation}';
  const filled = before.replace('\\placeholder{#?}', '47').replace('\\placeholder{#?}', '67');
  assert.equal(retainMatrixFormatting(before, canonical), filled);
  assert.equal(retainMatrixFormatting(before, canonical.replace('[4 pt]', '[5 pt]')), canonical.replace('[4 pt]', '[5 pt]'));
  const withTail = canonical.replace('\\end{bmatrix}', '\\end{bmatrix}+z');
  assert.equal(retainMatrixFormatting(before, withTail), withTail);
  const nested = '\\begin{pmatrix}7 & \\begin{bmatrix}\n  x & \\text{a b}\\\\[2pt]\n  y & z\n\\end{bmatrix}\\end{pmatrix}';
  const edited = '\\begin{pmatrix}7 & \\begin{bmatrix}x & \\text{ab}\\\\[2 pt] y & z\\end{bmatrix}\\end{pmatrix}';
  assert.equal(retainMatrixFormatting(nested, edited), nested.replace('{a b}', '{ab}'));
});

test('keeps ragged, conditional, custom alignment and damaged math out of the matrix planner', () => {
  for (const body of ['1 & 2 \\\\ 3', '\\ifnum1=1 1 & 2\\fi', '1 & \\multicolumn{1}{c}{2}', '1 & {2', '1 \\\\[4pt']) {
    assert.deepEqual(nativeMatrices('\\begin{matrix}' + body + '\\end{matrix}'), [], body);
  }
  assert.deepEqual(nativeMatrices('% \\begin{matrix}0\\end{matrix}\n1'), []);
  assert.deepEqual(nativeMatrices('\\begin{pmatrix*}[r]1 & 2\\end{pmatrix*}'), []);
});

test('puts formula packages in the real preamble and returns the post-insertion caret', () => {
  const path = 'main.tex';
  const source = '\\documentclass[11pt]{article}\\begin {document}Before XX after.\\end{document}';
  const project = exchangeFixture({ [path]: source, 'parts/body.tex': 'One mark here.\n' });
  const from = source.indexOf('XX');
  const target = sourceFormulaTarget(project, { path, from, to: from + 2 });
  const content = inlineFormulaSource('\\mathbb{R}');
  const plan = sourceFormulaInsertion(project, target.anchor, content, 'inline');
  const output = [...plan.changes[path]].sort((a, b) => b.from - a.from).reduce(
    (value, change) => value.slice(0, change.from) + change.insert + value.slice(change.to), source);
  assert.equal(output, '\\documentclass[11pt]{article}\n\\usepackage{amssymb}\n\\begin {document}Before \\(\\mathbb{R}\\) after.\\end{document}');
  assert.equal(plan.line, 3);
  assert.deepEqual(plan.focus, { path, line: 3, column: output.split('\n')[2].indexOf(' after') + 1 });
  const chapter = 'parts/body.tex';
  const caret = sourceFormulaTarget(project, { path: chapter, from: 4, to: 4 });
  const crossFile = sourceFormulaInsertion(project, caret.anchor, content, 'inline');
  assert.equal(crossFile.changes[chapter][0].insert, content.snippet);
  assert.deepEqual(crossFile.changes[path], plan.changes[path].slice(1));
  assert.deepEqual(crossFile.focus, { path: chapter, line: 1, column: 5 + content.snippet.length });
  const newer = exchangeFixture({ ...project.files, [chapter]: 'Peer One mark here.\n' });
  assert.throws(() => sourceFormulaInsertion(newer, caret.anchor, content, 'inline'), /current TeX text/);
});


test('searches equation meaning in both languages and tracks real template fields through edits', async () => {
  const fraction = mathCatalogue.find(({ id }) => id === 'fraction');
  assert.equal(searchMathChoices('not eq')[0].id, 'relation-ne');
  assert.equal(searchMathChoices('分段')[0].id, 'cases');
  assert.equal(searchMathChoices('\\mathbb{R}')[0].id, 'real');
  assert.equal(searchMathChoices('≠')[0].source, '\\ne');
  assert.deepEqual(searchMathChoices('\\Gamma').map(({ id }) => id), ['Gamma']);
  assert.deepEqual(searchMathChoices('\\gamma').map(({ id }) => id), ['gamma']);
  assert.deepEqual(searchMathChoices('ℝ').map(({ id }) => id), ['real']);
  assert.deepEqual(searchMathChoices('Σ').map(({ id }) => id), ['Sigma']);
  assert.deepEqual(searchMathChoices('σ').map(({ id }) => id), ['sigma']);
  assert.deepEqual(searchMathChoices('matrix', 'greek'), []);
  assert.equal(searchMathChoices('求导')[0].id, 'derivative');
  assert.equal(searchMathChoices('二阶导数')[0].id, 'second-derivative');
  assert.equal(searchMathChoices('人民币')[0].source, '\\text{\\textyen}');
  assert.deepEqual(searchMathChoices('€', 'currency').map(({ id }) => id), ['texteuro']);
  const wrapped = insertMathChoice('x+y', 0, 3, fraction);
  assert.equal(wrapped.value, '\\frac{x+y}{b}');
  assert.equal(wrapped.value.slice(wrapped.selection.from, wrapped.selection.to), 'b');
  const first = insertMathChoice('', 0, 0, fraction);
  const filled = '\\frac{12}{b}';
  const slots = editMathSlots(first.value, filled, first.slots);
  assert.deepEqual(slots.map(({ from, to }) => filled.slice(from, to)), ['12', 'b']);
  assert.deepEqual(slots.map(({ field }) => field[1]), ['Numerator', 'Denominator']);
  const root = mathCatalogue.find(({ id }) => id === 'root');
  const nested = insertMathChoice(filled, slots[1].from, slots[1].to, root, slots);
  assert.equal(nested.value, '\\frac{12}{\\sqrt{b}}');
  assert.deepEqual(nested.slots.map(({ from, to }) => nested.value.slice(from, to)), ['12', 'b']);
  assert.deepEqual(nested.slots.map(({ field }) => field[1]), ['Numerator', 'Radicand']);
  assert.equal(new Set(mathCatalogue.map(({ id }) => id)).size, mathCatalogue.length);
  const { default: katex } = await import('katex');
  for (const choice of mathCatalogue) {
    assert.ok(searchMathChoices(choice.sample).some(({ id }) => id === choice.id), choice.sample);
    assert.ok(searchMathChoices(choice.sample).every(({ sample }) => sample === choice.sample), choice.sample);
    assert.doesNotMatch(choice.source, /¤/);
    assert.ok(choice.slots.every(({ from, to }) => from >= 0 && to > from && to <= choice.source.length));
    assert.ok(choice.slots.every(({ field }) => field?.length === 2 && field.every(Boolean)), choice.id);
    assert.equal(fillMathParameters(choice, choice.slots.map(({ from, to }) => choice.source.slice(from, to))).source, choice.source);
    assert.doesNotThrow(() => katex.renderToString(previewMathCurrency(choice.source), {
      throwOnError: true, trust: false, strict: 'ignore',
    }), choice.en);
  }
});

test('fills only the named parameter ranges and keeps native alignment boundaries', () => {
  const fraction = mathCatalogue.find(({ id }) => id === 'fraction');
  assert.deepEqual(fillMathParameters(fraction, ['  \\sqrt{2}  ', '7']), {
    source: '\\frac{\\sqrt{2}}{7}',
    ranges: [{ from: 6, to: 14, inputFrom: 2 }, { from: 16, to: 17, inputFrom: 0 }],
  });
  assert.deepEqual(fillMathParameters(fraction, ['2', ' ']), { index: 1, issue: 'empty' });
  for (const fragment of ['\\sqrt{', '2%...', 'x&y', '$a$', 'x\\\\', 'x\\']) {
    assert.deepEqual(fillMathParameters(fraction, ['2', fragment]), { index: 1, issue: 'expression' }, fragment);
  }
  assert.deepEqual(fillMathParameters(fraction, ['  x^ ', '7']), { index: 0, issue: 'superscript', at: 4 });
  assert.deepEqual(fillMathParameters(fraction, ['2', '\\sqrt{a_}']), { index: 1, issue: 'subscript', at: 8 });
  assert.deepEqual(fillMathParameters(fraction, ['2', '\\sqrt[3]']), { index: 1, issue: 'argument', at: 8, command: 'sqrt' });
  assert.deepEqual(fillMathParameters(fraction, ['2', '\\Gain{7} + \\frac{4}']),
    { index: 1, issue: 'argument', at: 19, command: 'frac' });
  assert.deepEqual(fillMathParameters(fraction, ['\\frac\\sqrt2', '4']),
    { index: 0, issue: 'argument', at: 10, command: 'sqrt' });
  assert.deepEqual(fillMathParameters(fraction, ['\\operatorname*', '4']),
    { index: 0, issue: 'argument', at: 14, command: 'operatorname' });
  assert.equal(fillMathParameters(fraction, ['\\frac12', '\\sqrt[3]8']).source,
    '\\frac{\\frac12}{\\sqrt[3]8}');
  assert.equal(fillMathParameters(fraction, ['\\frac\\alpha2', '\\operatorname*{rank}(B)']).source,
    '\\frac{\\frac\\alpha2}{\\operatorname*{rank}(B)}');
  assert.equal(fillMathParameters(fraction, ['x_1^{\\alpha}', '\\Gain{7}']).source,
    '\\frac{x_1^{\\alpha}}{\\Gain{7}}');
  assert.equal(fillMathParameters(fraction, ['2', '\\mathrm{\\_}']).source, '\\frac{2}{\\mathrm{\\_}}');
  const matrix = mathCatalogue.find(({ id }) => id === 'matrix');
  const prepared = fillMathParameters(matrix, ['1', '2', '[3]', '4']);
  assert.equal(prepared.source, '\\begin{pmatrix} 1 & 2 \\\\ {}[3] & 4 \\end{pmatrix}');
  assert.equal(nativeMatrices(prepared.source)[0].rows.length, 2);
  assert.equal(nativeMatrices(prepared.source)[0].columns, 2);
});

test('maps the compiler token to the preserved field in the actual inserted source', () => {
  const path = 'main.tex';
  const command = '\\Raet';
  const choice = mathCatalogue.find(({ id }) => id === 'fraction');
  const values = ['11', '  \\mathrm{d}\\Raet{67} '];
  const prepared = { ...fillMathParameters(choice, values), values };
  const base = 'Older \\Raet in another paragraph.\r\n';
  const change = { path, changes: { [path]: [
    { from: base.length, to: base.length, insert: '\\[\n' + prepared.source + '\n\\]' },
    { from: 0, to: 0, insert: '\\usepackage{amsmath}\n' },
  ] } };
  const files = applySourcePatches({ [path]: base }, change.changes);
  const issue = (offset, input = path) => ({ path: input, commandLocation: { command, offset } });
  const focus = (error) => formulaParameterCorrection(change, { files }, prepared, error);
  assert.deepEqual(focus(issue(files[path].lastIndexOf(command))),
    { index: 1, from: values[1].indexOf(command), to: values[1].indexOf(command) + command.length });
  assert.equal(focus(issue(files[path].indexOf(command))), null);
  assert.equal(focus(issue(files[path].lastIndexOf(command) + 1)), null);
  assert.equal(focus(issue(files[path].lastIndexOf(command), 'other.tex')), null);
});

test('offers the same equation library only in applicable source math', () => {
  const doc = new Y.Doc();
  try {
    let boundaries = 0;
    const complete = equationCompletion(doc, { stopCapturing() { boundaries++; } }, { current: (zh) => zh });
    function sourceState(marked) {
      const offset = marked.indexOf('|');
      return EditorState.create({ doc: marked.replace('|', ''), selection: { anchor: offset } });
    }
    function options(marked) {
      const state = sourceState(marked);
      const offset = state.selection.main.head;
      const result = complete(new CompletionContext(state, offset, true), []);
      if (!result) return [];
      const prefix = state.sliceDoc(result.from, offset);
      return result.options.map(({ label }) => label).filter((label) => result.filter === false || label.startsWith(prefix));
    }
    assert.deepEqual(options('\\(\\fra|\\)'), ['\\frac']);
    assert.deepEqual(options('\\begin{equation}\n\\求导|'), ['\\derivative', '\\secondderivative']);
    assert.deepEqual(options('$x+\\Gam|$'), ['\\Gamma']);
    assert.deepEqual(options('$\\text{prose \\der|}$'), []);
    assert.deepEqual(options('$\\text{unfinished \\der|'), []);
    assert.deepEqual(options('$x % \\der|\n$'), []);
    assert.deepEqual(options('prose \\der|'), []);
    assert.deepEqual(options('\\(\\\\der|\\)'), []);

    const view = { state: sourceState('\\(\\fra|\\)'), dispatch(transaction) { this.state = transaction.state; } };
    assert.equal(acceptEquationTab(view, complete), true);
    assert.equal(view.state.doc.toString(), '\\(\\frac{a}{b}\\)');
    const { from, to } = view.state.selection.main;
    assert.equal(view.state.sliceDoc(from, to), 'a');
    assert.equal(boundaries, 2);
    for (const marked of ['\\(\\frac|{9}{3}\\)', '\\(\\fra|ction\\)', '\\(\\partial|\\)', '$\\par|$', '% \\fra|']) {
      view.state = sourceState(marked);
      assert.equal(acceptEquationTab(view, complete), false, marked);
      assert.equal(view.state.doc.toString(), marked.replace('|', ''));
    }
    view.state = sourceState('\\(\\fra|\\)');
    view.composing = true;
    assert.equal(acceptEquationTab(view, complete), false);

    view.composing = false;
    for (const [marked, label, expected, selected] of [
      ['\\(\\frac|{31}{47}\\)', '\\frac', '\\(\\frac{31}{47}\\)', '31'],
      ['\\(\\sqr|[3]{8}\\)', '\\sqrt', '\\(\\sqrt[3]{8}\\)', '8'],
      ['$\\fra|% keep the source comment\n{31}{47}$', '\\frac', '$\\frac% keep the source comment\n{31}{47}$', '31'],
      ['$\\fra|12$', '\\frac', '$\\frac12$', '1'],
      ['$\\su|\\limits_{k=2}^{m} k$', '\\sum', '$\\sum\\limits_{k=2}^{m} k$', 'k=2'],
      ['$\\left(\\fra|\\right)$', '\\frac', '$\\left(\\frac{a}{b}\\right)$', 'a'],
    ]) {
      view.state = sourceState(marked);
      const position = view.state.selection.main.head;
      const result = complete(new CompletionContext(view.state, position, true), []);
      const item = result.options.find(({ label: command }) => command === label);
      item.apply(view, item, result.from, position);
      assert.equal(view.state.doc.toString(), expected);
      const range = view.state.selection.main;
      assert.equal(view.state.sliceDoc(range.from, range.to), selected);
    }
    assert.deepEqual(options('\\(\\der|{x}\\)'), []);
  } finally {
    doc.destroy();
  }
});

test('edits a complete equation with exact wrappers and adds only missing math packages', () => {
  const original = '\\begin{equation}\\label{eq:existing}\n137\n\\end{equation}';
  const source = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n' + original + '\n\\end{document}';
  const project = exchangeFixture({ 'main.tex': source });
  const from = source.indexOf(original);
  const target = { path: 'main.tex', from, to: from + original.length, text: original, line: 4 };
  const edited = original.replace('137', '\\mathbb{R}+\\operatorname{Var}(X)');
  const plan = formulaEditPlan(project, target, edited);
  assert.equal(plan.changes['main.tex'].length, 2);
  assert.equal(plan.changes['main.tex'][0].insert, edited);
  assert.equal(plan.changes['main.tex'][1].insert, '\n\\usepackage{amssymb}');
  assert.equal(plan.line, 5);
  assert.equal(formulaPreviewBody(edited), '\\mathbb{R}+\\operatorname{Var}(X)');
  assert.equal(mathPackages('\\iint f\\,dx\\,dy+\\mathbb{R}'), 'amsmath,amssymb');
  assert.equal(formulaSource('\\iint_{D} f(x,y)\\,\\mathrm{d}A', false, '').neededPackage, 'amsmath');
  assert.equal(mathPackages('\\iiint^2 f + \\mathbb_R'), 'amsmath,amssymb');
  assert.equal(mathPackages('\\iintensity + \\mathbbFont + x % \\iint \\mathbb{R}'), '');
  assert.equal(mathPackages('x \\verb|\\iint| + y'), '');
  assert.throws(() => formulaEditPlan(project, target, 'Outside math'), /math delimiters/);
});

test('searches local bibliographies by formatted author, year and key and rejects duplicate insertions', () => {
  const project = { main: 'notes/main.tex', files: {
    'notes/main.tex': '\\documentclass{article}\n\\begin{document}\nPrior work.\n\\label{sec:tides}\n\\bibliography{./bib/papers}\n\\end{document}',
    'notes/bib/papers.bib': '@string{press = {Example Press}}\n@book{tidal, title={{Tidal} Archives}, author={Garc{\\\'i}a, Mira}, year={2024}, publisher=press}\n@article{repeat, title={First}}',
    'notes/other.bib': '@article{repeat, title={Second}}\n@book{unlinked, title={Unlinked study}}',
  } };
  const { details, partial } = readBibliography(project.files);
  assert.equal(partial, false);
  const rows = referenceRows(project, details);
  const [result] = searchReferences(rows, 'garcia 2024', 'cite');
  assert.equal(result.name, 'tidal');
  assert.equal(result.title, 'Tidal Archives');
  assert.equal(result.author, 'Mira García');
  assert.equal(result.linked, true);
  assert.equal(rows.find(({ name }) => name === 'unlinked').linked, false);
  const repeats = searchReferences(rows, 'repeat', 'cite');
  assert.equal(repeats.length, 2);
  assert(repeats.every(({ duplicate }) => duplicate));
  assert.throws(() => referenceCommand(repeats), /unambiguous/);
  const ref = searchReferences(rows, 'sec:tides', 'ref');
  assert.throws(() => referenceCommand(ref), /confirmed/);
  const confirmedRef = [{ ...ref[0], confirmed: true }];
  assert.equal(referenceCommand(confirmedRef), '\\ref{sec:tides}');
  assert.equal(referenceAtCaret('Prior work.', 10, referenceCommand([result])), '~\\cite{tidal}');
  assert.equal(referenceAtCaret('Here', 0, referenceCommand(confirmedRef)), '\\ref{sec:tides} ');
});


test('finds cross-reference content by real captions, headings and numbered equations rather than key prefixes', () => {
  const project = { main: 'main.tex', files: { 'main.tex': '\\documentclass{article}\n\\begin{document}\n\\input{parts/results}\n\\end{document}',
    'parts/results.tex': '\\section{\\textbf{河口}\\emph{方法}}\\label{fig:intro}\n'
      + '\\begin{figure}[!t]\n\\caption[Short]{河口\\textbf{范围}\n与 $x_1$}\n\\label{sec:data}\n\\end{figure}\n'
      + '\\begin{table}\n\\caption{水温测量表}\\label{eq:readings}\n\\end{table}\n'
      + '\\begin{equation}\n\\begin{aligned}x &= 2 \\\\ y &= 3\n\\label{tab:equation}\n\\end{aligned}\n\\end{equation}\n' } };
  const rows = referenceRows(project);
  assert.deepEqual(rows.map(({ type }) => type), ['section', 'figure', 'table', 'equation']);
  assert.equal(searchReferences(rows, '河口方法', 'ref')[0].name, 'fig:intro');
  assert.equal(searchReferences(rows, '河口范围 x_1', 'ref', 'figure')[0].name, 'sec:data');
  assert.equal(searchReferences(rows, '水温', 'ref', 'table')[0].name, 'eq:readings');
  assert.equal(searchReferences(rows, 'x', 'ref', 'equation')[0].name, 'tab:equation');
  assert(rows.every(({ reachable, duplicate }) => reachable && !duplicate));
});

test('keeps uncertain counter bindings as ordinary labels instead of inventing figure or section types', () => {
  const text = '\\begin{document}\n\\begin{figure}\n\\label{fig:before}\n\\caption{Later caption}\n\\label{fig:after}\n\\end{figure}\n'
    + '\\begin{figure}\n\\caption{A result}\\refstepcounter{section}\\label{fig:counter}\n\\end{figure}\n'
    + '\\section*{Unnumbered heading}\\label{sec:star}\n'
    + '\\section{Numbered heading}\\customcounter\\label{sec:custom}\n'
    + '\\newcommand{\\example}{\\begin{figure}\\caption{Macro example}\\label{fig:macro}\\end{figure}}\n'
    + '\\def\\other{\\section{Macro section}\\label{sec:macro}}\n'
    + '\\begin{equation*}x=1\\label{eq:star}\\end{equation*}\n\\end{document}';
  const rows = referenceRows({ main: 'main.tex', files: { 'main.tex': text } });
  assert.equal(rows.find(({ name }) => name === 'fig:after').type, 'figure');
  for (const name of ['fig:before', 'fig:counter', 'sec:star', 'sec:custom', 'fig:macro', 'sec:macro', 'eq:star']) {
    assert.equal(rows.find((row) => row.name === name).type, 'label', name);
  }
  assert.equal(rows.find(({ name }) => name === 'sec:star').title, 'Unnumbered heading');
});

test('shares offset-preserving literal source masking with labels and file inclusion while excluding code examples', () => {
  const source = '% \\label{fake:comment}\n\\verb|\\label{fake:verb} \\input{unused}|\n'
    + '\\begin{verbatim}\n\\label{fake:block}\n\\input{unused}\n\\end{verbatim}\n'
    + '\\\\label{fake:escaped}\n\\\\input{unused}\n\\section{Real}\\label{sec:real}\n';
  const code = literalSource(source);
  assert.equal(code.length, source.length);
  assert.equal(code.split('\n').length, source.split('\n').length);
  const definitions = referenceDefinitions({ 'main.tex': source }, { positions: true });
  assert.equal(definitions.length, 1);
  assert.equal(definitions[0].name, 'sec:real');
  assert.equal(source.slice(definitions[0].from, definitions[0].to), '\\label{sec:real}');
  const rows = referenceRows({ main: 'main.tex', files: { 'main.tex': source, 'unused.tex': '\\label{sec:real}' } });
  assert.equal(rows.find(({ path }) => path === 'main.tex').duplicate, false);
  assert.equal(rows.find(({ path }) => path === 'unused.tex').reachable, false);
});

test('keeps unused label files separate from literal duplicate definitions in the linked document', () => {
  const project = { main: 'paper/main.tex', files: {
    'paper/main.tex': '\\begin{document}\n\\input{parts/notes.txt}\n\\label{shared}\n\\label{duplicate}\\label{duplicate}\n\\end{document}',
    'paper/parts/notes.txt': '\\section{Supplement}\\label{sec:supplement}',
    'paper/unused.tex': '\\label{shared}\n\\label{unused}',
  } };
  const rows = referenceRows(project);
  const active = rows.find(({ name, path }) => name === 'shared' && path === project.main);
  assert.equal(active.duplicate, false);
  assert.throws(() => referenceCommand([active]), /confirmed/);
  const unused = rows.find(({ name }) => name === 'unused');
  assert.equal(unused.reachable, false);
  assert.throws(() => referenceCommand([unused]), /unambiguous/);
  assert(rows.filter(({ name }) => name === 'duplicate').every(({ potentialDuplicate, confirmed }) => potentialDuplicate && !confirmed));
  assert.equal(rows.find(({ name }) => name === 'sec:supplement').reachable, true);
});

test('inserts native number and page references and leaves numbering to the document compiler', () => {
  const entry = { kind: 'ref', name: 'sec:data', reachable: true, duplicate: false, confirmed: true };
  assert.equal(referenceCommand([entry], 'number'), '\\ref{sec:data}');
  assert.equal(referenceCommand([entry], 'page'), '\\pageref{sec:data}');
  assert.equal(referenceCommand([{ kind: 'cite', name: 'smith' }], 'page'), '\\cite{smith}');
  assert.throws(() => referenceCommand([entry], 'unknown'), /number or page/);
  assert.throws(() => referenceCommand([{ ...entry, duplicate: true }], 'page'), /unambiguous/);
});

test('reads balanced multiline heading titles through the same literal-source and formatting helpers', () => {
  const source = '\\section[Short {title}]{First\n\\textbf{second \\emph{part}} \\& last}\n'
    + '\\begin{verbatim}\n\\section{Code example}\n\\end{verbatim}\n\\verb|\\section{Inline sample}|';
  const headings = outline(source);
  assert.equal(headings.length, 1);
  assert.equal(headings[0].line, 1);
  assert.equal(headings[0].title, 'First\nsecond part & last');
  assert.equal(sourceTitle('\\projecttitle{Custom}'), '\\projecttitle{Custom}');
});

test('keeps heading positions across CRLF, UTF-16 characters and masked rows', () => {
  const inline = '😀 \\section{First} then \\subsection{Second}';
  const source = ['', inline, '\\begin{verbatim}', '\\section{Code example}', '\\end{verbatim}',
    '% \\section{Comment}', '', '\\chapter{Third}'].join('\r\n');
  assert.deepEqual(outline(source, { positions: true }), [
    { line: 2, column: 4, type: 'section', title: 'First' },
    { line: 2, column: inline.indexOf('\\subsection') + 1, type: 'subsection', title: 'Second' },
    { line: 8, column: 1, type: 'chapter', title: 'Third' },
  ]);
});

test('reads confirmed label records only from the native root auxiliary graph and checks the native values', () => {
  const project = { main: 'paper/main.tex', files: { 'paper/main.tex': '\\begin{document}\n\\label{live}\n\\end{document}', 'paper/parts/data.tex': '\\label{part}' } };
  const root = '\\gdef\\example{\\StrataCompileReference{fake}{table}{9}{9}{}{1}{False}{current}}\n'
    + '\\StrataCompileReference{live}{section}{1}{ii}{}{2}{Actual heading}{current}\n\\newlabel{live}{{1}{ii}{}{section.1}{}}\n\\@input{parts/data.aux}';
  const child = '\\StrataCompileReference{part}{figure}{2}{3}{parts/data.tex}{1}{Real figure}{current}\n\\newlabel{part}{{2}{3}{}{figure.2}{}}';
  const context = { epoch: 'current', main: '/paper/main.aux', files: { '/paper/main.aux': root, '/paper/parts/data.aux': child,
    '/paper/unused.aux': '\\StrataCompileReference{unused}{table}{8}{8}{}{1}{}{current}\\newlabel{unused}{{8}{8}}' } };
  const result = compiledReferences(context, 'StrataCompileReference', project);
  assert.equal(result.complete, true);
  assert.deepEqual(result.rows.map(({ name, counter, number, page, path }) => ({ name, counter, number, page, path })), [
    { name: 'live', counter: 'section', number: '1', page: 'ii', path: 'paper/main.tex' },
    { name: 'part', counter: 'figure', number: '2', page: '3', path: 'paper/parts/data.tex' },
  ]);
  const mismatch = { epoch: 'current', main: 'main.aux', files: { 'main.aux': '\\StrataCompileReference{bad}{table}{1}{2}{}{1}{}{current}\\newlabel{bad}{{8}{2}}' } };
  assert.equal(compiledReferences(mismatch, 'StrataCompileReference', project).complete, false);
});

test('preserves repeated auxiliary inclusions and rejects cyclic or incomplete reference evidence', () => {
  const project = { main: 'main.tex', files: { 'main.tex': '\\label{duplicate}' } };
  const record = '\\StrataCompileReference{duplicate}{figure}{1}{1}{}{1}{}{current}\\newlabel{duplicate}{{1}{1}}';
  const context = { epoch: 'current', main: 'main.aux', files: { 'main.aux': '\\@input{part.aux}\n\\@input{part.aux}', 'part.aux': record } };
  const proof = compiledReferences(context, 'StrataCompileReference', project);
  assert.equal(proof.complete, true);
  assert.equal(proof.rows.length, 2);
  const rows = referenceRows(project, new Map(), { project, references: proof, log: '' });
  assert.equal(rows.filter(({ confirmed }) => confirmed).length, 2);
  assert(rows.filter(({ confirmed }) => confirmed).every(({ duplicate }) => duplicate));
  assert.throws(() => referenceCommand(rows.filter(({ confirmed }) => confirmed).slice(0, 1)), /unambiguous/);
  assert.equal(compiledReferences({ epoch: 'current', main: 'main.aux', files: { 'main.aux': '\\@input{part.aux}', 'part.aux': '\\@input{main.aux}' } }, 'StrataCompileReference', project).complete, false);
  assert.equal(compiledReferences({ epoch: 'current', main: 'main.aux', files: { 'main.aux': '\\@input{missing.aux}' } }, 'StrataCompileReference', project).complete, false);
  assert.equal(compiledReferences({ ...context, truncated: true }, 'StrataCompileReference', project), null);
});

test('explains actual duplicate auxiliary origins without promoting historical or identical records to current source', () => {
  const project = { main: 'paper/main.tex', files: { 'paper/main.tex': '\\input{parts/a}\\input{parts/b}',
    'paper/parts/a.tex': '\\section{Now}\\label{shared}', 'paper/parts/b.tex': '\\label{renamed}' } };
  const context = { epoch: 'now', main: '/paper/main.aux', files: {
    '/paper/main.aux': '\\@input{parts/a.aux}\n\\@input{parts/b.aux}',
    '/paper/parts/a.aux': '\\StrataCompileReference{shared}{section}{1}{1}{parts/a.tex}{1}{Now}{now}\n\\newlabel{shared}{{1}{1}}',
    '/paper/parts/b.aux': '\\StrataCompileReference{shared}{section}{2}{2}{parts/b.tex}{8}{Old}{before}\n\\newlabel{shared}{{2}{2}}',
  } };
  const proof = compiledReferences(context, 'StrataCompileReference', project);
  const definitions = proof.conflicts[0].definitions;
  assert.deepEqual(definitions.map(({ title }) => title), ['Now', 'Old']);
  assert.deepEqual(definitions.map(({ provenance, sourcePath, sourceLine, auxiliary, auxiliaryLine }) =>
    [provenance, sourcePath, sourceLine, auxiliary, auxiliaryLine]), [
    ['current', 'paper/parts/a.tex', 1, 'paper/parts/a.aux', 2],
    ['retained', 'paper/parts/b.tex', 8, 'paper/parts/b.aux', 2],
  ]);
  const build = { project, references: proof, log: '' };
  const row = referenceRows(project, new Map(), build).find(({ confirmed }) => confirmed);
  assert.equal(row.conflictOrigins[1].provenance, 'retained');
  assert.equal(row.page, ''); assert.equal(row.number, '');
  assert.equal(referenceVerification(project, build), 'conflict');
  assert.equal(referenceVerification({ ...project, files: { ...project.files, 'paper/parts/a.tex': 'Changed' } }, build), 'stale');
  assert.equal(referenceVerification(project, { ...build, references: { complete: false } }), 'incomplete');
  assert.equal(referenceVerification(project, null), 'not-built');
  const identical = compiledReferences({ ...context, files: { ...context.files,
    '/paper/parts/a.aux': context.files['/paper/parts/a.aux'] + '\n\\newlabel{shared}{{1}{1}}',
  } }, 'StrataCompileReference', project);
  assert(identical.conflicts[0].definitions.slice(0, 2).every(({ provenance, sourcePath }) => provenance === 'unknown' && sourcePath === null));
  const skipped = compiledReferences({ ...context, epoch: 'later' }, 'StrataCompileReference', project);
  const skippedRows = referenceRows(project, new Map(), { project, references: skipped, log: '' }).filter(({ name }) => name === 'shared');
  assert(skippedRows.length > 0 && skippedRows.every(({ confirmed, duplicate, conflictOrigins }) => !confirmed && duplicate && conflictOrigins.length === 2));
});

test('previews complete-chapter source changes through unconditional preambles and preserves comments, lines and shared undo', () => {
  const project = { main: 'paper/main.tex', engine: 'pdflatex', files: {
    'paper/main.tex': '\ufeff\\documentclass{article}\r\n\\input{config}\r\n% \\includeonly{example}\r\n\\begin{document}\r\n\\include{parts/a}\r\n\\include{parts/b}\r\n\\end{document}',
    'paper/config.tex': '\\includeonly{\r\nparts/a, % draft\r\n}\r\n',
    'paper/parts/a.tex': 'Current text.', 'paper/parts/b.tex': 'Other text.',
  } };
  const plan = fullDocumentPlan(project);
  assert.deepEqual(plan.restrictions.map(({ path, line }) => [path, line]), [['paper/config.tex', 1]]);
  assert.equal(plan.restrictions[0].insert.split('\r\n').length, 3);
  const doc = new Y.Doc(); putProject(doc, project);
  const files = projectMaps(doc).files;
  const undo = sourceUndoManager(files.get('paper/parts/a.tex'));
  withSourceUndo(undo, [files.get('paper/config.tex')], (origin) => doc.transact(() => {
    applySourceEdit(doc, 'paper/config.tex', project.files['paper/config.tex'], plan.changes['paper/config.tex']);
  }, origin), true);
  assert.equal(fullDocumentPlan(snapshot(doc)).restrictions.length, 0);
  assert.equal(snapshot(doc).files[project.main], project.files[project.main]);
  undo.undo(); assert.equal(snapshot(doc).files['paper/config.tex'], project.files['paper/config.tex']);
  undo.redo(); assert.equal(fullDocumentPlan(snapshot(doc)).restrictions.length, 0);
  undo.destroy(); doc.destroy();
  for (const value of ['\\iffalse\\includeonly{parts/a}\\fi', '\\newcommand{\\draft}{\\includeonly{parts/a}}', '{\\includeonly{parts/a}}']) {
    const guarded = fullDocumentPlan({ ...project, files: { ...project.files, 'paper/config.tex': value } });
    assert.equal(guarded.changes, null); assert.equal(guarded.blocked.length, 1);
  }
});

test('does not confirm carried auxiliary locations from an earlier compilation or malformed optional metadata', () => {
  const project = { main: 'main.tex', files: { 'main.tex': '\\label{live}' } };
  const context = { epoch: 'current', main: 'main.aux', files: { 'main.aux':
    '\\StrataCompileReference{old}{table}{1}{1}{}{1}{Old title}{earlier}\\newlabel{old}{{1}{1}}'
    + '\\StrataCompileReference{live}{section}{1}{2}{}{1}{New title}{current}\\newlabel{live}{{1}{2}}' } };
  const proof = compiledReferences(context, 'StrataCompileReference', project);
  assert.equal(proof.complete, true);
  assert.deepEqual(proof.rows.map(({ name }) => name), ['live']);
  const carried = compiledReferences({ ...context, files: { 'main.aux': context.files['main.aux']
    + '\\StrataCompileReference{live}{section}{2}{3}{}{1}{Earlier title}{earlier}\\newlabel{live}{{2}{3}}' } }, 'StrataCompileReference', project);
  assert.equal(carried.rows.find(({ name }) => name === 'live').duplicate, true);
  const target = referenceRows(project, new Map(), { project, references: carried, log: '' }).find(({ confirmed }) => confirmed);
  assert.equal(target.duplicate, true);
  assert.equal(target.number, ''); assert.equal(target.page, '');
  assert.throws(() => referenceCommand([target]), /unambiguous/);
  assert.equal(compiledReferences(context, 'StrataCompileReference', project,
    [{ message: "LaTeX Warning: Label `unknown' multiply defined." }]).complete, false);
  assert.equal(compiledReferences(context, 'StrataCompileReference', project,
    [{ message: 'LaTeX Warning: There were multiply-defined labels.' }]).complete, false);
  for (const malformed of [{ ...context, epoch: null }, { ...context, main: 17 }, { ...context, directory: 2 }, { ...context, files: null }]) {
    assert.equal(compiledReferences(malformed, 'StrataCompileReference', project), null);
  }
});

test('separates source candidates from fresh compiled targets and never binds a macro call to the nearest inactive definition', () => {
  const source = '\\documentclass{article}\n\\newcommand{\\actual}{\\section{Actual heading}\\label{sec:same}}\n\\begin{document}\n\n\n\\iffalse\n\\section{Inactive heading}\\label{sec:same}\n\\fi\\actual\n\\end{document}';
  const project = { main: 'main.tex', files: { 'main.tex': source, 'hidden.tex': '\\label{sec:same}' } };
  const build = { project: structuredClone(project), log: '', references: { complete: true, rows: [
    { name: 'sec:same', counter: 'section', number: '1', page: '1', path: 'main.tex', line: 8, title: 'Actual heading' },
  ] } };
  const rows = referenceRows(project, new Map(), build);
  const target = rows.find(({ confirmed }) => confirmed);
  assert.equal(target.title, 'Actual heading');
  assert.equal(target.line, 8);
  assert.equal(target.sourceMatch, 'execution');
  assert.equal(target.duplicate, false);
  assert.equal(referenceCommand([target]), '\\ref{sec:same}');
  assert(rows.filter(({ confirmed }) => !confirmed).every(({ verification }) => ['not-compiled', 'unlinked'].includes(verification)));
  const changed = { ...project, files: { ...project.files, 'main.tex': source + '\nA later edit.' } };
  const stale = referenceRows(changed, new Map(), build);
  assert(stale.every(({ confirmed, number, page }) => !confirmed && !number && !page));
  assert.throws(() => referenceCommand(stale.slice(0, 1)), /confirmed/);
});

test('uses actual compiled counters and supports generated keys without inventing a source definition', () => {
  const project = { main: 'main.tex', files: { 'main.tex': '\\begin{document}\n\\begin{equation}\nx=1\\switchcounter\\label{eq:wrong}\n\\end{equation}\n\\generatedsection\n\\end{document}' } };
  const build = { project, log: '', references: { complete: true, rows: [
    { name: 'eq:wrong', counter: 'table', number: '2', page: 'iv', path: 'main.tex', line: 3, title: '' },
    { name: 'sec:generated', counter: 'section', number: '3', page: 'iv', path: 'main.tex', line: 5, title: 'Generated title' },
  ] } };
  const rows = referenceRows(project, new Map(), build);
  assert.equal(rows.find(({ name }) => name === 'eq:wrong').type, 'label');
  assert.equal(rows.find(({ name }) => name === 'eq:wrong').bindingChanged, true);
  const generated = rows.find(({ name }) => name === 'sec:generated');
  assert.equal(generated.type, 'section');
  assert.equal(generated.number, '3');
  assert.equal(generated.page, 'iv');
  assert.equal(generated.line, 5);
  assert.equal(generated.sourceMatch, 'execution');
  assert.equal(referenceCommand([generated], 'page'), '\\pageref{sec:generated}');
  assert(referenceRows(project, new Map(), { ...build, log: 'Label(s) may have changed. Rerun to get cross-references right.' }).every(({ confirmed }) => !confirmed));
});

test('keeps compile-only label instrumentation out of original files and preserves BOM and physical source lines', () => {
  const project = { main: 'main.tex', files: { 'main.tex': '\ufeff% Original header\n\\documentclass{article}\n\\begin{document}Text.\\end{document}',
    'notes.tex': '% StrataCompileReference belongs to this project\n', 'figure.png': new Uint8Array([2, 7, 17]) } };
  const before = structuredClone(project);
  const prepared = instrumentReferenceProject(project);
  assert.deepEqual(project, before);
  assert.equal(prepared.record, 'StrataCompileReferenceX');
  assert(prepared.files['main.tex'].startsWith('\ufeff\\makeatletter'));
  assert.equal(prepared.files['main.tex'].split('\n').length, project.files['main.tex'].split('\n').length);
  assert.equal(prepared.files['notes.tex'], project.files['notes.tex']);
  assert.equal(prepared.files['figure.png'], project.files['figure.png']);
  assert.match(prepared.files['main.tex'], /AddToHook\{begindocument\/end\}/);
});

test('does not inherit a closed conditional title from a same-line source candidate', () => {
  const project = { main: 'main.tex', files: { 'main.tex': '\\begin{document}\n\\iffalse\\section{Inactive}\\label{same}\\fi\\actual\n\\end{document}' } };
  const build = { project, log: '', references: { complete: true, rows: [
    { name: 'same', counter: 'section', number: '1', page: '1', path: 'main.tex', line: 2, title: 'Actual' },
  ] } };
  const row = referenceRows(project, new Map(), build).find(({ confirmed }) => confirmed);
  assert.equal(row.title, 'Actual');
  assert.equal(row.sourceMatch, 'execution');
});

test('plans one plain BibTeX declaration without replacing a journal style or custom setup', () => {
  const main = 'paper/report.tex';
  const body = '\\documentclass{article}\n\\begin{document}\nThe study.\n\\end{document}';
  const files = { [main]: body, 'paper/bib/study.bib': '@book{study, title={Study}}' };
  const project = { main, engine: 'pdflatex', files };
  const locate = (source) => ({ path: main, from: source.indexOf('study.') + 'study'.length });
  const plan = bibliographyLinkPlan(project, ['paper/bib/study.bib'], locate(body));
  assert.equal(plan?.after, '\\bibliographystyle{plain}\n\\bibliography{bib/study}');
  assert.equal(plan.from, body.indexOf('\\end{document}'));
  assert.equal(plan.line, 4);
  const configured = body.replace('\\end{document}', '\\bibliographystyle{abbrv} % journal style\n\\bibliography{old } % keep\n\\end{document}');
  const extended = bibliographyLinkPlan({ ...project, files: { ...files, [main]: configured } }, ['paper/bib/study.bib'], locate(configured));
  assert.equal(extended?.before, '\\bibliography{old }');
  assert.equal(extended.after, '\\bibliography{old,bib/study }');
  assert((configured.slice(0, extended.from) + extended.insert + configured.slice(extended.to))
    .includes('\\bibliographystyle{abbrv} % journal style\n\\bibliography{old,bib/study } % keep'));
  for (const source of [
    body.replace('\\begin{document}', '\\iffalse\n\\usepackage[backend=biber]{biblatex}\n\\fi\n\\begin{document}'),
    body.replace('\\end{document}', '\\begin{thebibliography}{99}\n\\end{thebibliography}\n\\end{document}'),
    body.replace('\\end{document}', '\\iftrue\n\\bibliography{old}\n\\fi\n\\end{document}'),
    body.replace('\\begin{document}', '\\newif\\ifshowrefs\n\\showrefsfalse\n\\begin{document}')
      .replace('\\end{document}', '\\ifshowrefs\n\\bibliographystyle{abbrv}\n\\bibliography{old}\n\\fi\n\\end{document}'),
    body.replace('\\begin{document}', '\\newif\\ifshowrefs\n\\showrefsfalse\n\\begin{document}')
      .replace('\\end{document}', '\\ifshowrefs\n\\bibliographystyle{abbrv}\n\\fi\n\\bibliography{old}\n\\end{document}'),
    body.replace('\\end{document}', '\\newcommand{\\mybib}{\n\\bibliography{old}\n}\n\\end{document}'),
  ]) {
    assert.equal(bibliographyLinkPlan({ ...project, files: { ...files, [main]: source } }, ['paper/bib/study.bib'], locate(source)), null);
  }
  const withFlag = body.replace('\\begin{document}', '\\newif\\ifdraftmode\n\\draftmodefalse\n\\begin{document}\n\\ifdraftmode Draft \\fi');
  assert(bibliographyLinkPlan({ ...project, files: { ...files, [main]: withFlag } }, ['paper/bib/study.bib'], locate(withFlag)));
  assert.equal(bibliographyLinkPlan({ ...project, engine: 'xelatex' }, ['paper/bib/study.bib'], locate(body)), null);
  assert.equal(bibliographyLinkPlan(project, ['paper/bib/study.bib'], { path: 'paper/section.tex', from: 7 }), null);
});

test('links sibling BibLaTeX resources from a reachable chapter and preserves the configured style', () => {
  const main = 'paper/report.tex';
  const chapter = 'paper/sections/results.tex';
  const source = '\\documentclass{article}\n\\input{preamble}\n\\begin{document}\n\\input{sections/results}\n\\printbibliography\n\\end{document}\n';
  const preamble = '\\usepackage[backend=biber,style=authoryear]{biblatex} % original\n\\addbibresource[location=local,label=base]{../library/old.bib}\n';
  const files = { [main]: source, [chapter]: 'An earlier result.\n', 'paper/preamble.tex': preamble,
    'library/old.bib': '', 'library/复核 数据.bib': '@book{study,title={Study}}' };
  const project = { main, engine: 'pdflatex', files };
  const target = { path: chapter, from: 'An earlier result'.length };
  assert.deepEqual([...linkedBibliographies(project)], ['library/old.bib']);
  const plan = bibliographyLinkPlan(project, ['library/old.bib', 'library/复核 数据.bib'], target);
  assert.equal(plan?.path, main);
  assert.equal(plan.from, source.indexOf('\\begin{document}'));
  assert.equal(plan.line, 3);
  assert.equal(plan.after, '\\addbibresource{../library/复核 数据.bib}');
  for (const alteration of [
    { [main]: source.replace('\\input{sections/results}', '\\iffalse\n\\input{sections/results}\n\\fi') },
    { [main]: source.replace('\\input{preamble}\n', '') + '\\input{preamble}' },
    { 'paper/preamble.tex': '\\iffalse\n' + preamble + '\\fi' },
    { 'paper/preamble.tex': preamble.replace('location=local', 'location=remote') },
    { 'paper/preamble.tex': preamble + '\\newcommand{\\addlibrary}[1]{\\addbibresource{#1}}' },
    { [main]: source.replace('\\printbibliography', '\\bibliography{old}') },
  ]) {
    assert.equal(bibliographyLinkPlan({ ...project, files: { ...files, ...alteration } }, ['library/复核 数据.bib'], target), null);
  }
  const withInactiveLink = { ...project, files: { ...files, 'paper/preamble.tex': preamble + '\\iffalse\n' + plan.after + '\n\\fi' } };
  assert(!linkedBibliographies(withInactiveLink).has('library/复核 数据.bib'));
  assert.deepEqual(reviewBibliographyLink(withInactiveLink, ['library/复核 数据.bib'], target), {
    link: null, declarations: [{ path: 'paper/preamble.tex', line: 4, column: 1, length: plan.after.length }],
  });
});

test('extends a main BibTeX declaration from a literal compiled chapter at the citation command', () => {
  const main = 'paper/report.tex', chapter = 'paper/chapters/results.tex', library = 'paper/refs/archive.bib';
  const inclusion = '\\input{chapters/results}';
  const source = '\\documentclass{article}\n\\begin{document}\n' + inclusion +
    '\n\\bibliographystyle{abbrv}\n\\bibliography{refs/local } % keep\n\\end{document}\n';
  const section = 'The result \\cite{archive}.';
  const files = { [main]: source, [chapter]: section, [library]: '@book{archive,title={Archive}}' };
  const project = { main, engine: 'pdflatex', files };
  const slot = citationSlot(section, section, section.indexOf('archive') + 3);
  const target = { path: chapter, from: slot.commandFrom };
  const plan = bibliographyLinkPlan(project, [library], target);
  assert.equal(plan?.path, main);
  assert.equal(plan.after, '\\bibliography{refs/local,refs/archive }');
  assert.equal(source.slice(plan.to, plan.to + 7), ' % keep');
  assert.equal(bibliographyLinkPlan(project, [library], { path: chapter, from: slot.from }), null);
  const selected = source.replace(inclusion, '\\include{chapters/results}')
    .replace('\\begin{document}', '\\includeonly{chapters/results}\n\\begin{document}');
  assert(bibliographyLinkPlan({ ...project, files: { ...files, [main]: selected } }, [library], target));
  for (const changed of [
    source.replace(inclusion, '\\iffalse\n' + inclusion + '\n\\fi'),
    source.replace(inclusion, '\\verb|' + inclusion + '|'),
    source.replace(inclusion, '\\\\input{chapters/results}\n\\iffalse\n' + inclusion + '\n\\fi'),
    source.replace(inclusion, '').replace('\\end{document}', inclusion + '\n\\end{document}'),
    source.replace(inclusion, '\\include{chapters/results}').replace('\\begin{document}', '\\includeonly{someone/else}\n\\begin{document}'),
  ]) {
    assert.equal(bibliographyLinkPlan({ ...project, files: { ...files, [main]: changed } }, [library], target), null);
  }
});

test('counts declarations only in reachable input lines and selected chapters', () => {
  const main = 'main.tex';
  const source = '\\documentclass{article}\n\\input{catalog}\n\\begin{document}\nText \\cite{archive}.\n\\printbibliography\n\\end{document}\n';
  const catalog = '\\usepackage[backend=biber]{biblatex}\n% \\endinput\n\\addbibresource{current.bib}\n' +
    '\\endinput \\addbibresource{same-line.bib}\n\\addbibresource{archive.bib}\n\\input{other}\n';
  const project = { main, engine: 'pdflatex', files: {
    [main]: source, 'catalog.tex': catalog, 'other.tex': '\\addbibresource{other.bib}',
    'current.bib': '', 'same-line.bib': '', 'other.bib': '', 'archive.bib': '@book{archive,title={Archive}}',
  } };
  assert.deepEqual([...linkedBibliographies(project)], ['current.bib', 'same-line.bib']);
  const target = { path: main, from: source.indexOf('\\cite') };
  assert.equal(bibliographyLinkPlan(project, ['archive.bib'], target)?.after, '\\addbibresource{archive.bib}');
  const sameLine = { ...project, files: { ...project.files, 'catalog.tex': catalog.replace('\\endinput ', '\\makeatother\\endinput ') } };
  assert.deepEqual([...linkedBibliographies(sameLine)], ['current.bib', 'same-line.bib']);
  assert.equal(bibliographyLinkPlan(sameLine, ['archive.bib'], target)?.after, '\\addbibresource{archive.bib}');
  for (const uncertain of [
    '\\let\\finishSource=\n\\endinput\n\\addbibresource{same-line.bib}',
    '\\let\\endinput\\relax\n\\endinput\n\\addbibresource{same-line.bib}',
    '\\newif\\ifretired\n\\ifretired\\endinput\\fi\n\\addbibresource{same-line.bib}',
    '\\endinput\\input{other}\n\\addbibresource{same-line.bib}',
  ]) {
    const altered = { ...project, files: { ...project.files,
      'catalog.tex': catalog.replace('\\endinput \\addbibresource{same-line.bib}', uncertain) } };
    assert.deepEqual([...linkedBibliographies(altered)], ['current.bib']);
    assert.equal(bibliographyLinkPlan(altered, ['archive.bib'], target), null);
  }

  const selection = '\\documentclass{report}\n\\includeonly{kept}\n\\begin{document}\n\\include{kept}\n\\include{skipped}\n\\end{document}\n';
  const chapterProject = { ...project, files: { [main]: selection,
    'kept.tex': '\\input{included}\n\\endinput\n\\bibliography{archive}\n',
    'included.tex': '\\bibliography{current}', 'skipped.tex': '\\bibliography{skipped}',
  } };
  assert.deepEqual([...linkedBibliographies(chapterProject)], ['current.bib']);
});

test('reviews collisions across all newly registered bibliography records', () => {
  const main = 'main.tex';
  const source = '\\documentclass{article}\n\\begin{document}\nText \\cite{archive}.\n' +
    '\\bibliographystyle{plain}\n\\bibliography{current}\n\\end{document}\n';
  const biber = source.replace('\\begin{document}',
    '\\usepackage[backend=biber]{biblatex}\n\\addbibresource{current.bib}\n\\begin{document}')
    .replace('\\bibliographystyle{plain}\n\\bibliography{current}', '\\printbibliography');
  const project = { main, engine: 'pdflatex', files: {
    [main]: source, 'current.bib': '@book{localRecord,title={Published}}',
    'archive.bib': '@book{archive,title={Archive}}\n@book{LOCALRecord,title={Another key}}',
    'unused.bib': '@book{localRecord,title={Unused record}}',
    'unique.bib': '@book{unique,title={Unique}}',
  } };
  const target = { path: main, from: source.indexOf('\\cite') };
  assert.deepEqual(reviewBibliographyLink(project, ['archive.bib'], target), {
    link: null, conflict: { key: 'LOCALRecord', locations: [
      { path: 'current.bib', line: 1, column: 7, length: 11, alias: undefined },
      { path: 'archive.bib', line: 2, column: 7, length: 11, alias: undefined },
    ] },
  });
  assert(bibliographyLinkPlan(project, ['unique.bib'], target));
  const withAlias = { ...project, files: { ...project.files, [main]: biber,
    'archive.bib': '@book{archive,title={Archive},ids={unique}}' } };
  const aliasConflict = reviewBibliographyLink(withAlias, ['archive.bib', 'unique.bib'], { ...target, from: biber.indexOf('\\cite') }).conflict;
  assert.equal(aliasConflict.key, 'unique');
  assert(aliasConflict.locations[0].alias);
  for (const { path, line, column, length } of aliasConflict.locations) {
    assert.equal(withAlias.files[path].split('\n')[line - 1].slice(column - 1, column - 1 + length), 'unique');
  }
  assert(bibliographyLinkPlan({ ...withAlias, files: { ...withAlias.files, [main]: source } }, ['archive.bib', 'unique.bib'], target));
  const repeated = { ...project, files: { ...project.files,
    'archive.bib': '@book{archive,title={Archive}}\n@book{Archive,title={Another key}}' } };
  assert.deepEqual(reviewBibliographyLink(repeated, ['archive.bib'], target), {
    link: null, conflict: { key: 'Archive', locations: [
      { path: 'archive.bib', line: 1, column: 7, length: 7, alias: undefined },
      { path: 'archive.bib', line: 2, column: 7, length: 7, alias: undefined },
    ] },
  });
});

test('keeps exact literal key positions and a file-only fallback for damaged bibliography source', () => {
  const path = 'refs/研究.bib';
  const source = '\uFEFF% nearby 😀\r\n@book{\r\n  % a header comment\r\n  study,\r\n' +
    '  title={Title}, ids=" aliasA, \r\n    𠮷𠮷, aliasC "}\r\n';
  const bindings = [...bibliographyKeyBindings(source)];
  assert.deepEqual(bindings.map(({ key, from }) => [key, from, source.slice(from, from + key.length)]),
    ['study', 'aliasA', '𠮷𠮷', 'aliasC'].map((key) => [key, source.indexOf(key), key]));
  const project = { files: { [path]: source } };
  assert.deepEqual(bibliographyEntryLocation(project, path, 'study'), {
    path, line: 4, column: 3, length: 5, alias: undefined,
  });
  const damaged = { files: { [path]: '@book{study, title={Open' } };
  assert.deepEqual(bibliographyEntryLocation(damaged, path, 'study'), { path, alias: undefined });
  const repeated = { files: { [path]: source + '@misc{study, title={Later}}' } };
  assert.deepEqual(bibliographyEntryLocation(repeated, path, 'study'), { path });
  assert.equal(bibliographyEntryLocation(repeated, path, 'study', source.length).line, 7);
});

test('undoes cross-file registration and its bibliography preference together while retaining peer edits', () => {
  const doc = new Y.Doc();
  const partner = new Y.Doc();
  const main = 'main.tex';
  const chapter = 'chapter.tex';
  putProject(doc, { main, engine: 'pdflatex', files: { [main]: 'Preamble\n', [chapter]: 'Body\n' } });
  const { files, settings } = projectMaps(doc);
  const root = files.get(main);
  const section = files.get(chapter);
  const rootUndo = sourceUndoManager(root);
  const chapterUndo = sourceUndoManager(section);
  try {
    doc.transact(() => root.insert(0, '% Main note\n'), visualOrigin);
    const before = snapshot(doc);
    withSourceUndo(chapterUndo, [root, section, settings], (origin) => doc.transact(() => {
      applySourceEdit(doc, main, before.files[main], [{ from: root.length, to: root.length, insert: '\\addbibresource{source.bib}\n' }]);
      applySourceEdit(doc, chapter, before.files[chapter], [{ from: 4, to: 4, insert: ' \\cite{result}' }]);
      settings.set('regenerateBibliography', true);
    }, origin));
    assert.equal(rootUndo.undoStack.length, 1);
    assert.equal(chapterUndo.undoStack.length, 1);
    assert(!sameTypesetting(before, snapshot(doc)));
    Y.applyUpdate(partner, Y.encodeStateAsUpdate(doc));
    const remote = projectMaps(partner).files.get(main);
    remote.insert(remote.length, 'Peer addition.\n');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(partner, Y.encodeStateVector(doc)));
    chapterUndo.undo();
    assert.equal(root.toString(), '% Main note\nPreamble\nPeer addition.\n');
    assert.equal(section.toString(), 'Body\n');
    assert.equal(snapshot(doc).regenerateBibliography, false);
    chapterUndo.redo();
    assert(root.toString().includes('\\addbibresource{source.bib}'));
    assert(section.toString().includes('\\cite{result}'));
    assert.equal(snapshot(doc).regenerateBibliography, true);
    assert.equal(rootUndo.undoStack.length, 1);
  } finally {
    chapterUndo.destroy();
    rootUndo.destroy();
    partner.destroy();
    doc.destroy();
  }
});

test('distinguishes incompatible bibliography files and unresolved citations from other TeX warnings', () => {
  const path = 'paper/main.bbl';
  const format = "Package biblatex Warning: File 'main.bbl' is wrong format version - expected 3.3.";
  const unrelated = "LaTeX Warning: Reference 'missingFigure' on page 1 undefined on input line 7.";
  const context = { bibliographyContext: { control: '<bcf/>' } };
  assert.deepEqual(importedBibliographyIssue({ log: format }, path), { path, kind: 'format' });
  assert.deepEqual(importedBibliographyIssue({ error: "/paper/main.tex:5: Package biblatex Error: File 'main.bbl' not created by biblatex." }, path),
    { path, kind: 'format' });
  assert.equal(importedBibliographyIssue({ log: format.replace('main.bbl', 'sub.bbl') }, path), null);
  assert.equal(importedBibliographyIssue({ ...context, log: unrelated + '\nLaTeX Warning: There were undefined references.' }, path), null);
  const citation = "LaTeX Warning: Citation 'detail2026' on page 1 undefined on input line 8.";
  assert.equal(importedBibliographyIssue({ ...context, log: citation }, path), null);
  const rerun = 'Package biblatex Warning: Please (re)run Biber on the file:';
  assert.equal(importedBibliographyIssue({ ...context, log: rerun }, path), null);
  assert.deepEqual(importedBibliographyIssue({ ...context, log: [citation, citation, unrelated, rerun].join('\n') }, path),
    { path, kind: 'citations', keys: ['detail2026'] });
});

test('requires every named local datasource before offering a bibliography rebuild', () => {
  const main = 'paper/main.tex';
  const path = 'library/复核 资料.bib';
  const part = (name, type = 'file') => '<bcf:datasource type="' + type + '" datatype="bibtex" glob="false">' + name + '</bcf:datasource>';
  const control = (body) => '<bcf:controlfile xmlns:bcf="https://sourceforge.net/projects/biblatex">' + body + '</bcf:controlfile>';
  const named = control(part('../library/复核 资料.bib'));
  const files = { [path]: '@book{result, title={Example}}' };
  assert.deepEqual([...bibliographySources(named, main, files).sources.keys()], [path]);
  assert.deepEqual(bibliographyAvailability(named, { main, files }), { canRebuild: true });
  assert.deepEqual(bibliographyAvailability(control(part('../library/复核 资料.bib') + part('other.bib')), { main, files }),
    { canRebuild: false, missingPath: 'paper/other.bib' });
  assert.equal(bibliographyAvailability(control(part('https://example.test/sources.bib', 'remote')), { main, files }).canRebuild, false);
  assert.equal(bibliographyAvailability(control(''), { main, files }).canRebuild, false);
});

test('keys a reusable Biber output to the exact control file and mounted bibliography bytes', async () => {
  const control = '<bcf:controlfile xmlns:bcf="https://sourceforge.net/projects/biblatex">'
    + '<bcf:datasource type="file" datatype="bibtex" glob="false">refs.bib</bcf:datasource></bcf:controlfile>';
  const input = { base: 'https://example.test/biber-version/', main: 'paper.tex', control,
    files: { 'refs.bib': '@book{example,title={Tidal}}', 'unused.bib': 'Other examples' } };
  const key = await biberDraftKey(input);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(await biberDraftKey({ ...input, files: { 'refs.bib': new TextEncoder().encode(input.files['refs.bib']) } }), key);
  assert.notEqual(await biberDraftKey({ ...input, files: { 'refs.bib': '@book{example,title={Fixed}}' } }), key);
  assert.notEqual(await biberDraftKey({ ...input, control: '\n' + control }), key);
  assert.notEqual(await biberDraftKey({ ...input, main: 'other.tex' }), key);
  assert.notEqual(await biberDraftKey({ ...input, base: input.base + 'changed/' }), key);
  assert.equal(await biberDraftKey({ ...input, files: { 'refs.bib': '\ud800' } }), null);
  await assert.rejects(() => biberDraftKey({ ...input, files: {} }), /could not find refs\.bib/);
  const hash = await biberOutputHash({ bibliography: 'valid', log: '' });
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(await biberOutputHash({ bibliography: 'other', log: '' }), hash);
  assert.equal(await biberOutputHash({ bibliography: '', log: '' }), null);
  assert.equal(await biberOutputHash({ bibliography: '界'.repeat(180_000), log: '' }), null);
});

test('locates the exact rejected external Biber source in a reachable literal declaration', () => {
  const external = 'https://library.example.invalid/field.bib';
  const control = '<bcf:controlfile xmlns:bcf="https://sourceforge.net/projects/biblatex">'
    + '<bcf:datasource type="file" datatype="bibtex" glob="false">' + external + '</bcf:datasource></bcf:controlfile>';
  const main = 'paper/report.tex';
  const preamble = 'paper/preamble.tex';
  const setup = '\\usepackage[backend=biber]{biblatex}\n\\addbibresource{local.bib}\n';
  const declaration = '\\addbibresource[location=remote]{' + external + '}\n';
  const files = { [main]: '\\documentclass{article}\n\\input{preamble}\n\\begin{document}Example.\\end{document}',
    [preamble]: setup + declaration, 'paper/local.bib': '' };
  assert.throws(() => bibliographySources(control, main, files), {
    message: /Biber needs a named local .bib file/, externalBibliographySource: external,
  });
  assert.deepEqual(bibliographyResourceLocation({ main, files }, external), { path: preamble, line: 3 });
  for (const changed of [declaration.repeat(2), '\\iffalse\n' + declaration + '\\fi\n',
    '\\newcommand{\\libraryURL}{' + external + '}\n\\addbibresource[location=remote]{\\libraryURL}\n']) {
    assert.equal(bibliographyResourceLocation({ main, files: { ...files, [preamble]: setup + changed } }, external), null);
  }
});

const sample = {
  title: 'Test project', main: 'doc/main.tex', engine: 'pdflatex',
  files: { 'doc/main.tex': '\\documentclass{article}\n\\begin{document}\n\\input{parts/section}\n\\end{document}\n',
    'doc/parts/section.tex': '\\begin{tabular}{lr}\nSensor & 32 lux \\\\\n\\end{tabular}\n' },
};

test('resolves nested root declarations within imported sources and ignores examples in the document body', () => {
  const main = 'paper/主稿 Draft.tex';
  const code = '\\documentclass{article}\n\\begin{document}Example\\end{document}\n';
  const files = {
    'notes/main.tex': code,
    [main]: code,
    'source/head.tex': '\uFEFF% title\r\n  % !TEX root = "./parts/bridge.tex"\r\nIntroduction.\r\n',
    'source/parts/bridge.tex': "% !TeX root = '..\\..\\paper\\主稿 Draft.tex'\n",
    'source/example.tex': '\\begin{verbatim}\n% !TeX root = ../notes/main.tex\n\\end{verbatim}\n',
  };
  const choice = importedMainChoice(files);
  assert.equal(choice.reason, 'directive');
  assert.equal(choice.main, main);
  assert.equal(choice.evidence.file, 'source/head.tex');
  assert.equal(choice.evidence.line, 2);
  assert.deepEqual(choice.documents, [main, 'notes/main.tex'].sort((a, b) => a.localeCompare(b)));
  assert.equal(importedMainChoice(files, 'notes/main.tex').main, 'notes/main.tex');
  assert.equal(importedMainChoice({ [main]: '% !TeX root = ./主稿 Draft.tex\n' + code }).main, main);
});

test('recognizes only real document classes when a ZIP includes LaTeX examples', async () => {
  const main = 'manuscript/report.tex';
  const chapter = 'manuscript/chapters/examples.tex';
  const files = {
    [main]: String.raw`\documentclass{article}
\begin{document}
\input{chapters/examples}
\end{document}
`,
    [chapter]: String.raw`A literal example is \verb|\documentclass{report}|.
Here follows a commented example.\\% \documentclass{book}
\begin{verbatim}
\documentclass{memoir}
\end{verbatim}
`,
  };
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const [name, contents] of Object.entries(files)) await writer.add(name, new TextReader(contents));
  const archive = await openProjectArchive(new File([await writer.close()], 'examples.zip'), { includeChoice: true });
  assert.equal(archive.choice.reason, 'single');
  assert.equal(archive.choice.main, 'report.tex');
  assert.deepEqual(archive.choice.documents, ['report.tex']);
  assert.equal(archive.files['chapters/examples.tex'], files[chapter]);

  const genuine = String.raw`\documentclass{article}\begin{document}\begin{verbatim}
An actual second manuscript with a literal example.
\documentclass{report}
\end{verbatim}
\end{document}
`;
  const multiple = importedMainChoice({ ...files, 'manuscript/appendix.tex': genuine });
  assert.equal(multiple.main, undefined);
  assert.deepEqual(multiple.documents, ['manuscript/appendix.tex', main]);
  const longerCommand = importedMainChoice({ [main]: files[main], [chapter]: '\\documentclassify' });
  assert.deepEqual(longerCommand.documents, [main]);
});

test('opens LaTeX archives whose chapters quote or disable document classes', async () => {
  const main = 'survey.tex';
  const section = 'parts/notation.tex';
  const manuscript = '\\documentclass{article}\n\\begin{document}\n\\input{parts/notation}\n\\end{document}\n';
  const examples = [
    ['quoted', '\\texttt{\\string % keep reading the same control token\n% a second comment\n\\documentclass} is a LaTeX command.\n'],
    ['disabled', '\\iffalse\n\\ifnum 1=0\\else\\documentclass{letter}\\fi\n\\documentclass{book}\n\\fi\nSurvey notes.\n'],
  ];
  for (const [name, contents] of examples) {
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await writer.add(main, new TextReader(manuscript));
    await writer.add(section, new TextReader(contents));
    const opened = await openProjectArchive(new File([await writer.close()], name + '.zip'), { includeChoice: true });
    assert.equal(opened.choice.reason, 'single', name);
    assert.equal(opened.main, main, name);
    assert.equal(opened.files[section], contents, name);
  }
});

test('retains active LaTeX root classes after a disabled branch and other string tokens', () => {
  const original = '\\documentclass{article}\n\\begin{document}First manuscript.\\end{document}\n';
  const branch = '\\documentclass{report}\n\\begin{document}Second manuscript.\\end{document}\n';
  const selected = [
    '\\iffalse\\documentclass{letter}\\else' + branch + '\\fi',
    '\\iffalse\\ifx xx\\documentclass{letter}\\fi\\fi' + branch,
    '\\string% a quoted control word\n\\iffalse' + branch,
    '\\string\\string' + branch,
    '\\string . ' + branch,
    '\\string\n\n' + branch,
    '\\let\\ifretired = % the token is assigned, not executed\n\\iffalse\n' + branch,
    '\\newcommand{\\ifretired}{\\iffalse}\n' + branch,
    '\\ifdefined\\iffalse\n' + branch.replace('\\begin{document}', '\\fi\\begin{document}'),
    '\\ifx\\iffalse\\iffalse\n' + branch.replace('\\begin{document}', '\\fi\\begin{document}'),
    '\\unless\\iffalse\n' + branch.replace('\\begin{document}', '\\fi\\begin{document}'),
  ];
  for (const second of selected) {
    const choice = importedMainChoice({ 'original.tex': original, 'second.tex': second });
    assert.equal(choice.reason, 'choose', second);
    assert.deepEqual(choice.documents, ['original.tex', 'second.tex'], second);
  }
});

test('opens a split-preamble manuscript instead of its class-only input', async () => {
  const preamble = 'paper/setup/preamble.tex';
  const main = 'paper/survey.tex';
  const other = 'paper/appendix.tex';
  const header = '\\documentclass[11pt]{article}\n\\usepackage{iftex}\n\\RequireXeTeX\n';
  const body = '% !TeX TS-program = XeLaTeX\n\\input{setup/preamble}\n\\begin{document}\nA survey.\n\\end{document}\n';
  const files = { [preamble]: header, [main]: body, 'paper/notes.tex': 'A separate note.\n' };
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const [path, source] of Object.entries(files)) await zip.add('field-survey/' + path, new TextReader(source));
  const opened = await openProjectArchive(new File([await zip.close()], 'field-survey.zip'), { includeChoice: true });
  assert.equal(opened.choice.reason, 'single');
  assert.equal(opened.main, main);
  assert.deepEqual(opened.choice.documents, [main]);
  assert.deepEqual({ ...opened.files }, files);
  const doc = new Y.Doc();
  try {
    putProject(doc, opened);
    assert.equal(snapshot(doc).engine, 'xelatex');
  } finally { doc.destroy(); }

  const second = body.replace('setup/preamble', 'setup/preamble.tex').replace('A survey.', 'An appendix.');
  const both = { ...files, [other]: second };
  const unresolved = importedMainChoice(both);
  assert.equal(unresolved.reason, 'choose');
  assert.equal(unresolved.main, undefined);
  assert.deepEqual(unresolved.documents, [other, main]);
  assert.equal(importedMainChoice(both, other).main, other);
  assert.equal(importedMainChoice(both, preamble).main, preamble);
  const directed = importedMainChoice({ ...both, 'paper/notes.tex': '% !TeX root = setup/preamble.tex\n' });
  assert.equal(directed.reason, 'directive');
  assert.equal(directed.main, preamble);
  const alternate = importedMainChoice({ ...both, 'paper/notes.tex': '% !TeX root = appendix.tex\n' });
  assert.equal(alternate.reason, 'directive');
  assert.equal(alternate.main, other);
});

test('does not infer a split-preamble entry from quoted or skipped inputs or a full document', () => {
  const main = 'paper/survey.tex';
  const preamble = 'paper/setup/preamble.tex';
  const header = '\\documentclass{article}\n';
  const body = '\\input{setup/preamble}\n\\begin{document}Survey\\end{document}\n';
  const files = { [main]: body, [preamble]: header };
  for (const declaration of ['\\verb|\\documentclass{article}|\n', '\\iffalse\\documentclass{article}\\fi\n']) {
    const choice = importedMainChoice({ ...files, [preamble]: declaration });
    assert.equal(choice.main, undefined);
  }
  for (const source of ['\\iffalse\n' + body + '\\fi', '\\begin{verbatim}\n' + body + '\\end{verbatim}\n',
    body.replace('\\input', '\\string\\input'), body.replace('\\end{document}', '% missing end')]) {
    assert.equal(importedMainChoice({ ...files, [main]: source }).main, preamble);
  }
  assert.equal(importedMainChoice({ ...files, [preamble]: header + '\\begin{document}Standalone\\end{document}' }).main, preamble);
  assert.equal(importedMainChoice({ ...files, 'paper/setup/preamble': Uint8Array.of(0x20) }).main, preamble);
});

test('opens a split-preamble manuscript after bounded literal title, author and date groups', async () => {
  const main = 'paper/station.tex';
  const preamble = 'layout/article.tex';
  const input = '\\input{../layout/article}\n';
  const metadata = String.raw`\title{Estuary \textit{survey} \{reference\}} % title comment
\author % comment before the group
{R. Silva \and E. Chan}
\date{}
`;
  const body = '\\begin{document}\nSurvey measurements.\n\\end{document}\n';
  const files = { [main]: input + metadata + body, [preamble]: '\\documentclass{article}\n' };
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const [name, content] of Object.entries(files)) await zip.add('survey records/' + name, new TextReader(content));
  const opened = await openProjectArchive(new File([await zip.close()], 'station.zip'), { includeChoice: true });
  assert.equal(opened.main, main);
  assert.deepEqual(opened.choice.documents, [main]);
  assert.deepEqual({ ...opened.files }, files);
  const multiple = { ...files, 'paper/method.tex': input + '\\title{Methods}\n' + body };
  assert.equal(importedMainChoice(multiple).reason, 'choose');
  assert.equal(importedMainChoice(multiple, preamble).main, preamble);
  assert.equal(importedMainChoice({ ...multiple, 'readme.tex': '% !TeX root = paper/station.tex\n' }).main, main);

  const unsupported = [
    String.raw`\title{Incomplete`, String.raw`\titlefootnote{Different command}`,
    String.raw`\title{One}\iffalse\author{Two}\fi`, String.raw`\title{One}\verb|not metadata|`,
    String.raw`\title{One}\newcommand{\example}{Text}`, '\\title{' + 'L'.repeat(16_384) + '}',
  ];
  for (const prefix of unsupported) {
    assert.equal(importedMainChoice({ ...files, [main]: input + prefix + '\n' + body }).main, preamble);
  }
  assert.equal(importedMainChoice({ ...files, [main]: input + '\\title{' + body + '}' }).main, preamble);
  const longComment = '% ' + 'L'.repeat(16_384) + '\n';
  assert.equal(importedMainChoice({ ...files, [main]: input + longComment + body }).main, main);
});

test('leaves main unselected for contradictory, missing, external, incomplete and cyclic root declarations', () => {
  const complete = '\\documentclass{article}\n\\begin{document}Main\\end{document}\n';
  const bases = { 'paper/main.tex': complete, 'notes/main.tex': complete };
  const choice = importedMainChoice({ ...bases,
    'paper/chapter.tex': '% !TEX root = ./main.tex\nA chapter.',
    'notes/chapter.tex': '% !TEX root = ./main.tex\nAn appendix.',
  });
  assert.equal(choice.main, undefined);
  assert.equal(choice.reason, 'directives');
  assert.deepEqual(choice.suggestions, [
    { main: 'notes/main.tex', file: 'notes/chapter.tex', line: 1 },
    { main: 'paper/main.tex', file: 'paper/chapter.tex', line: 1 },
  ]);
  for (const [extras, problem] of [
    [{ 'paper/chapter.tex': '% !TeX root = ../../outside.tex\n' }, 'outside'],
    [{ 'paper/chapter.tex': '% !TeX root = C:\\other\\main.tex\n' }, 'outside'],
    [{ 'paper/chapter.tex': '% !TeX root = missing.tex\n' }, 'missing'],
    [{ 'paper/chapter.tex': '% !TeX root = fragment.tex\n', 'paper/fragment.tex': 'Only text' }, 'incomplete'],
    [{ 'paper/chapter.tex': '% !TeX root = another.tex\n', 'paper/another.tex': '% !TeX root = chapter.tex\n' }, 'cycle'],
    [{ 'paper/chapter.tex': '% !TeX root = ./main.tex\n% !TeX root = ../notes/main.tex\n' }, 'multiple'],
  ]) {
    const unresolved = importedMainChoice({ ...bases, ...extras });
    assert.equal(unresolved.main, undefined);
    assert.ok(unresolved.problems.some((item) => item.problem === problem));
  }
  assert.equal(importedMainChoice(bases).main, undefined);
});

test('reads a wrapped foreign ZIP and reopens an explicitly chosen main with exact native project paths', async () => {
  const main = 'project/manuscript/main.tex';
  const alternate = 'project/notes/main.tex';
  const document = '\\documentclass{article}\n\\begin{document}Copy\\end{document}\n';
  const files = { [main]: document, [alternate]: document,
    'project/sections/chapter.tex': '% !TEX root = ../manuscript/main.tex\nIntroduction.' };
  const writer = new ZipWriter(new BlobWriter('application/zip'));
  for (const [path, source] of Object.entries(files)) await writer.add(path, new TextReader(source));
  const foreign = await openProjectArchive(new File([await writer.close()], 'external.zip'), { includeChoice: true });
  assert.equal(foreign.choice.main, 'manuscript/main.tex');
  assert.equal(foreign.main, 'manuscript/main.tex');
  assert.equal(foreign.files['sections/chapter.tex'], files['project/sections/chapter.tex']);

  for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
    const native = await exportProject({ files, main: alternate, engine });
    const reader = new ZipReader(new BlobReader(native));
    try {
      await reader.getEntries();
      assert.match(new TextDecoder().decode(reader.comment), /^FellowEra LaTeX project\n/);
    } finally { await reader.close(); }
    const result = await openProjectArchive(new File([native], 'portable.zip'), { includeChoice: true });
    assert.equal(result.choice.reason, 'saved');
    assert.equal(result.main, alternate);
    assert.equal(result.engine, engine);
    assert.deepEqual({ ...result.files }, files);
  }

  const legacy = new ZipWriter(new BlobWriter('application/zip'));
  for (const [path, source] of Object.entries(files)) await legacy.add(path, new TextReader(source));
  const comment = new TextEncoder().encode('Strata LaTeX project\n' + JSON.stringify({ version: 1, main: alternate, engine: 'lualatex' }));
  const old = await openProjectArchive(new File([await legacy.close(comment)], 'old.zip'), { includeChoice: true });
  assert.equal(old.choice.reason, 'saved');
  assert.equal(old.main, 'notes/main.tex');
  assert.equal(old.engine, 'lualatex');
});

function legacyZipFilename(raw, unicodePath) {
  const filename = Buffer.from(raw);
  const options = { useUnicodeFileNames: false, encodeText: (_, type) => type === 'filename' ? filename : undefined };
  if (unicodePath) {
    const field = Buffer.alloc(5);
    field[0] = 1;
    field.writeUInt32LE(crc32(filename), 1);
    options.extraField = new Map([[0x7075, Buffer.concat([field, Buffer.from(unicodePath)])]]);
  }
  return options;
}

async function fileNameFixture(members) {
  const zip = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  for (const [path, contents, nameOptions] of members) {
    await zip.add(path, new BlobReader(new Blob([contents])), { level: 0, ...nameOptions });
  }
  return new File([await zip.close()], 'harbor.zip');
}

test('previews an explicit Japanese ZIP filename selection with authoritative Unicode names and unchanged payloads', async () => {
  const main = 'Report/main.tex';
  const source = '\\documentclass{article}\r\n\\begin{document}港湾\\input{原稿.tex}\\end{document}\r\n';
  const chapter = 'Selected chart datum.\r\n';
  const legacy = legacyZipFilename(Buffer.concat([Buffer.from('Report/'), Buffer.from('8cb48d65', 'hex'), Buffer.from('.tex')]));
  const authoritative = legacyZipFilename(Buffer.concat([Buffer.from('Report/'), Buffer.from([0x82]), Buffer.from('.bin')]), 'Report/記録.bin');
  const attachment = Uint8Array.of(0, 167, 255);
  const file = await fileNameFixture([
    [main, source], ['encoded.tex', chapter, legacy], ['Report/図案.tex', 'UTF-8 name.'],
    ['encoded.bin', attachment, authoritative],
  ]);

  const ordinary = await openProjectArchive(file, { includeChoice: true });
  assert.equal(ordinary.alternateFilenameEncoding, 'shift_jis');
  assert.equal(ordinary.main, 'main.tex');
  assert.equal(ordinary.files['î┤ìe.tex'], chapter.trimEnd() + '\n');
  assert.equal(ordinary.files['原稿.tex'], undefined);

  const chosen = await openProjectArchive(file, { includeChoice: true, filenameEncoding: 'shift_jis' });
  assert.equal(chosen.choice.main, 'main.tex');
  assert.equal(chosen.files['main.tex'], source.replaceAll('\r\n', '\n'));
  assert.equal(chosen.files['原稿.tex'], 'Selected chart datum.\n');
  assert.equal(chosen.files['図案.tex'], 'UTF-8 name.');
  assert.deepEqual(chosen.files['記録.bin'], attachment);
  assert.equal(chosen.alternateFilenameEncoding, undefined);

  const portable = await exportProject({ ...chosen, engine: 'pdflatex' });
  const reopened = await openProjectArchive(new File([portable], 'portable.zip'), { includeChoice: true });
  assert.deepEqual(reopened.files, chosen.files);
  assert.equal(reopened.engine, 'pdflatex');
  assert.equal(reopened.alternateFilenameEncoding, undefined);

  const standard = await fileNameFixture([
    [main, source], ['Report/図案.tex', 'UTF-8 name.'], ['encoded.bin', attachment, authoritative],
  ]);
  const flagged = await openProjectArchive(standard, { includeChoice: true });
  assert.equal(flagged.alternateFilenameEncoding, undefined);
  assert.deepEqual((await openProjectArchive(standard, { filenameEncoding: 'shift_jis' })).files, flagged.files);

  const westernFilename = legacyZipFilename(Buffer.from('Report/Caf\x82Sol.tex', 'latin1'));
  const cremeFilename = legacyZipFilename(Buffer.from('Report/sections/Cr\x8ame.tex', 'latin1'));
  const eleveFilename = legacyZipFilename(Buffer.from('Report/sections/\x90l\x8ave.tex', 'latin1'));
  const markerFilename = legacyZipFilename(Buffer.from('Report/notes/\xc4marker.txt', 'latin1'));
  const western = await fileNameFixture([
    [main, source.replace('原稿.tex', 'sections/Élève.tex')], ['encoded.tex', chapter, westernFilename],
    ['creme.tex', 'Western chapter.\n', cremeFilename], ['eleve.tex', 'The referenced Western chapter.\n', eleveFilename],
    ['marker.txt', 'Border marker.\n', markerFilename],
  ]);
  const conventional = await openProjectArchive(western, { includeChoice: true });
  assert.equal(conventional.files['CaféSol.tex'], 'Selected chart datum.\n');
  assert.equal(conventional.files['sections/Crème.tex'], 'Western chapter.\n');
  assert.equal(conventional.files['sections/Élève.tex'], 'The referenced Western chapter.\n');
  assert.equal(conventional.files['notes/─marker.txt'], 'Border marker.\n');
  assert.equal(conventional.alternateFilenameEncoding, undefined);
  const forced = await openProjectArchive(western, { filenameEncoding: 'shift_jis' });
  assert.equal(forced.files['Caf４ol.tex'], 'Selected chart datum.\n');
  assert.equal(forced.files['sections/Cr確e.tex'], 'Western chapter.\n');
  assert.equal(forced.files['sections/人革e.tex'], 'The referenced Western chapter.\n');
});

test('reports Japanese ZIP filename alternatives only on relevant naming failures', async () => {
  const main = 'Report/main.tex';
  const source = '\\documentclass{article}\n\\begin{document}Calibration\\end{document}\n';
  const chapter = 'A chapter with a unique payload.';
  const trailByte = legacyZipFilename(Buffer.concat([Buffer.from('Report/'), Buffer.from('955c', 'hex'), Buffer.from('/chapter.tex')]));
  const legal = await fileNameFixture([[main, source], ['encoded.tex', chapter, trailByte]]);
  await assert.rejects(openProjectArchive(legal, { includeChoice: true }), (error) =>
    /relative project path/u.test(error.message) && error.alternateFilenameEncoding === 'shift_jis');
  const recovered = await openProjectArchive(legal, { filenameEncoding: 'shift_jis' });
  assert.equal(recovered.files['表/chapter.tex'], chapter);

  const plain = legacyZipFilename(Buffer.concat([Buffer.from('Report/'), Buffer.from('8cb48d65', 'hex'), Buffer.from('.tex')]));
  const apparentDuplicate = await fileNameFixture([
    [main, source], ['encoded.tex', chapter, plain], ['Report/î┤ìe.tex', 'Authoritative Unicode name.'],
  ]);
  await assert.rejects(openProjectArchive(apparentDuplicate, { includeChoice: true }), (error) =>
    /Duplicate archive member/u.test(error.message) && error.alternateFilenameEncoding === 'shift_jis');
  const separated = await openProjectArchive(apparentDuplicate, { filenameEncoding: 'shift_jis' });
  assert.equal(separated.files['原稿.tex'], chapter);
  assert.equal(separated.files['î┤ìe.tex'], 'Authoritative Unicode name.');

  const incomplete = legacyZipFilename(Buffer.concat([Buffer.from('Report/'), Buffer.from([0x82]), Buffer.from('.tex')]));
  const invalid = await fileNameFixture([[main, source], ['encoded.tex', chapter, incomplete]]);
  await assert.rejects(openProjectArchive(invalid, { filenameEncoding: 'shift_jis' }), {
    code: 'zip-filename-encoding', message: 'Some ZIP file names could not be read as Japanese.',
  });

  const standard = await fileNameFixture([[main, source], ['encoded.tex', chapter, plain]]);
  const damaged = Buffer.from(await standard.arrayBuffer());
  const at = damaged.indexOf(chapter);
  assert.ok(at >= 0);
  damaged[at] ^= 1;
  await assert.rejects(openProjectArchive(new File([damaged], 'damaged.zip'), { includeChoice: true }), (error) =>
    /CRC|Invalid signature/iu.test(error.message) && error.alternateFilenameEncoding === undefined);
});

test('reports measured ZIP input and output phases while preserving UTF-8 and binary files', async () => {
  const main = 'main.tex';
  const files = { [main]: '\\documentclass{article}\n\\begin{document}Café\\end{document}\n', 'figure.png': Uint8Array.of(1, 2, 3) };
  const bytes = Buffer.byteLength(files[main]) + files['figure.png'].byteLength;
  const write = [], read = [];
  const zip = await exportProject({ main, engine: 'pdflatex', files }, null, null, { onProgress: (phase) => write.push(phase) });
  const result = await openProjectArchive(new File([zip], 'progress.zip'), { onProgress: (phase) => read.push(phase) });
  assert.deepEqual(write[0], { phase: 'pack', value: 0, max: bytes });
  assert.deepEqual(write.at(-2), { phase: 'pack', value: bytes, max: bytes });
  assert.deepEqual(write.at(-1), { phase: 'finalize' });
  assert.deepEqual(read.slice(0, 2), [{ phase: 'scan' }, { phase: 'extract', value: 0, max: bytes }]);
  assert.deepEqual(read.at(-2), { phase: 'extract', value: bytes, max: bytes });
  assert.deepEqual(read.at(-1), { phase: 'verify' });
  assert.deepEqual({ ...result.files }, files);
});

test('cancels project ZIP generation before finalizing the archive', async () => {
  const signalController = new AbortController();
  const { signal } = signalController;
  const phases = [];
  const source = '\\documentclass{article}\n\\begin{document}Sample\\end{document}';
  const draft = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': source, 'payload.bin': new Uint8Array(512 * 1024),
  } };
  const interrupted = new DOMException('Stopped source ZIP', 'AbortError');
  await assert.rejects(exportProject(draft, null, null, {
    signal, onProgress(event) {
      phases.push(event.phase);
      if (event.phase === 'pack' && event.value) signalController.abort(interrupted);
    },
  }), error => error === interrupted || error.name === 'AbortError');
  assert.equal(signal.aborted, true);
  assert.ok(phases.includes('pack'));
  assert.equal(phases.includes('finalize'), false);
  const retried = await exportProject(draft);
  assert.ok(retried.size > 0);
});

test('reopens a native ZIP at the project limit and refuses excess encoded or expanded bytes', async () => {
  const { register } = await import('node:module');
  const main = 'main.tex';
  const figure = 'figure.png';
  const headings = 'appendix.toc';
  const source = '\\documentclass{article}\n\\begin{document}Calibration\\end{document}\n';
  const image = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGPQAgAALAArzHro5gAAAABJRU5ErkJggg==', 'base64'));
  const headingsText = 'Approved headings\r\n';
  const bytes = Buffer.byteLength(source + headingsText) + image.byteLength;
  const archive = new URL(import.meta.resolve('../src/latex/archive.js'));
  archive.search = 'archive-budget-fixture';
  const project = new URL('project.js?archive-budget-fixture', archive);
  register(new URL('./fixtures/latex-archive-budget-loader.mjs', import.meta.url),
    { data: { archive: archive.href, project: project.href, bytes } });

  const { exportProject: write, openProjectArchive: read } = await import(archive);
  const files = { [main]: source, [figure]: image, [headings]: new TextEncoder().encode(headingsText) };
  const zip = await write({ files, main, engine: 'pdflatex' });
  assert.ok(zip.size > bytes);
  const reopened = await read(new File([zip], 'native.zip'));
  assert.deepEqual({ ...reopened.files }, files);

  // Backups must fit at exactly the same project size, even when one of the
  // inputs is restored after reading the backup's review metadata.
  const notes = [{ path: main, line: 2, body: 'Keep this calibration.' }];
  const { exportLocalDraft: rescue } = await import(archive);
  const draft = { files, main, engine: 'pdflatex' };
  const emergency = new File([await rescue({ files, main }, notes)], 'emergency.zip');
  const restored = await read(emergency);
  assert.equal(restored.engine, draft.engine);
  assert.deepEqual({ ...restored.files }, files);
  assert.equal(restored.comments[0].body, notes[0].body);
  const reviewFiles = { [main]: source, [figure]: image, 'data.bin': files[headings] };
  const review = new File([await write({ ...draft, files: reviewFiles }, notes)], 'review.zip');
  const reviewed = await read(review);
  assert.deepEqual({ ...reviewed.files }, reviewFiles);
  assert.equal(reviewed.comments[0].line, 2);
  const tooLarge = error => error.code === 'project-archive-expanded-limit';
  for (const file of [emergency, review]) {
    await assert.rejects(read(file, { maxExpandedBytes: bytes }), tooLarge);
  }
  await assert.rejects(rescue(draft, [{ ...notes[0], body: 'a'.repeat(2 * 1024 * 1024) }]), /review notes exceed/);

  async function backupWith(metadata, text = headingsText) {
    const writer = new ZipWriter(new BlobWriter('application/zip'));
    await writer.add(main, new TextReader(source));
    await writer.add(figure, new BlobReader(new Blob([image])));
    await writer.add('data.bin', new TextReader(text));
    await writer.add('.strata-review.json', new TextReader(JSON.stringify(metadata)));
    return new File([await writer.close()], 'over.zip');
  }
  const manifest = { version: 1, engine: 'pdflatex', comments: notes, main };
  await assert.rejects(read(await backupWith({})), tooLarge);
  await assert.rejects(read(await backupWith({ ...manifest, main: 'missing.tex' })), tooLarge);
  await assert.rejects(read(await backupWith(manifest, headingsText + 'a')), tooLarge);

  const writer = new ZipWriter(new BlobWriter('application/zip'));
  await writer.add(main, new TextReader(source));
  await writer.add(figure, new BlobReader(new Blob([image])));
  await writer.add(headings, new TextReader(headingsText + 'a'));
  const native = new ZipReader(new BlobReader(zip));
  let comment;
  try {
    await native.getEntries();
    comment = native.comment;
  } finally { await native.close(); }
  const expanded = new File([await writer.close(comment)], 'expanded.zip');
  const envelope = bytes + 1024 * 1024;
  assert.ok(expanded.size < envelope);
  await assert.rejects(read(expanded), /The expanded project is too large/);
  await assert.rejects(read(new File([new Uint8Array(envelope + 1)], 'oversized.zip')), /archive exceeds 97 MiB/);
});

test('projects only verified bundled fonts out of a native ZIP owned-byte limit', async t => {
  const site = 'https://portable.example.test/';
  const archivePins = new Map(await Promise.all(publicFontAssets.map(async asset => [
    asset.path, new Uint8Array(await readFile(new URL('../public/' + asset.source, import.meta.url))),
  ])));
  t.mock.method(globalThis, 'fetch', async url => {
    const asset = publicFontAssets.find(({ source }) => new URL(source, site).href === String(url));
    assert.ok(asset, String(url));
    return new Response(archivePins.get(asset.path));
  });
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: site + 'latex/' } });
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });

  const main = 'paper.tex';
  const files = { [main]: '\\documentclass{article}\n\\begin{document}Sample\\end{document}', 'image.png': Uint8Array.of(1, 2) };
  const ownedBytes = Object.values(files).reduce((total, member) => total + Buffer.byteLength(member), 0);
  const input = { title: 'Portable study', main, engine: 'xelatex', publicFont: publicFontReference, files };
  const blob = await exportProject(input);
  const zip = new File([blob], 'native.zip');
  const verify = { restorePublicFonts: true, maxExpandedBytes: ownedBytes };
  const entries = [];
  const restored = await openProjectArchive(zip, { ...verify, onPublicFontAssets: pins => entries.push(...pins) });
  assert.equal(restored.publicFont, publicFontReference);
  assert.deepEqual({ ...restored.files }, files);
  assert.deepEqual(new Map(entries.map(({ path, bytes }) => [path, bytes])), archivePins);
  await assert.rejects(openProjectArchive(zip, { ...verify, maxExpandedBytes: ownedBytes - 1 }),
    { code: 'project-archive-expanded-limit' });
  await assert.rejects(openProjectArchive(zip, { maxExpandedBytes: ownedBytes }), { code: 'project-archive-expanded-limit' });

  const storageFailure = () => { throw Object.assign(new Error('Browser storage unavailable'), { code: 'public-font-cache' }); };
  const inline = await openProjectArchive(zip, { restorePublicFonts: true, onPublicFontAssets: storageFailure });
  assert.equal(inline.publicFont, undefined);
  assert.equal(inline.bundledFontsInline, true);
  assert.deepEqual(inline.files[publicFontAssets[0].path], archivePins.get(publicFontAssets[0].path));
  await assert.rejects(openProjectArchive(zip, { ...verify, onPublicFontAssets: storageFailure }), { code: 'public-font-cache' });

  const notes = [{ path: main, line: 2, body: 'Confirm the readout.' }];
  const reviewed = new File([await exportProject(input, notes)], 'review.zip');
  const restoredNotes = await openProjectArchive(reviewed, { restorePublicFonts: true });
  assert.equal(restoredNotes.publicFont, publicFontReference);
  assert.deepEqual({ ...restoredNotes.files }, files);
  assert.equal(restoredNotes.comments[0].body, notes[0].body);
  await assert.rejects(openProjectArchive(reviewed, verify), { code: 'project-archive-expanded-limit' });
  const reviewInline = await openProjectArchive(reviewed, { restorePublicFonts: true, onPublicFontAssets: storageFailure });
  assert.equal(reviewInline.bundledFontsInline, true);
  assert.deepEqual(reviewInline.files[publicFontAssets[0].path], archivePins.get(publicFontAssets[0].path));
  assert.equal(reviewInline.comments[0].body, notes[0].body);

  const native = new ZipReader(new BlobReader(blob));
  await native.getEntries();
  const comment = native.comment;
  await native.close();
  const bad = new ZipWriter(new BlobWriter('application/zip'), { level: 0, useWebWorkers: false });
  await bad.add(main, new TextReader(files[main]));
  await bad.add('image.png', new BlobReader(new Blob([files['image.png']])));
  for (const { path } of publicFontAssets) {
    const bytes = archivePins.get(path).slice();
    if (path.endsWith('.otf')) bytes[0] ^= 1;
    await bad.add(path, new BlobReader(new Blob([bytes])));
  }
  const forged = new File([await bad.close(comment)], 'forged.zip');
  let stored = false;
  await assert.rejects(openProjectArchive(forged, { ...verify, onPublicFontAssets: () => { stored = true; } }),
    { code: 'project-archive-font-integrity' });
  assert.equal(stored, false);
});

test('infers the engine of a foreign ZIP without treating printed commands as dependencies', async () => {
  const document = String.raw`\pdfoutput=1
\documentclass{article}
\begin{document}
Harbor workflow bulletin.
\begin{verbatim}
\usepackage{fontspec}
\end{verbatim}
\end{document}
`;
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  await writer.add('field-bulletin/main.tex', new TextReader(document));
  const zip = await writer.close();
  const project = await openProjectArchive(new File([zip], 'field-bulletin.zip'), { includeChoice: true });
  assert.equal(project.choice.reason, 'single');
  assert.equal(project.main, 'main.tex');
  assert.equal(project.files[project.main], document);
  const doc = new Y.Doc();
  try {
    putProject(doc, project);
    assert.equal(snapshot(doc).engine, 'pdflatex');
  } finally { doc.destroy(); }
  assert.equal(engineFor(document.replace('Harbor workflow bulletin.', String.raw`\verb|\directlua{tex.sprint(42)}|`)), 'pdflatex');
  assert.equal(engineFor(document.replace('\\pdfoutput=1\n', '').replace('\\begin{document}', '\\usepackage{fontspec}\n\\begin{document}')), 'xelatex');
  assert.equal(engineFor(document.replace('Harbor workflow bulletin.', String.raw`\directlua{tex.sprint(42)}`)), 'lualatex');
  assert.equal(engineFor('% !TeX program = XeLaTeX\n' + document), 'xelatex');
});

test('retains a selected LuaLaTeX engine and main in a source-only ZIP with unchanged members', async () => {
  const main = 'paper/laboratory-notes.tex';
  const document = '\\documentclass{article}\n\\begin{document}\nA measurement.\n\\end{document}\n';
  const files = {
    'paper/a.tex': document,
    [main]: document,
    'paper/scripts/measure.lua': 'return 6 * 7\n',
  };
  const proof = await exportProject({ main, engine: 'lualatex', regenerateBibliography: true, files });
  const reader = new ZipReader(new BlobReader(proof));
  try {
    const entries = await reader.getEntries();
    assert.deepEqual(entries.map(({ filename }) => filename).sort(), Object.keys(files).sort());
    for (const entry of entries) assert.equal(await entry.getData(new TextWriter()), files[entry.filename]);
  } finally { await reader.close(); }
  const reopened = await openProjectArchive(new File([proof], 'lua.zip'));
  assert.equal(reopened.engine, 'lualatex');
  assert.equal(reopened.main, main);
  assert.equal(reopened.regenerateBibliography, true);
  assert.equal(reopened.files['paper/scripts/measure.lua'], files['paper/scripts/measure.lua']);
  assert.equal(engineFor('  % !TeX TS-program = LuaLaTeX\n' + document), 'lualatex');
  assert.equal(engineFor('\\usepackage{fontspec}\n\\directlua{tex.sprint(42)}'), 'lualatex');
  assert.equal(engineFor('% Show \\directlua as an example\n' + document), 'pdflatex');
  assert.equal(engineFor('% !TeX program = xelatex\n\\directlua{tex.sprint(42)}'), 'xelatex');
});

test('retains an explicit pdfLaTeX bibliography rebuild in a Source ZIP with a matching supplied file', async () => {
  const fixture = (name) => readFile(new URL('./fixtures/latex-biber/' + name, import.meta.url));
  const main = 'main.tex';
  const [source, bibliography, supplied] = await Promise.all([fixture(main), fixture('references.bib'), fixture('main.bbl')]);
  const inputs = {
    [main]: source.toString().replace('style=numeric', 'style=numeric,sorting=none'),
    'references.bib': bibliography.toString(),
  };
  const bbl = new Uint8Array(supplied);
  const files = { ...inputs, 'main.bbl': bbl };
  async function reopen(files, regenerateBibliography) {
    const zip = await exportProject({ files, main, engine: 'pdflatex', regenerateBibliography });
    const archive = await openProjectArchive(new File([zip], 'portable.zip'), { includeChoice: true });
    assert.equal(archive.choice.reason, 'saved');
    assert.equal(archive.main, main);
    assert.equal(archive.engine, 'pdflatex');
    assert.deepEqual({ ...archive.files }, files);
    return archive;
  }
  assert.equal((await reopen(files, true)).regenerateBibliography, true);
  assert.equal((await reopen(files, false)).regenerateBibliography, undefined);
  assert.equal((await reopen({ ...inputs, 'other.bbl': bbl }, true)).regenerateBibliography, undefined);
});

test('source and review archives preserve nested project files and distinguish portable review metadata', async () => {
  const data = { ...sample, regenerateBibliography: true, files: { ...sample.files, 'doc/assets/pixel.png': Uint8Array.from([0, 1, 2, 255]) } };
  const comments = [{ path: 'doc/parts/section.tex', line: 2, body: 'Check value', author: 'Reviewer', resolved: false,
    replies: [{ author: 'Writer', body: 'Updated' }] }];
  const source = await openProjectArchive(new File([await exportProject(data)], 'plain.zip'));
  assert.equal(source.files[source.main], sample.files[sample.main]);
  assert.equal(source.comments, undefined);
  assert.equal(source.regenerateBibliography, undefined);
  const review = await openProjectArchive(new File([await exportProject(data, comments)], 'review.zip'));
  assert.equal(review.main, sample.main);
  assert.equal(review.regenerateBibliography, true);
  assert.deepEqual(review.comments, comments);
  assert.deepEqual(review.files['doc/assets/pixel.png'], data.files['doc/assets/pixel.png']);
});

test('a Source ZIP retains attached build inputs while foreign ZIPs skip generated output', async () => {
  const main = 'paper/main.tex';
  const auxiliary = 'paper/archive-labels.aux';
  const log = 'paper/station.log';
  const headings = 'paper/verified.toc';
  const generated = 'paper/main.synctex.gz';
  const source = '\\documentclass{article}\n\\usepackage{xr}\n\\externaldocument{archive-labels}\n\\begin{document}\\ref{results}\\end{document}\n';
  const inputs = { [auxiliary]: '\\newlabel{results}{{14}{2}}\r\n', [log]: 'Récapitulatif de la station\r\n',
    [headings]: '\\section{Verified headings}\r\n', [generated]: 'Generated output' };
  const encoder = new TextEncoder();
  const files = { [main]: source, ...Object.fromEntries(Object.entries(inputs).map(([path, value]) => [path, encoder.encode(value)])) };
  const native = await exportProject({ main, engine: 'pdflatex', files });
  const reopened = await openProjectArchive(new File([native], 'sources.zip'));
  assert.equal(reopened.main, main);
  assert.deepEqual({ ...reopened.files }, { [main]: source, [auxiliary]: files[auxiliary], [log]: files[log], [headings]: files[headings] });

  for (const marker of [undefined, encoder.encode('Strata LaTeX project\n' + JSON.stringify({
    version: 1, main: 'paper/missing.tex', engine: 'pdflatex', projectPaths: true,
  }))]) {
    const foreign = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await foreign.add(main, new TextReader(source));
    for (const [path, value] of Object.entries(inputs)) await foreign.add(path, new TextReader(value));
    const imported = await openProjectArchive(new File([await foreign.close(marker)], 'foreign.zip'));
    assert.deepEqual({ ...imported.files }, { 'main.tex': source });
  }
});

test('account backups restore attached files without adding private workbooks to ordinary source ZIPs', async () => {
  const main = 'paper/main.tex';
  const files = { [main]: 'Observations' };
  const extensions = ['xlsx', 'XLSM', 'xls', 'blg', 'bcf', 'fls', 'fdb_latexmk', 'synctex', 'synctex.gz'];
  for (const [index, extension] of extensions.entries()) {
    files['paper/測定.' + extension] = Uint8Array.of(0, 13, 10, index, 255);
  }
  const project = { main, files, engine: 'pdflatex' };
  const backup = await exportProject(project, null, null, { backup: true });
  const restored = await openProjectArchive(new File([backup], 'backup.zip'));
  assert.deepEqual({ ...restored.files }, files);
  await assert.rejects(openProjectArchive(new File([backup], 'backup.zip'), { maxExpandedBytes: 20 }),
    { code: 'project-archive-expanded-limit' });
  const source = await exportProject(project);
  const reader = new ZipReader(new BlobReader(source));
  try {
    const names = (await reader.getEntries()).map(entry => entry.filename);
    assert.equal(names.some(name => /\.xls[mx]?$/i.test(name)), false);
  } finally { await reader.close(); }
  const ordinary = await openProjectArchive(new File([source], 'source.zip'));
  assert.deepEqual({ ...ordinary.files }, { [main]: files[main] });
});

test('a Review ZIP restores attached auxiliary inputs with the recorded manuscript and comments', async () => {
  const main = 'paper/main.tex';
  const auxiliary = 'paper/archive-labels.aux';
  const log = 'paper/main.log';
  const headings = 'paper/main.toc';
  const source = '\\documentclass{article}\n\\usepackage{xr}\n\\externaldocument{archive-labels}\n\\begin{document}\\ref{results}\\end{document}\n';
  const labels = '\\newlabel{results}{{14}{2}}\r\n';
  const bytes = new TextEncoder().encode(labels);
  const metadata = { version: 1, main, engine: 'pdflatex', title: 'Field study',
    comments: [{ path: main, line: 3, body: 'Keep the calibration reference.', author: 'Author', resolved: false, replies: [] }] };
  const project = { ...metadata, files: { [main]: source, [auxiliary]: bytes, [log]: Uint8Array.of(1), [headings]: Uint8Array.of(2) } };
  const review = await exportProject(project, metadata.comments);
  const reopened = await openProjectArchive(new File([review], 'field-study.review.zip'), { includeChoice: true });
  assert.equal(reopened.main, main);
  assert.equal(reopened.choice.reason, 'saved');
  assert.equal(reopened.engine, metadata.engine);
  assert.deepEqual(reopened.comments, metadata.comments);
  assert.deepEqual(reopened.files[auxiliary], bytes);
  assert.equal(Object.hasOwn(reopened.files, log), false);
  assert.equal(Object.hasOwn(reopened.files, headings), false);

  const mixed = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await mixed.add(main, new TextReader(source));
  await mixed.add(auxiliary, new TextReader(labels));
  await mixed.add(log, new TextReader('Generated log'));
  await mixed.add(headings, new TextReader('Generated headings'));
  await mixed.add('.strata-review.json', new TextReader(JSON.stringify(metadata)));
  const marker = new TextEncoder().encode('Strata LaTeX project\n' + JSON.stringify({
    version: 1, main, engine: 'pdflatex', projectPaths: true,
  }));
  const conflicting = await openProjectArchive(new File([await mixed.close(marker)], 'mixed.zip'));
  assert.deepEqual({ ...conflicting.files }, { [main]: source, [auxiliary]: bytes });

  for (const incomplete of [{ ...metadata, version: 2 }, { ...metadata, main: 'missing.tex' }, { ...metadata, engine: 'unknown' }]) {
    const foreign = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    await foreign.add(main, new TextReader(source));
    await foreign.add(auxiliary, new TextReader(labels));
    await foreign.add('.strata-review.json', new TextReader(JSON.stringify(incomplete)));
    const imported = await openProjectArchive(new File([await foreign.close()], 'foreign.zip'));
    assert.deepEqual(Object.keys(imported.files), [main]);
  }
});

test('prepares submission files from the current build without changing a supplied bibliography or private review files', async () => {
  const old = new Uint8Array([0xe7, 0xc3, 0x00]);
  const art = new Uint8Array([1, 3, 4, 8]);
  const data = { ...sample, regenerateBibliography: true, files: {
    ...sample.files, 'doc/main.bbl': old, 'doc/figures/chart.png': art,
    'data/study.bib': '@misc{test,title={Bench test}}',
    'worksheet.xlsx': new Uint8Array([1]), '.strata-review.json': JSON.stringify({ private: true }),
  } };
  const generated = '% $ biblatex bbl format version 3.3 $\n\\entry{test}{misc}{}{}';
  const build = { project: data, bibliography: generated, bibliographyCanRebuild: true };
  const plan = submissionPlan(data, build);
  assert.equal(plan.path, 'doc/main.bbl');
  assert.equal(plan.format, '3.3');
  assert.equal(plan.kind, 'generated');
  assert.equal(plan.replacesSupplied, true);
  assert.equal(new TextDecoder().decode(plan.files['doc/main.bbl']), generated);
  assert.equal(data.files['doc/main.bbl'], old);
  assert.equal(Object.hasOwn(plan.files, 'worksheet.xlsx'), false);
  assert.equal(Object.hasOwn(plan.files, '.strata-review.json'), false);

  const portable = await openProjectArchive(new File([await exportProject({ ...data, files: plan.files })], 'submission.zip'));
  assert.equal(portable.main, data.main);
  assert.deepEqual(portable.files['doc/figures/chart.png'], art);
  assert.equal(new TextDecoder().decode(portable.files['doc/main.bbl']), generated);
  assert.equal(portable.comments, undefined);

  const sourcePlan = submissionPlan(data, build, true);
  assert.equal(Object.hasOwn(sourcePlan.files, 'doc/main.bbl'), false);
  assert.equal(sourcePlan.files['data/study.bib'], data.files['data/study.bib']);
  assert.equal(Object.hasOwn(submissionPlan(data, { project: data }).files, 'doc/main.bbl'), false);

  const supplied = { ...data, regenerateBibliography: false };
  const suppliedBuild = { project: supplied, bibliographyRecovery: { path: 'doc/main.bbl' } };
  const broken = submissionPlan(supplied, suppliedBuild);
  assert.equal(broken.needsRecovery, true);
  assert.equal(broken.files['doc/main.bbl'], old);
  assert.equal(submissionPlan(supplied, suppliedBuild, true), null);
  assert.equal(submissionPlan(supplied, { ...suppliedBuild, bibliographyCanRebuild: true }, true).needsRecovery, false);
  assert.equal(submissionPlan(supplied, build), null);
  assert.equal(submissionPlan({ ...data, files: { ...data.files, 'doc/main.tex': 'changed' } }, build), null);

  const upperCase = { ...supplied, files: { ...sample.files, 'doc/main.BBL': old, 'data/study.bib': data.files['data/study.bib'] } };
  const large = generated + '\n' + '% Rendering data\n'.repeat(160_000);
  const newBuild = { project: upperCase, bibliography: large, bibliographyCanRebuild: true };
  const replacement = submissionPlan(upperCase, newBuild);
  assert.equal(replacement.replacesSupplied, true);
  assert.equal(Object.hasOwn(replacement.files, 'doc/main.BBL'), false);
  assert.equal(new TextDecoder().decode(replacement.files['doc/main.bbl']), large);
  assert.ok(await exportProject({ ...upperCase, files: replacement.files }));
  assert.equal(Object.hasOwn(submissionPlan(upperCase, newBuild, true).files, 'doc/main.BBL'), false);
  assert.equal(upperCase.files['doc/main.BBL'], old);
});

test('reopens a compiled submission using its exact included bibliography in pdfLaTeX and LuaLaTeX', async () => {
  const path = 'doc/main.bbl';
  const generated = new TextEncoder().encode('\\begin{thebibliography}{1}\n\\bibitem{current} Current results.\n\\end{thebibliography}\n');
  for (const engine of ['pdflatex', 'lualatex']) {
    const project = { ...sample, engine, regenerateBibliography: true,
      files: { ...sample.files, [path]: new TextEncoder().encode('Older bibliography') } };
    const plan = submissionPlan(project, { project, bibliography: generated, bibliographyCanRebuild: true });
    assert.equal(plan.kind, 'generated');
    const zip = await exportSubmissionZip(project, plan);
    const reopened = await openProjectArchive(new File([zip], 'compiled.submission.zip'));
    assert.equal(reopened.engine, engine);
    assert.equal(reopened.main, project.main);
    assert.notEqual(reopened.regenerateBibliography, true);
    assert.deepEqual(reopened.files[path], generated);
    assert.equal(reopened.files[project.main], project.files[project.main]);
  }
});

test('preserves the working bibliography choice and the ordinary and sources-only ZIPs after a submission', async () => {
  const path = 'doc/main.bbl';
  const input = new TextEncoder().encode('Imported bibliography');
  const sources = '@misc{current,title={Current results}}';
  const project = { ...sample, regenerateBibliography: true,
    files: { ...sample.files, [path]: input, 'doc/references.bib': sources } };
  const build = { project, bibliography: 'Generated bibliography', bibliographyCanRebuild: true };
  const ordinaryBefore = await exportProject(project);
  await exportSubmissionZip(project, submissionPlan(project, build));
  const ordinaryAfter = await exportProject(project);
  const rebuilding = await exportSubmissionZip(project, submissionPlan(project, build, true));
  for (const archive of [ordinaryBefore, ordinaryAfter]) {
    const reopened = await openProjectArchive(new File([archive], 'working-source.zip'));
    assert.equal(reopened.regenerateBibliography, true);
    assert.deepEqual(reopened.files[path], input);
    assert.equal(reopened.files['doc/references.bib'], sources);
  }
  const reopened = await openProjectArchive(new File([rebuilding], 'rebuild.submission.zip'));
  assert.equal(Object.hasOwn(reopened.files, path), false);
  assert.equal(reopened.files['doc/references.bib'], sources);
  assert.equal(project.regenerateBibliography, true);
  assert.equal(project.files[path], input);
});

test('checks actual BibTeX database paths before offering destination-side regeneration', () => {
  const main = 'paper/report.tex';
  const files = { 'paper/bib/primary.bib': '@misc{example}', 'data/副本.bib': '@misc{other}' };
  const first = 'Database file #1: bib/primary.bib';
  const second = 'Database file #2: ../data/副本.bib';
  assert.equal(bibtexSourcesAvailable(first + '\r\n' + second + '\r\n', { main, files }), true);
  assert.equal(bibtexSourcesAvailable(first + '\nDatabase file #2: xampl.bib', { main, files }), false);
  assert.equal(bibtexSourcesAvailable('A TeX log without database lines', { main, files }), false);
});

test('ZIP import rejects duplicate names on case-insensitive filesystems and traversal paths', async () => {
  for (const paths of [['Docs/main.tex', 'Docs/MAIN.tex'], ['main.tex', '../escaped.tex']]) {
    const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
    for (const path of paths) await zip.add(path, new TextReader(sample.files['doc/main.tex']));
    const file = new File([await zip.close()], 'invalid.zip');
    for (const filenameEncoding of [undefined, 'shift_jis']) {
      await assert.rejects(openProjectArchive(file, { filenameEncoding }), /unique name|relative project path|unsafe filename/i);
    }
  }
});

function folderFile(webkitRelativePath, content) {
  return Object.assign(new File([content], webkitRelativePath.split('/').at(-1)), { webkitRelativePath });
}

test('folder review merges separate text changes and advances only paths that were fully reviewed', () => {
  const path = 'chapters/results.tex';
  const before = 'Opening.\n\nOriginal desk text.\n\nStable.\n\nOriginal later text.\n';
  const local = before.replace('Opening.', 'Browser opening.');
  const onDisk = before.replace('Opening.', 'Disk opening.')
    .replace('Original desk text.', 'Revised desk text.').replace('Original later text.', 'Later revision.');
  const previous = { name: 'Report', files: {
    'main.tex': 'Main source', [path]: before, 'figures/chart.png': Uint8Array.of(1), 'old.txt': 'Delete after review',
  } };
  const current = { main: 'main.tex', files: { ...previous.files, [path]: local, 'browser-only.tex': 'Keep this' } };
  const disk = { title: 'Report', files: {
    'main.tex': 'Main source', [path]: onDisk, 'figures/chart.png': Uint8Array.of(2), 'new.txt': 'New text',
  } };
  const comparison = folderReviewInputs(previous, disk, current, { usePrevious: true });
  const proposal = buildReviewProposal(comparison.base, comparison.incoming, current, []);
  assert.equal(proposal.rows.length, 6);
  assert.deepEqual(proposal.rows.filter(({ conflict }) => conflict).map(({ proposed }) => proposed), ['Disk opening.\n']);
  const decisions = new Map(proposal.rows.filter(({ proposed }) => proposed !== 'Later revision.\n')
    .map(({ id, path, conflict }) => [id, { mode: path === 'old.txt' || conflict ? 'keep' : 'accept' }]));
  const result = reviewProposalPlan(current, comparison.incoming, proposal, decisions).draft;
  assert.equal(result.files[path], local.replace('Original desk text.', 'Revised desk text.'));
  assert.equal(result.files['browser-only.tex'], 'Keep this');
  assert.equal(result.files['old.txt'], 'Delete after review');
  assert.deepEqual(result.files['figures/chart.png'], Uint8Array.of(2));
  assert.equal(result.files['new.txt'], 'New text');
  const next = folderReviewBaseline(comparison, proposal, decisions);
  assert.equal(next.files[path], before.replace('Opening.', 'Disk opening.').replace('Original desk text.', 'Revised desk text.'));
  assert.equal(Object.hasOwn(next.files, 'old.txt'), false);
  const repeated = folderReviewInputs(next, disk, result, { usePrevious: true });
  const remainder = buildReviewProposal(repeated.base, repeated.incoming, result, []);
  assert.deepEqual(remainder.rows.map(({ path, proposed }) => [path, proposed]), [[path, 'Later revision.\n']]);
});

test('first folder review keeps browser-only files and a tracked scan protects its active main', () => {
  const current = { main: 'main.tex', files: { 'main.tex': 'Browser version', 'local.txt': 'Keep local', 'chapters/a.tex': 'Same' } };
  const original = { name: 'Report', files: current.files };
  const disk = { title: 'Other report', files: { 'main.tex': 'Folder version', 'chapters/a.tex': 'Same', 'new.tex': 'New' } };
  const untracked = folderReviewInputs(original, disk, current);
  assert.equal(untracked.tracked, false);
  const proposed = buildReviewProposal(untracked.base, untracked.incoming, current, []);
  assert.deepEqual(proposed.rows.map(({ path, conflict }) => [path, conflict]), [['main.tex', true], ['new.tex', false]]);
  const decisions = new Map(proposed.rows.map(({ id, path }) => [id, { mode: path === 'main.tex' ? 'keep' : 'accept' }]));
  const updated = reviewProposalPlan(current, untracked.incoming, proposed, decisions).draft;
  assert.equal(updated.files['local.txt'], 'Keep local');
  assert.equal(updated.files['main.tex'], 'Browser version');
  assert.equal(folderReviewBaseline(untracked, proposed, decisions), null);
  const next = folderReviewBaseline(folderReviewInputs(null, disk, current), proposed, decisions);
  const latest = { title: disk.title, files: { 'new.tex': 'Further external change' } };
  const checked = folderReviewInputs(next, latest, updated, { usePrevious: true });
  assert.equal(checked.heldMain, current.main);
  const refresh = buildReviewProposal(checked.base, checked.incoming, updated, []);
  assert.equal(refresh.rows.some(({ path }) => path === current.main), false);
  const confirmed = new Map(refresh.rows.map(({ id }) => [id, { mode: 'accept' }]));
  const checkpoint = folderReviewBaseline(checked, refresh, confirmed);
  assert.equal(checkpoint.files['main.tex'], 'Folder version');
  assert.equal(Object.hasOwn(checkpoint.files, 'chapters/a.tex'), false);
});

test('matching folder and main names never authorize a changed directory baseline by themselves', () => {
  const files = { 'main.tex': 'Lab A.', 'private.txt': 'Only in the first folder.' };
  const previous = { name: 'paper', files };
  const current = { main: 'main.tex', files };
  const disk = { title: 'paper', files: { 'main.tex': 'Lab B.' } };
  const unconfirmed = folderReviewInputs(previous, disk, current);
  assert.equal(unconfirmed.needsIdentity, true);
  assert.equal(unconfirmed.tracked, false);
  const proposal = buildReviewProposal(unconfirmed.base, unconfirmed.incoming, current, []);
  assert.deepEqual(proposal.rows.map(({ path, conflict }) => [path, conflict]), [['main.tex', true]]);
  const unchanged = folderReviewInputs(previous, { title: 'paper', files }, current);
  assert.equal(unchanged.needsIdentity, false);
  assert.equal(unchanged.tracked, true);
});

test('only the linked identity can reuse its established snapshot when every disk path changed', () => {
  const previous = { name: 'paper', linkId: 'first', files: { 'main.tex': 'Original.', 'old.txt': 'Old.' } };
  const current = { main: 'main.tex', files: { ...previous.files, 'local.txt': 'Local draft.' } };
  const disk = { title: 'paper', files: { 'new.tex': 'New main.' } };
  const check = folderReviewInputs(previous, disk, current, { linkId: 'first' });
  assert.equal(check.needsIdentity, false);
  assert.equal(check.tracked, true);
  assert.equal(check.heldMain, 'main.tex');
  const proposal = buildReviewProposal(check.base, check.incoming, current, []);
  assert.deepEqual(proposal.rows.map(({ path }) => path), ['new.tex', 'old.txt']);
  const chosen = new Map(proposal.rows.map(({ id }) => [id, { mode: 'accept' }]));
  assert.deepEqual(folderReviewBaseline(check, proposal, chosen), {
    name: 'paper', files: { 'main.tex': 'Original.', 'new.tex': 'New main.' }, linkId: 'first',
  });

  const other = folderReviewInputs(previous, { ...disk, files: { 'main.tex': 'Other.' } }, current, { linkId: 'second' });
  assert.equal(other.tracked, false);
  assert.equal(other.needsIdentity, false);
  const separate = buildReviewProposal(other.base, other.incoming, current, []);
  assert.deepEqual(separate.rows.map(({ path, conflict }) => [path, conflict]), [['main.tex', true]]);
  const remembered = folderReviewBaseline(other, separate, new Map([[separate.rows[0].id, { mode: 'keep' }]]));
  assert.deepEqual(remembered, { name: 'paper', files: { 'main.tex': 'Other.' }, linkId: 'second' });

  const oneTime = folderReviewInputs(previous, { ...disk, files: { 'main.tex': 'Other.' } }, current, { external: true });
  assert.equal(oneTime.tracked, false);
  assert.equal(oneTime.needsIdentity, false);
  assert.equal(folderReviewBaseline(oneTime, separate, new Map([[separate.rows[0].id, { mode: 'accept' }]])), null);
});

test('file, folder and archive intake preserve binary data and editable tables in the same project', async () => {
  const main = '\\documentclass{article}\n\\begin{document}Study\\end{document}\n';
  const samples = {
    'main.tex': main,
    '測定-é.dat': Uint8Array.of(0, 13, 10, 67, 13, 42, 0),
    'Échantillons.DAT': Uint8Array.of(239, 187, 191, 0, 13, 10),
    'trace.dat': Uint8Array.of(255, 0, 127, 1),
    'raw.dat': Uint8Array.of(255, 13, 192, 175, 126),
    'reading.dat': Uint8Array.of(1, 13, 10, 2, 13, 3),
    'columns.dat': 'first\tsecond\n1\t2\n',
    'notes.dat': 'time,café,東京\r\n10,1,2\r\n',
  };
  const expected = { ...samples, 'notes.dat': 'time,café,東京\n10,1,2\n' };
  const direct = await localFiles(Object.entries(samples).map(([path, data]) => new File([data], path)));
  const folder = await openProjectFolder({ files: Object.entries(samples).map(([path, data]) => folderFile('Study/' + path, data)) });
  for (const files of [direct, folder.files]) {
    assert.deepEqual({ ...files }, expected);
    const zip = await exportProject({ main: 'main.tex', files });
    const reopened = await openProjectArchive(new File([zip], 'Study.zip'));
    assert.deepEqual({ ...reopened.files }, expected);
  }
});

test('project imports explain both UTF-8 conversion and a literal Latin-1 inputenc declaration', async () => {
  const name = 'quay-notice.tex';
  const declaration = '\\usepackage[latin1]{inputenc}';
  const source = ['\\documentclass{article}', declaration, '\\begin{document}', 'Café', '\\end{document}'].join('\n');
  const legacy = Buffer.from(source, 'latin1');
  const corrected = source.replace('[latin1]', '[utf8]');
  const single = async (bytes) => (await localFiles([new File([bytes], name)]))[name];
  const folder = async (bytes) => (await openProjectFolder({ files: [folderFile('Notice/' + name, bytes)] })).files[name];
  async function archive(bytes) {
    const writer = new ZipWriter(new BlobWriter('application/zip'));
    await writer.add(name, new BlobReader(new Blob([bytes])), { useWebWorkers: false });
    const zip = await writer.close();
    return (await openProjectArchive(new File([zip], 'Notice.zip'))).files[name];
  }

  const message = 'Open quay-notice.tex with its original encoding and save a UTF-8 copy. ' +
    'If this inputenc declaration applies, change [latin1] to [utf8] in the copy before importing.';
  const error = { code: 'latin1-inputenc', path: name };
  const generic = { message: 'Save this text file as UTF-8 before importing: ' + name };
  for (const read of [single, archive, folder]) {
    await assert.rejects(read(legacy), { ...error, ...generic });
    assert.equal(await read(source), source);
    assert.equal(await read(corrected), corrected);
  }
  assert.equal(formatProjectEncodingError(error, (_, english, { path }) => english.replace('{path}', () => path)), message);
  assert.equal(formatProjectEncodingError(error, (chinese, _, { path }) => chinese.replace('{path}', () => path)),
    '请按原编码打开“quay-notice.tex”，另存一份 UTF-8 副本。若此 inputenc 声明生效，请先将副本中的选项 [latin1] 改为 [utf8]，再导入。');

  assert.equal(formatProjectEncodingError(generic, () => assert.fail('Translated an unrelated error')), undefined);
  const unusual = 'فصل\u2069\u202e.tex';
  for (const code of ['project-text-encoding', 'project-bibtex-encoding', 'latin1-inputenc']) {
    const failure = { code, path: unusual };
    const notice = formatProjectEncodingError(failure, (_, english, values) => english.replace('{path}', values?.path));
    assert.ok(notice.includes('فصل⟨U+2069⟩⟨U+202E⟩.tex'));
    assert.ok(!notice.includes('\u202e'));
    assert.equal(failure.path, unusual);
  }
  for (const read of [single, archive, folder]) {
    await assert.rejects(read(Uint8Array.of(0xff)), failure => {
      assert.equal(failure.message, generic.message);
      assert.equal(formatProjectEncodingError(failure, (_, english) => english),
        '\u2068' + name + '\u2069 · The text encoding could not be read. Save the file as UTF-8 and try again.');
      return true;
    });
  }
  await assert.rejects(single(Buffer.from(source.replace(declaration, '% ' + declaration), 'latin1')), generic);
});

test('folder intake removes only the selected directory and suggests a complete document', async () => {
  const source = '\\documentclass{article}\r\n\\begin{document}Study\\end{document}\r\n';
  const figure = Uint8Array.of(8, 3, 1);
  const files = [
    folderFile('Field study/main.tex', '% \\documentclass{report}\r\nPartial text.'),
    folderFile('Field study/paper/chapters/结果.tex', 'Results.'),
    folderFile('Field study/paper/report.tex', source),
    folderFile('Field study/paper/report.bbl', figure),
    folderFile('Field study/paper/report.aux', 'generated'),
    folderFile('Field study/paper/.git/objects/blob', 'data'),
    folderFile('Field study/paper/.git/config', 'settings'),
    folderFile('Field study/.strata-review.json', '{}'),
  ];
  const project = await openProjectFolder({ files });
  assert.equal(project.title, 'Field study');
  assert.equal(project.main, 'paper/report.tex');
  assert.deepEqual(project.documents, ['paper/report.tex']);
  assert.deepEqual(project.paths, ['main.tex', 'paper/report.tex', 'paper/chapters/结果.tex']);
  assert.equal(project.excluded, 3);
  assert.equal(project.files[project.main], source.replaceAll('\r\n', '\n'));
  assert.deepEqual(project.files['paper/report.bbl'], figure);
  assert.equal(project.files['paper/chapters/结果.tex'], 'Results.');
  const oneSubfolder = await openProjectFolder({ files: files.slice(1, 4) });
  assert.equal(oneSubfolder.main, 'paper/report.tex');
  assert.deepEqual(Object.keys(oneSubfolder.files), ['paper/chapters/结果.tex', 'paper/report.tex', 'paper/report.bbl']);
});

test('folder intake skips ignored trees, handles directory batches and rejects invalid selections before opening', async () => {
  const entry = {
    name: 'Dropped', isDirectory: true,
    createReader() {
      const batches = [
        [{ name: 'node_modules', isDirectory: true, createReader: () => assert.fail('Traversed an excluded directory') }],
        [{ name: 'main.tex', isFile: true, file: (receive) => receive(new File(['A'], 'main.tex')) }],
        [],
      ];
      return { readEntries: (receive) => receive(batches.shift()) };
    },
  };
  const project = await openProjectFolder({ entry });
  assert.equal(project.main, 'main.tex');
  assert.equal(project.files['main.tex'], 'A');
  assert.equal(project.excluded, 1);
  await assert.rejects(openProjectFolder({ entry, mixed: true }), /one project folder/i);
  await assert.rejects(openProjectFolder({ entry }, AbortSignal.abort()), { name: 'AbortError' });
  for (const [paths, message] of [
    [['Picked/main.tex', 'Other/file.tex'], /one project folder/i],
    [['Picked/../file.tex'], /relative project path/i],
    [['Picked/main.tex', 'Picked/MAIN.tex'], /unique name/i],
    [Array.from({ length: 385 }, (_, i) => 'Picked/part' + i + '.tex'), /at most 384/i],
  ]) {
    await assert.rejects(openProjectFolder({ files: paths.map((path) => folderFile(path, 'Text')) }), message);
  }
  await assert.rejects(openProjectFolder({ files: [folderFile('Picked/main.tex', Uint8Array.of(255))] }), /UTF-8/);
});

test('comment anchors follow edits and confirmed source edits reject a stale snapshot', () => {
  const doc = new Y.Doc();
  putProject(doc, sample);
  const path = 'doc/parts/section.tex';
  const anchor = anchorComment(doc, path, 2);
  projectMaps(doc).files.get(path).insert(0, '% Leading note\n');
  assert.deepEqual(commentLocation(doc, anchor), { path, line: 3 });
  assert.throws(() => applySourceEdit(doc, path, sample.files[path], []), /source changed/i);
  const source = snapshot(doc).files[path];
  const from = source.indexOf('32 lux');
  applySourceEdit(doc, path, source, [{ from, to: from + 6, insert: '50 lux' }]);
  assert.match(snapshot(doc).files[path], /Sensor & 50 lux/);
  doc.destroy();
});

test('keeps detached review threads, replies and status in Review ZIPs before and after path reuse', async (t) => {
  const path = 'parts/findings.tex';
  const id = 'a'.repeat(48);
  const replyId = 'b'.repeat(48);
  const note = { id, path, line: 2, body: 'Check the sampling formula.', author: 'Advisor', resolved: true };
  const reply = { id: replyId, body: 'I checked the original formula.', author: 'Writer' };
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { title: 'Sampling', main: 'main.tex', files: { 'main.tex': 'Report', [path]: 'Introduction\nOriginal formula\n' }, comments: [note] });
  const { files, comments, commentReplies } = projectMaps(doc);
  commentReplies.set(replyId, { thread: id, body: reply.body, author: reply.author });
  files.get(path).insert(0, 'New header\n');
  const anchors = fileCommentAnchors(doc, new Set([path]));
  doc.transact(() => {
    files.delete(path);
    reanchorFileComments(doc, anchors);
  });

  const detached = { ...note, line: 3, sourceUnavailable: true, replies: [reply] };
  for (const replacement of [undefined, 'Independent chapter\nOther method\nNew figure\n']) {
    if (replacement !== undefined) addFiles(doc, { [path]: replacement });
    assert.deepEqual(commentLocation(doc, comments.get(id)), { path, line: 3, sourceUnavailable: true });
    assert.deepEqual(captureReviewAnchors(doc), []);
    const zip = await exportProject(snapshot(doc), exportReviews(doc, true));
    const reopened = await openProjectArchive(new File([zip], 'sampling.review.zip'));
    assert.deepEqual(reopened.comments, [detached]);
    const copy = new Y.Doc();
    t.after(() => copy.destroy());
    putProject(copy, reopened);
    assert.equal(snapshot(copy).files[path], replacement);
    assert.deepEqual(exportReviews(copy, true), [detached]);
    assert.equal(projectMaps(copy).comments.get(id).anchor, undefined);
    assert.equal(projectMaps(copy).comments.get(id).sourceId, undefined);
  }
});

test('reattaches a review anchor only when an explicit full-file restore proves its source identity', (t) => {
  const id = 'd'.repeat(48);
  const replacementThread = 'e'.repeat(48);
  const path = 'parts/findings.tex';
  const source = 'Heading\nOriginal sampling formula\nTail\n';
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { title: 'Sampling', main: 'main.tex', files: { 'main.tex': 'Report', [path]: source },
    comments: [{ id, path, line: 2, body: 'Check the formula.', author: 'Advisor', resolved: false }] });
  const saved = { ...snapshot(doc), reviewAnchors: captureReviewAnchors(doc) };
  assert.equal(saved.reviewAnchors.length, 1);
  const deletion = { ...saved, id: 'known-origin', reason: 'before-delete', detail: path };
  const oldPoint = { ...deletion, id: 'legacy-point', reviewAnchors: undefined };
  const retained = addRecoveryPoint([oldPoint], deletion);
  assert.deepEqual(retained, [deletion, oldPoint]);
  assert.equal(addRecoveryPoint(retained, { ...deletion, id: 'same-proof' }), retained);
  const { files } = projectMaps(doc);
  const beforeDelete = fileCommentAnchors(doc, new Set([path]));
  doc.transact(() => {
    files.delete(path);
    reanchorFileComments(doc, beforeDelete);
  });
  addFiles(doc, { [path]: 'Different context\nNew measurement\nOther tail\n' });

  const reopened = new Y.Doc();
  t.after(() => reopened.destroy());
  Y.applyUpdate(reopened, Y.encodeStateAsUpdate(doc));
  const { comments, files: currentFiles } = projectMaps(reopened);
  comments.set(id, { ...comments.get(id), resolved: true });
  const assertDetached = () => assert.deepEqual(commentLocation(reopened, comments.get(id)), { path, line: 2, sourceUnavailable: true });
  const restore = (version, choices, reviewAnchors, undo) => restoreRevision(reopened, {
    ...restorationPlan(version, snapshot(reopened), choices), reviewAnchors,
  }, undo);
  const counterpart = new Y.Doc();
  t.after(() => counterpart.destroy());
  putProject(counterpart, { ...saved, comments: [{ id, path, line: 2, body: 'Check the formula.' }] });
  assert.equal(restore(saved, [{ path }], captureReviewAnchors(counterpart)), true);
  assertDetached();

  const current = 'Different context\nNew measurement\nOther tail\n';
  currentFiles.get(path).delete(0, source.length);
  currentFiles.get(path).insert(0, current);
  const [group] = versionFileDiff(source, current);
  assert.equal(restore(saved, [{ path, group }], saved.reviewAnchors), true);
  assertDetached();

  comments.set(replacementThread, { ...anchorComment(reopened, path, 2), body: 'About the replacement.', resolved: true });
  currentFiles.get(path).insert(0, 'Different preamble\n');
  const preRestore = snapshot(reopened).files[path];
  const undo = sourceUndoManager(currentFiles.get(path));
  t.after(() => undo.destroy());
  assert.equal(restore(saved, [{ path }], saved.reviewAnchors, undo), true);
  assert.deepEqual(commentLocation(reopened, comments.get(id)), { path, line: 2 });
  assert.equal(comments.get(id).resolved, true);
  assert.deepEqual(commentLocation(reopened, comments.get(replacementThread)), { path, line: 3, sourceUnavailable: true });
  assert.equal(comments.get(replacementThread).body, 'About the replacement.');
  assert.equal(comments.get(replacementThread).resolved, true);
  undo.undo();
  assertDetached();
  assert.equal(snapshot(reopened).files[path], preRestore);
  assert.deepEqual(commentLocation(reopened, comments.get(replacementThread)), { path, line: 3 });
  undo.redo();
  assert.equal(snapshot(reopened).files[path], source);
  assert.deepEqual(commentLocation(reopened, comments.get(replacementThread)), { path, line: 3, sourceUnavailable: true });
  const later = 'f'.repeat(48);
  comments.set(later, { ...anchorComment(reopened, path, 2), body: 'After recovery.' });
  assert.equal(captureReviewAnchors(reopened).find(({ id }) => id === later).sourceId, saved.reviewAnchors[0].sourceId);
  currentFiles.get(path).insert(0, 'New leading line\n');
  assert.deepEqual(commentLocation(reopened, comments.get(id)), { path, line: 3 });
  assert.equal(currentFiles.get(path).toString().split('\n')[2], 'Original sampling formula');
});

test('visual text edits preserve table separators and require one matching source region', () => {
  const path = 'doc/parts/section.tex';
  const files = sample.files;
  const positions = [{ path, line: 2, score: 0, vertical: 0, horizontal: 0 }];
  const target = visualTarget(files, positions, '32 lux');
  assert.equal(files[path].slice(target.from, target.to), '32 lux');
  assert.equal(texEscape('42% & more'), '42\\% \\& more');
  assert.equal(visualTarget({ [path]: files[path].replace('Sensor', '32 lux') }, positions, '32 lux'), null);
  assert.equal(visualTarget({ [path]: files[path].replace('32 lux', '$32$') }, positions, '32'), null);
});

test('visual edits preserve index entries at the end of a mapped paragraph', () => {
  const path = 'parts/notes.tex';
  const position = [{ path, line: 2, score: 0, vertical: 0, horizontal: 0 }];
  const entries = '\\index[terms]{Calibration@{\\itshape Calibration}} \\index{Testing}';
  const source = 'Stable calibration phrase.' + entries + '% retain entry\n\\par';
  const target = visualTarget({ [path]: source }, position, 'Stable calibration phrase.');
  assert.equal(source.slice(target.from, target.to), 'Stable calibration phrase.');
  assert.equal(source.slice(target.to), entries + '% retain entry\n\\par');
  const mixed = 'Stable ' + entries + 'calibration phrase.\n\\par';
  assert.equal(visualTarget({ [path]: mixed }, position, 'Stable calibration phrase.'), null);
});

test('preview prose normalizes repeated spaces while multiline cells keep their source separators', () => {
  const path = 'main.tex';
  const at = (line) => [{ path, line, score: 0, vertical: 0, horizontal: 0 }];
  const patch = literalReplacement({ kind: 'paragraph' }, '  Initial\tvalue\nNext line.');
  assert.equal(patch, String.raw`\ {}Initial value\newline{}Next line.`);
  assert.equal(visualTarget({ [path]: patch }, at(1), 'Next line.').text, ' Initial value\nNext line.');
  const cell = literalReplacement({ kind: 'cell' }, '10 & 11\n12%');
  const source = '\\begin{tabular}{ll}\nLabel & ' + cell + ' \\\\\n\\end{tabular}';
  assert.equal(visualTarget({ [path]: source }, at(2), '12%').text, '10 & 11\n12%');
});

test('inline carets use the printed text boundary within the confirmed authored line', () => {
  assert.equal(inlineTextCaret('甲乙丙丁\n继续写作。', '继续写作。', 1), 6);
  const spaced = '先写\n  Red   field';
  assert.equal(inlineTextCaret(spaced, 'Red field', 0), spaced.indexOf('Red'));
  assert.equal(inlineTextCaret(spaced, 'Red field', 3), spaced.indexOf('Red') + 3);
  assert.equal(inlineTextCaret(spaced, 'Red field', 4), spaced.indexOf('field'));
  assert.equal(inlineTextCaret('oﬀice', 'office', 3), 2);

  const repeated = 'Intro\nTwin line\nTwin line\nEnd';
  assert.equal(inlineTextCaret(repeated, 'Twin line', 4), null);
  assert.equal(inlineTextCaret(repeated, 'Twin line', 4, () => 3), null);
  assert.equal(inlineTextCaret(repeated, 'Twin line', 4, () => 2), repeated.lastIndexOf('Twin line') + 4);
  assert.equal(inlineTextCaret(repeated, 'Twin line', 11, () => 2), null);
});

test('formula selection keeps complete displays and handles ambiguous inline source', () => {
  const path = 'main.tex';
  const at = (line, column = 0, offsetLine = false) => ({ path, line, column, offsetLine, score: 0, vertical: 0, horizontal: 0 });
  const input = String.raw`Text before \[ a = 17 \] after.
% \begin{equation} This is a comment
\begin{align}
x & = 25\\
y & = 52
\end{align}
In prose $m=4$ and $n=5$.
\begin{verbatim}
\[not mathematics\]
\end{verbatim}`;
  const files = { [path]: input };
  assert.equal(formulaTarget(files, [at(1)]), null);
  assert.equal(formulaTarget(files, [at(1, 0, true)]).text, '\\[ a = 17 \\]');
  assert.equal(formulaTarget(files, [at(3)]), null);
  assert.equal(formulaTarget(files, [at(6)]).text, String.raw`\begin{align}
x & = 25\\
y & = 52
\end{align}`);
  assert.equal(formulaTarget(files, [at(7)]), null);
  assert.equal(formulaTarget(files, [at(7, 11)]).text, '$m=4$');
  assert.equal(formulaTarget(files, [at(9)]), null);
});

test('reopens a native figure with its exact width, project asset and escaped caption', () => {
  const main = 'paper/report.tex', chapter = 'paper/sections/results.tex', asset = 'media/calibration plot.png';
  const snippet = figureSource('../media/calibration plot.png', 'Results & error_1 at 25%', 'fig:plot', 0.333351);
  const source = '\\section{Results}\n' + snippet + '\nNeighboring prose.';
  const project = { main, files: { [main]: '\\documentclass{article}\n\\begin{document}\n\\input{sections/results}\n\\end{document}', [chapter]: source, [asset]: new Uint8Array([1, 2, 3]), 'sample.pdf': new Uint8Array([4]), 'not-an-image.png': 'Text' } };
  for (let line = 2; line <= snippet.split('\n').length + 1; line++) {
    const target = generatedFigure(project, { path: chapter, line });
    assert.equal(target.asset, asset);
    assert.equal(target.width, 0.333351);
    assert.equal(target.caption, 'Results & error_1 at 25%');
    assert.equal(source.slice(target.from, target.to), snippet);
    const plan = figurePlan(project, { asset, caption: target.caption, label: target.label, width: target.width }, null, target);
    assert.equal(plan.changes[chapter][0].insert, snippet);
  }
  assert.deepEqual(projectImages(project), [asset, 'sample.pdf']);
  assert.equal(generatedFigure({ ...project, files: { ...project.files, [chapter]: source.replace('width=', 'angle=90,width=') } }, { path: chapter, line: 4 }), null);
  assert.equal(generatedFigure({ ...project, files: { ...project.files, [chapter]: '\\begin{verbatim}\n' + snippet + '\n\\end{verbatim}' } }, { path: chapter, line: 4 }), null);
});

test('maps a generated image through its scaled SyncTeX box without expanding to the intrinsic picture or blank page', () => {
  const source = '\\documentclass{article}\n\\begin{document}\n' + figureSource('figure.png', 'Results', 'fig:results', 0.8) + '\n\\end{document}';
  const project = { main: 'main.tex', files: { 'main.tex': source, 'figure.png': new Uint8Array([1]) } };
  const anchors = figureAnchors(project);
  const scale = (value) => Math.round(value * 65781.76);
  const box = (width, height) => '(1,5:' + scale(100) + ',' + scale(200) + ':' + [width, height, 0].map(scale).join(',');
  const sync = ['SyncTeX Version:1', 'Input:1:main.tex', 'Unit:1', 'Magnification:1000', '{1', box(160, 80), box(240, 120), '}', 'Postamble:'].join('\n');
  const map = parseSyncTeX(sync, project.files, project.main, null, anchors);
  assert.equal(map.figureBoxes.length, 1);
  assert(Math.abs(map.figureBoxes[0].right - 260) < 0.001);
  assert(Math.abs(map.figureBoxes[0].top - 120) < 0.001);
  assert.equal(sourceCandidates(map, 1, 150, 150)[0].kind, 'figure');
  assert(!sourceCandidates(map, 1, 300, 150).some(({ kind }) => kind === 'figure'));
  assert.equal(pdfLocation(map, 'main.tex', 5).kind, 'figure');
});

test('instruments only supported figures in temporary XeLaTeX inputs and identifies rendered instances without changing source lines', () => {
  const chapter = 'parts/results.tex', nonce = '0123456789abcdef';
  const image = new Uint8Array([17, 91]);
  const project = { main: 'main.tex', files: {
    'main.tex': '% Original preamble\n\\documentclass{article}\n\\begin{document}\n\\input{parts/results}\n\\input{parts/results}\n\\end{document}',
    [chapter]: figureSource('images/plot.png', 'Result', '', 0.55) + '\n',
    'images/plot.png': image,
  } };
  const original = structuredClone(project);
  const prepared = instrumentFigureProject(project, nonce);
  assert.deepEqual(project, original);
  for (const path of ['main.tex', chapter]) assert.equal(prepared.files[path].split('\n').length, project.files[path].split('\n').length);
  assert.equal(prepared.files['images/plot.png'], image);
  assert.match(prepared.files['main.tex'], /^\\AtBeginDocument\{\\special\{dvipdfmx:config C 0x0010\}\}% Original preamble/);
  assert.equal(prepared.hints.length, 1);
  assert.equal(prepared.hints[0].line, 3);
  assert(!prepared.files[chapter].includes('parts/results.tex'));
  const record = 'STRATAFIG:' + nonce + ':0:';
  const manifest = figureDestinationManifest('Before\n' + record + '1\n' + record + '2\n' + record + '3\n' + record + '3\nSTRATAFIG:other:0:3\nSTRATAFIG:' + nonce + ':99:1\nAfter', prepared);
  assert.equal(manifest.destinations.length, 2);
  assert.deepEqual(manifest.destinations.map(({ path, line }) => ({ path, line })), [{ path: chapter, line: 3 }, { path: chapter, line: 3 }]);
  assert(manifest.log.includes('Before') && manifest.log.includes('After') && !manifest.log.includes(record));
  const custom = { ...project, files: { ...project.files, [chapter]: project.files[chapter].replace('width=', 'angle=90,width=') } };
  assert.deepEqual(instrumentFigureProject(custom).files, custom.files);
});

test('resolves only complete shipped image destinations and preserves repeated source instances across pages and PDF units', async () => {
  const unit = 2, viewBox = [10, 20, 310, 420];
  const view = { userUnit: unit, viewBox, width: 800, height: 600,
    convertToViewportPoint: (x, y) => [(y - 20) * unit, (x - 10) * unit] };
  const locations = new Map([
    ['first-top', { page: 2, destination: [null, { name: 'XYZ' }, 30, 350] }],
    ['first-bottom', { page: 2, destination: [null, { name: 'XYZ' }, 80, 100] }],
    ['second-top', { page: 4, destination: [null, { name: 'XYZ' }, 30, 350] }],
    ['second-bottom', { page: 4, destination: [null, { name: 'XYZ' }, 80, 100] }],
    ['outside', { page: 2, destination: [null, { name: 'XYZ' }, -5, 350] }],
    ['infinite', { page: 2, destination: [null, { name: 'XYZ' }, Infinity, 350] }],
  ]);
  const reader = { destination: async (name) => locations.get(name), page: async () => ({ getViewport: () => view }) };
  const hint = (top, bottom) => ({ path: 'parts/results.tex', line: 8, top, bottom });
  const controller = new AbortController();
  const boxes = await resolveFigureDestinations(reader, [hint('first-top', 'first-bottom'), hint('second-top', 'second-bottom'),
    hint('first-top', 'missing'), hint('first-top', 'second-bottom'), hint('outside', 'first-bottom'), hint('infinite', 'first-bottom')], controller.signal);
  assert.deepEqual(boxes.map(({ page }) => page), [2, 4]);
  for (const box of boxes) assert.deepEqual([box.left, box.top, box.right, box.bottom], [40, 140, 140, 640]);
  const prose = { page: 2, left: 2, right: 5, top: 2, bottom: 5, kind: 'x' };
  const native = { ...boxes[0], left: 40.2 };
  const independent = { ...boxes[1], page: 7 };
  const original = { pages: new Map(), lines: new Map([['parts/results.tex', new Map([[8, [prose, native, independent]]])]]), figureBoxes: [native, independent] };
  const map = bindFigureDestinations(original, boxes);
  assert.deepEqual(map.figureBoxes.map(({ page }) => page), [2, 4, 7]);
  assert.equal(map.lines.get('parts/results.tex').get(8).length, 4);
  assert.equal(sourceCandidates(map, 4, 70, 300)[0].line, 8);
  assert(!sourceCandidates(map, 4, 200, 300).some(({ kind }) => kind === 'figure'));
  assert.equal(original.lines.get('parts/results.tex').get(8).length, 3);
  controller.abort(new Error('Superseded compile'));
  await assert.rejects(resolveFigureDestinations(reader, [hint('first-top', 'first-bottom')], controller.signal), /Superseded compile/);
});

test('does not bind delayed PDF image destinations after compilation is cancelled', async () => {
  const controller = new AbortController();
  let resume;
  const delayed = new Promise((resolve) => { resume = resolve; });
  const pending = resolveFigureDestinations({ destination: () => delayed }, [{ top: 'top', bottom: 'bottom' }], controller.signal);
  controller.abort(new Error('Stopped image mapping'));
  resume({ page: 1, destination: [null, { name: 'XYZ' }, 10, 50] });
  await assert.rejects(pending, /Stopped image mapping/);
});

test('renames figure references across chapters in one shared undo while preserving literal examples and image bytes', () => {
  const main = 'main.tex', chapter = 'chapters/results.tex', asset = 'figures/data.png';
  const snippet = figureSource(asset, 'Measured flow', 'fig:data', 0.8);
  const project = { main, engine: 'pdflatex', files: {
    [main]: '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nFigure \\ref{fig:data} on page \\pageref{fig:data}.\n\\input{chapters/results}\n\\end{document}\n',
    [chapter]: snippet + '\nSee \\ref{fig:data}.\n% \\ref{fig:data}\n\\begin{verbatim}\n\\ref{fig:data}\n\\end{verbatim}\n',
    [asset]: new Uint8Array([19, 31, 73]),
  } };
  const target = generatedFigure(project, { path: chapter, line: 3 });
  const plan = figurePlan(project, { asset, caption: 'Updated flow', label: 'fig:flow', width: 0.45 }, null, target);
  assert.equal(plan.referenceChanges.length, 3);
  const doc = new Y.Doc();
  putProject(doc, project);
  const files = projectMaps(doc).files;
  const undo = sourceUndoManager(files.get(chapter));
  try {
    withSourceUndo(undo, Object.keys(plan.changes).map((path) => files.get(path)), (origin) => doc.transact(() => {
      for (const [path, changes] of Object.entries(plan.changes)) applySourceEdit(doc, path, project.files[path], changes);
    }, origin));
    const applied = snapshot(doc);
    assert.match(applied.files[main], /Figure \\ref\{fig:flow\} on page \\pageref\{fig:flow\}/);
    assert.match(applied.files[chapter], /width=0\.45\\linewidth/);
    assert.match(applied.files[chapter], /See \\ref\{fig:flow\}\.\n% \\ref\{fig:data\}/);
    assert.match(applied.files[chapter], /\\begin\{verbatim\}\n\\ref\{fig:data\}/);
    assert.deepEqual(applied.files[asset], project.files[asset]);
    assert.equal(undo.undoStack.length, 1);
    undo.undo();
    assert.deepEqual(snapshot(doc).files, project.files);
    undo.redo();
    assert.equal(snapshot(doc).files[chapter], applied.files[chapter]);
  } finally { undo.destroy(); doc.destroy(); }
});

test('keeps figure numbering and reference keys valid when reusing project images', () => {
  const asset = 'figures/calibration.png';
  const snippet = figureSource(asset, 'Calibration', 'fig:calibration', 0.8);
  const project = { main: 'main.tex', files: { 'main.tex': '\\documentclass{article}\n\\begin{document}\n' + snippet + '\nSee \\ref{fig:calibration}.\n\\end{document}\n', [asset]: new Uint8Array([1]) } };
  const target = generatedFigure(project, { path: 'main.tex', line: 5 });
  const options = { asset, caption: 'Second view', label: 'fig:second', width: 0.5, reference: 'Figure' };
  const plan = figurePlan(project, options);
  assert.match(plan.snippet, /^Figure~\\ref\{fig:second\}\.\n\n\\begin\{figure\}/);
  assert.match(plan.snippet, /\\caption\{Second view\}\n  \\label\{fig:second\}/);
  assert.equal(plan.changes['main.tex'].length, 2);
  assert.equal(suggestedFigureKey(project, 'calibration.png'), 'fig:calibration-2');
  assert.throws(() => figurePlan(project, { ...options, label: 'fig:calibration' }), /already used/);
  assert.throws(() => figurePlan(project, { ...options, caption: '' }), /caption/);
  assert.throws(() => figurePlan(project, { ...options, label: '' }), /caption and reference key/);
  assert.throws(() => figurePlan(project, { ...options, caption: '', label: '', reference: '' }, null, target), /Keep a reference key/);
  assert.throws(() => figurePlan(project, { ...options, asset: 'missing.png' }), /Choose an image/);
  const unsafe = 'figures/plot%unsafe.png';
  assert.throws(() => figurePlan({ ...project, files: { ...project.files, [unsafe]: new Uint8Array([1]) } }, { ...options, asset: unsafe }), /special characters/);
});

test('renames literal figure references in preamble macros, styles, named links and both range endpoints', () => {
  const source = '\\documentclass{article}\n\\usepackage{graphicx}\n\\newcommand{\\showfigure}{Figure~\\ref{fig:old}}\n\\begin{document}\n'
    + figureSource('image.png', 'Results', 'fig:old', 0.8) + '\n\\showfigure. \\nameref{fig:old}. \\crefrange{fig:old}{fig:other}. \\crefrange{fig:other}{fig:old}. \\hyperref[fig:old]{details}.\n'
    + '% \\ref{fig:old}\n\\verb|\\ref{fig:old}|\n\\section{Other}\\label{fig:other}\n\\end{document}\n';
  const project = { main: 'main.tex', files: { 'main.tex': source, 'local.sty': '\\newcommand{\\detail}{\\vref{fig:old}}', 'image.png': new Uint8Array([1]) } };
  const target = generatedFigure(project, { path: 'main.tex', line: 7 });
  const options = { asset: 'image.png', caption: target.caption, label: 'fig:new', width: 0.8 };
  const plan = figurePlan(project, options, null, target);
  assert.equal(plan.referenceChanges.length, 6);
  const apply = (text, changes) => [...changes].sort((a, b) => b.from - a.from).reduce((text, edit) => text.slice(0, edit.from) + edit.insert + text.slice(edit.to), text);
  const main = apply(source, plan.changes['main.tex']);
  assert.match(main, /\\newcommand\{\\showfigure\}\{Figure~\\ref\{fig:new\}\}/);
  assert.match(main, /\\nameref\{fig:new\}/);
  assert.match(main, /\\crefrange\{fig:new\}\{fig:other\}/);
  assert.match(main, /\\crefrange\{fig:other\}\{fig:new\}/);
  assert.match(main, /\\hyperref\[fig:new\]/);
  assert.match(main, /% \\ref\{fig:old\}/);
  assert.match(main, /\\verb\|\\ref\{fig:old\}\|/);
  assert.match(apply(project.files['local.sty'], plan.changes['local.sty']), /\\vref\{fig:new\}/);
  const custom = { ...project, files: { ...project.files, 'custom.sty': '\\newcommand{\\sample}{\\customref{fig:old}}' } };
  assert.throws(() => figurePlan(custom, options, null, target), /custom command.*custom\.sty:1/);
});

test('preserves a native LaTeX caption and page height fit while renaming its own literal reference', () => {
  const caption = 'Signal $\\alpha_1$ with \\cite{smith} and \\ref{fig:old}';
  const snippet = figureSource('image.png', caption, 'fig:old', 0.333351, { captionMode: 'latex', fitPage: true });
  const project = { main: 'main.tex', files: { 'main.tex': '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n' + snippet + '\n\\end{document}\n', 'image.png': new Uint8Array([1]) } };
  const target = generatedFigure(project, { path: 'main.tex', line: 6 });
  assert.match(snippet, /^  % FellowEra LaTeX caption$/mu);
  const prior = project.files['main.tex'].replace('% FellowEra LaTeX caption', '% Strata LaTeX caption').replaceAll('\n', '\r\n');
  const previous = generatedFigure({ ...project, files: { ...project.files, 'main.tex': prior } }, { path: 'main.tex', line: 6 });
  assert.equal(previous.captionMode, 'latex');
  assert.equal(previous.caption, caption);
  assert.equal(prior.slice(previous.from, previous.to), previous.raw);
  assert.match(previous.raw, /% Strata LaTeX caption\r\n/u);
  assert.equal(target.caption, caption);
  assert.equal(target.captionMode, 'latex');
  assert.equal(target.fitPage, true);
  assert.equal(target.width, 0.333351);
  const plan = figurePlan(project, { ...target, asset: target.asset, label: 'fig:new' }, null, target);
  assert.match(plan.snippet, /height=0\.75\\textheight,keepaspectratio/);
  assert.match(plan.snippet, /Signal \$\\alpha_1\$ with \\cite\{smith\} and \\ref\{fig:new\}/);
  assert.throws(() => figureSource('image.png', '\\textbf{incomplete', '', 0.8, { captionMode: 'latex' }), /Balance braces/);
  assert.throws(() => figureSource('image.png', '20% signal', '', 0.8, { captionMode: 'latex' }), /percent/);
});

test('uses nested SyncTeX geometry for layout overflow and complete row pairs', () => {
  const path = 'parts/layout.tex';
  const files = { 'main.tex': '', [path]: columnLayoutSource({
    widths: 'right', spacing: 'standard',
    blocks: ['First', 'Second', 'Third', 'Fourth'].map((value) => ({ mode: 'text', value })),
  }) };
  const anchors = columnLayoutAnchors(files);
  const closing = [...anchors.keys()].map((key) => key.split(':').at(-1));
  const point = (value) => Math.round(value * 65781.76);
  const position = (...values) => values.map(point).join(',');
  const node = (kind, tag, line, x, y, width, height, depth) =>
    kind + tag + ',' + line + ':' + position(x, y) + ':' + position(width, height, depth);
  function block(index, x, width, drawnWidth, depth) {
    return [
      node('[', 2, closing[index], x, 90, width, 0, depth),
      node('(', 2, closing[index] - 2, x, 100, drawnWidth, 9, 0),
      'x2,' + (closing[index] - 2) + ':' + position(x + drawnWidth, 100),
      ')', ']',
    ];
  }
  const page = (number, nodes) => [
    '{' + number, node('[', 99, 1, 100, 235, 300, 165, 0),
    node('(', 1, 8, 100, 90, 300, 0, 180),
    ...nodes.flat(), ')', ']', '}' + number,
  ];
  const header = ['SyncTeX Version:1', 'Input:1:main.tex', 'Input:2:/project/parts/layout.tex', 'Unit:1', 'Magnification:1000'];
  const text = [
    ...header,
    ...page(1, [block(0, 100, 96, 120, 25), block(1, 208, 192, 191, 20)]),
    ...page(2, [block(2, 100, 96, 94, 180), block(3, 208, 192, 192, 20)]),
    ...page(4, [block(0, 100, 96, 96.5, 20), block(1, 208, 192, 191, 20)]),
    ...page(5, [block(0, 100, 96, 96, 20), block(1, 208, 192, 191, 20), block(2, 100, 96, 96, 20), block(3, 208, 192, 192, 20)]),
  ].join('\n');
  const map = parseSyncTeX(text, files, 'main.tex', anchors);
  const original = parseSyncTeX(text, files, 'main.tex');
  assert.deepEqual(map.pages, original.pages);
  assert.equal(map.layoutBoxes.length, 10);
  assert.deepEqual(inspectLayoutBoxes(map.layoutBoxes).map(({ type, box, firstPage, points }) =>
    [type, box.anchor.block, box.page, points ?? firstPage]), [
    ['width', 0, 1, 24], ['height', 2, 2, 35], ['split', 2, 2, 1],
  ]);
  const [wide, tall, split] = inspectLayoutBoxes(map.layoutBoxes);
  const rounded = (value) => Math.round(value * 10) / 10;
  const bounds = ({ left, right, top, bottom }) => [left, right, top, bottom].map(rounded);
  assert.deepEqual(wide.marks[0].regions.map(bounds), [[196, 220, 91, 100]]);
  assert.deepEqual(bounds(tall.marks[0].regions[0]), [100, 196, 235, 270]);
  assert.deepEqual(split.marks.map(({ page, frame, regions }) => [page, bounds(frame), regions]), [
    [1, [100, 400, 90, 115], []], [2, [100, 400, 90, 270], []],
  ]);
  assert.equal(original.layoutBoxes.length, 0);
});

test('pairs trial regions by layout row and requires complete measurements for confirmation', () => {
  const path = 'parts/layout.tex';
  const project = { main: 'main.tex', files: { 'main.tex': '\\input{parts/layout}', [path]: columnLayoutSource({
    widths: 'right', spacing: 'standard',
    blocks: ['Left', 'Right', 'Lower left', 'Lower right'].map((value) => ({ mode: 'text', value })),
  }) } };
  const frame = { left: 100, right: 400, top: 70, bottom: 700 };
  const makeBoxes = (model, leftWidth) => [...columnLayoutAnchors(model.files).values()].map((anchor) => {
    const left = anchor.block % 2 ? 400 - (288 - leftWidth) : 100;
    const right = anchor.block % 2 ? 400 : 100 + leftWidth;
    return { anchor, frame, page: 1, bounds: { left, right, top: 100, bottom: 120 }, inkLeft: left, inkRight: right };
  });
  const before = makeBoxes(project, 96);
  before[0].inkRight += 40;
  const overhang = { left: 196, right: 236, top: 99, bottom: 114 };
  const issue = { type: 'width', box: before[0], marks: [{ regions: [overhang] }] };
  const plan = columnFitPlan(project, [issue], issue);
  assert.equal(plan.leftShare, 48);
  assert.notEqual(plan.project.files[path], project.files[path]);
  assert.equal(plan.project.files['main.tex'], project.files['main.tex']);
  const after = makeBoxes(plan.project, 138.24);
  const original = { map: { layoutBoxes: before }, layoutIssues: [issue] };
  const candidate = { map: { layoutBoxes: after }, layoutIssues: [], issues: [] };
  const samePage = reviewColumnFit(original, candidate, plan);
  assert.equal(samePage.fits, true);
  assert.equal(samePage.pairs.length, 1);
  assert.deepEqual(samePage.pairs[0].before.overhang, [overhang]);
  assert.equal(samePage.pairs[0].before.bounds.top, 99);
  assert.equal(samePage.pairs[0].after.bounds.top, 100);
  const separated = before.map((box, index) => index < 2 ? box : { ...box, page: 2 });
  const rejoined = reviewColumnFit({ ...original, map: { layoutBoxes: separated } }, candidate, plan);
  assert.deepEqual(rejoined.pairs.map(({ row, before, after }) => [row, before.page, after.page]), [[1, 1, 1], [2, 2, 1]]);
  assert.equal(reviewColumnFit(original, { ...candidate, map: { layoutBoxes: after.slice(0, 3) } }, plan), null);
  const rejected = reviewColumnFit(original, { ...candidate,
    layoutIssues: [{ type: 'height', box: after[1], marks: [{ regions: [overhang] }] }],
  }, plan);
  assert.equal(rejected.fits, false);
  assert.deepEqual(rejected.pairs[0].after.overhang, [overhang]);
  assert.equal(reviewColumnFit(original, { ...candidate, issues: [{ severity: 'error' }] }, plan), null);
  before[1].inkRight += 75;
  assert.equal(columnFitPlan(project, [issue, { type: 'width', box: before[1] }], issue), null);
});

test('SyncTeX resolves nested file names and PDF points', () => {
  const content = ['SyncTeX Version:1', 'Input:1:/doc/main.tex', 'Input:2:./parts/section.tex', 'Unit:1', 'Magnification:1000',
    '{1', '(2,2:6578176,13156352:6578176,657818,131563', 'x2,2:9867264,13156352', ')', '}1'].join('\n');
  const map = parseSyncTeX(content, sample.files, sample.main);
  assert.equal(sourceCandidates(map, 1, 147, 198)[0].path, 'doc/parts/section.tex');
  assert.equal(pdfLocation(map, 'doc/parts/section.tex', 2).page, 1);
  assert.deepEqual(sourceCandidates(map, 1, 500, 700), []);
});

test('image source uses the selected main directory and inserts graphicx once', () => {
  const project = { ...sample, files: { ...sample.files, 'doc/figures/photo.png': new Uint8Array([1]) } };
  const { path, relative } = assetName('photo.png', project, 'figures');
  assert.equal(path, 'doc/figures/photo-2.png');
  assert.equal(assetName('图像.png', project, 'figures').path, 'doc/figures/asset.png');
  const insert = assetInsertion(project, { path: 'doc/parts/section.tex', line: 2 }, figureSource(relative, 'a & b', 'fig:t', 0.8), 'graphicx');
  assert.equal(insert.path, 'doc/parts/section.tex');
  assert.match(insert.changes[project.main][0].insert, /\\usepackage\{graphicx\}/);
  assert.match(insert.changes[insert.path][0].insert, /\\caption\{a \\& b\}/);
});

test('keeps the missing package error when TeX follows it with a generic stop', () => {
  const result = diagnostics({ success: false, log: "! LaTeX Error: File `logreq.sty' not found.\n" +
    '/packages/biblatex.sty:43: Emergency stop.\n/packages/biblatex.sty:43: ==> Fatal error occurred' }, sample);
  assert.equal(result.length, 1);
  assert.match(result[0].message, /logreq\.sty/);
  assert.equal(result[0].hint, 'package');
});

test('uses engine-specific diagnostics for a missing package, input or font metric', () => {
  const main = 'manuscript/paper.tex';
  const project = { engine: 'xelatex', main, files: { [main]: '\\documentclass{article}\n\\usepackage{unicode-math}' } };
  // GlyphTeX's actual missing-package callback supplies the error without a source location.
  const missingPackage = { severity: 'error', file: null, line: null,
    message: "LaTeX Error: File \x60unicode-math.sty' not found.", package: null };
  const result = { success: false, nativeErrors: [], diagnostics: [missingPackage] };
  const [xeIssue] = diagnostics(result, project);
  assert.deepEqual(xeIssue, { severity: 'error', message: missingPackage.message, path: undefined, line: undefined, hint: 'xe-package' });
  const text = (issue) => englishCompileDiagnostics([{ issue, locations: [] }]);
  assert.match(text(xeIssue), /licenses permit it.*beside the main \.tex file\. Try LuaLaTeX if the source supports it/u);
  assert.doesNotMatch(text(xeIssue), /mirror/u);
  for (const engine of ['pdflatex', 'lualatex']) {
    const work = { ...project, engine };
    const [issue] = diagnostics(result, work);
    assert.equal(issue.hint, 'package');
    assert.match(text(issue), /filename and path/u);
    assert.doesNotMatch(text(issue), /mirror/u);
    const settings = { packageMirrorOff: true };
    const [mirrorOff] = diagnostics(result, work, settings);
    assert.equal(mirrorOff.message, missingPackage.message);
    assert.match(text(mirrorOff), /public TeX package mirror/u);
    const [missingInput] = diagnostics({ success: false, error: "LaTeX Error: File 'parts/result.tex' not found." }, work, settings);
    assert.match(text(missingInput), /filename and path/u);
    assert.doesNotMatch(text(missingInput), /mirror/u);
  }
  for (const [message, hint, remedy] of [
    ["LaTeX Error: File \x60custom.cls' not found.", 'xe-package', 'XeLaTeX-compatible'],
    ["LaTeX Error: File \x60parts/result.tex' not found.", 'xe-file', 'filename and path'],
    ['Font OT1/sample/m/n/10=sample at 10pt not loadable: Metric (TFM) file not found.', 'xe-font-metrics', 'font metrics files'],
  ]) {
    const [issue] = diagnostics({ success: false, error: message }, project);
    assert.equal(issue.hint, hint);
    assert.ok(text(issue).includes(remedy));
    assert.doesNotMatch(text(issue), /mirror/u);
  }
});

test('keeps the actual fontspec missing-font detail and nested source location for Xe and Lua', () => {
  const main = 'manuscript/paper.tex';
  const source = [
    '\\documentclass{article}', '\\usepackage{fontspec}', '\\setmainfont{P4UninstalledCalibrationTypeface}', '\\begin{document}',
  ].join('\n');
  // Captured from the pinned GlyphTeX engine with the nested document as its active input.
  const report = [
    'paper:4: Package fontspec Error: ',
    '(fontspec)                The font "P4UninstalledCalibrationTypeface" cannot',
    '(fontspec)                be found; this may be but usually is not a',
    '(fontspec)                fontspec bug. Either there is a typo in the font',
    '(fontspec)                name/file, the font is not installed (correctly),',
    '(fontspec)                or there is a bug in the underlying font loading',
    '(fontspec)                engine (XeTeX/luaotfload).',
  ].join('\n');
  const cases = [
    ['xelatex', { nativeErrors: [report] }],
    ['lualatex', { log: report.replace('paper:4:', './paper.tex:4:') }],
  ];
  for (const [engine, output] of cases) {
    const project = { engine, main, files: { [main]: source } };
    const outcome = { success: false, exitCode: 1, ...output };
    const [issue] = diagnostics(outcome, project);
    assert.equal(issue.path, main);
    assert.equal(issue.line, 4);
    assert.equal(issue.hint, 'fontspec-font');
    assert.match(issue.message, /P4UninstalledCalibrationTypeface" cannot be found/u);
    const text = englishCompileDiagnostics([{ issue, locations: [] }]);
    assert.match(text, /licensed \.otf or \.ttf font.*fontspec Path relative to the main \.tex file/u);
    assert.doesNotMatch(text, /HarfBuzz|mirror/u);
    assert.equal(sourceErrorAnchor(project, outcome, [issue]), null);
  }
  const [other] = diagnostics({ success: false, error: 'Package fontspec Error: The feature OpticalSize is unknown.' },
    { engine: 'xelatex', main, files: { [main]: source } });
  assert.equal(other.hint, null);
});

test('suggests an external highlighting alternative only for a proved minted executable or shell failure', () => {
  const main = 'p4.tex';
  const project = { engine: 'pdflatex', main, files: { [main]: [
    '\\documentclass{article}', '\\usepackage{minted}', '\\begin{document}', '\\begin{minted}{python}',
    'print(17)', '\\end{minted}', '\\end{document}',
  ].join('\n') } };
  // Minted v3 in native TeX with shell escape off wraps this error at the print width.
  const log = [
    './p4.tex:6: Package minted Error: Missing definition for highlighting style "de',
    'fault" (minted executable is unavailable or disabled); attempting to substitute',
    ' fallback style.',
    '',
    'See the minted package documentation for explanation.',
    'l.6 \\end{minted}',
  ].join('\n');
  const outcome = { success: false, exitCode: 1, log };
  const [minted] = diagnostics(outcome, project);
  assert.equal(minted.path, main);
  assert.equal(minted.line, 6);
  assert.equal(minted.hint, 'minted-shell');
  assert.match(minted.message, /"default" \(minted executable is unavailable or disabled\)/u);
  assert.match(englishCompileDiagnostics([{ issue: minted, locations: [] }]), /Use listings for code blocks/u);
  assert.equal(sourceErrorAnchor(project, outcome, [minted]), null);
  for (const [error, hint] of [
    ['Package minted Error: You must invoke LaTeX with the -shell-escape flag.', 'minted-shell'],
    ['Package svg Error: Shell escape is disabled.', 'shell'],
    ['Package minted Error: Unknown highlighting style.', null],
    ["LaTeX Error: File \x60minted.sty' not found.", 'package'],
    ['Package example Error: The shell-escape option was printed.', null],
  ]) {
    assert.equal(diagnostics({ success: false, error }, project)[0].hint, hint);
  }
  const warning = 'Package example Warning: Shell escape is disabled.';
  assert.equal(diagnostics({ success: true, log: warning }, project)[0].hint, null);
});

test('explains an exact missing minted style when the primary source directly uses standard highlighting', () => {
  const main = 'paper.tex';
  const block = ['\\begin{minted}{python}', 'print(123)', '\\end{minted}'];
  const prefix = ['\\documentclass{article}', '\\usepackage{minted}', '\\begin{document}'];
  const document = (body = block, head = prefix) => [...head, ...body, '\\end{document}'].join('\r\n');
  const source = document();
  function compileFailure(engine, source, name = 'minted', file = main, line = 2) {
    const log = './' + file + ':' + line + ": LaTeX Error: File `" + name + ".sty' not found.";
    const files = file === main ? { [main]: source } : { [main]: source, [file]: '\\usepackage{minted}' };
    return diagnostics({ success: false, log }, { main, engine, files })[0];
  }

  for (const engine of ['xelatex', 'pdflatex', 'lualatex']) {
    for (const line of [2, 3]) {
      const issue = compileFailure(engine, source, 'minted', main, line);
      assert.equal(issue.hint, 'minted-shell');
      assert.deepEqual([issue.message, issue.path, issue.line], ["LaTeX Error: File `minted.sty' not found.", main, 2]);
      assert.match(englishCompileDiagnostics([{ issue, locations: [] }]), /Use listings for code blocks/u);
    }
  }
  // GlyphTeX can fail before reporting any manuscript location.
  const nativeMessage = "LaTeX Error: File \x60minted.sty' not found.";
  const unlocatedFailure = (engine, source) => diagnostics({ success: false, error: nativeMessage }, {
    engine, main, files: { [main]: source },
  })[0];
  const unlocated = unlocatedFailure('xelatex', source);
  assert.deepEqual([unlocated.message, unlocated.path, unlocated.line, unlocated.hint], [
    nativeMessage, undefined, undefined, 'minted-shell',
  ]);
  assert.equal(unlocatedFailure('pdflatex', source).hint, 'package');

  for (const withoutProof of [
    document(['Ordinary text.']),
    document(block.map(row => '% ' + row)),
    document(['\\begin{verbatim}', ...block, '\\end{verbatim}']),
    document(['\\begin{comment}', ...block, '\\end{comment}']),
    document(['\\iffalse', ...block, '\\fi']),
    document(['\\def\\sample{', ...block, '}']),
    document(['\\endinput', ...block]),
    document(['\\end{document}', ...block]),
    document(block.slice(0, 2)),
    document(block, [prefix[0], '% ' + prefix[1], prefix[2]]),
    document(block, [prefix[0], '\\usepackage[frozencache]{minted}', prefix[2]]),
    document(block, [...prefix.slice(0, 2), '\\setminted{draft}', prefix[2]]),
    document(block, [...prefix.slice(0, 2), '\\PassOptionsToPackage{frozencache}{minted}', prefix[2]]),
    document(block, [...prefix.slice(0, 2), '\\usepackage{minted}', prefix[2]]),
    document(block, ['\\documentclass[draft]{article}', ...prefix.slice(1)]),
    document(block, [prefix[0], '\\def\\loadminted{', prefix[1], '}', prefix[2]]),
  ]) {
    assert.equal(compileFailure('xelatex', withoutProof).hint, 'xe-package');
    assert.equal(unlocatedFailure('xelatex', withoutProof).hint, 'xe-package');
  }
  assert.equal(compileFailure('xelatex', source, 'chemfig').hint, 'xe-package');
  assert.equal(compileFailure('xelatex', source, 'minted', 'preamble.tex', 1).hint, 'xe-package');
  assert.equal(compileFailure('pdflatex', source, 'minted', main, 5).hint, 'package');
});

test('keeps native math and command locations distinct from supported diagnostic details', () => {
  const path = 'main.tex';
  const source = ['\\begin{document}', 'The width is $n', '\\par', '\\textbff{Range}', '\\end{document}'].join('\r\n');
  const project = { engine: 'pdflatex', main: path, files: { [path]: source } };
  const log = ['./main.tex:3: Missing $ inserted.', './main.tex:4: Undefined control sequence.', 'l.4 \\textbff', '            {Range}'].join('\n');
  const [missing, undefinedControl] = diagnostics({ success: false, log }, project);
  assert.equal(missing.line, 3);
  assert.equal(missing.message, 'Missing $ inserted.');
  assert.deepEqual(missing.possibleCause, { kind: 'unclosed-inline-math', line: 2 });
  assert.equal(undefinedControl.line, 4);
  assert.equal(undefinedControl.message, 'Undefined control sequence.');
  assert.deepEqual(undefinedControl.commandLocation, { command: '\\textbff', offset: source.indexOf('\\textbff') });
  assert.match(compileDiagnosticCopy({ issue: missing }, project), /main\.tex:3 Missing \$ inserted\.\nLine 2 may contain an unclosed \$\./u);
  assert.match(englishCompileDiagnostics([{ issue: undefinedControl, locations: [] }]), /Located command \\textbff/u);
  assert.deepEqual(selectSavedCompileReportDiagnostics([missing, undefinedControl], project), [
    { severity: 'error', message: missing.message, path, line: missing.line, possibleCause: missing.possibleCause },
    { severity: 'error', message: undefinedControl.message, path, line: undefinedControl.line, commandLocation: undefinedControl.commandLocation },
  ]);
  assert.deepEqual(selectCompileReportDiagnostics([missing, undefinedControl], new Set([path])), [
    { severity: 'error', message: missing.message, path, line: missing.line },
    { severity: 'error', message: undefinedControl.message, path, line: undefinedControl.line },
  ]);
});

test('withholds a preceding-line math cause for escaped, balanced, display, verbatim and ambiguous tokens', () => {
  const cases = [
    ['Amount \\$n', '\\par'], ['Amount $n$', '\\par'], ['Amount $$n', '\\par'],
    ['Amount \\(n', '\\par'], ['Only comments % $n', '\\par'], ['\\verb|$n|', '\\par'],
    ['\\begin{verbatim}', '$n', '\\par'], ['$n', 'Continued input', '\\par'],
    ['Amount is $n', '% This comment does not end the paragraph'], ['Amount is $n', 'Current line m_i'],
  ];
  for (const lines of cases) {
    const path = 'main.tex';
    const line = lines.length;
    const project = { engine: 'pdflatex', main: path, files: { [path]: lines.join('\n') } };
    const [diagnostic] = diagnostics({ success: false, log: './main.tex:' + line + ': Missing $ inserted.' }, project);
    assert.equal(diagnostic.line, line);
    assert.equal(diagnostic.possibleCause, undefined, lines.join('\n'));
  }
});

test('retains a TeX end-of-input failure ahead of ordinary native errors', () => {
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': '\\input{results}\n\\undefinedcommand{x} and see \\ref{tab:missing}.\n\\textbf{unclosed',
    'results.tex': 'Unexpected \\alpha.',
  } };
  const log = [
    './results.tex:1: Missing $ inserted.', './main.tex:2: Undefined control sequence.',
    "LaTeX Warning: Reference `tab:missing' on page 1 undefined on input line 2.",
    ')', 'Runaway argument?', '{unclosed \\end {document}', '! File ended while scanning use of \\textbf .',
    '<inserted text>', '                \\par', '! Emergency stop.', '<*> main.tex',
    '!  ==> Fatal error occurred, no output PDF file produced!',
  ].join('\n');
  const nativeErrors = [
    { severity: 'error', message: 'Missing $ inserted.', file: 'results.tex', line: 1 },
    { severity: 'error', message: 'Undefined control sequence.', file: 'main.tex', line: 2 },
  ];
  for (const reports of [[], nativeErrors]) {
    const issues = diagnostics({ success: false, log, diagnostics: reports }, project);
    assert.deepEqual(issues.map(({ severity, message, path, line }) => [severity, message, path, line]), [
      ['error', 'File ended while scanning use of \\textbf .', undefined, undefined],
      ['error', 'Missing $ inserted.', 'results.tex', 1],
      ['error', 'Undefined control sequence.', 'main.tex', 2],
      ['warning', "LaTeX Warning: Reference `tab:missing' on page 1 undefined on input line 2.", undefined, 2],
    ]);
    assert.equal(issues[0].fatal, true);
    assert.equal(issues[0].hint, 'brace');
    assert.equal(issues[0].compilerContext, 'Runaway argument?');
  }
});

test('does not add errors for teaching examples printed by a successful TeX document', () => {
  const project = { main: 'manual.tex', engine: 'pdflatex', files: { 'manual.tex': '' } };
  const log = [
    'Reference examples for the console transcript chapter:',
    '! File ended while scanning the example argument.',
    '! Paragraph ended before the example was complete.',
    '',
    'Output written on manual.pdf (1 page, 12345 bytes).',
  ].join('\n');
  assert.deepEqual(diagnostics({ success: true, log }, project), []);
});

test('does not promote printed EOF examples above a real source error in a failed TeX run', () => {
  const project = { main: 'manual.tex', engine: 'pdflatex', files: { 'manual.tex': '' } };
  const log = [
    './manual.tex:3: Undefined control sequence.',
    'l.3 A typographical slip \\MissingLakeReading',
    '! File ended while scanning use of the example collector.',
    '',
    'Output written on manual.pdf (1 page, 15155 bytes).',
  ].join('\n');
  const native = [{ severity: 'error', message: 'Undefined control sequence.', file: 'manual.tex', line: 3 }];
  const issues = diagnostics({ success: false, log, diagnostics: native }, project);
  assert.deepEqual(issues.map(({ message, path, line, fatal }) => [message, path, line, fatal]), [
    ['Undefined control sequence.', 'manual.tex', 3, undefined],
  ]);
});

test('keeps a recoverable runaway paragraph at its reported line without promoting it to a fatal EOF', () => {
  const log = [
    'Runaway argument?', '{incomplete',
    './main.tex:6: Paragraph ended before \\textbf was complete.',
    '<to be read again>', '                  \\par', 'l.6', 'Output written on main.pdf (1 page, 9999 bytes).',
  ].join('\n');
  const project = { main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': '' } };
  const result = { success: true, log, diagnostics: [{ severity: 'error', message: 'Undefined control sequence.', file: 'main.tex', line: 3 }] };
  const issues = diagnostics(result, project);
  assert.deepEqual(issues.map(({ message, path, line }) => [message, path, line]), [
    ['Undefined control sequence.', 'main.tex', 3], ['Paragraph ended before \\textbf was complete.', 'main.tex', 6],
  ]);
  assert.equal(issues[1].fatal, undefined);
  assert.equal(issues[1].compilerContext, 'Runaway argument?');
});

test('retains a verified included-file scan error at the call site when TeX wrote a PDF', () => {
  const project = { main: 'paper.tex', engine: 'pdflatex', files: { 'paper.tex': '', 'chapters/slope.tex': '' } };
  const log = [
    'Runaway argument?',
    '{The slope',
    './paper.tex:4: File ended while scanning use of \\SlopeLabel.',
    '<inserted text>',
    '                \\par',
    'l.4 \\input{chapters/slope}',
  ];
  const native = [{ severity: 'error', message: 'Undefined control sequence.', file: 'paper.tex', line: 3 }];
  for (const output of [
    'Output written on paper.pdf (1 page, 15155 bytes).',
    'Output written on "shoreline draft.pdf" (1 page, 15671 bytes).',
    ['Output written on shoreline-' + 'a'.repeat(47), 'b'.repeat(69) + '.pdf (1 page, 1567', '1 bytes).'].join('\n'),
  ]) {
    const result = diagnostics({ success: false, log: [...log, output].join('\n'), diagnostics: native }, project);
    assert.deepEqual(result.map(({ message, path, line, fatal }) => [message, path, line, fatal]), [
      ['Undefined control sequence.', 'paper.tex', 3, undefined],
      ['File ended while scanning use of \\SlopeLabel.', 'paper.tex', 4, undefined],
    ]);
  }
});

test('compiler errors point to the original included source file', () => {
  const result = diagnostics({ success: false, log: '/doc/parts/section.tex:2: Undefined control sequence.\n' +
    'LaTeX Warning: Reference #1 undefined on input line 3.\n' }, sample);
  assert.equal(result[0].path, 'doc/parts/section.tex');
  assert.equal(result[0].line, 2);
  assert.equal(result[0].hint, 'command');
  assert.equal(result[1].severity, 'warning');
});

test('Lua errors use the physical source line reported by TeX and keep one message', () => {
  const project = { ...sample, engine: 'lualatex' };
  const log = '(./parts/section.tex[\\directlua]:1: Lua calibration probe\n' +
    'stack traceback:\n\t[C]: in function \'error\'\n\t[\\directlua]:1: in main chunk.\n' +
    'l.2 ...\n./parts/section.tex:2: ==> Fatal error occurred, no output PDF file produced!';
  const errors = diagnostics({ success: false, log }, project);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, 'Lua calibration probe');
  assert.equal(errors[0].path, 'doc/parts/section.tex');
  assert.equal(errors[0].line, 2);
});

test('diagnostic clipboard excerpts preserve line numbers and cap long source lines on Unicode boundaries', () => {
  const path = 'long-observation.tex';
  const enormous = 'x'.repeat(318) + '🌊' + 'A late phrase outside the copied excerpt.'.repeat(5_000);
  const exact = '湾'.repeat(320);
  const project = { files: { [path]: ['\\section{Measurements}', enormous, exact, ''].join('\r\n'),
    'quiet.tex': 'This unrelated file belongs to the same compiled project.' } };
  const error = { issue: { path, line: 2, severity: 'error', message: 'Undefined control sequence.' } };
  const warning = { issue: { path: 'quiet.tex', line: 1, severity: 'warning', message: 'A warning.' } };
  assert.equal(compileDiagnosticCopy(error, project), [
    'long-observation.tex:2 Undefined control sequence.', '1 | \\section{Measurements}', '2 | ' + 'x'.repeat(318) + '…', '3 | ' + exact,
  ].join('\n'));
  const markdown = compileDiagnosticMarkdown([error, error, warning], project);
  assert.ok(markdown.isWellFormed());
  assert.ok(markdown.length < 1_500);
  assert.ok(!markdown.includes('late phrase') && !markdown.includes('unrelated file'));
  assert.equal(markdown.match(/2 \| [^\n]+…/gu)?.length, 2);
  const ambiguous = { issue: { message: 'Ambiguous index entry.', severity: 'error', index: {
    locations: [{ path, line: 2 }, { path: 'quiet.tex', line: 1 }],
  } } };
  assert.equal(compileDiagnosticCopy(ambiguous, project), 'long-observation.tex:2, quiet.tex:1 Ambiguous index entry.');
});

test('Lua diagnostics keep the BusyTeX stack and the next plain error at their own source rows', () => {
  const project = { main: 'papier.tex', engine: 'lualatex', files: { 'papier.tex': '',
    'methode/etalonnage.tex': 'Mesure de référence.\n\\ifdefined\\directlua\n\\directlua{error("A calibration table needs a unit")}\n\\fi',
    'annexe/etalonnage.tex': 'Chaque mesure possède un certificat.\nCourbe de contrôle \\unmappedDetectorChannel{}.',
  } };
  const log = [
    "[\\directlua]:1: module 'luaotfload-main' not found:", "\tno field package.preload['luaotfload-main']",
    'Error in luaotfload: reverting to OT1',
    '(./methode/etalonnage.tex[\\directlua]:1: A calibration table needs a unit',
    'stack traceback:', '\t[C]: in function \'error\'', '\t[\\directlua]:1: in main chunk.',
    'l.3 ...{error("A calibration table needs a unit")}', '',
    ') (./annexe/etalonnage.tex', './annexe/etalonnage.tex:2: Undefined control sequence.',
    'l.2 Courbe de contrôle \\unmappedDetectorChannel', '                                                {}.',
  ].join('\n');
  const issues = diagnostics({ success: false, log }, project);
  assert.deepEqual(issues.map(({ severity, message, path, line }) => ({ severity, message, path, line })), [
    { severity: 'error', message: 'A calibration table needs a unit', path: 'methode/etalonnage.tex', line: 3 },
    { severity: 'error', message: 'Undefined control sequence.', path: 'annexe/etalonnage.tex', line: 2 },
  ]);
  const command = '\\unmappedDetectorChannel';
  assert.deepEqual(issues[1].commandLocation, { command, offset: project.files['annexe/etalonnage.tex'].indexOf(command) });
});

test('Lua diagnostics use the nested TeX input and the corroborated standalone script frame', () => {
  const main = 'projet/chapitres/papier.tex';
  const script = 'projet/chapitres/lib/facteurs.lua';
  const project = { main, engine: 'lualatex', files: { [main]: '\n\n\n\\directlua{error("Main control")}',
    'papier.tex': '\n\n\n\\directlua{error("Main control")}', 'projet/chapitres/annexe.tex': '\\directlua{dofile("lib/facteurs.lua")}',
    [script]: '\n\nerror("Lua source control")', 'lib/facteurs.lua': '\n\nerror("Other source")',
  } };
  const log = [
    '(./papier.tex', '[\\directlua]:1: Main control', 'stack traceback:', '\t[C]: in function \'error\'',
    '\t[\\directlua]:1: in main chunk.', 'l.4 \\directlua{error("Main control")}', '',
    '(./annexe.texlib/facteurs.lua:3: Lua source control', 'stack traceback:', '\t[C]: in function \'error\'',
    '\tlib/facteurs.lua:3: in main chunk', '\t[C]: in function \'dofile\'', '\t[\\directlua]:1: in main chunk.',
    'l.1 \\directlua{dofile("lib/facteurs.lua")}',
  ].join('\n');
  assert.deepEqual(diagnostics({ success: false, log }, project).map(({ message, path, line }) => ({ message, path, line })), [
    { message: 'Main control', path: main, line: 4 }, { message: 'Lua source control', path: script, line: 3 },
  ]);
});

test('Lua diagnostics do not borrow the source or line of a following fatal error', () => {
  const project = { ...sample, engine: 'lualatex' };
  const log = [
    '(./main.tex', '(./parts/missing.tex[\\directlua]:1: Lua trace without an input row', 'stack traceback:',
    '\t[C]: in function \'error\'', '\t[\\directlua]:1: in main chunk.',
    ') (./parts/section.tex', './parts/section.tex:2: Undefined control sequence.', 'l.2 \\MissingDetector',
    './parts/section.tex:2: ==> Fatal error occurred, no output PDF file produced!',
  ].join('\n');
  assert.deepEqual(diagnostics({ success: false, log }, project).map(({ message, path, line }) => ({ message, path, line })), [
    { message: 'Lua trace without an input row', path: undefined, line: undefined },
    { message: 'Undefined control sequence.', path: 'doc/parts/section.tex', line: 2 },
  ]);
});

test('Lua diagnostics require corroborating source for a bare chunk location', () => {
  const main = 'doc/main.tex';
  const chapter = 'doc/parts/section.tex';
  const project = { main, engine: 'lualatex', files: {
    [main]: '\\typeout{(./parts/section.tex}\n\\directlua{error("Check the measurement")}',
    [chapter]: 'Archival measurement.\nOld trial.\n\\MissingDetector',
  } };
  const log = [
    '(./main.tex', '(./parts/section.tex', '[\\directlua]:1: Check the measurement', 'stack traceback:',
    '\t[C]: in function \'error\'', '\t[\\directlua]:1: in main chunk.', 'l.2 \\directlua{error("Check the measurement")}',
    './parts/section.tex:3: Undefined control sequence.', 'l.3 \\MissingDetector',
    './parts/section.tex:3: ==> Fatal error occurred, no output PDF file produced!',
  ].join('\n');
  assert.deepEqual(diagnostics({ success: false, log }, project).map(({ message, path, line }) => ({ message, path, line })), [
    { message: 'Check the measurement', path: undefined, line: undefined },
    { message: 'Undefined control sequence.', path: chapter, line: 3 },
  ]);
});

test('Lua diagnostics keep the resumed ordinary error in the nested compiler working directory', () => {
  const main = 'atlas/atlas.tex';
  const west = 'atlas/ouest/mesure.tex';
  const east = 'atlas/est/mesure.tex';
  const error = '\\ProcedureUnavailable';
  const sampleLine = '\\directlua{error("Calibration marker missing")}';
  const project = { main, engine: 'lualatex', files: { [main]: '\n\n\n\n\n' + error,
    'atlas.tex': '% A different project input.\n\n\n\n\n' + error,
    [west]: 'West calibration lane.\n' + sampleLine, [east]: '\\typeout{EAST calibration lane}\n' + sampleLine,
  } };
  const stack = ['stack traceback:', '\t[C]: in function \'error\'', '\t[\\directlua]:1: in main chunk.', 'l.2 ' + sampleLine];
  const log = ['(./atlas.tex', '(./ouest/mesure.tex[\\directlua]:1: Calibration marker missing', ...stack,
    ') (./est/mesure.tex', 'EAST calibration lane', '[\\directlua]:1: Calibration marker missing', ...stack,
    ')', './atlas.tex:6: Undefined control sequence.', 'l.6 ' + error,
  ].join('\n');
  const issues = diagnostics({ success: false, log }, project);
  assert.deepEqual(issues.map(({ message, path, line }) => [message, path, line]), [
    ['Calibration marker missing', west, 2], ['Calibration marker missing', east, 2], ['Undefined control sequence.', main, 6],
  ]);
  assert.deepEqual(issues[2].commandLocation, { command: error, offset: 5 });
});

test('reference and error locations honour explicit compiler paths before matching same-named files', () => {
  const main = 'guide/issue/main.tex';
  const local = 'guide/issue/stops.tex';
  const parent = 'guide/stops.tex';
  const project = { main, engine: 'pdflatex', files: { [main]: '', [local]: '', [parent]: '', 'stops.tex': '' } };
  for (const [file, expected] of [['/guide/issue/../stops.tex', parent], ['./stops.tex', local], ['../lost/stops.tex', undefined], ['/texlive/tex/stops.tex', undefined]]) {
    const [issue] = diagnostics({ success: false, diagnostics: [{ file, line: 1, severity: 'error', message: 'Undefined control sequence.' }] }, project);
    assert.equal(issue.path, expected, file);
    const aux = '\\StrataCompileReference{port}{section}{1}{1}{' + file + '}{1}{Port}{current}\n\\newlabel{port}{{1}{1}}';
    const result = compiledReferences({ epoch: 'current', main: 'main.aux', files: { 'main.aux': aux } }, 'StrataCompileReference', project);
    assert.equal(result.rows[0].path, expected ?? null, file);
  }
});

test('BusyTeX diagnostics resolve native errors from the compiler working directory', () => {
  const main = 'atlas/atlas.tex';
  const files = { [main]: '\n\n\n\n\n\\ProcedureUnavailable',
    'atlas.tex': '% Archived root manuscript.\n',
    'atlas/survey.cls': '% Active class.\n',
    'survey.cls': '% Archived root class.\n',
  };
  const locations = [
    ['./atlas.tex', main],
    ['/atlas/atlas.tex', main],
    ['../atlas.tex', 'atlas.tex'],
    ['./missing/atlas.tex', undefined],
    ['./survey.cls', 'atlas/survey.cls'],
    ['/texlive/texmf-dist/tex/latex/survey/survey.cls', undefined],
  ];
  for (const engine of ['pdflatex', 'lualatex']) {
    const project = { main, engine, files };
    for (const [reported, expected] of locations) {
      const message = reported + ':6: Undefined control sequence.';
      for (const outcome of [{ error: message }, { log: message }]) {
        const [issue] = diagnostics({ success: false, ...outcome }, project);
        assert.equal(issue.path, expected, engine + ': ' + reported);
        assert.equal(issue.line, 6, reported);
      }
    }
  }
});

test('Lua diagnostics corroborate a parenthesis prefix that is not an input marker', () => {
  const main = 'atlas/atlas.tex';
  const east = 'atlas/est/mesure.tex';
  const project = { main, engine: 'lualatex', files: { [main]: 'Line 1\nLine 2\nLine 3\n\\typeout{(./est/mesure.tex}\n' +
    '\\message{(calibration note)}\\directlua{error("Root observation needs a unit")}',
    [east]: '% Separate sheet.\nEastern field notes.\nApril readings.\nJuly readings.\nArchive text.',
  } };
  const log = ['(./atlas.tex', '(./est/mesure.tex', '(calibration note)[\\directlua]:1: Root observation needs a unit',
    'stack traceback:', '\t[C]: in function \'error\'', '\t[\\directlua]:1: in main chunk.',
    'l.5 ...ctlua{error("Root observation needs a unit")}', '',
    './atlas.tex:5:  ==> Fatal error occurred, no output PDF file produced!',
  ].join('\n');
  assert.deepEqual(diagnostics({ success: false, log }, project).map(({ message, path, line }) => [message, path, line]), [
    ['Root observation needs a unit', undefined, undefined],
  ]);
});

test('LuaHBTeX word records inherit an omitted baseline and keep their own source row', () => {
  const main = 'article/paper.tex', part = 'article/chapters/measure.tex';
  const sync = [
    'SyncTeX Version:1', 'Input:1:/article/paper.tex', 'Input:5:/article/./chapters/measure.tex',
    'Magnification:1000', 'Unit:1', 'X Offset:0', 'Y Offset:0', '{2',
    '(5,4:8799518,9651486:22609920,462029,127140',
    'h5,3:8799518,9651486:983040,0,0',
    'x5,3:10383523,0', 'x5,3:11038883,0', 'g5,3:13551533,9651486', 'x5,3:14753463,0',
    'g5,4:31409438,9651486', ')', '}2',
  ].join('\n');
  const map = parseSyncTeX(sync, { [main]: '', [part]: '' }, main, null, null, 0, undefined, 'lualatex');
  const [mapped] = sourceCandidates(map, 2, 213, 143);
  assert.equal(mapped.path, part);
  assert.equal(mapped.line, 3);
  const visible = pdfLocation(map, part, 3);
  assert.equal(visible.page, 2);
  assert(visible.left < 213 && visible.right > 213 && visible.top < 143 && visible.bottom > 143);
});

test('keeps PDF block insertions beside styled text without falling back to document end', () => {
  const path = 'main.tex';
  const source = ['\\documentclass{article}', '\\begin{document}', '{\\bfseries A measurement}', '', 'Conclusions.',
    '\\begin{quote}', 'Inside a quotation', '\\end{quote}', '\\end{document}'].join('\n');
  const project = { main: path, files: { [path]: source } };
  const point = (line) => [{ path, line, score: 0, vertical: 0, horizontal: 0 }];
  const target = (line, text) => visualStyleTarget(project.files, point(line), point(line), text);
  const beside = printedInsertionLocation(project, target(3, 'A measurement'));
  const result = assetInsertion(project, beside, 'Example');
  assert.equal(result.changes[path][0].from, source.indexOf('\n\n') + 1);
  assert.equal(printedInsertionLocation(project, target(7, 'Inside a quotation')), null);
  assert.equal(printedInsertionLocation(project, { kind: 'cell' }), null);
});

test('PDF formatting maps a partial multiline selection and can replace or remove its scoped style', () => {
  const path = 'main.tex';
  const raw = '\\begin{document}\nBefore stable \\& reliable\nresults are reported. After.\n\\end{document}';
  const point = (line) => [{ path, line, score: 0, vertical: 0, horizontal: 0 }];
  const found = visualStyleTarget({ [path]: raw }, point(2), point(3), 'stable & reliable results are reported.');
  assert.equal(found.raw, 'stable \\& reliable\nresults are reported.');
  const styled = inlineFormat(found.raw, { family: 'sans', weight: 'bold', shape: '', size: '16' });
  assert.equal(styled, '{\\sffamily\\bfseries\\fontsize{16pt}{19.2pt}\\selectfont stable \\& reliable\nresults are reported.}');
  const inline = 'Before ' + inlineFormat('stable \\& reliable', { family: 'sans', weight: '', shape: 'italic', size: '14' }) + ' after.';
  const existing = visualStyleTarget({ [path]: inline }, point(1), point(1), 'stable & reliable');
  assert.deepEqual(existing.style, { family: 'sans', weight: '', shape: 'italic', size: '14' });
  assert.equal(inline.slice(existing.from, existing.to), inline.slice(7, -7));
  assert.equal(inlineFormat(existing.raw, {}), 'stable \\& reliable');
  const paragraph = raw.replace(found.raw, styled);
  const atEnd = visualStyleTarget({ [path]: paragraph }, point(2), point(4), 'stable & re-\nliable results are reported.');
  assert.equal(inlineFormat(atEnd.raw, {}), found.raw);
  const chinese = '\\begin{document}\n在这里开始写作。\n\\end{document}';
  assert.equal(visualStyleTarget({ [path]: chinese }, point(3), point(3), '在这里开始写作。').line, 2);
  assert.deepEqual(pdfFontFamilies('在这里开始写作。', chinese), []);
  assert.deepEqual(pdfFontFamilies('写作', '% \\setCJKmonofont{Example}\n\\setCJKsansfont{Example}\n' + chinese), ['sans']);
  const styles = { 'my-doc.sty': '% \\setCJKmainfont{Inactive}\n\\setCJKsansfont{Example}\n\\endinput\n\\setCJKmonofont{Later}' };
  assert.deepEqual(pdfFontFamilies('写作', '\\usepackage[option]{other,my-doc}\n' + chinese, styles), ['sans']);
  assert.deepEqual(pdfFontFamilies('写作', '% \\usepackage{my-doc}\n' + chinese, styles), []);
  assert.deepEqual(pdfFontFamilies('写作', chinese + '\\usepackage{my-doc}', styles), []);
  assert.equal(visualStyleTarget({ [path]: 'recover and re-cover' }, point(1), point(1), 're-\ncover'), null);
  assert.equal(visualStyleTarget({ [path]: 'stable and stable' }, point(1), point(1), 'stable'), null);
  assert.equal(visualStyleTarget({ [path]: '$$\nx\n$$' }, point(2), point(2), 'x'), null);
  assert.equal(visualStyleTarget({ [path]: '\\begin{verbatim}\ncode words\n\\end{verbatim}' }, point(2), point(2), 'code words'), null);
});

test('compares only the pinned repository lines and fingerprints the original local file bytes', async () => {
  const create = (contents) => new File([contents], 'résultats.R');
  const range = { fromLine: 2, toLine: 4 };
  const quote = 'gauge <- 6.5\n\n  calibrated <- TRUE';
  const raw = '\uFEFFcontrol <- 4\r\n  gauge <- 6.5\r\n\r\n  calibrated <- TRUE\r\n';
  const report = await compareRepositoryQuote(create(raw), range, quote);
  assert.deepEqual(report, { status: 'match', sha256: createHash('sha256').update(raw).digest('hex') });

  const unix = await compareRepositoryQuote(create(raw.replace(/\r\n/gu, '\n')), range, quote);
  assert.equal(unix.status, 'match');
  assert.notEqual(unix.sha256, report.sha256);
  const otherLine = await compareRepositoryQuote(create(raw), { fromLine: 1, toLine: 3 }, quote);
  assert.deepEqual(otherLine, { status: 'mismatch', sha256: report.sha256 });
  const replaced = await compareRepositoryQuote(create(raw.replace('6.5', '8.5')), range, quote);
  assert.equal(replaced.status, 'mismatch');
  assert.notEqual(replaced.sha256, report.sha256);
  const whitespace = await compareRepositoryQuote(create(raw), range, quote.replace('  calibrated', ' calibrated'));
  assert.equal(whitespace.status, 'mismatch');
  assert.deepEqual(await compareRepositoryQuote(create(raw), { fromLine: 2, toLine: 5 }, quote), { status: 'range' });
  assert.deepEqual(await compareRepositoryQuote(create(raw + '\r\n'), { fromLine: 5, toLine: 5 }, quote),
    { status: 'mismatch', sha256: createHash('sha256').update(raw + '\r\n').digest('hex') });
});

test('refuses unavailable, non-text and oversized local repository source before comparison', async () => {
  const range = { fromLine: 1, toLine: 1 };
  const quote = 'A current quote';
  assert.deepEqual(await compareRepositoryQuote(new File([''], 'empty.txt'), range, quote), { status: 'range' });
  assert.deepEqual(await compareRepositoryQuote(new File([new Uint8Array([0xC3, 0x28])], 'invalid.txt'), range, quote),
    { status: 'unsupported' });
  assert.deepEqual(await compareRepositoryQuote(new File(['value\u0000more'], 'binary.txt'), range, quote),
    { status: 'unsupported' });
  assert.deepEqual(await compareRepositoryQuote(new File(['old\rMac'], 'bare-cr.txt'), range, quote),
    { status: 'unsupported' });
  assert.deepEqual(await compareRepositoryQuote({ size: 1, arrayBuffer: async () => { throw new Error('read failed'); } }, range, quote),
    { status: 'unsupported' });
  let opened = false;
  const oversized = { size: maxRepositoryQuoteFileBytes + 1, async arrayBuffer() { opened = true; } };
  assert.deepEqual(await compareRepositoryQuote(oversized, range, quote), { status: 'size' });
  assert.equal(opened, false);
  const atLimit = quote + '\n' + '.'.repeat(maxRepositoryQuoteFileBytes - quote.length - 1);
  assert.equal((await compareRepositoryQuote(new File([atLimit], 'limit.txt'), range, quote)).status, 'match');
});

test('maps a literal printed passage after standalone horizontal glue for read-only evidence', () => {
  const path = 'paper.tex';
  const raw = 'The reported result was 6.5\\%';
  const printed = 'The reported result was 6.5%';
  const glue = '\\hfill ';
  const row = glue + raw + '.';
  const candidate = (prior, text, others = {}) => {
    const source = prior + '\r\n' + text;
    const files = { ...others, [path]: source };
    const from = source.indexOf(raw);
    const range = { path, from, to: from + raw.length, raw };
    const result = passageSourceFiles(files, range);
    const points = [{ path, line: 2, score: 0, vertical: 0, horizontal: 0 }];
    return { files, result, range, points };
  };
  for (const prior of ['\\newpage', '', '\\par % End the previous paragraph']) {
    const { files, result, range, points } = candidate(prior, row);
    const reverse = visualStyleTarget(result, points, points, printed);
    assert.deepEqual([reverse.path, reverse.from, reverse.to, reverse.raw], [path, range.from, range.to, raw]);
    assert.equal(result[path].length, files[path].length);
    assert.equal(files[path].slice(range.from - glue.length, range.from), glue);
    assert.equal(visualStyleTarget(files, points, points, printed), null);
  }
  const refusals = [
    candidate('A continuing paragraph.', row),
    candidate('% A comment leaves that paragraph open.', row),
    candidate('\\newpage', 'Printed prefix. ' + row),
    candidate('\\newpage', '\\hfillUnknown ' + raw),
    candidate('\\newpage', row + ' \\unknownSuffix'),
    candidate('\\newpage', row, { 'format.sty': '\\def\\hfill#1.{Replacement.}' }),
    candidate('\\newpage', row, { 'format.sty': '\\let\\hfill\\textbf' }),
  ];
  for (const { files, result } of refusals) assert.equal(result, files);
  const duplicate = candidate('\\newpage', row + ' ' + raw + '.');
  assert.equal(visualStyleTarget(duplicate.result, duplicate.points, duplicate.points, printed), null);
});

test('PDF editing preserves source apostrophes and refuses ambiguous printed counterparts', () => {
  const path = 'main.tex';
  const source = "L'école de la côte.";
  const printed = 'L’école de la côte.';
  const files = { [path]: [source, printed].join('\n') };
  const point = { path, line: 1, vertical: 0, horizontal: 0, score: 0 };
  const target = visualTarget(files, [point], printed);
  assert.equal(target.text, source);
  assert.equal(files[path].slice(target.from, target.to), source);
  assert.equal(inlineTextCaret(source, printed, 3), 3);
  assert.equal(visualTarget(files, [point, { ...point, line: 2 }], printed), null);
  assert.equal(inlineTextCaret(files[path], printed, 3), null);
  assert.equal(inlineTextCaret(files[path], printed, 3, () => 1), source.length + 4);
  assert.equal(inlineTextCaret("'quoted'", '’quoted’', 2), null);
});

test('maps a printed apostrophe in manuscript evidence to one exact raw source span', () => {
  const path = 'chapters/tide.tex';
  const quote = "L'amplitude de marée.";
  const printed = 'L’amplitude de marée.';
  const before = '\\section{Relevé}\n';
  const points = [{ path, line: 2, score: 0, vertical: 0, horizontal: 0 }];
  const options = { renderedApostrophe: true };
  const source = { [path]: before + quote + '\n' };
  const { from, to, raw } = visualStyleTarget(source, points, points, printed, options);
  assert.deepEqual({ from, to, raw }, { from: before.length, to: before.length + quote.length, raw: quote });
  assert.equal(visualStyleTarget(source, points, points, printed), null);
  assert.equal(visualStyleTarget({ [path]: before + quote + ' ' + printed }, points, points, printed, options), null);
  assert.equal(visualStyleTarget({ [path]: before + printed }, points, points, quote, options), null);
  assert.equal(visualStyleTarget({ [path]: before + "'Marée'" }, points, points, '’Marée’', options), null);
});

test('structure follows the class, seeds a nested project module and opens an existing preset', () => {
  const project = { main: 'doc/main.tex', files: {
    'doc/main.tex': '\\documentclass{report}\n\\begin{document}\n\\maketitle\n\\input{chapters/methods}\n\\end{document}\n',
    'doc/chapters/methods.tex': '\\chapter{Methods}\nA tested procedure.\n',
  } };
  assert.equal(documentStructure(project).levels[0], 'chapter');
  const methods = structureInsertion(project, null, { kind: 'methods', title: 'Methods', level: 'chapter', separate: true });
  assert.equal(methods.existing.path, 'doc/chapters/methods.tex');
  const abstract = structureInsertion(project, null, { kind: 'abstract' });
  assert.equal(abstract.changes[project.main][0].from, project.files[project.main].indexOf('\\input'));
  const result = structureInsertion(project, null, { kind: 'introduction', title: 'Introduction', level: 'chapter', separate: true });
  assert.equal(result.path, 'doc/chapters/introduction.tex');
  assert.match(result.additions[result.path], /^\\chapter\{Introduction}/);
  assert.match(result.changes[project.main][0].insert, /\\input\{chapters\/introduction}/);
  const included = 'doc/chapters/methods.tex';
  project.files[included] = '\\chapter{{\\bfseries Methods}}\nOriginal chapter body.\n\\chapter{Raw measurements}\nNext chapter body.\n';
  assert.equal(documentStructure(project).headings[0].title, 'Methods');
  const next = structureInsertion(project, { path: included, line: 1 }, { kind: 'heading', title: 'Calibration', level: 'chapter' });
  assert.equal(next.changes[included][0].from, project.files[included].indexOf('\\chapter{Raw'));
  project.files[project.main] = '\\documentclass{acmart}\n\\begin{document}\n\\maketitle\n\\end{document}\n';
  assert.equal(structureInsertion(project, null, { kind: 'abstract' }).changes[project.main][0].from,
    project.files[project.main].indexOf('\\maketitle'));

});

test('places a PDF heading addition after included descendants and before the next section comment', () => {
  const main = 'paper/main.tex', first = 'paper/sections/base.tex';
  const files = {
    [main]: '\\documentclass{article}\n\\begin{document}\n\\input{sections/base}\n\\input{sections/child}\n' +
      '% Comment for the following results.\n\\input{sections/results}\n\\end{document}\n',
    [first]: '% Heading to pick from the PDF.\n\\section*[Brief]{Baseline}\\label{sec:baseline}\nBaseline prose.\n',
    'paper/sections/child.tex': '\\subsection{Calibration}\nChild section body.\n',
    'paper/sections/results.tex': '% File-specific note.\n\\section{Results}\nResult body.\n',
  };
  const project = { main, files };
  const target = visualTarget(files, [{ path: first, line: 2, vertical: 0, horizontal: 0, score: 0 }], 'Baseline');
  assert.equal(target.text, 'Baseline');
  assert.equal(files[first].slice(target.from, target.to), 'Baseline');
  const context = headingInsertionContext(project, target);
  assert.equal(context.heading.starred, true);
  assert.deepEqual(context.levels, ['section', 'subsection']);
  assert.deepEqual(context.target, { path: main, line: 5, at: files[main].indexOf('% Comment'), before: 'Results' });

  const plan = structureInsertion(project, null, { context, kind: 'heading',
    title: 'Paired & reviewed', level: 'subsection', separate: true, unnumbered: true });
  assert.deepEqual(plan.additions, { 'paper/sections/paired-reviewed.tex': '\\subsection*{Paired \\& reviewed}\n\n' });
  assert.deepEqual(plan.changes[main], [{ from: context.target.at, to: context.target.at,
    insert: '\n\n\\input{sections/paired-reviewed}\n\n' }]);
});

test('keeps anchored section writes at an active unique boundary across includes and matter changes', () => {
  const main = 'paper/main.tex', first = 'paper/chapters/base.tex', next = 'paper/chapters/next.tex';
  const files = {
    [main]: '\\documentclass{book}\n\\includeonly{chapters/base}\n\\begin{document}\n' +
      '\\include{chapters/base}\n\\include{chapters/next}\n\\appendix\n\\chapter{Data}\n\\end{document}\n',
    [first]: '\\chapter{A baseline}\\label{ch:baseline}\nContent.\n\\endinput\n\\chapter{Inactive after endinput}\n',
    [next]: '\\chapter{Following chapter}\nContent.\n',
  };
  const project = { main, files };
  const offset = files[first].indexOf('A baseline');
  const target = { path: first, kind: 'heading', from: offset, to: offset + 'A baseline'.length };
  const context = () => headingInsertionContext(project, target);
  const intro = context();
  assert.equal(intro.target.path, main);
  assert.equal(intro.target.at, files[main].indexOf('\\include{chapters/next}'));
  assert.equal(intro.target.before, 'Following chapter');
  files[main] = files[main].replace('\\include{chapters/next}\n', '');
  assert.equal(context().target.before, '\\appendix');
  files[main] = files[main].replace('\\appendix', '\\iftrue\\input{unknown}\\fi\n\\appendix');
  assert.equal(context(), null);
  files[main] = files[main].replace('\\iftrue\\input{unknown}\\fi', '\\input{chapters/base}');
  assert.equal(context(), null);
  assert.equal(headingInsertionContext(project, { ...target, kind: 'paragraph' }), null);
});

test('retains native layout boundaries and blocks unmodelled section placement', () => {
  const main = 'main.tex', first = 'parts/baseline.tex', child = 'parts/wide.tex';
  const before = '\\documentclass{article}\n\\begin{document}\n\\input{parts/baseline}\n';
  const notes = '% Keep this note with the layout.\n';
  const after = '\\section{Discussion}\n\\end{document}\n';
  const files = { [main]: '', [first]: '\\section{Baseline}\nOriginal introduction.\n',
    [child]: '\\section{Wide results}\nLandscape measurements.\n' };
  const project = { main, files };
  const from = files[first].indexOf('Baseline');
  const target = { path: first, kind: 'heading', from, to: from + 'Baseline'.length };
  const context = () => headingInsertionContext(project, target);
  for (const opening of ['\\begin{landscape}', '\\begin{multicols}{2}', '\\begin{multicols*}{2}']) {
    const environment = opening.slice('\\begin{'.length, opening.indexOf('}'));
    files[main] = before + notes + opening + '\n\\input{parts/wide}\n\\end{' + environment + '}\n' + after;
    assert.deepEqual(context().target, { path: main, at: before.length, line: 4, before: 'Wide results' });
  }
  files[main] = before + '\\begin{landscape}\n' + notes + '\\input{parts/wide}\n\\end{landscape}\n' + after;
  files[child] = '\\subsection{Baseline notes}\nOne more observation.\n\\section{Wide results}\nLandscape measurements.\n';
  assert.equal(context().target.path, child);
  assert.equal(context().target.at, files[child].indexOf('\\section{Wide results}'));

  for (const grouping of [
    '\\begin{custom}\\input{parts/wide}\\end{custom}',
    '{\\input{parts/wide}}',
    '\\begingroup\\input{parts/wide}\\endgroup',
    '\\bgroup\\input{parts/wide}\\egroup',
    '\\begin{multicols}{2}[\\input{parts/wide}]\\end{multicols}',
    '\\subsection[\\input{parts/wide}]{An optional argument}',
    '\\input\\selectedchapter',
  ]) {
    files[main] = before + grouping + '\n' + after;
    assert.equal(context(), null, grouping);
  }
  files[main] = before + '\\section{Discussion}\n\\begingroup\\input{parts/double}\\endgroup\n\\end{document}\n';
  files['parts/double.tex'] = '\\input{parts/baseline}\n';
  assert.equal(context(), null);
});

test('keeps a new section source anchor through adjacent edits and the linked-file undo and redo', () => {
  const doc = new Y.Doc();
  const main = 'main.tex', path = 'sections/a.tex', raw = '\\section{A}';
  const linkedSource = raw + '\n\n';
  putProject(doc, { main, engine: 'pdflatex', files: { [main]: '\\begin{document}\n\\end{document}\n' } });
  const { files } = projectMaps(doc);
  const owner = files.get(main), undo = sourceUndoManager(owner);
  withSourceUndo(undo, [files, owner], (origin) => doc.transact(() => {
    addFiles(doc, { [path]: linkedSource });
    applySourceEdit(doc, main, owner.toString(), [{ from: 17, to: 17, insert: '\n\\input{sections/a}' }]);
  }, origin), true);
  const anchor = anchorSection(files, { path, raw, title: 'A', from: 0 });
  const entry = { anchor, linkedSource };
  const resolve = () => sectionSource(doc, files, anchor);
  assert.deepEqual(resolve().body, { path, line: 2, column: 1 });
  assert.equal(sectionUndoBlocked(files, entry), false);
  const note = '% Other author\n';
  files.get(path).insert(0, note);
  assert.equal(resolve().line, 2);
  assert.equal(resolve().body.line, 3);
  assert.equal(sectionUndoBlocked(files, entry), true);
  files.get(path).delete(0, note.length);
  undo.undo();
  assert.equal(resolve(), null);
  assert.equal(files.has(path), false);
  undo.redo();
  assert.equal(resolve().line, 1);
  files.set(path, new Y.Text(linkedSource));
  assert.equal(resolve(), null);
  doc.destroy();
});

test('does not skip an obsolete undo item into a linked section with peer writing', () => {
  const doc = new Y.Doc(), main = 'main.tex', path = 'sections/results.tex', raw = '\\section{Results}';
  const content = raw + '\n\n';
  putProject(doc, { main, engine: 'pdflatex', files: { [main]: 'Baseline.\n' } });
  const { files } = projectMaps(doc);
  const root = files.get(main), manager = sourceUndoManager(root);
  withSourceUndo(manager, [files, root], (origin) => doc.transact(() => {
    addFiles(doc, { [path]: content });
    root.insert(root.length, '\\input{sections/results}\n');
  }, origin), true);
  const anchor = anchorSection(files, { path, raw, title: 'Results', from: 0 });
  const insertion = manager.undoStack.at(-1);
  insertion.meta.set(sectionUndo, { anchor, linkedSource: content });
  doc.transact(() => files.get(path).insert(files.get(path).length, 'Shared result.\n'), 'another author');
  doc.transact(() => root.insert(0, 'Temporary.\n'), visualOrigin);
  doc.transact(() => root.delete(0, 'Temporary.\n'.length), 'another author');
  assert.equal(undoBeforeChangedSection(files, manager), false);
  assert.equal(manager.undoStack.at(-1), insertion);
  assert.match(root.toString(), /\\input\{sections\/results}/);
  assert.equal(files.get(path).toString(), content + 'Shared result.\n');
  files.delete(path);
  assert.equal(undoBeforeChangedSection(files, manager), null);
  manager.undo();
  assert.equal(root.toString(), 'Baseline.\n');
  doc.destroy();
});

test('binds a printed section to its exact source row with repeated text on a physical page', async () => {
  const path = 'chapter.tex', raw = '\\section{Shared heading}';
  const heading = { path, title: 'Shared heading', raw, from: 0, line: 1 };
  const entry = { path, line: 1, kind: 'x', page: 2, top: 90, bottom: 103, left: 312, right: 410 };
  const repeated = { ...entry, line: 3, left: 72, right: 170 };
  const records = new Map([[1, [entry]], [3, [repeated]]]);
  const build = { project: { files: { [path]: raw } },
    map: { lines: new Map([[path, records]]), pages: new Map([[2, [repeated, entry]]]) } };
  const item = (x) => ({ str: 'Shared heading', width: 98, transform: [12, 0, 0, 12, x, 700], fontName: 'roman' });
  const reader = { async page(number) {
    assert.equal(number, 2);
    return { getViewport: () => ({ viewBox: [0, 0, 600, 800], userUnit: 1 }),
      getTextContent: async () => ({ items: [item(72), item(312)], styles: { roman: { ascent: 0.8, descent: -0.2 } } }) };
  } };
  const { signal } = new AbortController();
  assert.equal((await printedSection(build, heading, reader, signal)).left, 312);
  repeated.line = 1;
  assert.equal(await printedSection(build, heading, reader, signal), null);
  build.project.files[path] = '\\section{Other heading}';
  assert.equal(await printedSection(build, heading, reader, signal), null);
});

test('pastes quoted records into LaTeX tables and matrices despite punctuation in the heading', () => {
  for (const [delimiter, punctuation] of [[',', ';'], [';', ','], ['\t', ',']]) {
    const heading = ['Office', 'city', 'district'].join(punctuation);
    const text = heading + delimiter + 'Note\r\n0017' + delimiter + '"North\t""Bay""\nSouth"';
    const expected = [[heading, 'Note'], ['0017', 'North\t"Bay"\nSouth']];
    assert.deepEqual(clipboardTable({ text }, true), expected);
    assert.deepEqual(readMatrixClipboard({ text }, true).rows, expected);
  }
  for (const [text, expected] of [
    ['a;b;c,"A,B"', [['a;b;c', 'A,B']]],
    ['"A;B";a,b,c', [['A;B', 'a,b,c']]],
    ['ID\tAlbany,"NY",Boston,"MA"', [['ID', 'Albany,"NY",Boston,"MA"']]],
  ]) {
    assert.deepEqual(clipboardTable({ text }, true), expected);
    assert.deepEqual(readMatrixClipboard({ text }, true).rows, expected);
  }
  assert.equal(clipboardTable({ text: 'Office,Note\n0017,"North\nSouth"' }), null);
  assert.deepEqual(clipboardTable({ text: 'a,b,c\td\n1,2,3\t4' }), [['a,b,c', 'd'], ['1,2,3', '4']]);
});

test('pastes complete plain records when header punctuation outnumbers delimiters', () => {
  const long = 'X'.repeat(65_536);
  for (const separator of [',', ';']) {
    const header = ['Area', 'Block', 'Zone'].join(separator === ',' ? ';' : ',');
    const rows = [[header, 'Note'], ['1', long], ['2', 'yard']];
    const text = rows.map(row => row.join(separator)).join('\r\n');
    assert.deepEqual(clipboardTable({ text }, true), rows);
  }
  const mixed = 'Code\tDept,"Name",Note\nA\t1,"X",dock\nB\t2,"Y",' + long;
  assert.deepEqual(clipboardTable({ text: mixed }, true)[0], ['Code\tDept', 'Name', 'Note']);
  const tabs = [['ID', long + ',stage,location'], ['1', 'North,US,"NY"'], ['2', 'South,US,"AL"']];
  assert.deepEqual(clipboardTable({ text: tabs.map(row => row.join('\t')).join('\n') }), tabs);
});

test('keeps tab columns and literal city quotes when pasting plain text with repeated commas', () => {
  const rows = [['ID', 'Code', 'City,State'], ['01', 'US', 'Albany,"NY"'], ['02', 'US', 'Boston,MA']];
  const text = rows.map((row) => row.join('\t')).join('\n');
  assert.deepEqual(clipboardTable({ text }), rows);
  assert.deepEqual(readMatrixClipboard({ text }, true).rows, rows);
});

test('reopens a single table or matrix column without guessing separators or dropping the last row', () => {
  for (const rows of [
    [['Last, First'], ['Fox, Grey']],
    [['SKU; code'], ['B; 42']],
    [['Amount'], [''], ['']],
    [[''], ['"section"'], ['A\tB'], ['two\nlines'], ['']],
  ]) {
    const text = clipboardTableText(rows);
    assert.deepEqual(clipboardTable({ text }, true), rows);
    assert.deepEqual(readMatrixClipboard({ text }, true).rows, rows);
  }
  assert.deepEqual(clipboardTable({ text: clipboardTableText([['']]) }, true, { preserveBlanks: true }), [['']]);
  assert.equal(clipboardTableText([['Last, First', 'City; region']]), 'Last, First\tCity; region');
  assert.equal(clipboardTableText([]), '');
});

test('limits pasted HTML row spans to their own row group', () => {
  const cell = (text, rowSpan = 1) => ({ text, rowSpan, colSpan: 1 });
  const head = {}, first = {}, last = {};
  for (const span of [0, 99]) {
    const rows = [
      { parentElement: head, cells: [cell('Name', span), cell('Value')] },
      { parentElement: first, cells: [cell('Tea', span), cell('2')] },
      { parentElement: first, cells: [cell('3')] },
      { parentElement: last, cells: [cell('Coffee'), cell('4')] },
    ];
    assert.deepEqual(htmlTableRows({ rows }, item => item.text),
      [['Name', 'Value'], ['Tea', '2'], ['', '3'], ['Coffee', '4']]);
  }
});

test('clipboard TSV preserves quoted fields, blank cells, and rejects oversize tables', () => {
  const rows = [['Sensor', 'Reading', ''], ['Remote', '56\tlux', '100% & rising'], ['', '47 lux', '']];
  assert.deepEqual(clipboardTable({ text: clipboardTableText(rows) }), rows);
  assert.equal(clipboardTable({ text: 'Ordinary sentence.' }), null);
  assert.equal(tableClipboardRange({ text: 'Ordinary text\nwith a line break' }), null);
  assert.deepEqual(tableClipboardRange({ text: '0007\t\n\t25%' }), [['0007', ''], ['', '25%']]);
  assert.throws(() => clipboardTable({ text: 'col\t'.repeat(11) }), /10 columns/);
});


test('keeps a room overlap at an offline deletion open until its precise change is restored', () => {
  const name = 'paper.tex';
  const project = (text) => ({ title: 'Ledger', main: name, engine: 'pdflatex', files: { [name]: text } });
  const base = project('\\begin{document}\nTotal 1200 units.\nReference 205 units.\n\\end{document}\n');
  const draft = project(base.files[name].replace('Total 1200 units.\n', ''));
  const current = project(draft.files[name].replace('Reference 205', '1300Reference 210'));
  const neighbour = project(draft.files[name].replace('205', '210'));
  const overlap = overlappingRoomDraft(base.files, draft.files, current.files);
  assert.deepEqual(overlap.overlapFiles, [name]);
  assert.deepEqual(overlappingRoomDraft(base.files, draft.files, neighbour.files).overlapFiles, []);
  const saved = { ...draft, ...overlap };
  const [line] = versionFileDiff(draft.files[name], current.files[name]);
  const [prefix, amount] = versionInlineChanges(line);
  assert.deepEqual([prefix.saved, prefix.current, amount.saved, amount.current], ['', '1300', '05', '10']);
  const amountOnly = restorationPlan(saved, current, [{ path: name, group: amount }]);
  assert.equal(roomOverlapRemains(saved, amountOnly.files), true);
  const prefixOnly = restorationPlan(saved, current, [{ path: name, group: prefix }]);
  assert.deepEqual(prefixOnly.files, neighbour.files);
  assert.equal(roomOverlapRemains(saved, prefixOnly.files), false);

  const removed = overlappingRoomDraft(base.files, draft.files, {});
  assert.deepEqual(removed.roomOverlapRanges, [{ path: name, ranges: null }]);
  assert.equal(roomOverlapRemains({ ...draft, ...removed }, {}), true);
  assert.equal(roomOverlapRemains({ ...draft, ...removed }, draft.files), false);
});

test('restores a selected literal change with CRLF and Unicode while retaining unrelated edits and line anchors', async () => {
  const path = 'parts/findings.tex';
  const savedText = 'Saved 🧪  prose.\r\nStable comment location.\r\nSaved final result.\r\n';
  const currentText = 'Wrong 🥼 prose.\r\nStable comment location.\r\nCurrent final result.';
  const data = { title: 'Research', main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': '\\input{parts/findings}', [path]: currentText } };
  const doc = new Y.Doc();
  putProject(doc, data);
  const { files, comments } = projectMaps(doc);
  comments.set('reader', { ...anchorComment(doc, path, 2), body: 'Preserve this comment.' });
  const undo = sourceUndoManager(files.get(path));
  const current = snapshot(doc);
  const saved = { ...data, files: { ...data.files, [path]: savedText } };
  const groups = await versionFileDiff(savedText, currentText);
  assert.equal(groups.length, 2);
  const plan = restorationPlan(saved, current, [{ path, group: groups[0] }]);
  assert.equal(plan.files[path], 'Saved 🧪  prose.\r\nStable comment location.\r\nCurrent final result.');
  assert.equal(restoreRevision(doc, plan, undo), true);
  assert.equal(snapshot(doc).files[path], plan.files[path]);
  assert.deepEqual(commentLocation(doc, comments.get('reader')), { path, line: 2 });
  undo.undo();
  assert.equal(snapshot(doc).files[path], currentText);
  undo.redo();
  assert.equal(snapshot(doc).files[path], plan.files[path]);
  undo.undo();
  const exact = restorationPlan(saved, current, [{ path }]);
  assert.equal(restoreRevision(doc, exact, undo), true);
  assert.equal(snapshot(doc).files[path], savedText);
  assert.deepEqual(commentLocation(doc, comments.get('reader')), { path, line: 2 });
  undo.undo();
  assert.equal(snapshot(doc).files[path], currentText);
  assert.deepEqual(commentLocation(doc, comments.get('reader')), { path, line: 2 });
  doc.destroy();
});

test('restores one change in a legacy source without rewriting its other changes or line endings', () => {
  const path = 'main.tex';
  for (const [first, second] of [['\r', '\r'], ['\n', '\n'], ['\r\n', '\r\n'], ['\r', '\r\n']]) {
    const source = ['\\begin{document}', 'Saved 🧪 finding.', 'Stable third line.', 'Stable fourth line.',
      'Stable fifth line.', 'Saved supporting result.', '\\end{document}'].join(first);
    const savedText = source.replace('fifth line.' + first, 'fifth line.' + second);
    const currentText = savedText.replace('Saved 🧪 finding.', 'Working first finding.')
      .replace('Saved supporting result.', 'Keep this collaborator’s change.');
    const current = { title: 'History', main: path, engine: 'pdflatex', files: { [path]: currentText } };
    const saved = { ...current, files: { [path]: savedText } };
    const groups = versionFileDiff(savedText, currentText);
    assert.deepEqual(groups.map(({ oldLine, newLine }) => [oldLine, newLine]), [[2, 2], [6, 6]]);
    const doc = new Y.Doc();
    putProject(doc, current);
    const { files, comments } = projectMaps(doc);
    const text = files.get(path);
    const undo = sourceUndoManager(text);
    comments.set('coauthor', { ...anchorComment(doc, path, 6), body: 'Keep this with the supporting result.' });
    const comment = () => commentLocation(doc, comments.get('coauthor'));
    assert.deepEqual(comment(), { path, line: 6 });
    const plan = restorationPlan(saved, snapshot(doc), [{ path, group: groups[0] }]);
    assert.equal(restoreRevision(doc, plan, undo), true);
    assert.equal(snapshot(doc).files[path], savedText.replace('Saved supporting result.', 'Keep this collaborator’s change.'));
    assert.deepEqual(comment(), { path, line: 6 });
    undo.undo();
    assert.equal(snapshot(doc).files[path], currentText);
    text.insert(0, 'A new first line.' + first);
    assert.deepEqual(comment(), { path, line: 7 });
    doc.destroy();
  }
});

test('recovery validates the combined paths and records files and settings as one collaborative source undo', () => {
  const data = { title: 'Working draft', main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': 'Main', 'notes.tex': 'Latest' } };
  const saved = { ...data, main: 'paper.tex', engine: 'xelatex', regenerateBibliography: true,
    files: { 'main.tex': 'Main', 'notes.tex': 'Latest', 'paper.tex': 'Old main', 'figures/microscope.png': new Uint8Array([0, 2, 9]) } };
  const doc = new Y.Doc();
  putProject(doc, data);
  const { files, settings } = projectMaps(doc);
  const undo = sourceUndoManager(files.get('notes.tex'));
  const current = snapshot(doc);
  const selection = [{ path: 'paper.tex' }, { setting: 'main' }, { path: 'figures/microscope.png' },
    { setting: 'engine' }, { setting: 'regenerateBibliography' }];
  assert.throws(() => restorationPlan(saved, current, [{ setting: 'main' }]), /valid main/);
  assert.throws(() => restorationPlan(saved, { ...current, files: { ...current.files, figures: '' } }, selection), /folder share/);
  const plan = restorationPlan(saved, current, selection);
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  projectMaps(peer).files.get('notes.tex').insert(0, 'Peer ');
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  assert.equal(restoreRevision(doc, plan, undo), false);
  assert.equal(files.has('paper.tex'), false);
  assert.equal(restoreRevision(doc, restorationPlan(saved, snapshot(doc), selection), undo), true);
  assert.equal(settings.get('main'), 'paper.tex');
  assert.deepEqual(files.get('figures/microscope.png'), new Uint8Array([0, 2, 9]));
  undo.undo();
  assert.equal(settings.get('main'), 'main.tex');
  assert.equal(settings.get('engine'), 'pdflatex');
  assert.equal(settings.get('regenerateBibliography'), false);
  assert.equal(files.has('paper.tex'), false);
  assert.equal(files.has('figures/microscope.png'), false);
  assert.equal(files.get('notes.tex').toString(), 'Peer Latest');
  undo.redo();
  assert.equal(settings.get('engine'), 'xelatex');
  assert.equal(settings.get('regenerateBibliography'), true);
  assert.equal(files.get('paper.tex').toString(), 'Old main');
  assert.equal(files.get('notes.tex').toString(), 'Peer Latest');
  peer.destroy();
  doc.destroy();
});

test('restores a saved worksheet binding with matching workbook bytes and one undo', async () => {
  const main = 'main.tex';
  const workbook = 'data/measurements.csv';
  const id = 'b'.repeat(32);
  const rows = [['Sensor', 'Reading'], ['0007', '45']];
  const bytes = new TextEncoder().encode('Sensor,Reading\n0007,45\n');
  const recipe = await createWorksheetLink(workbook, { rows, sheets: [{ name: 'Private data tab' }], index: 0, range: 'A1:B2' }, 0, 1);
  const table = tableSource(rows, '', '', true, false, false, worksheetBindingMarker(id));
  const original = { title: 'Measurements', main, engine: 'pdflatex', files: { [main]: 'Working draft.\n', [workbook]: bytes } };
  const version = { ...original, files: { ...original.files, [main]: table }, worksheetBindings: { [id]: recipe } };
  const session = await createSession(undefined, structuredClone(version));
  const restored = new Y.Doc();
  const old = new Y.Doc();
  try {
    const copied = snapshot(session.doc);
    assert.deepEqual(captureWorksheetBindings(session.doc, copied.files), version.worksheetBindings);
    assert.equal(Object.hasOwn(copied, 'worksheetBindings'), false);
    putProject(restored, { ...original, files: { ...original.files, [workbook]: bytes.slice() } });
    const undo = sourceUndoManager(projectMaps(restored).files.get(main));
    const links = worksheetBindings(restored);
    const chooseTable = [{ path: main }];
    const plan = restorationPlan(version, snapshot(restored), chooseTable);
    assert.equal(restoreRevision(restored, plan, undo), true);
    assert.deepEqual(links.get(id), recipe);
    assert.equal(undo.undoStack.length, 1);
    undo.undo();
    assert.equal(snapshot(restored).files[main], original.files[main]);
    assert.equal(links.has(id), false);
    undo.redo();
    assert.equal(snapshot(restored).files[main], table);
    assert.deepEqual(links.get(id), recipe);

    putProject(old, { ...original, files: { ...original.files, [workbook]: new TextEncoder().encode('Sensor,Reading\n0012,44\n') } });
    const before = snapshot(old);
    const oldLinks = worksheetBindings(old);
    const partial = restorationPlan(version, before, chooseTable);
    oldLinks.set(id, recipe);
    assert.equal(restoreRevision(old, partial), false);
    assert.deepEqual(snapshot(old), before);
    oldLinks.delete(id);
    assert.equal(restoreRevision(old, partial), true);
    assert.equal(snapshot(old).files[main], table);
    assert.equal(oldLinks.has(id), false);

    const qualify = restorationPlan(version, snapshot(old), [{ path: workbook }]);
    const conflict = { ...recipe, sheet: 'Another sheet' };
    oldLinks.set(id, conflict);
    assert.equal(restoreRevision(old, qualify), false);
    assert.deepEqual(oldLinks.get(id), conflict);
    assert.deepEqual(snapshot(old).files[workbook], before.files[workbook]);
    oldLinks.delete(id);
    assert.equal(restoreRevision(old, qualify), true);
    assert.deepEqual(oldLinks.get(id), recipe);
    assert.deepEqual(snapshot(old).files[workbook], bytes);

    for (const comments of [null, []]) {
      const zip = new ZipReader(new BlobReader(await exportProject(version, comments)));
      try {
        const entries = await zip.getEntries();
        assert.deepEqual(entries.map(({ filename }) => filename).sort(),
          [main, workbook, ...(comments ? ['.strata-review.json'] : [])].sort());
        assert.equal(await entries.find(({ filename }) => filename === main).getData(new TextWriter()), table);
        const metadata = comments
          ? await entries.find(({ filename }) => filename === '.strata-review.json').getData(new TextWriter())
          : new TextDecoder().decode(zip.comment);
        assert.doesNotMatch(metadata, /worksheetBindings|Private data tab/u);
        assert.equal(metadata.includes(recipe.digest), false);
      } finally { await zip.close(); }
    }
  } finally {
    session.close();
    restored.destroy();
    old.destroy();
  }
});

test('keeps the worksheet binding from the offline draft when room synchronization changes the binding map', async () => {
  const main = 'main.tex';
  const id = 'c'.repeat(32);
  const rows = [['Measure'], ['65']];
  const recipe = await createWorksheetLink('data/room.csv', { rows, sheets: [{ name: 'Run 1' }], index: 0, range: 'A1:A2' }, 0, 1);
  const text = tableSource(rows, '', '', true, false, false, worksheetBindingMarker(id));
  const doc = new Y.Doc();
  try {
    const data = { title: 'Room notes', main, engine: 'pdflatex', files: { [main]: text } };
    putProject(doc, data);
    const links = worksheetBindings(doc);
    const before = { ...snapshot(doc), id: 'old', reason: 'before-room-sync', comments: [] };
    let entries = [before];
    const session = { doc, persistent: true, saveRecovery(entry) {
      entries = structuredClone(addRecoveryPoint(entries, entry));
      return entries;
    } };
    links.set(id, recipe);
    const [first] = await saveRoomDraft(session);
    assert.deepEqual(first.worksheetBindings, { [id]: recipe });
    assert.equal(entries.length, 2);
    const afterSync = captureRoomDraft(session);
    let saved;
    const recover = (transaction) => { saved = afterSync(transaction); };
    doc.on('afterTransaction', recover);
    links.delete(id);
    doc.off('afterTransaction', recover);
    assert.deepEqual((await saved)[0].worksheetBindings, first.worksheetBindings);
    assert.deepEqual(captureWorksheetBindings(doc, snapshot(doc).files), {});
  } finally { doc.destroy(); }
});

test('rotates automatic drafts while preserving a successful build and sharing unchanged figure bytes', () => {
  const frame = { title: 'Field report', main: 'main.tex', engine: 'pdflatex' };
  const record = (id, reason, text = id) => ({ id, reason, ...frame, files: {
    'main.tex': text, 'figures/calibration.png': new Uint8Array([7, 42, 19]),
  } });
  const opened = addRecoveryPoint([], record('first', 'opened'));
  assert.equal(addRecoveryPoint(opened, record('second', 'opened', 'first')), opened);
  const compiled = addRecoveryPoint(opened, record('checked', 'compiled', 'first'));
  assert.deepEqual(compiled.map(({ id }) => id), ['checked']);
  let retained = compiled;
  for (let index = 0; index < 20; ++index) retained = structuredClone(addRecoveryPoint(retained, record('draft-' + index, 'draft')));
  assert.equal(retained.length, 16);
  assert.equal(retained[0].id, 'draft-19');
  assert.equal(retained.at(-1).id, 'checked');
  assert.ok(retained.every(({ files }) => files['figures/calibration.png'] === retained[0].files['figures/calibration.png']));
  assert.equal(sameRevision(compiled[0], record('cloned', 'opened', 'first')), true);
  assert.deepEqual(changedVersionFiles(compiled[0].files, retained[0].files).map(({ path }) => path), ['main.tex']);
});

test('adds late room overlap metadata to the same unreviewed offline draft', () => {
  const draft = { id: 'offline', time: 10, reason: 'before-room-sync', main: 'main.tex',
    files: { 'main.tex': 'Local edit\n' }, comments: [{ id: 'review', body: 'Check this' }] };
  const overlap = { ...structuredClone(draft), id: 'overlap', time: 20, overlapFiles: ['main.tex'],
    roomOverlapRanges: { 'main.tex': [{ from: 0, to: 10 }] } };
  const entries = addRecoveryPoint([draft], overlap);
  assert.deepEqual(entries, [{ ...draft, overlapFiles: overlap.overlapFiles, roomOverlapRanges: overlap.roomOverlapRanges }]);
  assert.equal(addRecoveryPoint(entries, overlap), entries);
  assert.equal(addRecoveryPoint([{ ...draft, roomOverlapReviewed: true }], overlap).length, 2);
  assert.equal(addRecoveryPoint([draft], { ...overlap, comments: [] }).length, 2);
});

test('a pre-restoration recovery point keeps current discussions and evidence for identical source', () => {
  const first = { id: 'first', reason: 'before-restore', title: 'Study', main: 'main.tex',
    files: { 'main.tex': 'Same source' }, comments: [{ id: 'one', body: 'Old comment' }] };
  const history = [first];
  const current = { ...first, id: 'current', comments: [{ id: 'one', body: 'New comment' }] };
  const recovered = addRecoveryPoint(history, current);
  assert.deepEqual(recovered, [current, first]);
  assert.equal(addRecoveryPoint(recovered, { ...current, id: 'same' }), recovered);
  const withEvidence = { ...current, id: 'evidence', reviewEvidenceUnavailable: true };
  assert.deepEqual(addRecoveryPoint(recovered, withEvidence), [withEvidence, current, first]);
});


test('refuses to claim a recovery point when the two protected drafts fill its budget', () => {
  const attachment = (marker) => {
    const bytes = new Uint8Array(31 * 1024 * 1024);
    bytes[0] = marker;
    return bytes;
  };
  const record = (id, reason, firstByte) => ({
    id, reason, main: 'main.tex', files: {
      'main.tex': id, 'plate-a.pdf': attachment(firstByte),
      'plate-b.pdf': attachment(firstByte + 1), 'plate-c.pdf': attachment(firstByte + 2),
    },
  });
  const compiled = record('build', 'compiled', 10);
  const beforeRoom = record('room', 'before-room-sync', 20);
  const history = addRecoveryPoint(addRecoveryPoint([], compiled), beforeRoom);
  const beforeDelete = { ...beforeRoom, id: 'delete', reason: 'before-delete', detail: 'plate-a.pdf',
    files: { ...beforeRoom.files, 'plate-a.pdf': attachment(30) } };
  assert.throws(() => addRecoveryPoint(history, beforeDelete), /local history limit/);
  assert.deepEqual(history.map(({ id }) => id), ['room', 'build']);
  const afterDelete = { ...beforeDelete, files: { ...beforeDelete.files } };
  delete afterDelete.files['plate-a.pdf'];
  for (const [index, version] of [beforeRoom, compiled].entries()) {
    const paths = Object.keys(version.files);
    const restored = restorationPlan(history[index], afterDelete, paths.map((path) => ({ path })));
    for (const path of paths) assert.equal(restored.files[path], version.files[path]);
  }
  assert.equal(addRecoveryPoint(history, { ...beforeRoom, id: 'repeated' }), history);
});


const namedBlob = (blob, name) => Object.assign(blob, { name });
const exchangeFixture = (files, settings = {}) => ({ title: 'Instrument trial', main: 'main.tex', engine: 'pdflatex',
  files: { 'main.tex': '\\documentclass{article}', ...files }, ...settings });

test('returns a portable proposal with a content verified baseline, workbooks, and stable review threads', async () => {
  const asset = new Uint8Array([88, 12, 28, 33]);
  const threadId = 'c'.repeat(48);
  const project = exchangeFixture({ 'main.tex': 'Baseline\r\n', 'data/points.xlsx': asset,
    'main.aux': new Uint8Array([4]), 'main.log': new Uint8Array([5]), 'main.toc': new Uint8Array([6]), 'extras/.DS_Store': new Uint8Array([8]) });
  const note = { id: threadId, path: 'main.tex', line: 1, body: 'Check baseline', author: 'Author', replies: [] };
  const { zip, base } = await makeReviewRequest(project, [note]);
  const original = await openProjectArchive(namedBlob(zip, 'trial.review-request.zip'));
  assert.deepEqual(Object.keys(original.files).sort(), ['data/points.xlsx', 'main.tex']);
  assert.equal(original.files['main.tex'], 'Baseline\n');
  assert.deepEqual(original.files['data/points.xlsx'], asset);
  assert.equal(original.comments[0].id, threadId);
  assert.equal(original.exchange.kind, 'request');
  const response = await makeReviewResponse({ ...original, files: { ...original.files, 'main.tex': 'Reviewer\r\n',
    'main.log': new Uint8Array([7]), 'main.toc': new Uint8Array([8]) } }, original.comments, original.exchange, 'Reviewer');
  const reviewed = await openProjectArchive(namedBlob(response, 'trial.review-return.zip'));
  assert.deepEqual(Object.keys(reviewed.files).sort(), ['data/points.xlsx', 'main.tex']);
  assert.equal(reviewed.files['main.tex'], 'Reviewer\n');
  assert.equal(reviewed.exchange.reviewer, 'Reviewer');
  assert.equal(reviewed.exchange.kind, 'response');
  assert.equal(await verifyReviewBase(base, reviewed), true);
  assert.equal(await verifyReviewBase(original, reviewed), true);
  assert.equal(await verifyReviewBase({ ...original, files: { ...original.files, 'main.tex': 'Changed baseline' } }, reviewed), false);
  assert.equal(await verifyReviewBase({ ...original, comments: [] }, reviewed), false);
  const legacy = await openProjectArchive(namedBlob(await exportProject(project, [note]), 'legacy.review.zip'));
  assert.equal(legacy.exchange, undefined);
});

test('merges independent source regions and requires an explicit choice when both authors edited one region', () => {
  const path = 'paper/results.tex';
  const original = 'Fixed header.\nOverlap line.\n\nStable reference.\n\nOld safe line.\n\nTail.\n';
  const local = 'My inserted prefix.\nFixed header.\nMy overlap line.\n\nStable reference.\n\nOld safe line.\n\nTail.\n';
  const incoming = 'Fixed header.\nReviewer overlap line.\n\nStable reference.\n\nReviewer safe line.\n\nTail.\n';
  const base = exchangeFixture({ [path]: original });
  const reviewed = exchangeFixture({ [path]: incoming });
  const doc = new Y.Doc();
  putProject(doc, exchangeFixture({ [path]: local }));
  const current = snapshot(doc);
  const result = buildReviewProposal(base, reviewed, current, []);
  assert.deepEqual(result.rows.map(({ conflict, line, current }) => [conflict, line, current]),
    [[true, 3, 'My overlap line.\n'], [false, 7, 'Old safe line.\n']]);
  const [overlap, safe] = result.rows;
  const decisions = new Map([[safe.id, { mode: 'accept' }], [overlap.id, { mode: 'manual', text: 'Combined overlap line.\n' }]]);
  const plan = reviewProposalPlan(current, reviewed, result, decisions);
  assert.equal(plan.draft.files[path], 'My inserted prefix.\nFixed header.\nCombined overlap line.\n\nStable reference.\n\nReviewer safe line.\n\nTail.\n');
  assert.equal(current.files[path], local);
  const text = projectMaps(doc).files.get(path);
  const undo = sourceUndoManager(text);
  assert.equal(restoreRevision(doc, plan, undo), true);
  assert.equal(text.toString(), local.replace('My overlap line.', 'Combined overlap line.').replace('Old safe line.', 'Reviewer safe line.'));
  undo.undo();
  assert.equal(text.toString(), local);
  assert.equal(buildReviewProposal(base, reviewed, { ...current, files: { ...current.files, [path]: incoming } }, []).rows.length, 0);
  assert.equal(restoreRevision(doc, plan, undo), true);
  text.insert(0, 'Peer change. ');
  assert.equal(restoreRevision(doc, plan, undo), false);
  doc.destroy();
});

test('suggests combining disjoint changes on the same source line and keeps overlapping or ambiguous edits unresolved', () => {
  const path = 'main.tex';
  const cases = [
    {
      original: 'Measured decline was 14.2\\% for January.\n',
      current: 'Measured decline was 14.2\\% for January after excluding incomplete records.\n',
      proposed: 'Measured decline was 13.2\\% for January.\n',
      combined: 'Measured decline was 13.2\\% for January after excluding incomplete records.\n',
      highlights: [' after excluding incomplete records', '3'],
    },
    {
      original: '一月🟢，样本为 1200 项。\r\n',
      current: '一月🟡，样本为 1200 项。\r\n',
      proposed: '一月🟢，样本为 1100 项。\r\n',
      combined: '一月🟡，样本为 1100 项。\r\n',
      highlights: ['🟡', '1'],
    },
    {
      original: 'Measured 14.2\\%.\n', current: 'Measured 12.2\\%.\n', proposed: 'Measured 13.2\\%.\n',
      highlights: ['2', '3'],
    },
    { original: 'Label aaa has 24 values.\n', current: 'Label aaaa has 24 values.\n', proposed: 'Label aaa has 25 values.\n' },
    { original: 'A B C.\n', current: 'A first B C.\n', proposed: 'A second B C.\n' },
    { original: 'Row A.\nRow B.\n', current: 'Row First A.\nRow Second B.\n', proposed: 'Row A revised.\nRow B.\n' },
  ];
  for (const { original, current: local, proposed, combined, highlights } of cases) {
    const base = exchangeFixture({ [path]: original });
    const current = exchangeFixture({ [path]: local });
    const reviewed = exchangeFixture({ [path]: proposed });
    const proposal = buildReviewProposal(base, reviewed, current, []);
    const [row] = proposal.rows;
    assert.equal(row.conflict, true);
    assert.equal(row.lineEdits?.merged, combined);
    assert.equal(reviewProposalPlan(current, reviewed, proposal, new Map()).files[path], local);
    if (row.lineEdits) {
      assert.deepEqual([local.slice(...row.lineEdits.current), proposed.slice(...row.lineEdits.proposed)], highlights);
    }
    if (combined !== undefined) {
      const choices = new Map([[row.id, { mode: 'manual', text: row.lineEdits.merged }]]);
      const plan = reviewProposalPlan(current, reviewed, proposal, choices);
      assert.equal(plan.files[path], combined);
    }
  }
});

test('handles simultaneous insertions and adjacent nonoverlapping edits across line boundaries', () => {
  for (const [baseText, ours, theirs, count, conflict, next] of [
    ['A\nB\nC\n', 'A\nMy insertion\nB\nC\n', 'A\nReviewer insertion\nB\nC\n', 1, true, 'A\nReviewer insertion\nB\nC\n'],
    ['A\nB\nC\n', 'My first line\nB\nC\n', 'A\nReviewer second line\nC\n', 1, false, 'My first line\nReviewer second line\nC\n'],
    ['A\nB\nC\n', 'A\nB\nC\nMy ending\n', 'A\nB\nC\nReviewer ending\n', 1, true, 'A\nB\nC\nReviewer ending\n'],
    ['A\nB\nC\n', 'A\nC\n', 'A\nB\nNew last line\n', 1, false, 'A\nNew last line\n'],
  ]) {
    const base = exchangeFixture({ 'main.tex': baseText });
    const current = exchangeFixture({ 'main.tex': ours });
    const reviewed = exchangeFixture({ 'main.tex': theirs });
    const result = buildReviewProposal(base, reviewed, current, []);
    assert.equal(result.rows.length, count);
    assert.equal(result.rows[0].conflict, conflict);
    const plan = reviewProposalPlan(current, reviewed, result, new Map([[result.rows[0].id, { mode: 'accept' }]]));
    assert.equal(plan.files['main.tex'], next);
  }
});

test('maps returned discussion lines into the combined draft and imports them once with shared undo', () => {
  const path = 'main.tex';
  const currentText = 'Author first line.\nUnique comment target.\nStable end.\n';
  const thread = 'b'.repeat(48);
  const fresh = 'd'.repeat(48);
  const reply = 'e'.repeat(48);
  const baselineNote = { id: thread, path, line: 2, body: 'Baseline investigation', author: 'Author', resolved: false, replies: [] };
  const current = exchangeFixture({ [path]: currentText });
  const doc = new Y.Doc();
  putProject(doc, { ...current, comments: [baselineNote] });
  const base = { ...current, comments: [baselineNote] };
  const reviewed = { ...current, files: { [path]: 'Unique comment target.\nStable end.\n' }, comments: [
    { ...baselineNote, line: 1, replies: [{ id: reply, body: 'Return reply.', author: 'Reviewer' }] },
    { id: fresh, path, line: 1, body: 'Return note.', resolved: false, replies: [] },
  ] };
  const result = buildReviewProposal(base, reviewed, current, exportReviews(doc, true));
  const discussions = result.rows.filter(({ kind }) => kind === 'thread' || kind === 'reply');
  assert.equal(discussions.length, 2);
  const decisions = new Map(discussions.map(({ id }) => [id, { mode: 'accept' }]));
  const plan = reviewProposalPlan(current, reviewed, result, decisions);
  const { files, comments, commentReplies } = projectMaps(doc);
  const undo = sourceUndoManager(files.get(path));
  assert.equal(restoreRevision(doc, plan, undo, reviewDiscussionChanges(doc, plan.reviewActions)), true);
  assert.deepEqual(commentLocation(doc, comments.get(fresh)), { path, line: 2 });
  assert.equal(commentReplies.get(reply).body, 'Return reply.');
  assert.equal(exportReviews(doc, true).find(({ id }) => id === thread).replies[0].id, reply);
  assert.equal(buildReviewProposal(base, reviewed, current, exportReviews(doc, true)).rows.some(({ kind }) => kind === 'reply' || kind === 'thread'), false);
  undo.undo();
  assert.equal(comments.has(fresh), false);
  assert.equal(commentReplies.has(reply), false);
  assert.equal(comments.get(thread).body, 'Baseline investigation');
  undo.redo();
  assert.equal(comments.get(fresh).body, 'Return note.');
  const ambiguous = exchangeFixture({ [path]: 'Different text.\n' });
  const report = buildReviewProposal(base, reviewed, ambiguous, exportReviews(doc, true).filter(({ id }) => id !== fresh));
  const entry = report.rows.find(({ kind }) => kind === 'thread');
  assert.throws(() => reviewProposalPlan(ambiguous, reviewed, report, new Map([[entry.id, { mode: 'accept' }]])), /Choose a line/);
  assert.equal(reviewProposalPlan(ambiguous, reviewed, report, new Map([[entry.id, { mode: 'accept', line: '1' }]])).reviewActions[0].position, 1);
  doc.destroy();
});


test('retains replies from a missing original discussion as an explicit conflict when the author reopens plain source', () => {
  const path = 'main.tex';
  const id = 'a'.repeat(48);
  const reply = { id: 'b'.repeat(48), body: 'Reviewer contribution', author: 'Reviewer' };
  const text = 'A named method.\n';
  const note = { id, path, line: 1, body: 'Original question', author: 'Author', resolved: false, replies: [] };
  const current = exchangeFixture({ [path]: text });
  const base = { ...current, comments: [note] };
  assert.equal(buildReviewProposal(base, base, current, []).rows.length, 0);
  const reviewed = { ...current, comments: [{ ...note, replies: [reply], resolved: true }] };
  const proposal = buildReviewProposal(base, reviewed, current, []);
  const [row] = proposal.rows;
  assert.equal(row.missingThread, true);
  assert.equal(row.conflict, true);
  assert.deepEqual(row.proposedReplies, [reply]);
  assert.equal(reviewProposalPlan(current, reviewed, proposal, new Map([[row.id, { mode: 'keep' }]])).reviewActions.length, 0);
  const plan = reviewProposalPlan(current, reviewed, proposal, new Map([[row.id, { mode: 'accept' }]]));
  const doc = new Y.Doc();
  putProject(doc, current);
  const { files, comments } = projectMaps(doc);
  const undo = sourceUndoManager(files.get(path));
  assert.equal(restoreRevision(doc, plan, undo, reviewDiscussionChanges(doc, plan.reviewActions)), true);
  assert.equal(comments.get(id).author, 'Author');
  assert.equal(comments.get(id).resolved, true);
  assert.deepEqual(comments.get(id).replies, [reply]);
  assert.equal(reviewDiscussionChanges(doc, plan.reviewActions), null);
  undo.undo();
  assert.equal(comments.has(id), false);
  doc.destroy();
});

test('requires an explicit line when placing a detached thread from a returned review', () => {
  const path = 'main.tex';
  const current = exchangeFixture({ [path]: 'Unrelated replacement.\nAnother line.\n' });
  const reviewed = { ...current, comments: [{ id: 'f'.repeat(48), path, line: 1, body: 'Original note.', sourceUnavailable: true }] };
  const proposal = buildReviewProposal(current, reviewed, current);
  const [thread] = proposal.rows;
  assert.equal(thread.kind, 'thread');
  assert.throws(() => reviewProposalPlan(current, reviewed, proposal, new Map([[thread.id, { mode: 'accept' }]])), /Choose a line/);
  assert.equal(reviewProposalPlan(current, reviewed, proposal, new Map([[thread.id, { mode: 'accept', line: '2' }]]))
    .reviewActions[0].position, 2);
});

test('limits a LaTeX issue report to the build, browser major version, operation and stable code by default', () => {
  const compile = latexProblemContext({ failed: true });
  const address = 'https://fixture.invalid/assets/latex-AbC_9x-2.js?session=synthetic-private#draft';
  const agent = 'Mozilla/5.0 (SyntheticPerson) Chrome/156.0.8078.79 Safari/537.36 Edg/156.0.2.3';
  const metadata = latexProblemMetadata(compile, agent, address);
  assert.deepEqual(metadata, { build: 'latex-AbC_9x-2', browser: 'Edge 156', stage: 'compile', code: 'LTX-101' });
  assert.deepEqual(JSON.parse(latexProblemReportText({ ...metadata, body: 'hidden', console: ['sensitive'] })), metadata);
  assert.deepEqual(latexProblemContext({}), { stage: 'workbench', code: 'LTX-000' });
  assert.deepEqual(latexProblemContext({ compiling: true, runtimeUnavailable: true }), { stage: 'compile', code: 'LTX-001' });
  assert.deepEqual(latexProblemContext({ runtimeUnavailable: true, failed: true }), { stage: 'runtime', code: 'LTX-102' });

  const expected = [
    ['Mozilla/5.0 HeadlessChrome/156.0.8078.79 Safari/537.36', 'Chromium 156'],
    ['Mozilla/5.0 Firefox/129.0', 'Firefox 129'],
    ['Mozilla/5.0 (Synthetic iPhone) Version/18.2 Mobile/Test Safari/605.1.15', 'Safari 18'],
    ['Chrome/12345.0 and synthetic machine identifiers', 'unknown'],
  ];
  for (const [userAgent, browser] of expected) {
    assert.equal(latexProblemMetadata(compile, userAgent, 'http://127.0.0.1/src/latex/problemReport.js?fixture=id').browser, browser);
  }
});

test('bounds an explicitly included compiler excerpt in UTF-8 without hiding direction controls in the report preview', () => {
  const body = latexProblemMetadata(latexProblemContext({ failed: true }), '');
  const suffix = '🧪'.repeat(2046) + '終\u202e';
  const sensitivePrefix = 'SYNTHETIC-DISCARDED-PREFIX 🧪';
  const report = latexProblemReportText(body, sensitivePrefix + suffix);
  const { compilerLogExcerpt: log } = JSON.parse(report);
  assert.equal(log, suffix);
  assert.equal(Buffer.byteLength(log), 8190);
  assert.ok(report.includes('\\u202e'));
  assert.ok(!report.includes('SYNTHETIC-DISCARDED-PREFIX'));
  assert.ok(!report.includes('\u202e'));
  assert.ok(!report.includes('�'));
  assert.deepEqual(JSON.parse(latexProblemReportText(body, '')), body);

  for (const locale of webLocales) {
    const labels = latexProblemCopy(locale.tag);
    assert.deepEqual(Object.keys(labels).sort(), ['code', 'copyFailure', 'copyId', 'description', 'details',
      'download', 'failed', 'guidance', 'includeLog', 'limited', 'logWarning', 'placeholder', 'preview', 'receipt',
      'report', 'retention', 'retry', 'send', 'sending', 'sent']);
    assert.ok(Object.values(labels).every(label => typeof label === 'string' && label.trim()));
    if (locale.id !== 'en') assert.notEqual(labels.report, latexProblemCopy('en').report);
  }
});

test('identifies a retained compiler log tail and keeps its first complete line when possible', () => {
  const short = 'One complete compiler message.\n';
  assert.deepEqual(compileTranscript(short), { log: short, logTruncated: false });
  assert.equal(compileTranscript('x'.repeat(600_000)).logTruncated, false);

  const tail = 'A complete log line\n' + 'x'.repeat(599_945);
  const longer = 'Earlier compiler record '.repeat(6) + '\n' + tail;
  assert.deepEqual(compileTranscript(longer), { log: tail, logTruncated: true });

  const longLine = 'x'.repeat(599_999);
  assert.deepEqual(compileTranscript('🧪' + longLine), { log: longLine, logTruncated: true });
});

test('reads the wrapped final compiler log and retains structured locations without duplicating messages', () => {
  const project = exchangeFixture({ 'main.tex': '', 'parts/methods.tex': '' });
  const log = [
    'Package demo Warning: Measurements cross the sample boundary during this run ',
    'and should be checked on input line 5.',
    '',
    "LaTeX Warning: Reference \x60sec:soil' on page 4 undefined on input line 5.",
    'Overfull \\hbox (8.0pt too wide) in paragraph at lines 7--9',
    ' []',
    'Package biblatex Warning: Please (re)run Biber on the file:',
    '(biblatex)                manuscript',
    '(biblatex)                and rerun LaTeX afterwards.',
  ].join('\n');
  const bibliographyLog = [
    "[47] Biber.pm:1> WARN - I didn't find a database entry for 'data:2026' (section 0)",
    'Warning--empty year in early-results',
  ].join('\n');
  const issues = diagnostics({ success: true, log, bibliographyLog, diagnostics: [
    { severity: 'warning', file: 'parts/methods.tex', package: 'demo', message: 'Measurements cross the sample boundary during this run' },
    { severity: 'info', file: 'parts/methods.tex', message: 'Overfull \\hbox (8.0pt too wide) in paragraph at lines 7--9' },
  ] }, project);
  assert.equal(issues.length, 6);
  assert.match(issues[0].message, /and should be checked on input line 5/);
  assert.equal(issues[0].path, 'parts/methods.tex');
  assert.equal(issues[0].line, 5);
  assert.equal(issues[1].line, 7);
  assert.equal(issues[1].path, 'parts/methods.tex');
  assert.equal(issues[2].path, undefined);
  assert.equal(issues[2].line, 5);
  assert.match(issues[3].message, /manuscript and rerun LaTeX afterwards/);
  assert.match(issues[4].message, /^Biber Warning: .*data:2026/);
  assert.match(issues[5].message, /^BibTeX Warning: empty year/);

  const first = 'Marked output references a data row at line 42 on inpu';
  const wrapped = diagnostics({
    success: true,
    log: 'Package measure Warning: ' + first + '\nt line 3.\n\n',
    diagnostics: [{ severity: 'warning', package: 'measure', message: first, file: 'main.tex' }],
  }, project);
  assert.equal(wrapped.length, 1);
  assert.equal(wrapped[0].line, 3);
  assert.match(wrapped[0].message, /at line 42 on input line 3\.$/);
});

test('scopes raw box warnings to their TeX input without borrowing a neighbouring file', () => {
  const project = exchangeFixture({ 'main.tex': '', 'parts/results.tex': '', 'parts/results copy.tex': '' });
  const box = 'Overfull \\hbox (22.9437pt too wide) in paragraph at lines 14--14';
  const log = [
    '(/main.tex',
    ' (./main.aux) (./parts/results.tex',
    box,
    '(/printed/from/the/overfull/paragraph.tex',
    ' []',
    '',
    box.replace('22.9437', '91.52756'),
    ' []',
    '',
    ') [1 <figures/chart.png (PNG copy)>] ("./parts/results copy.tex"',
    box,
    '',
    '(/texlive/texmf-dist/parts/results.tex',
    box,
    '',
    '))',
    'LaTeX Warning: A project-wide warning on input line 14.',
    box,
    '',
    ')',
  ].join('\n');
  const issues = diagnostics({ success: true, log, diagnostics: [{ severity: 'info', message: box }] }, project);
  assert.deepEqual(issues.map(({ path, line }) => [path, line]), [
    ['parts/results.tex', 14], ['parts/results.tex', 14], ['parts/results copy.tex', 14],
    [undefined, 14], [undefined, 14], ['main.tex', 14],
  ]);
});

test('retains a literal overflow sample from the matching input and discards competing samples', () => {
  const box = 'Overfull \\hbox (64.94487pt too wide) in paragraph at lines 48--48';
  const log = ['(/main.tex', '(./older.tex', box, '[]|\\OT1/cmr/m/n/10 111611|', '',
    box, '[]|\\OT1/cmr/m/n/10 222611|', '', ') (./results.tex',
    box, '[]|\\OT1/cmr/m/n/10 990000123456789012345|', '', '))'].join('\n');
  const project = exchangeFixture({ 'main.tex': '', 'older.tex': '', 'results.tex': '' });
  const issues = diagnostics({ success: true, log, diagnostics: [{ severity: 'info', message: box, file: 'results.tex' }] }, project);
  assert.deepEqual(issues.map(({ path, boxText }) => [path, boxText]), [
    ['results.tex', '990000123456789012345'], ['older.tex', undefined],
  ]);
});

test('compares named warning keys across reflow, keeps real box changes and connects included source', () => {
  const path = 'parts/methods.tex';
  const prior = exchangeFixture({
    'main.tex': '\\begin{document}\n\\input{parts/methods}\n\\end{document}',
    [path]: 'Stable \\ref{stay}.\nChanged \\ref{previous}.\nUnlinked \\cite{old}.\n\\label{duplicate}\n\\label{duplicate}\n',
    'unused.tex': 'Ignored \\ref{new}.',
  });
  const after = { ...prior, files: { ...prior.files, [path]:
      '\\clearpage\nStable \\ref{stay}.\nChanged \\ref{new}.\nUnlinked \\cite{old,valid}.\n\\nocite{*}\n\\label{duplicate}\n' } };
  const beforeLog = [
    "LaTeX Warning: Reference \x60stay' on page 1 undefined on input line 1.",
    "LaTeX Warning: Citation \x60old' on page 1 undefined on input line 3.",
    "LaTeX Warning: Label \x60duplicate' multiply defined.",
    'LaTeX Warning: There were multiply-defined labels.',
    'LaTeX Warning: There were undefined references.',
    'Overfull \\hbox (8.0pt too wide) in paragraph at lines 1--2',
  ].join('\n');
  const afterLog = [
    "LaTeX Warning: Reference \x60stay' on page 2 undefined on input line 2.",
    "LaTeX Warning: Reference \x60new' on page 2 undefined on input line 3.",
    "LaTeX Warning: Reference \x60new' on page 3 undefined on input line 7.",
    'LaTeX Warning: There were undefined references.',
    'Overfull \\hbox (8.0pt too wide) in paragraph at lines 2--4',
    'Overfull \\hbox (15.0pt too wide) detected at line 6',
  ].join('\n');
  const before = { project: prior, issues: diagnostics({ success: true, log: beforeLog }, prior) };
  const trial = { project: after, issues: diagnostics({ success: true, log: afterLog }, after) };
  const comparison = reviewTrialImpact(prior, before, trial);
  assert.deepEqual(comparison.warnings.added.map(({ key, type }) => key || type), ['new', 'box']);
  assert.deepEqual(comparison.warnings.added[0].locations, [{ path, line: 3 }]);
  assert.deepEqual(comparison.warnings.cleared.map(({ key }) => key), ['old', 'duplicate']);
  assert.deepEqual(comparison.warnings.cleared[1].locations, [{ path, line: 4 }, { path, line: 5 }]);
  assert.equal(comparison.warnings.retained.length, 2);
  assert.deepEqual(comparison.references.map(({ kind, key, before, after }) => [kind, key, before.length, after.length]), [
    ['reference', 'previous', 1, 0], ['reference', 'new', 0, 1], ['citation', 'valid', 0, 1], ['bibliography', '*', 0, 1],
  ]);
  assert.equal(reviewTrialImpact(prior, null, trial).warnings, null);
  assert.equal(reviewTrialImpact(prior, { project: prior, issues: Array(compileIssueLimit).fill(before.issues[0]) }, trial).limited, true);
});

test('uses literal body references while skipping escaped commands, unreachable files and verbatim', () => {
  const project = exchangeFixture({
    'main.tex': [
      '\\cite{preamble}', '\\begin{document}', '\\input{parts/results}', '\\citep[see][p. 2]{work, data}',
      '\\\\ref{escaped} % \\cite{commented}', '\\verb|\\cite{inline}|',
      '\\begin{verbatim}', '\\cite{opaque}', '\\end{verbatim}', '\\end{document}', '\\cite{past}',
    ].join('\n'),
    'parts/results.tex': '\\Cref{sec:real}\n\\nocite{*}\n\\label{sec:real}',
    'unused.tex': '\\cite{other}',
  });
  const { references, labels } = manuscriptReferences(project);
  assert.deepEqual(references.map(({ kind, key, path, line, inclusion }) => [kind, key, path, line, inclusion]), [
    ['cite', 'work', 'main.tex', 4, false], ['cite', 'data', 'main.tex', 4, false],
    ['ref', 'sec:real', 'parts/results.tex', 1, false], ['cite', '*', 'parts/results.tex', 2, true],
  ]);
  assert.deepEqual(labels, [{ kind: 'ref', name: 'sec:real', path: 'parts/results.tex', line: 3 }]);
});

test('matches diagnostic queries by exact file scope, Unicode keys and reported paths', () => {
  const rows = [
    { key: 'García2026', message: 'Undefined citation', locations: [{ path: 'parts/results.tex', line: 13 }] },
    { key: 'García2026', message: 'Library inclusion', locations: [{ path: 'parts/introduction.tex', line: 4 }] },
    { message: 'Named database is missing', locations: [{ path: 'refs/bibliography.bib' }] },
  ];
  assert.deepEqual(filterDiagnostics(rows, 'garcia2026 RESULTS.tex:13', ''), [rows[0]]);
  assert.deepEqual(filterDiagnostics(rows, 'garcia', 'parts/introduction.tex'), [rows[1]]);
  assert.deepEqual(filterDiagnostics(rows, 'bibliography.bib', ''), [rows[2]]);
  assert.deepEqual(filterDiagnostics(rows, 'missing', 'parts/results.tex'), []);
});

test('finds evidence-backed diagnostic repairs and refuses unsafe or occupied database destinations', () => {
  const files = {
    'doc/main.tex': '\\documentclass{article}\n\\begin{document}\nSee \\ref{sec:resutls} and \\cite{paper:new}.\n' +
      '\\section{Results}\\label{sec:results}\n\\bibliographystyle{plain}\n\\bibliography{refs/seed}\n\\end{document}',
    'doc/refs/seed.bib': '@article{paper:known, title={Known}}',
    'doc/refs/appendix.bib': '@article{paper:new, title={New}}',
    'stale.tex': '\\label{sec:resutls}',
  };
  const project = exchangeFixture(files, { main: 'doc/main.tex' });
  const reference = diagnosticGuidance(project, { type: 'reference', key: 'sec:resutls' });
  assert.deepEqual(reference.fixes.map(({ expected, insert, path, line }) => [expected, insert, path, line]),
    [['sec:resutls', 'sec:results', 'doc/main.tex', 3]]);
  assert.equal(files['doc/main.tex'].slice(reference.fixes[0].from, reference.fixes[0].to), 'sec:resutls');
  const citation = diagnosticGuidance(project, { type: 'citation', key: 'paper:new' });
  assert.equal(citation.library, 'doc/refs/appendix.bib');
  assert.equal(citation.fixes[0].kind, 'link');
  assert.match(citation.fixes[0].insert, /\\bibliography\{refs\/seed,refs\/appendix\}/);
  const withDuplicate = { ...project, files: { ...project.files, 'more.bib': '@article{paper:new, title={Other}}' } };
  assert.equal(diagnosticGuidance(withDuplicate, { type: 'citation', key: 'paper:new' }).ambiguous, true);
  const missing = (message) => diagnosticSubject({ severity: 'error', message }, project);
  assert.deepEqual(missing("BibTeX failed: I couldn't open database file ../archive/source.bib"),
    { type: 'database', path: 'archive/source.bib' });
  assert.deepEqual(missing('Biber: Biber could not find doc/其他/复核.bib. Add that file to the project.'),
    { type: 'database', path: 'doc/其他/复核.bib' });
  assert.equal(missing("BibTeX failed: I couldn't open database file refs/SEED.bib"), null);
  assert.equal(missing("BibTeX failed: I couldn't open database file ../../outside.bib"), null);
  assert.equal(missing('Biber: Biber could not find /absolute.bib. Add that file to the project.'), null);
});

test('amends only the selected review change and restores a specific removed definition', () => {
  const before = {
    'main.tex': '\\begin{document}\n\\input{sections}\n\\end{document}',
    'sections.tex': '\\label{sec:results}\n\nUnchanged separation.\n\nEvidence here.\n',
    'refs/records.bib': '@article{paper, title={Record}}',
  };
  const current = exchangeFixture(before);
  const reviewedFiles = {
    'main.tex': before['main.tex'],
    'sections.tex': '\\label{sec:results}\nAn extra heading.\n\nUnchanged separation.\n\nSee \\ref{sec:resutls} for evidence.\n',
  };
  const reviewed = exchangeFixture(reviewedFiles);
  const proposal = buildReviewProposal(current, reviewed, current, []);
  const decisions = new Map(proposal.rows.map(({ id }) => [id, { mode: 'accept' }]));
  const plan = reviewProposalPlan(current, reviewed, proposal, decisions);
  const guide = diagnosticGuidance(plan.draft, { type: 'reference', key: 'sec:resutls' });
  const replacement = replaceReviewChoice(plan, guide.fixes[0]);
  assert.equal(replacement.choice.mode, 'manual');
  assert.match(replacement.choice.text, /\\ref\{sec:results\}/);
  assert.equal(replaceReviewChoice(plan, { ...guide.fixes[0], expected: 'stale' }), null);
  const keep = keepReviewDefinition(plan, { type: 'database', path: 'refs/records.bib' });
  assert.equal(keep.choice.mode, 'keep');
  const updated = reviewProposalPlan(current, reviewed, proposal, new Map(decisions)
    .set(replacement.id, replacement.choice).set(keep.id, keep.choice));
  assert.match(updated.draft.files['sections.tex'], /An extra heading.\n\nUnchanged separation/);
  assert.match(updated.draft.files['sections.tex'], /\\ref\{sec:results\}/);
  assert.equal(updated.draft.files['refs/records.bib'], before['refs/records.bib']);
  const noLabel = { ...reviewed, files: { ...reviewed.files, 'sections.tex': reviewed.files['sections.tex'].replace('\\label{sec:results}\n', '') } };
  const deletion = buildReviewProposal(current, noLabel, current, []);
  const deletionPlan = reviewProposalPlan(current, noLabel, deletion, new Map(deletion.rows.map(({ id }) => [id, { mode: 'accept' }])));
  assert.match(keepReviewDefinition(deletionPlan, { type: 'reference', key: 'sec:results' }).restored, /\\label\{sec:results\}/);
});

test('keeps a review discussion on the repaired line as preceding choices change', () => {
  const path = 'parts/calibration.tex';
  const source = '\\section{Calibration}\\label{sec:results}\n\nIndependent heading.\n\nThe field values are recorded.\n';
  const main = '\\begin{document}\n\\input{parts/calibration}\n\\end{document}';
  const current = exchangeFixture({ 'main.tex': main, [path]: source });
  const note = { id: 'f'.repeat(48), path, line: 7, body: 'Check this reference.', author: 'Reviewer', replies: [] };
  const edited = source.replace('Independent heading.', 'Additional heading.\nIndependent heading.\nA second new line.')
    .replace('The field values are recorded.', 'See Section \\ref{sec:resutls}.');
  const reviewed = { ...current, files: { ...current.files, [path]: edited }, comments: [note] };
  const proposal = buildReviewProposal(current, reviewed, current, []);
  const decisions = new Map(proposal.rows.map(({ id }) => [id, { mode: 'accept' }]));
  const plan = reviewProposalPlan(current, reviewed, proposal, decisions);
  const guide = diagnosticGuidance(plan.draft, { type: 'reference', key: 'sec:resutls' });
  const amendment = replaceReviewChoice(plan, guide.fixes[0]);
  const scope = reviewRepairScope(plan, guide, guide, amendment, guide.fixes[0]);
  assert.deepEqual(scope, { kind: 'replace', type: 'reference', key: 'sec:resutls', replacement: 'sec:results',
    path, line: 7, uses: 1, discussions: 1 });
  const updated = repairedReviewDecisions(plan, decisions, { ...amendment, scope });
  assert.deepEqual(updated.get(amendment.id).repairs, [scope]);
  const first = reviewProposalPlan(current, reviewed, proposal, updated);
  assert.equal(first.reviewActions[0].position, 7);
  const changedSelection = new Map(updated);
  for (const row of proposal.rows) {
    if (row.kind === 'text' && row.id !== amendment.id) changedSelection.set(row.id, { mode: 'keep' });
  }
  const withoutHeading = reviewProposalPlan(current, reviewed, proposal, changedSelection);
  assert.equal(withoutHeading.reviewActions[0].position, 5);
  assert.equal(withoutHeading.draft.files[path].split('\n')[4], 'See Section \\ref{sec:results}.');
  const editedAgain = new Map(updated).set(amendment.id, { mode: 'manual', text: 'A different passage on the same line.\n' });
  assert.throws(() => reviewProposalPlan(current, reviewed, proposal, editedAgain), /Choose a line in the resulting file/);
});

test('binds a review record to adopted inputs and PDF bytes and retains exact final decisions', async () => {
  const project = exchangeFixture({
    'main.tex': '\\begin{document}\nUse new draft \\cite{paper}.\n\\end{document}\n',
    'data/picture.png': Uint8Array.of(12, 23),
  });
  const current = { ...project, files: { ...project.files, 'main.tex': project.files['main.tex'].replace('new draft', 'OLD DRAFT') } };
  const path = 'main.tex';
  const note = { id: 'note', kind: 'thread', thread: 'note-thread', path, line: 4, note: { body: 'private reviewer note' } };
  const selection = { id: 'edit', kind: 'text', path, line: 2 };
  const kept = { id: 'file', kind: 'file', path: 'refs/field.bib' };
  const repair = { kind: 'keep', type: 'database', path: kept.path, uses: 1, discussions: 0 };
  const decisions = new Map([[kept.id, { mode: 'keep', repairs: [repair] }]]);
  const plan = { current, chosen: [{ row: note, choice: { mode: 'accept' } }, { row: selection, choice: { mode: 'manual' } }],
    changes: [selection], reviewActions: [note] };
  const pdf = new Blob(['exact trial bytes'], { type: 'application/pdf' });
  const published = { result: { project, pdf, issues: [] } };
  const trial = { baseline: null, trial: published };
  const context = { trial, exchange: { id: 'request', fingerprint: '0'.repeat(64) }, rows: [selection, note, kept], decisions };
  const discussions = [{ id: note.thread, path, line: 2 }];
  const record = await makeReviewRecord({ plan, applied: project, published, context, discussions, time: 1234 });
  assert.equal(record.status, 'verified');
  assert.equal(record.time, 1234);
  assert.equal(record.pdfSha256, createHash('sha256').update('exact trial bytes').digest('hex'));
  assert.equal(record.sourceSha256, await typesettingFingerprint(project));
  assert.equal(record.summary.comparison, 'no-baseline');
  assert.equal(record.acceptedCount, 2);
  assert.deepEqual(record.choices.map(({ mode, line }) => [mode, line]), [['manual', 2], ['accept', 2], ['keep', undefined]]);
  assert.deepEqual(record.repairs, [repair]);
  assert.doesNotMatch(JSON.stringify(record), /private reviewer|Use new draft|exact trial bytes/);
  const unconfirmed = await makeReviewRecord({ plan, applied: project, context, discussions });
  assert.equal(unconfirmed.status, 'unconfirmed');
  assert.equal(unconfirmed.pdfSha256, undefined);
  const equivalent = { ...project, title: 'Renamed', files: {
    'data/picture.png': Uint8Array.of(12, 23), 'main.tex': project.files['main.tex'],
  } };
  assert.equal(await typesettingFingerprint(equivalent), record.sourceSha256);
  equivalent.files['data/picture.png'][0] = 13;
  assert.notEqual(await typesettingFingerprint(equivalent), record.sourceSha256);
});

test('retains exact before and applied files while bounding local review comparison storage', () => {
  const before = exchangeFixture({
    'main.tex': 'Before calibration.\n', 'figures/a.png': Uint8Array.of(7, 6), 'same.bin': Uint8Array.of(5),
  });
  const after = { ...before, engine: 'xelatex', files: {
    'main.tex': '采纳后的文本\n', 'refs/field.bib': '@article{lab,title={Record}}', 'same.bin': Uint8Array.of(5),
  } };
  const comparison = captureReviewComparison(before, after);
  assert.deepEqual(comparison.before.files, { 'main.tex': before.files['main.tex'], 'figures/a.png': Uint8Array.of(7, 6) });
  assert.deepEqual(comparison.after.files, { 'main.tex': after.files['main.tex'], 'refs/field.bib': after.files['refs/field.bib'] });
  assert.equal(comparison.after.engine, 'xelatex');
  assert.equal(comparison.size, Buffer.byteLength(before.files['main.tex'] + after.files['main.tex'] + after.files['refs/field.bib']) + 2);
  assert.equal(captureReviewComparison(after, after), null);
  assert.equal(captureReviewComparison(after, { ...after, title: 'Title only' }).size, 0);
  const received = { id: 'new', time: 80 };
  const older = { id: 'old', time: 20, comparisonBytes: reviewComparisonByteLimit };
  const legacy = { id: 'legacy', time: 1 };
  const kept = retainReviewRecords([older, legacy], received, comparison);
  assert.deepEqual(kept, [{ ...received, comparisonBytes: comparison.size }, { id: 'old', time: 20, comparisonExpired: true }, legacy]);
  const records = Array.from({ length: reviewRecordLimit + 3 }, (_, time) => ({ time, id: String(time) }));
  assert.deepEqual(retainReviewRecords(records.slice(0, -1), records.at(-1)).map(({ time }) => time),
    Array.from({ length: reviewRecordLimit }, (_, index) => records.length - 1 - index));
});

test('creates a review archive with names, exact UTF-8 receipts and uniquely keyed paths', async () => {
  assert.equal(reviewRecordName('  第一轮\n样稿 '), '第一轮 样稿');
  assert.equal([...reviewRecordName('📄'.repeat(81))].length, 80);
  const name = '第一轮 样稿';
  const id = 'a'.repeat(48);
  const receipt = { id, name, time: 123, status: 'verified', text: '采纳摘要\nPDF SHA-256  ' + 'f'.repeat(64) + '\n' };
  const zip = await exportReviewRecordArchive('Field report', [receipt]);
  const reader = new ZipReader(new BlobReader(zip));
  try {
    const files = await reader.getEntries();
    assert.deepEqual(files.map(({ filename }) => filename), ['index.json', 'records/' + id + '.txt']);
    const index = JSON.parse(await files[0].getData(new TextWriter()));
    assert.deepEqual(index.records, [{ id, name, appliedAt: '1970-01-01T00:00:00.123Z', status: 'verified', file: files[1].filename }]);
    assert.equal(await files[1].getData(new TextWriter()), receipt.text);
  } finally { await reader.close(); }
  assert.throws(() => exportReviewRecordArchive('Duplicate', [receipt, receipt]), /invalid record identifier/);
});

test('uses actual index outputs, keeps glossary style separate and resolves named MakeIndex warnings', () => {
  const recorder = [
    'PWD /paper', 'INPUT library.idx', 'OUTPUT ./main.idx', 'OUTPUT ./main.ist',
    'OUTPUT ../paper/parts/../names.idx', 'OUTPUT main.glo', 'OUTPUT main.acn', 'OUTPUT main.nlo',
  ].join('\r\n');
  const auxiliary = [
    '\\@newglossary{main}{glg}{gls}{glo}', '\\@newglossary{acronym}{alg}{acr}{acn}',
    '\\@istfilename{main.ist}', '\\@glsorder{letter}', '\\@glsmakeindexappname{makeindex}',
  ].join('\n');
  const reminder = "Package imakeidx Warning: Remember to run (pdf)latex again after calling";
  const command = '\x60makeindex -s "../style/Name index.ist" -c names.idx\x27';
  const log = reminder + '\n(imakeidx)                ' + command + ' or call (pdf)latex with -shell-escape.';
  const jobs = indexJobs('/paper/main', recorder, auxiliary, log);
  assert.deepEqual(jobs.map(({ input, output }) => [input, output]), [
    ['/paper/main.glo', '/paper/main.gls'], ['/paper/main.acn', '/paper/main.acr'],
    ['/paper/main.nlo', '/paper/main.nls'], ['/paper/main.idx', '/paper/main.ind'], ['/paper/names.idx', '/paper/names.ind'],
  ]);
  assert.equal(jobs[0].style, '/paper/main.ist');
  assert.deepEqual(jobs[1].flags, ['-l']);
  assert.equal(jobs[3].style, null);
  assert.equal(jobs[4].style, '/style/Name index.ist');
  assert.deepEqual(jobs[4].flags, ['-c']);
  const wrapped = log.replace('Name index.ist', 'Name ind\nex.ist');
  assert.deepEqual(indexJobs('/paper/main', recorder, auxiliary, wrapped), jobs);
  assert.deepEqual(indexJobs('/paper/main', ['names.idx'], '', wrapped).map(({ style }) => style), ['/style/Name index.ist']);
  const message = reminder + ' ' + command + '.';
  assert.equal(resolvedIndexReminder(message, 'paper/main.tex', ['/paper/names.idx']), true);
  assert.equal(resolvedIndexReminder(message, 'paper/main.tex', ['/paper/main.idx']), false);
  const alternate = indexJobs('/paper/main', recorder, auxiliary.replace('{makeindex}', '{mendex}'), log.replace('makeindex -s', 'texindy -s'));
  assert.match(alternate[0].unsupported, /Glossary \/paper\/main.glo requires a separate indexer/);
  assert.match(alternate[4].unsupported, /requests texindy/);
  assert.throws(() => indexJobs('/paper/main', recorder, auxiliary.replace('{gls}', '{idx}')), /conflicting output path/);
});

test('uses current index input identities for edits and retains unrelated compiler notices', () => {
  const main = 'paper/main.tex', active = 'paper/parts/field.tex', inactive = 'paper/field.tex';
  const entry = 'key@print@literal';
  const source = '\\index{' + entry + '}';
  const project = { main, engine: 'pdflatex', files: { [main]: '', [active]: source, [inactive]: source } };
  const input = '/paper/main.idx';
  const log = "Package imakeidx Warning: Remember to run (pdf)latex again after calling \x60makeindex main.idx' or call (pdf)latex with -shell-escape.\n\n" +
    "Package imakeidx Warning: Remember to run (pdf)latex again after calling \x60makeindex extra.idx' or call (pdf)latex with -shell-escape.\n";
  const sourcePaths = pdfIndexSources('/paper/main', 'Input:1:/paper/main.tex\r\nInput:8:/paper/./parts/field.tex\r\nInput:9:parts/field.tex');
  assert.deepEqual(sourcePaths, [main, active]);
  const problems = [{
    line: 2, row: '\\indexentry{' + entry + '}{1}', message: "Extra \x60@' at position 10 of first argument.",
    correction: { separator: '@', offset: 9, quote: '"' },
  }];
  const indexFailure = { input, name: 'main', defaultIndex: true, problems, sourcePaths };
  const result = { success: false, log, indexFailure };
  const issues = diagnostics(result, project);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0].index.fixes, [{ path: active, line: 1, from: 16, to: 17, expected: '@', insert: '"@' }]);
  assert.match(issues[1].message, /makeindex extra.idx/);
  const scoped = { ...project, files: { ...project.files, [active]: '\\iffalse\n' + source + '\n\\fi' } };
  assert.deepEqual(diagnostics(result, scoped)[0].index.fixes, []);
  const style = 'styles/custom.ist';
  const [warning] = diagnostics({ success: true, indexContext: { warnings: [{ file: '/' + style, line: 3, message: 'MakeIndex: Unknown specifier.' }] } },
    { ...project, engine: 'xelatex', files: { ...project.files, [style]: 'other' } });
  assert.deepEqual([warning.path, warning.line], [style, 3]);
});

test('plans one exact index change even when setup and entry share source offsets', () => {
  const main = 'paper/main.tex';
  const source = '\\documentclass{article}\\begin{document}Probe\\end{document}';
  const project = { main, files: { [main]: source } };
  const from = source.indexOf('Probe');
  const request = indexEntryRequest(project, { path: main, from, to: from + 5 });
  const plan = indexEntryPlan(request, { name: 'main', term: 'Gain@ 10! | "50%"', sort: 'Gain', parent: '' });
  assert.equal(plan.undoPath, main);
  assert.equal(plan.entry, '\\index{Gain@Gain"@ 10"! \\textbar{} ""50\\%""}');
  const result = [...plan.changes[main]].sort((a, b) => b.from - a.from)
    .reduce((value, { from, to, insert }) => value.slice(0, from) + insert + value.slice(to), source);
  assert.match(result, /\\usepackage\{makeidx\}\s*\\makeindex\s*\\begin\{document\}Probe\\index\{/);
  assert.match(result, /\\printindex\s*\\end\{document\}$/);
  assert.equal(new Set(plan.changes[main].map(({ from }) => from)).size, plan.changes[main].length);
});

test('indexes words at their physical body position and skips inactive or repeated sources', () => {
  const main = 'paper/main.tex', path = 'paper/a.tex', excluded = 'paper/b.tex';
  const source = '\\section{\\textbf{Optics}}\nA \\emph{reference point}, an $inline variable$, and a probe.\n';
  const body = '\\includeonly{a}\n\\begin{document}\n\\include{a}\n\\include{b}\n\\end{document}\n';
  const project = { main, files: { [main]: '\\documentclass{article}\n' + body, [path]: source, [excluded]: source } };
  const request = (term, file = path, target = project) => {
    const from = source.indexOf(term);
    return indexEntryRequest(target, { path: file, from, to: from + term.length });
  };
  assert.equal(request('Optics').at, source.indexOf('\n'));
  assert.equal(request('reference').at, source.indexOf('reference') + 'reference'.length);
  assert.equal(request('inline variable').error, 'selection');
  assert.equal(request('refer').error, 'word');
  assert.equal(request('Optics', excluded).error, 'selection');
  assert.equal(request('Optics', path, { ...project, files: { ...project.files, [main]: project.files[main].replace('\\include{b}', '\\input{a}') } }).error, 'selection');
});

test('binds generated index rows to their own input path without adding them to manuscript navigation', () => {
  const path = 'paper/topics.ind';
  const raw = [
    'Input:1:/paper/main.tex', 'Input:2:/paper/./topics.ind',
    'Input:3:/glyphtex-vfs/topics.ind', 'Input:4:/vendor/paper/topics.ind',
    '{1', 'x1,3:1000000,2000000', 'x2,7:1000000,3000000', 'x4,9:1100000,3000000', '}1',
    '{2', 'x3,8:1000000,1000000', '}2',
  ].join('\n');
  const map = parseSyncTeX(raw, { 'paper/main.tex': 'source' }, 'paper/main.tex', null, null, 0, new Set([path]));
  assert.equal(map.lines.has(path), false);
  assert.deepEqual([...map.generatedLines.get(path)].map(([line, locations]) => [line, locations[0].page]), [[7, 1], [8, 2]]);
  assert.deepEqual(map.pages.get(1).map(({ path }) => path), ['paper/main.tex']);
});

test('matches generated index terms within an exact parent and keeps separate printed occurrences', () => {
  const output = [
    '\\begin{theindex}', '  \\item Earlier', '    \\subitem Term : 2',
    '  \\item Parent\\textbraceright {}', '    \\subitem Term extension : 2', '    \\subitem Term : 3,',
    '        \\hyperpage{4}', '    \\subitem Term : 9', '\\end{theindex}',
  ].join('\n');
  const matches = matchingIndexRows(output, { sourceParent: 'Parent\\textbraceright{}', sourceTerm: 'Term',
    term: 'Term', printStyle: indexPrintStyle(new TextEncoder().encode('delim_1 " : "')) });
  assert.deepEqual(matches, [
    { line: 6, last: 7, references: '3, 4', visible: 'Term : 3, 4' },
    { line: 8, last: 8, references: '9', visible: 'Term : 9' },
  ]);
});

test('keeps a comma in a longer index term out of the shorter term’s page list', () => {
  const output = [
    '\\item Delta, 10', '\\item Delta, offshore, 11', '\\item Delta, 2, east, 12',
    '\\item Delta, \\hyperpage{iv}, \\hyperpage{A-1--A-3}, 18',
    '\\item Law, civil, 19',
  ].join('\n');
  const references = (term) => matchingIndexRows(output, {
    sourceParent: '', sourceTerm: term, term, printStyle: indexPrintStyle(),
  }).map(row => row.references);
  assert.deepEqual(references('Delta'), ['10', 'iv, A-1--A-3, 18']);
  assert.deepEqual(references('Delta, offshore'), ['11']);
  assert.deepEqual(references('Delta, 2, east'), ['12']);
  assert.deepEqual(references('Law'), []);
  assert.deepEqual(references('Law, civil'), ['19']);
});

test('distinguishes index parents and subentries that contain the page delimiter', () => {
  const output = [
    '\\item Sensors, \\hyperpage{iii}', '\\subitem Flow, 12', '\\subitem Flow, tidal, 15',
    '\\item Sensors, west', '\\subitem Flow, 13',
    '\\item Sensors, east, 8--10', '\\subitem Flow, 14',
  ].join('\n');
  const references = (sourceParent, term) => matchingIndexRows(output, {
    sourceParent, sourceTerm: term, term, printStyle: indexPrintStyle(),
  }).map(row => row.references);
  assert.deepEqual(references('Sensors', 'Flow'), ['12']);
  assert.deepEqual(references('Sensors', 'Flow, tidal'), ['15']);
  assert.deepEqual(references('Sensors, west', 'Flow'), ['13']);
  assert.deepEqual(references('Sensors, east', 'Flow'), ['14']);
  assert.deepEqual(references('Sensors, north', 'Flow'), []);
});

test('matches native styled leaders and a blank parent with a right-aligned page list', () => {
  const style = new TextEncoder().encode([
    'item_0 "\\n \\\\item \\\\small "',
    'item_x1 "\\n \\\\subitem\\n \\\\footnotesize "',
    'heading_prefix "\\n\\\\noindent\\\\textbf{"',
    'group_skip "\\n\\\\medskip\\n"',
    'delim_0 " \\\\hfill "',
    'delim_1 " \\\\hfill "',
  ].join('\n'));
  const output = [
    '\\begin{theindex}', '\\item \\small Other', '\\subitem Term \\hfill 5',
    '\\medskip', '\\noindent\\textbf{P}', '\\item \\small Parent',
    '\\subitem', '  \\footnotesize Term \\hfill \\hyperpage{iv}',
    '\\subitem Term \\hfill iii', '\\subitem \\bfseries Term \\hfill ix',
    '\\end{theindex}',
  ].join('\n');
  const entry = { sourceParent: 'Parent', sourceTerm: 'Term', term: 'Term', printStyle: indexPrintStyle(style) };
  assert.deepEqual(matchingIndexRows(output, entry), [
    { line: 7, last: 8, references: 'iv', visible: 'Term iv' },
    { line: 9, last: 9, references: 'iii', visible: 'Term iii' },
  ]);
  const unknown = indexPrintStyle(new TextEncoder().encode('item_0 "\\n \\\\noindent "'));
  assert.deepEqual(matchingIndexRows('\\noindent Term, 1', { ...entry, sourceParent: '', printStyle: unknown }), []);
});

test('verifies whole printed index text items before presenting a listed page', () => {
  const term = { str: 'Calibration' };
  const expected = { str: ' i' };
  const different = { str: ' ii' };
  assert.deepEqual(printedTextRuns([term, expected], 'calibrationi', { wholeItems: true }), [[term, expected]]);
  assert.deepEqual(printedTextRuns([term, different], 'calibrationi', { wholeItems: true }), []);
});

test('uses only the named companion auxiliary graph from a native build', () => {
  const root = '\\relax\n\\@input{sections/controls.aux}\n';
  const child = '\\newlabel{sec:control}{{7}{4}{Calibration}{section.7}{}}\n';
  for (const captured of [
    { main: '/appendix/main.aux', files: { '/appendix/main.aux': root, '/appendix/sections/controls.aux': child,
      '/another/main.aux': '\\newlabel{sec:control}{{88}{9}}\n' } },
    { main: 'main.aux', directory: 'appendix/', files: { 'main.aux': root, 'sections/controls.aux': child } },
  ]) {
    assert.deepEqual(Object.fromEntries(companionAuxiliaryFiles(captured, 'appendix/main.aux')), {
      'appendix/sections/controls.aux': child, 'appendix/main.aux': root,
    });
    assert.equal(companionAuxiliaryFiles(captured, 'another/main.aux'), null);
  }
  assert.equal(companionAuxiliaryFiles({ main: 'appendix/main.aux', files: { 'appendix/main.aux': root } }, 'appendix/main.aux'), null);
  const invalid = (input) => ({ main: 'main.aux', files: { 'main.aux': '\\@input{' + input + '}\n' } });
  assert.equal(companionAuxiliaryFiles(invalid('main.aux'), 'main.aux'), null);
  assert.equal(companionAuxiliaryFiles(invalid('../outside.aux'), 'main.aux'), null);
});

const referenceWarning = (path) => 'Package xr Warning:\nNo file ' + path + '\nLABELS NOT IMPORTED.\n';
const referenceRead = (path) => 'Package xr Info: IMPORTING LABELS FROM ' + path + ' on input line 5.\n';

test('prepares native companion reference inputs in dependency order and discards their stale seeds', async () => {
  const main = 'paper/main.tex', appendix = 'appendix/main.tex', specification = 'data/specification.TEX';
  const files = {
    [main]: '\\documentclass{article}\n\\begin{document}Main\\end{document}\n',
    [appendix]: '% !TeX program = lualatex\n\\documentclass{article}\n\\include{parts/data}\n',
    [specification]: '\\documentclass{article}\n\\begin{document}Spec\\end{document}\n',
    'appendix/parts/data.tex': 'Data.',
    'appendix/main.aux': 'stale auxiliary data',
    'appendix/parts/data.aux': 'stale chapter',
    'sources/published.aux': '\\newlabel{sec:publication}{{5}{2}}\n',
  };
  const calls = [];
  const result = await compileCompanionReferences({ files, main, engine: 'pdflatex' }, async (document, inputs, companion) => {
    calls.push([document.main, document.engine, companion, Object.keys(inputs).sort()]);
    if (document.main === appendix) {
      assert.equal(Object.hasOwn(document.files, 'appendix/main.aux'), false);
      assert.equal(Object.hasOwn(document.files, 'appendix/parts/data.aux'), false);
      assert.equal(document.files['sources/published.aux'], files['sources/published.aux']);
      const read = Object.hasOwn(inputs, 'data/specification.aux');
      return { success: true, log: (read ? referenceRead : referenceWarning)('../data/specification.aux'),
        referencesAux: { main: '/appendix/main.aux', files: { '/appendix/main.aux': '\\newlabel{result}{{7}{1}}\n' } } };
    }
    if (document.main === specification) {
      return { success: true, referencesAux: { main: '/data/specification.aux', files: { '/data/specification.aux': '\\relax\n' } } };
    }
    return { success: true,
      log: referenceRead('../appendix/main.aux') + (Object.hasOwn(inputs, 'data/specification.aux') ? referenceRead : referenceWarning)('../data/specification.aux') };
  });
  assert.equal(result.success, true);
  assert.deepEqual(calls, [
    [main, 'pdflatex', false, []],
    [appendix, 'lualatex', true, []],
    [specification, 'pdflatex', true, []],
    [appendix, 'lualatex', true, ['data/specification.aux']],
    [main, 'pdflatex', false, ['appendix/main.aux', 'data/specification.aux']],
  ]);
  assert.equal(files['appendix/main.aux'], 'stale auxiliary data');
});

test('reports a missing companion at its included declaration and stops a circular build', async () => {
  const main = 'manuscript/main.tex', appendix = 'appendix/main.tex';
  const files = {
    [main]: '\\documentclass{article}\n\\input{config/references}\n',
    'manuscript/config/references.tex': '% References for the manuscript\r\n\\externaldocument[A-][nocite]{../appendix/main}[appendix.pdf]\r\n',
  };
  const project = { files, main, engine: 'pdflatex' };
  const reference = referenceWarning('../appendix/main.aux');
  assert.deepEqual(externalReferenceRequests(reference + referenceRead('../appendix/main.aux'), main), [
    { name: '../appendix/main.aux', path: 'appendix/main.aux', missing: false },
  ]);
  const directory = 'appendix/archive-of-supplementary-data/the-twenty-eight-forty-second-final-revision-of-field-control-study';
  const wrapped = referenceWarning('../' + directory.replace('second-final','second\n-final') + '/main.aux');
  const loaded = referenceRead('../' + directory.replace('data/the','dat\na/the') + '/main.aux')
    .replace('on input line 5.', '\non input line 5.');
  assert.deepEqual(externalReferenceRequests(wrapped, main), [
    { name: '../' + directory + '/main.aux', path: directory + '/main.aux', missing: true },
  ]);
  assert.deepEqual(externalReferenceRequests(wrapped + loaded, main), [
    { name: '../' + directory + '/main.aux', path: directory + '/main.aux', missing: false },
  ]);
  const missing = await compileCompanionReferences(project, async () => ({ success: true, log: reference }));
  assert.equal(missing.success, false);
  assert.match(missing.error, /complete \.tex source/);
  assert.deepEqual(diagnostics(missing, project).map(({ path, line }) => [path, line]), [['manuscript/config/references.tex', 2]]);

  files[appendix] = '\\documentclass{article}\n\\externaldocument{../manuscript/main}\n';
  const calls = [];
  const cycle = await compileCompanionReferences(project, async (document) => {
    calls.push(document.main);
    return { success: true, log: document.main === main ? reference : referenceWarning('../manuscript/main.aux') };
  });
  assert.equal(cycle.success, false);
  assert.deepEqual(calls, [main, appendix]);
  assert.ok(cycle.companionIssues.some(({ path, line, message }) =>
    path === appendix && line === 2 && /Circular external document references/.test(message)));
});

test('recognizes a literal companion label in manuscript checking and retains real missing-key guidance', () => {
  const main = 'paper/main.tex';
  const project = { main, files: {
    [main]: '\\documentclass{article}\n\\input{config/refs}\n\\begin{document}\n'
      + '\\ref{app:calibration} \\ref{app:calibratio} \\ref{hidden:calibration}.\n\\end{document}\n',
    'paper/config/refs.tex': '\\externaldocument[app:]{../appendix/main}\n'
      + '\\iffalse\\externaldocument[hidden:]{../appendix/main}\\fi\n',
    'appendix/main.tex': '\\documentclass{article}\n\\begin{document}\\include{chapter}\\end{document}\n',
    'appendix/chapter.tex': '\\section{Calibration}\\label{calibration}\n',
  } };
  const checked = checkManuscript(project);
  assert.deepEqual(checked.issues.map(({ key }) => key), ['app:calibratio', 'hidden:calibration']);
  assert.ok(checked.files.every(({ path }) => !path.startsWith('appendix/')));
});

test('binds external records to their executed native key and preserves ambiguous definitions', () => {
  const epoch = '77'.repeat(16);
  const tag = 'STRATAXR-' + epoch + '-';
  const trace = (kind, data) => tag + kind + '\n' + data + '\n' + tag + 'END\n';
  const file = trace('FILE', '{../archive/native-\nlabels.aux}');
  const label = (name, destination) => trace('LABEL', '{r@' + name + '}{label}{{6}{ix}{The native heading}{section.6}{}}{' + destination + '}');
  const generated = trace('LABEL', '{r@B-label@cref}{label@cref}{{[section][6][]6}{[9][9][]ix}{}{}{}}{second.pdf}');
  const explicit = trace('LABEL', '{r@B-explicit@cref}{explicit@cref}{{8}{x}{}{}{}}{second.pdf}');
  const log = 'First check\n' + file + label('A-label', 'first.pdf') + file + label('A-label', 'first.pdf')
    + file + label('A-label', 'second.pdf') + label('B-label', 'second.pdf') + generated + explicit + 'Last check\n';
  const observed = observeExternalReferences({ log }, epoch, 'paper/main.tex');
  assert.equal(observed.log, 'First check\nLast check\n');
  const { files, labels, complete } = observed.externalObservation;
  assert(complete);
  assert.deepEqual(files, ['archive/native-labels.aux']);
  assert.deepEqual(labels.map(({ name, destination }) => [name, destination]), [
    ['A-label', 'first.pdf'], ['A-label', 'second.pdf'], ['B-label', 'second.pdf'],
    ['B-label@cref', 'second.pdf'], ['B-explicit@cref', 'second.pdf'],
  ]);
  assert.deepEqual(labels.filter(({ packageMetadata }) => packageMetadata).map(({ name }) => name), ['B-label@cref']);
  const project = { main: 'paper/main.tex', engine: 'pdflatex', files: { 'paper/main.tex': 'Current draft.' } };
  const context = { files: { 'paper/main.aux': '' }, main: 'paper/main.aux', epoch };
  const proof = compiledReferences(context, 'StrataCompileReference', project, [], { complete, rows: labels });
  const rows = referenceRows(project, new Map(), { project, references: proof });
  assert(rows.filter(({ name }) => name === 'A-label').every((row) => row.duplicate && !row.number && !row.page));
  assert(!rows.some(({ name }) => name === 'B-label@cref'));
  assert.equal(referenceCommand([rows.find(({ name }) => name === 'B-explicit@cref')]), '\\ref{B-explicit@cref}');
  const [usable] = searchReferences(rows, 'b-label native-labels.aux');
  assert.equal(usable.path, null);
  assert.equal(referenceCommand([usable], 'page'), '\\pageref{B-label}');
  assert.equal(observeExternalReferences({ log: log + tag + 'LIMIT\n' }, epoch, project.main).externalObservation.complete, false);
});

test('offers compiled external completion only at the same literal key slot and current project context', () => {
  const main = 'main.tex';
  const files = { [main]: 'Here .\nAfter.', 'other.tex': 'Standalone source.' };
  const project = { main, engine: 'xelatex', files };
  const row = { origin: 'native', name: 'A-lab', number: '12', page: 'iv' };
  const build = { project, references: { complete: true, rows: [row] } };
  const source = files[main].replace('Here .', 'Here \\pageref{A-la}.');
  const caret = source.indexOf('}');
  const slot = referenceKeySlot(source, literalSource(source), caret);
  assert.equal(source.slice(slot.from, slot.to), 'A-la');
  const draft = { ...project, files: { ...files, [main]: source } };
  assert.deepEqual(compiledExternalOptions(draft, build, main, slot), [row]);
  assert.deepEqual(compiledExternalOptions({ ...draft, files: { ...draft.files, 'other.tex': 'Changed.' } }, build, main, slot), []);
  assert.deepEqual(compiledExternalOptions(project, build, 'other.tex', slot), []);
  const oldCommand = { ...project, files: { ...files, [main]: files[main].replace('Here .', 'Here \\pageref{A-other}.') } };
  assert.deepEqual(compiledExternalOptions(draft, { ...build, project: oldCommand }, main, slot), [row]);
  for (const hidden of ['% \\ref{A-la}', '\\verb|\\ref{A-la}|', '\\\\ref{A-la}']) {
    assert.equal(referenceKeySlot(hidden, literalSource(hidden), hidden.indexOf('}')), null);
  }
});
test('builds native longtable source with editable repeated rows and a bounded continuation notice', () => {
  const main = 'paper.tex', path = 'parts/observations.tex';
  const project = { main, engine: 'pdflatex', files: {
    [main]: '\\documentclass[twocolumn]{article}\n\\begin{document}\n\\input{parts/observations}\n\\end{document}\n',
    [path]: 'Survey observations.\nKeep this sentence.\n',
  } };
  const rows = [['Label', 'Reading'], ['Site', 'Percent'], ['0007', '47%'], ['Control & test', 'Line one\nLine two']];
  const options = { caption: 'Observation & follow-up', label: 'tab:observations', repeat: 2, continued: 'More on the next page' };
  const added = { 'data/observations.xlsx': new Uint8Array([10, 23, 97]) };
  const plan = longtableInsertion(project, { path, line: 1 }, rows, options, added, true);
  const text = plan.draft.files[path];
  assert.match(text, /Survey observations\.\n\n\\onecolumn\n\\begin\{longtable\}/);
  assert.match(text, /\\end\{longtable\}\n\\twocolumn\n+\s*Keep this sentence\./);
  assert.match(text, /\\caption\{Observation \\& follow-up\}\\label\{tab:observations\}/);
  assert.match(text, /Control \\& test & Line one\\newline\{\}Line two/);
  assert.equal(plan.draft.files[main], project.files[main].replace('\\begin{document}', '\\usepackage{longtable}\n\\begin{document}'));
  assert.equal(plan.undoPath, path);
  assert.equal(plan.draft.files['data/observations.xlsx'], added['data/observations.xlsx']);
  const table = nativeTable(plan.draft.files, plan.focus);
  assert.deepEqual(table.parts.map(({ kind, count }) => [kind, count]), [
    ['first-head', 2], ['head', 2], ['foot', 1], ['last-foot', 0], ['body', 2],
  ]);
  assert.equal(table.rows.at(-1).cells[0].value, 'Control & test');
  assert.equal(table.rows.at(-1).cells[1].value, 'Line one\nLine two');
  assert.throws(() => longtableInsertion(plan.draft, { path, line: 1 }, rows, options),
    { code: 'table-key', location: { kind: 'ref', name: 'tab:observations', path, line: plan.line + 2 } });
  assert.equal(repeatableTableRows(239), 1);
  assert.equal(repeatableTableRows(239, options.continued), 0);
  const max = Array.from({ length: 239 }, () => ['Entry']);
  const full = longtableInsertion(project, { path, line: 1 }, max, { repeat: 1 });
  assert.equal(nativeTable(full.draft.files, full.focus).rows.length, 240);
  assert.throws(() => longtableInsertion(project, { path, line: 1 }, max, { repeat: 1, continued: 'More' }), /leaving at least one body row/);
});

test('refreshes the linked values and repeated headers while preserving source edits, formatting and attachment history', async () => {
  const baseline = [['Site', 'Reading', 'Flag'], ['L001', '10%', 'Original'], ['L002', '20%', 'Original']];
  const worksheet = { rows: baseline, sheets: [{ name: 'Study' }], index: 0, range: 'A1:C3', fullRange: 'A1:C3' };
  const link = await createWorksheetLink('data/original.xlsx', worksheet, 1);
  const initial = {
    main: 'paper.tex', engine: 'pdflatex',
    files: {
      'paper.tex': '\\documentclass{article}\n\\begin{document}\n\\input{sections/results}\n\\end{document}\n',
      'sections/results.tex': 'Control paragraph.\n',
    },
  };
  const additions = { 'data/original.xlsx': new Uint8Array([1, 3, 5]) };
  const insertion = longtableInsertion(initial, { path: 'sections/results.tex', line: 1 }, baseline,
    { repeat: 1, caption: 'Research data', label: 'tab:results', continued: 'Continued' }, additions, false, worksheetLinkLine(link));
  const chapter = insertion.path;
  const project = { ...insertion.draft, files: { ...insertion.draft.files, [chapter]: insertion.draft.files[chapter]
    .replace('L001 & 10\\% & Original', 'L001 & \\textbf{11\\%} & Checked')
    .replace('L002 & 20\\% & Original', 'L002 & 20\\% & \\specialFlag') } };
  const table = nativeTable(project.files, { path: chapter, line: insertion.focus.line });
  const origin = readWorksheetLink(project.files[chapter], table);
  assert.deepEqual(origin.link, link);
  const revision = { ...worksheet, range: 'A1:C4', fullRange: 'A1:C4',
    rows: [['Site', 'Result', 'Flag'], ['L001', '13%', 'Pending'], ['L002', '21%', 'Reviewed'], ['L003', '0007', 'Verified']] };
  assert.throws(() => reviewWorksheetChanges(table, table.rows, link, baseline, revision), { code: 'column-map' });
  const review = reviewWorksheetChanges(table, table.rows, link, baseline, revision, { columns: [0, 1, 2] });
  assert.deepEqual(review.edits.filter(({ conflict }) => conflict).map(({ address, protected: keep }) => [address, keep]), [
    ['B2', false], ['C2', false], ['C3', true],
  ]);
  const edit = review.edits.find(({ address }) => address === 'B2');
  assert.equal(edit.rowName, 'L001');
  assert.equal(edit.columnTitle, 'Reading');
  const file = 'data/revised.xlsx';
  const currentLink = await createWorksheetLink(file, revision, 1);
  const decision = { choices: new Map([[edit.id, true]]), removeRows: false };
  const plan = worksheetUpdatePlan(project, table, origin, review, decision, currentLink, { [file]: new Uint8Array([4, 6, 8]) });
  const text = plan.draft.files[chapter];
  assert.equal(text.match(/Site & Result & Flag/g)?.length, 2);
  assert.match(text, /L001 & \\textbf\{13\\%\} & Checked/);
  assert.match(text, /L002 & 21\\% & \\specialFlag/);
  assert.match(text, /L003 & 0007 & Verified/);
  assert.match(text, /\\caption\{Research data\}\\label\{tab:results\}/);
  assert.match(text, /\\multicolumn\{3\}\{r\}\{Continued\}/);
  assert.match(text, /Control paragraph\./);
  assert.strictEqual(plan.draft.files['data/original.xlsx'], additions['data/original.xlsx']);
  const refreshedTable = nativeTable(plan.draft.files, plan.focus);
  const { id, link: savedLink } = plan.worksheetBinding;
  assert.equal(readWorksheetLink(text, refreshedTable), null);
  assert.deepEqual(readWorksheetLink(text, refreshedTable, { [id]: savedLink }).link, currentLink);
  assert.doesNotMatch(text, /data\/(?:original|revised)\.xlsx|"(?:sheet|range|digest)":/u);
  assert.throws(() => worksheetUpdatePlan({ ...project, files: { ...project.files, [chapter]: project.files[chapter].replace('Checked', 'Peer edited') } },
    table, origin, review, decision, currentLink, {}), { code: 'stale' });
});

test('preserves linked worksheet values and author edits while previewing a chosen decimal limit and booktabs rules', async () => {
  const main = 'paper.tex';
  const path = 'data/trials.xlsx';
  const preamble = '\\documentclass{article}\n\\usepackage{longtable,booktabs}\n\\begin{document}\n';
  const worksheet = { sheets: [{ name: 'Calculations' }], index: 0, range: 'A1:C3', fullRange: 'A1:C3',
    rows: [['Identifier', 'Result', 'Rate'], ['001.23456', '0.064599483', '6.46%'], ['sample', '-1.2455', '9.12%']],
    decimalCells: [[], [1], [1]] };
  const renderedProject = (source) => ({ main, files: { [main]: source } });
  assert.equal(documentLoadsBooktabs(renderedProject(preamble)), true);
  for (const unavailable of ['% \\usepackage{booktabs}', '\\iffalse\\usepackage{booktabs}\\fi', '\\begingroup\\RequirePackage{booktabs}\\endgroup']) {
    assert.equal(documentLoadsBooktabs(renderedProject(preamble.replace('\\usepackage{longtable,booktabs}', unavailable))), false);
  }
  const shown = worksheetDisplayRows(worksheet.rows, worksheet.decimalCells, 3);
  assert.deepEqual(shown[1], ['001.23456', '0.065', '6.46%']);
  assert.equal(shown[2][1], '-1.246');
  assert.equal(worksheet.rows[1][1], '0.064599483');
  const draft = worksheetDraftRows(worksheet.rows, worksheet.decimalCells);
  draft.splice(1, 0, ['manual row', '0.123456', '']);
  draft[3][1] = '10.654321';
  assert.equal(worksheetDraftCell(draft[1][1], 3), '0.123456');
  assert.equal(worksheetDraftCell(draft[2][1], 3), '0.065');
  assert.equal(worksheetDraftCell(draft[3][1], 3), '10.654321');

  const marker = await createWorksheetLink(path, worksheet, 0, 1, { decimalPlaces: 3 });
  assert.equal(marker.digest, await worksheetDigest(worksheet.rows));
  assert.equal(marker.version, 3);
  const legacy = await createWorksheetLink(path, worksheet, 0, 1);
  assert.equal(legacy.digest, marker.digest);
  assert.match(worksheetLinkLine(legacy), /^% FellowEra worksheet /u);
  assert.match(worksheetLinkLine(marker), /^% FellowEra worksheet /u);
  const previous = '% Strata worksheet ' + JSON.stringify(legacy);
  const oldSource = preamble + tableSource(worksheet.rows, 'Measured outcomes', 'tab:trial', true, false, false, previous, true) +
    '\n\\end{document}\n';
  const oldTable = nativeTable({ [main]: oldSource }, { path: main, line: oldSource.split('\n').findIndex(row => row.includes('001.23456')) + 1 });
  assert.deepEqual(readWorksheetLink(oldSource, oldTable).link, legacy);
  const source = preamble + tableSource(shown, 'Measured outcomes', 'tab:trial', true, false, false, worksheetLinkLine(marker), true) +
    '\n\\end{document}\n';
  const line = source.split('\n').findIndex(row => row.includes('001.23456')) + 1;
  const project = { main, files: { [main]: source, [path]: new Uint8Array([0, 1, 2]) } };
  const table = nativeTable(project.files, { path: main, line });
  const origin = readWorksheetLink(source, table);
  assert.deepEqual(origin.link, marker);
  const invalid = source.replace('"decimalPlaces":3', '"decimalPlaces":-2');
  assert.equal(readWorksheetLink(invalid, nativeTable({ [main]: invalid }, { path: main, line })), null);
  assert.match(source, /\\toprule[\s\S]*\\midrule[\s\S]*\\bottomrule/u);
  assert.doesNotMatch(source, /\\hline/u);
  const grid = tableSource(shown, '', '', true, false, true, '', true);
  assert.match(grid, /\\hline/u);
  assert.doesNotMatch(grid, /\\toprule/u);
  const multi = longtableSource(shown, { repeat: 1, continued: 'Continued', booktabs: true });
  assert.match(multi, /\\midrule\n\\endfirsthead[\s\S]*\\bottomrule\n\\endlastfoot/u);

  const revised = { ...worksheet, rows: [worksheet.rows[0], ['001.23456', '0.07013658', '6.46%'], worksheet.rows[2]] };
  const complete = await createWorksheetLink('data/revised.xlsx', revised, 0, 1, { decimalPlaces: marker.decimalPlaces });
  const review = reviewWorksheetChanges(table, table.rows, origin.link, shown,
    { ...revised, rows: worksheetDisplayRows(revised.rows, revised.decimalCells, origin.link.decimalPlaces) });
  assert.deepEqual(review.edits.map(({ address, current, incoming, conflict }) => [address, current, incoming, conflict]),
    [['B2', '0.065', '0.070', false]]);
  const replacement = new Uint8Array([3, 4, 5]);
  const plan = worksheetUpdatePlan(project, table, origin, review, { choices: new Map(), removeRows: false }, complete, { [complete.path]: replacement });
  assert.strictEqual(plan.draft.files[path], project.files[path]);
  assert.strictEqual(plan.draft.files[complete.path], replacement);
  assert.match(plan.draft.files[main], /001\.23456 & 0\.070 & 6\.46\\%/u);
  assert.match(plan.draft.files[main], /\\toprule[\s\S]*\\midrule[\s\S]*\\bottomrule/u);
});

test('keeps whole-row conflicts together and requires confirmation when shortening a linked data range', async () => {
  const baseline = [['Site', 'Reading'], ['A', '10'], ['B', '20'], ['C', '30']];
  const worksheet = { rows: baseline, sheets: [{ name: 'Run log' }], index: 0, range: 'C3:D6', fullRange: '' };
  const link = await createWorksheetLink('data/run.csv', worksheet, 0);
  const main = 'paper.tex';
  const formatted = tableSource(baseline, 'Measurements', '', true, false, false, worksheetLinkLine(link))
    .replace('A & 10', 'A & \\textit{11}').replace('C & 30', 'C & 030');
  const project = { main, files: { [main]: formatted } };
  const table = nativeTable(project.files, { path: main, line: 8 });
  const origin = readWorksheetLink(formatted, table);
  assert.equal(worksheetColumnAlignment(link, baseline, baseline, table).byPosition, 2);
  assert.deepEqual(origin.link, link);
  const next = { ...worksheet, range: 'C3:D5', rows: [['Site', 'Reading'], ['B', '22'], ['A', '14']] };
  const review = reviewWorksheetChanges(table, table.rows, link, baseline, next);
  assert.deepEqual(review.removals.map(({ worksheetRow, edited }) => [worksheetRow, edited]), [[6, true]]);
  const wholeRow = review.edits.find(({ address }) => address === 'C4:D4');
  assert.equal(wholeRow.conflict, true);
  assert.equal(wholeRow.current, 'A · 11');
  const refreshed = await createWorksheetLink('data/revised.csv', next, 0);
  assert.throws(() => worksheetUpdatePlan(project, table, origin, review, { choices: new Map(), removeRows: false }, refreshed, {}),
    { code: 'unapproved-removal' });
  const plan = worksheetUpdatePlan(project, table, origin, review, { choices: new Map([[wholeRow.id, true]]), removeRows: true }, refreshed, {});
  const updated = plan.draft.files[main];
  assert.match(updated, /B & \\textit\{22\}/);
  assert.match(updated, /A & 14/);
  assert.doesNotMatch(updated, /C & 030/);
  assert.match(updated, /\\caption\{Measurements\}/);
});

test('reconciles linked worksheet rows by literal identifier and moves native row notes with the sample', async () => {
  const header = ['Site', 'Sample ID', 'Reading', 'Note'];
  const north = ['North', '0007', '8.25%', 'Recorded'];
  const east = ['East', '7', '9.50%', 'Recorded'];
  const west = ['Removed', 'R019', '2.30%', 'Recorded'];
  const missing = ['Park', 'P001', '1.00%', 'Recorded'];
  const local = ['Local', 'L555', '6.00%', 'Manuscript'];
  const baseline = [header, north, east, west, missing];
  const initial = { rows: baseline, sheets: [{ name: 'Trial' }], index: 0, range: 'A1:D5', fullRange: 'A1:D5' };
  const attach = 'data/field.xlsx';
  const link = await createWorksheetLink(attach, initial, 1);
  const original = {
    main: 'paper.tex', engine: 'pdflatex', files: {
      'paper.tex': '\\documentclass{article}\n\\begin{document}\n\\input{sections/results}\n\\end{document}\n',
      'sections/results.tex': 'Evidence notes.\n',
    },
  };
  const insertion = longtableInsertion(original, { path: 'sections/results.tex', line: 1 }, [header, north, east, west, local],
    { repeat: 1, caption: 'Field results', grid: true, continued: 'Continued', label: 'tab:runs' },
    { [attach]: new Uint8Array([1, 2, 3]) }, false, worksheetLinkLine(link));
  const path = insertion.path;
  const lineOf = (source, part) => source.slice(0, source.indexOf(part)).split('\n').length;
  const before = insertion.draft.files[path].replace('  North & 0007 & 8.25\\% & Recorded \\\\',
    '  \\midrule\n  % North location field note\n  North & 0007 & \\textbf{8.75\\%} & Manual note \\\\[2pt] % North raw field marker');
  const project = { ...insertion.draft, files: { ...insertion.draft.files, [path]: before } };
  const table = nativeTable(project.files, { path, line: insertion.focus.line });
  const origin = readWorksheetLink(before, table);
  const afterRows = [header, ['East', '7', '10.50%', 'Recorded'], ['New', '0091', '5%', 'Added'],
    ['North', '0007', '11.65%', 'Pending'], ['Park', 'P001', '3.00%', 'Recorded']];
  const revised = { ...initial, rows: afterRows };
  const matching = { column: 1, order: 'worksheet' };
  const review = reviewWorksheetChanges(table, table.rows, link, baseline, revised, matching);
  assert.deepEqual(review.appended.map(({ key, conflict }) => [key, conflict]), [['0091', false], ['P001', true]]);
  assert.deepEqual(review.removals.map(({ key }) => key), ['R019']);
  assert.deepEqual(review.moves.map(({ key }) => key), ['7', '0007']);
  const conflict = review.edits.find(({ rowName, columnTitle }) => rowName === '0007 · North' && columnTitle === 'Reading');
  assert.equal(conflict.address, 'C4');
  assert.equal(conflict.conflict, true);
  const opts = { choices: new Map([[conflict.id, true], [review.removals[0].id, true]]), removeRows: false };
  const updatedLink = await createWorksheetLink('data/new.xlsx', revised, 1, 1, matching);
  const updated = worksheetUpdatePlan(project, table, origin, review, opts, updatedLink, { 'data/new.xlsx': new Uint8Array([4]) });
  const text = updated.draft.files[path];
  assert.match(text, /East & 7 & 10\.50\\%/);
  assert.match(text, /% North location field note\n  North & 0007 & \\textbf\{11\.65\\%\} & Manual note \\\\\[2pt\] % North raw field marker/);
  assert.match(text, /\\caption\{Field results\}\\label\{tab:runs\}/);
  assert.match(text, /\\multicolumn\{4\}\{r\}\{Continued\}/);
  assert.doesNotMatch(text, /Removed & R019|Park & P001/);
  assert.ok(text.indexOf('East & 7') < text.indexOf('New & 0091') && text.indexOf('New & 0091') < text.indexOf('North & 0007') &&
    text.indexOf('North & 0007') < text.indexOf('Local & L555'));
  assert.ok(text.indexOf('\\midrule') < text.indexOf('East & 7'));
  assert.equal((text.match(/\\hline/g) ?? []).length, (before.match(/\\hline/g) ?? []).length);
  assert.equal(updated.sourceLineMoves.lines.get(lineOf(before, '% North location field note')), lineOf(text, '% North location field note'));
  assert.equal(updated.sourceLineMoves.lines.get(lineOf(before, 'North & 0007')), lineOf(text, 'North & 0007'));
  assert.equal(updated.sourceLineMoves.lines.get(lineOf(before, 'Removed & R019')), null);
  const { id, link: savedLink } = updated.worksheetBinding;
  assert.deepEqual(readWorksheetLink(text, nativeTable(updated.draft.files, updated.focus), { [id]: savedLink }).link, updatedLink);
  assert.equal(updated.focus.line, lineOf(text, 'North & 0007'));
});

test('refuses missing or repeated worksheet identifiers and preserves authored layout on value-only refreshes', async () => {
  const baseline = [['Site', 'Reading'], ['A007', '10'], ['B014', '20'], ['C006', '30']];
  const initial = { rows: baseline, sheets: [{ name: 'Trial' }], index: 0, range: 'A1:B4', fullRange: 'A1:B4' };
  const matching = { column: 0, order: 'worksheet' };
  const link = await createWorksheetLink('data/field.csv', initial, 0, 1, matching);
  const main = 'paper.tex';
  const source = tableSource(baseline, 'Trial readings', '', true, false, false, worksheetLinkLine(link))
    .replace('  B014 & 20', '  \\midrule\n  B014 & 20');
  const project = { main, files: { [main]: source } };
  const table = nativeTable(project.files, { path: main, line: 8 });
  const origin = readWorksheetLink(source, table);
  assert.throws(() => reviewWorksheetChanges(table, table.rows, link, baseline,
    { ...initial, rows: [baseline[0], baseline[1], ['A007', '22'], baseline[3]] }), (error) =>
    error.keyIssue.reason === 'duplicate' && error.keyIssue.where === 'revised' && error.keyIssue.locations.join(', ') === 'A2, A3');
  assert.throws(() => reviewWorksheetChanges(table, table.rows, link, baseline,
    { ...initial, rows: [baseline[0], baseline[1], [' ', '22'], baseline[3]] }), (error) =>
    error.keyIssue.reason === 'blank' && error.keyIssue.locations[0] === 'A3');
  const replacement = { ...initial, rows: [baseline[0], baseline[3], baseline[1], ['B014', '22']] };
  const review = reviewWorksheetChanges(table, table.rows, link, baseline, replacement);
  const next = await createWorksheetLink('data/new.csv', replacement, 0, 1, matching);
  const opts = { choices: new Map() };
  assert.throws(() => worksheetUpdatePlan(project, table, origin, review, opts, next, {}), { code: 'row-order-layout' });
  const keep = { ...matching, order: 'manuscript' };
  const kept = reviewWorksheetChanges(table, table.rows, link, baseline, replacement, keep);
  const saved = await createWorksheetLink('data/new.csv', replacement, 0, 1, keep);
  const updated = worksheetUpdatePlan(project, table, origin, kept, opts, saved, {});
  assert.match(updated.draft.files[main], /A007 & 10[^]*\\midrule\n  B014 & 22[^]*C006 & 30/);
  assert.equal(updated.sourceLineMoves, undefined);
});

test('matches compound worksheet headings and reports the physical address of a moved identifier and reading', async () => {
  const previous = [
    ['Field', 'Identity', 'Hydro', 'Air'], ['Site', 'ID', 'Reading', 'Reading'],
    ['North', '0007', '11%', '0.14'], ['East', '7', '18%', '0.25'],
  ];
  const original = { rows: previous, sheets: [{ name: 'Series' }], index: 0, range: 'A1:D4', fullRange: 'A1:D4' };
  const key = { column: 1, order: 'worksheet' };
  const link = await createWorksheetLink('data/prior.xlsx', original, 2, 2, key);
  const path = 'main.tex';
  const input = { main: path, files: { [path]: '\\documentclass{article}\n\\begin{document}\nNotes.\n\\end{document}\n' } };
  const insertion = longtableInsertion(input, { path, line: 3 }, previous,
    { repeat: 2, caption: 'Paired sensors', grid: true, continued: 'Continued' }, {}, false, worksheetLinkLine(link));
  const tex = insertion.draft.files[path].replace('North & 0007 & 11\\%', 'North & 0007 & \\textbf{13\\%}');
  const project = { ...insertion.draft, files: { [path]: tex } };
  const table = nativeTable(project.files, insertion.focus);
  const origin = readWorksheetLink(tex, table);
  const nextRows = [
    ['QC', 'Air', 'Identity', 'Hydro', 'Field'], ['Tag', 'Reading', 'ID', 'Reading', 'Site'],
    ['Ignore', '0.28', '7', '19%', 'East'], ['Ignore', '0.17', '0007', '15%', 'North'],
  ];
  const revised = { ...original, rows: nextRows, range: 'C3:G6', fullRange: '' };
  const mapping = worksheetColumnAlignment(link, previous, nextRows, table);
  assert.deepEqual(mapping.columns, [4, 2, 3, 1]);
  assert.deepEqual(mapping.unused, [0]);
  const review = reviewWorksheetChanges(table, table.rows, link, previous, revised);
  const reading = review.edits.find(({ address }) => address === 'F6');
  assert.equal(reading.columnTitle, 'Hydro · Reading');
  assert.equal(reading.rowName, '0007 · North');
  assert.equal(reading.conflict, true);
  assert.equal(reading.incoming, '15%');
  assert.throws(() => reviewWorksheetChanges(table, table.rows, link, previous, { ...revised,
    rows: [...nextRows.slice(0, 3), ['Ignore', '0.17', '7', '15%', 'North']] }), (error) =>
    error.keyIssue.reason === 'duplicate' && error.keyIssue.locations.join(', ') === 'E5, E6');

  const next = await createWorksheetLink('data/new.xlsx', revised, 2, 2, { ...key, columns: mapping.columns });
  const result = worksheetUpdatePlan(project, table, origin, review, { choices: new Map() }, next, {});
  const text = result.draft.files[path];
  assert.match(text, /Field & Identity & Hydro & Air/g);
  assert.match(text, /East & 7 & 19\\% & 0\.28[^]*North & 0007 & \\textbf\{13\\%\} & 0\.17/);
  const { id, link: savedLink } = result.worksheetBinding;
  assert.deepEqual(readWorksheetLink(text, nativeTable(result.draft.files, result.focus), { [id]: savedLink }).link, next);
});

test('protects ambiguous and manuscript-only worksheet columns across saved mappings and a later refresh', async () => {
  const baseline = [['Site', 'Run', 'Reading', 'Note'], ['North', '0007', '11', 'Recorded'], ['East', '7', '20', 'Recorded']];
  const initial = { rows: baseline, sheets: [{ name: 'Runs' }], index: 0, range: 'A1:D3', fullRange: 'A1:D3' };
  const key = { column: 1, order: 'manuscript' };
  const first = await createWorksheetLink('data/runs.csv', initial, 0, 1, key);
  const path = 'main.tex';
  const tex = tableSource(baseline, 'Field samples', '', true, false, true, worksheetLinkLine(first)).replace('11 & Recorded', '13 & Verified locally');
  const original = { main: path, files: { [path]: tex } };
  const table = nativeTable(original.files, { path, line: 7 });
  const origin = readWorksheetLink(tex, table);
  const revised = { ...initial, range: 'A1:E4', fullRange: 'A1:E4', rows: [
    ['Reading', 'Site', 'Code', 'Reading', 'Other'], ['FALSE', 'East', '7', '21', 'auxiliary'],
    ['FALSE', 'North', '0007', '15', 'auxiliary'], ['FALSE', 'New', '0008', '17', 'auxiliary'],
  ] };
  const auto = worksheetColumnAlignment(first, baseline, revised.rows, table);
  assert.deepEqual(auto.columns, [1, undefined, undefined, undefined]);
  const choices = new Map([[1, 2], [2, 3], [3, null]]);
  const selected = worksheetColumnAlignment(first, baseline, revised.rows, table, choices);
  assert.deepEqual(selected.columns, [1, 2, 3, null]);
  assert.deepEqual(selected.unused, [0, 4]);
  assert.throws(() => reviewWorksheetChanges(table, table.rows, first, baseline, revised, { ...key, columns: [1, 2, 2, null] }),
    { code: 'column-map' });
  assert.throws(() => reviewWorksheetChanges(table, table.rows, first, baseline, revised, { ...key, columns: [1, null, 3, null] }),
    { code: 'column-map-key' });
  const settings = { ...key, columns: selected.columns };
  const linked = await createWorksheetLink('data/columns.csv', revised, 0, 1, settings);
  assert.equal(linked.version, 2);
  const review = reviewWorksheetChanges(table, table.rows, first, baseline, revised, settings);
  assert.throws(() => worksheetUpdatePlan(original, table, origin, review, { choices: new Map() }, { ...linked, columns: [1, 2, 0, null] }, {}),
    { code: 'column-map' });
  const plan = worksheetUpdatePlan(original, table, origin, review, { choices: new Map() }, linked, {});
  const result = plan.draft.files[path];
  assert.match(result, /Site & Code & Reading & Note/);
  assert.match(result, /North & 0007 & 13 & Verified locally[^]*East & 7 & 21 & Recorded[^]*New & 0008 & 17 & +\\\\/);
  const reopened = nativeTable(plan.draft.files, plan.focus);
  const { id, link: savedLink } = plan.worksheetBinding;
  const reopenedLink = readWorksheetLink(result, reopened, { [id]: savedLink }).link;
  assert.deepEqual(reopenedLink, linked);
  assert.equal(readWorksheetLink(result, reopened, { [id]: { ...savedLink, version: 1 } }), null);
  assert.equal(readWorksheetLink(result, reopened, { [id]: { ...savedLink, columns: [1, 2, 2, null] } }), null);

  const later = { ...initial, range: 'A1:D4', fullRange: 'A1:D4', rows: [
    ['Site', 'Code', 'Reading', 'Note'], ['East', '7', '23', 'Incoming'],
    ['North', '0007', '15', 'Incoming'], ['New', '0008', '17', 'Incoming'],
  ] };
  assert.deepEqual(worksheetColumnAlignment(reopenedLink, revised.rows, later.rows, reopened).columns, [0, 1, undefined, null]);
  const final = reviewWorksheetChanges(reopened, reopened.rows, reopenedLink, revised.rows, later, { ...key, columns: [0, 1, 2, 3] });
  assert.equal(final.edits.find(({ address }) => address === 'C2').conflict, false);
  assert.ok(final.edits.filter(({ column }) => column === 3).every(({ conflict, before }) => conflict && before === ''));
});

test('plans a formatted paste at literal manuscript text and shares the body and package patches', () => {
  assert.deepEqual(literalTextRange('13\\% 现场', '13% 现场', 2, 4), { from: 2, to: 5 });
  assert.equal(literalTextRange('13\\% 现场', '13% ', 2, 4), null);
  assert.equal(literalTextRange('😀 Value', '😀 Value', 1, 2), null);
  const main = 'main.tex', chapter = 'chapters/data.tex';
  const body = 'Retain before.\nOld 7\\% value.\nA second old line.\nRetain after.\n\\emph{Existing note}\n\\(x+y\\)\n% Private source comment\n';
  const files = {
    [main]: '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\input{chapters/data}\n\\end{document}\n',
    [chapter]: body,
  };
  const project = { main, files };
  const range = { path: chapter, from: body.indexOf('Old'), to: body.indexOf('\nRetain after.') };
  const content = {
    source: '\\section{Run review}\n\n\\href{https://clipboard.invalid/runs}{Read the archive}.',
    block: true, packages: 'hyperref', omitted: [],
  };
  const plan = formattedPastePlan(project, range, content);
  assert.equal(plan.undoPath, chapter);
  assert.equal(plan.focus.line, 4);
  assert.deepEqual(Object.keys(plan.changes), [chapter, main]);
  assert.equal(plan.draft.files[main], files[main].replace('\\begin{document}', '\\usepackage{hyperref}\n\\begin{document}'));
  assert.equal(plan.draft.files[chapter].slice(0, range.from), body.slice(0, range.from));
  assert.ok(plan.draft.files[chapter].endsWith(body.slice(range.to)));

  const emphasis = body.indexOf('Existing note');
  const within = { path: chapter, from: emphasis, to: emphasis + 'Existing note'.length };
  assert.equal(formattedPastePlan(project, within, content), null);
  const literal = formattedClipboard({ text: 'New 12% & result' }, { acceptPlain: true });
  assert.equal(formattedClipboard({ text: 'Leave ordinary LaTeX paste alone.' }), null);
  assert.ok(formattedPastePlan(project, within, literal).draft.files[chapter].includes('\\emph{New 12\\% \\& result}'));
  for (const location of [
    { path: main, from: files[main].indexOf('article') + 1, to: files[main].indexOf('article') + 2 },
    { path: chapter, from: body.indexOf('x+y') + 1, to: body.indexOf('x+y') + 1 },
    { path: chapter, from: body.indexOf('source comment'), to: body.indexOf('source comment') + 6 },
  ]) {
    assert.equal(formattedPastePlan(project, location, literal), null);
  }
});

test('converts a Markdown excerpt to native text, formulas, and a rectangular table', () => {
  const markdown = [
    '## **Field record** ##', '',
    'Keep **13%** &amp; $x+1$ and [the source][data].', '',
    'Summary', '-------', '',
    '3. [x] Confirm reading.',
    '   - Preserve **0007**.', '',
    '| Batch | Note | Rate |',
    '| :--- | :---: | ---: |',
    '| 0007 | | **13%** |',
    '| 0008 | A \\| B |', '',
    '$$', '\\begin{aligned}', 'y &= \\dfrac{1}{2} \\\\', 'z &= \\sqrt{3}', '\\end{aligned}', '$$', '',
    '[data]: https://clipboard.invalid/a?run=site_7%20a&amp;unit=m#notes',
  ].join('\r\n');
  const value = formattedClipboard({ text: markdown });
  assert.equal(value.format, 'markdown');
  assert.equal(value.packages, 'array,amsmath,hyperref');
  assert.equal(value.block, true);
  assert.deepEqual(value.omitted, []);
  assert.ok(value.source.startsWith('\\section{\\textbf{Field record}}\n\n'));
  assert.ok(value.source.includes('Keep \\textbf{13\\%} \\& \\(x+1\\) and \\href{https://clipboard.invalid/a?run=site_7\\%20a&unit=m\\#notes}{the source}.'));
  assert.ok(value.source.includes('\\section{Summary}'));
  assert.ok(value.source.includes('\\setcounter{enumi}{2}\n\\item {}[x] Confirm reading.'));
  assert.match(value.source, /\\begin\{tabular\}.*\\centering\\arraybackslash.*\\raggedleft\\arraybackslash/);
  assert.ok(value.source.includes('0007 &  & \\textbf{13\\%} \\\\'));
  assert.ok(value.source.includes('0008 & A \\textbar{} B &  \\\\'));
  assert.ok(value.source.includes('\\[\n\\begin{aligned}\ny &= \\dfrac{1}{2} \\\\'));
});

test('treats one final line ending as the terminator of an unclosed Markdown fence', () => {
  const paste = value => formattedClipboard({ markdown: value }).source;
  const fence = '~~~\n';
  for (const code of ['first', 'first\nsecond', 'first\n', '\nfirst', 'first\n\n']) {
    const closed = paste(fence + code + '\n~~~');
    assert.equal(paste(fence + code + '\n'), closed);
    assert.equal(paste(fence + code + '\r\n'), closed);
    assert.equal(closed.split('\\newline{}').length, code.split('\n').length);
  }
  assert.equal(paste(fence + 'last'), paste(fence + 'last\n~~~'));
  assert.equal(paste('> ~~~\n> last\n>\n').split('\\newline{}').length, 2);
});

test('resolves wrapped Markdown references without treating quote markers as label text', () => {
  const definitions = '\n\n[unit one]: https://example.org/unit\n[unit > one]: https://example.org/greater';
  for (const markdown of [
    '> [go][unit\n> one]' + definitions,
    '>> [go][unit\r\n>>one]' + definitions,
    '> [go][unit one]\n>\n> [unit\n> one]: https://example.org/unit',
  ]) {
    for (const value of [formattedClipboard({ markdown }), formattedClipboard({ text: markdown }),
      formattedClipboard({ text: markdown }, { mode: 'markdown' })]) {
      assert.equal(value.packages, 'hyperref');
      assert.ok(value.source.includes('\\href{https://example.org/unit}{go}'));
    }
  }
  const literal = formattedClipboard({ text: '> [go][unit > one]' + definitions });
  assert.ok(literal.source.includes('\\href{https://example.org/greater}{go}'));
  const unresolved = formattedClipboard({ text: '> [go][unit\n> one]\n\n[unit > one]: https://example.org/greater' });
  assert.equal(unresolved.packages, '');
  assert.match(unresolved.source, /\[go\]\[unit +one\]/);
});

test('keeps literal punctuation, spaces and line breaks in quoted Markdown code', () => {
  const inline = formattedClipboard({ text: '> > **`x >\n> > y`**' });
  assert.ok(inline.source.includes('\\textbf{\\texttt{x \\textgreater{} y}}'));
  const spaces = formattedClipboard({ text: '> `x\n>   y`' });
  assert.ok(spaces.source.includes('\\texttt{x\\ {}\\ {}\\ {}y}'));
  for (const text of ['> ```\n> x\n> y\n> ```', '> >     x\n> >     y']) {
    assert.ok(formattedClipboard({ text }).source.includes('x\\newline{}y'));
  }
  const blank = formattedClipboard({ text: '> ```\n> x\n>\n> y\n> ```' });
  assert.ok(blank.source.includes('x\\newline{}\\newline{}y'));
});

test('keeps escaped pipes in Markdown table link targets and reference labels', () => {
  const pair = '\\'.repeat(2);
  const key = 'a' + pair + '|b';
  const markdown = [
    '| Sample | Target |',
    '| --- | --- |',
    '| inline | [go](https://example.org/' + key + ') |',
    '| auto | <https://example.org/' + key + '> |',
    '| ref | [go][' + key + '] |',
    '| blocked | [bad](javascript:' + key + ') |',
    '', '[a\\|b]: https://example.org/page',
    '', 'Outside `' + key + '`.',
  ].join('\n');
  const value = formattedClipboard({ markdown });
  assert.ok(value.source.includes('inline & \\href{https://example.org/a\\%7Cb}{go}'));
  assert.ok(value.source.includes('auto & \\href{https://example.org/a\\%5C\\%7Cb}{https://example.org/a\\textbackslash{}\\textbar{}b}'));
  assert.ok(value.source.includes('ref & \\href{https://example.org/page}{go}'));
  assert.ok(value.source.includes('blocked & bad'));
  assert.ok(value.source.includes('Outside \\texttt{a\\textbackslash{}\\textbackslash{}\\textbar{}b}.'));
  assert.deepEqual(value.omitted, ['links']);
});

test('keeps a pipe in one Markdown column after an even run of backslashes', () => {
  const pair = '\\'.repeat(2);
  const text = 'a' + pair + '|b';
  const code = '`' + text + '`';
  const markdown = ['| ' + code + ' | Note |', '| --- | --- |', '| plain | ' + text + ' |', '',
    'Outside ' + code + '.', '', '[see][ref]', '', '[ref]: https://example.org'].join('\n');
  const value = formattedClipboard({ markdown });
  assert.equal(value.lead, 'a\\|b');
  assert.ok(value.source.includes('\\texttt{a\\textbackslash{}\\textbar{}b} & Note'));
  assert.ok(value.source.includes('plain & a\\textbar{}b'));
  assert.ok(value.source.includes('Outside \\texttt{a\\textbackslash{}\\textbackslash{}\\textbar{}b}'));
  assert.ok(value.source.includes('\\href{https://example.org/}{see}'));
});

test('recognizes single-column Markdown tables without changing headings or code', () => {
  for (const header of ['Sample', '| Sample |', 'Sample |', '| Sample']) {
    for (const rule of ['| --- |', '--- |', '| ---', ':---:']) {
      const { source } = formattedClipboard({ markdown: [header, rule, 'Value'].join('\n') });
      assert.ok(source.includes('\\begin{tabular}'), header + ' / ' + rule);
      assert.ok(source.includes('Sample') && source.includes('Value'));
    }
  }
  const code = formattedClipboard({ markdown: '`a\\|b`\n| --- |\n**Value**' });
  assert.ok(code.source.includes('\\texttt{a\\textbar{}b}'));
  assert.ok(code.source.includes('\\textbf{Value}'));
  for (const markdown of ['Sample\n---\nValue', '```\nSample\n| --- |\nValue\n```',
    'Sample\n|---|---|\nValue', 'Sample | Notes\n| --- |\nValue']) {
    const { source } = formattedClipboard({ markdown });
    assert.ok(!source.includes('\\begin{tabular}'), markdown);
  }
});

test('removes only GFM table pipe escapes from inline code during Markdown paste', () => {
  const markdown = [
    '| `A\\|B` | Sample |',
    '| --- | --- |',
    '| ok | `a\\|b` |',
    '| plain | a\\|b |',
    '| bold | **`a\\|b\\|c`** |',
    '| link | [`c\\path\\|d`](https://example.org/) |',
    '| literal | `a\\*b` |',
    '| math | $a\\|b$ |',
    '', 'Outside `a\\|b`.', '', '```', 'a\\|b', '```',
  ].join('\r\n');
  for (const value of [formattedClipboard({ markdown }), formattedClipboard({ text: markdown }),
    formattedClipboard({ text: markdown }, { mode: 'markdown' })]) {
    assert.equal(value.format, 'markdown');
    assert.equal(value.lead, 'A|B');
    assert.ok(value.source.includes('\\texttt{A\\textbar{}B} & Sample'));
    assert.ok(value.source.includes('ok & \\texttt{a\\textbar{}b}'));
    assert.ok(value.source.includes('plain & a\\textbar{}b'));
    assert.ok(value.source.includes('bold & \\textbf{\\texttt{a\\textbar{}b\\textbar{}c}}'));
    assert.ok(value.source.includes('link & \\href{https://example.org/}{\\texttt{c\\textbackslash{}path\\textbar{}d}}'));
    assert.ok(value.source.includes('literal & \\texttt{a\\textbackslash{}*b}'));
    assert.ok(value.source.includes('math & \\(a\\|b\\)'));
    assert.ok(value.source.includes('Outside \\texttt{a\\textbackslash{}\\textbar{}b}.'));
    assert.ok(value.source.includes('\\ttfamily\na\\textbackslash{}\\textbar{}b\n'));
  }
});

test('keeps ordinary TeX, clipboard tables and plain-text interpretation available', () => {
  assert.equal(formattedClipboard({ text: '\\section{Original}\n**literal code**' }), null);
  assert.equal(formattedClipboard({ text: '\\(x+y\\)' }), null);
  assert.equal(formattedClipboard({ text: 'Recorded prices at $20 and $30.' }), null);
  assert.equal(formattedClipboard({ text: 'Item\tValue\n- Sample\t13%' }), null);
  assert.equal(formattedClipboard({ text: '![](https://clipboard.invalid/image.png)' }), null);
  const list = formattedClipboard({ text: '3. Check it.\n4. Record it.' });
  assert.ok(list.source.includes('\\setcounter{enumi}{2}'));
  const plain = formattedClipboard({ text: '## Notes\n\n**13%** was retained.' }, { mode: 'plain' });
  assert.deepEqual([plain.format, plain.source], ['plain', '\\#\\# Notes\n\n**13\\%** was retained.']);
  const mime = formattedClipboard({ text: 'alternate', markdown: '[a](javascript:noop) &constructor; and &#945;.' });
  assert.equal(mime.source, 'a \\&constructor; and α.');
  assert.deepEqual(mime.omitted, ['links']);
});

test('prints literal comparison and delimiter glyphs and reopens earlier generated tables', () => {
  const text = 'north | south < 10 > 7';
  const source = literalReplacement({ kind: 'paragraph' }, text);
  assert.equal(source, 'north \\textbar{} south \\textless{} 10 \\textgreater{} 7');
  assert.deepEqual(literalTextRange(source, text, 6, 7), { from: 6, to: 16 });
  const table = tableSource([['Site', 'Reading'], [text, '13%']], 'Guide < 10', '', true);
  const legacy = table.replaceAll('\\textbar{}', '|').replaceAll('\\textless{}', '<').replaceAll('\\textgreater{}', '>');
  for (const state of [table, legacy]) {
    assert.deepEqual(generatedTable({ 'main.tex': state }, { path: 'main.tex', line: 8 }).rows, [['Site', 'Reading'], [text, '13%']]);
  }
  const figure = figureSource('figure.png', text, 'fig:comparison', .5);
  const previous = figure.replaceAll('\\textbar{}', '|').replaceAll('\\textless{}', '<').replaceAll('\\textgreater{}', '>');
  for (const state of [figure, previous]) {
    const project = { main: 'main.tex', files: {
      'main.tex': '\\begin{document}\n' + state + '\n\\end{document}',
      'figure.png': new Uint8Array([1]),
    } };
    assert.equal(generatedFigure(project, { path: 'main.tex', line: 4 }).caption, text);
  }
});


test('imports Word sections only into unique body inputs and reuses the template chapter level', () => {
  const chapter = 'chapters/results.tex';
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': [
      '\\documentclass{book}', '\\input{preamble}', '\\includeonly{chapters/results}', '\\begin{document}',
      '\\include{chapters/results}', '\\include{chapters/hidden}', '\\input{chapters/repeated}', '\\input{chapters/repeated}',
      '\\end{document}',
    ].join('\n'),
    'preamble.tex': '\\newcommand{\\example}{Value}\n',
    [chapter]: '\\chapter{Results}\nTemplate evidence.\n\\endinput\n',
    'chapters/hidden.tex': '\\chapter{Hidden}\n',
    'chapters/repeated.tex': '\\chapter{Repeated}\n',
  } };
  const locations = wordDestinations(project);
  assert.deepEqual(locations.map(({ path }) => path), ['main.tex', chapter]);
  const wordRows = [
    { t: 'Header', c: [1, ['results', [], []], [{ t: 'Str', c: 'Results' }]] },
    { t: 'Header', c: [2, ['arrival', [], []], [{ t: 'Str', c: 'Arrival' }]] },
    { t: 'Para', c: [{ t: 'Str', c: '0031 < 0032' }] },
  ];
  const sections = wordSections(wordRows);
  const plan = wordManuscriptPlan(project, locations[1], sections, { media: {} }, false, sections, wordReview(wordRows));
  assert.equal(plan.reusedHeading, 'Results');
  assert.match(plan.draft.files[chapter], /\\chapter\{Results\}\nTemplate evidence\.[^]*\\section\{Arrival\}\\label\{word:arrival\}/);
  assert.match(plan.draft.files[chapter], /0031 \\textless\{\} 0032[^]*\\endinput/);
  assert.equal(plan.draft.files['preamble.tex'], project.files['preamble.tex']);
});

test('repeats only the leading Word rows with a current true table header flag', () => {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="urn:other">
    <w:body><w:tbl>
      <w:tr><w:trPr><w:tblHeader/></w:trPr></w:tr>
      <w:tr><w:trPr><w:tblHeader w:val="1"/></w:trPr></w:tr>
      <w:tr><w:trPr><m:tblHeader/><w:tblHeader w:val="off"/>
        <w:trPrChange><w:trPr><w:tblHeader w:val="on"/></w:trPr></w:trPrChange>
      </w:trPr></w:tr>
      <w:tr><w:trPr><w:tblHeader w:val="true"/></w:trPr></w:tr>
    </w:tbl></w:body></w:document>`;
  const headers = readWordTableMetadata(xml);
  assert.deepEqual(headers, [{ rows: 4, repeat: 2, widths: null }]);
  const unstable = readWordTableMetadata(xml.replace('<w:tblHeader w:val="off"/>', '<w:del/><w:tblHeader w:val="off"/>'));
  assert.equal(unstable, null);
  const attr = ['', [], []];
  const align = { t: 'AlignDefault' };
  const row = (text) => [attr, [[attr, align, 1, 1, [{ t: 'Plain', c: [{ t: 'Str', c: text }] }]]]];
  const table = { t: 'Table', c: [attr, [null, []], [[align, { t: 'ColWidthDefault' }]],
    [attr, ['HeadingA', 'HeadingB', 'EntryA', 'EntryB'].map(row)], [], [attr, []]] };
  const blocks = [table];
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nTemplate.\n\\end{document}\n',
  } };
  const sections = wordSections(blocks);
  const destination = wordDestinations(project)[0];
  const plan = () => wordManuscriptPlan(project, destination, sections, { media: {} }, false, sections, wordReview(blocks), { paginate: true });
  applyWordTableMetadata(blocks, headers);
  const restored = plan();
  assert.deepEqual(restored.tables[0].anchors, ['EntryA', 'EntryB']);
  const [first, after] = restored.content.source.split('\\endhead');
  assert.equal(first.match(/Heading[AB]/g).length, 4);
  assert.doesNotMatch(first, /Entry[AB]/);
  assert.match(after, /EntryA[^]*EntryB/);
  applyWordTableMetadata(blocks, unstable);
  const uncertain = plan();
  assert.deepEqual(uncertain.content.omitted, ['table-headers']);
  assert.doesNotMatch(uncertain.content.source.split('\\endhead')[0], /(?:Heading|Entry)[AB]/);
  assert.deepEqual(uncertain.tables[0].anchors, ['HeadingA', 'HeadingB', 'EntryA', 'EntryB']);
});

test('keeps unchanged fixed Word grid widths and fits flexible Latin and CJK cells', () => {
  const xml = `<w:document xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main"><w:body><w:tbl>
    <w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="72pt"/><w:gridCol w:w="3in"/></w:tblGrid>
    <w:tr><w:trPr><w:tblHeader/></w:trPr></w:tr>
    <w:tr><w:trPr><w:tblHeader w:val="false"/></w:trPr></w:tr>
  </w:tbl></w:body></w:document>`;
  const [fixed] = readWordTableMetadata(xml);
  assert.deepEqual(fixed, { rows: 2, repeat: 1, widths: [1440, 1440, 4320] });
  for (const variant of [xml.replace('type="fixed"', 'type="autofit"'),
    xml.replace('</w:tblGrid>', '<w:tblGridChange><w:tblGrid/></w:tblGridChange></w:tblGrid>'),
    xml.replace('72pt', '0')]) {
    assert.deepEqual(readWordTableMetadata(variant), [{ rows: 2, repeat: 1, widths: null }]);
  }
  const contents = [
    ['Station-01', 'Station-02', 'Station-03'], ['Verified', 'Verified', 'Verified'],
    ['Collected during the second survey after the calibration run was complete.',
      '本次乡镇调查的校准记录与原始数据一起归档。', '本次河道站点调查的校准记录与原始数据一起归档。'],
  ].map((column) => column.map((text) => ({ text, scale: 1 })));
  assert.deepEqual(wordColumnLayout(contents, fixed.widths, 'automatic'), { sizes: [0.2, 0.2, 0.6], kind: 'word' });
  const fitted = wordColumnLayout(contents, fixed.widths, 'contents');
  assert.equal(fitted.kind, 'contents');
  assert.ok(fitted.sizes[2] > 0.57);
  assert.ok(fitted.sizes[0] > 0.12);
  assert.equal(Math.round(fitted.sizes.reduce((sum, share) => sum + share, 0) * 1000), 1000);
  assert.deepEqual(wordColumnLayout(contents, null, 'equal'), { sizes: null, kind: 'equal' });
});

test('anchors the largest Word table overflow to its logical cell and checks the actual page', async () => {
  const path = 'results.tex';
  const value = '990000123456789012345';
  const rows = [['Station', 'Reading'], ['Station-21', 'Control'], ['Station-22', value]];
  const source = longtableFromCells(rows, 2, { repeat: 1 });
  const reviewRows = wordTableReviewRows(source, rows.map((row) => row.map((text, column) => ({ text, column }))));
  assert.equal(reviewRows[0].lines.length, 2);
  const table = { line: 12, last: 11 + source.split('\n').length, reviewRows, width: 'word' };
  const plan = { path, current: { files: { 'main.tex': 'Template text' } }, tables: [table], columnWidths: 'automatic' };
  const line = 11 + reviewRows[2].lines[0].first;
  const issue = (path, line, points, boxText) => ({ path, line, message: `Overfull \\hbox (${points}pt too wide)`, boxText });
  const result = wordWidthIssue(plan, [issue(path, 11 + reviewRows[0].lines[0].first, 7, 'Reading'),
    issue('older.tex', line, 500, value), issue(path, line, 64.9, value)]);
  assert.deepEqual(result.anchor, { table: 0, row: 2, column: 1 });
  const band = (page) => ({ kind: 'x', page, left: 135, right: 235, top: 130, bottom: 149 });
  const map = { lines: new Map([[path, new Map([[line, [band(2), band(3)]]])]]) };
  const viewport = { width: 612, height: 792, viewBox: [0, 0, 612, 792] };
  const reader = { info: Promise.resolve({ total: 3 }), page: async (number) => ({ getViewport: () => viewport,
    getTextContent: async () => ({ styles: {}, items: [
      { str: value, transform: [10, 0, 0, 10, 140, number === 3 ? 650 : 420], width: 104 },
    ] }) }) };
  const signal = new AbortController().signal;
  const found = await locateWordTableReview(plan, { map }, result.anchor, reader, signal);
  assert.equal(found.matchedColumn, 1);
  assert.equal(found.target.pages[0].page, 3);
  assert.equal(found.target.pages[0].marks[0].left, 140);
  const repeatedRows = [...reviewRows, { cells: [{ text: value }, { text: 'Station-22' }] }];
  const repeated = await locateWordTableReview({ ...plan, tables: [{ ...table, reviewRows: repeatedRows }] }, { map }, result.anchor, reader, signal);
  assert.equal(repeated.target, undefined);
});


test('only a build of the exact isolated proposal draft can supply a compilation outcome', () => {
  const draft = { engine: 'pdflatex', main: 'paper.tex', files: { 'paper.tex': 'Test.\n\\UnknownProposalCommand\n' } };
  const projectError = { severity: 'error', message: 'Undefined control sequence.', path: 'paper.tex', line: 2, hint: 'command' };
  const nativeFailure = { success: false, exitCode: 1, log: './paper.tex:2: Undefined control sequence.' };
  assert.equal(sourceErrorAnchor(draft, nativeFailure, [projectError]), projectError);
  const authorFailure = { project: draft, result: null, issues: [projectError], reportableSourceFailure: true };
  assert.equal(isolatedProposalCompileOutcome(authorFailure, draft), 'failed');
  assert.equal(isolatedProposalCompileOutcome({ ...authorFailure, project: { ...draft } }, draft), null);

  const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
  assert.equal(isolatedProposalCompileOutcome({ project: draft, result: { pdf, project: draft } }, draft), 'compiled');
  assert.equal(isolatedProposalCompileOutcome({ project: draft, result: { pdf, project: { ...draft } } }, draft), null);
  assert.equal(isolatedProposalCompileOutcome({ project: draft, result: { pdf: new Blob(), project: draft } }, draft), null);
  assert.equal(isolatedProposalCompileOutcome(undefined, draft), null);
  assert.equal(isolatedProposalCompileOutcome({ ...authorFailure, runtimeDownload: { retryAt: 1 } }, draft), null);
  assert.equal(isolatedProposalCompileOutcome({ project: draft, result: null, issues: [{ severity: 'error', runtime: true }] }, draft), null);

  for (const unusable of [{ ...nativeFailure, exitCode: 0 }, { ...nativeFailure, exitCode: undefined },
    { ...nativeFailure, log: '' }, { ...nativeFailure, bibliographyLog: 'Biber failure' },
    { ...nativeFailure, companionIssues: [projectError] }]) {
    assert.equal(sourceErrorAnchor(draft, unusable, [projectError]), null);
  }
  for (const fixture of [{ runtime: true }, { index: {} }, { packageRepair: true }, { hint: 'shell' },
    { hint: 'package' }, { hint: 'font' }, { path: 'another.tex' }]) {
    assert.equal(sourceErrorAnchor(draft, nativeFailure, [{ ...projectError, ...fixture }]), null);
  }
});

test('publisher archives retain legacy notices and require explicit Western BibTeX decoding', async () => {
  const legacyNotice = Uint8Array.from([67, 97, 102, 233, 13, 10]);
  const legacyBib = Buffer.from('@string{publisher = "Éditions"}\r\n', 'latin1');
  const modernBib = '@string{city = "東京"}\n';
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  await writer.add('paper/main.tex', new TextReader('\\documentclass{article}\\begin{document}Text\\end{document}'));
  await writer.add('paper/changelog.txt', new BlobReader(new Blob([legacyNotice])));
  await writer.add('paper/publishers.bib', new BlobReader(new Blob([legacyBib])));
  await writer.add('paper/cities.bib', new TextReader(modernBib));
  const zip = new File([await writer.close()], 'publisher.zip');
  await assert.rejects(openProjectArchive(zip), {
    code: 'project-bibtex-encoding', message: 'Save this text file as UTF-8 before importing: publishers.bib',
  });
  const project = await openProjectArchive(zip, { bibtexEncoding: 'windows-1252' });
  assert.equal(project.main, 'main.tex');
  assert.deepEqual(project.files['changelog.txt'], legacyNotice);
  assert.equal(project.files['publishers.bib'], '@string{publisher = "Éditions"}\n');
  assert.equal(project.files['cities.bib'], modernBib);
  const reopened = await openProjectArchive(new File([await exportProject(project)], 'saved.zip'));
  assert.deepEqual(reopened.files['changelog.txt'], legacyNotice);
  assert.equal(reopened.files['publishers.bib'], project.files['publishers.bib']);

  const files = [
    folderFile('paper/main.tex', project.files['main.tex']),
    folderFile('paper/changelog.txt', legacyNotice),
    folderFile('paper/publishers.bib', legacyBib),
    folderFile('paper/cities.bib', modernBib),
  ];
  await assert.rejects(openProjectFolder({ files }), { code: 'project-bibtex-encoding' });
  const unpacked = await openProjectFolder({ files }, undefined, { bibtexEncoding: 'windows-1252' });
  assert.deepEqual(unpacked.files, project.files);
});

test('imported compiler uses the proven split preamble and respects the main source directive', () => {
  const path = 'submission/manuscript.tex';
  const complete = String.raw`\input{../styles/preamble}
\title{Prepared manuscript}
\begin{document}
Text.
\end{document}
`;
  const files = {
    [path]: complete,
    'styles/preamble.tex': String.raw`\documentclass{article}\usepackage{fontspec}`,
  };
  assert.equal(importedMainChoice(files).main, path);
  assert.equal(importedProjectEngine(files, path), 'xelatex');
  assert.equal(importedProjectEngine({ ...files, [path]: '% !TeX program = LuaLaTeX\n' + complete }, path), 'lualatex');
  assert.equal(importedProjectEngine({
    ...files,
    [path]: complete.replace('{../styles/preamble}', '{../styles/missing}'),
  }, path), 'pdflatex');
});

test('CSL numeric issue zero wins over a secondary number just like string zero', () => {
  for (const [issue, number, expected] of [
    [0, undefined, '0'], [0, 42, '0'], ['0', 42, '0'], [7, 42, '7'],
    ['', 42, '42'], ['  ', 42, '42'], [undefined, 0, '0'], [null, 42, '42'],
  ]) {
    const source = { id: 'coast', title: 'Coastal Letters', type: 'article-journal', issue, number };
    const [record] = parseBibliographyInput('references.json', new TextEncoder().encode(JSON.stringify(source))).entries;
    assert.ok(record.suffix.includes(`number = {${expected}}`), JSON.stringify(source));
  }
});

for (const breaks of [['\r'], ['\r', '\n', '\r\n'], ['\r\n'], ['\n']]) {
  const join = lines => lines.map((line, index) => line + breaks[index % breaks.length]).join('');
  const path = 'main.tex';

  test('keeps physical heading and abstract positions for ' + JSON.stringify(breaks), () => {
    const source = join(['% note', '\\documentclass{report}', '\\includeonly{intro}', '\\begin{document}',
      '\\begin{abstract}', 'Summary', '\\end{abstract}', '\\section{One}', 'Paragraph',
      '% note for Two', '\\section{Two}', '\\end{document}']);
    const project = { main: path, files: { [path]: source } };
    assert.equal(documentStructure(project).mainClass, 'report');
    assert.equal(fullDocumentPlan(project).line, 3);
    assert.deepEqual(outline(source, { positions: true }).map(({ line, column }) => [line, column]), [[8, 1], [11, 1]]);
    assert.deepEqual(structureInsertion(project, null, { kind: 'abstract' }).existing, { path, line: 5 });
    const from = source.indexOf('One');
    const context = headingInsertionContext(project, { path, kind: 'heading', from, to: from + 3 });
    assert.equal(context.target.at, source.indexOf('% note for Two'));
    assert.equal(context.target.line, 10);
    for (const origin of [undefined, context]) {
      const plan = structureInsertion(project, { path, line: 8 },
        { kind: 'heading', title: 'Test', level: 'section', context: origin });
      const patch = plan.changes[path][0];
      assert.equal(patch.from, source.indexOf(origin ? '% note for Two' : '\\section{Two}'));
      const result = source.slice(0, patch.from) + patch.insert + source.slice(patch.to);
      assert.equal(plan.line, result.slice(0, result.indexOf('\\section{Test}')).split(/\r\n?|\n/u).length);
    }
  });

  test('places PDF blocks and new abstracts at physical boundaries for ' + JSON.stringify(breaks), () => {
    const source = join(['\\documentclass{article}', '\\begin{document}', '\\maketitle', 'A measurement.',
      'Another paragraph.', '% note', '\\begin{quote}', 'Inside a quotation', '\\end{quote}', '\\end{document}']);
    const project = { main: path, files: { [path]: source } };
    const target = (line, text) => ({ kind: 'paragraph', path, line, from: source.indexOf(text), to: source.indexOf(text) + text.length });
    const location = printedInsertionLocation(project, target(4, 'A measurement.'));
    assert.deepEqual(location, { path, line: 5, before: true });
    assert.equal(assetInsertion(project, location, 'Block').changes[path][0].from, source.indexOf('Another'));
    assert.equal(printedInsertionLocation(project, target(8, 'Inside a quotation')), null);
    const abstract = structureInsertion(project, null, { kind: 'abstract' });
    const patch = abstract.changes[path][0];
    assert.equal(patch.from, source.indexOf('A measurement.'));
    const result = source.slice(0, patch.from) + patch.insert + source.slice(patch.to);
    assert.equal(result.split(/\r\n?|\n/u)[abstract.line - 2], '\\begin{abstract}');
  });
}
