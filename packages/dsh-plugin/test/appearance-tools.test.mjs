import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerAppearanceTools } from '../appearance-tools.mjs';
import { createBridge } from '../bridge.mjs';
import { createFishAdapter } from '../adapters/legacy-fish-1.1.3.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-appearance-tools-'));
  mkdirSync(join(root, 'home'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let sessionId = `session-${randomUUID()}`;
  let instance = { pid: process.pid, dataDir: root, beatAt: Date.now() };
  const writeHome = () => writeFileSync(join(root, 'home.json'), JSON.stringify({ sessionId, wsId: 'workspace-isolated' }));
  const writeInstance = () => writeFileSync(join(root, 'instance.json'), JSON.stringify(instance));
  writeHome();
  writeInstance();
  const definitions = new Map();
  const sections = new Map([['fish:identity', { text() { throw new Error('不能读取身份正文'); } }]]);
  const forbidden = () => { throw new Error('形象工具不能发送/恢复/唤醒或记录聊天'); };
  const ctx = {
    agents: new Map(),
    sessionController: { prompt: forbidden, resolveAgent: forbidden },
    sessionQuery: { readSurface: forbidden, readSession: forbidden },
    emit: forbidden, on: forbidden,
    tools: { register(definition, options) {
      definitions.set(definition.name, { definition, ...options });
      return () => definitions.delete(definition.name);
    } },
    logger: { error: forbidden },
  };
  function makeAgent(id = sessionId) {
    return {
      status: 'running', inbox: { nextTurn: [{}], nextStep: [{}] }, mounted: 1,
      session: { id, header: { cwd: join(root, 'home') } },
      ctx: { systemPrompt: { layers: { merge: (_agent, select) => select({ sections }) }, assemble: forbidden } },
      followup: forbidden, inject: forbidden,
    };
  }
  const agent = makeAgent();
  ctx.agents.set(sessionId, agent);
  const adapter = createFishAdapter(ctx, { root }, {
    mountedCount: caller => caller.mounted, looksLikeRewriting: forbidden, classifyMessage: forbidden,
  });
  const events = [];
  const store = {
    appendEvent: (id, event) => events.push({ id, ...event }),
    listUnsettled: () => [], hasActive: () => false, getCursor: () => events.length,
  };
  const bridge = createBridge(ctx, {}, adapter, store, {});
  const dispose = registerAppearanceTools(ctx, adapter, bridge);
  t.after(() => { dispose(); bridge.dispose(); });
  const signal = new AbortController().signal;
  return { root, ctx, agent, adapter, bridge, definitions, sections, events, makeAgent, dispose, signal,
    when(name = 'fish_set_appearance', caller = agent, selectedSignal = signal) {
      return definitions.get(name).when({ agent: caller, signal: selectedSignal });
    },
    call(name, args, caller = agent, selectedSignal = signal) {
      return definitions.get(name).definition.execute(args, { agent: caller, signal: selectedSignal });
    },
    rotate(nextId = `session-${randomUUID()}`) { sessionId = nextId; writeHome(); return nextId; },
    lease(patch) { instance = { ...instance, ...patch }; writeInstance(); },
  };
}

test('形象工具使用原始 JSON Schema/output，运行中的当前 Home 可见且无聊天/唤醒/新事件', async t => {
  const f = fixture(t);
  assert.equal(f.when(), true);
  assert.equal(f.when('fish_get_appearance'), true);
  for (const { definition, when } of f.definitions.values()) {
    assert.equal(typeof when, 'function');
    assert.equal(definition.parameters.type, 'object');
    assert.equal(definition.parameters.additionalProperties, false);
    assert.ok(Array.isArray(definition.parameters.required));
    assert.equal(definition.output.schema.type, 'object');
    assert.equal(typeof definition.output.render, 'function');
  }
  const initial = await f.call('fish_get_appearance', {});
  assert.deepEqual(initial.catalog.map(item => item.id), ['auto', 'idle', 'coding', 'thinking']);
  assert.equal(initial.appearance.pose, 'auto');
  assert.equal(initial.delivery, 'server-only');
  assert.match(initial.message, /没有客户端展示确认/);
  const change = await f.call('fish_set_appearance', { pose: 'coding' });
  assert.equal(change.appearance.pose, 'coding');
  assert.equal(change.appearance.expiresAt - change.appearance.updatedAt, 300000);
  assert.equal(change.delivery, 'server-only');
  assert.match(change.message, /没有客户端接收或展示确认/);
  const def = f.definitions.get('fish_set_appearance').definition;
  assert.deepEqual(JSON.parse(def.output.render({}, change)[0].text), change);
  assert.equal(f.events.length, 0);
  const status = f.bridge.getStatus();
  assert.equal(status.version, 1);
  assert.equal(status.busy, true);
  assert.equal(status.appearance.pose, 'coding');
  assert.deepEqual(f.events.map(item => item.kind), ['session']);
  const cursor = status.cursor;
  await f.call('fish_set_appearance', { pose: 'thinking', duration: 1800 });
  await f.call('fish_set_appearance', { pose: 'auto' });
  assert.equal(f.bridge.getStatus().cursor, cursor);
  assert.equal(f.bridge.getStatus().busy, true);
  assert.deepEqual(f.events.map(item => item.kind), ['session']);
});

test('普通、旧会话、同 cwd 同 id 伪造 agent 及无 agent 调用均拒绝', async t => {
  const f = fixture(t);
  const oldAgent = f.makeAgent(`session-${randomUUID()}`);
  const forgedAgent = f.makeAgent(f.agent.session.id);
  const ordinary = f.makeAgent();
  ordinary.session.header.cwd = f.root;
  for (const caller of [oldAgent, forgedAgent, ordinary, null]) {
    assert.equal(f.when('fish_get_appearance', caller), false);
    assert.equal(f.when('fish_set_appearance', caller), false);
    for (const [name, args] of [['fish_get_appearance', {}], ['fish_set_appearance', { pose: 'coding' }]]) {
      await assert.rejects(f.call(name, args, caller), { code: 'appearance_agent_forbidden' });
    }
  }
  assert.equal(f.events.length, 0);
  assert.equal((await f.call('fish_get_appearance', {})).appearance.revision, 0);
});

test('可见性不读取身份正文，执行再次检查 identity/cwd/registry/实例租约', async t => {
  const f = fixture(t);
  assert.equal(f.when(), true);
  f.agent.session.header.id = `session-${randomUUID()}`;
  assert.equal(f.when(), false);
  await assert.rejects(f.call('fish_set_appearance', { pose: 'idle' }), { code: 'appearance_agent_forbidden' });
  f.agent.session.header.id = f.agent.session.id;
  assert.equal(f.when(), true);
  f.sections.clear();
  assert.equal(f.when(), false);
  await assert.rejects(f.call('fish_set_appearance', { pose: 'idle' }), { code: 'fish_identity_missing' });
  f.sections.set('fish:identity', {});
  f.agent.mounted = 0;
  assert.equal(f.when(), false);
  f.agent.mounted = 1;
  f.agent.session.header.cwd = f.root;
  assert.equal(f.when(), false);
  await assert.rejects(f.call('fish_set_appearance', { pose: 'idle' }), { code: 'fish_session_mismatch' });
  f.agent.session.header.cwd = join(f.root, 'home');
  f.ctx.agents.set(f.agent.session.id, f.makeAgent());
  assert.equal(f.when(), false);
  await assert.rejects(f.call('fish_set_appearance', { pose: 'idle' }), { code: 'appearance_agent_forbidden' });
  f.ctx.agents.set(f.agent.session.id, f.agent);
  for (const patch of [{ pid: process.pid + 1 }, { dataDir: f.root + '-wrong' },
    { beatAt: Date.now() - 46000 }, { beatAt: Date.now() + 6000 }, { beatAt: null }]) {
    f.lease(patch);
    assert.equal(f.when(), false);
    await assert.rejects(f.call('fish_set_appearance', { pose: 'idle' }), { code: 'fish_home_unavailable' });
    f.lease({ pid: process.pid, dataDir: f.root, beatAt: Date.now() });
  }
  assert.equal(f.when(), true);
  assert.equal((await f.call('fish_get_appearance', {})).appearance.revision, 0);
});

test('Home 未就绪时 when 返回 false，恢复后无需重新注册', async t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'home.json'), '{');
  assert.equal(f.when(), false);
  await assert.rejects(f.call('fish_set_appearance', { pose: 'idle' }), { code: 'fish_home_unavailable' });
  f.rotate(f.agent.session.id);
  assert.equal(f.when(), true);
});

