import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/template.js')).href}?t=${Date.now()}`);
const renderTemplate = mod.renderTemplate;

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

const missingError = (path) => (error) => {
  assert.ok(error instanceof Error, 'must throw an Error');
  assert.match(String(error.message), /missing path/i);
  assert.ok(String(error.message).includes(path), `message should include missing path ${path}`);
  return true;
};

check('basic interpolation and surrounding text', () => {
  assert.equal(renderTemplate('Hello, {{ name }}!', { name: 'World' }), 'Hello, World!');
  assert.equal(renderTemplate('{{name}}/{{  name  }}', { name: 'A' }), 'A/A');
  assert.equal(renderTemplate('', {}), '');
  assert.equal(renderTemplate('plain text', { name: 'x' }), 'plain text');
});

check('non-string template throws TypeError', () => {
  const badTemplates = [null, undefined, 123, true, ['{{ name }}'], { toString: () => '{{ name }}' }];
  for (const bad of badTemplates) {
    assert.throws(() => renderTemplate(bad, { name: 'x' }), TypeError, `template=${String(bad)}`);
  }
});

check('nested object paths', () => {
  const data = { user: { profile: { name: 'Ada', address: { city: 'London' } } } };
  assert.equal(renderTemplate('{{ user.profile.name }}', data), 'Ada');
  assert.equal(renderTemplate('{{user.profile.name}}', data), 'Ada');
  assert.equal(renderTemplate('{{ user.profile.address.city }}', data), 'London');
  assert.equal(
    renderTemplate('Hi {{ user.profile.name }} from {{ user.profile.address.city }}', data),
    'Hi Ada from London',
  );
});

check('array index paths and root array data', () => {
  const data = {
    items: [{ title: 'First' }, { title: 'Second' }, { title: 'Third' }],
    matrix: [[1, 2], [3, 4]],
  };
  assert.equal(renderTemplate('{{ items.0.title }}', data), 'First');
  assert.equal(renderTemplate('{{ items.2.title }}', data), 'Third');
  assert.equal(renderTemplate('{{ matrix.0.0 }}-{{ matrix.1.1 }}', data), '1-4');
  assert.equal(renderTemplate('{{ items.length }}', data), '');
  assert.equal(renderTemplate('{{ items.9.title | default("none") }}', data), 'none');
  assert.equal(renderTemplate('{{ 0.name }}', [{ name: 'root-array' }]), 'root-array');
  assert.equal(renderTemplate('{{ 1.name }}', [{ name: 'root-array' }]), '');
});

check('missing paths render empty in non-strict mode', () => {
  const data = { user: { name: 'Ada' }, items: [{ title: 't' }] };
  assert.equal(renderTemplate('[{{ missing }}]', data), '[]');
  assert.equal(renderTemplate('[{{ user.age }}]', data), '[]');
  assert.equal(renderTemplate('[{{ user.name.first }}]', data), '[]');
  assert.equal(renderTemplate('[{{ items.5.title }}]', data), '[]');
  assert.equal(renderTemplate('[{{ a.b.c }}]', {}), '[]');
  assert.equal(renderTemplate('[{{ a.b }}]', { a: 5 }), '[]');
  assert.equal(renderTemplate('[{{ items.length }}]', data), '[]');
  assert.equal(renderTemplate('[{{ a }}]', null), '[]');
  assert.equal(renderTemplate('[{{ a }}]', undefined), '[]');
});

