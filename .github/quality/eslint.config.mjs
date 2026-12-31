import replyRule from './reply-rule.mjs';
import logicRules from './logic-rules.mjs';
import json from '@eslint/json';
import ime from 'eslint-plugin-ime-safe-form';
import playwright from 'eslint-plugin-playwright';
import promise from 'eslint-plugin-promise';
import regexp from 'eslint-plugin-regexp';
import dom from 'eslint-plugin-react-dom';
import web from 'eslint-plugin-react-web-api';

const candidateKeys = ['error', { guardFunctions: ['isCompositionKey'] }];

export default [
  ...logicRules,
  replyRule,
  {
    files: ['src/**/*.{js,jsx}'],
    plugins: { 'ime-safe-form': ime, web, dom },
    rules: {
      // React handles the native file input cancel event during capture.
      'dom/no-unknown-property': ['error', { ignore: ['onCancelCapture'] }],
      'dom/no-string-style-prop': 'error',
      'dom/no-void-elements-with-children': 'error',
      'dom/no-dangerously-set-innerhtml-with-children': 'error',
      'dom/no-unsafe-target-blank': 'error',
      'web/no-leaked-interval': 'error',
      'web/no-leaked-intersection-observer': 'error',
      'web/no-leaked-resize-observer': 'error',
      'web/no-leaked-fetch': 'error',
      'ime-safe-form/no-keypress-event': 'error',
      'ime-safe-form/require-ime-safe-submit': candidateKeys,
      'ime-safe-form/require-ime-safe-key-events': candidateKeys,
    },
  },
  {
    files: ['src/latex/VisualMathEditor.jsx'],
    // MathLive reads the theme attribute from the keyboard container.
    rules: { 'dom/no-unknown-property': ['error', { ignore: ['onCancelCapture', 'theme'] }] },
  },
  {
    files: ['**/*.{js,jsx,mjs,cjs}'],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { promise, regexp },
    rules: {
      'promise/no-new-statics': 'error',
      'promise/no-return-in-finally': 'error',
      'promise/valid-params': 'error',
      'promise/no-multiple-resolved': 'error',
      'regexp/confusing-quantifier': 'error',
      'regexp/no-empty-group': 'error',
      'regexp/no-empty-capturing-group': 'error',
      'regexp/no-empty-character-class': 'error',
      'regexp/no-potentially-useless-backreference': 'error',
      'regexp/no-trivially-nested-assertion': 'error',
      'regexp/no-useless-dollar-replacements': 'error',
      'regexp/no-zero-quantifier': 'error',
      'regexp/no-invalid-regexp': 'error',
      'regexp/no-missing-g-flag': 'error',
      'regexp/no-useless-backreference': 'error',
      'regexp/no-optional-assertion': 'error',
    },
  },
  {
    files: ['.github/*-checks/*.mjs'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'CallExpression[arguments.0.value=0]:matches([callee.name="readFileSync"], [callee.property.name="readFileSync"])',
        message: 'A pipe can pause between chunks. Read stdin asynchronously with node:stream/consumers.',
      }],
    },
  },
  {
    files: ['tests/**/*.mjs'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'CallExpression[callee.object.name=/^(test|describe|it|suite)$/][callee.property.name="only"]',
        message: 'Remove the focused Node test before committing.',
      }, {
        selector: 'CallExpression[callee.name=/^(test|describe|it|suite)$/] > ObjectExpression.arguments > Property[value.value=true]:matches([key.name="only"], [key.value="only"])',
        message: 'Remove the Node test only option before committing.',
      }],
    },
  },
  {
    files: ['tests/**/*.spec.js'],
    plugins: { playwright },
    rules: {
      'playwright/missing-playwright-await': 'error',
      // Browser callbacks use synchronous DOM methods with the same names.
      // Match dropped actions on page and its locators, not arbitrary elements.
      'no-restricted-syntax': ['error', {
        selector: 'ExpressionStatement > CallExpression:matches([callee.object.name="page"], [callee.object.callee.object.name="page"])[callee.property.name=/^(click|dblclick|fill|type|press|selectOption|check|uncheck|hover|goto|goBack|goForward|reload|setInputFiles|setContent|evaluate|waitForSelector|waitForURL|waitForLoadState)$/]',
        message: 'Await the Playwright action or explicitly handle its promise.',
      }],
      'playwright/no-duplicate-hooks': 'error',
      'playwright/no-duplicate-slow': 'error',
      'playwright/no-unsafe-references': 'error',
      'playwright/no-useless-await': 'error',
      'playwright/valid-expect': 'error',
      'playwright/no-focused-test': 'error',
      'playwright/no-identical-title': 'error',
      'playwright/no-page-pause': 'error',
      'playwright/no-unused-locators': 'error',
    },
  },
  {
    files: ['**/*.json'],
    plugins: { json },
    language: 'json/json',
    rules: { 'json/no-duplicate-keys': 'error', 'json/no-unsafe-values': 'error' },
  },
];
