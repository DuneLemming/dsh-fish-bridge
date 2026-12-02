import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { createBridge } from '../bridge.mjs';
import { createHttpServer } from '../http.mjs';
import { registerDesktopTools } from '../desktop-tools.mjs';
import { DESKTOP_MAX_BYTES } from '../desktop-observation.mjs';

const key = `fish_${'s'.repeat(43)}`;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1kAAAAASUVORK5CYII=', 'base64');

async function fixture(t) {
  let sessionId = `session-${randomUUID()}`;
  let active;
  const agent = { session: { id: sessionId, requestHeader: () => ({ config: { provider: 'synthetic', model: 'vision' } }) } };
  Object.defineProperty(agent, 'status', { get() { throw new Error('desktop path must not inspect Agent.status'); } });
  active = agent;
  const definitions = new Map();
  const events = [];
  const saved = [];
  let busyCalls = 0;
  let messageCalls = 0;
  const attachments = {
    imageLimits: { mediaTypes: ['image/png', 'image/jpeg'], maxImageBytes: DESKTOP_MAX_BYTES, maxMessageImageBytes: DESKTOP_MAX_BYTES },
    async saveImage(input) {
      saved.push(input);
      return { attachmentId: 'synthetic-ref', bytes: input.data.length, width: 1, height: 1,
        mediaType: input.mediaType, name: input.name };
    },
  };
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: name => name === 'attachments' ? attachments : name === 'llm' ? {
      resolveModelInfo: async () => ({ inputModalities: ['image'] }),
    } : undefined,
    tools: { register(definition) { definitions.set(definition.name, definition); return () => definitions.delete(definition.name); } },
  };
  const store = {
    appendEvent(source, event) { events.push({ source, event }); }, getCursor: () => events.length,
    listUnsettled: () => [], hasActive: () => true,
  };
  const adapter = {
    readHome: () => ({ sessionId }), getBusy() { busyCalls++; return true; },
    requireAppearanceAgent(caller) {
      if (caller !== active || caller.session.id !== sessionId) throw new Error('/secret/identity');
      return { sessionId };
    },
    prompt() { messageCalls++; throw new Error('desktop must never prompt'); },
  };
  const bridge = createBridge(ctx, {}, adapter, store, {});
  const disposeTools = registerDesktopTools(ctx, adapter, bridge.desktop);
  const server = createHttpServer(bridge, store, key, ctx.logger);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    disposeTools();
    bridge.dispose();
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const poll = { version: 1, clientId: randomUUID(), instanceId: randomUUID(), sessionId,
    enabled: true, topology: 'a'.repeat(64), monitors: [{ number: 1, id: 'display', name: 'Synthetic display',
      width: 1, height: 1, x: 0, y: 0, scaleFactor: 1, primary: true }] };
  let notifyCapture;
  const original = bridge.desktop.requestFrame;
  bridge.desktop.requestFrame = (...args) => { const result = original(...args); notifyCapture?.(); return result; };
  const f = {
    bridge, server, poll, events, saved, definitions, agent, port: server.address().port,
    counts: () => ({ busyCalls, messageCalls }),
    rotate() { sessionId = `session-${randomUUID()}`; return sessionId; },
    replace() { active = { ...agent }; },
    async capture() {
      assert.equal((await json(f, '/fish/v1/desktop/poll', poll)).status, 200);
      const controller = new AbortController();
      const ready = new Promise(resolve => { notifyCapture = resolve; });
      const result = definitions.get('fish_read_display').execute({ clientId: poll.clientId,
        instanceId: poll.instanceId, topology: poll.topology, screen: 1 }, { agent, signal: controller.signal });
      result.catch(() => {});
      await ready;
      const response = await json(f, '/fish/v1/desktop/poll', poll);
      assert.equal(response.status, 200);
      assert.ok(response.body.request);
      return { result, controller, request: response.body.request };
    },
  };
  return f;
}

