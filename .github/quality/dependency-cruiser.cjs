module.exports = {
  forbidden: [
    {
      name: 'resolve-local-imports',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, path: '^[.]{1,2}/' },
    },
    {
      name: 'runtime-must-not-load-tests',
      severity: 'error',
      from: { path: '^(src|scripts)/' },
      to: { path: '^(tests|\\.github)/' },
    },
    {
      name: 'browser-must-not-load-account-service',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^scripts/' },
    },
    {
      name: 'module-cycles',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: { doNotFollow: { path: 'node_modules' } },
};
