import { randomUUID } from 'node:crypto';
import { failRequest, UUID } from './validation.mjs';

export const DESKTOP_MAX_BYTES = 8 * 1024 * 1024;
export const DESKTOP_LEASE_MS = 10000;
export const DESKTOP_TASK_MS = 25000;
export const DESKTOP_MIN_INTERVAL_MS = 2000;
export const DESKTOP_MAX_DIMENSION = 16384;
export const DESKTOP_MAX_PIXELS = 64_000_000;
export const DESKTOP_MAX_OUTPUT_EDGE = 2560;
export const DESKTOP_POLL_BURST = 32;
export const DESKTOP_POLLS_PER_SECOND = 8;
export const DESKTOP_REVOKED_MS = 60000;
export const DESKTOP_MAX_REVOKED = 256;
export const DESKTOP_CLIENT_ERRORS = Object.freeze([
  'capture_failed', 'capture_unavailable', 'capture_cancelled', 'permission_denied',
  'screen_unavailable', 'topology_changed', 'desktop_disabled',
]);

const SESSION_ID = /^session-[0-9a-f-]{36}$/;
const TOPOLOGY = /^[0-9a-f]{64}$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const UPLOAD_FAILURES = new Set([
  'desktop_invalid_upload', 'desktop_image_too_large', 'desktop_upload_incomplete',
  'desktop_invalid_image', 'desktop_image_dimensions', 'desktop_request_expired',
  'desktop_session_changed', 'desktop_home_unavailable', 'desktop_unavailable',
]);

function error(status, code) {
  const value = new Error(code);
  value.status = status;
  value.code = code;
  return value;
}

function objectKeys(value, required, optional = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function text(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.isWellFormed() && !/[\u0000-\u001f\u007f\ufffd]/u.test(value);
}

function uuid(value) {
  return typeof value === 'string' && UUID.test(value);
}

function session(value) {
  return typeof value === 'string' && SESSION_ID.test(value);
}

function dimensions(width, height) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width >= 1 && height >= 1 && width <= DESKTOP_MAX_DIMENSION &&
    height <= DESKTOP_MAX_DIMENSION && width * height <= DESKTOP_MAX_PIXELS;
}

function validatePoll(body) {
  if (!objectKeys(body, ['version', 'clientId', 'instanceId', 'sessionId', 'enabled', 'topology', 'monitors']) ||
      body.version !== 1 || !uuid(body.clientId) || !uuid(body.instanceId) || !session(body.sessionId) ||
      typeof body.enabled !== 'boolean' || typeof body.topology !== 'string' || !Array.isArray(body.monitors) ||
      body.monitors.length > 16 || (!TOPOLOGY.test(body.topology) && !(body.enabled === false && body.topology === '')) ||
      (body.enabled && body.monitors.length === 0) || (!body.enabled && body.monitors.length !== 0)) {
    failRequest(400, 'desktop_invalid_poll');
  }
  const ids = new Set();
  for (const [index, monitor] of body.monitors.entries()) {
    if (!objectKeys(monitor, ['number', 'id', 'name', 'width', 'height', 'x', 'y', 'scaleFactor', 'primary']) ||
        monitor.number !== index + 1 || !text(monitor.id, 128) || !text(monitor.name, 120) ||
        !dimensions(monitor.width, monitor.height) || !Number.isSafeInteger(monitor.x) ||
        !Number.isSafeInteger(monitor.y) || Math.abs(monitor.x) > 1000000 || Math.abs(monitor.y) > 1000000 ||
        typeof monitor.scaleFactor !== 'number' || !Number.isFinite(monitor.scaleFactor) ||
        monitor.scaleFactor < 0.25 || monitor.scaleFactor > 8 || typeof monitor.primary !== 'boolean' || ids.has(monitor.id)) {
      failRequest(400, 'desktop_invalid_poll');
    }
    ids.add(monitor.id);
  }
}

