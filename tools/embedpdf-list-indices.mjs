function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Recheck the pinned EmbedPDF list selection shape.');
  return source.replace(before, () => after);
}

export function allowListSelectionIndices(source, file) {
  if (file.endsWith('/engine-services/dist/index.js')) {
    const write = 'const changed = this.writeFieldAfter(resolved.fieldObjectNumber, before, after);';
    const check = 'if (result.meta.changedWidgets.length === 0 && valuesEqual(valueOf(before.field), valueOf(result.field))) return {';
    const fallback = '...(value.widgetObjectNumber === void 0 ? { fallback: {';
    source = replaceOnce(source, write,
      'const selectionChanged = value.selectedIndices !== void 0 && listSelectionChanged(before, after);\n\t\t' +
      'if (value.selectedIndices !== void 0 && (selectionChanged || !valueEntriesEqual(before.valueEntry, after.valueEntry))) {\n\t\t\t' +
      'renewListNormalAppearances(this.runtime, docPtr, before.widgets, signal);\n\t\t}\n\t\t' +
      'const changed = this.writeFieldAfter(resolved.fieldObjectNumber, before, after, selectionChanged);');
    source = replaceOnce(source, check,
      'const selectionChanged = value.selectedIndices !== void 0 && listSelectionChanged(before.field, result.field);\n\t' +
      'if (!selectionChanged && result.meta.changedWidgets.length === 0 && valuesEqual(valueOf(before.field), valueOf(result.field))) return {');
    source = replaceOnce(source, fallback, '...(value.widgetObjectNumber === void 0 && value.selectedIndices === void 0 ? { fallback: {');
    return source + `

function listSelectionChanged(before, after) {
	return before.options.some((option, at) => option.selected !== after.options[at]?.selected);
}

// Native redraw can reuse a borrowed stream that a field's undo capture cannot restore.
function renewListNormalAppearances(runtime, docPtr, widgets, signal) {
	const { fn, mem } = runtime;
	for (const widget of widgets) {
		throwIfAborted(signal);
		if (!widget.page) continue;
		const stack = new CloseStack();
		const refused = () => new EngineError(EngineErrorCode.InvalidArg, "The list field appearance could not be isolated.");
		try {
			const page = fn.EPDFDoc_LoadPageByObjectNumber(docPtr, widget.page.objectNumber);
			if (!page) throw refused();
			stack.push(() => fn.FPDF_ClosePage(page));
			const annot = fn.EPDFPage_GetAnnotByObjectNumber(page, widget.objectNumber);
			if (!annot) throw refused();
			stack.push(() => fn.FPDFPage_CloseAnnot(annot));
			const appearance = fn.FPDFAnnot_GetValueType(annot, "AP");
			if (appearance === 0 && !fn.FPDFAnnot_HasKey(annot, "AP")) continue;
			if (appearance === 9) {
				const alternateModes = fn.EPDFAnnot_GetAvailableAppearanceModes(annot) & 6;
				if (alternateModes || !fn.EPDFAnnot_RemoveKey(annot, "AP")) throw refused();
			} else if (appearance !== 6 || !withUtf16String(mem, "q Q", (text) => fn.FPDFAnnot_SetAP(annot, 0, text))) {
				throw refused();
			}
		} finally { stack.close(); }
	}
}
`;
  }
  if (/\/schema-[^/]+\.js$/.test(file)) {
    const field = '\tselectedValues: z.array(z.string()).optional()';
    const choice = '\tvalue.selectedValues\n].filter((set) => set !== void 0).length === 1, { message: "exactly one of value, checked or selectedValues" })';
    source = replaceOnce(source, field, field + ',\n\tselectedIndices: z.array(z.number().int().nonnegative()).optional()');
    return replaceOnce(source, choice, choice.replace('value.selectedValues\n', 'value.selectedValues,\n\tvalue.selectedIndices\n')
      .replace('checked or selectedValues', 'checked, selectedValues or selectedIndices'));
  }
  if (/\/Change-[^/]+\.js$/.test(file)) {
    const write = 'function fieldValueWriteOf(field, value) {';
    source = replaceOnce(source, write, write + '\n\tif (value.selectedIndices !== void 0) return choiceOfIndices(field, value);');
    const noOp = '\t\tcase "choice":\n\t\t\tif (field.kind === "combobox") return write.values.length';
    source = replaceOnce(source, noOp, noOp.replace('\n\t\t\t', '\n\t\t\tif (write.indices !== void 0) return field.options.every((option, index) => option.selected === write.indices.includes(index));\n\t\t\t'));
    const predict = 'return redrawn(choiceFieldWith(field, write.values), current);';
    source = replaceOnce(source, predict, 'return redrawn(choiceFieldWith(field, write.values, write.indices), current);');
    // fieldAfterReset normally matches only the first row for each export
    // code. Match the occurrence counts used by the reset review.
    const reset = 'return redrawn(choiceFieldWith(field, values), current);';
    source = replaceOnce(source, reset, `if (field.kind === "listbox" && field.multiSelect && new Set(values).size < values.length) {
				const counts = new Map();
				for (const code of values) counts.set(code, (counts.get(code) ?? 0) + 1);
				const indices = [];
				field.options.forEach(({ value }, index) => {
					const count = counts.get(value);
					if (count) {
						indices.push(index);
						counts.set(value, count - 1);
					}
				});
				if (indices.length !== values.length) throw notReset(field);
				return redrawn(choiceFieldWith(field, values, indices), current);
			}
			` + reset);
    const match = 'function choiceFieldWith(field, values) {\n\tconst matched = choiceMatches(field, values) ? matchedIndexes(field.options, values) : [];';
    return replaceOnce(source, match, `function choiceOfIndices(field, selection) {
	const { selectedIndices: indices, selectedValues, value, checked, widgetObjectNumber } = selection;
	if (field.kind !== "listbox" || !Array.isArray(indices) || [selectedValues, value, checked, widgetObjectNumber].some((other) => other !== void 0)) {
		throw invalidValue("exact list selection takes only row indices for a list field");
	}
	if (indices.length > 1 && !field.multiSelect) throw invalidValue("the list field takes one choice");
	const ordered = [...indices].sort((left, right) => left - right);
	if (ordered.some((index, at) => !Number.isSafeInteger(index) || index < 0 || index >= field.options.length || index === ordered[at - 1])) {
		throw invalidValue("the selected list rows no longer match the field");
	}
	return { kind: "choice", indices: ordered, values: ordered.map((index) => field.options[index].value) };
}
function choiceFieldWith(field, values, indices) {
	const matched = indices ?? (choiceMatches(field, values) ? matchedIndexes(field.options, values) : []);`);
  }
}
