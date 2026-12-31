import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createTextLayout } from '@embedpdf/engine-core';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { bookmarkMove, bookmarkTree, bookmarkView, readBookmarks, selectSourceBookmarks, sourceBookmarks, visibleBookmarks } from '../src/pdf/bookmarks.js';
import { pageRangeFromCells, pageSelection } from '../src/pdf/delivery.js';
import { cleanPdfPrivacy, inspectPrivacy, pdfFileIndicators } from '../src/pdf/privacy.js';
import { pdfCopyName, pdfPickerName } from '../src/pdf/pdf-file-name.js';
import { withCleanFilename } from '../src/shared/io.js';
import { loadRewritablePdf } from '../src/pdf/rewritable-pdf.js';
import { appendReviewedTextLayer, englishOcrTextLayer, layerTransform } from '../src/pdf/searchable-layer.js';
import { completeSearchableGrids, improvesSearchableGrid } from '../src/pdf/searchable-grid-ocr.js';
import { changedOcrRegions, checkedOcrCorrection, englishOcrCommaWords, ocrReviewWords, reviewedRegionText } from '../src/pdf/ocr-review.js';
import { detectableScanAreas, readSelectableText, scanRegionLimit, selectableTextMask } from '../src/pdf/searchable-regions.js';
import { renderedImageAreas } from '../src/pdf/viewport.js';
import { balanceImage, paperBounds } from '../src/pdf/edit/image-math.js';
import { classifyFormMarks, formLabel, markParts } from '../src/pdf/edit/form-detection.js';
import { formMarks } from '../src/pdf/edit/form-geometry.js';
import { multilineAppearanceSize } from '../src/pdf/form-text-fit.js';
import { finishRedaction } from '../src/pdf/edit/redaction-file.js';
import { signatureStroke } from '../src/pdf/edit/signature-ink.js';
import { stampPng } from '../src/pdf/edit/stamp-png.js';
import { editStructure, watermarkEdits } from '../src/pdf/edit/structure.js';
import { commonAppearanceValue, formAppearancePlan } from '../src/pdf/edit/form-appearance.js';
import { convertFormDate, dateRuleForField, localCalendarDate, formDatePattern, formDatePicker, formDatePickerDraft, formDatePickerValue, formDateRule,
  nativeDateRules, validFormDate } from '../src/pdf/form-date.js';
import { editFormNumber, formNumberAppearance, formNumberRule } from '../src/pdf/edit/form-number.js';
import { formNumberDraft, planFormNumberFormat } from '../src/pdf/edit/form-number-design.js';
import { formDatePlacement, planFormDateFormat } from '../src/pdf/edit/form-date-design.js';
import { calculateFormDecimal } from '../src/pdf/edit/form-decimal.js';
import { calculateFormDrafts, calculateFormValues, formCalculationRule, formCalculations } from '../src/pdf/edit/form-calculations.js';
import { formCalculationDraft, moveFormCalculation, planFormCalculation } from '../src/pdf/edit/form-calculation-design.js';
import { formChoiceDraft, formChoicePlan } from '../src/pdf/edit/form-choices.js';
import { formResetReview, formResetScope } from '../src/pdf/edit/form-reset.js';
import { textAnchor, textSpan } from '../src/pdf/edit/review.js';
import { formTextDraft, formTextPlan, reviewFormText } from '../src/pdf/edit/form-text.js';
import { fieldKey, filledScreenOnlyFieldCount, formTabStops, formValueDraft, radioFieldOptions, radioWidgetChecked,
  screenOnlyFormFields } from '../src/pdf/edit/form-values.js';
import { editablePdf, privacyPdf, redactionPrivacyPdf } from './pdf-fixture.mjs';

test('uses collapsed ink cells for text selection without claiming whitespace or ambiguous overlaps', () => {
  const glyph = (x) => ({
    loose: { x, y: 0, width: 20, height: 20 }, tight: { x, y: 15, width: 20, height: .02 },
  });
  const point = { x: 28, y: 10 };
  const first = glyph(0);
  const second = glyph(20);
  const run = { start: 0, rect: { x: 0, y: 0, width: 40, height: 20 }, glyphs: [first, second] };
  const layout = createTextLayout({ runs: [run] });
  assert.equal(textAnchor(layout, point), 1);
  assert.equal(textSpan(layout, 0, point, false).count, 2);
  assert.equal(textAnchor(layout, { x: 28, y: 27 }), null);
  const candidate = (glyphs) => textAnchor({ ...layout, charAt: () => 0, runs: [{ ...run, glyphs }] }, point);
  assert.equal(candidate([first, { ...second, space: true }]), null);
  assert.equal(candidate([first, { ...second, empty: true }]), null);
  assert.equal(candidate([first, second, glyph(21)]), null);
  assert.equal(candidate([first, { ...second, tight: second.loose }]), null);
});

test('uses the exact selected PDF radio widget when exports and on-states match', () => {
  const ref = (objectNumber) => ({ kind: 'objectNumber', objectNumber });
  const first = { ref: ref(7), objectNumber: 7, exportValue: 'Send', onState: '0', checked: true };
  const second = { ...first, ref: ref(9), objectNumber: 9, checked: false };
  const field = { kind: 'radio', ref: ref(6), value: 'Send', widgets: [first, second] };
  const order = field.widgets.map((widget) => ({
    key: widget.objectNumber, page: { objectNumber: 5 }, widget: { ...widget, fieldInfo: field },
  }));
  const pending = formValueDraft(field, 'Send', { value: 'Send', widgetObjectNumber: 9 });

  assert.deepEqual(radioFieldOptions(field), [first, second]);
  assert.equal(radioWidgetChecked(field, first), true);
  assert.equal(radioWidgetChecked(field, first, pending), false);
  assert.equal(radioWidgetChecked(field, second, pending), true);
  assert.deepEqual(formTabStops(order, () => 'Send'), [order[0]]);
  assert.deepEqual(formTabStops(order, () => 'Send', () => pending), [order[1]]);
  const inUnison = { ...field, radiosInUnison: true };
  assert.deepEqual(radioFieldOptions(inUnison), [first]);
  assert.equal(radioWidgetChecked(inUnison, first, pending), true);
});

test('counts current answers only when every known placement is set to screen-only', () => {
  const ref = (objectNumber) => ({ kind: 'objectNumber', objectNumber });
  const pages = [20, 21].map((number) => ({ ref: ref(number), boxes: { crop: { x: 0, y: 0, width: 100, height: 100 } } }));
  const widget = (objectNumber, field, print, page = 20, noView = false, x = 0) => ({
    ref: ref(objectNumber), field: ref(field), page: ref(page), print, noView, rect: { x, y: 0, width: 50, height: 20 },
  });
  const placements = [
    widget(10, 1, false, 20, false, -10), widget(11, 1, false, 21, false, 110),
    widget(12, 2, false), widget(13, 2, true, 21, true), widget(14, 3, false, 20, true),
    widget(15, 4, undefined), widget(16, 5, false), widget(17, 6, false, 21, false, 110),
  ];
  const field = (objectNumber, value, widgets) => ({
    ref: ref(objectNumber), kind: 'text', value, maxLength: 5, widgets,
  });
  const copies = field(1, 'saved', placements.slice(0, 2));
  const mixed = field(2, 'mixed', placements.slice(2, 4));
  const hidden = field(3, 'known', placements.slice(4, 5));
  const unknown = field(4, 'maybe', placements.slice(5, 6));
  const partial = field(5, 'loose', [placements[6], widget(18, 5, false)]);
  const clipped = field(6, 'crop', placements.slice(7));
  const fields = [copies, mixed, hidden, unknown, partial, clipped];
  const snapshot = { formKind: 'acroform', widgets: placements, fields };
  const candidates = screenOnlyFormFields(snapshot, pages);
  const preview = { entries: [], review: [] };
  const drafts = (value) => new Map([[fieldKey(copies), formValueDraft(copies, value)]]);

  assert.deepEqual(candidates.map(({ field }) => field.ref.objectNumber), [1]);
  assert.deepEqual(screenOnlyFormFields({ ...snapshot, formKind: 'xfa-full' }, pages), []);
  assert.equal(filledScreenOnlyFieldCount(snapshot, candidates, new Map(), preview), 1);
  assert.equal(filledScreenOnlyFieldCount(snapshot, candidates, drafts('  '), preview), 0);
  assert.equal(filledScreenOnlyFieldCount(snapshot, candidates, drafts('0'), preview), 1);
  assert.equal(filledScreenOnlyFieldCount(snapshot, candidates, drafts('longer'), preview), 0);
  const empty = { ...copies, value: '' };
  const blank = { ...snapshot, fields: [empty, ...fields.slice(1)] };
  assert.equal(filledScreenOnlyFieldCount(blank, screenOnlyFormFields(blank, pages), new Map(),
    { ...preview, entries: [formValueDraft(empty, '3')] }), 1);
});

test('applies sparse appearance patches to linked widget placements', () => {
  const first = { interiorColor: '#ffffff', strokeWidth: .8000000119, textAlign: 'left', borderStyle: 'solid' };
  const second = { ...first, interiorColor: null, textAlign: 'center', dashArray: [4, 2] };
  assert.equal(commonAppearanceValue([first, second], 'textAlign'), undefined);
  assert.deepEqual(formAppearancePlan([first, second], { interiorColor: null, strokeWidth: '０.８', borderStyle: 'dashed' }).changes,
    [{ widget: first, patch: { interiorColor: null, borderStyle: 'dashed', dashArray: [3, 2] } },
      { widget: second, patch: { borderStyle: 'dashed' } }]);
  assert.deepEqual(formAppearancePlan([first], { fontSize: '' }), { issue: 'fontSize', changes: [] });
  assert.deepEqual(formAppearancePlan([first], { strokeWidth: '-1' }), { issue: 'strokeWidth', changes: [] });
  assert.deepEqual(formAppearancePlan([first], { fontSize: 0 }).changes[0].patch, { fontSize: 0 });
});

