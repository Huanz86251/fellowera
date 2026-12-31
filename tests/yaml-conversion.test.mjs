import assert from 'node:assert/strict';
import test from 'node:test';
import { parse as readYaml } from 'yaml';
import { openDocument } from '../src/data/document.js';
import { readStructuredText } from '../src/data/json-text.js';
import { convertYamlJson } from '../src/data/yaml-conversion.js';

const yaml = (json) => convertYamlJson(json, 'json');
const json = (yaml) => convertYamlJson(yaml, 'yaml');

test('YAML 1.2 core data keeps dates, quoted IDs and multiline values while expanding references', () => {
  const text = '\uFEFF# station\nsite: &pier\n  id: "0042"\n  date: 2026-12-19\n  open: yes\n  staffed: true\n' +
    '  note: |\n    West gate\n    Open at 07:00\ncopy: *pier\nlocations: [東京, "القاهرة", null, false]\n';
  const site = { id: '0042', date: '2026-12-19', open: 'yes', staffed: true, note: 'West gate\nOpen at 07:00\n' };
  assert.deepEqual(JSON.parse(json(text)), { site, copy: site, locations: ['東京', 'القاهرة', null, false] });
  assert.deepEqual(readYaml(yaml(json(text))), JSON.parse(json(text)));
});

test('numbers never pass through a rounded JS value, even in scientific notation', () => {
  const exact = ['9007199254740993123', '0.12345678901234567890120', '-0', '-1.000e-300', '1E+700'];
  const output = yaml('[' + exact.join(',') + ']');
  assert.deepEqual(output.trimEnd().split('\n'), exact.map(n => '- ' + n));
  assert.deepEqual(json(output).trim().slice(1, -1).split(',').map(n => n.trim()), exact);
  assert.equal(json('[-.7, +.3, 7., 01, 00.020, 0xFFFFFFFFFFFFFFFF, 0o71]').replace(/\s/gu, ''),
    '[-0.7,0.3,7.0,1,0.020,18446744073709551615,57]');
});

test('YAML output keeps tricky keys and values as text without invoking special JS properties', () => {
  const obj = { ['__proto__']: { id: 1 }, isLosslessNumber: true, value: '2', constructor: 'test',
    yes: 'off', '12': '000', false: 'true', '<<': 'merge', null: 'null', '\n': 'empty', '': '', nested: [{}],
    'odd:#': '\u0000\t\r\n\u007f\u0085\u009f\u2028\u2029\ufffe\uffff', ['x'.repeat(1040)]: '🦉',
    ['a'.repeat(1017) + '\u2028']: 'escaped key longer than 1024' };
  const generated = yaml(JSON.stringify(obj));
  assert.doesNotMatch(generated, /[\u007f-\u009f\ufffe\uffff]/u);
  assert.deepEqual(readYaml(generated), obj);
  assert.deepEqual(JSON.parse(json(generated)), obj);
  for (const value of [false, null, true, '4e0', 'null', [], {}]) {
    assert.deepEqual(JSON.parse(json(yaml(JSON.stringify(value)))), value);
  }
});

test('syntax and conflicting or unsupported keys are reported at a useful source position', () => {
  for (const [convert, source, issue, line] of [
    [json, 'x: a\nx: a', 'yaml-key', 2],
    [json, 'x: ok\n- true', 'yaml-syntax', 2],
    [json, '200: ok\n"200": duplicate', 'yaml-key', 2],
    [json, 'x: ok\n---\na: first\na: duplicate', 'yaml-key', 4],
    [json, '<<: {first: a}\n<<: {second: b}', 'yaml-key', 2],
    [json, 'x: ok\n<<: [a]', 'yaml-merge', 2],
    [json, 'x: &x ok\n---\ncopy: *x', 'yaml-alias', 3],
    [json, 'true: boolean', 'yaml-key', 1],
    [json, '? [1, 2]\n: value', 'yaml-key', 1],
    [yaml, '{"foo": 1,\n "foo": 2}', 'yaml-key', 2],
    [yaml, '{"slot": [],\n "slot": {}}', 'yaml-key', 2],
    [yaml, '{"foo": 1,\n}', 'json-syntax', 2],
  ]) {
    assert.throws(() => convert(source), error => error.issue === issue &&
      error.details.line === line && error.details.column > 0 && error.details.offset >= 0, source);
  }
});

