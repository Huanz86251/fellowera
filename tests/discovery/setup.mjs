import fc from 'fast-check';

function integer(name, min, max, fallback) {
  const input = process.env[name];
  if (input === undefined || input === '') return fallback;
  const value = Number(input);
  if (!/^-?\d+$/u.test(input) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

// Locally fast-check picks a fresh seed for each property. The workflow reuses
// one seed within a run so a GitHub rerun exercises exactly the same inputs.
fc.configureGlobal({
  seed: integer('FC_SEED', -2147483648, 2147483647, undefined),
  numRuns: integer('FC_RUNS', 1, 10000, 1000),
});
