import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createDesktopObservation, DESKTOP_MAX_BYTES, DESKTOP_LEASE_MS, DESKTOP_TASK_MS,
  DESKTOP_CLIENT_ERRORS, desktopImageDimensions, DESKTOP_POLL_BURST, DESKTOP_POLLS_PER_SECOND,
  DESKTOP_REVOKED_MS, DESKTOP_MAX_REVOKED,
} from '../desktop-observation.mjs';

function fixture(t) {
  let clock = 100000;
  let home = `session-${randomUUID()}`;
  let allowed = true;
  let unavailable = false;
  const broker = createDesktopObservation({ requireHome: () => {
    if (unavailable) throw new Error('synthetic Home unavailable');
    return { sessionId: home };
  }, now: () => clock });
  t.after(() => broker.dispose());
  const body = {
    version: 1, clientId: randomUUID(), instanceId: randomUUID(), sessionId: home,
    enabled: true, topology: 'a'.repeat(64),
    monitors: [{ number: 1, id: 'synthetic-display', name: '合成显示器', width: 2, height: 3,
      x: -2, y: 0, scaleFactor: 1.25, primary: true }],
  };
  const args = () => ({ clientId: body.clientId, instanceId: body.instanceId, topology: body.topology, screen: 1 });
  const caller = () => { if (!allowed) throw new Error('/private/never-render'); return { sessionId: home }; };
  function start(options = {}) {
    return broker.requestFrame({ ...args(), ...options.args }, { sessionId: body.sessionId,
      signal: options.signal, requireCaller: caller });
  }
  function request() { return broker.poll(body).request; }
  function headers(req, extra = {}) {
    return {
      'content-type': 'image/png', 'x-fish-client-id': body.clientId, 'x-fish-instance-id': body.instanceId,
      'x-fish-session-id': body.sessionId, 'x-fish-request-token': req.token,
      'x-fish-topology': req.topology, 'x-fish-captured-at': '0', ...extra,
    };
  }
  return { broker, body, args, start, request, headers,
    advance(ms) { clock += ms; }, rotate() { home = `session-${randomUUID()}`; return home; },
    forbid() { allowed = false; }, unavailable(value) { unavailable = value; } };
}

// Only dimension parsing is under test here; actual decode is exercised against the installed attachment store below.
function pngHeader(width = 2, height = 3) {
  const value = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(value);
  value.writeUInt32BE(13, 8);
  value.write('IHDR', 12);
  value.writeUInt32BE(width, 16);
  value.writeUInt32BE(height, 20);
  return value;
}

function failureBody(f, req, reason = 'capture_failed') {
  return { clientId: f.body.clientId, instanceId: f.body.instanceId, sessionId: f.body.sessionId,
    requestId: req.requestId, token: req.token, error: reason };
}

test('disabled/offline default, leased immutable catalog, and single fresh request repeated for client dedup', async t => {
  const f = fixture(t);
  assert.equal(f.broker.list(f.body.sessionId).device, null);
  assert.throws(() => f.start(), { code: 'desktop_offline' });
  assert.equal(f.broker.poll({ ...f.body, enabled: false, topology: '', monitors: [] }).request, null);
  f.body.instanceId = randomUUID();
  const first = f.broker.poll(f.body);
  assert.equal(first.request, null);
  const reordered = Object.fromEntries(Object.entries(f.body.monitors[0]).reverse());
  assert.equal(f.broker.poll({ ...f.body, monitors: [reordered] }).request, null,
    'JSON property order must not impersonate a topology change');
  const listed = f.broker.list(f.body.sessionId);
  assert.equal(listed.device.monitors[0].x, -2);
  listed.device.monitors[0].width = 999;
  assert.equal(f.broker.list(f.body.sessionId).device.monitors[0].width, 2);
  const handle = f.start();
  const req = f.request();
  assert.deepEqual(f.request(), req);
  assert.equal(req.expiresAt, 125000);
  assert.equal(req.monitorId, 'synthetic-display');
  assert.equal(req.crop, null);
  assert.throws(() => f.start(), { code: 'desktop_busy' });
  const bytes = pngHeader();
  assert.deepEqual(await f.broker.upload(req.requestId, f.headers(req), [bytes]),
    { version: 1, requestId: req.requestId, accepted: true });
  const frame = await handle.frame;
  assert.equal(frame.capturedAt, 0, 'unsynchronized client clock is metadata, not rejected as stale');
  assert.equal(frame.receivedAt, 100000);
  assert.deepEqual(frame.data, bytes);
  assert.equal(f.request(), null);
  await assert.rejects(f.broker.upload(req.requestId, f.headers(req), [bytes]), { code: 'desktop_result_received' });
  handle.assertCurrent();
  handle.finish();
  assert.throws(() => f.start(), { code: 'desktop_rate_limited' });
  f.advance(2000);
  const next = f.start();
  assert.notEqual(f.request().requestId, req.requestId);
  next.cancel();
  await assert.rejects(next.frame, { code: 'desktop_cancelled' });
});