test('OpenAPI response codes and large numeric keys become exact strings with one notice', () => {
  const notes = new Set();
  const result = convertYamlJson('responses:\n  200: {description: OK}\n  404: missing\n9007199254740993123: "0042"', 'yaml', notes);
  assert.deepEqual(JSON.parse(result), { responses: { 200: { description: 'OK' }, 404: 'missing' }, '9007199254740993123': '0042' });
  assert.deepEqual([...notes], ['keys']);
});

test('Compose merges respect source priority, explicit overrides, literal << and inert property names', () => {
  const input = 'x-base: &base {restart: always, mode: first, __proto__: original}\n' +
    'x-common: &common {restart: never, mode: second, port: 1111}\n' +
    'services:\n  api:\n    port: 8080\n    <<: [*base, *common]\n    image: alpine\n    restart: no\n' +
    '  worker: {<<: *common, name: "batch"}\nmessage: {"<<": literal}\n';
  const notes = new Set();
  const result = JSON.parse(convertYamlJson(input, 'yaml', notes));
  assert.deepEqual(result.services.api, { port: 8080, image: 'alpine', restart: 'no', mode: 'first', ['__proto__']: 'original' });
  assert.deepEqual(result.services.worker, { ...result['x-common'], name: 'batch' });
  assert.deepEqual(result.message, { '<<': 'literal' });
  assert.deepEqual([...notes], ['merge']);
});

test('Kubernetes documents keep their order and independent anchor scopes', () => {
  const input = 'kind: Service\nname: &id web\nref: *id\n...\n---\nkind: Deployment\nname: &id app\nref: *id\n';
  const notes = new Set();
  assert.deepEqual(JSON.parse(convertYamlJson(input, 'yaml', notes)), [
    { kind: 'Service', name: 'web', ref: 'web' }, { kind: 'Deployment', name: 'app', ref: 'app' },
  ]);
  assert.deepEqual([...notes], ['documents']);
  assert.deepEqual(JSON.parse(json('---\n---\nfalse\n---\n42')), [null, false, 42]);
  assert.equal(JSON.parse(json('---\n42\n...')), 42);
});

test('CR-only YAML files keep document boundaries, literal lines and escaped carriage returns', async () => {
  const source = '---\rnote: |\r  first\r  second\rescaped: "a\\rb"\r...\r---\r"0001"\r';
  const { text } = await readStructuredText(new File([source], 'notes.yml'));
  assert.deepEqual(JSON.parse(json(text)), [{ note: 'first\nsecond\n', escaped: 'a\rb' }, '0001']);
  assert.equal(JSON.parse(json('first\rsecond\r')), 'first second');
});

test('mixed YAML line endings preserve the location of a duplicate key', () => {
  const source = 'city: Paris\r\nnotes: ok\rdate: today\ncity: Lyon\r';
  assert.throws(() => json(source), error => error.issue === 'yaml-key' &&
    error.details.line === 4 && error.details.column === 1 && error.details.offset === source.lastIndexOf('city'));
});