test('updates native PDF calculations in dependency order with the observed six-place rounding', () => {
  function field(name, objectNumber, value, script, extra = {}) {
    return { name, ref: { kind: 'objectNumber', objectNumber }, kind: 'text', value, widgets: [], ...extra,
      actions: script ? { calculate: { root: { type: 'javascript', script, next: [] } } } : undefined };
  }
  const amount = field('Line.Amount', 1, '0.123456789');
  const units = field('Units', 2, '10');
  const charge = field('Fees.Delivery', 3, '2.5');
  const service = field('Fees.Service', 4, '.25');
  const subtotal = field('Subtotal', 5, '1.234568', 'AFSimple_Calculate("PRD", new Array("Line.Amount", "Units"));');
  const total = field('Total', 6, '3.984568', 'AFSimple_Calculate(\'SUM\', ["Subtotal", "Fees"]);');
  const custom = field('Custom', 7, '0', 'AFSimple_Calculate("SUM", ["Units"]); event.value = 9;');
  const snapshot = { fields: [total, amount, charge, service, units, subtotal, custom], calculationOrder: [null, total.ref, subtotal.ref] };
  const plan = formCalculations(snapshot);
  assert.equal(plan.unsupported, 1);
  const native = calculateFormValues(plan, [formValueDraft(units, '12')]);
  assert.deepEqual(native.entries.map((row) => [row.ref.objectNumber, row.display]), [[5, '1.481481'], [6, '4.231481']]);
  assert.deepEqual(calculateFormValues(plan, [formValueDraft(charge, '5')]).entries.map((row) => row.display), ['6.484568']);
  const limited = calculateFormValues(formCalculations(snapshot, new Set([5])), [formValueDraft(units, '12')]);
  assert.equal(limited.review.find(({ field }) => field === total).issue, 'calculation-locked');
  const invalidDrafts = new Map([[fieldKey(units), formValueDraft(units, '7\n8')]]);
  assert(calculateFormDrafts(plan, invalidDrafts).review.every(({ issue }) => issue === 'calculation-input'));
  assert.equal(formCalculationRule(field('quote', 11, '', String.raw`AFSimple_Calculate('MAX', ['L\'été', "\u8ba1\u6570"]);`)).sources[0], "L'été");
  assert.deepEqual(formCalculationRule(field('old format', 12, '', 'AFSimple_Calculate("AVG", "Line.Amount, Units");')).sources, ['Line.Amount', 'Units']);
  const cyclicTotal = field('Total', 6, '0', 'AFSimple_Calculate("SUM", new Array("Subtotal", "Units"));');
  const cyclicSubtotal = field('Subtotal', 5, '0', 'AFSimple_Calculate("SUM", ["Total"]);');
  const cyclic = calculateFormValues(formCalculations({ fields: [units, cyclicTotal, cyclicSubtotal] }), [formValueDraft(units, '12')]);
  assert.equal(cyclic.entries.length, 0);
  assert.deepEqual(cyclic.review.map(({ issue }) => issue), ['calculation-cycle', 'calculation-cycle']);
  const missing = field('Missing', 8, '0', 'AFSimple_Calculate("SUM", ["Units", "Unknown"]);');
  assert.equal(calculateFormValues(formCalculations({ fields: [units, missing] }), [formValueDraft(units, '2')]).review[0].issue,
    'calculation-reference');
  assert.equal(calculateFormDecimal('SUM', ['0.1', '0.2', '-0.3']), '0');
  assert.equal(calculateFormDecimal('SUM', ['9007199254740993', '0.000001']), '9007199254740993.000001');
  assert.equal(calculateFormDecimal('AVG', ['0', '0', '2']), '0.666667');
  assert.equal(calculateFormDecimal('MIN', ['-2.0000015', '-2.0000016', '2']), '-2.000002');
  assert.equal(calculateFormDecimal('MAX', ['-1.0000005', '-2', '-3']), '-1');
});

test('plans native formula updates and dependency-safe ordering while retaining opaque order slots', () => {
  const field = (name, objectNumber, value, calculate) => ({
    name, ref: { kind: 'objectNumber', objectNumber }, value, kind: 'text', widgets: [], readOnly: Boolean(calculate),
    actions: calculate && { calculate: { root: { type: 'javascript', script: calculate } } },
  });
  const raw = field('Amounts.Line "A"', 1, '5.25');
  const count = field('Units', 2, '3');
  const net = field('Net', 3, '10.5');
  const gross = field('Gross', 4, '15.75', 'AFSimple_Calculate("SUM", new Array("Net", "Amounts"));');
  const opaque = field('External', 5, '1', 'event.value = 1;');
  const peak = field('Peak', 6, '5.25', 'AFSimple_Calculate("MAX", new Array("Units", "Amounts.Line \\"A\\""));');
  const snapshot = { fields: [raw, count, net, gross, opaque, peak], calculationOrder: [gross.ref, opaque.ref] };
  const key = fieldKey(net);
  const draft = { operation: 'PRD', sources: [raw.name, count.name], readOnly: true };
  const plan = planFormCalculation(snapshot, key, draft);
  assert.equal(plan.issue, undefined);
  assert.equal(plan.script, 'AFSimple_Calculate("PRD", new Array("Amounts.Line \\"A\\"", "Units"));');
  assert.deepEqual(plan.order.map(({ name }) => name), ['Net', 'External', 'Peak', 'Gross']);
  assert.deepEqual(plan.result.entries.map(({ ref, display }) => [ref.objectNumber, display]), [[3, '15.75'], [4, '21']]);
  assert.deepEqual(plan.operations.map(({ type, field }) => [type, field?.objectNumber]), [
    ['forms.update', 3], ['forms.update', 6], ['forms.reorderCalculations', undefined],
  ]);
  assert.equal(moveFormCalculation(plan, 1, 1), null);
  assert.deepEqual(moveFormCalculation(plan, 2, 1), ['Net', 'External', 'Gross', 'Peak'].map((name) =>
    fieldKey(snapshot.fields.find((field) => field.name === name))));
  assert.equal(planFormCalculation(snapshot, key, { ...draft, sources: [gross.name] }).issue, 'cycle');
  assert.equal(planFormCalculation(snapshot, fieldKey(opaque), formCalculationDraft(opaque)).issue, 'custom');
  const removed = planFormCalculation(snapshot, fieldKey(gross), { operation: '', sources: [], readOnly: false });
  assert.equal(removed.operations[0].patch.actions.calculate, null);
  assert.deepEqual(removed.order.map(({ name }) => name), ['External', 'Peak']);
});

test('recognizes the five exported PDF24 decimal-comma actions and rejects changed code', async () => {
  const captured = JSON.parse(await readFile(new URL('./fixtures/pdf24-calculations.json', import.meta.url), 'utf8'));
  const rule = (script) => formCalculationRule({ kind: 'text', actions: { calculate: { root: { type: 'javascript', script } } } });
  assert.deepEqual(Object.keys(captured).sort(), ['AVG', 'MAX', 'MIN', 'PRD', 'SUM']);
  for (const [operation, script] of Object.entries(captured)) {
    assert.deepEqual(rule(script), { operation, sources: ['Unit amount', 'Units'] });
    assert.equal(rule(script + ' event.value = 9;'), null);
  }
  assert.equal(rule(captured.SUM.replace('v += n;', 'v *= n;')), null);
  assert.equal(rule(captured.SUM.replace('var a = new Array("Unit amount", "Units");', 'var a = new Array("Units");')), null);
});

test('reads numeric actions as data and preserves exact decimal meaning across input styles', () => {
  const action = (script) => ({ root: { type: 'javascript', script, next: [] } });
  const currency = { kind: 'text', actions: { format: action('AFNumber_Format(2, 2, 3, 0, " \\u20ac", false);'),
    validate: action('AFRange_Validate(1, -5000, 1, 5000.000000000000000001);') } };
  const rule = formNumberRule(currency);
  assert.deepEqual(reviewFormText('(1.234,555 €)', currency, true), { value: '-1234.555', issue: null });
  assert.deepEqual(reviewFormText('1.234', currency, true), { value: '1234', issue: null });
  assert.deepEqual(reviewFormText('1.234', currency), { value: '1.234', issue: null });
  assert.equal(reviewFormText('5.000,000000000000000001', currency, true).issue, null);
  assert.equal(reviewFormText('5000.000000000000000002', currency).issue, 'range');
  assert.equal(reviewFormText('-5000.000000000000000001', currency).issue, 'range');
  assert.equal(reviewFormText('5000 EUR !!', currency).issue, 'number');
  assert.equal(reviewFormText('1.234,56\n €', currency).issue, 'lines');
  assert.deepEqual(formNumberAppearance(rule, '-1234.555'), { text: '(1.234,56 €)', fallbackText: '(1.234,56 €)', fontColor: '#ff0000' });
  assert.equal(formNumberAppearance(rule, '999.995').text, '1.000,00 €');
  assert.equal(formNumberAppearance(rule, '9007199254740993.25').text, '9.007.199.254.740.993,25 €');
  const percent = { kind: 'text', actions: { format: action('AFPercent_Format(1, 0, true);') } };
  const percentRule = formNumberRule(percent);
  assert.equal(reviewFormText('%-12.55', percent, true).value, '-0.1255');
  assert.equal(reviewFormText('%2.5', percent, true).value, '0.025');
  assert.equal(reviewFormText('2.5e-2', percent).value, '0.025');
  assert.equal(editFormNumber(percentRule, '-0.1255'), '%-12.55');
  assert.equal(formNumberAppearance(percentRule, '-0.1255').text, '%-12.6');
  const red = { kind: 'text', actions: { format: action('AFNumber_Format(1, 4, 1, 0, "CHF ", true);') } };
  assert.deepEqual(formNumberAppearance(formNumberRule(red), '-1234.25'), { text: "CHF 1'234.3", fallbackText: "-CHF 1'234.3", fontColor: '#ff0000' });
  assert.equal(reviewFormText("-CHF 1’234.25", red, true).value, '-1234.25');
  assert.equal(reviewFormText(' ', red).value, '');
  assert.equal(reviewFormText('1e-100000', red).issue, 'number');
  const compound = { kind: 'text', actions: { format: action('AFPercent_Format(1, 0); app.alert("untrusted");') } };
  assert.equal(formNumberRule(compound), null);
  compound.actions.format = action('AFPercent_Format(1, 0);');
  compound.actions.format.root.next.push({ type: 'javascript', script: 'anotherAction();' });
  assert.equal(formNumberRule({ ...compound }), null);
});

test('plans native number actions, preserves exact values and translates an unsubmitted amount', () => {
  const script = (text) => ({ root: { type: 'javascript', script: text } });
  const currency = { kind: 'text', ref: { kind: 'objectNumber', objectNumber: 9 }, widgets: [{}],
    value: '1.234,500 €', defaultValue: '1234.500', actions: {
      format: script('AFNumber_Format(2, 2, 3, 0, " €", false);'),
      keystroke: script('AFNumber_Keystroke(2, 2, 3, 0, " €", false);'),
      validate: script('AFRange_Validate(true, -5000, true, 5000);'),
      calculate: script('AFSimple_Calculate("SUM", ["Another"]);'),
    } };
  const draft = { ...formNumberDraft(currency), places: '3', separator: 4, negative: 0, symbol: 'CHF', prepend: true };
  const plan = planFormNumberFormat(currency, draft, { display: '-1.250,52 €', localized: true });
  assert.equal(plan.value, '1234.5');
  assert.equal(plan.defaultValue, '1234.500');
  assert.equal(plan.entry.appearance, "CHF 1'234.500");
  assert.equal(plan.nextDraft.display, '-1250.52');
  assert.equal(plan.nextDraft.value.value, '-1250.52');
  assert.equal(plan.patch.actions.format.script, 'AFNumber_Format(3, 4, 0, 0, "CHF ", true);');
  assert.equal(plan.patch.actions.keystroke.script, 'AFNumber_Keystroke(3, 4, 0, 0, "CHF ", true);');
  assert.equal(plan.field.actions.validate, currency.actions.validate);
  assert.equal(plan.field.actions.calculate, currency.actions.calculate);

  const removed = planFormNumberFormat(currency, { ...draft, category: 'plain' });
  assert.deepEqual(removed.patch, { actions: { format: null, keystroke: null } });
  assert.equal(removed.value, '1234.5');
  assert.equal(removed.entry.numberAppearance.text, '1234.5');
  assert.equal(removed.rule.format, null);
  assert.equal(planFormNumberFormat({ ...currency, value: 'invoice' }, draft).issue, 'saved');
  assert.equal(planFormNumberFormat({ ...currency, defaultValue: 'invoice' }, draft).issue, 'default');
  const custom = { ...currency, actions: { ...currency.actions, keystroke: script('event.rc = true;') } };
  assert.equal(planFormNumberFormat(custom, draft).issue, 'custom');

  const percent = { ...currency, value: '0.125', defaultValue: '0.05', actions: {} };
  const ratio = planFormNumberFormat(percent, { ...formNumberDraft(percent), category: 'percent', separator: 2 });
  assert.equal(ratio.value, '0.125');
  assert.equal(ratio.entry.appearance, '12,50%');
  assert.equal(ratio.patch.actions.format.script, 'AFPercent_Format(2, 2);');
  assert.equal(ratio.patch.actions.keystroke.script, 'AFPercent_Keystroke(2, 2);');
});