function open(f, path, { method = 'POST', headers = {} } = {}) {
  let req;
  const response = new Promise((resolve, reject) => {
    const actual = { authorization: `Bearer ${key}`, ...headers };
    for (const name of Object.keys(actual)) if (actual[name] === undefined) delete actual[name];
    req = httpRequest({ host: '127.0.0.1', port: f.port, path, method, headers: actual, agent: false }, res => {
      const parts = [];
      res.on('data', part => parts.push(part));
      res.on('error', reject);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(Buffer.concat(parts).toString('utf8')) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
  });
  response.catch(() => {});
  return { req, response };
}

function call(f, path, options = {}) {
  const { req, response } = open(f, path, options);
  req.end(options.body);
  return response;
}

function json(f, path, body, options = {}) {
  return call(f, path, { ...options,
    headers: { 'content-type': 'application/json', ...options.headers }, body: JSON.stringify(body) });
}

function uploadHeaders(f, req) {
  return {
    'content-type': 'image/png', 'x-fish-client-id': f.poll.clientId, 'x-fish-instance-id': f.poll.instanceId,
    'x-fish-session-id': f.poll.sessionId, 'x-fish-request-token': req.token,
    'x-fish-topology': f.poll.topology, 'x-fish-captured-at': '0',
  };
}

function upload(f, request, extra = {}) {
  return call(f, `/fish/v1/attachments/desktop/${request.requestId}`, {
    headers: { ...uploadHeaders(f, request), ...extra.headers }, body: extra.body ?? png,
  });
}

test('real HTTP desktop routes enforce bearer/origin/method/query/JSON and bounded 24KiB body', async t => {
  const f = await fixture(t);
  for (const path of ['/fish/v1/desktop/poll', '/fish/v1/desktop/result', `/fish/v1/attachments/desktop/${randomUUID()}`]) {
    assert.equal((await json(f, path, f.poll, { headers: { authorization: undefined } })).status, 401);
    assert.equal((await json(f, path, f.poll, { headers: { authorization: 'Bearer invalid' } })).status, 401);
    assert.equal((await json(f, path, f.poll, { headers: { origin: 'https://untrusted.example' } })).status, 403);
  }
  assert.equal((await json(f, '/fish/v1/desktop/poll?after=0', f.poll)).body.error, 'query_forbidden');
  assert.equal((await json(f, '/fish/v1/desktop/poll', f.poll, { method: 'GET' })).status, 404);
  assert.equal((await json(f, '/fish/v1/conversation/desktop/poll', f.poll)).status, 404);
  assert.equal((await json(f, '/fish/v1/desktop/poll', f.poll, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await json(f, '/fish/v1/desktop/poll', f.poll, { headers: { 'content-encoding': 'gzip' } })).status, 415);
  assert.equal((await call(f, '/fish/v1/desktop/poll', { headers: { 'content-type': 'application/json' }, body: '{' })).status, 400);
  const oversized = await call(f, '/fish/v1/desktop/poll', {
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ padding: 'x'.repeat(24576) }),
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.error, 'body_too_large');
  const accepted = await json(f, '/fish/v1/desktop/poll', f.poll);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers['cache-control'], 'no-store');
  assert.equal(accepted.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(f.counts(), { busyCalls: 0, messageCalls: 0 });
});

test('real HTTP single-frame succeeds while fish/bridge busy; no ordinary message or wake path is involved', async t => {
  const f = await fixture(t);
  const status = await call(f, '/fish/v1/status', { method: 'GET' });
  assert.equal(status.body.busy, true);
  assert.equal(status.body.capabilities.desktopObservation, 1);
  const baseline = f.counts();
  const capture = await f.capture();
  const repeat = await json(f, '/fish/v1/desktop/poll', f.poll);
  assert.deepEqual(repeat.body.request, capture.request);
  const response = await upload(f, capture.request);
  assert.equal(response.status, 201, JSON.stringify(response));
  assert.deepEqual(response.body, { version: 1, requestId: capture.request.requestId, accepted: true });
  const value = await capture.result;
  const rendered = f.definitions.get('fish_read_display').output.render({}, value);
  assert.deepEqual(rendered.map(part => part.type), ['text', 'image']);
  assert.equal(f.saved.length, 1);
  assert.deepEqual(f.counts(), baseline);
  assert.equal(f.events.length, 1, 'only preexisting Home event, no screenshot/message/session injection');
  assert.equal((await upload(f, capture.request)).status, 410);
});

test('HTTP lease competition, token errors and client-result whitelist are bound to exact live request', async t => {
  const f = await fixture(t);
  const capture = await f.capture();
  const competitor = await json(f, '/fish/v1/desktop/poll', { ...f.poll, instanceId: randomUUID() });
  assert.deepEqual(competitor.body, { error: 'desktop_in_use' });
  assert.equal(competitor.status, 409);
  const wrongToken = await upload(f, capture.request, { headers: { 'x-fish-request-token': randomUUID() } });
  assert.equal(wrongToken.status, 403);
  const resultBody = { clientId: f.poll.clientId, instanceId: f.poll.instanceId, sessionId: f.poll.sessionId,
    requestId: capture.request.requestId, token: capture.request.token, error: '/private/capture-path' };
  assert.equal((await json(f, '/fish/v1/desktop/result', resultBody)).body.error, 'desktop_invalid_result');
  const failed = await json(f, '/fish/v1/desktop/result', { ...resultBody, error: 'capture_failed' });
  assert.equal(failed.status, 200);
  await assert.rejects(capture.result, { code: 'desktop_capture_failed' });
  assert.equal((await upload(f, capture.request)).status, 410);
  assert.equal(f.saved.length, 0);
});

test('HTTP results after off, tool cancellation, Agent replacement or Home rotation cannot save or deliver images', async t => {
  for (const [code, mutate] of [
    ['desktop_disabled', f => json(f, '/fish/v1/desktop/poll', { ...f.poll, enabled: false, topology: '', monitors: [] })],
    ['desktop_cancelled', (_f, capture) => capture.controller.abort()],
    ['desktop_agent_forbidden', f => f.replace()],
    ['desktop_session_changed', f => f.rotate()],
  ]) {
    const f = await fixture(t);
    const capture = await f.capture();
    await mutate(f, capture);
    const response = await upload(f, capture.request);
    assert.ok([403, 409, 410].includes(response.status), JSON.stringify(response));
    await assert.rejects(capture.result, { code });
    assert.equal(f.saved.length, 0);
    assert.equal(f.counts().messageCalls, 0);
  }
});

test('HTTP image upload limits, topology and dimensions cannot fall through to generic attachment upload', async t => {
  const f = await fixture(t);
  const capture = await f.capture();
  assert.equal((await upload(f, capture.request, { headers: { 'content-type': 'application/octet-stream' } })).status, 415);
  assert.equal((await upload(f, capture.request, { headers: { 'x-fish-topology': 'b'.repeat(64) } })).status, 409);
  const declared = open(f, `/fish/v1/attachments/desktop/${capture.request.requestId}`, {
    headers: { ...uploadHeaders(f, capture.request), 'content-length': String(DESKTOP_MAX_BYTES + 1) },
  });
  declared.req.flushHeaders();
  assert.equal((await declared.response).status, 413);
  declared.req.destroy();
  const chunked = await upload(f, capture.request, {
    headers: { 'transfer-encoding': 'chunked' }, body: Buffer.alloc(DESKTOP_MAX_BYTES + 1),
  });
  assert.equal(chunked.status, 413);
  await assert.rejects(capture.result, { code: 'desktop_image_too_large' });
  assert.equal(f.saved.length, 0);
});

test('eight partial desktop polls consume only bounded global slots, ninth rejects and capacity recovers', async t => {
  const f = await fixture(t);
  let markReady;
  let count = 0;
  const ready = new Promise(resolve => { markReady = resolve; });
  const listener = req => { if (req.url === '/fish/v1/desktop/poll' && ++count === 8) markReady(); };
  f.server.on('request', listener);
  const body = JSON.stringify(f.poll);
  const pending = Array.from({ length: 8 }, () => {
    const item = open(f, '/fish/v1/desktop/poll', { headers: { 'content-type': 'application/json' } });
    item.req.write(body.slice(0, 1));
    return item;
  });
  await ready;
  try {
    const limited = await json(f, '/fish/v1/desktop/poll', f.poll);
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, 'too_many_requests');
    assert.equal((await json(f, '/fish/v1/desktop/poll', f.poll, { headers: { authorization: undefined } })).status, 401);
  } finally {
    f.server.removeListener('request', listener);
    for (const item of pending) item.req.end(body.slice(1));
  }
  for (const response of await Promise.all(pending.map(item => item.response))) assert.equal(response.status, 200);
  assert.equal((await json(f, '/fish/v1/desktop/poll', f.poll)).status, 200);
});

test('desktop JSON body has its own fifteen-second deadline before route dispatch', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entered = once(f.server, 'request');
  const stalled = open(f, '/fish/v1/desktop/poll', { headers: { 'content-type': 'application/json' } });
  stalled.req.write('{');
  await entered;
  t.mock.timers.tick(15000);
  await assert.rejects(stalled.response, /socket hang up|ECONNRESET/);
  t.mock.timers.reset();
  assert.equal((await json(f, '/fish/v1/desktop/poll', f.poll)).status, 200,
    'timed-out body must release its inflight slot');
});

