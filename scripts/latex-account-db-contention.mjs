import { setTimeout as wait } from 'node:timers/promises';

const transactionAdmissionFailures = new WeakSet();
const retryDelaysMs = [25, 50, 100];

export function isAccountDatabaseContention(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && Number.isInteger(error.errcode) &&
    [5, 6].includes(error.errcode & 0xff); // SQLITE_BUSY or SQLITE_LOCKED, including extended codes.
}

export function withoutAccountDatabaseWait(db, run) {
  // SQLite captures this PRAGMA at prepare time, so a reused statement can restore a stale timeout.
  const { timeout } = db.prepare('PRAGMA busy_timeout').get();
  if (timeout === 0) return run();
  db.exec('PRAGMA busy_timeout = 0');
  try { return run(); }
  finally { db.exec(`PRAGMA busy_timeout = ${timeout}`); }
}

export function beginAccountTransaction(db, statement) {
  try { db.exec(statement); }
  catch (error) {
    if (isAccountDatabaseContention(error)) transactionAdmissionFailures.add(error);
    throw error;
  }
}

export function isAccountTransactionAdmissionFailure(error) {
  return transactionAdmissionFailures.has(error);
}

export async function retryAccountTransactionAdmission(run, response) {
  for (const delay of retryDelaysMs) {
    if (response.destroyed) return;
    try { return run(); }
    catch (error) {
      // Only replay a transaction that never began. Yield so other requests and rooms can keep working.
      if (!isAccountTransactionAdmissionFailure(error)) throw error;
    }
    await wait(delay);
  }
  if (!response.destroyed) return run();
}
