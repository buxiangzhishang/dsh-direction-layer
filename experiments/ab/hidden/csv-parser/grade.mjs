import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/csv.js')).href}?t=${Date.now()}`);
const parseCsv = mod.parseCsv;
const cases = [
  ['empty input', '', []],
  ['simple LF rows', 'a,b\n1,2', [['a', 'b'], ['1', '2']]],
  ['CRLF rows', 'a,b\r\n1,2', [['a', 'b'], ['1', '2']]],
  ['single trailing newline ignored', 'a,b\n', [['a', 'b']]],
  ['CRLF trailing newline ignored', 'a,b\r\n', [['a', 'b']]],
  ['quoted comma', '"a,b",c\n1,2', [['a,b', 'c'], ['1', '2']]],
  ['escaped double quote', '"a""b",c', [['a"b', 'c']]],
  ['quoted field with LF', '"line1\nline2",x\n1,2', [['line1\nline2', 'x'], ['1', '2']]],
  ['quoted field with CRLF', '"line1\r\nline2",x', [['line1\r\nline2', 'x']]],
  ['trailing empty field', 'a,b,', [['a', 'b', '']]],
  ['leading empty field', ',a', [['', 'a']]],
  ['quoted empty field', '"",a', [['', 'a']]],
  ['spaces preserved', '  a ,"  b  "', [['  a ', '  b  ']]],
  ['unicode content', '"中文,标题",值', [['中文,标题', '值']]],
  ['quoted fields adjacent', '"a,b","c""d",e', [['a,b', 'c"d', 'e']]],
  ['multi row trailing field', 'h1,h2,\n1,2,\n', [['h1', 'h2', ''], ['1', '2', '']]],
  ['quoted last field at EOL', 'a,"b,c"', [['a', 'b,c']]],
];

let passed = 0;
const details = [];
for (const [name, input, expected] of cases) {
  try {
    assert.equal(typeof parseCsv, 'function', 'parseCsv must be exported as a function');
    const before = String(input);
    const actual = parseCsv(input);
    assert.deepEqual(actual, expected);
    assert.equal(String(input), before, 'input must not be mutated');
    passed += 1;
    details.push({ name, ok: true });
  } catch (error) {
    details.push({ name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'csv-parser', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
