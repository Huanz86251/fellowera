import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import { localizationReport } from '../tools/localization-report.mjs';
import { tableSize, tableStatus } from '../src/shared/table-summary.js';
import { createTranslator } from '../src/shared/translator.js';
import { failureMessage } from '../src/shared/failure-message.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';
import { worksheetSlideSummary } from '../src/diagram/worksheet-slides.js';
import { describeD2 } from '../src/diagram/d2-messages.js';
import { describeEr } from '../src/diagram/database-summary.js';
import { describeSequence } from '../src/diagram/sequence-messages.js';

const localeDirectory = 'src/app/locales';
const copy = async id => webCopyWithMessages(id, JSON.parse(readFileSync(join(localeDirectory, id + '.json'), 'utf8')));
const slots = value => value.match(/\{[a-z]+\}/gu)?.sort() ?? [];

function checkArguments(node, file, keys) {
  if (!node?.type) return;
  if (node.type === 'CallExpression' && node.callee.name === 't') {
    for (const arg of [node.arguments[1], node.arguments[3]]) {
      if (!arg) continue;
      const where = file + ':' + arg.loc.start.line;
      const record = key => keys.set(key, where);
      function inspect(value) {
        if (value.type === 'StringLiteral') record(value.value);
        if (value.type === 'TemplateLiteral' && !value.expressions.length) record(value.quasis[0].value.cooked);
        if (value.type === 'ConditionalExpression') {
          inspect(value.consequent);
          inspect(value.alternate);
        }
        if ((value.type === 'BinaryExpression' && value.operator === '+') ||
            (value.type === 'TemplateLiteral' && value.expressions.length) ||
            (value.type === 'CallExpression' && value.callee.property?.name === 'join')) {
          assert.fail(where + ' builds a translation key at runtime. Pass a template and named values.');
        }
      }
      inspect(arg);
    }
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach(value => checkArguments(value, file, keys));
    else if (child?.type) checkArguments(child, file, keys);
  }
}

test('reports both literal count forms while keeping data-driven example names unresolved', async () => {
  const source = 'src/app/App.jsx';
  const { locales } = await localizationReport('en', source);
  const section = locales.en[source];
  assert.ok(section.conditionalCalls >= 3);
  assert.ok(section.conditional.some(({ keys }) => keys.includes('{count} page') && keys.includes('{count} pages')));
  assert.ok(section.unresolved.some(({ kind }) => kind === 'computed'));
});

