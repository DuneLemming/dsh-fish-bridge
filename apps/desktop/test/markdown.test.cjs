const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const source = fs.readFileSync(path.join(__dirname, '..', 'ui', 'markdown.js'), 'utf8');
const allowedTags = new Set(['div', 'span', 'p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'em', 'del', 'pre', 'code', 'ul', 'ol', 'li', 'blockquote', 'hr', 'table',
  'thead', 'tbody', 'tr', 'th', 'td', 'input']);

// This is a tree, not a textContent stub: append moves existing nodes, text
// aggregates descendants (BR contributes no characters), and replacement detaches.
function createRenderer() {
  const created = [];
  class Node {
    constructor(type, value = '') {
      this.nodeType = type;
      this.nodeValue = type === 3 ? value : null;
      this.childNodes = [];
      this.parentNode = null;
      this.ownerDocument = document;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get children() { return this.childNodes.filter(node => node.nodeType === 1); }
    get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(node => node.textContent).join(''); }
    set textContent(_) { assert.fail('The renderer must use text nodes, not replace nested content'); }
    append(...nodes) {
      for (const node of nodes) {
        assert.ok(node instanceof Node, 'Only DOM nodes may be appended');
        assert.notEqual(node, this);
        if (node.parentNode) {
          const siblings = node.parentNode.childNodes;
          siblings.splice(siblings.indexOf(node), 1);
        }
        this.childNodes.push(node);
        node.parentNode = this;
      }
    }
    replaceChildren(...nodes) {
      for (const node of this.childNodes) node.parentNode = null;
      this.childNodes = [];
      this.append(...nodes);
    }
  }
  class Element extends Node {
    constructor(tag) {
      super(1);
      assert.ok(allowedTags.has(tag), `Unsafe/unexpected DOM element: ${tag}`);
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.attributes = new Map();
      this.type = '';
      this.checked = false;
      this.disabled = false;
      for (const name of ['innerHTML', 'outerHTML', 'href', 'src', 'srcset', 'style', 'onclick', 'onerror']) {
        Object.defineProperty(this, name, {
          get() { assert.fail(`Unsafe DOM access: ${name}`); },
          set() { assert.fail(`Unsafe DOM mutation: ${name}`); }
        });
      }
    }
    setAttribute(name, value) {
      assert.ok(['start', 'aria-label', 'tabindex'].includes(name), `Unexpected attribute: ${name}`);
      this.attributes.set(name, String(value));
    }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
  }
  const document = {
    createElement(tag) { const node = new Element(tag); created.push(node); return node; },
    createTextNode(value) { assert.equal(typeof value, 'string'); const node = new Node(3, value); created.push(node); return node; }
  };
  const window = { document, fish: new Proxy({}, { get() { assert.fail('Markdown must not access IPC'); } }) };
  const context = vm.createContext({ window, document,
    fetch() { assert.fail('Markdown must not access the network'); },
    XMLHttpRequest() { assert.fail('Markdown must not access the network'); },
    Image() { assert.fail('Markdown must not load images'); }
  });
  vm.runInContext(source, context, { timeout: 1000 });
  const root = document.createElement('div');
  return { root, document, window, created,
    render(value) { window.fishMarkdown.render(root, value); return root; } };
}

function descendants(node, tag) {
  const result = [];
  const pending = [...node.childNodes];
  while (pending.length) {
    const child = pending.shift();
    if (child.tagName === tag.toUpperCase()) result.push(child);
    pending.unshift(...child.childNodes);
  }
  return result;
}
function classes(node, name) {
  return descendants(node, 'span').filter(child => child.className === name);
}
function tags(node) { return node.children.map(child => child.tagName); }

