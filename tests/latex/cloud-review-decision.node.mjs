import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewOverview, matchesReviewDecisionReceipt, normalizeReviewDecision, remainingDecisionDrafts,
  reviewDecisionReceipt, reviewEndorsements, selectedReviewOption, validReviewDecisionEvent } from '../../src/latex/cloudReviewDecision.js';
import { normalizeReviewReplyConclusion } from '../../src/latex/structuredReviewReply.js';

const author = (id, name) => ({ id, kind: 'ai', mcpClient: { kind: 'oauth', name } });
const chat = author('chat-account', 'ChatGPT');
const claude = author('claude-account', 'Claude');
const common = { stance: 'agree', topic: 'Effect size', text: 'Keep the reported mean difference.' };
const topic = 'Significance';
const point = (option) => ({ stance: 'disagree', topic, text: option, option });
const reply = (id, actor, points, through = {}) => ({ id, actor, revision: 6, assistantTaskId: 3, body: 'Review notes',
  ...(points && { structuredReply: { summary: 'Review notes', points } }), ...through });

test('groups explicit conclusions and distinct alternatives without numbering separate approvals as separate reviewers', () => {
  const threads = { replies: [
    reply(6, chat, [common, point('Remove the statistic.')], { replyAuthorId: 'approval-one' }),
    reply(7, claude, [common, point('Keep the statistic with a note.')]),
    reply(8, chat, [common, point('Wait for the original output.')], { replyAuthorId: 'approval-two' }),
    reply(9, chat, [common, point('Different task.')], { assistantTaskId: 4 }),
    reply(10, claude, [common], { revision: 7 }),
  ] };
  const result = buildReviewOverview(threads, 6);
  assert.equal(result.taskId, 3);
  assert.equal(result.throughEventId, 8);
  assert.equal(result.reviewers.length, 2);
  assert.deepEqual(result.shared, [{ topic: 'effect size', text: common.text }]);
  assert.deepEqual(result.choices[0].options.map(({ reply, option }) => [reply.id, option]),
    [[8, 'Wait for the original output.'], [7, 'Keep the statistic with a note.']]);
  assert.equal(buildReviewOverview({ replies: [threads.replies[0], threads.replies[2]] }, 6), null);
});

test('does not infer agreement from legacy text or repeat a superseded structured statement', () => {
  const threads = { replies: [
    reply(6, chat, [common, point('Remove the statistic.')]), reply(7, claude, [common, point('Add a note.')]),
    reply(8, chat, undefined, { body: 'I changed my position. I will explain below.' }),
  ] };
  const result = buildReviewOverview(threads, 6);
  assert.equal(result.reviewers.length, 2);
  assert.deepEqual(result.shared, []);
  assert.deepEqual(result.choices, []);
  assert.equal(result.throughEventId, 8);
});

test('reports full agreement from current conclusions by distinct reviewers and keeps partial positions separate', () => {
  const first = reply(6, chat, undefined, { conclusion: 'Preserve the measured value.' });
  const typing = { conclusion: 'Preserve it with the recorded units.', position: 'agree', agreesWithReplyId: first.id };
  const second = reply(7, claude, undefined, typing);
  const overview = (replies) => buildReviewOverview({ replies }, 6);
  assert.deepEqual(overview([first, second]).shared, [{ topic: 'discussion', text: first.conclusion }]);
  assert.deepEqual(overview([first, { ...second, position: 'partial' }]).shared, []);
  assert.deepEqual(overview([first, { ...second, position: 'disagree', agreesWithReplyId: undefined }]).shared, []);
  assert.deepEqual(overview([first, second, { ...first, id: 8, conclusion: 'Wait for calibration.' }]).shared, []);
  assert.deepEqual(overview([first, second, { ...second, id: 8, revision: 7 }]).shared,
    [{ topic: 'discussion', text: first.conclusion }]);
  assert.equal(overview([first, { ...second, actor: chat, replyAuthorId: 'another-grant-for-chat' }]), null);
  const taskAssistant = { id: 'task-actor', kind: 'ai' };
  assert.equal(overview([{ ...first, actor: taskAssistant, replyAuthorId: 'task-grant-one' },
    { ...second, actor: taskAssistant, replyAuthorId: 'task-grant-two' }]), null);
});