test('when 授权后 Home 轮换拒绝旧执行，新 Home 和 status 都立即 auto，不追加形象事件', async t => {
  const f = fixture(t);
  await f.call('fish_set_appearance', { pose: 'coding' });
  assert.equal(f.when(), true);
  const nextId = f.rotate();
  await assert.rejects(f.call('fish_set_appearance', { pose: 'thinking' }), { code: 'appearance_agent_forbidden' });
  assert.equal(f.when(), false);
  const nextAgent = f.makeAgent(nextId);
  f.ctx.agents.set(nextId, nextAgent);
  assert.equal(f.when('fish_get_appearance', nextAgent), true);
  const current = await f.call('fish_get_appearance', {}, nextAgent);
  assert.equal(current.appearance.pose, 'auto');
  assert.equal(current.appearance.revision, 2);
  assert.equal(current.appearance.expiresAt, null);
  assert.equal(f.events.length, 0);
  assert.equal(f.bridge.getStatus().appearance.pose, 'auto');
  assert.deepEqual(f.events.map(item => item.kind), ['session']);
  await assert.rejects(Promise.resolve().then(() => f.bridge.setAppearance(f.agent.session.id, { pose: 'idle' })), { code: 'session_rotated' });
  assert.equal(f.bridge.getStatus().appearance.pose, 'auto');
});

