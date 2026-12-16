import { openCompiledPdf } from './compiledPdf.js';
import { findReviewText, reviewSourceLine } from './reviewTrialLocations.js';

export async function locateInsertionTrial(plan, trial, signal) {
  const problem = trial?.issues?.find(({ severity }) => severity === 'error');
  if (problem || !trial?.result) return { problem: problem ?? { path: plan.path, line: plan.line } };
  const lines = plan.content.source.split('\n');
  for (let offset = 0; offset < lines.length; offset++) {
    if (!lines[offset].trim()) continue;
    const target = reviewSourceLine(trial.result, plan.path, plan.line + offset);
    if (target) {
      const withinPage = target.pages.length === 1 ? target.pages[0].page : undefined;
      return { verified: trial, previewTarget: { ...target, withinPage, revealLeadingWord: true } };
    }
  }
  if (plan.printedPhrase) {
    const pdf = openCompiledPdf(trial.result.pdf, signal);
    try {
      await pdf.info;
      const page = await findReviewText(pdf, plan.printedPhrase, signal);
      if (page) return { verified: trial, previewTarget: {
        pages: [{ page, phrase: plan.printedPhrase }], withinPage: page, revealLeadingWord: true,
      } };
    } finally { pdf.close(); }
  }
  return { problem: { path: plan.path, line: plan.line, unprinted: true } };
}