test('real HTTP sequential poll flood is throttled but owner opt-out still revokes pending capture', async t => {
  const f = await fixture(t);
  const capture = await f.capture();
  const responses = [];
  for (let i = 0; i < 48; i++) responses.push(await json(f, '/fish/v1/desktop/poll', f.poll));
  const refused = responses.filter(response => response.status === 429);
  assert.ok(refused.length > 0, 'sequential floods must not bypass the bounded poll budget');
  assert.ok(refused.every(response => response.body.error === 'desktop_poll_rate_limited'));
  const off = await json(f, '/fish/v1/desktop/poll', { ...f.poll, enabled: false, topology: '', monitors: [] });
  assert.equal(off.status, 200);
  await assert.rejects(capture.result, { code: 'desktop_disabled' });
  assert.equal(f.saved.length, 0);
});

test('enabled poll already in flight cannot revive revoked instance after off ACK on another connection', async t => {
  const f = await fixture(t);
  const capture = await f.capture();
  const body = JSON.stringify(f.poll);
  const received = once(f.server, 'request');
  const late = open(f, '/fish/v1/desktop/poll', { headers: { 'content-type': 'application/json' } });
  late.req.write(body.slice(0, 1));
  await received;
  const off = await json(f, '/fish/v1/desktop/poll', { ...f.poll, enabled: false, topology: '', monitors: [] });
  assert.equal(off.status, 200);
  await assert.rejects(capture.result, { code: 'desktop_disabled' });
  late.req.end(body.slice(1));
  const stale = await late.response;
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'desktop_instance_revoked');
  assert.equal(f.bridge.desktop.list(f.poll.sessionId).device, null);
  assert.equal((await upload(f, capture.request)).status, 410);
  const fresh = { ...f.poll, instanceId: randomUUID() };
  assert.equal((await json(f, '/fish/v1/desktop/poll', fresh)).status, 200);
  assert.equal(f.saved.length, 0);
});

test('HTTP disconnect and off during a stalled binary body promptly cancel capture and release slots', async t => {
  for (const disconnect of [true, false]) {
    const f = await fixture(t);
    const capture = await f.capture();
    const path = `/fish/v1/attachments/desktop/${capture.request.requestId}`;
    const received = new Promise(resolve => {
      const listener = request => { if (request.url === path) { f.server.removeListener('request', listener); resolve(); } };
      f.server.on('request', listener);
    });
    const stalled = open(f, path, { headers: uploadHeaders(f, capture.request) });
    stalled.req.write(png.subarray(0, 8));
    await received;
    if (disconnect) stalled.req.destroy();
    else await json(f, '/fish/v1/desktop/poll', { ...f.poll, enabled: false, topology: '', monitors: [] });
    await assert.rejects(capture.result, { code: disconnect ? 'desktop_cancelled' : 'desktop_disabled' });
    if (disconnect) await assert.rejects(stalled.response);
    else {
      assert.equal((await stalled.response).body.error, 'desktop_disabled');
      stalled.req.destroy();
    }
    assert.equal(f.saved.length, 0);
    assert.equal((await json(f, '/fish/v1/desktop/poll', { ...f.poll, enabled: false, topology: '', monitors: [] })).status, 200);
  }
});
