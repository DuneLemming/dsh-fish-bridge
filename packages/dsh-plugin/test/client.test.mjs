import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const initial = { version: '0.3.2-preview.1', ready: false, fishRoot: null, publicUrl: null, port: 17323,
  timeZone: 'Asia/Shanghai', adapter: 'legacy-fish-1.1.3', stateDir: '/isolated/profile/state/fish-bridge' };
const configured = { ...initial, ready: true, fishRoot: '/isolated/fish', publicUrl: 'https://fish.example.com/fish/v1/' };

function createFixture(info = initial) {
  let definition;
  let component;
  let registration;
  const states = [];
  const references = [];
  let cursor = 0;
  let refCursor = 0;
  let currentInfo = info;
  let respond;
  const effects = [];
  const listeners = new Map();
  const timers = new Map();
  const requests = [];
  const clipboard = [];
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
  const navigator = { clipboard: { async writeText(value) { clipboard.push(value); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, document, navigator, URL, AbortController,
    setTimeout(callback, delay) { timers.set(1, { callback, delay }); return 1; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(url, options) {
      requests.push({ url, options });
      if (respond) return respond(url, options);
      if (url.endsWith('/config')) currentInfo = { ...configured, ...JSON.parse(options.body) };
      return { ok: true, async json() { return url.endsWith('/key') ? { key }
        : url.endsWith('/config') ? { saved: true } : currentInfo; } };
    },
  });
  const plugin = definition.factory(name => { assert.equal(name, 'react'); return react; });
  const ctx = { effect(callback) { callback(); }, slots: {
    inject(name, callback) { assert.equal(name, 'settings.section'); return callback(); },
    register(options, value) { registration = options; component = value; return () => {}; },
  } };
  plugin.apply(ctx);
  function renderPage() { cursor = 0; refCursor = 0; return component(); }
  function findNode(node, predicate) {
    if (predicate(node)) return node;
    if (!node?.children) return undefined;
    for (const child of node.children) { const found = findNode(child, predicate); if (found) return found; }
  }
  function findButton(label) { return findNode(renderPage(), node => node?.type === 'button' && node.children.includes(label)); }
  function findField(name) { return findNode(renderPage(), node => node?.type === 'input' && node.props.name === name); }
  function changeField(name, value) { findField(name).props.onChange({ target: { value } }); }
  function submitForm() { return findNode(renderPage(), node => node?.type === 'form').props.onSubmit({ preventDefault() {} }); }
  function setResponse(callback) { respond = callback; }
  return { definition, registration, requests, timers, listeners, effects, renderPage, findNode, findButton, findField,
    changeField, submitForm, setResponse, clipboard, navigator, document, key };
}

async function flushRequests() { await new Promise(resolve => setImmediate(resolve)); }

async function mountPage(info) {
  const fixture = createFixture(info);
  fixture.renderPage();
  await flushRequests();
  return fixture;
}

function fillConfig(fixture) {
  fixture.changeField('fishRoot', '/isolated/fish');
  fixture.changeField('publicUrl', 'https://fish.example.com/fish/v1/');
}

function replyJson(value, status = 200) { return { ok: status === 200, status, async json() { return value; } }; }

test('保留包名slot、更新标签标题；初始空目录与空URL明确未配置，不预取Key', async () => {
  const fixture = await mountPage();
  assert.equal(fixture.definition.id, 'dsh-fish-bridge');
  assert.equal(fixture.registration.id, 'fish-bridge');
  assert.equal(fixture.registration.label(), 'dsh-fish-bridge');
  const page = fixture.renderPage();
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].url, 'https://dsh.example.com/mount/dsh-fish-bridge/settings');
  assert.equal(fixture.requests[0].options.credentials, 'same-origin');
  assert.equal(fixture.requests[0].options.cache, 'no-store');
  assert.equal(fixture.requests[0].options.redirect, 'error');
  assert.equal(fixture.findField('fishRoot').props.value, '');
  assert.equal(fixture.findField('publicUrl').props.value, '');
  assert.equal(fixture.findField('port').props.value, '17323');
  assert.equal(fixture.findField('timeZone').props.value, 'Asia/Shanghai');
  assert.equal(JSON.stringify(page).includes('尚未配置'), true);
  assert.equal(JSON.stringify(page).includes(fixture.key), false);
  fixture.effects.forEach(dispose => dispose());
});

