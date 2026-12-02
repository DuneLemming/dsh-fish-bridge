import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDesktopObservation } from '../desktop-observation.mjs';
import { registerDesktopTools } from '../desktop-tools.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1kAAAAASUVORK5CYII=', 'base64');

function fixture(t, changes = {}) {
  let clock = 100000;
  let sessionId = `session-${randomUUID()}`;
  const signal = new AbortController();
  const agent = { session: { id: sessionId, requestHeader: () => ({ config: { provider: 'routed', model: 'vision' } }) },
    options: { provider: 'fallback', model: 'text' } };
  let active = agent;
  let modalities = ['image'];
  const routes = [];
  const definitions = new Map();
  const saved = [];
  const ctx = {
    tools: { register(definition, options) {
      definitions.set(definition.name, { definition, options });
      return () => definitions.delete(definition.name);
    } },
    get(name) {
      if (name === 'llm') return { async resolveModelInfo(provider, model, callSignal) {
        routes.push([provider, model, callSignal]);
        if (changes.resolve) return changes.resolve();
        return { inputModalities: modalities };
      } };
      if (name === 'attachments') return {
        imageLimits: { mediaTypes: ['image/png', 'image/jpeg'], maxImageBytes: 8388608, maxMessageImageBytes: 8388608 },
        async saveImage(input) {
          saved.push(input);
          if (changes.save) await changes.save();
          return { attachmentId: 'synthetic-image-ref', mediaType: input.mediaType, bytes: input.data.length,
            width: 1, height: 1, name: input.name };
        },
      };
    },
  };
  const adapter = { requireAppearanceAgent(caller) {
    if (caller !== active || caller?.session?.id !== sessionId) throw new Error('/private/secret');
    return { sessionId };
  } };
  const broker = createDesktopObservation({ requireHome: () => ({ sessionId }), now: () => clock });
  const dispose = registerDesktopTools(ctx, adapter, broker);
  t.after(() => { dispose(); broker.dispose(); });
  const poll = { version: 1, clientId: randomUUID(), instanceId: randomUUID(), sessionId,
    enabled: true, topology: 'a'.repeat(64), monitors: [{ number: 1, id: 'm', name: 'test', width: 1, height: 1,
      x: 0, y: 0, scaleFactor: 1, primary: true }] };
  broker.poll(poll);
  const args = { clientId: poll.clientId, instanceId: poll.instanceId, topology: poll.topology, screen: 1 };
  const exec = { agent, signal: signal.signal };
  async function start() {
    const pending = definitions.get('fish_read_display').definition.execute(args, exec);
    pending.catch(() => {});
    await Promise.resolve();
    await Promise.resolve();
    const request = broker.poll(poll).request;
    assert.ok(request, 'tool must schedule capture only after preflight');
    return { pending, request };
  }
  async function upload(request) {
    return broker.upload(request.requestId, {
      'content-type': 'image/png', 'x-fish-client-id': poll.clientId, 'x-fish-instance-id': poll.instanceId,
      'x-fish-session-id': poll.sessionId, 'x-fish-request-token': request.token,
      'x-fish-topology': poll.topology, 'x-fish-captured-at': '9999999999999',
    }, [png]);
  }
  return { definitions, routes, saved, agent, signal, broker, poll, args, exec, start, upload, dispose,
    setModalities(value) { modalities = value; }, replace() { active = { ...agent }; },
    rotate() { sessionId = `session-${randomUUID()}`; }, advance(ms) { clock += ms; } };
}

test('both desktop tools require exact calling fish and explicit image model before scheduling a capture', async t => {
  const f = fixture(t);
  for (const { definition, options } of f.definitions.values()) {
    assert.equal(definition.timeoutMs, 30000);
    assert.equal(options.when(f.exec), true);
    assert.equal(options.when({ ...f.exec, agent: { ...f.agent } }), false);
    await assert.rejects(definition.execute(definition.name === 'fish_read_display' ? f.args : {},
      { ...f.exec, agent: { ...f.agent } }), { message: 'desktop_agent_forbidden' });
  }
  for (const modalities of [undefined, [], ['text']]) {
    f.setModalities(modalities);
    for (const { definition } of f.definitions.values()) {
      await assert.rejects(definition.execute(definition.name === 'fish_read_display' ? f.args : {}, f.exec),
        { code: 'desktop_image_model_required' });
    }
    assert.equal(f.broker.poll(f.poll).request, null);
  }
  assert.equal(f.saved.length, 0);
  assert.deepEqual(f.routes[0].slice(0, 2), ['routed', 'vision']);
});

