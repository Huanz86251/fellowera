export const latexThemeKey = 'strata.latex.theme.v1';
export const latexThemeOptions = ['system', 'light', 'dark'];

export function readLatexTheme() {
  try {
    const choice = localStorage.getItem(latexThemeKey);
    if (latexThemeOptions.includes(choice)) return choice;
  } catch { /* The browser can still follow its current color preference. */ }
  return 'system';
}

export function applyLatexTheme(choice) {
  const { dataset } = document.documentElement;
  if (choice === 'system') delete dataset.latexTheme;
  else dataset.latexTheme = choice;
}

export function saveLatexTheme(choice) {
  try { localStorage.setItem(latexThemeKey, choice); }
  catch { /* Keep the live choice when storage is unavailable. */ }
}