test('keeps an endorsement attached to the exact quoted conclusion across corrections and different reviewers', () => {
  const comment = (id, actor, conclusion, attributes) => reply(id, actor, undefined, { threadId: 5, conclusion, ...attributes });
  const original = comment(6, chat, 'Include all sites.');
  const second = comment(7, claude, 'I support this selection.', { position: 'agree', agreesWithReplyId: 6 });
  const corrected = comment(8, chat, 'Count sites with complete records.');
  const observer = author('claude-account', 'Observer');
  const partial = comment(9, observer, 'Include all in the appendix.', { position: 'partial', agreesWithReplyId: 6 });
  const latest = comment(10, claude, 'Limit the sample.', { position: 'agree', agreesWithReplyId: 8 });
  const references = (...replies) => reviewEndorsements({ id: 5, replies });
  assert.deepEqual(references(original, second).get(7), { target: original, earlier: false });
  const all = references(original, second, corrected, partial, latest);
  assert.deepEqual(all.get(7), { target: original, earlier: true });
  assert.deepEqual(all.get(9), { target: original, earlier: true });
  assert.deepEqual(all.get(10), { target: corrected, earlier: false });
  const reset = comment(11, chat, undefined, { body: 'I withdraw my earlier proposal.' });
  assert.deepEqual(references(original, second, reset).get(7), { target: original, earlier: true });
  for (const changed of [{ revision: 7 }, { assistantTaskId: 9 }, { threadId: 11 }, { actor: observer }]) {
    assert.deepEqual(references(original, second, { ...corrected, ...changed }).get(7), { target: original, earlier: false });
  }
});

test('does not reconstruct an absent, ambiguous or out-of-scope endorsement from similar text', () => {
  const target = reply(6, chat, undefined, { threadId: 5, conclusion: 'Compare the sites.' });
  const response = reply(7, claude, undefined, { threadId: 5, conclusion: 'Compare the sites.', position: 'agree', agreesWithReplyId: 6 });
  const references = (...replies) => reviewEndorsements({ id: 5, replies });
  assert.equal(references(response).size, 0);
  for (const changed of [{ revision: 7 }, { assistantTaskId: 4 }, { threadId: 4 }, { actor: claude },
    { conclusion: undefined }, { actor: { id: 'person', role: 'owner' } }]) {
    assert.equal(references({ ...target, ...changed }, response).size, 0);
  }
  for (const changed of [{ agreesWithReplyId: undefined }, { agreesWithReplyId: 8 }, { position: 'disagree' },
    { position: 'partial', conclusion: undefined }]) {
    assert.equal(references(target, { ...response, ...changed }, { ...target, id: 8 }).size, 0);
  }
});

test('normalizes a bounded conclusion and rejects unsafe positions and agreement references', () => {
  assert.equal(normalizeReviewReplyConclusion({}), undefined);
  assert.deepEqual(normalizeReviewReplyConclusion({ conclusion: ' Confirm units. ', position: 'partial', agreesWithReplyId: 5 }),
    { conclusion: 'Confirm units.', position: 'partial', agreesWithReplyId: 5 });
  for (const input of [
    null, [], { position: 'agree' }, { conclusion: ' ' }, { conclusion: 'x'.repeat(121) }, { conclusion: 'Line\nbreak' },
    { conclusion: 'Bad\u202ereordering' }, { conclusion: 'Check.', position: 'uncertain' },
    { conclusion: 'Check.', agreesWithReplyId: 5 },
    { conclusion: 'Check.', position: 'disagree', agreesWithReplyId: 5 },
    { conclusion: 'Check.', position: 'agree', agreesWithReplyId: 1501 },
  ]) assert.equal(normalizeReviewReplyConclusion(input), null);
});

test('verifies the exact human decision receipt and prevents an AI or stale reference from masquerading as one', () => {
  const action = { type: 'decide', taskId: 3, threadId: 5, expectedRevision: 6, throughEventId: 8,
    previousDecisionId: 0, outcome: 'select', selectedReplyId: 7, pointIndex: 1, topic };
  const normalized = normalizeReviewDecision(action);
  const event = { id: 9, type: 'reply', threadId: 5, revision: 6, actor: { role: 'owner' }, body: 'Keep the statistic with a note.',
    reviewDecision: reviewDecisionReceipt(normalized) };
  assert.ok(validReviewDecisionEvent(event));
  assert.ok(matchesReviewDecisionReceipt(event, action));
  assert.equal(matchesReviewDecisionReceipt({ ...event, actor: chat }, action), false);
  assert.equal(matchesReviewDecisionReceipt({ ...event, revision: 7 }, action), false);
  assert.equal(matchesReviewDecisionReceipt({ ...event, id: 8 }, action), false);
  assert.equal(matchesReviewDecisionReceipt({ ...event, reviewDecision: { ...event.reviewDecision, pointIndex: 0 } }, action), false);
  assert.equal(normalizeReviewDecision({ ...action, outcome: 'custom', reason: 'Keep this.' }), null);
});

