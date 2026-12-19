const transferStages = new Set(['attachments', 'runtime-download', 'font-assets', 'packages', 'bibliography-assets']);
const rerunProgress = /^Rerun ([1-9]\d*)\/([1-9]\d*)\.\.\.$/u;

export function createCompileControlProgress(engine) {
  const busytex = engine === 'pdflatex' || engine === 'lualatex';
  let observedPasses = 0;
  let lastRerun = null;
  let companion = false;

  return (stage, detail) => {
    if (stage === 'companion' || stage === 'compiling') companion = stage === 'companion';
    if (stage === 'mount' || stage === 'loading' || stage === 'companion' || stage === 'compiling') lastRerun = null;

    if (transferStages.has(stage) && Number.isSafeInteger(detail?.value) && detail.value >= 0) {
      const { value, max } = detail;
      const assetNames = stage !== 'attachments' && !detail.downloadComplete && Array.isArray(detail.assetNames)
        ? detail.assetNames.filter(file => typeof file === 'string' && /^[a-z0-9][a-z0-9_.-]{0,128}$/iu.test(file)) : [];
      return { stage, pass: null, value, ...(assetNames.length && { assetNames }), max: Number.isSafeInteger(max) && max > 0 && value <= max ? max : undefined };
    }
    if (stage !== 'compile') return { stage, pass: null };
    if (detail === 'Building bibliography…') return { stage: 'bibliography', pass: null };
    if (!busytex || companion) return { stage, pass: null };

    if (detail === `Running ${engine}...`) {
      lastRerun = 0;
      return { stage, pass: ++observedPasses };
    }
    const rerun = typeof detail === 'string' && rerunProgress.exec(detail);
    if (lastRerun === null || !rerun || rerun[0] !== detail) return { stage, pass: null };
    const ordinal = Number(rerun[1]);
    const ceiling = Number(rerun[2]);
    // The worker can extend this budget or finish early. Count observed starts across native calls.
    if (!Number.isSafeInteger(ceiling) || ordinal > ceiling || ordinal <= lastRerun) return { stage, pass: null };
    lastRerun = ordinal;
    return { stage, pass: ++observedPasses };
  };
}
