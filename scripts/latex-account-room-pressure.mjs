import { readFileSync, statfsSync } from 'node:fs';
import { totalmem } from 'node:os';
import { getHeapStatistics } from 'node:v8';

// One cold join can need the SQLite read, a decoded Y.Doc and a complete
// outgoing sync frame together. Leave room for existing editors to save.
// New-room admission and idle sampling share this budget. No keystroke probes.
const MiB = 1024 * 1024;
function restoreReserveRatio() {
  const { heap_size_limit: limit, total_available_size: available } = getHeapStatistics();
  const heap = available / Math.min(64 * MiB, limit / 8);
  const limitBytes = process.constrainedMemory();
  const ceiling = Math.min(totalmem(), limitBytes || Infinity);
  const reserve = Math.min(256 * MiB, ceiling / 8);
  const free = process.availableMemory();
  // Node subtracts all charged file cache from a cgroup's remaining bytes.
  // Credit at most one restore, and only on the slow path for a cold room.
  if (heap >= 1 && free < reserve && limitBytes === ceiling && hasRoomFileReserve(limitBytes, reserve)) return 1;
  return Math.min(heap, free / reserve);
}

export function roomRestoreHasHeadroom() {
  return restoreReserveRatio() >= 1;
}

const minute = 60_000;
// The named pilot only offers to release already durable, inactive rooms. Wait
// for a full minute of sustained pressure. A recovery immediately cancels the
// shorter window. A single admission refusal can still request one idle slot.
export function createAccountRoomIdleDelay({ now = () => performance.now(), readRatio = restoreReserveRatio } = {}) {
  const samples = [];
  let delay = Infinity;
  let sampledAt;
  return ({ confirm = false } = {}) => {
    const at = now();
    const elapsed = at - sampledAt;
    const recent = elapsed >= 0 && elapsed < sampleIntervalMs;
    if (recent && !confirm) return delay;
    if (!(elapsed >= 0 && elapsed <= 2 * sampleIntervalMs)) samples.length = 0;
    let ratio;
    try { ratio = readRatio(); }
    catch { ratio = NaN; }
    if (!recent) sampledAt = at;
    if (!Number.isFinite(at) || !Number.isFinite(ratio) || ratio < 0 || ratio >= 2) {
      samples.length = 0;
      delay = Infinity;
      return delay;
    }
    // A final acknowledgment can arrive before the next scheduled probe.
    // A confirmation may relax the delay but never accelerate a pause.
    if (recent) {
      if (!samples.length) return Infinity;
      const last = samples.at(-1);
      last.ratio = Math.max(last.ratio, ratio);
    } else samples.push({ at, ratio });
    delay = Infinity;
    while (samples.length > 1 && sampledAt - samples[1].at >= minute) samples.shift();
    if (sampledAt - samples[0].at >= minute) {
      // Use the least urgent sample. Near the restore reserve allow one hour,
      // and shorten gradually to five minutes as the reserve is exhausted.
      const mostFree = Math.max(...samples.map(sample => sample.ratio));
      delay = Math.round(minute * (mostFree <= 1 ? 5 + 55 * mostFree : 60 + 180 * (mostFree - 1)));
    }
    return delay;
  };
}

const cgroupRoot = '/sys/fs/cgroup';
const cgroupV2Type = 0x63677270;
const sampleIntervalMs = 10_000;
const enterAfterMs = 60_000;
const clearAfterMs = 300_000;
const pressureFraction = 0.85;
const clearFraction = 0.70;

function memoryBytes(value) {
  const text = value.trim();
  if (!/^\d{1,16}$/u.test(text)) return NaN;
  const bytes = Number(text);
  return Number.isSafeInteger(bytes) ? bytes : NaN;
}

export function readAccountRoomCgroupMemory(readText = readFileSync, statFileSystem = statfsSync) {
  const membership = /^0::(\/[^\r\n]*)$/mu.exec(readText('/proc/self/cgroup', 'utf8'))?.[1];
  if (!membership || membership !== '/' && membership.slice(1).split('/').some(
    segment => !/^[A-Za-z0-9_.:@-]+$/u.test(segment) || segment === '.' || segment === '..',
  )) return null;
  const directory = membership === '/' ? cgroupRoot : cgroupRoot + membership;
  if (statFileSystem(directory).type !== cgroupV2Type) return null;
  const limit = memoryBytes(readText(directory + '/memory.max', 'utf8'));
  const used = memoryBytes(readText(directory + '/memory.current', 'utf8'));
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(used)) return null;
  const members = readText(directory + '/cgroup.procs', 'utf8');
  if (!('\n' + members + '\n').includes('\n' + process.pid + '\n')) return null;
  return { used, limit, group: membership };
}

