export function fixedFormCalculationConflicts(dependencies, selected) {
  if (!selected.size) return [];
  const conflicts = [];
  for (const { target, inputs } of dependencies ?? []) {
    if (selected.has(target)) continue;
    const selectedInputs = inputs.filter((input) => selected.has(input));
    if (selectedInputs.length) conflicts.push({ target, inputs: selectedInputs });
  }
  return conflicts;
}
