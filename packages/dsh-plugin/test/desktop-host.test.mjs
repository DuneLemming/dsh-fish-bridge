import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createDesktopObservation } from '../desktop-observation.mjs';
import { registerDesktopTools } from '../desktop-tools.mjs';

const installDir = process.env.DSH_INSTALL_DIR;

test('actual rc.5 registry/native executor + durable synthetic PNG/JPEG image output, guards and no fish/model invocation', {
  skip: !installDir || !isAbsolute(installDir) ? '需要已安装DSH_INSTALL_DIR；不安装依赖' : false,
}, async t => {
  const require = createRequire(join(installDir, 'package.json'));
  const load = name => import(pathToFileURL(require.resolve(name)).href);
  assert.equal(require('@deepseek-ai/dsh/package.json').version, '0.2.2-rc.5');
  const { Context } = await load('@deepseek-ai/cordis');
  const { default: SystemPrompt } = await load('@deepseek-ai/dsh-system-prompt');
  const { ToolsService, validateJsonSchemaValue, assertSupportedJsonSchema } = await load('@deepseek-ai/dsh-tools');
  const Native = await load('@deepseek-ai/dsh-tool-executor-native');
  const { createScope } = await load('@deepseek-ai/dsh-scope');
  const { LocalAttachmentStore } = await load('@deepseek-ai/dsh-attachment-local');
  const sharp = createRequire(require.resolve('@deepseek-ai/dsh-attachment-local'))('sharp');
  const directory = mkdtempSync(join(tmpdir(), 'fish-desktop-native-test-'));
  const canonicalDirectory = realpathSync(directory);
  assert.equal(dirname(canonicalDirectory), realpathSync(tmpdir()));
  assert.match(basename(canonicalDirectory), /^fish-desktop-native-test-/);
  const ctx = new Context();
  let clock = 100000;
  let sessionId = `session-${randomUUID()}`;
  const agent = { session: { id: sessionId, requestHeader: () => ({ config: { provider: 'synthetic', model: 'vision' } }) },
    options: {} };
  let active = agent;
  let modalities = ['image'];
  let modelLookups = 0;
  ctx.provide('llm', { async resolveModelInfo(provider, model, signal) {
    signal.throwIfAborted();
    assert.equal(provider, 'synthetic');
    assert.equal(model, 'vision');
    modelLookups++;
    return { inputModalities: modalities };
  } });
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolsService);
  await ctx.plugin(Native);
  await ctx.plugin(LocalAttachmentStore, { dshHome: directory });
  const adapter = { requireAppearanceAgent(caller) {
    if (caller !== active || caller?.session?.id !== sessionId) throw new Error('/private/no-output');
    return { sessionId };
  } };
  const broker = createDesktopObservation({ requireHome: () => ({ sessionId }), now: () => clock });
  let notifyRequested;
  const originalRequest = broker.requestFrame;
  broker.requestFrame = (...args) => {
    const result = originalRequest(...args);
    notifyRequested?.();
    return result;
  };
  const plugin = Object.assign(context => {
    agent.ctx = createScope(context, agent).ctx;
    const dispose = registerDesktopTools(context, adapter, broker);
    context.effect(() => () => { dispose(); broker.dispose(); });
  }, { inject: ['tools', 'attachments', 'llm'] });
  const fiber = ctx.plugin(plugin);
  await fiber;
  t.after(async () => {
    await ctx.fiber.dispose();
    assert.equal(realpathSync(directory), canonicalDirectory, 'verify intended temporary deletion target');
    rmSync(canonicalDirectory, { recursive: true, force: true });
  });
  const poll = { version: 1, clientId: randomUUID(), instanceId: randomUUID(), sessionId,
    enabled: true, topology: 'b'.repeat(64), monitors: [{ number: 1, id: 'synthetic-display', name: 'Synthetic display',
      width: 2, height: 3, x: -2, y: 0, scaleFactor: 1, primary: true }] };
  broker.poll(poll);
  const args = { clientId: poll.clientId, instanceId: poll.instanceId, topology: poll.topology, screen: 1 };
  const signal = new AbortController().signal;
  const resolve = caller => ctx.tools.resolve({ agent: caller, signal, modelSelection: { provider: 'synthetic', model: 'vision' } });
  const toolSet = await resolve(agent);
  t.after(() => toolSet.dispose());
  assert.deepEqual(ctx.tools.schemas(agent, toolSet).map(item => item.name), ['fish_list_displays', 'fish_read_display']);
  for (const definition of ctx.tools.definitions(agent, toolSet)) {
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.parameters));
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema));
  }
  async function call(name, parameters, caller = agent, callSignal = signal, selection = toolSet) {
    const batch = await ctx.tools.execute({ agent: caller, signal: callSignal, toolSet: selection,
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(parameters) }] });
    assert.deepEqual(batch.additionalContexts, []);
    assert.equal(batch.concluded, false);
    return batch.results[0].result;
  }
  async function beginCapture() {
    clock += 2000;
    const requested = new Promise(resolve => { notifyRequested = resolve; });
    const result = call('fish_read_display', args);
    await requested;
    const request = broker.poll(poll).request;
    assert.ok(request);
    return { result, request };
  }
  async function upload(request, data, mediaType) {
    return broker.upload(request.requestId, {
      'content-type': mediaType, 'content-length': String(data.length),
      'x-fish-client-id': poll.clientId, 'x-fish-instance-id': poll.instanceId,
      'x-fish-session-id': sessionId, 'x-fish-request-token': request.token,
      'x-fish-topology': poll.topology, 'x-fish-captured-at': '1',
    }, [data.subarray(0, 7), data.subarray(7)]);
  }
  const listed = await call('fish_list_displays', {});
  assert.equal(listed.isError, false, JSON.stringify(listed));
  assert.equal(listed.value.device.monitors[0].width, 2);
  assert.deepEqual(validateJsonSchemaValue(ctx.tools.get('fish_list_displays', agent).output.schema, listed.value), []);
  assert.equal((await call('fish_read_display', { ...args, path: '/private/disallowed' })).isError, true);
  for (const format of ['png', 'jpeg']) {
    const capture = await beginCapture();
    const data = await sharp({ create: { width: 2, height: 3, channels: 3, background: '#336699' } })[format]().toBuffer();
    await upload(capture.request, data, `image/${format}`);
    const result = await capture.result;
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.deepEqual(result.content.map(part => part.type), ['text', 'image']);
    assert.deepEqual(validateJsonSchemaValue(ctx.tools.get('fish_read_display', agent).output.schema, result.value), []);
    const ref = result.content[1].attachment;
    assert.equal(ref.attachmentId, result.value.image.attachmentId);
    const stored = await ctx.attachments.readImage(ref);
    assert.equal((await sharp(stored.data).metadata()).width, 2);
    assert.equal((await sharp(stored.data).metadata()).height, 3);
    assert.doesNotMatch(JSON.stringify(result.content), /requestId|token|\/private/);
  }
  poll.monitors[0].width = 3840;
  poll.monitors[0].height = 2160;
  poll.topology = 'c'.repeat(64);
  args.topology = poll.topology;
  broker.poll(poll);
  const scaledCapture = await beginCapture();
  const scaledData = await sharp({ create: { width: 2560, height: 1440, channels: 3, background: '#663399' } }).jpeg().toBuffer();
  await upload(scaledCapture.request, scaledData, 'image/jpeg');
  const scaledResult = await scaledCapture.result;
  assert.equal(scaledResult.isError, false, JSON.stringify(scaledResult));
  assert.deepEqual(scaledResult.value.sourceDimensions, { width: 3840, height: 2160 });
  assert.deepEqual(scaledResult.value.screenDimensions, { width: 3840, height: 2160 });
  assert.ok(scaledResult.value.image.width <= 2560);
  assert.deepEqual(validateJsonSchemaValue(ctx.tools.get('fish_read_display', agent).output.schema, scaledResult.value), []);
  poll.monitors[0].width = 2;
  poll.monitors[0].height = 3;
  poll.topology = 'd'.repeat(64);
  args.topology = poll.topology;
  broker.poll(poll);
  // Full decode is authoritative after broker's bounded header checks: synthetic forged PNG does not enter context.
  const corrupt = await beginCapture();
  const data = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(data);
  data.writeUInt32BE(13, 8);
  data.write('IHDR', 12);
  data.writeUInt32BE(2, 16);
  data.writeUInt32BE(3, 20);
  await upload(corrupt.request, data, 'image/png');
  const rejected = await corrupt.result;
  assert.equal(rejected.isError, true);
  assert.equal(rejected.content.some(part => part.type === 'image'), false);
  assert.match(rejected.content[0].text, /desktop_image_rejected/);
  modalities = ['text'];
  assert.equal((await call('fish_list_displays', {})).isError, true);
  assert.equal((await call('fish_read_display', args)).isError, true);
  assert.equal(broker.poll(poll).request, null);
  modalities = ['image'];
  const ordinary = { session: { id: 'ordinary' } };
  const ordinarySet = await resolve(ordinary);
  assert.deepEqual(ctx.tools.schemas(ordinary, ordinarySet), []);
  assert.equal((await call('fish_read_display', args, ordinary)).isError, true);
  ordinarySet.dispose();
  const unrestrict = agent.ctx.tools.restrict({ allow: ['fish_list_displays'] });
  assert.equal((await call('fish_read_display', args)).isError, true);
  unrestrict();
  const unguard = ctx.tools.guard(exec => exec.name === 'fish_read_display' ? 'test restriction' : undefined);
  assert.equal((await call('fish_read_display', args)).isError, true);
  unguard();
  const controller = new AbortController();
  controller.abort();
  assert.equal((await call('fish_read_display', args, agent, controller.signal)).isError, true);
  const identityCapture = await beginCapture();
  active = { ...agent };
  broker.poll(poll);
  const identityResult = await identityCapture.result;
  assert.equal(identityResult.isError, true);
  assert.equal(identityResult.content.some(part => part.type === 'image'), false);
  active = agent;
  const pending = await beginCapture();
  await fiber.dispose();
  assert.equal((await pending.result).isError, true);
  assert.deepEqual(ctx.tools.schemas(agent), []);
  assert.ok(modelLookups > 0);
});
