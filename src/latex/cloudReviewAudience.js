export const reviewEventLimit = 1_500;
export const reviewCapacityResolutionAccept = 'application/vnd.fellowera.review-capacity-resolution.v1+json';

export const isReviewEventId = value => Number.isSafeInteger(value) && value > 0 && value <= reviewEventLimit;

// Withdrawals recorded outside the full journal have a separate range. The
// underlying event still orders them against later ordinary permission changes.
export const withdrawalAudienceId = eventId => reviewEventLimit + eventId;
export const journalAudienceId = value => value > reviewEventLimit ? value - reviewEventLimit : value;
export const isReviewAudienceId = (value, threadId) => isReviewEventId(threadId) && Number.isSafeInteger(value) &&
  isReviewEventId(journalAudienceId(value)) && journalAudienceId(value) >= threadId;