test('authors inclusive native number limits and leaves existing answers and custom actions in place', () => {
  const action = (script) => ({ root: { type: 'javascript', script } });
  const field = { kind: 'text', ref: { kind: 'objectNumber', objectNumber: 9 }, widgets: [{}],
    value: '0.125', defaultValue: '0.12', actions: {
      format: action('AFPercent_Format(1, 0);'),
      keystroke: action('AFPercent_Keystroke(1, 0);'),
      validate: action('AFRange_Validate(true, 0, true, 1);'),
    } };
  const draft = { ...formNumberDraft(field), min: '12,5%', max: '20%' };
  const pending = { display: '20.001%', localized: true };
  const plan = planFormNumberFormat(field, draft, pending);
  assert.deepEqual(plan.patch.actions, { validate: { type: 'javascript', script: 'AFRange_Validate(true, 0.125, true, 0.2);' } });
  assert.equal(plan.nextDraft, pending);
  assert.equal(plan.value, '0.125');
  assert.equal(plan.defaultValue, '0.12');
  assert.equal(plan.entry, undefined);
  assert.deepEqual(plan.attention, [{ name: 'default', issue: 'range' }, { name: 'draft', issue: 'range' }]);
  assert.equal(reviewFormText('12.5%', plan.field, true).issue, null);
  assert.equal(reviewFormText('20%', plan.field, true).issue, null);
  assert.equal(reviewFormText('0.200000000000000001', plan.field).issue, 'range');

  const upper = planFormNumberFormat(field, { ...draft, min: '', max: '0' });
  assert.equal(upper.patch.actions.validate.script, 'AFRange_Validate(false, 0, true, 0);');
  assert.equal(planFormNumberFormat(field, { ...draft, min: '', max: '' }).patch.actions.validate, null);
  assert.equal(planFormNumberFormat(field, { ...draft, min: '55%' }).issue, 'range-order');
  assert.equal(planFormNumberFormat(field, { ...draft, min: '0.125000000000000001' }).issue, 'min-precision');
  assert.equal(planFormNumberFormat(field, { ...draft, max: '1,000.00' }).issue, 'max');

  const formatOnly = { ...field, actions: { format: field.actions.format } };
  assert.deepEqual(planFormNumberFormat(formatOnly, draft).patch.actions, plan.patch.actions);

  const altered = action('AFRange_Validate(true, 0, true, 1); event.rc = false;');
  const custom = { ...field, actions: { ...field.actions, validate: altered } };
  const preserved = planFormNumberFormat(custom, { ...draft, places: '3' });
  assert.equal(preserved.customRange, true);
  assert.equal(preserved.field.actions.validate, altered);
  assert.equal(Object.hasOwn(preserved.patch.actions, 'validate'), false);
});

test('reads a consistent native date format as data and checks actual calendar days', () => {
  const format = (pattern) => new Map([['Format', [`AFDate_FormatEx("${pattern}");`]]]);
  const parent = { type: '', id: '11R', actions: format('dd.mm.yyyy') };
  const child = { type: 'text', id: '12R', actions: format('dd.mm.yyyy') };
  const target = { name: 'Date', kind: 'text', ref: { objectNumber: 11 } };
  const rule = dateRuleForField(target, nativeDateRules(new Map([['Date', [parent, child]]])));
  assert.equal(rule.pattern, 'dd.mm.yyyy');
  assert.equal(validFormDate('29.02.2032', rule), true);
  assert.equal(validFormDate('29.02.2100', rule), false);
  assert.equal(validFormDate('29.02.2000', rule), true);
  assert.equal(validFormDate('30.02.2028', rule), false);
  assert.equal(validFormDate('2028-02-29', rule), false);
  assert.equal(validFormDate('', rule), true);
  const customized = { ...child, actions: new Map([['Format', ['AFDate_FormatEx("dd.mm.yyyy"); AFDate_FormatEx("yyyy-mm-dd");']]]) };
  assert.equal(dateRuleForField(target, nativeDateRules(new Map([['Date', [parent, customized]]]))), undefined);
  assert.equal(dateRuleForField({ ...target, ref: { objectNumber: 4 } }, nativeDateRules(new Map([['Date', [parent, child]]]))), undefined);
});

test('reads standard time and calendar actions without running PDF scripts', () => {
  const action = (script) => ({ root: { type: 'javascript', script } });
  const clock = { kind: 'text', actions: { format: action('AFTime_Format(2);'), keystroke: action('AFTime_Keystroke(2);') } };
  assert.equal(formDateRule(clock).pattern, 'HH:MM:ss');
  assert.deepEqual(reviewFormText('０:０５:５９', clock), { value: '00:05:59', issue: null });
  assert.equal(reviewFormText('24:00:00', clock).issue, 'time');
  assert.equal(reviewFormText('23:60:00', clock).issue, 'time');
  assert.equal(reviewFormText('23:59:60', clock).issue, 'time');
  const ambiguous = { ...clock, actions: { ...clock.actions, keystroke: action('AFTime_Keystroke(1);') } };
  assert.equal(formDateRule(ambiguous), null);
  const extra = { ...clock, actions: { ...clock.actions, format: action('AFTime_Format(2); extra();') } };
  assert.equal(formDateRule(extra), null);
  const date = formDatePattern('dd/mm/yy');
  const isoDate = formDatePattern('yyyy-mm-dd');
  assert.equal(convertFormDate('31/12/49', date, isoDate), '2049-12-31');
  assert.equal(convertFormDate('01/01/50', date, isoDate), '1950-01-01');
  assert.equal(convertFormDate('2050-01-01', isoDate, date), null);
  assert.equal(convertFormDate('23:59:01', formDatePattern('HH:MM:ss'), formDatePattern('HH:MM')), null);
  assert.equal(convertFormDate('12:00 AM', formDatePattern('h:MM tt'), formDatePattern('HH:MM')), '00:00');
  assert.equal(convertFormDate('12:00 PM', formDatePattern('h:MM tt'), formDatePattern('HH:MM')), '12:00');
});

test('normalizes localized digits only in typed PDF dates and times', () => {
  const input = '২৯/০২/২০২৪ ১৫:৪৫';
  const field = { kind: 'text', dateRule: formDatePattern('dd/mm/yyyy HH:MM') };
  assert.deepEqual(reviewFormText(input, field), { value: '29/02/2024 15:45', issue: null });
  assert.deepEqual(formDatePickerDraft(formDatePicker(field), input), { date: '2024-02-29', time: '15:45' });
  assert.deepEqual(reviewFormText(input, { kind: 'text' }), { value: input, issue: null });
  assert.equal(reviewFormText('٢٩/٠٢/٢١٠٠ ١٥:٤٥', field).issue, 'date-time');
  assert.equal(reviewFormText('۲۹/۰۲/۲۰۲۴ ۲۴:۰۰', field).issue, 'date-time');
});

test('accepts copied Arabic slash dates without joining digits around a control', () => {
  const date = { kind: 'text', dateRule: formDatePattern('dd/mm/yyyy') };
  const copied = '٢٩\u200F/٠٢\u200F/٢٠٢٤';
  assert.deepEqual(reviewFormText(copied, date), { value: '29/02/2024', issue: null });
  assert.deepEqual(reviewFormText(copied, { kind: 'text' }), { value: copied, issue: null });
  for (const input of ['٢\u200F٩/٠٢/٢٠٢٤', '٢٩\u202E/٠٢/٢٠٢٤', '٢٩\u200F/٠٢\u200F/٢١٠٠']) {
    assert.equal(reviewFormText(input, date).issue, 'date');
  }
});

test('plans native temporal formats while retaining exact values and rejecting incompatible changes', () => {
  const field = { kind: 'text', ref: { objectNumber: 7 }, widgets: [{ ref: { objectNumber: 8 } }],
    value: '2028-02-29', defaultValue: '2032-02-29' };
  const draft = { display: '2040-02-29' };
  const plan = planFormDateFormat(field, { category: 'date', pattern: 'dd.mm.yyyy' }, draft);
  assert.equal(plan.value, '29.02.2028');
  assert.equal(plan.defaultValue, '29.02.2032');
  assert.equal(plan.nextDraft.display, '29.02.2040');
  assert.equal(plan.patch.actions.keystroke.script, 'AFDate_KeystrokeEx("dd.mm.yyyy");');
  assert.equal(planFormDateFormat({ ...field, maxLength: 8 }, { category: 'date', pattern: 'dd.mm.yyyy' }).issue, 'temporal-length');
  assert.equal(planFormDateFormat(field, { category: 'date-time', pattern: 'yyyy-mm-dd HH:MM' }).issue, 'temporal-saved');
  assert.equal(planFormDateFormat({ ...field, actions: { calculate: {} } }, { category: 'date', pattern: 'dd.mm.yyyy' }).issue, 'temporal-conflict');
  const removed = planFormDateFormat({ ...plan.field, value: plan.value, defaultValue: plan.defaultValue }, { category: 'plain' });
  assert.deepEqual(removed.patch.actions, { format: null, keystroke: null });
  assert.equal(removed.value, plan.value);
});

test('plans date, clock and combined placement and round-trips browser date and time values', () => {
  assert.equal(formDatePlacement({ kind: 'text' }), null);
  const placement = formDatePlacement({ kind: 'date', datePattern: 'dd/mm/yy', defaultValue: '２９/０２/２８' });
  assert.equal(placement.issue, false);
  assert.deepEqual(placement.patch, { kind: 'text', defaultValue: '29/02/28', actions: {
    format: { type: 'javascript', script: 'AFDate_FormatEx("dd/mm/yy");' },
    keystroke: { type: 'javascript', script: 'AFDate_KeystrokeEx("dd/mm/yy");' },
  } });
  assert.equal(formDatePlacement({ kind: 'date', defaultValue: '2100-02-29' }).issue, true);

  const field = (pattern, flags) => ({ kind: 'text', dateRule: formDatePattern(pattern), ...flags });
  assert.equal(formDatePicker(field('mm/yy')), null);
  assert.equal(formDatePicker(field('yyyy-mm-dd', { readOnly: true })), null);
  const short = formDatePicker(field('dd/mm/yy'));
  assert.deepEqual([short.min, short.max], ['1950-01-01', '2049-12-31']);
  assert.equal(formDatePickerValue(short, { date: '2049-12-31', time: '' }), '31/12/49');
  assert.equal(formDatePickerValue(short, { date: '2050-01-01', time: '' }), null);
  const clock = formDatePicker(field('h:MM:ss tt'));
  assert.deepEqual(formDatePickerDraft(clock, '12:00:59 PM'), { date: '', time: '12:00:59' });
  assert.equal(formDatePickerValue(clock, { date: '', time: '00:05' }), '12:05:00 AM');
  assert.equal(formDatePickerValue(clock, { date: '', time: '12:05:03' }), '12:05:03 PM');
  const complete = formDatePicker(field('yyyy-mm-dd HH:MM:ss'));
  assert.equal(formDatePickerValue(complete, { date: '2032-02-29', time: '14:30:19' }), '2032-02-29 14:30:19');
  assert.equal(formDatePickerValue(complete, { date: '2032-02-29', time: '' }), null);
  assert.equal(formDatePickerValue(complete, { date: '2100-02-29', time: '14:30' }), null);
});

