import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate } from '../src/template.js';

test('renders basic placeholders and leaves plain text intact', () => {
  assert.equal(renderTemplate('Hello, {{ name }}!', { name: 'World' }), 'Hello, World!');
  assert.equal(renderTemplate('no tags here', { name: 'World' }), 'no tags here');
});

test('missing keys render as empty string by default', () => {
  assert.equal(renderTemplate('[{{ missing }}]', { name: 'World' }), '[]');
});

test('escapes HTML special characters in double-brace tags', () => {
  const data = { html: `<a href="x">Tom & Jerry's</a>` };
  assert.equal(
    renderTemplate('{{ html }}', data),
    '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
  );
});

test('resolves nested object paths and array indexes', () => {
  const data = { user: { name: 'Ada' }, items: [{ title: 'First' }, { title: 'Second' }] };
  assert.equal(
    renderTemplate('{{ user.name }}: {{ items.0.title }}, {{ items.1.title }}', data),
    'Ada: First, Second',
  );
});

test('supports chained filters and default fallback', () => {
  const data = { name: '  Ada  ' };
  assert.equal(renderTemplate('{{ name | trim | upper }}', data), 'ADA');
  assert.equal(renderTemplate('{{ missing | default("N/A") | lower }}', data), 'n/a');
});

test('strict mode rejects missing paths and unclosed tags are errors', () => {
  assert.throws(() => renderTemplate('{{ missing }}', {}, { strict: true }), /missing path/i);
  assert.throws(() => renderTemplate('Hello {{ name', { name: 'Ada' }), /unclosed/i);
});