test('one enabled device/instance lease, no old-instance steal, non-owner disable harmless, expiry replace allowed', t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const other = { ...f.body, instanceId: randomUUID() };
  assert.throws(() => f.broker.poll(other), { status: 409, code: 'desktop_in_use' });
  f.broker.poll({ ...other, enabled: false, topology: '', monitors: [] });
  assert.equal(f.broker.list(f.body.sessionId).device.instanceId, f.body.instanceId);
  f.advance(DESKTOP_LEASE_MS);
  assert.throws(() => f.broker.poll(other), { code: 'desktop_instance_revoked' });
  other.instanceId = randomUUID();
  f.broker.poll(other);
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_in_use' });
  f.broker.poll({ ...other, enabled: false, topology: '', monitors: [] });
  assert.equal(f.broker.list(f.body.sessionId).device, null);
});

test('off ACK revokes old instance for sixty seconds; late enabled cannot revive lease or frame', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const request = f.request();
  const off = { ...f.body, enabled: false, topology: '', monitors: [] };
  assert.equal(f.broker.poll(off).request, null);
  await assert.rejects(handle.frame, { code: 'desktop_disabled' });
  assert.throws(() => f.broker.poll(f.body), { status: 409, code: 'desktop_instance_revoked' });
  await assert.rejects(f.broker.upload(request.requestId, f.headers(request), [pngHeader()]),
    { code: 'desktop_request_expired' });
  f.advance(DESKTOP_REVOKED_MS - 1);
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_instance_revoked' });
  f.broker.poll(off); // Duplicate off refreshes, rather than shortens, its revocation window.
  f.advance(1);
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_instance_revoked' });
  const nextEpoch = { ...f.body, instanceId: randomUUID() };
  assert.equal(f.broker.poll(nextEpoch).request, null);
  assert.equal(f.broker.list(f.body.sessionId).device.instanceId, nextEpoch.instanceId);
  f.advance(DESKTOP_REVOKED_MS);
  assert.equal(f.broker.poll(f.body).request, null, 'finite tombstone permits expiry after transport horizon');
});

test('revocation survives temporary Home failure; real Home rotation clears only old-session tombstones', t => {
  const f = fixture(t);
  f.broker.poll({ ...f.body, enabled: false, topology: '', monitors: [] });
  f.unavailable(true);
  assert.throws(() => f.broker.list(f.body.sessionId), { code: 'desktop_home_unavailable' });
  f.unavailable(false);
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_instance_revoked' });
  const nextHome = f.rotate();
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_session_changed' });
  assert.equal(f.broker.poll({ ...f.body, sessionId: nextHome }).request, null);
});

test('bounded revocation overflow quarantines unknown epochs without evicting live tombstones or stealing owner', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const request = f.request();
  const disabled = [];
  for (let i = 0; i < DESKTOP_MAX_REVOKED; i++) {
    const epoch = { ...f.body, clientId: randomUUID(), instanceId: randomUUID(), enabled: false, topology: '', monitors: [] };
    disabled.push(epoch);
    f.broker.poll(epoch);
  }
  const overflow = { ...disabled[0], clientId: randomUUID(), instanceId: randomUUID() };
  for (let i = 0; i < 2000; i++) {
    f.broker.poll({ ...overflow, clientId: randomUUID(), instanceId: randomUUID() });
  }
  f.broker.poll(overflow);
  const enabled = epoch => ({ ...epoch, enabled: true, topology: f.body.topology, monitors: f.body.monitors });
  for (const epoch of [disabled[0], disabled.at(-1), overflow]) {
    assert.throws(() => f.broker.poll(enabled(epoch)), { code: 'desktop_instance_revoked' });
  }
  assert.deepEqual(f.request(), request, 'other clients opting out must not cancel or starve current owner');
  const fresh = { ...f.body, clientId: randomUUID(), instanceId: randomUUID() };
  f.broker.poll({ ...f.body, enabled: false, topology: '', monitors: [] });
  await assert.rejects(handle.frame, { code: 'desktop_disabled' });
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_instance_revoked' }, 'overflow still covers owner off');
  assert.throws(() => f.broker.poll(fresh), { code: 'desktop_instance_revoked' }, 'overflow is fail-closed for all new ownership');
  f.advance(DESKTOP_REVOKED_MS - 1);
  assert.throws(() => f.broker.poll(enabled(overflow)), { code: 'desktop_instance_revoked' });
  f.advance(1);
  assert.equal(f.broker.poll(fresh).request, null);
});