test('writes only changed text field settings and keeps saved and reset text independent', () => {
  const field = { kind: 'text', value: '001247', defaultValue: '000117', maxLength: 32, comb: false, multiline: false };
  const draft = formTextDraft(field);
  assert.equal(formTextPlan(field, draft).patch, null);
  assert.deepEqual(formTextPlan(field, { ...draft, textMode: 'boxes', limit: '6' }).patch,
    { maxLength: 6, multiline: false, comb: true });
  assert.deepEqual(formTextPlan(field, { ...draft, defaultValue: ' 001 ' }).patch, { defaultValue: ' 001 ' });
  assert.deepEqual(formTextPlan(field, { ...draft, defaultValue: '' }).patch, { defaultValue: null });
  const imported = { ...field, maxLength: 20_000 };
  assert.deepEqual(formTextPlan(imported, { ...formTextDraft(imported), defaultValue: '000119' }).patch, { defaultValue: '000119' });
});

test('reviews saved, drafted and reset values against proposed text field constraints', () => {
  const field = { kind: 'text', value: '0087', defaultValue: '000117', maxLength: 32, comb: false, multiline: false };
  const draft = { ...formTextDraft(field), textMode: 'boxes', limit: '6' };
  assert.deepEqual(formTextPlan(field, { ...draft, limit: '3' }).issue, { kind: 'length', subject: 'saved', length: 4, maxLength: 3 });
  assert.deepEqual(formTextPlan(field, draft, '0012478').issue, { kind: 'length', subject: 'draft', length: 7, maxLength: 6 });
  assert.deepEqual(formTextPlan(field, { ...draft, limit: '4' }).issue, { kind: 'length', subject: 'default', length: 6, maxLength: 4 });
  assert.equal(formTextPlan(null, { ...draft, limit: '' }).issue.kind, 'boxes');
  assert.equal(formTextPlan(null, { ...draft, limit: '3.5' }).issue.kind, 'limit');
  const notes = { ...formTextDraft(), textMode: 'multiline', defaultValue: '第一行\n第二行' };
  assert.deepEqual(formTextPlan(null, notes).patch, { multiline: true, comb: false, defaultValue: notes.defaultValue });
  assert.equal(formTextPlan(null, { ...notes, textMode: 'single' }).issue.kind, 'lines');
});

test('previews reset drafts, a radio default state and an unavailable choice default', () => {
  const notes = { ref: { kind: 'objectNumber', objectNumber: 3 }, name: 'notes', kind: 'text', value: '00007',
    defaultValueEntry: { kind: 'scalar', value: '00007' }, widgets: [] };
  const radio = { ref: { kind: 'objectNumber', objectNumber: 4 }, name: 'send', kind: 'radio', value: 'Call',
    defaultValueEntry: { kind: 'scalar', value: '0' }, widgets: [{ onState: '0', exportValue: 'Email' }] };
  const combo = { ref: { kind: 'objectNumber', objectNumber: 6 }, name: 'period', kind: 'combobox', value: 'PM',
    defaultValueEntry: { kind: 'scalar', value: 'Late shift' }, widgets: [], options: [{ value: 'PM', label: 'Late shift' }] };
  const rows = formResetReview([notes, radio, combo], new Map([[fieldKey(notes), { display: '00008' }]]));
  assert.deepEqual(rows.map(({ before, after, writes, issue }) => [before, after, writes, issue]), [
    ['00008', '00007', false, ''], ['Call', 'Email', true, ''], ['PM', null, true, 'default'],
  ]);
});

test('resolves only the specified native reset targets and guards unresolved references', () => {
  const field = (objectNumber, name) => ({ ref: { kind: 'objectNumber', objectNumber }, name, widgets: [] });
  const first = field(3, 'dispatch.date');
  const second = field(4, 'dispatch.detail.room');
  const other = field(5, 'dispatcher.note');
  const fields = [first, second, other];
  const include = { fields: [{ kind: 'name', name: 'dispatch' }], exclude: false };
  assert.deepEqual([...formResetScope(include, fields).keys], [fieldKey(first), fieldKey(second)]);
  const exclude = { fields: [{ kind: 'objectNumber', objectNumber: 10 }], exclude: true };
  assert.deepEqual(formResetScope(exclude, fields).missing, [10]);
  const groups = new Map([[10, new Set([3, 4])]]);
  assert.deepEqual([...formResetScope(exclude, fields, groups).keys], [fieldKey(other)]);
  assert.equal(formResetScope(exclude, fields, new Map()).invalid, true);
  assert.equal(formResetScope({}, fields).keys, null);
  assert.equal(formResetScope({ fields: [], exclude: false }, fields).keys.size, 0);
});

test('plans display labels, stable exported values and native reset order for choice fields', () => {
  const field = { kind: 'listbox', multiSelect: true, selectedValues: ['N', 'W'], defaultValue: ['W'],
    options: [{ label: 'North', value: 'N' }, { label: 'South', value: 'S' }, { label: 'West', value: 'W' }] };
  const draft = formChoiceDraft(field);
  assert.equal(formChoicePlan(field, draft), null);
  const [north, south, west] = draft.rows;
  const changes = { ...draft, rows: [{ ...west, label: '西区', value: '0037' }, { ...north, label: '北区' }, south] };
  const { patch, value, distinctDisplay } = formChoicePlan(field, changes);
  assert.deepEqual(patch.options, [{ label: '西区', value: '0037' }, { label: '北区', value: 'N' }, { label: 'South', value: 'S' }]);
  assert.deepEqual(patch.defaultValue, ['0037']);
  assert.deepEqual(value, { selectedValues: ['0037', 'N'] });
  assert.equal(distinctDisplay, false);
  assert.throws(() => formChoicePlan(field, { ...changes, multiSelect: false }), /single-selection/);
  changes.rows[2].value = 'N';
  assert.throws(() => formChoicePlan(field, changes), /different export value/);
});

test('uses the pending list row when editing choices with matching export codes', () => {
  const field = { kind: 'listbox', multiSelect: true, selectedValues: ['A'], defaultValue: ['A'],
    options: [{ label: 'North', value: 'A', selected: true }, { label: 'South', value: 'A' }] };
  assert.deepEqual(formChoiceDraft(field).current.ids, [1]);
  const draft = formChoiceDraft(field, ['A'], [1]);
  assert.deepEqual(draft.current.ids, [2]);
  assert.deepEqual(draft.reset.ids, [1]);
  const [north, south] = draft.rows;
  const plan = formChoicePlan(field, { ...draft, rows: [{ ...south, value: 'S' }, north] });
  assert.deepEqual(plan.value, { selectedValues: ['S'] });
});

test('reviews current and reset values separately, including custom dropdown text', () => {
  const field = { kind: 'combobox', edit: true, value: 'Outside list', defaultValue: 'PM',
    options: [{ label: 'Morning', value: 'AM' }, { label: 'Afternoon', value: 'PM' }] };
  const draft = formChoiceDraft(field);
  const [morning] = draft.rows;
  assert.throws(() => formChoicePlan(field, { ...draft, edit: false }), /listed option/);
  const changed = { ...draft, rows: [morning], current: { ids: [morning.id], custom: [] }, reset: { ids: [], custom: [] }, edit: false };
  assert.deepEqual(formChoicePlan(field, changed), {
    patch: { kind: 'combobox', options: [{ label: 'Morning', value: 'AM' }], defaultValue: null, edit: false },
    value: { value: 'AM' }, distinctDisplay: true, appearance: 'Morning',
  });
});

test('recognises clipboard rows without extending a closed interval or discarding invalid cells', () => {
  for (const separator of ['\n', '\r', '\r\n', '\t']) {
    assert.equal(pageRangeFromCells(` 7${separator}3${separator}`), '7,3');
    assert.deepEqual(pageSelection(pageRangeFromCells(`3-${separator}7`), 100), [3, 4, 5, 6, 7]);
    assert.equal(pageSelection(pageRangeFromCells(`3${separator}-7`), 100), null);
  }
  assert.deepEqual(pageSelection(pageRangeFromCells('２，\n５－\r７\t\t۹،\n۱۱'), 12), [2, 5, 6, 7, 9, 11]);
  assert.deepEqual(pageSelection(pageRangeFromCells('3\n7-\n'), 9), [3, 7, 8, 9]);
  assert.equal(pageRangeFromCells('7 3\n10'), '7 3,10');
  assert.equal(pageRangeFromCells('2\ninvalid\t4'), '2,invalid,4');
  assert.equal(pageSelection(pageRangeFromCells('1,,\n2'), 10), null);
  assert.equal(pageSelection(pageRangeFromCells('3-\n7'), 10, 4), null);
});

test('selected-page extraction keeps order and accepts open-ended ranges and international separators', () => {
  assert.deepEqual(pageSelection('４、２–４，７-', 9), [4, 2, 3, 7, 8, 9]);
  assert.deepEqual(pageSelection('۳،۱−۲', 3, 3), [3, 1, 2]);
  for (const input of ['0-2', '3-2', '1,', '9-', '1.5', '  ']) assert.equal(pageSelection(input, 8), null);
  for (const input of ['−1', '1,−2', '1−', '0−2', '3−2', '2−9']) assert.equal(pageSelection(input, 8), null);
  assert.equal(pageSelection('2-', 8, 6), null);
  assert.equal(pageSelection('1−501', 510, 500), null);
  assert.equal(pageSelection('1−500,501', 510, 500), null);
});

test('maps a native OCR layer to cropped PDF pages at each quarter-turn', () => {
  assert.deepEqual(layerTransform([[17, 23], [417, 23], [17, 623]], 200, 300), [2, 0, 0, 2, 17, 23]);
  assert.deepEqual(layerTransform([[617, 23], [617, 423], [17, 23]], 200, 300), [0, 2, -2, 0, 617, 23]);
  assert.deepEqual(layerTransform([[417, 623], [17, 623], [417, 23]], 200, 300), [-2, 0, 0, -2, 417, 623]);
  assert.deepEqual(layerTransform([[17, 423], [17, 23], [617, 423]], 200, 300), [0, -2, 2, 0, 17, 423]);
  assert.throws(() => layerTransform([[0, 0], [0, 0], [0, 0]], 100, 100), /coordinates/);
});

test('searchable PDF only retries fully measured grids', () => {
  const grid = { columns: [20, 80, 160], rows: [30, 75, 120], strokes: {
    vertical: [20, 80, 160].map((at) => ({ at, start: 30, end: 120, thickness: 2 })),
    horizontal: [30, 75, 120].map((at) => ({ at, start: 20, end: 160, thickness: 2 })),
  } };
  const incomplete = structuredClone(grid);
  incomplete.strokes.horizontal[1].end = 90;
  const strayMark = structuredClone(grid);
  strayMark.strokes.vertical.push({ at: 100, start: 30, end: 75, thickness: 2 });
  assert.deepEqual(completeSearchableGrids([incomplete, grid, strayMark], 1), [
    { strokes: grid.strokes, area: { x: 20, y: 30, width: 140, height: 90 } },
  ]);
});

