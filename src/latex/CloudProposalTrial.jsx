import { useMemo, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { ReviewTrial, useReviewTrial } from './ReviewTrial.jsx';
import { cloudProposalTrialPlan } from './reviewProposal.js';
import { reviewTrialLocations } from './reviewTrialLocations.js';

export function CloudProposalTrial({ proposal, selectedIds, compiler, savedTrial, retainBuild }) {
  const { t, formatNumber } = useLanguage();
  const [request, setRequest] = useState(null);
  const revision = proposal.baseRevision;
  const compile = async (candidate, signal) => {
    retainBuild(null);
    if (savedTrial) return savedTrial.compile(candidate, revision, signal);
    const build = await compiler.compile(candidate, revision, signal);
    if (!signal.aborted && build?.result) retainBuild({ build, externalPackages: compiler.externalPackages, proposal, selectedIds });
    return build;
  };
  const trial = useReviewTrial(null, compile, compiler.currentBuild, undefined, {
    isCurrent: () => (savedTrial ?? compiler).isCurrent(revision),
    verify: savedTrial ? (signal) => savedTrial.verify(revision, signal) : undefined,
    resultScrollContainer: '.latex-cloud-review-dock, dialog',
    async prepare(signal) {
      const current = savedTrial ? await savedTrial.read(revision, signal) : compiler.readSavedProject(revision);
      const plan = cloudProposalTrialPlan(current, proposal.changes, selectedIds);
      if (!plan) throw new Error(t('当前没有可供编译的已核对云端版本 {revision} 草稿。',
        'A verified draft of cloud version {revision} is unavailable for compilation.', { revision: formatNumber(revision) }));
      return plan;
    },
  });
  const { review } = trial;
  const locations = useMemo(() => review?.trial.result ? reviewTrialLocations(review.plan, review.baseline, review.trial.result) : [], [review]);
  const selected = locations.find(({ row }) => row.id === request?.id) ?? locations[0];
  return <ReviewTrial trial={trial} plan={review?.plan} savedVersion={savedTrial ? { revision: formatNumber(revision) } : undefined}
    task={compiler.busy} stage={compiler.stage} compileProgress={compiler.progress}
    navigation={{ request, locations, selected, selectChange: (id) => setRequest({ id }) }} />;
}