export function validateDesktopRead(args) {
  if (!objectKeys(args, ['clientId', 'instanceId', 'topology', 'screen'], ['crop']) ||
      !uuid(args.clientId) || !uuid(args.instanceId) || typeof args.topology !== 'string' || !TOPOLOGY.test(args.topology) ||
      !Number.isSafeInteger(args.screen) || args.screen < 1 || args.screen > 16) {
    failRequest(400, 'desktop_invalid_request');
  }
  if (args.crop !== undefined && (!objectKeys(args.crop, ['x', 'y', 'width', 'height']) ||
      !Number.isSafeInteger(args.crop.x) || !Number.isSafeInteger(args.crop.y) || args.crop.x < 0 || args.crop.y < 0 ||
      !dimensions(args.crop.width, args.crop.height))) failRequest(400, 'desktop_invalid_crop');
}

export function validateDesktopList(args) {
  if (!objectKeys(args, [])) failRequest(400, 'desktop_invalid_request');
}

/** Read only the encoded dimensions; the attachment store still performs full image decoding. */
export function desktopImageDimensions(data, mediaType) {
  if (mediaType === 'image/png') {
    if (data.length < 33 || !data.subarray(0, 8).equals(PNG_SIGNATURE) ||
        data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') {
      failRequest(422, 'desktop_invalid_image');
    }
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (mediaType !== 'image/jpeg' || data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) {
    failRequest(422, 'desktop_invalid_image');
  }
  let offset = 2;
  while (offset < data.length) {
    if (data[offset++] !== 0xff) break;
    while (data[offset] === 0xff) offset++;
    const marker = data[offset++];
    if (marker === undefined || marker === 0xda || marker === 0xd9 || marker === 0x00) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > data.length) break;
    const length = data.readUInt16BE(offset);
    if (length < 2 || offset + length > data.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8) break;
      return { width: data.readUInt16BE(offset + 5), height: data.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  failRequest(422, 'desktop_invalid_image');
}

/** One local opt-in lease, one explicit single-frame task. No Agent work is started here. */
export function createDesktopObservation({ requireHome, now = Date.now }) {
  let homeId;
  let lease;
  let task;
  let disposed = false;
  let lastRequestAt = -Infinity;
  let lastObservedAt = -Infinity;
  let pollBudget = DESKTOP_POLL_BURST;
  let pollRefilledAt = now();
  const revoked = new Map();
  let revocationHomeId;
  let overflowUntil = -Infinity;

  function release(current) {
    clearInterval(current.watchdog);
    current.signal?.removeEventListener('abort', current.onAbort);
    if (task === current) task = undefined;
  }

  function cancel(code, status = 409) {
    const current = task;
    if (!current) return;
    current.failure = error(status, code);
    current.controller.abort(current.failure);
    current.reject(current.failure);
    release(current);
  }

  function syncHome(sessionId) {
    if (homeId === sessionId) return;
    homeId = sessionId;
    lease = undefined;
    lastRequestAt = -Infinity;
    // Temporary unavailability is not a new Home: keep tombstones if that same
    // session returns, otherwise a brief read failure would revive a revoked epoch.
    if (sessionId !== undefined && revocationHomeId !== sessionId) {
      revoked.clear();
      overflowUntil = -Infinity;
      revocationHomeId = sessionId;
    }
    cancel('desktop_session_changed');
  }

  function refresh() {
    if (disposed) failRequest(503, 'desktop_unavailable');
    let home;
    try {
      home = requireHome();
      if (!session(home?.sessionId)) throw new Error();
    } catch {
      syncHome(undefined);
      failRequest(503, 'desktop_home_unavailable');
    }
    syncHome(home.sessionId);
    const currentTime = now();
    if (currentTime < lastObservedAt) {
      lease = undefined;
      lastRequestAt = -Infinity;
      cancel('desktop_clock_changed');
    }
    lastObservedAt = currentTime;
    if (lease && currentTime >= lease.expiresAt) {
      lease = undefined;
      cancel('desktop_offline');
    }
    if (task && currentTime >= task.request.expiresAt) cancel('desktop_expired', 410);
    return home;
  }

  function assertSession(sessionId) {
    if (refresh().sessionId !== sessionId) failRequest(409, 'desktop_session_changed');
  }

  function sameOwner(value) {
    return lease?.clientId === value.clientId && lease?.instanceId === value.instanceId;
  }

  function checkTask(current) {
    if (current.failure) throw current.failure;
    assertSession(current.request.sessionId);
    if (current.failure) throw current.failure;
    if (task !== current || !sameOwner(current) || lease.topology !== current.request.topology) {
      failRequest(410, 'desktop_request_expired');
    }
    if (current.signal?.aborted) {
      cancel('desktop_cancelled', 408);
      throw current.failure;
    }
    try {
      const home = current.requireCaller();
      if (home?.sessionId !== current.request.sessionId) throw new Error();
    } catch {
      cancel('desktop_agent_forbidden', 403);
      throw current.failure;
    }
  }

  function revocationKey(value) {
    return `${value.clientId}:${value.instanceId}`;
  }

  function pruneRevocations() {
    const at = now();
    for (const [key, expiresAt] of revoked) if (expiresAt <= at) revoked.delete(key);
  }

  function revokeInstance(value) {
    pruneRevocations();
    const key = revocationKey(value);
    const expiresAt = now() + DESKTOP_REVOKED_MS;
    if (revoked.has(key) || revoked.size < DESKTOP_MAX_REVOKED) {
      revoked.set(key, Math.max(revoked.get(key) ?? -Infinity, expiresAt));
    } else {
      // Never evict a still-live tombstone to remember a new one. One bounded
      // quarantine covers every overflowed epoch; a current other owner keeps
      // its lease, so a competing client's opt-out cannot revoke that owner.
      overflowUntil = Math.max(overflowUntil, expiresAt);
    }
  }

  function consumePoll() {
    const at = now();
    const elapsed = Math.max(0, at - pollRefilledAt);
    pollBudget = Math.min(DESKTOP_POLL_BURST, pollBudget + elapsed * DESKTOP_POLLS_PER_SECOND / 1000);
    pollRefilledAt = at;
    if (pollBudget < 1) failRequest(429, 'desktop_poll_rate_limited');
    pollBudget--;
  }

  function poll(body) {
    validatePoll(body);
    assertSession(body.sessionId);
    if (!body.enabled) {
      revokeInstance(body);
      if (sameOwner(body)) {
        lease = undefined;
        cancel('desktop_disabled');
      }
      return { version: 1, sessionId: homeId, request: null };
    }
    pruneRevocations();
    if (revoked.has(revocationKey(body)) || (!sameOwner(body) && now() < overflowUntil)) {
      failRequest(409, 'desktop_instance_revoked');
    }
    if (lease && !sameOwner(body)) failRequest(409, 'desktop_in_use');
    // Constant memory even if callers churn UUIDs. Opt-out above is never throttled,
    // and a competing process cannot spend the active owner's poll budget.
    consumePoll();
    const monitors = body.monitors.map(monitor => ({
      number: monitor.number, id: monitor.id, name: monitor.name,
      width: monitor.width, height: monitor.height, x: monitor.x, y: monitor.y,
      scaleFactor: monitor.scaleFactor, primary: monitor.primary,
    }));
    const catalog = JSON.stringify(monitors);
    if (lease && lease.topology === body.topology && lease.catalog !== catalog) {
      lease = undefined;
      cancel('desktop_topology_changed');
      failRequest(409, 'desktop_topology_changed');
    }
    if (lease && lease.topology !== body.topology) cancel('desktop_topology_changed');
    lease = {
      clientId: body.clientId, instanceId: body.instanceId, topology: body.topology,
      monitors, catalog, expiresAt: now() + DESKTOP_LEASE_MS,
    };
    if (task) {
      // A same-session Agent replacement invalidates work without polling Agent.status.
      try { checkTask(task); } catch { /* The waiting tool receives the fixed refusal. */ }
    }
    return {
      version: 1, sessionId: homeId,
      request: task && task.phase === 'waiting' ? structuredClone(task.request) : null,
    };
  }

  function list(sessionId) {
    assertSession(sessionId);
    return {
      version: 1, sessionId,
      device: lease ? {
        clientId: lease.clientId, instanceId: lease.instanceId, topology: lease.topology,
        monitors: lease.monitors.map(monitor => ({ ...monitor })),
      } : null,
    };
  }

  function requestFrame(args, { sessionId, signal, requireCaller }) {
    validateDesktopRead(args);
    assertSession(sessionId);
    if (signal?.aborted) failRequest(408, 'desktop_cancelled');
    if (!lease) failRequest(409, 'desktop_offline');
    if (!sameOwner(args)) failRequest(409, 'desktop_device_changed');
    if (lease.topology !== args.topology) failRequest(409, 'desktop_topology_changed');
    if (task) failRequest(429, 'desktop_busy');
    if (now() - lastRequestAt < DESKTOP_MIN_INTERVAL_MS) failRequest(429, 'desktop_rate_limited');
    const monitor = lease.monitors.find(item => item.number === args.screen);
    if (!monitor) failRequest(400, 'desktop_invalid_screen');
    const crop = args.crop ? { ...args.crop } : null;
    if (crop && (crop.x + crop.width > monitor.width || crop.y + crop.height > monitor.height)) {
      failRequest(400, 'desktop_invalid_crop');
    }
    const startedAt = now();
    const request = {
      requestId: randomUUID(), token: randomUUID(), sessionId, topology: lease.topology,
      monitorId: monitor.id, monitorNumber: monitor.number, crop,
      expiresAt: startedAt + DESKTOP_TASK_MS,
    };
    let resolve;
    let reject;
    const frame = new Promise((yes, no) => { resolve = yes; reject = no; });
    // A cancellation before a direct consumer attaches its handler remains handled.
    frame.catch(() => {});
    const current = {
      clientId: lease.clientId, instanceId: lease.instanceId, request, monitor: { ...monitor },
      startedAt, phase: 'waiting', signal, requireCaller, resolve, reject, controller: new AbortController(),
    };
    task = current;
    lastRequestAt = startedAt;
    current.onAbort = () => { if (task === current) cancel('desktop_cancelled', 408); };
    signal?.addEventListener('abort', current.onAbort, { once: true });
    current.watchdog = setInterval(() => {
      try { checkTask(current); }
      catch { if (task === current) cancel('desktop_unavailable', 503); }
    }, 250);
    current.watchdog.unref();
    try { checkTask(current); }
    catch (failure) { release(current); throw failure; }
    return {
      frame,
      assertCurrent: () => checkTask(current),
      finish: () => release(current),
      cancel: () => { if (task === current) cancel('desktop_cancelled', 408); },
    };
  }

  function findTask(body) {
    assertSession(body.sessionId);
    const current = task;
    if (!current || current.request.requestId !== body.requestId) failRequest(410, 'desktop_request_expired');
    if (current.clientId !== body.clientId || current.instanceId !== body.instanceId ||
        current.request.token !== body.token) failRequest(403, 'desktop_request_forbidden');
    checkTask(current);
    return current;
  }

  function result(body) {
    if (!objectKeys(body, ['clientId', 'instanceId', 'sessionId', 'requestId', 'token', 'error']) ||
        !uuid(body.clientId) || !uuid(body.instanceId) || !session(body.sessionId) ||
        !uuid(body.requestId) || !uuid(body.token) || !DESKTOP_CLIENT_ERRORS.includes(body.error)) {
      failRequest(400, 'desktop_invalid_result');
    }
    const current = findTask(body);
    if (current.phase !== 'waiting' && current.phase !== 'uploading') failRequest(409, 'desktop_result_received');
    cancel(body.error === 'desktop_disabled' ? 'desktop_disabled' : `desktop_${body.error}`);
    return { version: 1, requestId: body.requestId, accepted: true };
  }

  async function upload(requestId, headers, data, signal) {
    const body = {
      requestId, clientId: headers['x-fish-client-id'], instanceId: headers['x-fish-instance-id'],
      sessionId: headers['x-fish-session-id'], token: headers['x-fish-request-token'],
    };
    if (!uuid(requestId) || !uuid(body.clientId) || !uuid(body.instanceId) || !session(body.sessionId) || !uuid(body.token)) {
      failRequest(400, 'desktop_invalid_upload');
    }
    const current = findTask(body);
    if (headers['x-fish-topology'] !== current.request.topology) failRequest(409, 'desktop_topology_changed');
    if (current.phase !== 'waiting') failRequest(409, 'desktop_result_received');
    const mediaType = headers['content-type'];
    if (!['image/png', 'image/jpeg'].includes(mediaType)) failRequest(415, 'desktop_image_required');
    if (headers['content-encoding'] !== undefined) failRequest(415, 'desktop_encoding_forbidden');
    const captured = headers['x-fish-captured-at'];
    if (typeof captured !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(captured) || !Number.isSafeInteger(Number(captured))) {
      failRequest(400, 'desktop_invalid_capture_time');
    }
    const declared = headers['content-length'];
    if (declared !== undefined && (typeof declared !== 'string' || !/^(0|[1-9][0-9]*)$/.test(declared) ||
        !Number.isSafeInteger(Number(declared)))) failRequest(400, 'desktop_invalid_length');
    const expected = declared === undefined ? undefined : Number(declared);
    if (expected > DESKTOP_MAX_BYTES) failRequest(413, 'desktop_image_too_large');
    current.phase = 'uploading';
    const combined = AbortSignal.any([current.controller.signal, ...(signal ? [signal] : [])]);
    let length = 0;
    const parts = [];
    try {
      for await (const part of abortableChunks(data, combined)) {
        checkTask(current);
        if (!(part instanceof Uint8Array)) failRequest(400, 'desktop_invalid_upload');
        length += part.byteLength;
        if (length > DESKTOP_MAX_BYTES) failRequest(413, 'desktop_image_too_large');
        if (expected !== undefined && length > expected) failRequest(400, 'desktop_upload_incomplete');
        parts.push(Buffer.from(part));
      }
      combined.throwIfAborted();
      checkTask(current);
      if (length === 0 || (expected !== undefined && expected !== length)) failRequest(400, 'desktop_upload_incomplete');
      const bytes = Buffer.concat(parts, length);
      const size = desktopImageDimensions(bytes, mediaType);
      const intended = current.request.crop ?? current.monitor;
      // Match fish-capture's integer downscale exactly. The source size comes from our request,
      // never from untrusted upload metadata; small crops are not upscaled.
      const edge = Math.max(intended.width, intended.height);
      const outputEdge = Math.min(edge, DESKTOP_MAX_OUTPUT_EDGE);
      const expectedWidth = Math.max(1, Math.floor(intended.width * outputEdge / edge));
      const expectedHeight = Math.max(1, Math.floor(intended.height * outputEdge / edge));
      if (!dimensions(size.width, size.height) || size.width !== expectedWidth || size.height !== expectedHeight) {
        failRequest(422, 'desktop_image_dimensions');
      }
      checkTask(current);
      current.phase = 'received';
      current.resolve({
        data: bytes, mediaType, clientId: current.clientId, instanceId: current.instanceId,
        request: structuredClone(current.request), monitor: { ...current.monitor },
        encodedDimensions: { ...size },
        // Client wall-clock metadata is NOT compared to server time or treated as freshness proof.
        capturedAt: Number(captured), receivedAt: now(), requestedAt: current.startedAt,
      });
      return { version: 1, requestId, accepted: true };
    } catch (failure) {
      const code = current.failure?.code ?? (combined.aborted ? 'desktop_cancelled' :
        (UPLOAD_FAILURES.has(failure?.code) ? failure.code : 'desktop_upload_failed'));
      const status = current.failure?.status ?? (combined.aborted ? 408 : failure.status ?? 503);
      if (task === current) cancel(code, status);
      throw error(status, code);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    lease = undefined;
    revoked.clear();
    overflowUntil = -Infinity;
    cancel('desktop_unavailable', 503);
  }

  return { poll, list, requestFrame, upload, result, syncHome, dispose };
}

/** Cancel promptly even when the peer stops producing chunks; never wait for iterator cleanup. */
async function* abortableChunks(source, signal) {
  const iterator = source[Symbol.asyncIterator]?.() ?? source[Symbol.iterator]?.();
  if (!iterator) failRequest(400, 'desktop_invalid_upload');
  let onAbort;
  const cancelled = new Promise((resolve, reject) => {
    onAbort = () => reject(error(408, 'desktop_cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  cancelled.catch(() => {});
  try {
    signal.throwIfAborted();
    while (true) {
      const part = await Promise.race([iterator.next(), cancelled]);
      signal.throwIfAborted();
      if (part.done) break;
      yield part.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    try { Promise.resolve(iterator.return?.()).catch(() => {}); } catch { /* No peer details escape. */ }
  }
}
