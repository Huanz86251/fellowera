import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import n from 'eslint-plugin-n';

function errors(plugin, names) {
  return Object.fromEntries(names.map(name => [plugin + '/' + name, 'error']));
}

function nodeBuiltins(version, ignores = []) {
  // The account service uses node:sqlite on Node 24.
  return ['error', { version, allowExperimental: true, ignores }];
}

export default [
  {
    files: ['**/*.{js,jsx,cjs,mjs}'],
    plugins: { sonarjs, unicorn },
    rules: {
      ...errors('sonarjs', [
        'useless-string-operation', 'no-identical-conditions', 'no-useless-increment',
        'no-ignored-return', 'non-existent-operator', 'no-use-of-empty-return-value',
        'no-all-duplicated-branches', 'array-callback-without-return', 'no-duplicate-in-composite',
        'no-empty-collection', 'no-redundant-assignments', 'no-undefined-argument',
      ]),
      ...errors('unicorn', [
        'no-accessor-recursion', 'no-async-iterator-callback', 'no-await-in-promise-methods',
        'no-boolean-sort-comparator', 'no-collection-bracket-access', 'no-conflicting-constraints',
        'no-constant-zero-expression', 'no-using-resource-escape', 'no-xor-as-exponentiation',
        'no-url-in-search-params', 'no-useless-length-check',
      ]),
    },
  },
  {
    files: ['scripts/**/*.mjs', 'tools/**/*.mjs', 'tests/**/*.mjs', '*.config.js'],
    plugins: { n },
    rules: {
      'n/no-deprecated-api': 'error',
      'n/no-unsupported-features/node-builtins': nodeBuiltins('>=24 <25'),
      'n/no-exports-assign': 'error',
      'n/no-new-require': 'error',
      'n/no-missing-import': 'error',
    },
  },
  {
    // The TLS fixtures and worker lock tests need APIs added in 24.5.
    files: ['tests/**/*.mjs'],
    rules: { 'n/no-unsupported-features/node-builtins': nodeBuiltins('>=24.5 <25') },
  },
  {
    // These tests install a stand-in for the browser Worker and restore it afterwards.
    files: ['tests/pdf-document-properties.test.mjs', 'tests/pdf-ocr-download.test.mjs'],
    rules: { 'n/no-unsupported-features/node-builtins': nodeBuiltins('>=24.5 <25', ['Worker']) },
  },
];
