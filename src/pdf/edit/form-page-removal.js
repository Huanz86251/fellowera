const nativeObject = (ref) => ref?.kind === 'objectNumber' && Number.isSafeInteger(ref.objectNumber) && ref.objectNumber > 0;

export function mayRemovePageFormPlacements(document, designAllowed) {
  return designAllowed && document.security.allows('doc.forms.modify');
}

export function formsTargetingDeletedPages(form, removed) {
  if (form?.formKind !== 'acroform' || form.needsAppearances || form.calculationOrder.length || !removed.every(nativeObject)) return [];
  const pages = new Set(removed.map(({ objectNumber }) => objectNumber));
  return form.fields.flatMap((field) => {
    if (field.kind !== 'text' || field.origin !== 'acroform' || field.readOnly || field.password || field.multiline || field.comb ||
        field.groupId || field.actions && Object.keys(field.actions).length || !nativeObject(field.ref)) return [];
    const widgets = field.widgets.map(({ ref, page }) => nativeObject(ref) && nativeObject(page) &&
      nativeObject(ref.page) && ref.page.objectNumber === page.objectNumber ? ref : null);
    if (widgets.some((ref) => !ref)) return [];
    const removedWidgets = widgets.filter(({ page }) => pages.has(page.objectNumber));
    if (!removedWidgets.length) return [];
    return [{ field: field.ref, name: field.name, widgets, ops: removedWidgets.length === widgets.length
      ? [{ type: 'forms.delete', field: field.ref, expect: { kind: 'text', readOnly: false } }]
      : removedWidgets.map((widget) => ({ type: 'forms.deleteWidget', widget })) }];
  });
}

export function confirmedFormRemovalOps(candidates, confirmed) {
  const fields = new Set(confirmed);
  return candidates.flatMap(({ field, ops }) => fields.has(field.objectNumber) ? ops : []);
}
