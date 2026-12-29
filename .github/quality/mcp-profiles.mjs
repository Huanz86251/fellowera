// Exercise the catalogue clients see before choosing a read operation.
import assert from 'node:assert/strict';

const account = { listProjects: 'list_projects', listTemplates: 'list_templates', getConnectionInfo: 'get_connection_info' };
const tasks = { listTasks: 'list_review_tasks', listReviewUpdates: 'list_review_updates', readTask: 'get_task', readSource: 'read_review_source' };
const files = { listFiles: 'list_files', overview: 'get_overview', outline: 'get_outline', readFile: 'read', lookupLabel: 'lookup' };
const sourceTools = { ...files, readManuscript: 'get_manuscript', readCompile: 'get_compile' };
const commentTools = { ...tasks, listComments: 'list_comments', readComment: 'get_comment' };

export async function verifyProfiles(connect, ajv) {
  for (const [profile, operations, domains = []] of [
    ['assigned-task', { listTasks: tasks.listTasks, readSource: tasks.readSource }],
    ['selected-files', files],
    ['review', { ...account, ...tasks }],
    ['comments', { ...account, ...commentTools }, ['comments']],
    ['source', { ...account, ...sourceTools }, ['source']],
    ['combined', { ...account, ...sourceTools, ...commentTools, readCitation: 'read_review_citation' }, ['source', 'comments', 'all']],
  ]) {
    const expected = Object.values(operations);
    const handlers = Object.fromEntries(Object.keys(operations).map(key => [key, () => assert.fail(key)]));
    const query = 'orchard 🌳';
    const match = { path: 'main.tex', from: 0, to: query.length, excerpt: query, excerptOffset: 0 };
    const page = { projectId: 'sample', revision: 7, matches: [match], nextCursor: null };
    if (domains.length) {
      expected.push('search');
      handlers.search = {
        source: domains.includes('source'), comments: domains.includes('comments'),
        // The account service defaults to saved source when in is omitted.
        read({ in: domain = 'source', query: text }) {
          assert.equal(text, query);
          if (!domains.includes(domain)) throw Object.assign(new Error('Unavailable domain'), { code: 'access-denied' });
          return page;
        },
      };
    }
    const client = await connect(profile, handlers);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), expected.sort(), profile);
    const instructions = client.getInstructions();
    for (const name of instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) {
      assert(expected.includes(name), profile + ' recommends absent ' + name);
    }
    assert.equal(instructions.includes('get_overview'), Boolean(operations.overview), profile);
    assert.equal(instructions.includes('in="comments"'), domains.includes('comments'), profile);
    if (!domains.length) continue;

    const accepts = ajv.compile(tools.find(tool => tool.name === 'search').inputSchema);
    const pageArgs = { query, in: domains.at(-1), expectedRevision: 1 };
    assert.equal(accepts({ ...pageArgs, cursor: 'next' }), domains.includes('comments'), profile);
    const sourceCursor = { path: 'main.tex', offset: 1, key: 'b'.repeat(64) };
    assert.equal(accepts({ ...pageArgs, cursor: sourceCursor }), domains.includes('source'), profile);
    for (const domain of [undefined, 'source', 'comments', 'all']) {
      const args = { query, ...(domain && { in: domain }) };
      assert.equal(accepts({ ...args, cursor: 'previous' }), false);
      const advertised = accepts(args);
      const result = await client.callTool({ name: 'search', arguments: args });
      const label = profile + ' search ' + (domain ?? 'without in');
      assert.equal(advertised, !result.isError, label);
      assert.equal(advertised, domains.includes(domain ?? 'source'), label);
      if (advertised) {
        assert.deepEqual(result.structuredContent, page);
        assert.deepEqual(JSON.parse(result.content[0].text), page);
      } else assert.equal(result.structuredContent?.error, 'access-denied', label);
    }
  }
  console.log('Verified six read profiles and twelve search inputs with the MCP SDK.');
}
