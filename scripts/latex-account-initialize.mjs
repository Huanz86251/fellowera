import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { blankLatexAccountStarter } from './latex-account-starter.mjs';
import { openLatexCloudStore } from './latex-cloud-store.mjs';

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const accountSchema = {
  latex_account_identities: ['issuer', 'subject', 'account_id'],
  latex_projects: ['id', 'owner_id', 'revision', 'head_snapshot_id'],
  latex_project_members: ['project_id', 'account_id', 'role'],
  latex_snapshots: ['id', 'project_id', 'owner_id', 'actor_id', 'operation_id', 'revision', 'digest',
    'byte_length', 'committed_at', 'utc_day', 'payload'],
};

function checkAccountDatabase(filename, existingProject) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    // Check the original schema before the store can apply its additive migrations.
    const tableColumns = db.prepare(`
      SELECT name FROM pragma_table_info(?, 'main')
      WHERE EXISTS (SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table')
    `);
    for (const [table, required] of Object.entries(accountSchema)) {
      const columns = new Set(tableColumns.all(table, table).map(({ name }) => name));
      if (!required.every((name) => columns.has(name))) {
        throw Object.assign(new Error('Use an initialized LaTeX account database.'), { code: 'wrong-account-database' });
      }
    }
    if (existingProject) {
      const { project, owner } = existingProject;
      const owned = db.prepare('SELECT 1 FROM latex_projects WHERE id = ? AND owner_id = ?').get(project, owner);
      if (!owned) throw Object.assign(new Error('Cloud project ownership is required.'), { code: 'access-denied' });
    }
  } finally { db.close(); }
}

async function withBlankStarter(databasePath, snapshotPolicy, title, write, existingProject) {
  if (!databasePath || databasePath === ':memory:' || !(await stat(databasePath)).isFile()) {
    throw new TypeError('Use an existing account database in STRATA_LATEX_ACCOUNT_DB.');
  }
  checkAccountDatabase(databasePath, existingProject);

  const store = openLatexCloudStore(databasePath, snapshotPolicy);
  try { return write(store, blankLatexAccountStarter(title)); }
  finally { store.close(); }
}

const starterOptions = { project: { type: 'string' }, owner: { type: 'string' }, title: { type: 'string' } };

function validStarter(project, owner, title) {
  return identifier.test(project ?? '') && identifier.test(owner ?? '') && title && title.length <= 120;
}

export async function initializeLatexAccountProject(databasePath, snapshotPolicy, args) {
  const { values: { project, owner, title: rawTitle } } = parseArgs({ args, options: starterOptions });
  const title = rawTitle?.trim();
  if (!validStarter(project, owner, title)) {
    throw new TypeError('Use initialize-project --project ID --owner ACCOUNT_ID --title TITLE (1–120 characters).');
  }
  return withBlankStarter(databasePath, snapshotPolicy, title, (store, payload) => store.initializeProject({ accountId: owner }, {
    projectId: project, operationId: 'initialize-' + randomUUID(), payload,
  }), { project, owner });
}

export async function provisionLatexAccountProject(databasePath, snapshotPolicy, args) {
  const { values: { project, owner, title: rawTitle, editor = [], viewer = [] }, tokens } = parseArgs({
    args, tokens: true, options: {
      ...starterOptions, editor: { type: 'string', multiple: true }, viewer: { type: 'string', multiple: true },
    },
  });
  const title = rawTitle?.trim();
  if (Object.keys(starterOptions).some((name) => tokens.filter((token) => token.name === name).length > 1)) {
    throw new TypeError('Supply --project, --owner and --title only once for provisioning.');
  }
  if (!validStarter(project, owner, title) || [...editor, ...viewer].some((accountId) => !identifier.test(accountId))) {
    throw new TypeError('Use provision-project --project ID --owner ACCOUNT_ID --title TITLE [--editor ACCOUNT_ID] [--viewer ACCOUNT_ID].');
  }
  const members = [
    ...editor.map((accountId) => ({ accountId, role: 'editor' })),
    ...viewer.map((accountId) => ({ accountId, role: 'viewer' })),
  ];
  return withBlankStarter(databasePath, snapshotPolicy, title, (store, payload) => store.provisionProject({
    projectId: project, ownerId: owner, title, members, payload,
  }));
}
