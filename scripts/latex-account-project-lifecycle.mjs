import { createHash } from 'node:crypto';
import { allowsAccountQuotaChange, defaultRecoveryDays, planProjectAllocation, projectQuotaPhase } from './latex-account-quota-allocation.mjs';

export const latexProjectLifecycleSchema = `
  CREATE TABLE IF NOT EXISTS latex_project_lifecycle_owners (
    owner_id TEXT PRIMARY KEY NOT NULL,
    generation INTEGER NOT NULL,
    edit_ordinal INTEGER NOT NULL,
    nominated_project_id TEXT,
    inventory_digest TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_project_lifecycle_projects (
    owner_id TEXT NOT NULL REFERENCES latex_project_lifecycle_owners(owner_id),
    project_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    head_bytes INTEGER NOT NULL,
    logical_digest TEXT NOT NULL,
    last_edited_ordinal INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    owner_priority INTEGER,
    state TEXT NOT NULL,
    temporary_since INTEGER,
    recovery_days INTEGER,
    PRIMARY KEY (owner_id, project_id),
    CHECK ((state = 'kept' AND temporary_since IS NULL AND recovery_days IS NULL) OR
      (state IN ('temporary', 'recovery', 'purge-due') AND temporary_since IS NOT NULL AND recovery_days IS NOT NULL))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_project_lifecycle_operations (
    owner_id TEXT NOT NULL REFERENCES latex_project_lifecycle_owners(owner_id),
    operation_id TEXT NOT NULL,
    intent_digest TEXT NOT NULL,
    generation INTEGER NOT NULL,
    PRIMARY KEY (owner_id, operation_id)
  ) STRICT;
`;

const initialOwner = { generation: 0, editOrdinal: 0, nominatedProjectId: null, inventoryDigest: null };
const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[0-9a-f]{64}$/u;
const operationPattern = /^[A-Za-z0-9_:-]{1,128}$/u;
const validId = value => typeof value === 'string' && identifier.test(value);
const validDigest = value => typeof value === 'string' && digestPattern.test(value);
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const activePhase = phase => phase === 'kept' || phase === 'temporary';

function nextOrdinal(current) {
  if (!Number.isSafeInteger(current + 1)) throw new RangeError('Project lifecycle counter exhausted.');
  return current + 1;
}

function inventoryOf(input) {
  if (!nonnegativeInteger(input?.unionBytes) || !Array.isArray(input.projects) || !validDigest(input.ledgerDigest)) {
    throw new TypeError('Invalid verified owner quota inventory.');
  }
  const projects = new Map();
  let remainingUnion = input.unionBytes;
  for (const head of input.projects) {
    if (!validId(head?.id) || projects.has(head.id) || !nonnegativeInteger(head.headBytes) ||
        !Number.isSafeInteger(head.revision) || head.revision < 1 || !validDigest(head.logicalDigest)) {
      throw new TypeError('Invalid verified project head in owner quota inventory.');
    }
    const { id, revision, headBytes, logicalDigest } = head;
    if (headBytes > remainingUnion) throw new TypeError('Verified owner quota union must cover each current head.');
    remainingUnion -= headBytes;
    projects.set(id, { id, revision, headBytes, logicalDigest });
  }
  const heads = [...projects.keys()].sort().map(id => projects.get(id));
  return { heads, unionBytes: input.unionBytes, digest: hash([input.unionBytes, input.ledgerDigest, heads]) };
}

function actionOf(value) {
  if (value?.type === 'nominate' && (value.projectId === null || validId(value.projectId))) {
    return { type: value.type, projectId: value.projectId };
  }
  if (!validId(value?.projectId)) throw new TypeError('Invalid owner quota action.');
  const { type, projectId, priority, nominate } = value;
  const validPriority = priority === null || nonnegativeInteger(priority);
  if (type === 'priority' && validPriority) return { type, projectId, priority };
  if (type === 'restore' && (priority === undefined || validPriority) && (nominate === undefined || typeof nominate === 'boolean')) {
    return { type, projectId, priority, nominate: nominate === true };
  }
  throw new TypeError('Invalid owner quota action.');
}

function validConfirmation({ operationId, expectedGeneration, previewToken }) {
  return typeof operationId === 'string' && operationPattern.test(operationId) &&
    nonnegativeInteger(expectedGeneration) && validDigest(previewToken);
}

export function projectQuotaActionRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { intent, action, ...confirmation } = input;
  if (!action || typeof action !== 'object' || Array.isArray(action)) return null;
  try {
    const normalized = actionOf(action);
    if (Object.keys(action).some(key => !Object.hasOwn(normalized, key))) return null;
    if (intent === 'preview' && Object.keys(confirmation).length === 0) return { intent, action: normalized };
    if (intent === 'confirm' && Object.keys(confirmation).length === 3 && validConfirmation(confirmation)) {
      return { intent, action: normalized, ...confirmation };
    }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return null;
}

