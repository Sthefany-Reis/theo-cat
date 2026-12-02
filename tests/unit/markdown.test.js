'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parse, inline } = require('../../src/shared/markdown');

test('fenced code keeps its language and exact text', () => {
  const b = parse('Here:\n\n```cpp\nint* p = &x;\nstd::cout << *p;\n```\nDone.');
  assert.deepStrictEqual(b.map(x => x.type), ['para', 'code', 'para']);
  assert.strictEqual(b[1].lang, 'cpp');
  assert.strictEqual(b[1].code, 'int* p = &x;\nstd::cout << *p;');
  assert.strictEqual(b[1].closed, true);
});

test('an unclosed fence while streaming is still shown as code', () => {
  const b = parse('```python\nprint("hi")');
  assert.strictEqual(b[0].type, 'code');
  assert.strictEqual(b[0].closed, false);
  assert.strictEqual(b[0].code, 'print("hi")');
});

test('headings, lists, quotes, rules and tables', () => {
  const b = parse('# Title\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n---\n\n| Req | In CV? |\n|---|---|\n| C++ | Yes (page 1) |');
  assert.deepStrictEqual(b.map(x => x.type), ['heading', 'list', 'list', 'quote', 'hr', 'table']);
  assert.strictEqual(b[2].ordered, true);
  assert.strictEqual(b[5].rows[0][1][0].v, 'Yes (page 1)');
});

test('inline formatting is data, and raw HTML stays plain text', () => {
  assert.deepStrictEqual(inline('use `p->x` and **care**'), [
    { t: 'text', v: 'use ' }, { t: 'code', v: 'p->x' }, { t: 'text', v: ' and ' }, { t: 'b', v: 'care' },
  ]);
  const html = parse('<img src=x onerror=alert(1)> hi');
  assert.deepStrictEqual(html, [{ type: 'para', inl: [{ t: 'text', v: '<img src=x onerror=alert(1)> hi' }] }]);
});

test('only http(s) links become links', () => {
  assert.deepStrictEqual(inline('[docs](https://example.com/a)'), [{ t: 'a', v: 'docs', href: 'https://example.com/a' }]);
  assert.deepStrictEqual(inline('[bad](javascript:alert(1))'), [{ t: 'text', v: '[bad](javascript:alert(1))' }]);
});