// Linux can reclaim inactive, clean disk cache without swapping out editors.
// Require twice the reserve in both the group and the host. Do not extrapolate
// a sample across joins or credit tmpfs, mapped pages, or pending writes.
export function hasRoomFileReserve(limit, reserve, readText = readFileSync, statFileSystem = statfsSync) {
  try {
    const sample = readAccountRoomCgroupMemory(readText, statFileSystem);
    if (!sample || sample.limit !== limit || limit - sample.used >= reserve) return false;
    const host = /^MemAvailable:\s+(\d+) kB$/mu.exec(readText('/proc/meminfo', 'utf8'));
    if (!host || !(memoryBytes(host[1]) * 1024 >= 2 * reserve)) return false;
    const directory = sample.group === '/' ? cgroupRoot : cgroupRoot + sample.group;
    // A sibling may have spent the remaining budget of a parent group.
    // Count the same reclaimed pages only once against the largest deficit.
    let deficit = Math.max(0, sample.used - limit);
    let parent = directory;
    while (parent !== cgroupRoot) {
      parent = parent.slice(0, parent.lastIndexOf('/'));
      let raw;
      try { raw = readText(parent + '/memory.max', 'utf8').trim(); }
      catch (error) {
        // An unconstrained hierarchy root has no memory.max file.
        if (parent === cgroupRoot && error.code === 'ENOENT') break;
        throw error;
      }
      if (raw === 'max') continue;
      const cap = memoryBytes(raw);
      const used = memoryBytes(readText(parent + '/memory.current', 'utf8'));
      if (!(cap > 0) || !Number.isSafeInteger(used)) return false;
      deficit = Math.max(deficit, used - cap);
    }
    const stats = new Map();
    for (const entry of readText(directory + '/memory.stat', 'utf8').trim().split('\n')) {
      const [name, value, extra] = entry.split(' ');
      if (stats.has(name) || extra !== undefined) return false;
      stats.set(name, memoryBytes(value ?? ''));
    }
    const disk = stats.get('file') - stats.get('shmem') - stats.get('active_file');
    const inactive = Math.min(stats.get('inactive_file'), disk);
    const clean = inactive - stats.get('file_mapped') - stats.get('file_dirty') - stats.get('file_writeback');
    return stats.get('file') <= sample.used && clean >= 2 * reserve + deficit;
  } catch {
    return false;
  }
}

export function createAccountRoomMemoryPressure({
  now = () => performance.now(), readMemory = readAccountRoomCgroupMemory, onState,
} = {}) {
  let sampleAt;
  let budget;
  let group;
  let highSince;
  let lowSince;
  let state;

  function change(next) {
    if (next !== state) {
      state = next;
      onState?.(next);
    }
    return state === 'pressured';
  }

  function clearWindow() {
    budget = undefined;
    group = undefined;
    highSince = undefined;
    lowSince = undefined;
  }

  return function underPressure() {
    const at = now();
    if (!Number.isFinite(at) || at < 0 || sampleAt !== undefined && at < sampleAt) {
      sampleAt = undefined;
      clearWindow();
      return change('unavailable');
    }
    const elapsed = sampleAt === undefined ? Infinity : at - sampleAt;
    if (elapsed < sampleIntervalMs) return state === 'pressured';
    sampleAt = at;
    let sample;
    try { sample = readMemory(); }
    catch { /* An unreadable budget does not support an early pause. */ }
    const { used, limit, group: nextGroup } = sample ?? {};
    if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(limit) || limit < 1) {
      clearWindow();
      return change('unavailable');
    }
    const continuous = elapsed <= 2 * sampleIntervalMs && budget === limit && group === nextGroup;
    const previouslyPressured = continuous && state === 'pressured';
    if (!continuous) clearWindow();
    budget = limit;
    group = nextGroup;
    if (previouslyPressured) {
      lowSince = used / limit <= clearFraction ? lowSince ?? at : undefined;
      if (lowSince !== undefined && at - lowSince >= clearAfterMs) {
        highSince = undefined;
        return change('normal');
      }
      return true;
    }
    highSince = used / limit >= pressureFraction ? highSince ?? at : undefined;
    return change(highSince !== undefined && at - highSince >= enterAfterMs ? 'pressured' : 'normal');
  };
}
