import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { apply, Config, inject, name } from '../index.mjs';
import { openStore } from '../store.mjs';
import { hashText } from '../validation.mjs';

const key = `fish_${Buffer.alloc(32, 97).toString('base64url')}`;

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-index-test-'));
  const adapter = { driver: 'legacy-fish-1.1.3', root: join(root, 'fish'), packageDir: join(root, 'fish-package'), hostPackageDir: join(root, 'host-package') };
  const stateDir = join(root, 'dsh-fish-bridge');
  const keyFile = join(stateDir, 'api-key');
  const config = { fishRoot: adapter.root, port: 18888, timeZone: 'Asia/Shanghai', publicUrl: 'https://api.example.com/fish/v1/' };
  for (const directory of [adapter.root, adapter.packageDir, adapter.hostPackageDir, stateDir]) mkdirSync(directory, { mode: 0o700 });
  mkdirSync(join(adapter.root, 'home'));
  writeFileSync(join(adapter.packageDir, 'package.json'), JSON.stringify({ type: 'module', version: '1.1.3' }));
  writeFileSync(join(adapter.hostPackageDir, 'package.json'), JSON.stringify({ version: '0.2.2-rc.5' }));
  writeFileSync(keyFile, `${key}\n`, { mode: 0o600 });
  const sessionId = `session-${randomUUID()}`;
  writeFileSync(join(adapter.root, 'home.json'), JSON.stringify({ sessionId, wsId: 'workspace-offline-test' }));
  writeFileSync(join(adapter.root, 'instance.json'), JSON.stringify({ pid: process.pid, dataDir: adapter.root, beatAt: Date.now() }));
  const lib = join(adapter.packageDir, 'lib');
  mkdirSync(lib);
  writeFileSync(join(lib, 'guard.js'), 'export function looksLikeRewriting() { return { hit: false }; }\n');
  writeFileSync(join(lib, 'identity.js'), 'export function mountedCount() { return 1; }\n');
  writeFileSync(join(lib, 'turns.js'), "export function classifyMessage(message) { return message.source.kind === 'user' ? 'human' : 'context'; }\n");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const host = {
    dshHomePath: (...parts) => join(root, ...parts),
    pluginPackages: { packageOf(name) {
      if (name === '@ssamurias/dsh-fish') return { dir: adapter.packageDir };
      if (name === '@deepseek-ai/dsh') return { dir: adapter.hostPackageDir };
      throw new Error(`未知测试包: ${name}`);
    } },
  };
  return { root, config, stateDir, keyFile, sessionId, host };
}

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

test('入口声明标准插件名称和宿主依赖', () => {
  assert.equal(name, 'dsh-fish-bridge');
  assert.deepEqual(inject, ['sessionController', 'sessionQuery', 'agents', 'webServer', 'connection', 'pluginPackages', 'tools', 'fileUploads', 'attachments']);
});

test('初装只注册连接向导，自动Key重载不变，不访问会话或监听聊天端口', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fish-setup-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = { fishRoot: null, publicUrl: null, port: 17323, timeZone: 'Asia/Shanghai' };
  const routes = new Map();
  const cleanups = [];
  const ctx = {
    dshHomePath: (...parts) => join(root, ...parts),
    logger: { info() {} },
    connection: { admit() { return { rejection: 401 }; } },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } },
    effect(effect) { cleanups.push(effect()); },
    pluginPackages: { packageOf() { throw new Error('初装不能解析鱼适配器'); } },
    sessionController: { prompt() { throw new Error('初装不能发送消息'); } },
    tools: { register() { throw new Error('初装不能注册形象工具'); } },
  };
  assert.deepEqual(Config['~standard'].validate(input), { value: input });
  assert.ok(Config['~standard'].validate({ ...input, extra: true }).issues.length > 0);
  await apply(ctx, input);
  assert.equal(routes.size, 3);
  const keyFile = join(root, 'dsh-fish-bridge/api-key');
  const original = readFileSync(keyFile, 'utf8');
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await apply(ctx, input);
  assert.equal(readFileSync(keyFile, 'utf8'), original);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  assert.equal(routes.size, 0);
});