test('block scalar chomping preserves physical line endings without inventing a final break after text', () => {
  for (const ending of ['\n', '\r\n', '\r']) {
    for (const mode of ['|', '>']) {
      for (const chomp of ['', '-', '+']) {
        const source = ['---', 'note: first', '---', 'tasks:', '  - !!str ' + mode + chomp + ' # script',
          '    build', '    publish  '].join(ending);
        const body = mode === '|' ? 'build\npublish  ' : 'build publish  ';
        for (const count of [0, 1, 2]) {
          const breaks = chomp === '-' ? 0 : chomp === '+' ? count : Math.min(count, 1);
          const expected = [{ note: 'first' }, { tasks: [body + '\n'.repeat(breaks)] }];
          assert.deepEqual(JSON.parse(json(source + ending.repeat(count))), expected);
        }
      }
    }
  }
  // The YAML Test Suite keeps a break for a final line of only spaces.
  assert.deepEqual(JSON.parse(json('- |+\n   ')), ['\n']);
  assert.deepEqual(JSON.parse(json('foo: |\n  x\n   ')), { foo: 'x\n \n' });
});

test('explicit indentation retains spaces in otherwise blank block scalars and their aliases', () => {
  for (const ending of ['\n', '\r\n', '\r']) {
    for (const mode of ['|', '>']) {
      const source = ['items:', '  - sample: &sample ' + mode + '2- # preserve one space', '       ',
        '    copy: *sample', 'clipped: ' + mode + '2', '    ', '', 'kept: ' + mode + '+2', '   ', '',
        'nested:', '  - ' + mode + '2-', '       first', '      ', '  - done', ''].join(ending);
      const expected = { items: [{ sample: ' ', copy: ' ' }], clipped: '  \n', kept: ' \n\n',
        nested: ['   first\n  ', 'done'] };
      const result = json(source);
      assert.deepEqual(JSON.parse(result), expected);
      assert.deepEqual(JSON.parse(json(yaml(result))), expected);
      assert.equal(JSON.parse(json(mode + '2-' + ending + '   ')), ' ');
    }
  }
});

test('custom tags remain data across scalar, sequence, mapping and nested CloudFormation references', () => {
  const input = 'name: !Ref Env\npath: !Join ["/", [!Ref Bucket, "files"]]\n' +
    'config: !Settings {code: !Name 0001, live: true}\n';
  const notes = new Set();
  const result = convertYamlJson(input, 'yaml', notes);
  assert.deepEqual(JSON.parse(result), {
    name: { '!Ref': 'Env' }, path: { '!Join': ['/', [{ '!Ref': 'Bucket' }, 'files']] },
    config: { '!Settings': { code: { '!Name': '0001' }, live: true } },
  });
  assert.deepEqual([...notes], ['tags']);
  assert.deepEqual(readYaml(yaml(result)), JSON.parse(result));
  assert.deepEqual(JSON.parse(json('%TAG !ns! tag:example.org,2026:\n---\n!ns!item hello')), { 'tag:example.org,2026:item': 'hello' });
});

test('YAML 1.1 directives opt in to legacy numbers and booleans without changing ordinary Actions workflows', () => {
  const notes = new Set();
  const result = convertYamlJson('%YAML 1.1\n---\n[yes, off, 0123, -0b11, +0xFA, 1_000, 1:03, -1:20.123456789012345678, 2024-01-01]', 'yaml', notes);
  assert.equal(result.replace(/\s/gu, ''), '[true,false,83,-3,250,1000,63,-80.123456789012345678,"2024-01-01"]');
  assert.deepEqual([...notes], ['legacy']);
  assert.deepEqual(JSON.parse(json('on: {push: {branches: [main]}}\nflag: off')), { on: { push: { branches: ['main'] } }, flag: 'off' });
});

test('unsupported data cannot be silently reinterpreted', () => {
  for (const source of ['!!timestamp 2020-01-01', '!!int hello', '%YAML 1.3\n---\na: 1']) {
    assert.throws(() => json(source), { issue: 'yaml-unsupported' });
  }
  for (const source of ['-.Inf', '.NaN', '+.inf']) assert.throws(() => json(source), { issue: 'yaml-number' });
  for (const source of ['a: *missing', 'a: &self [*self]']) assert.throws(() => json(source), { issue: 'yaml-alias' });
  assert.throws(() => yaml('"\\uD800"'), { issue: 'export-unpaired-surrogate' });
});

