// Papa Parse publishes its test vectors as JS. Read literal data only, never import the file.
import { parse } from '@babel/parser';
import assert from 'node:assert/strict';
import { stdin } from 'node:process';
import { text } from 'node:stream/consumers';
import { delimitedReader } from '../../src/shared/tabular.js';

function fields(node) {
  assert.equal(node.type, 'ObjectExpression');
  return Object.fromEntries(node.properties.map(property => {
    assert.equal(property.type, 'ObjectProperty');
    assert.ok(!property.computed);
    return [property.key.name ?? property.key.value, property.value];
  }));
}

function strings(node) {
  if (node.type === 'ArrayExpression') return node.elements.map(strings);
  assert.equal(node.type, 'StringLiteral');
  return node.value;
}

const declarations = parse(await text(stdin)).program.body.flatMap(node => node.declarations ?? []);
const vectors = declarations.find(node => node.id.name === 'CORE_PARSER_TESTS').init.elements;
let valid = 0, invalid = 0, cuts = 0;
for (const vector of vectors) {
  const entry = fields(vector);
  // Limit the comparison to enabled cases with default dialect and a literal input.
  if (entry.disabled?.value || entry.config?.properties.length || entry.input.type !== 'StringLiteral') continue;
  const input = strings(entry.input);
  const title = strings(entry.description);
  const expected = fields(entry.expected);
  const error = expected.errors.elements[0];
  const rows = strings(expected.data);
  if (error) invalid++;
  else valid++;
  // A final record terminator does not create an extra row here. Keep interior blanks.
  if (title === 'One column input with empty fields') {
    assert.ok(input.endsWith('\n'));
    assert.deepEqual(rows.pop(), ['']);
  }
  for (let index = 0; index <= input.length; index++) {
    const output = [];
    const reader = delimitedReader(',', row => output.push(row));
    function read() {
      reader.write(input.slice(0, index));
      reader.write(input.slice(index));
      reader.close();
    }
    const where = title + ' at offset ' + index;
    if (error) {
      const code = strings(fields(error).code);
      assert.ok(code === 'MissingQuotes' || code === 'InvalidQuotes');
      assert.throws(read, code === 'MissingQuotes' ? /missing its closing quote/u : /quoted field must be followed/u, where);
    } else {
      read();
      assert.deepEqual(output, rows, where);
    }
    cuts++;
  }
}
assert.deepEqual({ valid, invalid, cuts }, { valid: 35, invalid: 5, cuts: 515 });
console.log('Papa Parse core fixtures at every two-chunk boundary', { valid, invalid, cuts });
