import { strict as assert } from 'node:assert';
import test from 'node:test';
import { createPdfPassword, defaultPermissions, passwordIssue, permissionBits, protectionIssue } from '../src/pdf/protection.js';

test('checks UTF-8 limits and password roles and generates different random passwords', () => {
  assert.equal(passwordIssue('测'.repeat(42)), '');
  assert.equal(passwordIssue('测'.repeat(43)), 'length');
  assert.equal(passwordIssue('value\u0000'), 'characters');
  assert.equal(passwordIssue('     '), 'empty');
  assert.match(createPdfPassword(), /^[A-Za-z0-9_-]{28}$/);
  assert.notEqual(createPdfPassword(), createPdfPassword());
  const request = { action: 'add', requireOpening: true, openPassword: 'test', ownerPassword: 'ｔｅｓｔ', ...defaultPermissions };
  assert.equal(protectionIssue(request), 'distinct');
  assert.equal(protectionIssue({ ...request, requireOpening: false }), 'noRestrictions');
  assert.equal(protectionIssue({ ...request, requireOpening: false, copy: false }), '');
  assert.equal(protectionIssue({ action: 'remove', currentPassword: '' }), 'current');
});

test('sets standard permission flags without enabling page assembly for form-only access', () => {
  assert.deepEqual(permissionBits({ print: 'low', edit: 'forms', copy: false }), {
    extract: false, modifyannotations: false, modifyassembly: false, modifyforms: true, modifyother: false, printhigh: false, printlow: true,
  });
  assert.equal(permissionBits({ print: 'none', edit: 'pages', copy: true }).modifyassembly, true);
  assert.equal(permissionBits({ print: 'none', edit: 'pages', copy: true }).modifyforms, false);
});