test('size, expansion and depth limits stop conversion rather than truncate content', () => {
  const repeated = 'defaults: &d {' + Array.from({ length: 200 }, (_, i) => 'f' + i + ': value').join(', ') +
    '}\nservice: {<<: [' + '*d, '.repeat(600) + ']}';
  assert.throws(() => json(repeated), { issue: 'export-size' });
  const aliases = ['v0: &v0 [0, 1]'];
  for (let i = 1; i < 22; i++) aliases.push('v' + i + ': &v' + i + ' [*v' + (i - 1) + ', *v' + (i - 1) + ']');
  assert.throws(() => json(aliases.join('\n')), { issue: 'export-size' });
  assert.throws(() => json('x: ' + '私'.repeat(700_000)), { issue: 'export-size' });
  assert.throws(() => json('[' + '1,'.repeat(100_002) + ']'), { issue: 'export-size' });
  assert.throws(() => json('x: &x ' + 'a'.repeat(100_000) + '\nlist: [' + '*x, '.repeat(100) + ']'), { issue: 'export-size' });
  assert.equal(JSON.parse(json('x: "' + '1,'.repeat(100_002) + '"')).x.length, 200_004);
  for (const convert of [json, yaml]) {
    assert.throws(() => convert('['.repeat(102) + ']'.repeat(102)), { issue: 'export-size' });
  }
});

test('reader exports the current object or selection and can save an individual JSONL record as YAML', async () => {
  const doc = await openDocument(new File(['{"order":{"id":9007199254740993},"cost":3.500}'], 'orders.json'), 'json');
  const file = await doc.convert({ format: 'yaml', scope: 'file' });
  assert.equal(file.blob.type, 'application/yaml');
  assert.equal(await file.blob.text(), 'order:\n  id: 9007199254740993\ncost: 3.500\n');
  const selection = await doc.convert({ format: 'yaml', scope: 'selection', ref: { path: ['order'] } });
  assert.equal(await selection.blob.text(), 'id: 9007199254740993\n');
  const lines = await openDocument(new File(['{"n":3}\n{"n":4}\n'], 'orders.jsonl'), 'lines');
  const row = await lines.convert({ format: 'yaml', scope: 'selection', ref: { row: 1, path: [] } });
  assert.deepEqual(readYaml(await row.blob.text()), { n: 4 });
  await assert.rejects(() => lines.convert({ format: 'yaml', scope: 'file' }), { issue: 'export-selection' });
});

test('directives are unique per document and are checked at the second declaration', () => {
  for (const source of [
    '%YAML 1.2\n%YAML 1.2\n---\ntrue',
    '%YAML 1.1\r\n%YAML 1.2\r\n---\nyes',
    '%TAG !biz! tag:example.net,2025:\n%TAG !biz! tag:example.org,2026:\n---\n!biz!order "A"',
  ]) {
    assert.throws(() => json(source), error => error.issue === 'yaml-syntax' &&
      error.details.line === 2 && error.details.column === 1);
  }
  const part = '%YAML 1.2\n%TAG !a! tag:example.org,2026:\n%TAG !b! tag:example.net,2026:\n---\n!a!id 42\n...\n';
  assert.deepEqual(JSON.parse(json(part + part)), Array(2).fill({ 'tag:example.org,2026:id': '42' }));
  assert.equal(JSON.parse(json('|\n  %YAML 1.1\n  %YAML 1.2\n')), '%YAML 1.1\n%YAML 1.2\n');
});

test('a trailing colon is part of a YAML anchor name and cannot alias a different name', () => {
  const source = 'one: &a: first\ntwo: &a second\ncopy: *a:\n';
  assert.deepEqual(JSON.parse(json(source)), { one: 'first', two: 'second', copy: 'first' });
  assert.throws(() => json('one: &a first\ncopy: *a:'), { issue: 'yaml-alias' });
  assert.throws(() => json('one: &a: [*a:]'), { issue: 'yaml-alias' });
});