test('searchable grid recovery adds confident wording while retaining existing text in place', () => {
  const reading = (words) => ({
    text: words.map(({ text }) => text).join(' '), pdf: Uint8Array.of(7),
    blocks: [{ paragraphs: [{ lines: words.map((word) => ({ baseline: { y1: word.bbox.y1 }, words: [word] })) }] }],
  });
  const word = (text, x, y, confidence = 97) => ({ text, confidence, bbox: { x0: x, y0: y, x1: x + 14, y1: y + 10 } });
  const header = word('Inventaire', 18, 11, 50);
  const known = word('0102', 36, 90);
  const secondKnown = word('0102', 108, 90);
  const previous = reading([header, word('ose', 40, 40, 20), known, secondKnown]);
  const additions = [word('0047', 34, 40), word('Œuvre', 93, 40), word('12,50', 85, 54)];
  const grids = [{ area: { x: 10, y: 15, width: 70, height: 45 } }];
  const raster = { width: 190, height: 130 };
  const improves = (words) => improvesSearchableGrid(previous, reading(words), grids, raster, 2);
  assert.equal(improves([header, ...additions, known, secondKnown]), true);
  assert.equal(improves([...additions, known, secondKnown]), false);
  assert.equal(improves([header, ...additions, known, known]), false);
  assert.equal(improves([header, ...additions, known, word('102', 108, 90)]), false);
  assert.equal(improves([header, word('0047', 152, 40), known, secondKnown]), false);
  assert.equal(improves([header, word('0047', 34, 40, 40), known, secondKnown]), false);
});

test('keeps word review positions and corrections scoped to their source page and scan area', () => {
  const makeWord = (text, x, y) => ({ text, confidence: 69, bbox: { x0: x, y0: y, x1: x + 30, y1: y + 12 } });
  const blocks = [{ paragraphs: [{ lines: [
    { baseline: { y1: 26 }, words: [makeWord('0017', 10, 14), makeWord('Draft', 50, 14)] },
    { baseline: { y1: 51 }, words: [makeWord('Clear', 10, 39)] },
  ] }] }];
  const words = ocrReviewWords(blocks, 100, 100, 4);
  assert.equal(ocrReviewWords(blocks, 100, 100, 2), null);
  assert.equal(ocrReviewWords(blocks, 20, 20, 4), null);
  const region = { id: 0, words };
  const result = { pages: [{ page: 2, review: [region] }, { page: 4, review: [region] }] };
  const edits = new Map([['2:0:0', '00007'], ['2:0:1', ''], ['4:0:2', '已核对']]);
  assert.equal(reviewedRegionText(2, region, edits), '00007\nClear');
  assert.equal(reviewedRegionText(4, region, edits), '0017 Draft\n已核对');
  const changed = changedOcrRegions(result, edits);
  assert.equal(changed.length, 2);
  assert.equal(changed[0].words[0].text, '00007');
  assert.equal(changed[0].words[1].text, '');
  assert.equal(changed[1].words[2].text, '已核对');
  assert.equal(words[0].text, '0017');
  assert.equal(checkedOcrCorrection(' Re\u0301sume\u0301 '), 'Résumé');
  assert.throws(() => checkedOcrCorrection('two\nlines'), /one line/);
  assert.throws(() => checkedOcrCorrection('a'.repeat(1025)), /1,024/);
  assert.throws(() => changedOcrRegions(result, new Map([['9:0:0', 'Other']])), /no longer belongs/);
});

test('writes corrected wording into an invisible scan layer and retains the original page and form', async () => {
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  appendReviewedTextLayer(pdf, 1, { width: 200, height: 100, corners: [[26, 130], [226, 130], [26, 230]], words: [
    { text: 'Corrected', x: 10, y: 15, width: 72, height: 14, baseline: 27, line: 0 },
    { text: '0017', x: 88, y: 15, width: 40, height: 14, baseline: 27, line: 0 },
    { text: '', x: 10, y: 46, width: 40, height: 14, baseline: 58, line: 1 },
  ] }, font);
  const output = await PDFDocument.load(await pdf.save({ updateFieldAppearances: false }), { updateMetadata: false });
  const forms = [...output.getPage(0).node.Resources().lookup(PDFName.of('XObject')).values()]
    .map((ref) => output.context.lookup(ref));
  const content = decodePDFRawStream(forms.at(-1)).decode();
  const commands = new TextDecoder().decode(content);
  assert.match(commands, /3 Tr/);
  assert.match(commands, /<436F7272656374656420>/);
  assert.match(commands, /<30303137>/);
  assert.equal(output.getForm().getTextField('Project name').getText(), 'Old value');
  assert.deepEqual(output.getPages().map((page) => page.getSize()), pdf.getPages().map((page) => page.getSize()));
});

test('writes a measured Western trailing comma while preserving numbers and mixed-language OCR', async () => {
  const word = (text, line, x) => ({ text, line, x, y: 10 + line * 25, width: text.length * 6, height: 12, baseline: 21 + line * 25 });
  const words = [
    word('Dear', 0, 10), word('customer，', 0, 38),
    word('Order', 1, 10), word('0042-7781', 1, 48), word('1,234.50', 1, 116),
  ];
  const text = 'Dear customer，\nOrder 0042-7781 1,234.50';
  const result = englishOcrCommaWords(words, text);
  assert.deepEqual(result, words.map((item, index) => index === 1 ? { ...item, text: 'customer,' } : item));
  assert.equal(englishOcrCommaWords(words.slice(0, -1), text), null);
  assert.equal(englishOcrCommaWords([...words, word('客户，', 2, 10)], text + '\n客户，'), null);
  assert.equal(englishOcrCommaWords([word('123，', 0, 10)], '123，'), null);
  const pdf = await PDFDocument.load(await englishOcrTextLayer({ width: 200, height: 100, words: result }));
  const forms = pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const commands = new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(forms.values()[0])).decode());
  assert.match(commands, /3 Tr/u);
  assert.match(commands, /<637573746F6D65722C>/u);
  assert.match(commands, /<303034322D3737383120>/u);
  assert.match(commands, /<312C3233342E3530>/u);
});

test('reuses normalized image geometry and joins tiled scan regions before recognizing', () => {
  const coordinates = new Float32Array([
    .1, .1, .1, .4, .4, .1,
    .4, .1, .4, .4, .7, .1,
    .1, .1, .1, .4, .4, .1,
    .1, .6, .1, .9, .7, .6,
    1.2, 0, 1.2, .5, 1.4, 0,
    0, .91, 0, .92, .01, .91,
  ]);
  const view = { width: 600, height: 800 };
  assert.equal(renderedImageAreas(coordinates, view).length, 3);
  const scan = detectableScanAreas(coordinates, view);
  assert.equal(scan.limited, false);
  assert.equal(scan.areas.length, 2);
  assert.ok(Math.abs(scan.areas[0].x - 60) < .01);
  assert.ok(Math.abs(scan.areas[0].width - 360) < .01);
  assert.ok(scan.areas[1].y > 470);
  const crowded = [];
  for (let index = 0; index < 13; index++) {
    const x = index % 4 * .25;
    const y = Math.floor(index / 4) * .25;
    crowded.push(x, y, x, y + .18, x + .18, y);
  }
  const limited = detectableScanAreas(new Float32Array(crowded), view);
  assert.equal(limited.limited, true);
  assert.equal(limited.areas.length, scanRegionLimit);
});

test('bounds selectable native and OCR text at rotated viewport coordinates with text overhang', () => {
  const item = { str: 'REVIEW-041', width: 75, height: 13, transform: [13, 0, 0, 13, 88, 561] };
  const normal = { scale: 1, userUnit: 1, convertToViewportPoint: (x, y) => [x, 792 - y] };
  const mask = selectableTextMask(item, { ascent: .718, descent: -.207 }, normal);
  assert.ok(mask.bounds.x < 88 && mask.bounds.y < 231);
  assert.ok(mask.bounds.x + mask.bounds.width > 170);
  assert.ok(mask.bounds.y + mask.bounds.height > 233);
  const rotated = { scale: 1, userUnit: 1, convertToViewportPoint: (x, y) => [y, x] };
  const turned = selectableTextMask(item, { ascent: .718, descent: -.207 }, rotated);
  assert.equal(turned.corners.length, 4);
  assert.ok(Math.abs(mask.bounds.width - turned.bounds.height) < .001);
  assert.ok(Math.abs(mask.bounds.height - turned.bounds.width) < .001);
  assert.equal(selectableTextMask({ ...item, transform: [NaN, 0, 0, 13, 0, 0] }, {}, normal), null);
});

test('passes an Error to stop PDF text inspection without waiting for the worker', async () => {
  const reasons = [];
  const page = (items) => ({
    streamTextContent: () => new ReadableStream({
      start(controller) { if (items) controller.enqueue({ items }); },
      cancel(reason) {
        reasons.push(reason);
        return new Promise(() => {});
      },
    }),
  });
  assert.equal(await readSelectableText(page([{ str: 'Cover' }]), new AbortController().signal), true);
  const controller = new AbortController();
  const inspection = readSelectableText(page(), controller.signal);
  controller.abort();
  await assert.rejects(inspection, { name: 'AbortError' });
  assert.equal(reasons.length, 2);
  assert.ok(reasons.every((reason) => reason instanceof Error));
});

test('clears a changed page thumbnail and prunes removed payloads from the redacted copy', async () => {
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const name = PDFName.of;
  pdf.setTitle('Control document properties');
  const thumb = (text) => pdf.context.register(pdf.context.flateStream(text, { Subtype: name('Image') }));
  pdf.getPage(0).node.set(name('Thumb'), thumb('Private cached appearance'));
  pdf.getPage(1).node.set(name('Thumb'), thumb('Public cached appearance'));
  pdf.catalog.set(name('Metadata'), pdf.context.register(pdf.context.flateStream('Private XMP record', { Type: name('Metadata') })));
  pdf.getPage(1).node.set(name('Metadata'), pdf.context.register(pdf.context.flateStream('Private page XMP record', { Type: name('Metadata') })));
  const template = pdf.context.register(pdf.context.flateStream('<template>Private XFA appearance</template>'));
  const acroForm = pdf.catalog.lookup(name('AcroForm'), PDFDict);
  acroForm.set(name('XFA'), pdf.context.obj([PDFString.of('template'), template]));
  await pdf.attach(new TextEncoder().encode('Private attachment payload'), 'test.txt');
  const original = await pdf.save({ updateFieldAppearances: false });
  const preserved = await finishRedaction(original, { changedPages: [0] });
  assert.equal(preserved.removedXfa, true);
  const kept = await PDFDocument.load(preserved.bytes, { updateMetadata: false });
  assert.equal(kept.getTitle(), 'Control document properties');
  assert.equal(kept.getPage(1).node.has(name('Metadata')), true);
  assert.equal(kept.catalog.lookup(name('Names'), PDFDict).has(name('EmbeddedFiles')), true);
  assert.ok(preserved.privacy.properties > 0);
  assert.equal(preserved.privacy.attachments, 1);

  const cleaned = await finishRedaction(original, { changedPages: [0], removeProperties: true, removeAttachments: true });
  assert.equal(cleaned.status, 'ready');
  assert.deepEqual(cleaned.privacy, { properties: 0, attachments: 0 });
  const result = await PDFDocument.load(cleaned.bytes, { updateMetadata: false });
  assert.equal(result.getTitle(), undefined);
  assert.equal(result.catalog.has(name('Metadata')), false);
  assert.equal(result.getPage(1).node.has(name('Metadata')), false);
  assert.equal(result.catalog.lookup(name('Names'), PDFDict).has(name('EmbeddedFiles')), false);
  assert.equal(result.getPage(0).node.has(name('Thumb')), false);
  assert.equal(result.getPage(1).node.has(name('Thumb')), true);
  const text = result.context.enumerateIndirectObjects().map(([, object]) =>
    object instanceof PDFRawStream && object.dict.get(name('Filter')) === name('FlateDecode')
      ? new TextDecoder().decode(decodePDFRawStream(object).decode()) : '').join('\n');
  assert.match(text, /Public cached appearance/);
  assert.doesNotMatch(text, /Private cached appearance|Private (?:page )?XMP record|Private attachment payload|Private XFA appearance/);
  assert.equal(result.catalog.lookup(name('AcroForm'), PDFDict).has(name('XFA')), false);
  assert.equal(result.getForm().getTextField('Project name').getText(), 'Old value');
});

