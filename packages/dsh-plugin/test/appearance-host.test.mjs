import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerAppearanceTools } from '../appearance-tools.mjs';
import { createAppearanceState } from '../appearance.mjs';

const installDir = process.env.DSH_INSTALL_DIR;

test('实际 Host rc.5 registry/native pipeline 接受注册和 output，并保留 when/allow/guard/取消/卸载', {
  skip: !installDir || !isAbsolute(installDir) ? '需要 DSH_INSTALL_DIR 指向已安装宿主；不安装新依赖' : false,
}, async t => {
  const require = createRequire(join(installDir, 'package.json'));
  const load = name => import(pathToFileURL(require.resolve(name)).href);
  const hostPackage = require('@deepseek-ai/dsh/package.json');
  assert.equal(hostPackage.version, '0.2.2-rc.5');
  const { Context } = await load('@deepseek-ai/cordis');
  const { default: SystemPrompt } = await load('@deepseek-ai/dsh-system-prompt');
  const { ToolsService, validateJsonSchemaValue, assertSupportedJsonSchema } = await load('@deepseek-ai/dsh-tools');
  const Native = await load('@deepseek-ai/dsh-tool-executor-native');
  const { createScope } = await load('@deepseek-ai/dsh-scope');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolsService);
  await ctx.plugin(Native);
  const agent = { session: { id: 'isolated-home' } };
  const signal = new AbortController().signal;
  let active = agent;
  const state = createAppearanceState();
  const adapter = { requireAppearanceAgent(caller) {
    if (caller !== active) throw new Error('appearance_agent_forbidden');
    return { sessionId: caller.session.id };
  } };
  const bridge = { getAppearance: id => state.snapshot(id), setAppearance: (id, args) => state.set(id, args) };
  const plugin = Object.assign(context => {
    const scope = createScope(context, agent);
    agent.ctx = scope.ctx;
    const dispose = registerAppearanceTools(context, adapter, bridge);
    context.effect(() => () => { dispose(); state.dispose(); });
  }, { inject: ['tools'] });
  const fiber = ctx.plugin(plugin);
  await fiber;
  const names = ['fish_get_appearance', 'fish_set_appearance'];
  assert.deepEqual(ctx.tools.schemas(agent).map(item => item.name), names);
  for (const definition of ctx.tools.definitions(agent)) {
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.parameters));
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema));
  }
  const resolve = caller => ctx.tools.resolve({ agent: caller, signal, modelSelection: { provider: 'test', model: 'test' } });
  const call = async (name, args, toolSet, caller = agent, callSignal = signal) => {
    const batch = await ctx.tools.execute({ agent: caller, signal: callSignal, toolSet,
      calls: [{ type: 'tool-call', id: 'test-call', name, arguments: JSON.stringify(args) }] });
    assert.deepEqual(batch.additionalContexts, []);
    assert.equal(batch.concluded, false);
    return batch.results[0].result;
  };
  const toolSet = await resolve(agent);
  assert.deepEqual(ctx.tools.schemas(agent, toolSet).map(item => item.name), names);
  assert.equal((await call('fish_get_appearance', {}, undefined)).isError, true);
  const get = await call('fish_get_appearance', {}, toolSet);
  assert.equal(get.isError, false, JSON.stringify(get));
  assert.equal(get.value.delivery, 'server-only');
  const set = await call('fish_set_appearance', { pose: 'coding' }, toolSet);
  assert.equal(set.isError, false, JSON.stringify(set));
  assert.equal(set.value.appearance.pose, 'coding');
  for (const [name, result] of [[names[0], get], [names[1], set]]) {
    assert.deepEqual(validateJsonSchemaValue(ctx.tools.get(name, agent).output.schema, result.value), []);
    assert.deepEqual(JSON.parse(result.content[0].text), result.value);
  }
  for (const args of [{ pose: 'idle', path: '/tmp/image.png' }, { pose: 'https://example.com' },
    { pose: 'auto', duration: 300 }, { pose: 'idle', duration: 0 }, { pose: 'idle', duration: 3.5 }]) {
    assert.equal((await call('fish_set_appearance', args, toolSet)).isError, true);
  }
  const ordinary = { session: { id: 'ordinary' } };
  const ordinarySet = await resolve(ordinary);
  assert.deepEqual(ctx.tools.schemas(ordinary, ordinarySet), []);
  assert.equal((await call('fish_set_appearance', { pose: 'idle' }, toolSet, ordinary)).isError, true);
  const unrestrict = agent.ctx.tools.restrict({ allow: ['fish_get_appearance'] });
  assert.deepEqual(ctx.tools.schemas(agent, toolSet).map(item => item.name), ['fish_get_appearance']);
  assert.equal((await call('fish_set_appearance', { pose: 'idle' }, toolSet)).isError, true);
  unrestrict();
  const unguard = ctx.tools.guard(exec => exec.name === 'fish_set_appearance' ? '用户尚未允许' : undefined);
  assert.equal((await call('fish_set_appearance', { pose: 'idle' }, toolSet)).isError, true);
  unguard();
  const controller = new AbortController();
  controller.abort();
  assert.equal((await call('fish_set_appearance', { pose: 'idle' }, toolSet, agent, controller.signal)).isError, true);
  assert.equal(state.snapshot(agent.session.id).pose, 'coding');
  active = ordinary;
  assert.equal((await call('fish_set_appearance', { pose: 'idle' }, toolSet)).isError, true);
  active = agent;
  await fiber.dispose();
  assert.deepEqual(ctx.tools.schemas(agent), []);
  assert.equal((await call('fish_get_appearance', {}, toolSet)).isError, true);
  assert.throws(() => state.snapshot(agent.session.id), { code: 'appearance_unavailable' });
  toolSet.dispose();
  ordinarySet.dispose();
});