test('standalone end markers never insert a null into a multi-document stream', () => {
  assert.deepEqual(JSON.parse(json('first\n...\n# gap\n...\nsecond\n')), ['first', 'second']);
  assert.deepEqual(JSON.parse(json('...\n---\n...\n...\n---\nnull\n...\n')), [null, null]);
  assert.equal(JSON.parse(json('...\nhello\n...\n...\n')), 'hello');
  assert.throws(() => json('# no document\n...\n'), { issue: 'yaml-syntax' });
});

test('file diagnostics address the original text even with a leading byte order mark', () => {
  for (const [convert, sample, marker] of [
    [json, 'site: one\r\nsite: two', 'site'],
    [yaml, '{\r\n "name": !}', '!'],
  ]) {
    for (const text of [sample, '\uFEFF' + sample]) {
      assert.throws(() => convert(text), error =>
        error.details.line === 2 && error.details.offset === text.lastIndexOf(marker));
    }
  }
});

const legacyHeader = '%YAML 1.1\n---\n';

test('YAML 1.1 distinguishes paths, seat labels and clock strings from octal and base-60 numbers', () => {
  const output = json(legacyHeader + 'workdir: .\ncode: 08\nstart: 08:30\nclock: [01:23:45, 0:00, -09:45, +08]\n' +
    'numbers: [0, -0, 010, +0123, 0b11, 0xA, 1:30, 01:30.5, 1_500, 3.00e+3, .5, 3.]\n');
  assert.deepEqual(JSON.parse(output), {
    workdir: '.', code: '08', start: '08:30', clock: ['01:23:45', '0:00', '-09:45', '+08'],
    numbers: [0, -0, 8, 83, 3, 10, 90, 90.5, 1500, 3000, 0.5, 3],
  });
  assert.deepEqual(JSON.parse(json(legacyHeader + '[E10, e0, +., -., .E+2, e-1]')), ['E10', 'e0', '+.', '-.', '.E+2', 'e-1']);
});

test('YAML 1.1 aliases preserve text identity without leaking legacy coercion into YAML 1.2', () => {
  const notes = new Set();
  const source = legacyHeader + '08: &slot 09:30\n8: *slot\nE10: .\n...\n%YAML 1.2\n---\n[08,0123,08:30,E10,.]\n';
  assert.deepEqual(JSON.parse(convertYamlJson(source, 'yaml', notes)),
    [{ '08': '09:30', '8': '09:30', E10: '.' }, [8, 123, '08:30', 'E10', '.']]);
  assert.deepEqual([...notes], ['legacy', 'keys', 'documents']);
  assert.throws(() => json(legacyHeader + '08: city\n"08": duplicate\n'), { issue: 'yaml-key' });
  assert.deepEqual(JSON.parse(json('[08,09,0123,08:30,E10,.]')), [8, 9, 123, '08:30', 'E10', '.']);
});

test('malformed explicit legacy numbers cannot silently become strings or zero', () => {
  for (const token of ['!!int 08', '!!int 08:30', '!!float E10', '!!float .']) {
    assert.throws(() => json(legacyHeader + token), { issue: 'yaml-unsupported' });
  }
  for (const token of ['.NaN', '.inf', '-.Inf']) assert.throws(() => json(legacyHeader + token), { issue: 'yaml-number' });
  assert.deepEqual(JSON.parse(json(legacyHeader + '[!!str 08, !!float 0.5, !!int 011, !!int 1:01]')), ['08', 0.5, 9, 61]);
});