test('preserves PDF filenames and extension boundaries while dropping direction and control characters', async () => {
  const input = new File(['test'], 'تقرير\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u0001\u009f.pdf',
    { type: 'application/pdf', lastModified: 310 });
  const sanitized = withCleanFilename(input);
  assert.equal(sanitized.name, 'تقرير.pdf');
  assert.equal(sanitized.type, input.type);
  assert.equal(sanitized.lastModified, input.lastModified);
  assert.equal(await sanitized.text(), 'test');
  assert.equal(withCleanFilename(sanitized), sanitized);
  assert.equal(pdfCopyName(input.name, true), 'تقرير.edited.pdf');
  assert.equal(pdfCopyName('Untouched.PDF'), 'Untouched.PDF');
  assert.equal(pdfCopyName('Appendix'), 'Appendix.pdf');
  assert.equal(pdfCopyName('Part.edited.pdf', true), 'Part.edited.pdf');
  assert.equal(pdfCopyName('Report.pdf', false, true), 'Report.repaired.pdf');
  assert.equal(pdfPickerName('Source.pdf', false), 'Source.copy.pdf');
  assert.equal(pdfPickerName('Source.EDITED.PDF', true), 'Source.EDITED.copy.pdf');
  const long = pdfCopyName('📄'.repeat(200) + '.pdf', true);
  assert.match(long, /^(?:📄)+\.edited\.pdf$/u);
  assert.ok(Buffer.byteLength(long) <= 240);
});

test('verifies independently selected redaction privacy cleanup and keeps unrelated PDF structures', async () => {
  const bytes = await privacyPdf();
  const name = PDFName.of;
  const original = await PDFDocument.load(bytes, { updateMetadata: false });
  const before = inspectPrivacy(original);
  for (const removeProperties of [true, false]) {
    const result = await finishRedaction(bytes, { changedPages: [0], removeProperties, removeAttachments: !removeProperties });
    assert.equal(result.status, 'ready');
    assert.deepEqual(result.privacy, {
      properties: removeProperties ? 0 : before.properties.count,
      attachments: removeProperties ? before.attachments.count : 0,
    });
    const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
    assert.equal(copy.catalog.has(name('Metadata')), !removeProperties);
    assert.equal(copy.getPage(1).node.has(name('Metadata')), !removeProperties);
    assert.equal(Boolean(copy.context.trailerInfo.ID), !removeProperties);
    assert.equal(copy.getForm().getTextField('Case number').getText(), 'KEEP-081');
    const remaining = inspectPrivacy(copy);
    for (const category of ['notes', 'hiddenAnnotations', 'applicationData', 'tags', 'layers']) {
      assert.deepEqual(remaining[category], before[category], category);
    }
  }
});

test('checks all selected privacy categories after rewriting and keeps native page content and form controls', async () => {
  const bytes = await privacyPdf();
  const name = PDFName.of;
  const source = await PDFDocument.load(bytes, { updateMetadata: false });
  const before = inspectPrivacy(source);
  assert.equal(before.bookmarks.count, 0);
  for (const [category, { count }] of Object.entries(before)) if (category !== 'bookmarks') assert.ok(count > 0, category);
  // OpenAction, AA, Next and the name tree share one script. GoToE is a second action.
  assert.equal(before.actions.count, 2);
  assert.deepEqual(new Set(before.actions.examples), new Set(['JavaScript', 'GoToE']));
  assert.deepEqual(pdfFileIndicators(source), { active: true, attachments: 2 });
  assert.equal(before.applicationData.count, 3);
  assert.equal(before.hiddenAnnotations.count, 3);
  const cleaned = await cleanPdfPrivacy(bytes, Object.keys(before).filter((category) => !['layers', 'forms', 'links'].includes(category)));
  const output = await PDFDocument.load(cleaned.bytes, { updateMetadata: false });
  const [first, second] = output.getPages();
  assert.equal(output.getPageCount(), 2);
  assert.equal(first.getWidth(), 405);
  assert.deepEqual(second.getCropBox(), source.getPage(1).getCropBox());
  assert.equal(second.getRotation().angle, 90);
  assert.ok(output.catalog.has(name('OCProperties')));
  assert.equal(output.catalog.lookup(name('AcroForm'), PDFDict).has(name('XFA')), false);
  assert.equal(output.getForm().getTextField('Case number').getText(), 'KEEP-081');
  const annotations = first.node.Annots().asArray().map((ref) => output.context.lookup(ref));
  const link = annotations.find((entry) => entry.get(name('Subtype')) === name('Link'));
  assert.equal(link.lookup(name('A'), PDFDict).lookup(name('URI')).decodeText(), 'https://example.org/release');
  assert.ok(annotations.some((entry) => entry.get(name('RT')) === name('Group')));
  for (const [category, { count }] of Object.entries(cleaned.after)) {
    assert.equal(count, ({ layers: 2, forms: 1, links: 1 })[category] ?? 0, category);
  }
  assert.equal(output.context.trailerInfo.ID, undefined);
  const allData = output.context.enumerateIndirectObjects().map(([, value]) => value instanceof PDFRawStream
    ? new TextDecoder().decode(decodePDFRawStream(value).decode()) : String(value)).join('\n');
  assert.doesNotMatch(allData, /INTERNAL-(?:CATALOG|PAGE|FORM|HIGHLIGHT|GROUP|REVIEW|REPLY|HIDDEN|PRINT|XFA|ACCESSIBILITY)|Local inspection fixture|page-note\.txt/);
  const publicSeal = first.node.Resources().lookup(name('XObject'), PDFDict).lookup(name('PublicSeal'), PDFRawStream);
  assert.match(new TextDecoder().decode(decodePDFRawStream(publicSeal).decode()), /39 9 re f/);
});

test('limits selective privacy cleanup to its selected material and leaves a signed source available for inspection', async () => {
  const bytes = await privacyPdf();
  const name = PDFName.of;
  const result = await cleanPdfPrivacy(bytes, ['applicationData', 'attachments']);
  assert.equal(result.after.applicationData.count, 0);
  assert.equal(result.after.attachments.count, 0);
  for (const category of ['properties', 'notes', 'hiddenAnnotations', 'thumbnails', 'xfa', 'tags']) {
    assert.deepEqual(result.after[category], result.before[category], category);
  }
  assert.ok(result.after.actions.count > 0);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const marker = pdf.context.register(pdf.context.obj({ Type: name('Sig'), ByteRange: [0, 120, 180, 80] }));
  pdf.catalog.set(name('Perms'), pdf.context.obj({ DocMDP: marker }));
  const signed = await pdf.save({ updateFieldAppearances: false });
  const inspection = await loadRewritablePdf(signed, { inspectSigned: true });
  assert.equal(inspection.status, 'signed');
  assert.ok(inspectPrivacy(inspection.pdf).properties.count > 0);
  assert.deepEqual(await cleanPdfPrivacy(signed, ['properties']), { status: 'signed' });
  assert.deepEqual(await finishRedaction(signed, { changedPages: [0], removeProperties: true, removeAttachments: true }), { status: 'signed' });
});

test('fits an oversized multiline appearance in the upright widget box and preserves a fitting size', () => {
  const widget = { box: { width: 346, height: 95 }, rect: { width: 95, height: 346 }, fontSize: 82 };
  const notes = '现场核对\n档案已更新';
  assert.equal(multilineAppearanceSize(widget, notes), 14);
  assert.equal(multilineAppearanceSize({ ...widget, fontSize: 11 }, notes), null);
  assert.equal(multilineAppearanceSize({ rect: { width: 88, height: 18 }, fontSize: 20 }, 'One\nTwo'), 4);
});

test('detects blank shapes without suggesting grid cells or a separator with no label', () => {
  const width = 360, height = 520;
  const pixels = new Uint8Array(width * height * 4).fill(255);
  const ink = (x, y) => {
    const offset = (y * width + x) * 4;
    pixels.fill(45, offset, offset + 3);
  };
  const horizontal = (y, start, end) => { for (let x = start; x <= end; x++) ink(x, y); };
  const vertical = (x, start, end) => { for (let y = start; y <= end; y++) ink(x, y); };
  const box = (x, y, w, h) => {
    horizontal(y, x, x + w); horizontal(y + h, x, x + w);
    vertical(x, y, y + h); vertical(x + w, y, y + h);
  };
  horizontal(38, 20, 340);
  horizontal(130, 134, 336);
  box(134, 166, 200, 25);
  box(23, 212, 13, 13);
  box(20, 276, 310, 72);
  box(20, 367, 310, 70);
  horizontal(399, 20, 330); vertical(185, 367, 437);
  const labels = [
    { x: 20, y: 110, width: 83, height: 16, text: 'Contact name:' },
    { x: 20, y: 171, width: 89, height: 14, text: 'Read-only ID' },
    { x: 47, y: 212, width: 70, height: 14, text: 'Email me' },
    { x: 20, y: 253, width: 80, height: 15, text: 'Site notes' },
  ];
  const matches = classifyFormMarks(formMarks(pixels, width, height, 1), labels, [{ x: 135, y: 167, width: 198, height: 23 }], 1, height);
  assert.deepEqual(matches.map(({ kind, label }) => [kind, label]), [
    ['text', 'Contact name'], ['checkbox', 'Email me'], ['multiline', 'Site notes'],
  ]);
  assert.ok(matches.every(({ selected }) => selected));
});

test('separates printed placeholders from labels and leaves unlabeled scan suggestions unchecked', () => {
  assert.equal(formLabel(' 联系 人 / Site contact： '), '联系人 / Site contact');
  assert.deepEqual(markParts('姓名：____  [ ]').map(({ shape }) => shape ?? 'label'), ['label', 'line', 'label', 'square']);
  const marks = [
    { shape: 'line', x: 30, y: 18, width: 280, height: 0 },
    { shape: 'line', x: 95, y: 220, width: 180, height: 0 },
    { shape: 'square', x: 40, y: 270, width: 13, height: 13 },
  ];
  const fields = classifyFormMarks(marks, [], [], 1, 400);
  assert.deepEqual(fields.map(({ kind, selected, label }) => [kind, selected, label]), [['text', false, ''], ['checkbox', false, '']]);
  const bands = classifyFormMarks([{ shape: 'band', x: 20, y: 70, width: 300, height: 34 }],
    [{ x: 25, y: 74, width: 65, height: 10, text: 'Business name' }], [], 1, 400);
  assert.equal(bands[0].label, 'Business name');
  assert.equal(bands[0].selected, false);
  assert.equal(bands[0].boxes[0].y, 85);
});

