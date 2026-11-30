import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { createSettingsHandler, registerSettings } from '../settings.mjs';

const key = `fish_${'a'.repeat(43)}`;
const initial = { fishRoot: null, publicUrl: null, port: 17323, timeZone: 'Asia/Shanghai' };
const sameOrigin = { origin: 'https://dsh.example.com', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const configPath = '/dsh-fish-bridge/settings/config';

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-settings-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fishRoot = join(root, 'fish');
  const packageDir = join(root, 'fish-package');
  const hostPackageDir = join(root, 'host-package');
  for (const directory of [fishRoot, packageDir, hostPackageDir]) mkdirSync(directory);
  mkdirSync(join(fishRoot, 'home'));
  mkdirSync(join(packageDir, 'lib'));
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ type: 'module', version: '1.1.3' }));
  writeFileSync(join(hostPackageDir, 'package.json'), JSON.stringify({ version: '0.2.2-rc.5' }));
  for (const [file, name] of [['guard', 'looksLikeRewriting'], ['identity', 'mountedCount'], ['turns', 'classifyMessage']]) {
    writeFileSync(join(packageDir, `lib/${file}.js`), `export function ${name}() { throw new Error('预检不得操作身份或消息'); }\n`);
  }
  const sessionId = 'session-11111111-1111-4111-8111-111111111111';
  writeFileSync(join(fishRoot, 'home.json'), JSON.stringify({ sessionId, wsId: 'isolated-workspace' }));
  writeFileSync(join(fishRoot, 'instance.json'), JSON.stringify({ pid: process.pid, dataDir: fishRoot, beatAt: Date.now() }));
  const input = { fishRoot, publicUrl: 'https://fish.example.com/fish/v1/', port: 17323, timeZone: 'Asia/Shanghai' };
  const options = { input: initial, state: { stateDir: join(root, 'state'), keyFile: join(root, 'api-key'), key }, ready: false,
    canConfigure: () => ctx.canChange, beginConfiguration: () => ctx.beginConfiguration() };
  const lock = { held: false, acquired: 0, released: 0 };
  const logs = [];
  const calls = [];
  const writes = [];
  const editor = { async edit(entry, change) {
    assert.equal(entry, ctx.fiber.entry);
    assert.equal(lock.held, true);
    writes.push(change());
  } };
  const ctx = {
    canChange: true,
    beginConfiguration() {
      assert.equal(lock.held, false);
      lock.held = true;
      lock.acquired++;
      return () => { assert.equal(lock.held, true); lock.held = false; lock.released++; };
    },
    connection: { admit(request) {
      const { host, origin, cookie } = request.headers;
      if (host !== 'dsh.example.com' && host !== 'dsh.example.com:443') return { rejection: 403 };
      if (origin !== undefined) {
        try {
          const url = new URL(origin);
          if (!['https:', 'http:'].includes(url.protocol) || url.host !== new URL(`${url.protocol}//${host}`).host) return { rejection: 403 };
        } catch { return { rejection: 403 }; }
      }
      if (cookie === 'isolated-owner=true') return { peer: { principal: { kind: 'owner' } } };
      if (cookie === 'isolated-member=true') return { peer: { principal: { kind: 'member' } } };
      return { rejection: 401 };
    } },
    logger: { error(message) { logs.push(message); } },
    get(name) { assert.equal(name, 'configEditor'); return editor; },
    fiber: { entry: {} },
    pluginPackages: { packageOf(name) {
      return new Map([['@ssamurias/dsh-fish', { dir: packageDir }], ['@deepseek-ai/dsh', { dir: hostPackageDir }]]).get(name);
    } },
    sessionQuery: { async readSurface(id) { calls.push(id); return { session: { cwd: join(fishRoot, 'home') } }; } },
    sessionController: { prompt() { assert.fail('配置预检禁止发送消息'); }, resolveAgent() { assert.fail('配置预检禁止恢复或创建会话'); } },
  };
  const handler = createSettingsHandler(ctx, options);
  async function callRequest(url = '/dsh-fish-bridge/settings/key', method = 'GET', headers = {}, body) {
    const result = {};
    const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
    const request = Object.assign(Readable.from(payload), { url, method, headers: {
      host: 'dsh.example.com', cookie: 'isolated-owner=true', ...headers,
    } });
    await handler(request, {
      writeHead(status, value) { result.status = status; result.headers = value; },
      end(value) { result.body = JSON.parse(value); },
    });
    return result;
  }
  function saveConfig(body = input, headers = sameOrigin) { return callRequest(configPath, 'POST', headers, body); }
  return { ctx, options, input, lock, logs, calls, writes, editor, root, fishRoot, handler, callRequest, saveConfig };
}

