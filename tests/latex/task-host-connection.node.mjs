import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import { antigravityTaskTokenHint } from '../../src/latex/taskHostSetupCopy.js';

const apiOrigin = 'https://api.workbench.test:4971';
globalThis.__STRATA_LATEX_ACCOUNT_API_ORIGIN__ = apiOrigin;
globalThis.location = new URL('https://workbench.test/latex/');
const { projectHostConnection, reviewHostPrompt, taskHostConnection } = await import('../../src/latex/taskHostConnection.js');
delete globalThis.__STRATA_LATEX_ACCOUNT_API_ORIGIN__;

test('writes secret-free Codex, Claude, Antigravity and Gemini setups for the configured HTTPS account API', async () => {
  const projectId = 'project-alpha_2';
  const taskId = 17;
  const fingerprint = createHash('sha256').update(`${projectId}:${taskId}`).digest('hex').slice(0, 16);
  const name = `fellowera-${fingerprint}`;
  const variable = `FELLOWERA_TASK_${fingerprint.toUpperCase()}`;
  const endpoint = apiOrigin + '/api/latex/mcp';
  const headers = { Authorization: 'Bearer ${' + variable + '}' };
  const { serverName, environmentVariable, profiles } = await taskHostConnection(projectId, taskId);
  assert.equal(serverName, name);
  assert.equal(environmentVariable, variable);
  assert.deepEqual(Object.keys(profiles), ['codex', 'claude', 'antigravity', 'gemini']);
  assert.deepEqual(profiles.codex, { label: 'Codex CLI', path: '~/.codex/config.toml', config: [
    `[mcp_servers.${name}]`, `url = "${endpoint}"`, `bearer_token_env_var = "${variable}"`,
  ].join('\n') });
  assert.equal(profiles.claude.label, 'Claude Code');
  assert.equal(profiles.claude.path, '.mcp.json');
  assert.deepEqual(JSON.parse(profiles.claude.config), { mcpServers: { [name]: { type: 'http', url: endpoint, headers } } });
  assert.equal(profiles.antigravity.label, 'Antigravity CLI');
  assert.equal(profiles.antigravity.path, '~/.gemini/config/mcp_config.json');
  assert.equal(profiles.antigravity.tokenPlaceholder, 'YOUR_FELLOWERA_TASK_TOKEN');
  assert.deepEqual(JSON.parse(profiles.antigravity.config), {
    mcpServers: { [name]: { serverUrl: endpoint, headers: { Authorization: 'Bearer YOUR_FELLOWERA_TASK_TOKEN' } } },
  });
  assert.equal(profiles.gemini.label, 'Gemini CLI');
  assert.equal(profiles.gemini.path, '~/.gemini/settings.json');
  assert.deepEqual(JSON.parse(profiles.gemini.config), { mcpServers: { [name]: { httpUrl: endpoint, headers } } });
  assert.doesNotMatch(JSON.stringify(profiles), /fe_task_|https:\/\/workbench\.test/u);
});

test('keeps the same placeholder and alias for one task and separates nearby project and task IDs', async () => {
  const scopes = [['project-a', 7], ['project-a', 7], ['project-a', 8], ['project_a', 7], ['PROJECT-A', 7]];
  const [first, same, nextTask, otherProject, otherCase] = await Promise.all(scopes.map((scope) => taskHostConnection(...scope)));
  assert.deepEqual(same, first);
  const distinct = [first, nextTask, otherProject, otherCase];
  assert.equal(new Set(distinct.map(({ environmentVariable }) => environmentVariable)).size, 4);
  for (const { serverName, environmentVariable, profiles } of distinct) {
    assert.match(environmentVariable, /^FELLOWERA_TASK_[A-F0-9]{16}$/u);
    const [alias] = Object.keys(JSON.parse(profiles.gemini.config).mcpServers);
    assert.equal(alias, 'fellowera-' + environmentVariable.slice('FELLOWERA_TASK_'.length).toLowerCase());
    assert.equal(serverName, alias);
  }
});

test('uses a visible manual Antigravity token replacement instruction in all workbench languages', () => {
  const placeholder = 'YOUR_FELLOWERA_TASK_TOKEN';
  const english = antigravityTaskTokenHint('en', placeholder);
  for (const locale of webLocales) {
    const text = antigravityTaskTokenHint(locale.tag, placeholder);
    assert.ok(text.includes('headers.Authorization'), locale.id);
    assert.equal(text.split(placeholder).length, 2, locale.id);
    if (locale.id !== 'en') assert.notEqual(text, english, locale.id);
  }
  assert.equal(antigravityTaskTokenHint('unsupported', placeholder), english);
});

test('rejects invalid and unsafe host setup identifiers', async () => {
  for (const projectId of [null, '', 'a/b', 'p\n[mcp_servers.other]', 'x'.repeat(129)]) {
    await assert.rejects(taskHostConnection(projectId, 1), TypeError);
  }
  for (const taskId of [null, '1', 0, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(taskHostConnection('project', taskId), TypeError);
  }
});

test('asks for an explicit project task before claim and keeps the single-task prompt scoped', async () => {
  const project = await projectHostConnection('project-alpha_2');
  const task = await taskHostConnection('project-alpha_2', 17);
  assert.notEqual(project.serverName, task.serverName);
  assert.deepEqual(Object.keys(project.profiles), ['codex', 'claude', 'gemini']);
  const projectPrompt = reviewHostPrompt('en', project.serverName);
  const taskPrompt = reviewHostPrompt('en', task.serverName, 17);
  assert.match(projectPrompt, /First call list_review_tasks.*ask me to choose, and stop without claiming anything/u);
  assert.match(projectPrompt, /Continue only with the task I explicitly named if its ID is in the returned list/u);
  assert.match(projectPrompt, /numeric taskId to every task tool call.*returned task.id matches that ID/u);
  const chinesePrompt = reviewHostPrompt('zh', project.serverName);
  assert.match(chinesePrompt, /先调用 list_review_tasks。.*明确指定.*数字 taskId/u);
  assert.equal(reviewHostPrompt('zh-Hans', project.serverName), chinesePrompt);
  for (const locale of ['ar', 'fr', 'zh-Hant', 'unsupported']) {
    assert.equal(reviewHostPrompt(locale, project.serverName), projectPrompt);
    assert.equal(reviewHostPrompt(locale, task.serverName, 17), taskPrompt);
  }
  assert.match(taskPrompt, /for review task 17.*returned task.id is 17/u);
  assert.doesNotMatch(taskPrompt, /list_review_tasks|numeric taskId/u);
  for (const [prompt, { serverName }] of [[projectPrompt, project], [taskPrompt, task]]) {
    assert.ok(prompt.includes(serverName));
    assert.match(prompt, /awaiting a human decision, report its status and stop/u);
    assert.match(prompt, /list_review_evidence.*read_review_evidence/u);
    assert.match(prompt, /task.mode.*comments.*post_review_reply only.*propose.*submit_review_proposal/u);
    assert.match(prompt, /same operationId and exact input/u);
    assert.doesNotMatch(prompt, /Bearer|FELLOWERA_|\{(?:server|task)\}/u);
  }
});
