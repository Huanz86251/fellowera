import { statSync } from 'node:fs';
import { closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase } from './latex-account-writer-lease.mjs';

// These definitions describe the supported on-disk preimage, independently of future startup schema changes.
const legacyMembers = `CREATE TABLE latex_project_members (
  project_id TEXT NOT NULL REFERENCES latex_projects(id),
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  PRIMARY KEY (project_id, account_id)
)`;

const legacyInvitations = `CREATE TABLE latex_project_invitations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
  issuer_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_ms INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  accepted_by TEXT,
  accepted_role TEXT CHECK (accepted_role IN ('owner', 'editor', 'viewer')),
  accepted_status TEXT CHECK (accepted_status IN ('joined', 'already-member')),
  CHECK ((accepted_by IS NULL AND accepted_role IS NULL AND accepted_status IS NULL) OR
    (accepted_by IS NOT NULL AND accepted_role IS NOT NULL AND accepted_status IS NOT NULL)),
  UNIQUE (project_id, issuer_id, operation_id)
)`;

const addRole = (sql) => sql.replace("role IN ('editor', 'viewer')", "role IN ('editor', 'viewer', 'commenter')");
const tables = [
  {
    name: 'latex_project_members', legacy: legacyMembers, expanded: addRole(legacyMembers),
    columns: 'rowid, project_id, account_id, role',
  },
  {
    name: 'latex_project_invitations', legacy: legacyInvitations,
    expanded: addRole(legacyInvitations).replace("accepted_role IN ('owner', 'editor', 'viewer')",
      "accepted_role IN ('owner', 'editor', 'viewer', 'commenter')"),
    columns: 'rowid, id, project_id, issuer_id, operation_id, email, role, token_hash, expires_ms, revoked, accepted_by, accepted_role, accepted_status',
  },
];
const roleTables = new Set(tables.map(({ name }) => name));
const referencesRoleTable = /\blatex_(?:project_members|project_invitations)\b/u;
const roleGuards = [
  'latex_ai_revoke_replaced_editor',
  'latex_ai_revoke_decision_delegate_demoted',
  'latex_ai_revoke_decision_delegate_replaced',
];
const legacyGuard = "WHEN NEW.role = 'viewer' BEGIN";
const expandedGuard = "WHEN NEW.role <> 'editor' BEGIN";
const quote = (identifier) => '"' + identifier.replaceAll('"', '""') + '"';
const normalizeTable = (sql) => sql?.replace(/^CREATE TABLE "([a-z_]+)"/u, 'CREATE TABLE $1').replace(/\s+/gu, ' ').trim();

function checkIntegrity(db) {
  if (db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') {
    throw new Error('The Commenter schema migration requires valid SQLite tables and foreign keys.');
  }
}

function schemaGeneration(db) {
  const definition = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const deployed = tables.map(({ name }) => normalizeTable(definition.get(name)?.sql));
  for (const generation of ['legacy', 'expanded']) {
    if (tables.every((table, index) => deployed[index] === normalizeTable(table[generation]))) return generation;
  }
  throw new Error('The project role tables must match one complete supported schema generation.');
}

function triggerChanges(db, generation) {
  const definition = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ?");
  const expected = generation === 'legacy' ? legacyGuard : expandedGuard;
  return new Map(roleGuards.map((name) => {
    const sql = definition.get(name)?.sql;
    if (sql?.split(expected).length !== 2) throw new Error('Unexpected project role trigger: ' + name);
    return [name, sql.replace(expected, expandedGuard)];
  }));
}

function rebuildRoleTables(db, changes) {
  const schema = db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid').all();
  if (schema.some(({ type, sql }) => type === 'view' && referencesRoleTable.test(sql))) {
    throw new Error('Review the dependent view before rebuilding the project role tables.');
  }
  const affected = new Set(roleTables);
  for (const { type, tbl_name, sql } of schema) {
    if (type === 'trigger' && referencesRoleTable.test(sql)) affected.add(tbl_name);
  }
  // Restore each affected table's triggers in their original order, including neighboring triggers on other tables.
  const triggers = schema.filter(({ type, tbl_name }) => type === 'trigger' && affected.has(tbl_name));
  const indexes = schema.filter(({ type, tbl_name }) => type === 'index' && roleTables.has(tbl_name));
  const count = (table) => db.prepare('SELECT count(*) AS total FROM ' + table).get().total;
  for (const { name } of triggers) db.exec('DROP TRIGGER ' + quote(name));
  for (const { name, expanded, columns } of tables) {
    const old = quote(name);
    const replacement = quote(name + '_commenter_rebuild');
    db.exec(expanded.replace('CREATE TABLE ' + name, 'CREATE TABLE ' + replacement));
    db.exec('INSERT INTO ' + replacement + ' (' + columns + ') SELECT ' + columns + ' FROM ' + old);
    if (count(replacement) !== count(old)) throw new Error('Could not copy every project role row.');
  }
  for (const { name } of tables) db.exec('DROP TABLE ' + quote(name));
  for (const { name } of tables) {
    db.exec('ALTER TABLE ' + quote(name + '_commenter_rebuild') + ' RENAME TO ' + quote(name));
  }
  for (const { sql } of indexes) db.exec(sql);
  for (const { name, sql } of triggers) db.exec(changes.get(name) ?? sql);
}

export function requireExpandedLatexCommenterRoleSchema(db) {
  if (schemaGeneration(db) !== 'expanded') throw new Error('Migrate the account database before enabling Commenter invitations.');
  triggerChanges(db, 'expanded');
}

export function migrateLatexCommenterRoleSchema(path, { writerLease } = {}) {
  if (!path || path === ':memory:' || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new TypeError('Use an existing account database in STRATA_LATEX_ACCOUNT_DB.');
  }
  const db = openLatexAccountWriterDatabase(path, writerLease);
  try {
    // Disable cascades on this dedicated connection before BEGIN. The original table names and child rows are retained.
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE');
    const generation = schemaGeneration(db);
    const changes = triggerChanges(db, generation);
    checkIntegrity(db);
    if (generation === 'legacy') {
      rebuildRoleTables(db, changes);
      requireExpandedLatexCommenterRoleSchema(db);
      checkIntegrity(db);
    }
    db.exec('COMMIT');
    return generation === 'legacy' ? 'migrated' : 'already-expanded';
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    closeLatexAccountWriterDatabase(db, writerLease);
  }
}