test('outline filtering reveals collapsed ancestors and keeps unrelated branches out of the results', () => {
  const items = readBookmarks([
    { title: 'Field guide', count: -2, items: [{ title: 'Ｆｉｅｌｄ note' }, { title: 'Delivery' }] },
    { title: 'Appendix', url: 'https://example.com/appendix', items: [{ title: 'Archived', url: 'javascript:alert(1)' }] },
  ]);
  const tree = bookmarkTree(items);
  assert.deepEqual(visibleBookmarks(tree, '', new Map()).rows.map(({ node }) => node.id), [0, 3, 4]);
  const result = visibleBookmarks(tree, 'field NOTE', new Map());
  assert.deepEqual(result.rows.map(({ node, level }) => [node.id, level]), [[0, 0], [1, 1]]);
  assert.equal(result.matches, 1);
  assert.equal(visibleBookmarks(tree, 'field NOTE', new Map(), new Set([0, 1, 2])).matches, 0);
  assert.equal(items[3].href, 'https://example.com/appendix');
  assert.equal(items[4].href, undefined);
});

test('selecting source bookmarks keeps matching views, ancestor headings, and web links', () => {
  const pages = [{ index: 0, ref: { objectNumber: 40 } }, { index: 1, ref: { objectNumber: 50 } }];
  const go = (page, view) => ({ kind: 'goto', destination: { page: pages[page].ref, ...view } });
  const items = sourceBookmarks([
    { ref: { objectNumber: 1 }, title: 'Contents', open: true, target: go(0, { kind: 'fit' }) },
    { ref: { objectNumber: 2 }, parent: { objectNumber: 1 }, title: '明细', target: go(1, { kind: 'xyz', x: 12, y: 32, zoom: 1.5 }) },
    { ref: { objectNumber: 3 }, parent: { objectNumber: 1 }, title: 'Omitted', target: go(0, { kind: 'fit' }) },
    { ref: { objectNumber: 4 }, parent: { objectNumber: 1 }, title: 'Website', target: { kind: 'uri', uri: 'https://example.com/docs' } },
    { ref: { objectNumber: 5 }, title: 'Script', target: { kind: 'javascript' } },
    { ref: { objectNumber: 6 }, title: 'Local file', target: { kind: 'uri', uri: 'file:///notes.html' } },
  ], pages);
  const kept = selectSourceBookmarks(items, [2], 'keep', 'Report.pdf');
  assert.deepEqual(kept.map(({ id, parentId, pageNumber, href }) => [id, parentId, pageNumber, href]), [
    [1, null, undefined, undefined], [2, 1, 2, undefined], [4, 1, undefined, 'https://example.com/docs'],
  ]);
  assert.equal(kept[0].destination, undefined);
  assert.equal(kept[0].open, true);
  assert.equal(kept[1].destination.zoom, 1.5);
  const grouped = selectSourceBookmarks(items, [2, 1], 'group', 'Report.pdf');
  assert.deepEqual(grouped.map(({ title, pageNumber }) => [title, pageNumber]), [
    ['Report', 2], ['Contents', 1], ['明细', 2], ['Omitted', 1], ['Website', undefined],
  ]);
  assert.equal(grouped[1].parentId, grouped[0].id);
  assert.deepEqual(selectSourceBookmarks(items, [2, 1], 'files', 'Report.pdf'), grouped.slice(0, 1));
  assert.deepEqual(selectSourceBookmarks(items, [2], 'none', 'Report.pdf'), []);
});

test('bookmark moves reject cycles and repeated positions and preserve target references', () => {
  const items = [[1, null], [2, 1], [3, 2], [4, null], [5, null]].map(([id, parentId]) =>
    ({ id, parentId, ref: { objectNumber: id }, parent: parentId ? { objectNumber: parentId } : null }));
  const tree = bookmarkTree(items);
  const [root, branch, leaf, sibling, last] = items;
  assert.equal(bookmarkMove(tree, root, leaf, 'before'), null);
  assert.equal(bookmarkMove(tree, leaf, branch, 'child'), null);
  assert.equal(bookmarkMove(tree, sibling, last, 'before'), null);
  assert.equal(bookmarkMove(tree, last, null, 'root'), null);
  assert.deepEqual(bookmarkMove(tree, branch, last, 'child'), { parent: last.ref, position: 'end' });
  assert.deepEqual(bookmarkMove(tree, branch, last, 'before'), { parent: null, position: { before: last.ref } });
});

test('linked PDF views give exact XYZ coordinates and fit both dimensions of a rotated rectangle', () => {
  const page = { width: 700, height: 530, viewBox: [15, 20, 545, 720],
    convertToViewportPoint: (x, y) => [y - 20, x - 15] };
  assert.deepEqual(bookmarkView([{}, { name: 'XYZ' }, 105, 600, 1.5], page, 900, 550), { scale: 1.5, point: [105, 600] });
  assert.deepEqual(bookmarkView([{}, { name: 'XYZ' }, null, null, 0], page, 900, 550), { scale: undefined, point: [15, 720] });
  assert.deepEqual(bookmarkView([{}, { name: 'Fit' }], page, 900, 530), { scale: 1 });
  assert.deepEqual(bookmarkView([{}, { name: 'FitR' }, 50, 100, 350, 300], page, 800, 600), { scale: 2, rectangle: [50, 100, 350, 300] });
});

function sampleImage(width, height, background = [224, 205, 177]) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const ink = x >= 10 && x < 30 && y >= 9 && y < 23;
    rgba.set(ink ? [18, 28, 28, 255] : [...background, 255], (y * width + x) * 4);
  }
  return rgba;
}

test('white balance neutralizes a warm paper edge and preserves dark readable ink', () => {
  const original = sampleImage(40, 32);
  const working = original.slice();
  balanceImage(working, 40, 32, { balance: 100, paper: 70, sharpness: 35 });
  assert.ok(working[0] >= 245);
  assert.ok(Math.max(...working.slice(0, 3)) - Math.min(...working.slice(0, 3)) < 8);
  const ink = (15 * 40 + 19) * 4;
  assert.ok(working[ink] < 34 && working[ink + 2] < 55);
  assert.equal(working[ink + 3], 255);
  assert.notDeepEqual(original, working);
});

test('trims white borders to visible content and keeps a blank image intact', () => {
  const white = [255, 255, 255];
  assert.deepEqual(paperBounds(sampleImage(40, 32, white), 40, 32), { x: 10, y: 8, width: 20, height: 16 });
  const empty = new Uint8ClampedArray(40 * 32 * 4).fill(255);
  assert.deepEqual(paperBounds(empty, 40, 32), { x: 0, y: 0, width: 40, height: 32 });
});

test('small stamps preserve colour and transparency in a PDF without waiting for canvas.toBlob', async () => {
  const data = Uint8ClampedArray.of(
    0, 0, 0, 0, 40, 50, 60, 128,
    18, 34, 75, 255, 90, 45, 30, 80,
  );
  const blob = await stampPng({
    width: 2, height: 2,
    getContext: () => ({ getImageData: () => ({ data }) }),
  });
  assert.equal(blob.type, 'image/png');
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(await blob.arrayBuffer());
  await image.embed();
  const stream = pdf.context.lookup(image.ref);
  const mask = stream.dict.lookup(PDFName.of('SMask'));
  assert.deepEqual([...decodePDFRawStream(stream).decode()], [0, 0, 0, 40, 50, 60, 18, 34, 75, 90, 45, 30]);
  assert.deepEqual([...decodePDFRawStream(mask).decode()], [0, 128, 255, 80]);
});

test('oversized stamps use the browser encoder without allocating pixel planes', async () => {
  let read = false;
  const native = new Blob([], { type: 'image/png' });
  const blob = await stampPng({
    width: 4096, height: 600,
    getContext() { read = true; },
    toBlob(done, type) { assert.equal(type, 'image/png'); done(native); },
  });
  assert.equal(read, false);
  assert.equal(blob, native);
});

test('signature outlines preserve dots, sparse flicks, and a pressure-sensitive pen', () => {
  const dot = signatureStroke({ points: [[64, 90, .5]], pen: false }, true);
  assert.ok(dot.bounds.left < 64 && dot.bounds.right > 64);
  assert.ok(dot.bounds.bottom - dot.bounds.top > 4);
  const sample = (pressure) => [[64, 90, pressure], [80, 90, pressure], [390, 90, pressure]];
  const mouse = signatureStroke({ points: sample(.5), pen: false }, true);
  assert.equal(mouse.bounds.left, 64);
  assert.equal(mouse.bounds.right, 390);
  assert.ok(mouse.bounds.bottom - mouse.bounds.top > 6);
  assert.match(mouse.path, /C .* Z$/);
  const light = signatureStroke({ points: sample(.1), pen: true }, true);
  const heavy = signatureStroke({ points: sample(.9), pen: true }, true);
  assert.ok(heavy.bounds.bottom - heavy.bounds.top > 2 * (light.bounds.bottom - light.bounds.top));
  const original = signatureStroke({ points: sample(.5), pen: false }, false);
  assert.equal(original.path, 'M 64 90 L 80 90 L 390 90');
});

test('removes watermark paint while preserving text and graphics state', () => {
  const prefix = 'BT (A literal /Watermark BMC string) Tj ET\n';
  const mark = '/Artifact << /Subtype /Watermark >> BDC BT /F1 26 Tf (DRAFT) Tj ET q /Figure BMC 2 w 0 0 10 10 re B* EMC Q EMC';
  const tail = '\n/OC /WMK BDC /Im1 Do EMC\nBT (Keep) Tj ET';
  const full = prefix + mark + tail;
  const found = watermarkEdits(full, new Set(['/WMK']));
  assert.equal(found.count, 2);
  assert.deepEqual(found.edits.map(([start, end, replacement]) => [full.slice(start, end), replacement]),
    [['(DRAFT) Tj', ''], ['B*', 'n'], ['/Im1 Do', '']]);
  assert.equal(watermarkEdits('/Watermark BMC (Unfinished) Tj'), null);
  assert.equal(watermarkEdits('BI /W 1 /H 1 ID ... EI /Watermark BMC EMC'), null);
  for (const unsafe of ['/Watermark BMC q /Im1 Do EMC Q', 'q /Watermark BMC Q q /Im1 Do EMC Q',
    '/Watermark BMC BT (Marked) Tj EMC (Keep) Tj ET', 'BT /Watermark BMC (Marked) Tj EMC (Keep) Tj ET',
    '/Watermark BMC BT 4 Tr (Clip) Tj ET EMC']) assert.equal(watermarkEdits(unsafe).count, 0);
});

test('crops from the visible top left when PDF page corners are reversed', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.node.set(PDFName.of('MediaBox'), pdf.context.obj([325, 19, 37, 235]));
  const selection = { x: 12, y: 14, width: 100, height: 70 };
  for (const bounds of [[325, 235, 37, 19], [10, 255, 400, 3], [10, 3, 400, 255]]) {
    page.node.set(PDFName.of('CropBox'), pdf.context.obj(bounds));
    const result = await editStructure(await pdf.save(), 'crop', 0, selection);
    const copy = (await PDFDocument.load(result.bytes)).getPage(0);
    assert.deepEqual(copy.getCropBox(), { x: 49, y: 151, width: 100, height: 70 });
    assert.deepEqual(copy.getMediaBox(), page.getMediaBox());
  }
  for (const bounds of [[37, 19, 37, 235], [450, 235, 350, 19]]) {
    page.node.set(PDFName.of('CropBox'), pdf.context.obj(bounds));
    await assert.rejects(editStructure(await pdf.save(), 'crop', 0, selection), /larger crop rectangle/);
  }
});

