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

test('formatting inside formatting, words with _ and maths with * stay as they are, bare links', () => {
  assert.deepStrictEqual(inline('**[Docs](https://a.com)**'), [{ t: 'b', v: '[Docs](https://a.com)', kids: [{ t: 'a', v: 'Docs', href: 'https://a.com' }] }]);
  assert.deepStrictEqual(inline('Use **bold *and italic***')[1].kids, [{ t: 'text', v: 'bold ' }, { t: 'i', v: 'and italic' }]);
  assert.deepStrictEqual(inline('***both***'), [{ t: 'b', v: 'both', kids: [{ t: 'i', v: 'both' }] }]);
  assert.deepStrictEqual(inline('my_file_name.txt and 2*3*4 and 5*x + 3*y'), [{ t: 'text', v: 'my_file_name.txt and 2*3*4 and 5*x + 3*y' }]);
  assert.deepStrictEqual(inline('see https://example.com/page. Done'), [{ t: 'text', v: 'see ' }, { t: 'a', v: 'https://example.com/page', href: 'https://example.com/page' }, { t: 'text', v: '. Done' }]);
  assert.deepStrictEqual(inline('~~old~~'), [{ t: 's', v: 'old' }]);
  const l = parse('1. one\n2. two\n   - sub a\n   - sub b\n3. three')[0];
  assert.deepStrictEqual(l.depths, [0, 0, 1, 1, 0], 'sub-points are nested, not numbered 3 and 4');
});
