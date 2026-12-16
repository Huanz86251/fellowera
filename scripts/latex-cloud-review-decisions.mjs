import { reviewDecisionReceipt, selectedReviewOption } from '../src/latex/cloudReviewDecision.js';
import { reviewEventRows } from './latex-review-archive-storage.mjs';

function refuse(code) {
  throw Object.assign(new Error(code), { code });
}

export function prepareReviewDecisions(db) {
  const taskById = db.prepare('SELECT actor_id, waiting_task, canceled_at FROM latex_ai_tasks WHERE project_id = ? AND task_id = ?');
  const latestAiReply = db.prepare(`SELECT event_id FROM ${reviewEventRows}
    WHERE project_id = ? AND thread_id = ? AND actor_id = ? AND type = 'reply'
      AND json_extract(event_frame, '$.revision') = ? ORDER BY event_id DESC LIMIT 1`);
  const currentReplies = db.prepare(`SELECT entry.event_id, writer.actor, details.reply
    FROM ${reviewEventRows} AS entry
    JOIN latex_mcp_review_reply_writers AS writer USING (project_id, event_id)
    LEFT JOIN latex_mcp_review_reply_details AS details USING (project_id, event_id)
    WHERE entry.project_id = ? AND entry.thread_id = ? AND entry.actor_id = ? AND entry.type = 'reply'
      AND entry.event_id <= ? AND json_extract(entry.event_frame, '$.revision') = ? ORDER BY entry.event_id`);
  const latestDecision = db.prepare(`SELECT event_id FROM ${reviewEventRows}
    WHERE project_id = ? AND thread_id = ? AND type = 'reply'
      AND json_extract(event_frame, '$.reviewDecision.taskId') = ?
      AND json_extract(event_frame, '$.reviewDecision.topic') = ?
      AND json_extract(event_frame, '$.revision') = ? ORDER BY event_id DESC LIMIT 1`);

  function requireReviewer(project, projectId, accountId, action) {
    const task = taskById.get(projectId, action.taskId);
    if (!task || !JSON.parse(task.waiting_task).threadIds.includes(action.threadId)) refuse('review-thread-missing');
    if (project.owner_id !== accountId && task.actor_id !== accountId) refuse('edit-access-required');
    return task;
  }

  function* optionHistory(projectId, aiActor, { threadId, throughEventId, expectedRevision }) {
    for (const row of currentReplies.iterate(projectId, threadId, aiActor, throughEventId, expectedRevision)) {
      yield { id: row.event_id, actor: JSON.parse(row.actor), structuredReply: row.reply && JSON.parse(row.reply) };
    }
  }

  function record(projectId, action, task) {
    if (task.canceled_at) refuse('review-state-conflict');
    const { threadId, taskId, expectedRevision, topic } = action;
    const aiActor = 'ai-task:' + taskId;
    if (latestAiReply.get(projectId, threadId, aiActor, expectedRevision)?.event_id !== action.throughEventId ||
        (latestDecision.get(projectId, threadId, taskId, topic, expectedRevision)?.event_id ?? 0) !== action.previousDecisionId) {
      refuse('review-state-conflict');
    }
    const result = action.outcome === 'custom' ? { body: action.reason } :
      selectedReviewOption(optionHistory(projectId, aiActor, action), action);
    if (!result) refuse('review-state-conflict');
    const details = { reviewDecision: reviewDecisionReceipt(action) };
    if (result.unselectedOptions?.length) details.unselectedOptions = result.unselectedOptions;
    return { action: { type: 'reply', threadId, body: result.body }, details };
  }

  return { requireReviewer, record };
}