function createGate() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('安装态元信息完整且不含Key，明确查看路径返回固定Key', async t => {
  const fixture = createFixture(t);
  const info = await fixture.callRequest('/dsh-fish-bridge/settings');
  assert.equal(info.status, 200);
  assert.deepEqual(info.body, { version: '0.3.2-preview.1', ready: false, ...initial, adapter: 'legacy-fish-1.1.3', stateDir: fixture.options.state.stateDir });
  assert.equal(JSON.stringify(info).includes(key), false);
  const result = await fixture.callRequest();
  assert.deepEqual(result.body, { key });
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.equal(result.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(Object.hasOwn(result.headers, 'Access-Control-Allow-Origin'), false);
});

test('匿名、桥接bearer、非owner、跨Origin、伪造转发头不能读写设置', async t => {
  const fixture = createFixture(t);
  for (const [headers, status] of [
    [{ cookie: undefined }, 401], [{ cookie: undefined, authorization: `Bearer ${key}` }, 401],
    [{ cookie: 'isolated-member=true' }, 403], [{ origin: 'https://evil.example' }, 403],
    [{ origin: 'null' }, 403], [{ host: 'evil.example', 'x-forwarded-host': 'dsh.example.com' }, 403],
    [{ origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' }, 403],
    [{ 'sec-fetch-site': 'cross-site' }, 403],
  ]) {
    for (const [url, method] of [['/dsh-fish-bridge/settings', 'GET'], ['/dsh-fish-bridge/settings/key', 'GET'], [configPath, 'POST']]) {
      const result = await fixture.callRequest(url, method, { ...sameOrigin, ...headers }, fixture.input);
      assert.equal(result.status, status);
      assert.equal(JSON.stringify(result).includes(key), false);
    }
  }
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.calls.length, 0);
});

test('POST强制Origin及same-origin元数据，GET继续允许普通同源请求', async t => {
  const fixture = createFixture(t);
  for (const headers of [
    { ...sameOrigin, origin: undefined }, { ...sameOrigin, origin: '' },
    { ...sameOrigin, 'sec-fetch-site': undefined }, { ...sameOrigin, 'sec-fetch-site': 'same-site' },
    { ...sameOrigin, 'sec-fetch-site': 'none' },
  ]) assert.equal((await fixture.saveConfig(fixture.input, headers)).status, 403);
  assert.equal((await fixture.callRequest()).status, 200);
  assert.equal(fixture.writes.length, 0);
});

test('方法、查询、媒体类型、编码、JSON及24KiB体积边界拒绝', async t => {
  const fixture = createFixture(t);
  for (const [url, method, headers, body, status, error] of [
    [configPath, 'GET', {}, undefined, 405, 'method_not_allowed'],
    [`${configPath}?extra=1`, 'POST', sameOrigin, fixture.input, 400, 'query_forbidden'],
    ['/dsh-fish-bridge/settings/key', 'POST', sameOrigin, fixture.input, 405, 'method_not_allowed'],
    ['/dsh-fish-bridge/settings/extra', 'GET', {}, undefined, 404, 'not_found'],
    [configPath, 'POST', { ...sameOrigin, 'content-type': 'text/plain' }, '{}', 415, 'json_required'],
    [configPath, 'POST', { ...sameOrigin, 'content-encoding': 'gzip' }, '{}', 415, 'encoding_forbidden'],
    [configPath, 'POST', sameOrigin, '{', 400, 'invalid_json'],
    [configPath, 'POST', sameOrigin, 'a'.repeat(24577), 413, 'body_too_large'],
  ]) {
    const result = await fixture.callRequest(url, method, headers, body);
    assert.equal(result.status, status);
    assert.equal(result.body.error, error);
  }
  assert.equal(fixture.writes.length, 0);
});

test('严格四字段完整保存，未知字段、双null、半null、错误类型和非法值不落盘', async t => {
  const fixture = createFixture(t);
  const invalid = [null, [], {}, initial, { ...fixture.input, secret: key },
    { ...fixture.input, fishRoot: null }, { ...fixture.input, publicUrl: null },
    { ...fixture.input, fishRoot: 'relative' }, { ...fixture.input, fishRoot: join(fixture.root, 'missing') },
    { ...fixture.input, publicUrl: `https://user:${key}@fish.example.com/fish/v1/` },
    { ...fixture.input, publicUrl: 'http://fish.example.com/fish/v1/' },
    { ...fixture.input, port: '17323' }, { ...fixture.input, port: 1023 }, { ...fixture.input, port: 65536 },
    { ...fixture.input, port: 17323.1 }, { ...fixture.input, timeZone: 'invalid/timezone' },
  ];
  for (const field of Object.keys(fixture.input)) { const value = { ...fixture.input }; delete value[field]; invalid.push(value); }
  for (const input of invalid) {
    const result = await fixture.saveConfig(input);
    assert.equal(result.status, 400);
    assert.equal(result.body.error, 'invalid_configuration');
    assert.equal(typeof result.body.message, 'string');
    assert.equal(JSON.stringify([result, fixture.logs]).includes(key), false);
  }
  assert.equal(fixture.writes.length, 0);
});

test('有效配置只读预检并调用原生editor完整替换，HTTPS代理无需信任转发头', async t => {
  const fixture = createFixture(t);
  const result = await fixture.saveConfig(fixture.input, { ...sameOrigin, host: 'dsh.example.com:443' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { saved: true });
  assert.deepEqual(fixture.writes, [fixture.input]);
  assert.deepEqual(fixture.calls, ['session-11111111-1111-4111-8111-111111111111']);
  assert.equal(fixture.logs.length, 0);
  assert.deepEqual(fixture.lock, { held: false, acquired: 1, released: 1 });
});

test('配置锁仅在只读预检完成后同步获取，editor结束前保持持有', async t => {
  const fixture = createFixture(t);
  const preflight = createGate();
  const continuePreflight = createGate();
  const editing = createGate();
  const continueEditing = createGate();
  fixture.ctx.sessionQuery.readSurface = async () => {
    preflight.resolve();
    await continuePreflight.promise;
    return { session: { cwd: join(fixture.fishRoot, 'home') } };
  };
  fixture.editor.edit = async (entry, change) => {
    assert.equal(fixture.lock.held, true);
    fixture.writes.push(change());
    editing.resolve();
    await continueEditing.promise;
    assert.equal(fixture.lock.held, true);
  };
  const saving = fixture.saveConfig();
  await preflight.promise;
  assert.deepEqual(fixture.lock, { held: false, acquired: 0, released: 0 });
  continuePreflight.resolve();
  await editing.promise;
  assert.deepEqual(fixture.lock, { held: true, acquired: 1, released: 0 });
  continueEditing.resolve();
  assert.equal((await saving).status, 200);
  assert.deepEqual(fixture.lock, { held: false, acquired: 1, released: 1 });
});

test('配置锁拒绝未入库提交或已有配置写入时返回409且不进入editor', async t => {
  for (const code of ['pending_requests', 'configuration_busy']) {
    const fixture = createFixture(t);
    fixture.ctx.beginConfiguration = () => {
      assert.equal(fixture.calls.length, 1);
      const error = new Error(key);
      error.status = 409;
      error.code = code;
      throw error;
    };
    const result = await fixture.saveConfig();
    assert.equal(result.status, 409);
    assert.equal(result.body.error, code);
    assert.equal(typeof result.body.message, 'string');
    assert.equal(JSON.stringify(result).includes(key), false);
    assert.equal(fixture.writes.length, 0);
    assert.equal(fixture.logs.length, 0);
    assert.deepEqual(fixture.lock, { held: false, acquired: 0, released: 0 });
  }
});

test('配置锁接口异常或未返回释放函数时503且禁止写入', async t => {
  for (const beginConfiguration of [() => { throw new Error(key); }, () => undefined]) {
    const fixture = createFixture(t);
    fixture.ctx.beginConfiguration = beginConfiguration;
    const result = await fixture.saveConfig();
    assert.equal(result.status, 503);
    assert.equal(result.body.error, 'settings_unavailable');
    assert.equal(fixture.writes.length, 0);
    assert.equal(JSON.stringify([result, fixture.logs]).includes(key), false);
  }
});

test('缺Home、陈旧实例、其他目录会话及宿主读取失败均拒绝保存且不prompt', async t => {
  for (const failure of ['missing-home', 'stale-instance', 'wrong-session', 'query-error']) {
    const fixture = createFixture(t);
    if (failure === 'missing-home') rmSync(join(fixture.fishRoot, 'home.json'));
    if (failure === 'stale-instance') writeFileSync(join(fixture.fishRoot, 'instance.json'), JSON.stringify({ pid: process.pid, dataDir: fixture.fishRoot, beatAt: 0 }));
    if (failure === 'wrong-session') fixture.ctx.sessionQuery.readSurface = async () => ({ session: { cwd: fixture.root } });
    if (failure === 'query-error') fixture.ctx.sessionQuery.readSurface = async () => { throw new Error(key); };
    const result = await fixture.saveConfig();
    assert.equal(result.status, 400);
    assert.equal(result.body.error, 'invalid_configuration');
    assert.equal(fixture.writes.length, 0);
    assert.deepEqual(fixture.lock, { held: false, acquired: 0, released: 0 });
    assert.equal(JSON.stringify([result, fixture.logs]).includes(key), false);
    assert.equal(JSON.stringify([result, fixture.logs]).includes(fixture.root), false);
  }
});

test('未完成桥接请求在预检前及预检后都阻止修改', async t => {
  const fixture = createFixture(t);
  fixture.ctx.canChange = false;
  assert.equal((await fixture.saveConfig()).body.error, 'pending_requests');
  assert.equal(fixture.calls.length, 0);
  fixture.ctx.canChange = true;
  fixture.ctx.sessionQuery.readSurface = async () => {
    fixture.ctx.canChange = false;
    return { session: { cwd: join(fixture.fishRoot, 'home') } };
  };
  const result = await fixture.saveConfig();
  assert.equal(result.status, 409);
  assert.equal(result.body.error, 'pending_requests');
  assert.equal(fixture.writes.length, 0);
});

test('editor排队期间出现未完成请求时，在写入回调内再次拒绝', async t => {
  const fixture = createFixture(t);
  fixture.editor.edit = async (entry, change) => {
    fixture.ctx.canChange = false;
    fixture.writes.push(change());
  };
  const result = await fixture.saveConfig();
  assert.equal(result.status, 409);
  assert.equal(result.body.error, 'pending_requests');
  assert.equal(fixture.writes.length, 0);
  assert.deepEqual(fixture.lock, { held: false, acquired: 1, released: 1 });
});

test('缺editor或entry明确503；鉴权与保存异常只记录code/name并释放写锁', async t => {
  for (const missing of ['editor', 'edit', 'entry']) {
    const fixture = createFixture(t);
    if (missing === 'editor') fixture.ctx.get = () => undefined;
    if (missing === 'edit') fixture.editor.edit = null;
    if (missing === 'entry') fixture.ctx.fiber.entry = undefined;
    const result = await fixture.saveConfig();
    assert.equal(result.status, 503);
    assert.equal(result.body.error, 'config_editor_unavailable');
  }
  const fixture = createFixture(t);
  fixture.editor.edit = async () => { throw new Error(key); };
  for (let index = 0; index < 2; index++) {
    const result = await fixture.saveConfig();
    assert.equal(result.status, 503);
    assert.equal(result.body.error, 'settings_unavailable');
    assert.deepEqual(fixture.lock, { held: false, acquired: index + 1, released: index + 1 });
  }
  fixture.ctx.connection.admit = () => { throw new Error(key); };
  const result = await fixture.callRequest();
  assert.equal(result.status, 503);
  assert.equal(JSON.stringify([result, fixture.logs]).includes(key), false);
  assert.deepEqual(fixture.logs, Array(3).fill('fish-bridge: settings Error'));
  const unexpected = createFixture(t);
  unexpected.editor.edit = async () => { const error = new Error(key); error.status = 400; throw error; };
  const failure = await unexpected.saveConfig();
  assert.equal(failure.status, 503);
  assert.equal(failure.body.error, 'settings_unavailable');
  assert.equal(JSON.stringify([failure, unexpected.logs]).includes(key), false);
});

test('并发保存返回409，等待editor重载完成且ctx已disposed仍完整回应', async t => {
  const fixture = createFixture(t);
  const entered = createGate();
  const released = createGate();
  fixture.editor.edit = async (entry, change) => {
    fixture.writes.push(change());
    entered.resolve();
    await released.promise;
    for (const name of ['logger', 'get', 'fiber', 'connection']) {
      Object.defineProperty(fixture.ctx, name, { get() { throw new Error('disposed context'); } });
    }
  };
  let finished = false;
  const first = fixture.saveConfig().then(value => { finished = true; return value; });
  await entered.promise;
  assert.equal(finished, false);
  assert.deepEqual(fixture.lock, { held: true, acquired: 1, released: 0 });
  const concurrent = await fixture.saveConfig();
  assert.equal(concurrent.status, 409);
  assert.equal(concurrent.body.error, 'configuration_busy');
  assert.equal(finished, false);
  const reloaded = createSettingsHandler(fixture.ctx, fixture.options);
  const result = {};
  await reloaded({ url: configPath, method: 'POST', headers: { ...sameOrigin, host: 'dsh.example.com', cookie: 'isolated-owner=true' } }, {
    writeHead(status) { result.status = status; }, end(body) { result.body = JSON.parse(body); },
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error, 'configuration_busy');
  released.resolve();
  assert.deepEqual((await first).body, { saved: true });
  assert.equal(fixture.writes.length, 1);
  assert.deepEqual(fixture.lock, { held: false, acquired: 1, released: 1 });
});

test('editor释放当前ctx后抛错仍返回安全503，不读取disposed服务', async t => {
  const fixture = createFixture(t);
  fixture.editor.edit = async () => {
    Object.defineProperty(fixture.ctx, 'logger', { get() { throw new Error('disposed logger'); } });
    throw new Error(key);
  };
  const result = await fixture.saveConfig();
  assert.equal(result.status, 503);
  assert.equal(result.body.error, 'settings_unavailable');
  assert.deepEqual(fixture.logs, ['fish-bridge: settings Error']);
  assert.equal(JSON.stringify(result).includes(key), false);
  assert.deepEqual(fixture.lock, { held: false, acquired: 1, released: 1 });
});

test('缺少鉴权接口或安全回调启动失败，三条路由随宿主生命周期卸载', t => {
  const fixture = createFixture(t);
  assert.throws(() => createSettingsHandler({ connection: {} }, fixture.options), /connection.admit/);
  assert.throws(() => createSettingsHandler(fixture.ctx, { ...fixture.options, canConfigure: undefined }), /配置安全检查/);
  assert.throws(() => createSettingsHandler(fixture.ctx, { ...fixture.options, beginConfiguration: undefined }), /配置安全检查/);
  const registrations = [];
  const cleanups = [];
  let disposed = 0;
  fixture.ctx.webServer = { register(route) { registrations.push(route); return () => { disposed++; }; } };
  fixture.ctx.effect = effect => cleanups.push(effect());
  registerSettings(fixture.ctx, fixture.options);
  assert.deepEqual(registrations.map(route => [route.kind, route.path]), [
    ['exact', '/dsh-fish-bridge/settings'], ['exact', '/dsh-fish-bridge/settings/key'], ['exact', configPath],
  ]);
  for (const dispose of cleanups) dispose();
  assert.equal(disposed, 3);
});

test('隔离localhost HTTP承载POST，真实请求流保存不接触真实宿主', async t => {
  const fixture = createFixture(t);
  const server = createServer(fixture.handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  fixture.ctx.connection.admit = request => {
    if (request.headers.host !== new URL(base).host || request.headers.origin !== base) return { rejection: 403 };
    return request.headers.cookie === 'isolated-owner=true' ? { peer: { principal: { kind: 'owner' } } } : { rejection: 401 };
  };
  const response = await fetch(`${base}${configPath}`, { method: 'POST',
    headers: { ...sameOrigin, origin: base, cookie: 'isolated-owner=true' }, body: JSON.stringify(fixture.input) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { saved: true });
  assert.deepEqual(fixture.writes, [fixture.input]);
});