// Content and structure assertions use the executed module, never regex-only
// source matching as a substitute for rendering and checking the resulting DOM.
test('classic script exposes only a frozen render API and replaces nodes without touching the container', () => {
  const renderer = createRenderer();
  assert.deepEqual(Object.keys(renderer.window.fishMarkdown), ['render']);
  assert.equal(Object.isFrozen(renderer.window.fishMarkdown), true);
  renderer.root.className = 'message-text';
  renderer.render('# First');
  const previous = renderer.root.firstChild;
  assert.deepEqual(tags(renderer.root), ['H1']);
  assert.equal(previous.parentNode, renderer.root);
  renderer.render('Second');
  assert.equal(previous.parentNode, null);
  assert.equal(renderer.root.className, 'message-text');
  assert.deepEqual(tags(renderer.root), ['P']);
  assert.equal(renderer.root.textContent, 'Second');
  renderer.render('');
  assert.equal(renderer.root.childNodes.length, 0);
  assert.throws(() => renderer.render(null), /must be a string/);
});

test('paragraphs, headings, source line breaks and CRLF are rendered as semantic DOM', () => {
  const { render } = createRenderer();
  const root = render('# One\r\n\r\n## Two ##\r\nline one\nline two\n\n###### Six\n####### literal');
  assert.deepEqual(tags(root), ['H1', 'H2', 'P', 'H6', 'P']);
  assert.equal(root.children[1].textContent, 'Two');
  assert.equal(root.children[2].textContent, 'line oneline two');
  assert.deepEqual(tags(root.children[2]), ['BR']);
  assert.equal(root.children[4].textContent, '####### literal');
});

test('inline emphasis, bold, deletion, nesting and punctuation escapes preserve contents', () => {
  const { render } = createRenderer();
  const root = render('plain *italic* _also_ **bold** __strong__ ~~gone~~ ***both*** **outer _inner_** \\*literal\\* snake_case');
  assert.equal(descendants(root, 'strong').length, 4);
  assert.equal(descendants(root, 'em').length, 4);
  assert.equal(descendants(root, 'del')[0].textContent, 'gone');
  assert.equal(descendants(root, 'strong')[3].textContent, 'outer inner');
  assert.ok(root.textContent.endsWith('*literal* snake_case'));
});

test('inline code preserves spaces, markup, embedded shorter backticks and multiline text verbatim', () => {
  const { render } = createRenderer();
  const root = render('A ` **literal** <b> ` and ``one ` tick`` then `line\nnext`');
  assert.deepEqual(descendants(root, 'code').map(node => node.textContent), [' **literal** <b> ', 'one ` tick', 'line\nnext']);
  assert.equal(descendants(root, 'strong').length, 0);
  assert.equal(descendants(root, 'br').length, 0);
});

test('fenced code preserves every content line and never turns info strings into attributes', () => {
  const { render } = createRenderer();
  const root = render('````js onload="attack()"\n  <script>run()</script>\n```\n尾部\n\n````\n\n~~~html\n<img src=x>\n~~~');
  const code = descendants(root, 'code');
  assert.deepEqual(code.map(node => node.textContent), ['  <script>run()</script>\n```\n尾部\n\n', '<img src=x>\n']);
  assert.ok(code.every(node => node.className === '' && node.attributes.size === 0));
  for (const pre of descendants(root, 'pre')) {
    assert.equal(pre.getAttribute('tabindex'), '0');
    assert.equal(pre.getAttribute('aria-label'), '代码块，可横向滚动');
  }
});

test('unterminated fences retain their opening marker and the complete remaining source', () => {
  const { render } = createRenderer();
  const value = '```python\n  pending **text**\n\ntrailing\n';
  const root = render(value);
  assert.equal(root.textContent, value);
  assert.equal(root.firstChild.className, 'markdown-plain');
  assert.equal(root.firstChild.getAttribute('tabindex'), '0');
});

test('ordered, unordered and nested lists retain list numbering and continuation blocks', () => {
  const { render } = createRenderer();
  const root = render('- first\n  - nested **bold**\n  - next\n- second\n\n3. third\n4. fourth\n   continuation\n\nafter');
  assert.deepEqual(tags(root), ['UL', 'OL', 'P']);
  assert.equal(root.children[1].getAttribute('start'), '3');
  assert.equal(descendants(root, 'li').length, 6);
  assert.equal(descendants(root.children[0].children[0], 'ul')[0].children.length, 2);
  assert.equal(root.children[1].children[1].textContent, 'fourthcontinuation');
  assert.equal(root.children[2].textContent, 'after');
});

