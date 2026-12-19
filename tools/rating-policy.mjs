// This is a publication threshold, not a requirement imposed by a search engine.
export const minimumRatings = 10;

export function validRating(rating) {
  return Number.isSafeInteger(rating?.count) && rating.count >= minimumRatings && rating.count <= 90 * 500 &&
    Number.isFinite(rating.value) && rating.value >= 1 && rating.value <= 5 &&
    Math.round(rating.value * 10) / 10 === rating.value;
}