function cycleInput(row) {
  return row?.temporarySince == null ? null : { temporarySince: row.temporarySince, recoveryDays: row.recoveryDays };
}

function hasSameProject(previous, project) {
  return previous && previous.revision === project.revision && previous.headBytes === project.headBytes &&
    previous.logicalDigest === project.logicalDigest && previous.lastEditedOrdinal === project.lastEditedOrdinal &&
    previous.ownerPriority === project.ownerPriority && previous.state === project.state &&
    previous.temporarySince === project.temporarySince && previous.recoveryDays === project.recoveryDays;
}

// The cloud store supplies authenticated owner scope and verifies inventory on the same SQLite connection.
export function prepareLatexProjectLifecycle(db, { ownerEnabled, recoveryDays = defaultRecoveryDays, now = Date.now }) {
  if (typeof ownerEnabled !== 'function' || typeof now !== 'function') throw new TypeError('Project lifecycle requires explicit owner policy and a clock.');
  planProjectAllocation({ projects: [], now: 0, recoveryDays });
  const readOwner = db.prepare(`SELECT generation, edit_ordinal AS editOrdinal, nominated_project_id AS nominatedProjectId,
    inventory_digest AS inventoryDigest FROM latex_project_lifecycle_owners WHERE owner_id = ?`);
  const readProjects = db.prepare(`SELECT project_id AS id, revision, head_bytes AS headBytes, logical_digest AS logicalDigest,
    last_edited_ordinal AS lastEditedOrdinal, generation, owner_priority AS ownerPriority, state,
    temporary_since AS temporarySince, recovery_days AS recoveryDays FROM latex_project_lifecycle_projects WHERE owner_id = ?`);
  const readPhase = db.prepare(`SELECT generation, state, temporary_since AS temporarySince, recovery_days AS recoveryDays
    FROM latex_project_lifecycle_projects WHERE owner_id = ? AND project_id = ?`);
  const storePhase = db.prepare(`UPDATE latex_project_lifecycle_projects SET state = ?, generation = ?
    WHERE owner_id = ? AND project_id = ?`);
  const advanceOwner = db.prepare('UPDATE latex_project_lifecycle_owners SET generation = ? WHERE owner_id = ?');
  const storeOwner = db.prepare(`INSERT INTO latex_project_lifecycle_owners VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET generation=excluded.generation, edit_ordinal=excluded.edit_ordinal,
      nominated_project_id=excluded.nominated_project_id, inventory_digest=excluded.inventory_digest`);
  const storeProject = db.prepare(`INSERT INTO latex_project_lifecycle_projects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, project_id) DO UPDATE SET revision=excluded.revision, head_bytes=excluded.head_bytes,
      logical_digest=excluded.logical_digest, last_edited_ordinal=excluded.last_edited_ordinal, generation=excluded.generation,
      owner_priority=excluded.owner_priority, state=excluded.state, temporary_since=excluded.temporary_since,
      recovery_days=excluded.recovery_days`);
  const readOperation = db.prepare(`SELECT intent_digest AS intentDigest, generation FROM latex_project_lifecycle_operations
    WHERE owner_id = ? AND operation_id = ?`);
  const storeOperation = db.prepare('INSERT INTO latex_project_lifecycle_operations VALUES (?, ?, ?, ?)');

  function enabled(ownerId) {
    return validId(ownerId) && ownerEnabled(ownerId) === true;
  }

  function requireTransaction() {
    if (!db.isTransaction) throw new Error('Project lifecycle writes require a caller-owned SQLite transaction.');
  }

  function projectPhase(ownerId, projectId, at) {
    if (!enabled(ownerId)) return null;
    const row = readPhase.get(ownerId, projectId);
    if (!row) return null;
    if (row.state === 'kept') return { state: 'kept', generation: row.generation, changed: false };
    const { state, temporaryCycle } = projectQuotaPhase({ state: row.state, temporaryCycle: cycleInput(row) }, at);
    return { state, temporaryCycle, generation: row.generation, changed: state !== row.state };
  }

  function load(ownerId, inventory, at) {
    const owner = readOwner.get(ownerId) ?? initialOwner;
    const stored = new Map(readProjects.all(ownerId).map(row => [row.id, row]));
    const input = inventoryOf(inventory);
    const projects = new Map();
    for (const head of input.heads) {
      const row = stored.get(head.id);
      if (row && (head.revision < row.revision || (head.revision === row.revision &&
          (head.logicalDigest !== row.logicalDigest || head.headBytes !== row.headBytes)))) return null;
      projects.set(head.id, { ...head, lastEditedOrdinal: row?.lastEditedOrdinal ?? 0, ownerPriority: row?.ownerPriority ?? null,
        state: row?.state, temporaryCycle: cycleInput(row) });
    }
    const nominatedProjectId = projects.has(owner.nominatedProjectId) ? owner.nominatedProjectId : null;
    const options = { projects: [...projects.values()], now: at, recoveryDays, nominatedProjectId };
    const baseline = planProjectAllocation(options);
    return { owner, stored, input, projects, options, baseline };
  }

  function planAction(context, action) {
    const { options, baseline } = context;
    const target = baseline.projects.find(row => row.id === action.projectId);
    if ((action.type === 'priority' && !activePhase(target?.state)) ||
        (action.type === 'nominate' && action.projectId !== null && !activePhase(target?.state))) {
      return { ok: false, reason: 'project-unavailable' };
    }
    const projects = options.projects.map(project => project.id === action.projectId && action.priority !== undefined
      ? { ...project, ownerPriority: action.priority } : project);
    const restoreProjectId = action.type === 'restore' ? action.projectId : undefined;
    const nominateProjectId = action.type === 'nominate' || action.nominate ? action.projectId : undefined;
    const nominatedProjectId = action.type === 'nominate' && action.projectId === null ? null : options.nominatedProjectId;
    return { allocation: planProjectAllocation({ ...options, projects, restoreProjectId, nominateProjectId, nominatedProjectId }), projects };
  }

  function view(context, allocation, projects = context.options.projects) {
    const heads = new Map(projects.map(project => [project.id, project]));
    return { generation: context.owner.generation, unionBytes: context.input.unionBytes, keptBytes: allocation.keptBytes,
      nominatedProjectId: allocation.nominatedProjectId, projects: allocation.projects.map(row => {
        const { revision, headBytes, lastEditedOrdinal, ownerPriority } = heads.get(row.id);
        return { ...row, revision, headBytes, lastEditedOrdinal, ownerPriority, generation: context.stored.get(row.id)?.generation ?? 0 };
      }) };
  }

  function previewToken(context, ownerId, action) {
    // Future demotions get the time of commit. Crossing an existing deadline invalidates the original preview.
    const effective = context.baseline.projects.map(({ id, state }) => [id, state]);
    return hash([ownerId, context.owner.generation, context.input.digest, recoveryDays, action, effective]);
  }

  function hasObservedTransition({ baseline, stored }) {
    return baseline.projects.some(row => {
      const previous = stored.get(row.id);
      return !previous || previous.state !== row.state || previous.temporarySince !== (row.temporaryCycle?.temporarySince ?? null);
    });
  }

  function persist(ownerId, context, allocation, projects, editOrdinal) {
    const { owner, stored, input } = context;
    const rows = view(context, allocation, projects).projects.map(row => {
      const { logicalDigest } = context.projects.get(row.id);
      return { ...row, logicalDigest, temporarySince: row.temporaryCycle?.temporarySince ?? null, recoveryDays: row.temporaryCycle?.recoveryDays ?? null };
    });
    const changes = rows.filter(row => !hasSameProject(stored.get(row.id), row));
    const nominatedProjectId = allocation.nominatedProjectId;
    if (changes.length === 0 && owner.nominatedProjectId === nominatedProjectId && owner.inventoryDigest === input.digest) return owner.generation;
    const generation = nextOrdinal(owner.generation);
    storeOwner.run(ownerId, generation, editOrdinal, nominatedProjectId, input.digest);
    for (const row of changes) storeProject.run(ownerId, row.id, row.revision, row.headBytes, row.logicalDigest,
      row.lastEditedOrdinal, nextOrdinal(row.generation), row.ownerPriority, row.state, row.temporarySince, row.recoveryDays);
    return generation;
  }

  return {
    projectPhase,
    verifyRecoveredInventory(ownerId, inventory, at) {
      requireTransaction();
      const context = enabled(ownerId) && load(ownerId, inventory, at);
      if (!context || !context.owner.inventoryDigest || !context.input.heads.every(head => {
        const row = context.stored.get(head.id);
        return row?.revision === head.revision && row.headBytes === head.headBytes && row.logicalDigest === head.logicalDigest;
      })) return false;
      const deletion = db.prepare('SELECT revision FROM main.latex_deleted_projects WHERE owner_id = ? AND project_id = ?');
      for (const [projectId, row] of context.stored) {
        if (!context.projects.has(projectId) && (deletion.get(ownerId, projectId)?.revision ?? -1) < row.revision) return false;
      }
      return true;
    },
    persistProjectPhase(ownerId, projectId, generation, at) {
      requireTransaction();
      // A stale observation cannot advance a restored project or another lifecycle generation.
      const phase = projectPhase(ownerId, projectId, at);
      if (!phase?.changed || phase.generation !== generation) return;
      const owner = readOwner.get(ownerId);
      storePhase.run(phase.state, nextOrdinal(generation), ownerId, projectId);
      advanceOwner.run(nextOrdinal(owner.generation), ownerId);
    },
    inspect(ownerId, inventory, { at = now() } = {}) {
      if (!enabled(ownerId)) return { kind: 'disabled' };
      const context = load(ownerId, inventory, at);
      return context ? { kind: 'current', requiresSynchronization: hasObservedTransition(context),
        ...view(context, context.baseline) } : { kind: 'inventory-stale' };
    },
    preview(ownerId, inventory, value, { at = now() } = {}) {
      if (!enabled(ownerId)) return { kind: 'disabled' };
      const action = actionOf(value);
      const context = load(ownerId, inventory, at);
      if (!context) return { kind: 'inventory-stale' };
      const decision = planAction(context, action);
      if (!decision.allocation?.ok) return { kind: 'refused', reason: decision.reason ?? decision.allocation.reason };
      const { nominatedProjectId, projects } = context.baseline;
      return { kind: 'preview', token: previewToken(context, ownerId, action),
        ...view(context, decision.allocation, decision.projects), before: { nominatedProjectId, projects } };
    },
    synchronize(ownerId, inventory, { previousUnionBytes, confirmedEdit, at = now() }) {
      if (!enabled(ownerId)) return { kind: 'disabled' };
      requireTransaction();
      const context = load(ownerId, inventory, at);
      if (!context) return { kind: 'inventory-stale' };
      if (!allowsAccountQuotaChange(previousUnionBytes, context.input.unionBytes)) return { kind: 'quota' };
      let ordinal = context.owner.editOrdinal;
      let allocation = context.baseline;
      if (confirmedEdit) {
        const head = context.projects.get(confirmedEdit.projectId);
        if (!head || head.revision !== confirmedEdit.revision) return { kind: 'inventory-stale' };
        const previous = context.stored.get(head.id);
        if (!activePhase(context.baseline.projects.find(row => row.id === head.id)?.state)) return { kind: 'refused', reason: 'project-unavailable' };
        if (previous?.logicalDigest !== head.logicalDigest) {
          ordinal = nextOrdinal(ordinal);
          head.lastEditedOrdinal = ordinal;
          allocation = planProjectAllocation(context.options);
        }
      }
      return { kind: 'applied', generation: persist(ownerId, context, allocation, context.options.projects, ordinal) };
    },
    apply(ownerId, readInventory, { action: value, operationId, expectedGeneration, previewToken: token, at }) {
      if (!enabled(ownerId)) return { kind: 'disabled' };
      requireTransaction();
      if (!validConfirmation({ operationId, expectedGeneration, previewToken: token })) {
        throw new TypeError('Invalid owner quota confirmation.');
      }
      const action = actionOf(value);
      const intent = hash([action, expectedGeneration, token]);
      const receipt = readOperation.get(ownerId, operationId);
      if (receipt) return receipt.intentDigest === intent ? { kind: 'applied', generation: receipt.generation, replayed: true } : { kind: 'operation-conflict' };
      // Only a new decision needs the verified inventory and a fresh deadline check.
      const inventory = readInventory();
      const context = load(ownerId, inventory, at === undefined ? now() : at);
      if (!context) return { kind: 'preview-stale' };
      const matchesPreview = context.owner.generation === expectedGeneration && previewToken(context, ownerId, action) === token;
      const decision = matchesPreview ? planAction(context, action) : null;
      if (!decision?.allocation?.ok) {
        // A rejected confirmation can be the first observation of an elapsed deadline.
        let observedDeadline = false;
        for (const { id, state } of context.baseline.projects) {
          const previous = context.stored.get(id);
          if (activePhase(state) || !previous || previous.state === state) continue;
          storePhase.run(state, nextOrdinal(previous.generation), ownerId, id);
          observedDeadline = true;
        }
        if (observedDeadline) advanceOwner.run(nextOrdinal(context.owner.generation), ownerId);
        return { kind: 'preview-stale' };
      }
      const generation = persist(ownerId, context, decision.allocation, decision.projects, context.owner.editOrdinal);
      storeOperation.run(ownerId, operationId, intent, generation);
      return { kind: 'applied', generation, replayed: false };
    },
  };
}
