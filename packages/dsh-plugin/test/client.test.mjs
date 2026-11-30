import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function createFixture() {
  let definition;
  let component;
  let states = [];
  let references = [];
  let cursor = 0;
  let refCursor = 0;
  const effects = [];
  const listeners = new Map();
  const timers = new Map();
  const requests = [];
  const key = `fish_${'a'.repeat(43)}`;
  const react = {
    createElement(type, props, ...children) { return { type, props, children }; },
    useState(value) {
      const index = cursor++;
      if (!(index in states)) states[index] = value;
      return [states[index], value => { states[index] = value; }];
    },
    useRef(value) {
      const index = refCursor++;
      if (!(index in references)) references[index] = { current: value };
      return references[index];
    },
    useEffect(callback) { if (effects.length === 0) effects.push(callback()); },
  };
  const window = { location: { origin: 'https://dsh.example.com' },
    __ModuleLoader__: { load(value) { definition = value; } },
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const document = { baseURI: 'https://dsh.example.com/mount/', hidden: false,
    addEventListener(name, callback) { listeners.set(name, callback); },
    removeEventListener(name) { listeners.delete(name); },
  };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, document, URL, AbortController,
    setTimeout(callback, delay) { timers.set(1, { callback, delay }); return 1; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(url, options) {
      requests.push({ url, options });
      return { ok: true, async json() { return url.endsWith('/key') ? { key } : {
        version: '0.2.1', publicUrl: 'https://api.example.com/fish/v1/', adapter: 'legacy-fish-1.1.3',
      }; } };
    },
  });
  const plugin = definition.factory(name => { assert.equal(name, 'react'); return react; });
  const ctx = { effect(callback) { callback(); }, slots: {
    inject(name, callback) { assert.equal(name, 'settings.section'); return callback(); },
    register(options, value) { assert.equal(options.id, 'fish-bridge'); component = value; return () => {}; },
  } };
  plugin.apply(ctx);
  function renderPage() { cursor = 0; refCursor = 0; return component(); }
  function findButton(node) {
    if (node?.type === 'button') return node;
    if (!node?.children) return undefined;
    for (const child of node.children) { const button = findButton(child); if (button) return button; }
  }
  return { definition, requests, timers, listeners, effects, renderPage, findButton, key };
}

async function flushRequests() { await new Promise(resolve => setImmediate(resolve)); }

test('原生设置扩展按包名注册，支持反代子路径，不预取Key', async () => {
  const fixture = createFixture();
  assert.equal(fixture.definition.id, 'dsh-fish-bridge');
  fixture.renderPage();
  await flushRequests();
  const page = fixture.renderPage();
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].url, 'https://dsh.example.com/mount/dsh-fish-bridge/settings');
  assert.equal(fixture.requests[0].options.credentials, 'same-origin');
  assert.equal(fixture.requests[0].options.cache, 'no-store');
  assert.equal(fixture.requests[0].options.redirect, 'error');
  assert.equal(JSON.stringify(page).includes(fixture.key), false);
  fixture.effects.forEach(dispose => dispose());
});

test('Key只在点击时获取，失焦与30秒隐藏，卸载取消请求', async () => {
  const fixture = createFixture();
  fixture.renderPage();
  await flushRequests();
  await fixture.findButton(fixture.renderPage()).props.onClick();
  assert.equal(fixture.requests.at(-1).url.endsWith('/settings/key'), true);
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), true);
  assert.equal(fixture.timers.get(1).delay, 30000);
  fixture.listeners.get('blur')();
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
  await fixture.findButton(fixture.renderPage()).props.onClick();
  fixture.timers.get(1).callback();
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
  fixture.effects.forEach(dispose => dispose());
  assert.equal(fixture.requests.at(-1).options.signal.aborted, true);
  assert.equal(fixture.listeners.size, 0);
});
