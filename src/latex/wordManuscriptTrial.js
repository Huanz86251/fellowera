import { readPrintedPage } from '../pdf/text-accents.js';
import { openCompiledPdf } from './compiledPdf.js';
import { locateInsertionTrial } from './preparedInsertTrial.js';
import { longtableColumnError } from './tableInsertion.js';
import { pdfLineRegions } from './synctex.js';
import { wordTrialPackagePlan } from './wordManuscript.js';
import { locateWordTableReview, wordWidthIssue } from './wordTableReview.js';

function overflowBoxes(log = '') {
  return (log.match(/^Overfull \\vbox \([\d.]+pt too high\)[^\r\n]*/gm) ?? []).map((line) => line.trim());
}

function addedOverflow(log, baseline) {
  const prior = overflowBoxes(baseline);
  return overflowBoxes(log).find((warning) => {
    const at = prior.indexOf(warning);
    if (at < 0) return true;
    prior.splice(at, 1);
    return false;
  });
}

const printable = (value) => value.normalize('NFKC').toLowerCase().replace(/[\s\u00ad]/gu, '').replace(/[‐‑–]/g, '-');

async function tableReview(plan, result, anchor, signal) {
  if (!anchor) return {};
  const pdf = openCompiledPdf(result.pdf, signal);
  try {
    const review = await locateWordTableReview(plan, result, anchor, pdf, signal);
    return { review, ...(review?.target && { previewTarget: review.target }) };
  } catch {
    signal.throwIfAborted();
    return {};
  } finally { pdf.close(); }
}

async function missingRowAnchor(plan, result, signal) {
  const keys = plan.tables.flatMap((table) => table.anchors);
  if (!keys.length) return null;
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  const preceding = Object.values(plan.current.files).filter((file) => typeof file === 'string').join('\n');
  const pending = new Set(keys.filter((key) => counts.get(key) === 1 && !preceding.includes(key)));
  if (!pending.size) return null;
  const pdf = openCompiledPdf(result.pdf, signal);
  try {
    const { total } = await pdf.info;
    const lines = plan.tables.flatMap(({ line, last }) => Array.from({ length: last - line + 1 }, (_, index) => line + index));
    const likely = new Set(pdfLineRegions(result.map, plan.path, lines).map(({ page }) => page).filter((page) => page <= total));
    const order = new Set([...likely, ...Array.from({ length: total }, (_, index) => index + 1)]);
    for (const number of order) {
      if (!pending.size) break;
      signal.throwIfAborted();
      const page = await pdf.page(number);
      const viewport = page.getViewport({ scale: 1 });
      const { items } = await readPrintedPage(page);
      const visible = items.filter(({ transform, width, height }) => {
        if (!transform) return false;
        const [a, b, c, d, x, y] = transform;
        const advance = width / (Math.hypot(a, b) || 1);
        const rise = height / (Math.hypot(c, d) || 1);
        return [[0, 0], [advance, 0], [0, rise], [advance, rise]].every(([u, v]) => {
          const [left, top] = viewport.convertToViewportPoint(x + a * u + c * v, y + b * u + d * v);
          return left >= -1 && left <= viewport.width + 1 && top >= -1 && top <= viewport.height + 1;
        });
      });
      const printed = printable(visible.map(({ str }) => str).join(''));
      for (const key of pending) if (printed.includes(printable(key))) pending.delete(key);
    }
    return pending.values().next().value ?? null;
  } finally { pdf.close(); }
}

export async function reviewWordTrial(plan, compile, signal, baselineLog) {
  const trial = await compile(plan.draft, signal);
  const transcript = { failureLog: trial?.log, failureLogTruncated: trial?.logTruncated };
  const fatal = trial?.issues?.find(({ severity }) => severity === 'error');
  if (fatal) {
    const fullWidth = !plan.fullWidth && plan.tables.some((table) =>
      table.paged && longtableColumnError(fatal, plan.path, table.line, table.last));
    const packageTrial = !fullWidth && fatal.packageRepair && wordTrialPackagePlan(plan, fatal.packageRepair);
    return { problem: fullWidth ? { ...fatal, recovery: 'full-width' } : fatal, ...transcript,
      ...(packageTrial ? { packageTrial } : {}) };
  }
  if (!trial?.result || !plan.tables.length) return locateInsertionTrial(plan, trial, signal);
  const width = wordWidthIssue(plan, trial.issues);
  if (width) return { problem: width.problem, inspection: trial.result, ...transcript,
    ...await tableReview(plan, trial.result, width.anchor, signal) };
  const canPaginate = plan.tables.some(({ paged }) => !paged);
  const recovery = canPaginate ? 'paginate' : plan.tables.some(({ width }) => width === 'word') ? 'fit-columns' : undefined;
  if (overflowBoxes(trial.log).length) {
    const baseline = baselineLog ?? (await compile(plan.current, signal))?.log ?? '';
    if (addedOverflow(trial.log, baseline)) {
      return { problem: { path: plan.path, line: plan.tables[0].line, tableOverflow: true, recovery }, ...transcript };
    }
  }
  const missing = await missingRowAnchor(plan, trial.result, signal);
  if (missing) {
    const related = plan.tables.find(({ anchors }) => anchors.includes(missing));
    return { problem: { path: plan.path, line: related.line, missingRow: missing, recovery }, ...transcript };
  }
  const location = await tableReview(plan, trial.result, plan.reviewAnchor, signal);
  return location.review ? { verified: trial, ...location } : locateInsertionTrial(plan, trial, signal);
}