test('constant-memory poll bucket limits floods, preserves owner budget, refills, and never blocks opt-out', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const req = f.request();
  for (let i = 0; i < 100; i++) {
    assert.throws(() => f.broker.poll({ ...f.body, instanceId: randomUUID() }), { code: 'desktop_in_use' });
  }
  for (let i = 2; i < DESKTOP_POLL_BURST; i++) assert.deepEqual(f.request(), req);
  assert.throws(() => f.request(), { status: 429, code: 'desktop_poll_rate_limited' });
  f.advance(1000 / DESKTOP_POLLS_PER_SECOND);
  assert.deepEqual(f.request(), req);
  assert.throws(() => f.request(), { code: 'desktop_poll_rate_limited' });
  assert.equal(f.broker.poll({ ...f.body, enabled: false, topology: '', monitors: [] }).request, null);
  await assert.rejects(handle.frame, { code: 'desktop_disabled' });
  assert.equal(f.broker.list(f.body.sessionId).device, null);
  assert.throws(() => f.broker.poll({ ...f.body, clientId: randomUUID(), instanceId: randomUUID() }),
    { code: 'desktop_poll_rate_limited' }, 'UUID churn must not reset global budget');
  f.advance(1000);
  f.body.instanceId = randomUUID();
  assert.equal(f.broker.poll(f.body).request, null);
});

test('poll validates bounded topology/catalog fields and never accepts arbitrary extra instruction payloads', t => {
  const f = fixture(t);
  const m = f.body.monitors[0];
  const bad = [
    { version: 2 }, { enabled: 'true' }, { clientId: 'bad' }, { sessionId: 'ordinary' },
    { topology: '' }, { topology: 'a'.repeat(65) }, { arbitrary: 'secret' }, { monitors: [] },
    { monitors: Array.from({ length: 17 }, (_, i) => ({ ...m, number: i + 1, id: `m${i}` })) },
    ...[{ width: 0 }, { height: 1.5 }, { width: 20000 }, { width: 10000, height: 10000 },
      { x: Infinity }, { scaleFactor: 0 }, { scaleFactor: NaN }, { id: 'x'.repeat(129) },
      { name: '\ncommand' }, { name: 'x'.repeat(121) }, { number: 0 }, { primary: 1 }]
      .map(change => ({ monitors: [{ ...m, ...change }] })),
    { monitors: [m, { ...m, number: 2 }] },
  ];
  for (const change of bad) assert.throws(() => f.broker.poll({ ...f.body, ...change }), { code: 'desktop_invalid_poll' });
});

test('home rotation, opt-out, topology mutation, lost lease, exact caller and explicit cancellation reject waiting task', async t => {
  const scenarios = [
    ['desktop_session_changed', f => { f.rotate(); f.broker.list(`session-${randomUUID()}`); }],
    ['desktop_disabled', f => f.broker.poll({ ...f.body, enabled: false, topology: '', monitors: [] })],
    ['desktop_topology_changed', f => f.broker.poll({ ...f.body, topology: 'b'.repeat(64) })],
    ['desktop_topology_changed', f => f.broker.poll({ ...f.body, monitors: [{ ...f.body.monitors[0], name: 'changed' }] })],
    ['desktop_offline', f => { f.advance(DESKTOP_LEASE_MS); f.broker.list(f.body.sessionId); }],
    ['desktop_agent_forbidden', f => { f.forbid(); f.request(); }],
    ['desktop_cancelled', (_f, controller) => controller.abort(new Error('/private/reason'))],
  ];
  for (const [code, change] of scenarios) {
    const f = fixture(t);
    f.broker.poll(f.body);
    const controller = new AbortController();
    const handle = f.start({ signal: controller.signal });
    const req = f.request();
    try { change(f, controller); } catch (failure) { assert.match(failure.code, /^desktop_/); }
    await assert.rejects(handle.frame, { code });
    await assert.rejects(f.broker.upload(req.requestId, f.headers(req), [pngHeader()]));
  }
});