test('does not promote partial agreement and credits all reviewers of the same option', () => {
  const third = author('chat-account', 'Another client');
  const replies = [
    reply(6, chat, [common, point('Remove it.')]),
    reply(7, claude, [common, point('Add a note.')]),
    reply(8, third, [point('Add  a note.')]),
  ];
  const partial = buildReviewOverview({ replies }, 6);
  assert.equal(partial.reviewers.length, 3);
  assert.deepEqual(partial.shared, []);
  assert.deepEqual(partial.choices[0].options.map(option => option.authors.map(r => r.id)), [[6], [7, 8]]);
  replies.push(reply(9, third, [common]));
  const everyone = buildReviewOverview({ replies }, 6);
  assert.deepEqual(everyone.shared, [{ topic: 'effect size', text: common.text }]);
  assert.deepEqual(everyone.choices[0].options[1].authors.map(r => r.id), [7, 8]);
});

test('each writer can correct a topic, supplement a separate one or reset all their options', () => {
  const replies = [
    reply(6, chat, [common, { ...point('First.'), topic: 'ＳIGNIFICANCE' }, point('Correction.')]),
    reply(7, claude, [common, point('Ask the author.')]),
    reply(8, chat, [{ ...point('Move to the caption.'), topic: 'Figure' }]),
  ];
  const result = buildReviewOverview({ replies }, 6);
  assert.equal(result.choices[0].label, topic);
  assert.deepEqual(result.choices[0].options.map(o => [o.option, o.pointIndex]), [['Correction.', 2], ['Ask the author.', 1]]);
  replies.push(reply(9, chat, [{ stance: 'disagree', topic, text: 'Check again.' }]));
  assert.deepEqual(buildReviewOverview({ replies }, 6).choices, []);
  assert.equal(buildReviewOverview({ replies }, 6).shared.length, 1);
  replies.push(reply(10, chat, undefined, { structuredReply: { summary: 'Wait for more data.' } }));
  assert.deepEqual(buildReviewOverview({ replies }, 6).shared, []);
});

test('keeps the last decision for its task and revision after alternatives disappear', () => {
  const chosen = { id: 8, actor: { role: 'owner' }, revision: 6, reviewDecision: { taskId: 3, topic: 'significance' } };
  const replies = [
    reply(6, chat, [point('Remove it.')]), reply(7, claude, [point('Add a note.')]), chosen,
    reply(9, chat, undefined, { structuredReply: { summary: 'I withdraw.' } }),
    { ...chosen, id: 10, revision: 7 },
    { ...chosen, id: 11, reviewDecision: { ...chosen.reviewDecision, taskId: 9 } },
  ];
  const result = buildReviewOverview({ replies }, 6);
  assert.deepEqual(result.choices, []);
  assert.equal(result.topicLabels.get('significance'), topic);
  assert.equal(result.decisions.get('significance'), chosen);
});

test('only a matching confirmed human decision consumes its exact local draft', () => {
  const note = { taskId: 4, threadId: 1, expectedRevision: 6, topic: 'timing', throughEventId: 10,
    previousDecisionId: 8, reason: ' Wait for the lab notes. ' };
  const action = normalizeReviewDecision({ type: 'decide', outcome: 'custom', ...note });
  const receipt = { type: 'reply', id: 11, threadId: 1, revision: 6, body: action.reason, actor: { role: 'owner' },
    reviewDecision: reviewDecisionReceipt(action) };
  const others = [{ taskId: 7 }, { threadId: 2 }, { expectedRevision: 7 }, { topic: 'units' }, { reason: 'Different text.' },
    { throughEventId: 12 }, { previousDecisionId: 5 }].map(patch => ({ ...note, ...patch }));
  const drafts = [note, ...others];
  assert.deepEqual(remainingDecisionDrafts(drafts, action, receipt), others);
  assert.equal(remainingDecisionDrafts(drafts, action, { ...receipt, body: 'Another decision.' }), drafts);
  assert.equal(remainingDecisionDrafts(drafts, action, { ...receipt, revision: 7 }), drafts);
  assert.equal(remainingDecisionDrafts(drafts, { ...action, outcome: 'select' }, receipt), drafts);
});

test('only current, explicitly competing options get a nonselection record; backers, remarks and other issues do not', () => {
  const same = author('other', 'Independent');
  const log = [reply(1, chat, [point('Withdrawn')]), reply(2, chat, [common, point('Use   the appendix')]),
    reply(3, claude, [point('Include here')]), reply(4, same, [point('Use the appendix')]),
    reply(5, claude, [common])];
  const select = { topic: 'significance', selectedReplyId: 4, pointIndex: 0 };
  assert.deepEqual(selectedReviewOption(log, select), { body: 'Use the appendix', unselectedOptions: [{ replyId: 3, pointIndex: 0 }] });
  assert.equal(selectedReviewOption(log, { ...select, selectedReplyId: 1 }), null);
  assert.deepEqual(selectedReviewOption(log, { ...select, selectedReplyId: 3 }).unselectedOptions,
    [{ replyId: 2, pointIndex: 1 }, { replyId: 4, pointIndex: 0 }]);
  log.push(reply(6, claude));
  assert.deepEqual(selectedReviewOption(log, select).unselectedOptions, []);
});