test('all workspace dictionaries cover UI templates and preserve named values', async () => {
  const keys = new Map();
  for (const name of readdirSync('src', { recursive: true })) {
    if (!/\.m?jsx?$/u.test(name)) continue;
    const file = join('src', name);
    const ast = parse(readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx', 'importAttributes'] });
    checkArguments(ast.program, file, keys);
  }
  const missing = [];
  for (const file of readdirSync(localeDirectory).filter(name => name.endsWith('.json'))) {
    const { messages } = await copy(file.slice(0, -5));
    for (const [key, where] of keys) {
      if (!Object.hasOwn(messages, key)) missing.push([file, where, key]);
      else assert.deepEqual(slots(messages[key]), slots(key), file + ' / ' + where + ' / ' + key);
    }
  }
  assert.deepEqual(missing.slice(0, 10), [], missing.length + ' missing translations');
});

test('localizes arbitrary diagram preview counts beyond the starter examples', async () => {
  const sequence = (t, nodeCount, edgeCount, fragmentCount) => describeSequence(t, { nodeCount, edgeCount, fragmentCount });
  const er = (t, nodeCount, fieldCount, edgeCount) => describeEr(t, { nodeCount, fieldCount, edgeCount });
  const localized = async id => createTranslator({ locale: id, messages: (await copy(id)).messages });
  const de = await localized('de');
  assert.equal(er(de, 3, 9, 2), '3 Entitäten · 9 Felder · 2 Beziehungen');
  const digits = new Intl.NumberFormat('ar').format;
  assert.equal(er(await localized('ar'), 1, 1, 0), 'الكيانات (1) · الحقول (1) · العلاقات (0)'.replace(/\d/g, digits));
  assert.equal(er(await localized('bn'), 1, 1, 2), '১টি এনটিটি · ১টি ফিল্ড · ২টি সম্পর্ক');
  assert.equal(er(await localized('uk'), 1, 4, 3), '1 сутність · 4 поля · 3 зв’язки');
  assert.equal(sequence(de, 2, 2, 0), '2 Teilnehmer · 2 Nachrichten · 0 Fragmente');
  assert.equal(sequence(de, 3, 6, 2), '3 Teilnehmer · 6 Nachrichten · 2 Fragmente');
  assert.equal(sequence(createTranslator(), 1, 1, 1), '1 participant · 1 message · 1 fragment');
  assert.equal(sequence(await localized('ja'), 3, 6, 2), '参加者 3 件 · メッセージ 6 件 · フラグメント 2 件');
  assert.equal(sequence(await localized('pl'), 2, 5, 1), '2 uczestników · 5 komunikatów · 1 fragment');
  assert.equal(sequence(await localized('ru'), 21, 2, 5), '21 участник · 2 сообщения · 5 фрагментов');
});

test('counts worksheet slides, headings and print areas independently in the selected locale', async () => {
  const status = (t, count, vertical, horizontal) => worksheetSlideSummary(t, { count, vertical, horizontal });
  const saved = (t, count, sections) => worksheetSlideSummary(t, { saved: true, count, sections });
  const en = createTranslator();
  assert.equal(status(en, 1, 1, 1), '1 slide · 1 row group × 1 column group');
  assert.equal(status(en, 4, 4, 1), '4 slides · 4 row groups × 1 column group');
  assert.equal(status(en, 4, 1, 4), '4 slides · 1 row group × 4 column groups');
  assert.equal(saved(en, 1, 1), '1 slide · 1 saved print area');
  assert.equal(saved(en, 2, 1), '2 slides · 1 saved print area');
  const localized = async id => createTranslator({ locale: id, messages: (await copy(id)).messages });
  assert.equal(status(await localized('de'), 2, 2, 1), '2 Folien · 2 Zeilengruppen × 1 Spaltengruppe');
  assert.equal(status(await localized('pl'), 6, 2, 3), '6 slajdów · 2 grupy wierszy × 3 grupy kolumn');
  assert.equal(saved(await localized('vi'), 4, 2), '4 trang chiếu · 2 vùng in đã lưu');
  assert.equal(saved(await localized('ru'), 21, 5), '21 слайд · 5 сохранённых областей печати');
});

test('keeps row and column counts independent through filters, previews and sheet selection', async () => {
  const language = { locale: 'en-US', t: createTranslator(), formatNumber: new Intl.NumberFormat('en').format };
  assert.equal(tableStatus(language, 1, 2), '1 row · 2 columns');
  assert.equal(tableStatus(language, 1, 1, 1234), '1 / 1,234 rows · 1 column');
  assert.equal(tableStatus(language, 0, 1, 1), '0 / 1 row · 1 column');
  const localized = async id => createTranslator({ locale: id, messages: (await copy(id)).messages });
  assert.equal(tableSize(await localized('de'), 1, 1), '1 Zeile × 1 Spalte');
  assert.equal(tableSize(await localized('zh-hant'), 2, 1), '2 列 × 1 欄');
  assert.equal(tableSize(await localized('hi'), 1, 2), '1 पंक्ति × 2 कॉलम');
  const insert = (t, count) => t('放入画布 · {count} 张', 'Insert {count} sheets', { count }, 'Insert {count} sheet');
  assert.equal(insert(await localized('fr'), 2), 'Insérer 2 feuilles');
  assert.equal(insert(await localized('pl'), 22), 'Wstaw 22 arkusze');
  assert.equal(insert(await localized('uk'), 25), 'Вставити 25 аркушів');
});

test('selects plural categories from raw counts and formats numbers without mutating values', () => {
  const t = createTranslator({ locale: 'pl', messages: {
    '{count} matches': '{count} dopasowań',
    '{count} match': '{count} dopasowanie',
    '{count} matches [few]': '{count} dopasowania',
  } });
  const text = count => t('', '{count} matches', { count }, '{count} match');
  assert.equal(text(1), '1 dopasowanie');
  assert.equal(text(2), '2 dopasowania');
  assert.equal(text(11), '11 dopasowań');
  assert.equal(text(22), '22 dopasowania');
  const values = Object.freeze({ count: 123456, file: 'notes{$&}.tex' });
  assert.equal(t('', '{file} · {count}', values), 'notes{$&}.tex · ' + new Intl.NumberFormat('pl').format(123456));
});

test('formats arbitrary counts, form errors and review locations in German', async () => {
  const { messages } = await copy('de');
  const t = createTranslator({ locale: 'de', messages });
  assert.equal(describeD2(t, { nodeCount: 501, edgeCount: 572 }), '501 Knoten · 572 Verbinder');
  assert.equal(t('', 'Whole document checked · {count} pages', { count: 101 }, 'Whole document checked · {count} page'),
    'Gesamtes Dokument geprüft · 101 Seiten');
  assert.match(t('', 'Enter a valid number for “{name}”.', { name: 'Preis' }), /gültige Zahl.*Preis|Preis.*gültige Zahl/u);
  const location = failureMessage({ code: 'review-line', path: 'a{$&}.tex', line: 544 }, t);
  assert.ok(location.includes('a{$&}.tex:544') && location.includes('Zeile'));
  assert.match(failureMessage(new Error('The working PDF exceeds 128 MiB.'), t), /128 MiB/u);
  assert.equal(failureMessage(new Error('Unknown worker failure'), t), undefined);
});

test('matches complete translated errors without mistaking English substrings for translations', () => {
  const t = createTranslator({ locale: 'ms', messages: {
    '{count} files': '{count} fail',
    'Check {path} at line {line}.': 'Semak {path} pada baris {line}.',
  } });
  assert.equal(failureMessage(new Error('Unknown worker failure'), t), undefined);
  assert.equal(failureMessage(new Error('Files may fail'), t), undefined);
  assert.equal(failureMessage(new Error('7 fail'), t), '7 fail');
  const message = t('', 'Check {path} at line {line}.', { path: 'a.β', line: 2 });
  assert.equal(failureMessage(message, t), message);
  assert.equal(failureMessage('Error with ' + message, t), undefined);
});