test('task lists are disabled checkboxes with checked state and accessible task labels', () => {
  const { render } = createRenderer();
  const root = render('- [ ] pending\n- [x] done\n- [X] **also done**\n- [q] not a task');
  const list = root.firstChild;
  assert.equal(list.className, 'markdown-task-list');
  const checkboxes = descendants(root, 'input');
  assert.deepEqual(checkboxes.map(node => node.checked), [false, true, true]);
  assert.ok(checkboxes.every(node => node.type === 'checkbox' && node.disabled));
  assert.equal(checkboxes[0].getAttribute('aria-label'), '未完成：pending');
  assert.equal(checkboxes[1].getAttribute('aria-label'), '已完成：done');
  assert.equal(list.children[3].textContent, '[q] not a task');
});

test('nested block quotes and horizontal rules use semantic elements', () => {
  const { render } = createRenderer();
  const root = render('> first\n>\n> > **second**\n\n---\n\n* * *\n\n___');
  assert.equal(descendants(root, 'blockquote').length, 2);
  assert.equal(descendants(root, 'strong')[0].textContent, 'second');
  assert.equal(descendants(root, 'hr').length, 3);
});

test('pipe tables support alignment, escaped pipes and inline content', () => {
  const { render } = createRenderer();
  const root = render('| Left | Center | Right |\n| :--- | :---: | ---: |\n| **one** | a\\|b | `three` |\n| four | five | six |');
  const wrapper = root.firstChild;
  assert.equal(wrapper.className, 'markdown-table-wrap');
  assert.equal(wrapper.getAttribute('tabindex'), '0');
  assert.equal(wrapper.getAttribute('aria-label'), '表格，可横向滚动');
  assert.equal(descendants(root, 'tr').length, 3);
  assert.deepEqual(descendants(root, 'th').map(node => node.className), ['markdown-align-left', 'markdown-align-center', 'markdown-align-right']);
  assert.deepEqual(descendants(root, 'td').map(node => node.textContent), ['one', 'a|b', 'three', 'four', 'five', 'six']);
});

test('tables do not discard malformed rows, overflow columns or unsupported separators', () => {
  const { render } = createRenderer();
  const root = render('a | b\n--- | ---\none | two | overflow\nrest');
  assert.equal(descendants(root, 'table').length, 1);
  assert.equal(descendants(root, 'td').length, 0);
  assert.equal(root.children[1].textContent, 'one | two | overflowrest');
  const malformed = 'a | b\n-- | nope\nraw | text';
  const second = render(malformed);
  assert.equal(descendants(second, 'table').length, 0);
  assert.equal(second.textContent, malformed.replaceAll('\n', ''));
});

test('links and images display labels and complete copyable destinations without active nodes', () => {
  const { render } = createRenderer();
  const root = render('[**guide**](https://example.test/a_(b)?x=1&y=2 "title") ![alt text](file:///tmp/private.png)');
  assert.equal(classes(root, 'markdown-link')[0].textContent, 'guide (https://example.test/a_(b)?x=1&y=2 "title")');
  assert.equal(classes(root, 'markdown-image')[0].textContent, '图片：alt text (file:///tmp/private.png)');
  assert.equal(classes(root, 'markdown-address').length, 2);
  assert.equal(descendants(root, 'input').length, 0);
});

test('unsafe schemes, local paths, raw HTML and entity text remain inert DOM text', () => {
  const { render, created } = createRenderer();
  const html = '<script>alert(1)</script> <img src="https://attacker.test/x" onerror="run()"> <iframe srcdoc="bad"></iframe> &lt;svg/onload=x&gt;';
  const root = render(`${html}\n[x](javascript:alert(1)) [y](data:text/html,<svg/onload=x>) ![z](https://attacker.test/pixel) [local](C:\\secret)`);
  assert.ok(root.textContent.startsWith(html));
  assert.ok(root.textContent.includes('javascript:alert(1)'));
  assert.ok(root.textContent.includes('data:text/html,<svg/onload=x>'));
  assert.ok(root.textContent.includes('C:\\secret'));
  assert.ok(created.filter(node => node.nodeType === 1).every(node => allowedTags.has(node.tagName.toLowerCase())));
  assert.equal(descendants(root, 'script').length, 0);
});