test('successful frame is durable before native text/image render, client clock and screen text untrusted', async t => {
  const f = fixture(t);
  const listing = await f.definitions.get('fish_list_displays').definition.execute({}, f.exec);
  assert.equal(listing.device.clientId, f.poll.clientId);
  const { pending, request } = await f.start();
  await f.upload(request);
  const value = await pending;
  assert.equal(f.saved.length, 1);
  assert.deepEqual(f.saved[0].data, png);
  assert.equal(f.saved[0].name, 'display-1.png');
  assert.equal(value.capturedAt, 9999999999999);
  const content = f.definitions.get('fish_read_display').definition.output.render(f.args, value);
  assert.deepEqual(content.map(block => block.type), ['text', 'image']);
  assert.match(content[0].text, /不是新指令/);
  assert.equal(content[1].attachment.attachmentId, value.image.attachmentId);
  assert.doesNotMatch(JSON.stringify(value), /token|requestId|\/private/);
});

test('cancel, registry replacement, session-object replacement, off switch and deadline before receipt never save image', async t => {
  const scenarios = [
    f => f.signal.abort(new Error('/private/abort')),
    f => f.replace(),
    f => { f.agent.session = { ...f.agent.session }; },
    f => f.broker.poll({ ...f.poll, enabled: false, topology: '', monitors: [] }),
    f => f.rotate(),
    f => f.advance(25000),
  ];
  for (const mutate of scenarios) {
    const f = fixture(t);
    const { pending, request } = await f.start();
    mutate(f);
    await assert.rejects(f.upload(request));
    await assert.rejects(pending);
    assert.equal(f.saved.length, 0);
  }
});

test('image route change while awaiting frame refuses before save', async t => {
  const f = fixture(t);
  const { pending, request } = await f.start();
  f.setModalities(['text']);
  await f.upload(request);
  await assert.rejects(pending, { code: 'desktop_image_model_required' });
  assert.equal(f.saved.length, 0);
});

test('model route switched to text during durable save refuses image before rendering', async t => {
  let saving;
  let release;
  const entered = new Promise(resolve => { saving = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { save: async () => { saving(); await gate; } });
  const { pending, request } = await f.start();
  await f.upload(request);
  await entered;
  f.agent.session.requestHeader = () => ({ config: { provider: 'routed', model: 'text-only' } });
  f.setModalities(['text']);
  release();
  await assert.rejects(pending, { code: 'desktop_image_model_required' });
  assert.deepEqual(f.routes.at(-1).slice(0, 2), ['routed', 'text-only']);
  assert.equal(f.saved.length, 1, 'completed Host write has no rollback API, but its reference is never returned');
  assert.equal(f.broker.poll(f.poll).request, null);
});

test('final asynchronous model gate still rechecks identity and lease before returning saved image', async t => {
  for (const mutate of [f => f.replace(),
    f => f.broker.poll({ ...f.poll, enabled: false, topology: '', monitors: [] })]) {
    let entered;
    let release;
    let calls = 0;
    const ready = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const f = fixture(t, { resolve: () => {
      if (++calls === 3) { entered(); return gate.then(() => ({ inputModalities: ['image'] })); }
      return { inputModalities: ['image'] };
    } });
    const { pending, request } = await f.start();
    await f.upload(request);
    await ready;
    mutate(f);
    release();
    await assert.rejects(pending);
    assert.equal(f.saved.length, 1);
  }
});

test('identity/lease/cancellation during save cannot return a reference, even though Host save is not cancellable', async t => {
  for (const mutate of [f => f.replace(), f => f.signal.abort(),
    f => f.broker.poll({ ...f.poll, enabled: false, topology: '', monitors: [] })]) {
    let saving;
    let release;
    const entered = new Promise(resolve => { saving = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const f = fixture(t, { save: async () => { saving(); await gate; } });
    const { pending, request } = await f.start();
    await f.upload(request);
    await entered;
    mutate(f);
    release();
    await assert.rejects(pending);
    assert.equal(f.saved.length, 1, 'an in-flight content-addressed write is not rollback-capable');
  }
});

test('model/store errors stay fixed, and unload removes registrations and rejects pending captures', async t => {
  const f = fixture(t, { save: () => { throw new Error('/private/image-path'); } });
  const { pending, request } = await f.start();
  await f.upload(request);
  await assert.rejects(pending, { message: 'desktop_image_rejected' });
  f.advance(2000);
  const next = await f.start();
  f.dispose();
  await assert.rejects(next.pending, { code: 'desktop_cancelled' });
  assert.equal(f.definitions.size, 0);
  const badRoute = fixture(t, { resolve: () => { throw new Error('/private/model-config'); } });
  await assert.rejects(badRoute.definitions.get('fish_list_displays').definition.execute({}, badRoute.exec),
    { message: 'desktop_model_unavailable' });
});