test('连接表单和Key优先展示，部署教程与运行信息默认折叠', async () => {
  const fixture = await mountPage(configured);
  const tree = fixture.renderPage();
  const page = JSON.stringify(tree);
  assert.equal(tree.props.className, 'dfbridge');
  assert.equal(fixture.findNode(tree, node => node?.type === 'h2').children[0], 'dsh-fish-bridge');
  const folds = tree.children.filter(node => node?.type === 'details');
  assert.equal(folds.length, 2);
  for (const fold of folds) assert.notEqual(fold.props?.open, true);
  const guide = JSON.stringify(folds[0]);
  for (const text of ['Home 会话', '保存连接配置', 'HTTPS 反向代理', '127.0.0.1:', '桌面客户端',
    'https://github.com/DuneLemming/dsh-fish-bridge#readme', '监听就绪不代表公网已连通']) {
    assert.equal(guide.includes(text), true, text);
  }
  assert.equal(JSON.stringify(folds[1]).includes(configured.stateDir), true);
  assert.equal(page.includes('已保存的主机鱼目录'), false);
  assert.equal(page.includes('不是桌面电脑的目录'), true);
  assert.equal(page.includes('监听已就绪'), true);
  assert.equal(page.includes('请重启'), false);
  assert.equal(page.includes('请刷新'), false);
  for (const name of ['fishRoot', 'publicUrl']) {
    const field = fixture.findField(name);
    assert.ok(fixture.findNode(tree, node => node?.props?.id === field.props['aria-describedby']));
    assert.ok(fixture.findNode(tree, node => node?.type === 'label' && node.props.htmlFor === field.props.id));
  }
});

test('设置样式限定插件根节点，使用宿主主题而非硬编码浅色', async () => {
  const fixture = await mountPage(configured);
  const css = fixture.findNode(fixture.renderPage(), node => node?.type === 'style').children[0];
  for (const token of ['settings-card-fill', 'settings-card-stroke', 'label-primary', 'bg-layer-1', 'button-primary-fill']) {
    assert.ok(css.includes(`var(--dsw-alias-${token})`), token);
  }
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('minmax(min(100%, 170px), 1fr)'));
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), false);
  for (const line of css.split('\n').filter(line => line.includes('{') && !line.includes('@media'))) {
    assert.ok(line.trim().startsWith('.dfbridge'), line);
  }
});

test('保存显式转换整数端口，以严格四字段JSON同源POST，成功重拉状态而非Key', async () => {
  const fixture = await mountPage();
  fillConfig(fixture);
  fixture.changeField('port', '18444');
  await fixture.submitForm();
  assert.equal(fixture.requests.length, 3);
  const request = fixture.requests[1];
  assert.equal(request.url, 'https://dsh.example.com/mount/dsh-fish-bridge/settings/config');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.credentials, 'same-origin');
  assert.equal(request.options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(request.options.body), { fishRoot: '/isolated/fish',
    publicUrl: 'https://fish.example.com/fish/v1/', port: 18444, timeZone: 'Asia/Shanghai' });
  assert.equal(fixture.requests[2].url.endsWith('/settings'), true);
  const page = JSON.stringify(fixture.renderPage());
  assert.equal(page.includes('连接配置已保存'), true);
  assert.equal(page.includes('监听已就绪'), true);
  assert.equal(page.includes('请刷新'), false);
  assert.equal(page.includes('请重启'), false);
  assert.equal(fixture.findField('port').props.value, '18444');
});

test('数字输入不隐式兜底，拒绝空值、空白、科学记数、小数及超范围端口', async () => {
  const fixture = await mountPage();
  fillConfig(fixture);
  for (const port of ['', ' ', '1e4', '17323.5', 'NaN', '1023', '65536', '9007199254740993']) {
    fixture.changeField('port', port);
    await fixture.submitForm();
    assert.equal(fixture.requests.length, 1);
    assert.ok(fixture.findNode(fixture.renderPage(), node => node?.props?.role === 'alert'));
  }
});

test('提交拒绝缺字段值、相对目录、不安全URL和非法时区', async () => {
  const fixture = await mountPage(configured);
  for (const [name, value] of [['fishRoot', ''], ['fishRoot', 'relative'], ['publicUrl', ''],
    ['publicUrl', 'http://fish.example.com/fish/v1/'], ['publicUrl', 'https://user:secret@fish.example.com/fish/v1/'],
    ['publicUrl', 'https://fish.example.com/fish/v1/?secret=1'], ['timeZone', ''], ['timeZone', 'bad/timezone']]) {
    const before = fixture.findField(name).props.value;
    fixture.changeField(name, value);
    await fixture.submitForm();
    assert.equal(fixture.requests.length, 1);
    fixture.changeField(name, before);
  }
});

test('严格检查元信息完整shape、字段类型、双null和ready一致性，拒绝未知字段', async () => {
  const invalid = [null, [], {}, { ...initial, key: 'should-not-appear' }, { ...initial, ready: true },
    { ...initial, ready: 'false' }, { ...initial, fishRoot: '/isolated/fish' }, { ...initial, publicUrl: configured.publicUrl },
    { ...initial, port: '17323' }, { ...initial, timeZone: 'bad/timezone' }, { ...initial, stateDir: 'relative' },
    { ...initial, version: '0.2.1' }, { ...initial, adapter: 'unknown' }];
  for (const field of Object.keys(initial)) { const value = { ...initial }; delete value[field]; invalid.push(value); }
  for (const value of invalid) {
    const fixture = await mountPage(value);
    assert.equal(JSON.stringify(fixture.renderPage()).includes('桌面连接设置响应格式不正确'), true);
    assert.equal(fixture.findField('fishRoot'), undefined);
    assert.equal(fixture.requests.length, 1);
  }
});

