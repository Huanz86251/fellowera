import { webLocale } from '../app/web-locales.js';
import copy from './worksheet-update-copy.json' with { type: 'json' };

function worksheetCountText(locale) {
  const { id, tag } = webLocale(locale);
  const number = new Intl.NumberFormat(tag);
  const plural = new Intl.PluralRules(tag);
  return (key, count) => {
    const message = copy[id][key];
    const template = typeof message === 'string' ? message : message[plural.select(count)] ?? message.other;
    return template.replace('{count}', number.format(count));
  };
}

export function worksheetReviewCaption(locale, review) {
  const countText = worksheetCountText(locale);
  const parts = [
    countText('edits', review.edits.length),
    countText('conflicts', review.edits.filter(({ conflict }) => conflict).length),
    countText('added', review.appended.length),
    countText('removed', review.removals.length),
  ];
  if (review.moves?.length) parts.push(countText('moves', review.moves.length));
  return parts.join(' · ');
}

export function worksheetRemovalConfirmation(locale, count) {
  return worksheetCountText(locale)('confirmRemoval', count);
}