test('simple keys count Unicode code points up to the colon, including tags and quoted delimiters', () => {
  const key = 'a'.repeat(1023) + '🦉';
  const other = '🦉'.repeat(1024);
  for (const name of [key, other]) {
    assert.deepEqual(JSON.parse(json('- ' + name + ': ok')), [{ [name]: 'ok' }]);
    assert.deepEqual(JSON.parse(json('[ ' + name + ': ok ]')), [{ [name]: 'ok' }]);
    for (const prefix of ['x', '!!str ', '&ticket ']) {
      assert.throws(() => json(prefix + name + ': value'), { issue: 'yaml-syntax' });
      assert.throws(() => json('[' + prefix + name + ': value]'), { issue: 'yaml-syntax' });
    }
    assert.throws(() => json(name + ' : value'), { issue: 'yaml-syntax' });
    assert.throws(() => json('"' + name + '": value'), { issue: 'yaml-syntax' });
    assert.deepEqual(JSON.parse(json('? ' + name + 'x\n: value')), { [name + 'x']: 'value' });
  }
  assert.throws(() => json(key + ': ok\nnext: [oops'), { issue: 'yaml-syntax' });
});

test('legacy line endings after a YAML comment cannot swallow the next field', () => {
  for (const ending of ['\u0085', '\u2028', '\u2029']) {
    const sample = 'city: 京都 # station' + ending + 'active: yes';
    const mixed = legacyHeader + sample + '\n...\n%YAML 1.2\n---\n' + sample + '\n';
    assert.deepEqual(JSON.parse(json(mixed)), [{ city: '京都', active: true }, { city: '京都' }]);
    assert.deepEqual(JSON.parse(json((legacyHeader + sample).replaceAll('\n', ending))), { city: '京都', active: true });
    assert.deepEqual(JSON.parse(json('label: "a' + ending + 'b"')), { label: 'a' + ending + 'b' });
  }
  assert.deepEqual(JSON.parse(json(legacyHeader + 'notes: |\n  first\u0085  second\n')), { notes: 'first\nsecond\n' });
  assert.deepEqual(JSON.parse(json(legacyHeader + 'notes: "first\\Lsecond\\P"')), { notes: 'first\u2028second\u2029' });
});

test('literal YAML 1.1 separators retain their values and ambiguous folded breaks are not lost', () => {
  for (const ending of ['\u2028', '\u2029']) {
    const text = 'notes: |\n  a' + ending + '  b\n';
    assert.deepEqual(JSON.parse(json(legacyHeader + text)), { notes: 'a' + ending + 'b\n' });
    assert.throws(() => json(legacyHeader + text.replace('|', '>')), { issue: 'yaml-unsupported' });
  }
});

test('a quoted version example cannot opt the rest of a document into YAML 1.1', () => {
  for (const mark of ['\u0085', '\u2028', '\u2029']) {
    for (const quote of ['"', "'"]) {
      assert.equal(JSON.parse(json(quote + 'hello\n%YAML 1.1\nworld' + mark + 'before' + quote)), 'hello %YAML 1.1 world' + mark + 'before');
    }
    for (const directive of ['\uFEFF%YAML 1.2', '%TAG !e! tag:example.org,2000:']) {
      const stream = legacyHeader + 'active: yes\n...\n' + directive + '\n---\nmsg: "a' + mark + 'b"';
      assert.deepEqual(JSON.parse(json(stream)), [{ active: true }, { msg: 'a' + mark + 'b' }]);
    }
  }
});

test('legacy block headers are separate from scalar content, including explicitly typed values', () => {
  for (const mark of ['\u2028', '\u2029']) {
    const source = legacyHeader + 'val: !!int |-' + mark + '  7\nactive: !!bool |-' + mark + '  true\n' +
      'msg: >' + mark + '  one\n  two\nshort: >-\n  note' + mark + 'next: 7\n';
    assert.deepEqual(JSON.parse(json(source)), { val: 7, active: true, msg: 'one two\n', short: 'note', next: 7 });
  }
});