test('保存响应shape错误不假报成功，服务端校验和pending错误直接展示', async () => {
  for (const reply of [replyJson({ saved: 'true' }), replyJson({ saved: true, key: 'secret' }),
    replyJson({ error: 'invalid_configuration', message: '无法读取已有鱼的 Home 会话。' }, 400),
    replyJson({ error: 'pending_requests', message: '仍有处理中或状态未确认的桥接请求。' }, 409)]) {
    const fixture = await mountPage(configured);
    fixture.setResponse(() => reply);
    await fixture.submitForm();
    const page = JSON.stringify(fixture.renderPage());
    assert.ok(fixture.findNode(fixture.renderPage(), node => node?.props?.role === 'alert'));
    assert.equal(page.includes('连接配置已保存'), false);
    assert.equal(page.includes('请刷新'), false);
    assert.equal(fixture.requests.length, 2);
  }
});

test('仅保存成功但状态重新读取失败时提示刷新', async () => {
  const fixture = await mountPage(configured);
  fixture.setResponse(url => url.endsWith('/config') ? replyJson({ saved: true }) : replyJson({ error: 'not_found' }, 404));
  await fixture.submitForm();
  assert.equal(JSON.stringify(fixture.renderPage()).includes('配置已保存，但重新读取状态失败，请刷新设置页'), true);
});

test('保存期间阻止重复提交，字段与Key按钮禁用，卸载取消请求', async () => {
  const fixture = await mountPage(configured);
  let finish;
  fixture.setResponse(() => new Promise(resolve => { finish = resolve; }));
  const saving = fixture.submitForm();
  assert.equal(fixture.findField('fishRoot').props.disabled, true);
  assert.equal(fixture.findButton('查看 Key').props.disabled, true);
  assert.equal(fixture.findButton('正在校验并保存…').props.disabled, true);
  await fixture.submitForm();
  assert.equal(fixture.requests.length, 2);
  const signal = fixture.requests.at(-1).options.signal;
  fixture.effects.forEach(dispose => dispose());
  assert.equal(signal.aborted, true);
  finish(replyJson({ saved: false }));
  await saving;
});

test('Key只点击读取，复制原Key，失焦、页面隐藏与30秒到期清除', async () => {
  const fixture = await mountPage(configured);
  await fixture.findButton('查看 Key').props.onClick();
  assert.equal(fixture.requests.at(-1).url.endsWith('/settings/key'), true);
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), true);
  assert.equal(fixture.timers.get(1).delay, 30000);
  await fixture.findButton('复制 Key').props.onClick();
  assert.deepEqual(fixture.clipboard, [fixture.key]);
  fixture.listeners.get('blur')();
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
  await fixture.findButton('查看 Key').props.onClick();
  fixture.document.hidden = true;
  fixture.listeners.get('visibilitychange')();
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
  await fixture.findButton('查看 Key').props.onClick();
  fixture.timers.get(1).callback();
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
  fixture.effects.forEach(dispose => dispose());
  assert.equal(fixture.requests.at(-1).options.signal.aborted, true);
  assert.equal(fixture.listeners.size, 0);
});

test('读取Key过程中失焦中止，迟到结果不能重新显示；Key响应拒绝额外字段', async () => {
  const fixture = await mountPage(configured);
  let finish;
  fixture.setResponse(() => new Promise(resolve => { finish = resolve; }));
  const revealing = fixture.findButton('查看 Key').props.onClick();
  fixture.listeners.get('blur')();
  finish(replyJson({ key: fixture.key }));
  await revealing;
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
  fixture.setResponse(() => replyJson({ key: fixture.key, extra: true }));
  await fixture.findButton('查看 Key').props.onClick();
  assert.equal(JSON.stringify(fixture.renderPage()).includes('Key 响应格式不正确'), true);
  assert.equal(JSON.stringify(fixture.renderPage()).includes(fixture.key), false);
});

test('同源鉴权失败给出明确权限提示，复制失败不声称成功', async () => {
  const fixture = await mountPage(configured);
  fixture.setResponse(() => replyJson({ error: 'owner_required' }, 403));
  await fixture.findButton('查看 Key').props.onClick();
  assert.equal(JSON.stringify(fixture.renderPage()).includes('仅 DSH 主人可在同源设置页面操作'), true);
  fixture.setResponse(() => replyJson({ key: fixture.key }));
  await fixture.findButton('查看 Key').props.onClick();
  fixture.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  await fixture.findButton('复制 Key').props.onClick();
  assert.equal(JSON.stringify(fixture.renderPage()).includes('复制失败，请选中 Key 手动复制'), true);
});