test('freshness uses request deadline even with active lease, token and immutable topology binding', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const req = f.request();
  await assert.rejects(f.broker.upload(req.requestId, f.headers(req, { 'x-fish-request-token': randomUUID() }), []),
    { code: 'desktop_request_forbidden' });
  await assert.rejects(f.broker.upload(req.requestId, f.headers(req, { 'x-fish-topology': 'b'.repeat(64) }), []),
    { code: 'desktop_topology_changed' });
  for (let i = 0; i < 5; i++) { f.advance(5000); f.broker.poll(f.body); }
  await assert.rejects(handle.frame, { code: 'desktop_expired' });
  await assert.rejects(f.broker.upload(req.requestId, f.headers(req), [pngHeader()]), { code: 'desktop_request_expired' });
  assert.equal(DESKTOP_TASK_MS, 25000);
});

test('server clock rollback revokes lease and pending frame instead of extending freshness', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const req = f.request();
  f.advance(-1);
  assert.equal(f.broker.list(f.body.sessionId).device, null);
  await assert.rejects(handle.frame, { code: 'desktop_clock_changed' });
  await assert.rejects(f.broker.upload(req.requestId, f.headers(req), [pngHeader()]), { code: 'desktop_request_expired' });
});

test('crop validates in physical monitor coordinates and locks uploaded frame dimensions', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  for (const crop of [null, {}, { x: -1, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 3, height: 1 },
    { x: 1, y: 2, width: 2, height: 1 }, { x: 0, y: 0, width: 1.5, height: 1 }]) {
    assert.throws(() => f.start({ args: { crop } }), { code: 'desktop_invalid_crop' });
  }
  const handle = f.start({ args: { crop: { x: 1, y: 1, width: 1, height: 2 } } });
  const req = f.request();
  assert.deepEqual(req.crop, { x: 1, y: 1, width: 1, height: 2 });
  await f.broker.upload(req.requestId, f.headers(req), [pngHeader(1, 2)]);
  assert.equal((await handle.frame).request.crop.width, 1);
  handle.finish();
});

test('large physical screen/crop accepts only the bounded capture encoder dimensions and retains source geometry', async t => {
  for (const [width, height, encodedWidth, encodedHeight] of [
    [3840, 2160, 2560, 1440], [5000, 1001, 2560, 512], [1, 4000, 1, 2560],
  ]) {
    const f = fixture(t);
    f.body.monitors[0].width = width;
    f.body.monitors[0].height = height;
    f.broker.poll(f.body);
    const handle = f.start();
    const req = f.request();
    await f.broker.upload(req.requestId, f.headers(req), [pngHeader(encodedWidth, encodedHeight)]);
    const frame = await handle.frame;
    assert.equal(frame.monitor.width, width);
    assert.deepEqual(frame.encodedDimensions, { width: encodedWidth, height: encodedHeight });
    handle.finish();
  }
  const f = fixture(t);
  f.body.monitors[0].width = 3840;
  f.body.monitors[0].height = 2160;
  f.broker.poll(f.body);
  const handle = f.start();
  const req = f.request();
  await assert.rejects(f.broker.upload(req.requestId, f.headers(req), [pngHeader(3840, 2160)]),
    { code: 'desktop_image_dimensions' });
  await assert.rejects(handle.frame);
});