test('取消的 when/execute 不改变状态，卸载移除工具且旧引用不可调用', async t => {
  const f = fixture(t);
  const controller = new AbortController();
  controller.abort();
  assert.equal(f.when('fish_set_appearance', f.agent, controller.signal), false);
  for (const [name, args] of [['fish_get_appearance', {}], ['fish_set_appearance', { pose: 'coding' }]]) {
    await assert.rejects(f.call(name, args, f.agent, controller.signal), { name: 'AbortError' });
  }
  assert.equal((await f.call('fish_get_appearance', {})).appearance.revision, 0);
  const entry = f.definitions.get('fish_set_appearance');
  f.dispose();
  f.dispose();
  assert.equal(f.definitions.size, 0);
  assert.equal(entry.when({ agent: f.agent, signal: f.signal }), false);
  await assert.rejects(entry.definition.execute({ pose: 'idle' }, { agent: f.agent, signal: f.signal }), { code: 'appearance_unavailable' });
});

test('未知参数/文件/URL 不能穿过工具执行边界', async t => {
  const f = fixture(t);
  for (const args of [{ pose: 'idle', path: '/tmp/image.png' }, { pose: 'https://example.com' },
    { pose: 'idle', url: 'https://example.com/image.png' }, { pose: 'auto', duration: 300 },
    { pose: 'thinking', duration: 0 }, { pose: 'thinking', duration: 1801 }, { pose: 'thinking', duration: 3.5 }]) {
    await assert.rejects(f.call('fish_set_appearance', args), { code: 'invalid_appearance' });
  }
  await assert.rejects(f.call('fish_get_appearance', { path: '/tmp/image.png' }), { code: 'invalid_appearance' });
  assert.equal((await f.call('fish_get_appearance', {})).appearance.revision, 0);
  assert.equal(f.events.length, 0);
});

test('第二个工具注册失败时撤销第一个，不保留半套注册', () => {
  let removed = false;
  let count = 0;
  const ctx = { tools: { register() {
    if (++count === 2) throw new Error('重复工具名');
    return () => { removed = true; };
  } } };
  assert.throws(() => registerAppearanceTools(ctx, {}, {}), /重复工具名/);
  assert.equal(removed, true);
});
