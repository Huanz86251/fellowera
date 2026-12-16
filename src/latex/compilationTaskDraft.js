import { validReviewTaskMode } from './structuredReviewReply.js';
import { isRoomHistoryId } from './accountCheckpoint.js';
import { resolveCloudReviewAnchor } from './project.js';

const positive = (value) => Number.isSafeInteger(value) && value > 0;

export function validCompileThread(marker) {
  return Boolean(marker && Object.keys(marker).length === 3 && positive(marker.threadId) &&
    positive(marker.revision) && isRoomHistoryId(marker.historyId));
}

export function compileThreadMatches(marker, thread, historyId, revision, doc) {
  if (!validCompileThread(marker) || marker.historyId !== historyId || marker.revision !== revision ||
      thread?.id !== marker.threadId || thread.revision !== revision || thread.actor?.kind === 'ai' ||
      !(thread.actor?.role === 'owner' || thread.actor?.role === 'editor') ||
      thread.state?.type === 'resolve' || !thread.anchor?.sourceId) return false;
  const range = resolveCloudReviewAnchor(doc, thread.anchor);
  return range?.from === thread.anchor.from && range.to === thread.anchor.to;
}

export function isCompileTaskAction(marker, action) {
  return action?.type === 'create' && validReviewTaskMode(action.mode) &&
    Object.keys(action).length === 4 + Number(action.mode !== undefined) && action.revision === marker.revision &&
    action.threadIds?.length === 1 && action.threadIds[0] === marker.threadId &&
    action.useLatestIfUnchanged === undefined && action.sourceRange === undefined && action.decisionDelegateThreadId === undefined;
}