test('upload rejects MIME, encoding, timestamps, oversize, partial lengths, malformed/mismatched dimensions', async t => {
  const cases = [
    [{ 'content-type': 'image/gif' }, [pngHeader()], 'desktop_image_required'],
    [{ 'content-encoding': 'gzip' }, [pngHeader()], 'desktop_encoding_forbidden'],
    [{ 'x-fish-captured-at': '-1' }, [pngHeader()], 'desktop_invalid_capture_time'],
    [{ 'x-fish-captured-at': '9007199254740992' }, [pngHeader()], 'desktop_invalid_capture_time'],
    [{ 'content-length': String(DESKTOP_MAX_BYTES + 1) }, [], 'desktop_image_too_large'],
    [{}, [Buffer.alloc(DESKTOP_MAX_BYTES + 1)], 'desktop_image_too_large'],
    [{ 'content-length': '34' }, [pngHeader()], 'desktop_upload_incomplete'],
    [{ 'content-length': '32' }, [pngHeader()], 'desktop_upload_incomplete'],
    [{}, [Buffer.from('not an image')], 'desktop_invalid_image'],
    [{}, [pngHeader(3, 2)], 'desktop_image_dimensions'],
    [{}, [pngHeader(0xffffffff, 0xffffffff)], 'desktop_image_dimensions'],
    [{}, ['not bytes'], 'desktop_invalid_upload'],
  ];
  for (const [extra, data, code] of cases) {
    const f = fixture(t);
    f.broker.poll(f.body);
    const handle = f.start();
    const req = f.request();
    await assert.rejects(f.broker.upload(req.requestId, f.headers(req, extra), data), { code });
    handle.cancel();
    await assert.rejects(handle.frame);
  }
});

test('client error whitelist strips path exposure and result tokens cannot impersonate owner', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const req = f.request();
  assert.throws(() => f.broker.result(failureBody(f, req, '/private/capture.png')), { code: 'desktop_invalid_result' });
  assert.throws(() => f.broker.result({ ...failureBody(f, req), details: '/secret' }), { code: 'desktop_invalid_result' });
  assert.throws(() => f.broker.result({ ...failureBody(f, req), instanceId: randomUUID() }), { code: 'desktop_request_forbidden' });
  assert.equal(f.broker.result(failureBody(f, req, 'desktop_disabled')).accepted, true);
  await assert.rejects(handle.frame, { message: 'desktop_disabled' });
  assert.ok(DESKTOP_CLIENT_ERRORS.includes('permission_denied'));
});

test('stalled stream cancels promptly, buffered bytes never resolve after cancellation', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const controller = new AbortController();
  const handle = f.start({ signal: controller.signal });
  const req = f.request();
  let returned = false;
  const source = { [Symbol.asyncIterator]() { return this; }, next: () => new Promise(() => {}),
    return() { returned = true; return { done: true }; } };
  const upload = f.broker.upload(req.requestId, f.headers(req), source);
  controller.abort();
  await assert.rejects(upload, { code: 'desktop_cancelled' });
  await assert.rejects(handle.frame, { code: 'desktop_cancelled' });
  assert.equal(returned, true);
});

test('finished handle checked after its signal aborts cannot cancel a newer request', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const controller = new AbortController();
  const first = f.start({ signal: controller.signal });
  const request = f.request();
  await f.broker.upload(request.requestId, f.headers(request), [pngHeader()]);
  await first.frame;
  first.finish();
  f.advance(2000);
  const next = f.start();
  controller.abort();
  assert.throws(() => first.assertCurrent(), { code: 'desktop_request_expired' });
  const nextRequest = f.request();
  assert.ok(nextRequest);
  assert.notEqual(nextRequest.requestId, request.requestId);
  await f.broker.upload(nextRequest.requestId, f.headers(nextRequest), [pngHeader()]);
  await next.frame;
  next.finish();
});

test('received handles still invalidate on disable or disposal before durable commit', async t => {
  const f = fixture(t);
  f.broker.poll(f.body);
  const handle = f.start();
  const req = f.request();
  await f.broker.upload(req.requestId, f.headers(req), [pngHeader()]);
  await handle.frame;
  f.broker.dispose();
  assert.throws(() => handle.assertCurrent(), { code: 'desktop_unavailable' });
  assert.throws(() => f.broker.poll(f.body), { code: 'desktop_unavailable' });
});

test('encoded PNG/JPEG size reader stays bounded and refuses malformed segment lengths', () => {
  assert.deepEqual(desktopImageDimensions(pngHeader(), 'image/png'), { width: 2, height: 3 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xc0, 0, 8, 8, 0, 3, 0, 2, 1]);
  assert.deepEqual(desktopImageDimensions(jpeg, 'image/jpeg'), { width: 2, height: 3 });
  for (const input of [Buffer.alloc(0), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]),
    Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 255]), Buffer.from([0xff, 0xd8, 0xff])]) {
    assert.throws(() => desktopImageDimensions(input, 'image/jpeg'), { code: 'desktop_invalid_image' });
  }
});