test('apply恢复旧桌面请求、注册设置与事件、鉴权监听、正常释放，不调用真实prompt', async t => {
  const fixture = createFixture(t);
  fixture.config.port = await reservePort();
  const requestId = randomUUID();
  const rpcId = `fish-desktop-${requestId}`;
  const file = join(fixture.stateDir, 'bridge.sqlite');
  const store = openStore(file);
  store.insertRequest({ requestId, rpcId, sessionId: fixture.sessionId, textHash: hashText('晚上吃面吗？') });
  store.updateRequest(requestId, { status: 'accepted' });
  const claimedId = randomUUID();
  const claimedRpcId = `fish-desktop-${claimedId}`;
  store.insertRequest({ requestId: claimedId, rpcId: claimedRpcId, sessionId: fixture.sessionId, textHash: hashText('今晚一起吃饭。') });
  store.closeStore();
  const events = [
    { type: 'turn/start', seq: 1, data: { turn: 12 } },
    { type: 'user/message', seq: 2, surfaceOp: 'append', data: { id: 'human', role: 'user', source: { rpcId }, content: [{ type: 'text', text: '晚上吃面吗？' }] } },
    { type: 'assistant/message', seq: 3, surfaceOp: 'append', data: { turn: 12, message: { id: 'reply', role: 'assistant', content: [{ type: 'reasoning', text: '内部推理秘密' }, { type: 'text', text: '一起吃面吧。' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 12, reason: { kind: 'completed' } } },
  ];
  const handlers = new Map();
  const logs = [];
  const reads = [];
  const sources = [];
  const cleanups = [];
  const routes = new Map();
  let promptCalls = 0;
  const tools = new Map();
  const ctx = {
    ...fixture.host,
    agents: new Map(),
    tools: { register(definition, options) {
      tools.set(definition.name, { definition, options });
      return () => tools.delete(definition.name);
    } },
    logger: Object.fromEntries(['info', 'warn', 'error'].map(level => [level, text => logs.push({ level, text })])),
    connection: { admit() { return { rejection: 401 }; } },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } },
    sessionQuery: {
      async readSession(id) { reads.push(id); return { session: { cwd: join(fixture.config.fishRoot, 'home') }, events }; },
      async readSurface() { return { session: { cwd: join(fixture.config.fishRoot, 'home') }, events: [] }; },
    },
    sessionController: {
      async prompt() { promptCalls++; throw new Error('启动测试不能调用 prompt'); },
      async resolveAgent() { throw new Error('启动测试不能恢复 agent'); },
    },
    emit(name, source) { sources.push({ name, source }); },
    on(event, listener) { handlers.set(event, listener); },
    effect(effect) { cleanups.push(effect()); },
  };
  t.after(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
  await apply(ctx, fixture.config);
  assert.deepEqual(reads, [fixture.sessionId]);
  assert.deepEqual([...tools.keys()], ['fish_get_appearance', 'fish_set_appearance', 'fish_list_displays', 'fish_read_display']);
  const appearanceTool = tools.get('fish_set_appearance');
  assert.equal(appearanceTool.options.when({ agent: undefined, signal: new AbortController().signal }), false);
  assert.equal(routes.size, 3);
  assert.equal(handlers.has('session/event'), true);
  assert.equal(handlers.has('agent/inbox/claimed'), true);
  assert.equal(handlers.has('dsh-fish/busy'), true);
  const base = `http://127.0.0.1:${fixture.config.port}/fish/v1`;
  const denied = await fetch(`${base}/status`);
  assert.equal(denied.status, 401);
  await denied.json();
  const headers = { authorization: `Bearer ${key}` };
  const response = await fetch(`${base}/messages/${requestId}`, { headers });
  assert.deepEqual(await response.json(), { requestId, sessionId: fixture.sessionId, status: 'completed', reply: '一起吃面吧。', error: null });
  const session = { id: fixture.sessionId, header: { cwd: join(fixture.config.fishRoot, 'home') } };
  handlers.get('session/event')(session, { type: 'turn/start', seq: 5, data: { turn: 13 } });
  handlers.get('session/event')(session, { type: 'turn/end', seq: 6, data: { turn: 13, reason: { kind: 'completed' } } });
  const mirrored = await fetch(`${base}/events?after=0&limit=100`, { headers });
  const payload = await mirrored.json();
  assert.deepEqual(payload.events.map(event => event.kind), ['session', 'status', 'status']);
  assert.equal(handlers.get('dsh-fish/busy')(fixture.sessionId), false);
  assert.equal(promptCalls, 0);
  assert.equal(JSON.stringify(logs).includes(key), false);
  assert.doesNotMatch(JSON.stringify(payload), /内部推理秘密|晚上吃面吗/);
  const claim = { agent: { session }, message: { source: { rpcId: claimedRpcId } }, turn: 14 };
  handlers.get('agent/inbox/claimed')({ ...claim, agent: { session: { id: 'session-other' } } });
  assert.equal(sources.length, 0);
  handlers.get('agent/inbox/claimed')(claim);
  assert.deepEqual(sources, [{ name: 'dsh-fish/source', source: { rpcId: claimedRpcId, scene: 'private', owner: true, guest: false, machine: false } }]);
  assert.equal((await (await fetch(`${base}/messages/${claimedId}`, { headers })).json()).status, 'running');
  handlers.get('session/event')(session, { type: 'turn/end', seq: 7, data: { turn: 14, reason: { kind: 'error' } } });
  assert.equal((await (await fetch(`${base}/messages/${claimedId}`, { headers })).json()).status, 'failed');
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  assert.equal(routes.size, 0);
  assert.equal(tools.size, 0);
  await assert.rejects(appearanceTool.definition.execute({ pose: 'idle' }, { signal: new AbortController().signal }), { code: 'appearance_unavailable' });
  assert.doesNotThrow(() => handlers.get('agent/inbox/claimed')(claim));
  assert.equal(sources.length, 1);
  const reopened = openStore(file);
  try { assert.equal(reopened.getRequest(requestId).rpcId, rpcId); }
  finally { reopened.closeStore(); }
});