check('only own properties are resolved, prototype chain is ignored', () => {
  const proto = { inherited: 'secret' };
  const data = Object.create(proto);
  data.own = 'ok';
  assert.equal(renderTemplate('{{ own }}', data), 'ok');
  for (const path of ['inherited', 'toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    assert.equal(renderTemplate(`[{{ ${path} }}]`, data), '[]', path);
  }
  assert.equal(renderTemplate('[{{ toString }}]', {}), '[]');
  assert.equal(renderTemplate('[{{ constructor }}]', {}), '[]');
  assert.equal(renderTemplate('[{{ __proto__ }}]', {}), '[]');
  assert.equal(renderTemplate('[{{ toString | default("none") }}]', {}), '[none]');
});

check('null and undefined are missing while other falsy values are present', () => {
  const data = { nul: null, undef: undefined, zero: 0, no: false, empty: '', nan: NaN };
  assert.equal(renderTemplate('{{ nul }}|{{ undef }}|{{ missing }}', data), '||');
  assert.equal(renderTemplate('{{ zero }}|{{ no }}|{{ empty }}|{{ nan }}', data), '0|false||NaN');
  assert.equal(renderTemplate('{{ zero | default("D") }}', data), '0');
  assert.equal(renderTemplate('{{ no | default("D") }}', data), 'false');
  assert.equal(renderTemplate('{{ empty | default("D") }}', data), '');
  assert.equal(renderTemplate('{{ nan | default("D") }}', data), 'NaN');
  assert.equal(renderTemplate('{{ nul | default("D") }}', data), 'D');
  assert.equal(renderTemplate('{{ undef | default("D") }}', data), 'D');
  assert.equal(renderTemplate('{{ absent | default("D") }}', data), 'D');
});

check('HTML escaping of all five characters', () => {
  const data = {
    html: `<a href="x" title='y'>Tom & Jerry's</a>`,
    amp: '&amp;',
    tag: '<b>bold</b>',
  };
  assert.equal(
    renderTemplate('{{ html }}', data),
    '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
  );
  assert.equal(renderTemplate('{{ amp }}', data), '&amp;amp;');
  assert.equal(renderTemplate('{{ tag }}', data), '&lt;b&gt;bold&lt;/b&gt;');
  assert.equal(renderTemplate('<p>{{ tag }}</p>', data), '<p>&lt;b&gt;bold&lt;/b&gt;</p>');
});

check('triple braces output raw values', () => {
  const data = { html: `<b class="x">Tom & Jerry's</b>`, user: { name: 'Ada' } };
  assert.equal(renderTemplate('{{{ html }}}', data), data.html);
  assert.equal(renderTemplate('{{{html}}}', data), data.html);
  assert.equal(renderTemplate('{{{ user.name }}}', data), 'Ada');
  assert.equal(renderTemplate('<div>{{{ html }}}</div>', data), `<div>${data.html}</div>`);
  assert.equal(
    renderTemplate('{{ html }}', data),
    '&lt;b class=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/b&gt;',
  );
});

check('upper, lower and trim filters', () => {
  const data = { name: '  Ada Lovelace  ', mixed: 'MiXeD', padded: '  a  b  ' };
  assert.equal(renderTemplate('{{ name | trim }}', data), 'Ada Lovelace');
  assert.equal(renderTemplate('{{ name | trim | upper }}', data), 'ADA LOVELACE');
  assert.equal(renderTemplate('{{ name | upper | trim }}', data), 'ADA LOVELACE');
  assert.equal(renderTemplate('{{ mixed | lower }}', data), 'mixed');
  assert.equal(renderTemplate('{{ mixed | upper }}', data), 'MIXED');
  assert.equal(renderTemplate('{{ padded | trim }}', data), 'a  b');
  assert.equal(renderTemplate('{{ name|upper }}', data), '  ADA LOVELACE  ');
  assert.equal(renderTemplate('{{ mixed | lower | upper }}', data), 'MIXED');
  assert.equal(renderTemplate('{{ missing | upper }}', data), '');
  assert.equal(renderTemplate('{{ missing | lower }}', data), '');
  assert.equal(renderTemplate('{{ missing | trim }}', data), '');
});

check('default filter only replaces missing values', () => {
  const data = { empty: '', zero: 0, no: false, nul: null, name: 'Ada' };
  assert.equal(renderTemplate('{{ missing | default("N/A") }}', data), 'N/A');
  assert.equal(renderTemplate('{{ nul | default("N/A") }}', data), 'N/A');
  assert.equal(renderTemplate('{{ empty | default("N/A") }}', data), '');
  assert.equal(renderTemplate('{{ zero | default("N/A") }}', data), '0');
  assert.equal(renderTemplate('{{ no | default("N/A") }}', data), 'false');
  assert.equal(renderTemplate('{{ name | default("N/A") }}', data), 'Ada');
  assert.equal(renderTemplate('{{ missing | default("") }}', data), '');
  assert.equal(renderTemplate('{{ missing | default("no value here") }}', data), 'no value here');
  assert.equal(
    renderTemplate('{{ missing | default("<b>&</b>") }}', data),
    '&lt;b&gt;&amp;&lt;/b&gt;',
  );
  assert.equal(renderTemplate('{{{ missing | default("<b>&</b>") }}}', data), '<b>&</b>');
  assert.equal(renderTemplate('{{ missing | default("a | b") }}', data), 'a | b');
  assert.equal(renderTemplate('{{ missing | default("  hi  ") | trim | upper }}', data), 'HI');
  assert.equal(renderTemplate('{{ empty | trim | default("x") }}', data), '');
});

check('filter chains apply from left to right', () => {
  const data = { raw: '  Hello World  ', html: '<b>Hi</b>', absent: undefined };
  assert.equal(renderTemplate('{{ raw | trim | lower | upper }}', data), 'HELLO WORLD');
  assert.equal(renderTemplate('{{ raw | trim | default("x") | lower }}', data), 'hello world');
  assert.equal(renderTemplate('{{ absent | default("  Ada  ") | trim | lower }}', data), 'ada');
  assert.equal(renderTemplate('{{ html | upper }}', data), '&lt;B&gt;HI&lt;/B&gt;');
  assert.equal(renderTemplate('{{{ html | upper }}}', data), '<B>HI</B>');
  assert.equal(renderTemplate('{{ html | trim | lower }}', data), '&lt;b&gt;hi&lt;/b&gt;');
  assert.equal(renderTemplate('{{ absent | default("x") | default("y") }}', data), 'x');
  assert.equal(renderTemplate('{{ absent | upper | default("fallback") }}', data), 'fallback');
  assert.equal(renderTemplate('{{ absent | trim | lower | default("fallback") }}', data), 'fallback');
});

check('strict mode throws Error for missing and null paths', () => {
  assert.throws(() => renderTemplate('Hello {{ missing }}', {}, { strict: true }), missingError('missing'));
  assert.throws(
    () => renderTemplate('{{ user.name }}', { user: {} }, { strict: true }),
    missingError('user.name'),
  );
  assert.throws(() => renderTemplate('{{ nil }}', { nil: null }, { strict: true }), missingError('nil'));
  assert.throws(
    () => renderTemplate('{{ items.3.title }}', { items: [] }, { strict: true }),
    missingError('items.3.title'),
  );
  assert.throws(() => renderTemplate('{{{ missing }}}', {}, { strict: true }), missingError('missing'));
  assert.throws(
    () => renderTemplate('{{ missing | upper }}', {}, { strict: true }),
    missingError('missing'),
  );
  assert.throws(
    () => renderTemplate('{{ nil | trim | lower }}', { nil: null }, { strict: true }),
    missingError('nil'),
  );
});

check('strict mode accepts present falsy values and default fallbacks', () => {
  const data = { zero: 0, no: false, empty: '', nul: null };
  assert.equal(renderTemplate('{{ zero }}|{{ no }}|{{ empty }}', data, { strict: true }), '0|false|');
  assert.equal(
    renderTemplate('{{ missing | default("fallback") }}', data, { strict: true }),
    'fallback',
  );
  assert.equal(
    renderTemplate('{{ nul | default("fallback") }}', data, { strict: true }),
    'fallback',
  );
  assert.equal(
    renderTemplate('{{{ missing | default("<x>") }}}', data, { strict: true }),
    '<x>',
  );
  assert.equal(renderTemplate('{{ missing }}', data, { strict: false }), '');
  assert.equal(renderTemplate('{{ missing }}', data, {}), '');
});

check('strict mode reports the first missing tag from left to right', () => {
  assert.throws(
    () => renderTemplate('{{ first.missing }}-{{ second.missing }}', {}, { strict: true }),
    missingError('first.missing'),
  );
});

check('unknown filters throw Error mentioning unknown filter', () => {
  const templates = [
    '{{ name | capitalize }}',
    '{{ name | UPPER }}',
    '{{ name | upper | bogus }}',
    '{{ name | length }}',
    '{{{ name | reverse }}}',
  ];
  for (const template of templates) {
    assert.throws(
      () => renderTemplate(template, { name: 'ada' }),
      (error) => {
        assert.ok(error instanceof Error, 'must throw an Error');
        assert.match(String(error.message), /unknown filter/i);
        return true;
      },
      `template=${template}`,
    );
  }
});

check('malformed filter usage throws Error', () => {
  const templates = [
    '{{ name | }}',
    '{{ name | upper("x") }}',
    '{{ name | lower() }}',
    '{{ name | trim(" ") }}',
    '{{ name | default }}',
    '{{ name | default() }}',
    "{{ name | default('x') }}",
    '{{ name | default(42) }}',
    '{{ name | default("x" }}',
    '{{ name | default ("x") }}',
    '{{ name | default( "x" ) }}',
    '{{ name | default("x") extra }}',
    '{{ name | default("a\\b") }}',
    '{{ name || upper }}',
    '{{ name | upper lower }}',
  ];
  for (const template of templates) {
    assert.throws(() => renderTemplate(template, { name: 'ada' }), Error, `template=${template}`);
  }
});

check('invalid expressions and paths throw Error', () => {
  const templates = [
    '{{ }}',
    '{{}}',
    '{{{ }}}',
    '{{ user..name }}',
    '{{ user. }}',
    '{{ .user }}',
    '{{ user name }}',
    '{{ user-name }}',
    '{{ | upper }}',
    '{{ 123abc }}',
    '{{ name | upper | }}',
  ];
  for (const template of templates) {
    assert.throws(
      () => renderTemplate(template, { user: { name: 'Ada' }, name: 'Ada' }),
      Error,
      `template=${template}`,
    );
  }
});

check('unclosed tags throw Error mentioning unclosed', () => {
  const templates = ['Hello {{ name', '{{', '{{ name', 'x {{{ name }}', '{{{ name }}', '{{ name }', '{{{ name }', 'abc {{ user.name '];
  for (const template of templates) {
    assert.throws(
      () => renderTemplate(template, { name: 'Ada', user: { name: 'Ada' } }),
      (error) => {
        assert.ok(error instanceof Error, 'must throw an Error');
        assert.match(String(error.message), /unclosed/i);
        return true;
      },
      `template=${template}`,
    );
  }
});

check('delimiter edge cases and literal braces', () => {
  const data = { name: 'Ada', other: 'B' };
  assert.equal(renderTemplate('a }} b', data), 'a }} b');
  assert.equal(renderTemplate('a { b } c', data), 'a { b } c');
  assert.equal(renderTemplate('{{ name }}}', data), 'Ada}');
  assert.equal(renderTemplate('{{{ name }}}}', data), 'Ada}');
  assert.equal(renderTemplate('{{ name }}}}', data), 'Ada}}');
  assert.equal(renderTemplate('{{{ name }}}', data), 'Ada');
  assert.equal(renderTemplate('\\{{ name }}', data), '\\Ada');
  assert.equal(renderTemplate('{{name}}{{other}}', data), 'AdaB');
  assert.equal(renderTemplate('{{ name }}-{{{ name }}}', data), 'Ada-Ada');
});

check('does not mutate inputs and returns a string', () => {
  const data = { user: { name: '  Ada  ' }, items: [{ title: '<b>Hi</b>' }], zero: 0 };
  const snapshot = structuredClone(data);
  const template = '{{ user.name | trim | upper }} {{ items.0.title | default("x") }} {{ zero }}';
  const output = renderTemplate(template, data);
  assert.equal(typeof output, 'string');
  assert.equal(output, 'ADA &lt;b&gt;Hi&lt;/b&gt; 0');
  assert.deepEqual(data, snapshot);
  const frozen = Object.freeze({
    user: Object.freeze({ name: 'Ada' }),
    items: Object.freeze([Object.freeze({ title: 'x' })]),
  });
  assert.equal(renderTemplate('{{ user.name }}:{{ items.0.title }}', frozen), 'Ada:x');
});

check('combined integration across paths, filters, escaping and strict fallbacks', () => {
  const data = {
    title: '  welcome to <ab>  ',
    user: { name: 'Ada', bio: null, tags: ['<b>math</b>', 'code & poetry'] },
    items: [{ title: 'First' }, { title: 'Second' }],
    rawBadge: '<span class="badge">NEW</span>',
    count: 0,
    ratio: 3.5,
  };
  const template = [
    '<h1>{{ title | trim | upper }}</h1>',
    '<p>{{ user.name | default("anonymous") }} — {{ user.bio | default("no bio") }}</p>',
    '<ul><li>{{ items.0.title | upper }}</li><li>{{ items.1.title | lower }}</li></ul>',
    '<p>{{ user.tags.0 }}</p><p>{{{ rawBadge }}}</p>',
    '<p>{{ missing.value | default("n/a") }}|{{ count }}|{{ ratio }}|{{ items.9.title | default("none") }}</p>',
  ].join('');
  const expected = [
    '<h1>WELCOME TO &lt;AB&gt;</h1>',
    '<p>Ada — no bio</p>',
    '<ul><li>FIRST</li><li>second</li></ul>',
    '<p>&lt;b&gt;math&lt;/b&gt;</p><p><span class="badge">NEW</span></p>',
    '<p>n/a|0|3.5|none</p>',
  ].join('');
  assert.equal(renderTemplate(template, data), expected);
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    assert.equal(typeof renderTemplate, 'function', 'renderTemplate must be exported as a function');
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'template-engine', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
