import filesystem from 'node:fs/promises';

const envNames = {
  archive: 'FELLOWERA_LATEX_RECOVERY_ARCHIVE_BYTES',
  database: 'FELLOWERA_LATEX_RECOVERY_DATABASE_BYTES',
  coverage: 'FELLOWERA_LATEX_RECOVERY_COVERAGE_BYTES',
  row: 'FELLOWERA_LATEX_RECOVERY_ROW_BYTES',
};

export const isRecoveryByteLimit = value => Number.isSafeInteger(value) && value > 0;

export function recoveryByteLimit(kind, fallback = Infinity) {
  const name = envNames[kind];
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9][0-9]*$/u.test(raw) || !isRecoveryByteLimit(Number(raw))) {
    throw Object.assign(new Error('Invalid positive byte limit in ' + name), { code: 'backup-recovery-limit-invalid' });
  }
  return Number(raw);
}

// Reserve one eighth of the available scratch space for journals and other
// writers. Existing files already count against bavail, including the live WAL.
const reserve = free => (free + 7n) / 8n;
const asBytes = value => value > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : Number(value);

export function backupSpacePlan(snapshotBytes, { bavail, bsize }) {
  const free = bavail * bsize;
  const reserved = reserve(free);
  const blocks = bytes => (bytes + bsize - 1n) / bsize;
  const budget = free - reserved;
  const snapshot = BigInt(snapshotBytes);
  const remainder = budget - blocks(snapshot) * bsize;
  const archive = remainder > 0n ? remainder / bsize * bsize : 0n;
  // Planning estimate for incompressible input, including gzip and the envelope.
  // Create uses the actual streamed length so a well-compressed file can fit.
  const estimate = blocks(snapshot + snapshot / 1000n + 4096n) * bsize;
  return { snapshotBytes, availableBytes: asBytes(free), reserveBytes: asBytes(reserved),
    archiveBudgetBytes: asBytes(archive), estimatedArchiveBytes: asBytes(estimate),
    status: archive === 0n ? 'insufficient' : archive < estimate ? 'compression-dependent' : 'fits-estimate' };
}

export async function backupCreationBudget(directory, pageSize, pageCount) {
  const initial = await filesystem.statfs(directory, { bigint: true });
  const plan = backupSpacePlan(pageSize * pageCount, initial);
  const code = 'backup-create-space-unavailable';
  const refuse = () => { throw Object.assign(new Error('Insufficient scratch space for backup.'), { code }); };
  if (plan.status === 'insufficient') refuse();
  const maximum = plan.availableBytes - plan.reserveBytes;
  return {
    // Online backup can restart on a newer, larger database image.
    progress({ totalPages }) {
      if (totalPages * pageSize >= maximum) refuse();
    },
    async archive(actualSnapshotBytes, overhead) {
      const current = await filesystem.statfs(directory, { bigint: true });
      const remaining = current.bavail * current.bsize - BigInt(plan.reserveBytes);
      const limit = backupSpacePlan(actualSnapshotBytes, initial).archiveBudgetBytes;
      if (remaining <= overhead || limit <= overhead) refuse();
      return { bytes: Math.min(asBytes(remaining / current.bsize * current.bsize), limit) - overhead, code };
    },
  };
}

export async function recoveryUnpackBudget(directory, requested = Infinity) {
  const { bavail, bsize } = await filesystem.statfs(directory, { bigint: true });
  const free = bavail * bsize;
  const diskBudget = free - reserve(free);
  const configured = Math.min(requested, recoveryByteLimit('database'), Number.MAX_SAFE_INTEGER);
  if (diskBudget <= 0n) {
    throw Object.assign(new Error('No private scratch space for recovery.'), { code: 'backup-recovery-space-unavailable' });
  }
  return diskBudget < configured
    ? { bytes: Number(diskBudget), code: 'backup-recovery-space-unavailable' }
    : { bytes: configured, code: 'backup-database-too-large' };
}