test('unsupported or malformed inline syntax is visible rather than dropped', () => {
  const { render } = createRenderer();
  for (const value of ['[label](unclosed', '![image][reference]', '`no closing tick', '**unclosed',
    '[unclosed', '****ambiguous****', '~~', '\\z', '[reference]: https://example.test']) {
    const root = render(value);
    assert.equal(root.textContent, value);
  }
});

test('long plain text and code are never length-truncated', () => {
  const { render } = createRenderer();
  const value = '中文🙂<raw> '.repeat(80000) + 'END-OF-TEXT';
  assert.equal(render(value).textContent, value);
  const code = 'const text = "**not markdown**";\n'.repeat(5000) + '// END-OF-CODE\n';
  assert.equal(descendants(render('```js\n' + code + '```'), 'code')[0].textContent, code);
  const hugeCode = '```js\n' + code.repeat(4) + '```';
  assert.equal(render(hugeCode).textContent, hugeCode);
  assert.equal(render(value).firstChild.className, 'markdown-plain');
});

test('a 32 MiB dense message bypasses indexing and preserves the original with constant DOM allocation', () => {
  const renderer = createRenderer();
  const value = '[(*`'.repeat(8 * 1024 * 1024) + '\r\nEND';
  renderer.render(value);
  assert.equal(renderer.root.textContent, value);
  assert.equal(renderer.root.firstChild.className, 'markdown-plain');
  assert.equal(renderer.created.length, 4, 'container, staging, fallback and one text node only');
  assert.equal(renderer.root.firstChild.getAttribute('tabindex'), '0');
});

test('deep quotes, lists and links have bounded DOM depth and preserve the unparsed suffix', () => {
  const { render } = createRenderer();
  const root = render('>'.repeat(6000) + ' deep-tail');
  assert.ok(descendants(root, 'blockquote').length <= 16);
  assert.ok(root.textContent.endsWith(' deep-tail'));
  assert.ok(root.textContent.startsWith('>'.repeat(5984)));
  const links = '['.repeat(4000) + 'center' + '](address)'.repeat(4000);
  render(links);
  assert.ok(classes(root, 'markdown-link').length <= 16);
  assert.ok(root.textContent.includes('center'));
  assert.ok(root.textContent.includes('['.repeat(3984)));
  const lists = Array.from({ length: 200 }, (_, i) => '  '.repeat(i) + '- item-' + i).join('\n');
  render(lists);
  assert.ok(descendants(root, 'ul').length <= 16);
  assert.ok(root.textContent.includes('item-199'));
});

test('tiny-token DOM budget falls back atomically to the whole original source', () => {
  const renderer = createRenderer();
  const value = '**x** '.repeat(12000) + '\r\nTAIL';
  renderer.render(value);
  assert.equal(renderer.root.textContent, value);
  assert.deepEqual(tags(renderer.root), ['PRE']);
  assert.equal(renderer.root.firstChild.className, 'markdown-plain');
  assert.ok(renderer.created.length <= 20005, `created ${renderer.created.length} nodes`);
  assert.equal(renderer.root.firstChild.parentNode, renderer.root);
});

test('adversarial unmatched tokens and long blank list runs finish with intact tails', () => {
  const { render } = createRenderer();
  const started = performance.now();
  const value = 'prefix ' + '['.repeat(60000) + '('.repeat(60000) + '*x '.repeat(15000) + '`'.repeat(60000) + ' END';
  assert.equal(render(value).textContent, value);
  const blanks = '- item\n' + '\n'.repeat(20000) + '  continuation-tail';
  assert.ok(render(blanks).textContent.endsWith('continuation-tail'));
  // Generous regression guard, not a browser benchmark or visual verification.
  assert.ok(performance.now() - started < 10000, 'bounded parser must not rescan every suffix');
});

test('over-wide tables stay literal instead of allocating an unbounded cell grid', () => {
  const { render } = createRenderer();
  const header = Array.from({ length: 500 }, (_, i) => `header-${i}`).join('|');
  const separator = Array(500).fill('---').join('|');
  const root = render(header + '\n' + separator);
  assert.equal(descendants(root, 'table').length, 0);
  assert.equal(root.textContent, header + separator);
});
