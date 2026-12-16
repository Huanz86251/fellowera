function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Recheck the pinned EmbedPDF radio widget shape.');
  return source.replace(before, () => after);
}

export function allowRadioWidgetReference(source, file) {
  if (file.endsWith('/engine-services/dist/index.js')) {
    const fallback = `fallback: {
				kind: "value",
				fields: [{
					objectNumber: before.objectNumber,
					before: valueOf(before.field),
					left: valueOf(result.field)
				}]
			}`;
    return replaceOnce(source, fallback,
      '...(value.widgetObjectNumber === void 0 ? { ' + fallback + ' } : {})');
  }
  if (/\/schema-[^/]+\.js$/.test(file)) {
    const fields = 'const FormFieldValueSchema = z.object({\n\tvalue: z.string().nullable().optional(),';
    const rule = '].filter((set) => set !== void 0).length === 1, { message: "exactly one of value, checked or selectedValues" });';
    source = replaceOnce(source, fields, fields + '\n\twidgetObjectNumber: z.number().int().positive().optional(),');
    return replaceOnce(source, rule, rule.slice(0, -1) +
      '.refine((value) => value.widgetObjectNumber === void 0 || typeof value.value === "string");');
  }
  if (/\/Change-[^/]+\.js$/.test(file)) {
    const write = 'function fieldValueWriteOf(field, value) {';
    source = replaceOnce(source, write, write + `
	if (value.widgetObjectNumber !== void 0) {
		const target = field.kind === "radio" ? field.widgets.findIndex((widget) =>
			widget.objectNumber === value.widgetObjectNumber && widget.exportValue === value.value &&
			widget.onState && widget.onState !== "Off") : -1;
		if (target < 0) throw invalidValue("The selected radio button no longer matches the field.");
		return { kind: "toggle", state: field.widgets[target].onState, target };
	}`);
    const target = 'const target = field.widgets.findIndex((widget) => widget.onState === write.state);';
    return replaceOnce(source, target, 'const target = write.target ?? field.widgets.findIndex((widget) => widget.onState === write.state);');
  }
}