test('cropping and removing named watermark content preserve page count and AcroForm state', async () => {
  const source = await PDFDocument.load(await editablePdf());
  const comment = source.context.obj({ Type: PDFName.of('Annot'), Subtype: PDFName.of('Text'), Rect: [10, 28, 20, 40],
    Subj: PDFString.of('Watermark instructions'), Contents: PDFString.of('Keep this comment.') });
  source.getPage(0).node.addAnnot(source.context.register(comment));
  const original = await source.save();
  const cropped = await editStructure(original, 'crop', 0, { x: 15, y: 20, width: 271, height: 400 });
  const parsed = await PDFDocument.load(cropped.bytes);
  assert.deepEqual(parsed.getPage(0).getCropBox(), { x: 15, y: 20, width: 271, height: 400 });
  assert.equal(parsed.getForm().getTextField('Project name').getText(), 'Old value');
  const cleaned = await editStructure(cropped.bytes, 'marks-all', 0);
  assert.equal(cleaned.changed, 2);
  const reopened = await PDFDocument.load(cleaned.bytes);
  assert.equal(reopened.getPageCount(), 2);
  assert.equal(reopened.getForm().getTextField('Project name').getText(), 'Old value');
  const annotations = reopened.getPage(0).node.Annots();
  assert.equal(annotations.size(), 2);
  assert.equal(annotations.lookup(0).lookup(PDFName.of('Subtype')).toString(), '/Widget');
  assert.equal(annotations.lookup(1).lookup(PDFName.of('Contents')).decodeText(), 'Keep this comment.');
  assert.equal((await editStructure(cleaned.bytes, 'marks-all', 0)).changed, 0);
});

test('uses the local Gregorian calendar for date annotations and keeps page labels in ISO format', () => {
  const day = new Date(2024, 1, 29, 0, 1);
  assert.equal(localCalendarDate(day), '2024-02-29');
  assert.equal(localCalendarDate(day, 'en-US'), '02/29/2024');
  assert.equal(localCalendarDate(day, 'de'), '29.02.2024');
  assert.equal(localCalendarDate(day, 'zh-CN'), '2024/02/29');
  assert.equal(localCalendarDate(day, 'ar'), '29/02/2024');
  assert.equal(localCalendarDate(day, 'th'), '29/02/2024');
});

test('a tap on a printed syllable selects one visual line and stops before a neighboring column', () => {
  const syllable = (start, x, y, height) => {
    const rect = { x, y, width: 8, height };
    return { start, rect, fontSize: 14, glyphs: [{ loose: rect, tight: rect }] };
  };
  const blank = { x: 0, y: 0, width: 0, height: 0 };
  const runs = [syllable(0, 16, 20, 14),
    { start: 1, rect: blank, glyphs: [{ empty: true, loose: blank }] },
    syllable(2, 24, 24, 8), syllable(3, 32, 20, 14), syllable(4, 180, 20, 14)];
  const layout = createTextLayout({ runs, charCount: 5 });
  for (const index of [0, 2, 3]) {
    const selection = textSpan(layout, index, {}, true, true);
    assert.equal(selection.start, 0);
    assert.equal(selection.count, 4);
    assert.equal(selection.segments.length, 1);
    assert.equal(selection.segments[0].rect.width, 24);
  }
});

test('privacy inventory removes bookmarks, ordinary links and form data independently', async () => {
  const bytes = await redactionPrivacyPdf({ body: false });
  const expected = { bookmarks: 1, links: 1, forms: 2, notes: 1 };
  for (const selected of Object.keys(expected)) {
    const { before, after, bytes: cleaned } = await cleanPdfPrivacy(bytes, [selected]);
    for (const [category, count] of Object.entries(expected)) {
      assert.equal(before[category].count, count);
      assert.equal(after[category].count, category === selected ? 0 : count);
    }
    const copy = await PDFDocument.load(cleaned, { updateMetadata: false });
    assert.equal(copy.getForm().getFields().length, selected === 'forms' ? 0 : 2);
    assert.equal(copy.catalog.has(PDFName.of('Outlines')), selected !== 'bookmarks');
    const annotations = copy.getPage(0).node.Annots().asArray().map((ref) => copy.context.lookup(ref));
    assert.equal(annotations.some((item) => item.get(PDFName.of('Subtype')) === PDFName.of('Link')), selected !== 'links');
  }
});

test('redaction cleans nested annotation appearances, field defaults, labels and replies and checks the serialized result', async () => {
  const pdf = await PDFDocument.load(await redactionPrivacyPdf({ body: false }), { updateMetadata: false });
  const { context } = pdf;
  const n = PDFName.of;
  const register = (entry) => context.register(context.obj(entry));
  const witness = pdf.getForm().getTextField('witness').acroField.dict;
  witness.delete(n('V')); // The stale appearance alone must trigger removal.
  const second = pdf.getForm().createTextField('group.other');
  second.acroField.dict.set(n('DV'), PDFString.of('Quorvane Telbisk'));
  second.addToPage(pdf.getPage(0), { x: 38, y: 115, width: 140, height: 24 });
  const layer = register({ Type: 'OCG', Name: PDFString.of('Quorvane Telbisk') });
  pdf.catalog.set(n('OCProperties'), context.obj({ OCGs: [layer], D: { Order: [layer] } }));
  const tagged = register({ Type: 'StructElem', Alt: PDFString.of('Quorvane Telbisk'), ActualText: PDFString.of('Quorvane Telbisk') });
  pdf.catalog.set(n('StructTreeRoot'), context.obj({ K: [tagged] }));
  const form = context.register(context.flateStream('BT [(Quorvane) 14 <2054656c6269736b>] TJ ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 30] }));
  const note = register({ Type: 'Annot', Subtype: 'Text', Rect: [65, 70, 78, 90], Contents: PDFString.of('Retain') });
  for (const annotation of [note,
    register({ Type: 'Annot', Subtype: 'Text', Rect: [65, 60, 78, 75], IRT: note, Contents: PDFString.of('Quorvane Telbisk') }),
    register({ Type: 'Annot', Subtype: 'Stamp', Rect: [65, 30, 78, 45], AP: { N: { On: form } } }),
  ]) pdf.getPage(0).node.addAnnot(annotation);
  const input = await pdf.save({ updateFieldAppearances: false });
  const options = { terms: ['Quorvane Telbisk'], changedPages: [], removeProperties: true };
  const result = await finishRedaction(input, options);
  assert.equal(result.status, 'ready');
  const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
  assert.deepEqual(copy.getForm().getFields().map((field) => field.getName()), ['reference']);
  const inventory = inspectPrivacy(copy);
  assert.deepEqual(inventory.notes.examples, ['Retain']);
  assert.equal(inventory.tags.count, 0);
  assert.equal(inventory.links.count, 0);
  const allData = copy.context.enumerateIndirectObjects().map(([, value]) => value instanceof PDFRawStream
    ? new TextDecoder().decode(decodePDFRawStream(value).decode()) : String(value)).join('\n');
  assert.doesNotMatch(allData, /quorvane|telbisk|51756f7276616e65|00510075006f007200760061006e0065/iu);

  pdf.catalog.set(n('CustomIndex'), context.obj([PDFString.of('Quorvane Telbisk')]));
  const blocked = await finishRedaction(await pdf.save({ updateFieldAppearances: false }), options);
  assert.equal(blocked.status, 'remaining');
  assert.equal(blocked.bytes, undefined);
});

test('reviews a repeated list default using each matching row only once', () => {
  const list = { name: 'Shift', ref: { kind: 'objectNumber', objectNumber: 84 }, kind: 'listbox', multiSelect: true, widgets: [],
    selectedValues: ['A'], defaultValueEntry: { kind: 'array', values: ['B', 'B'] },
    options: [{ value: 'B', label: 'Morning' }, { value: 'A', label: 'Other', selected: true }, { value: 'B', label: 'Evening' }] };
  const [review] = formResetReview([list], new Map());
  assert.deepEqual(review.after, ['B', 'B']);
  assert.equal(review.appearance, 'MorningEvening');
  assert.deepEqual(formValueDraft(list, review.after).value, { selectedIndices: [0, 2] });
  assert.equal(formResetReview([{ ...list, multiSelect: false }], new Map())[0].issue, 'default');
  const excess = { ...list, defaultValueEntry: { kind: 'array', values: ['B', 'B', 'B'] } };
  assert.equal(formResetReview([excess], new Map())[0].issue, 'default');
});

test('recognizes wrapped watermark labels and leaves other stamps, annotations and artwork alone', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const { context } = pdf;
  const label = (value) => PDFHexString.of(PDFHexString.fromText(value).asString().replace(/.{7}/gu, '$&\t\n'));
  const layer = context.register(context.obj({ Type: 'OCG', Name: label('Proof watermark') }));
  pdf.catalog.set(PDFName.of('OCProperties'), context.obj({ OCGs: [layer], D: { Order: [layer] } }));
  page.node.set(PDFName.of('Resources'), context.obj({ Properties: { Proof: layer } }));
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(
    '/OC /Proof BDC\n0 0 60 60 re f\nEMC\n10 10 30 30 re f\n')));
  for (const [Subtype, subject] of [['Stamp', 'Watermark'], ['FreeText', 'Marca de agua'], ['Text', 'Watermark'], ['Stamp', 'Water mark']]) {
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype, Subj: label(subject), Rect: [0, 0, 30, 30] })));
  }
  const cleaned = await editStructure(await pdf.save(), 'marks', 0);
  assert.equal(cleaned.changed, 3);
  const output = await PDFDocument.load(cleaned.bytes);
  const node = output.getPage(0).node;
  assert.deepEqual(node.Annots().asArray().map((ref) => output.context.lookup(ref).lookup(PDFName.of('Subtype')).toString()),
    ['/Text', '/Stamp']);
  const content = Buffer.from(decodePDFRawStream(node.Contents()).decode()).toString('ascii');
  assert.match(content, /10 10 30 30 re f/u);
  assert.doesNotMatch(content, /60 60 re f/u);
  assert.equal((await editStructure(cleaned.bytes, 'marks', 0)).changed, 0);
});

test('previews wrapped legacy attachment names and preserves ordinary links when clearing active actions', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage();
  const { context } = pdf;
  const wrapped = (text) => PDFHexString.of(Buffer.from(text).toString('hex').replace(/.{5}/gu, '$& \r\n'));
  const data = context.register(context.flateStream('notes', { Type: 'EmbeddedFile' }));
  const file = context.register(context.obj({ Type: 'Filespec', F: wrapped('Final notes.txt'), EF: { F: data } }));
  pdf.catalog.set(PDFName.of('Names'), context.obj({ EmbeddedFiles: { Names: [PDFString.of('Notes'), file] } }));
  for (const uri of ['data:text/plain,Example', 'https://example.org/reference']) {
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 30, 30],
      A: { S: 'URI', URI: wrapped(uri) } })));
  }
  const result = await cleanPdfPrivacy(await pdf.save(), ['actions']);
  assert.deepEqual(result.before.attachments.examples, ['Final notes.txt']);
  assert.deepEqual(result.after.attachments, result.before.attachments);
  assert.deepEqual([result.before.actions.count, result.after.actions.count], [1, 0]);
  const output = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const links = output.getPage(0).node.Annots().asArray().map((ref) => output.context.lookup(ref));
  assert.deepEqual(links.map((link) => link.has(PDFName.of('A'))), [false, true]);
});
