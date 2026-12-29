import { graphemeExcerpt } from '../shared/text-segments.js';
import * as Y from 'yjs';
import { currentReviewPath, projectMaps, resolveCloudReviewAnchorOffsets, textReviewSourceId } from './project.js';
import { isFirstBibliographyEntryChange } from './bibliographyProposal.js';
import { sourceLineRange, sourceSpanForLines } from './sourceSyntax.js';

// Never map a proposal onto a different occurrence of the same words. Room
// positions follow inserts above the passage, just as they do during application.
export function liveProposalConflict(doc, change, anchor) {
  const { before } = change;
  const path = (change.kind === undefined && anchor && currentReviewPath(doc, anchor)) || change.path;
  const file = projectMaps(doc).files.get(path);
  if (!(file instanceof Y.Text)) return { missing: true };
  const first = isFirstBibliographyEntryChange(change);
  let position = 0;
  if (first) {
    const { type } = Y.createRelativePositionFromTypeIndex(file, 0);
    if (anchor && anchor.emptyFileIdentity !== type?.client + ':' + type?.clock) return { unlocated: true };
    if (!file.length) return null;
  }
  const source = file.toString();
  if (!first && anchor) {
    const target = resolveCloudReviewAnchorOffsets(doc, { ...anchor, path }, before.length);
    if (target && source.slice(target.from, target.to) === before) return null;
    const start = anchor.sourceId === textReviewSourceId(file) &&
      Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor.start), doc);
    if (start?.type !== file) return { unlocated: true };
    const end = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor.end), doc);
    // A deleted passage can leave both endpoints on the next untouched line.
    // That line is not evidence of what replaced the passage.
    if (end?.type !== file) return { unlocated: true };
    // After a restore and undo the same words can straddle a shortened range.
    // Recognize that ambiguity for the message only. Never re-anchor by spelling.
    if (end.index - start.index < before.length &&
        source.slice(Math.max(0, end.index - before.length), start.index + before.length).includes(before)) {
      return { unlocated: true };
    }
    if (end.index <= start.index) return {};
    position = start.index;
  } else if (!first) {
    // Older responses have no positions. Do not show an unrelated line as evidence.
    return source.includes(before) ? null : {};
  }
  const { fromLine: line } = sourceLineRange(source, position, position + 1);
  const { from, to } = sourceSpanForLines(source, line, line);
  const at = position - from;
  const text = source.slice(from, to);
  return { line, text: graphemeExcerpt(text, at - 90, at + 160, at, Math.min(text.length, at + 1)) };
}
