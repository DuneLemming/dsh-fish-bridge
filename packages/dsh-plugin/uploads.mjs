import { createHash } from 'node:crypto';
import { failRequest, UUID } from './validation.mjs';
import { displayName, messageAttachments, visibleMessage } from './conversation.mjs';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TTL = 30 * 60 * 1000;
const SESSION_ID = /^session-[0-9a-f-]{36}$/;

export function createUploads(ctx, adapter, requireHome) {
  const staged = new Map();
  // Recent invalidations block replay without imposing a lifetime limit on new uploads.
  const tombstones = new Map();
  const pending = new Map();
  const controllers = new Set();
  let reservedBytes = 0;
  let disposed = false;

  function capabilities() {
    const limits = ctx.attachments?.imageLimits;
    if (!ctx.fileUploads?.uploadStream || !ctx.fileUploads?.uploadImageStream || !ctx.fileUploads?.resolve || !limits) return null;
    return { maxCount: 5, maxFileBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_FILE_BYTES,
      imageMediaTypes: [...limits.mediaTypes], maxImageBytes: limits.maxImageBytes,
      maxImages: limits.maxImagesPerMessage, maxImageTotalBytes: limits.maxMessageImageBytes };
  }

  function requireAvailable() {
    const limits = capabilities();
    if (disposed || !limits) failRequest(503, 'attachments_unavailable');
    return limits;
  }

  function assertHome(sessionId) {
    if (requireHome().sessionId !== sessionId) failRequest(409, 'session_rotated');
  }

  function rememberExpired(id, sessionId) {
    staged.delete(id);
    tombstones.delete(id);
    tombstones.set(id, { sessionId });
    if (tombstones.size > 1000) tombstones.delete(tombstones.keys().next().value);
  }

  function recentExpiration(id) {
    const item = tombstones.get(id);
    if (item) {
      tombstones.delete(id);
      tombstones.set(id, item);
    }
    return item;
  }

  function prune(sessionId) {
    for (const [id, item] of staged) {
      if (item.expiresAt <= Date.now() || item.sessionId !== sessionId || ctx.agents.get(sessionId) !== item.agent ||
          !ctx.fileUploads.resolve(item.agent, item.receiptId)) rememberExpired(id, item.sessionId);
    }
  }

  function metadata(uploadId, headers) {
    if (!UUID.test(uploadId)) failRequest(400, 'invalid_upload_id');
    if (headers['content-type'] !== 'application/octet-stream') failRequest(415, 'binary_required');
    if (headers['content-encoding'] !== undefined) failRequest(415, 'encoding_forbidden');
    const sessionId = headers['x-fish-session-id'];
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) failRequest(400, 'invalid_session_id');
    const encoded = headers['x-fish-filename'];
    let name;
    try {
      if (typeof encoded !== 'string' || !encoded || encoded.length > 2048 || !/^[\x21-\x7e]+$/.test(encoded)) throw new Error();
      name = decodeURIComponent(encoded);
      if (!name || name.length > 255 || name !== displayName(name) || /[\\/]/.test(name)) throw new Error();
    } catch { failRequest(400, 'invalid_filename'); }
    const kind = headers['x-fish-kind'];
    const mediaType = headers['x-fish-media-type'];
    const limits = requireAvailable();
    if (!['image', 'file'].includes(kind) || (kind === 'file' && mediaType !== undefined &&
        (typeof mediaType !== 'string' || mediaType.length > 128 || !/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(mediaType)))) failRequest(400, 'invalid_attachment_kind');
    if (kind === 'image' && !limits.imageMediaTypes.includes(mediaType)) failRequest(415, 'unsupported_image_type');
    const limit = kind === 'image' ? Math.min(MAX_FILE_BYTES, limits.maxImageBytes, limits.maxImageTotalBytes) : MAX_FILE_BYTES;
    const declared = headers['content-length'];
    if (declared !== undefined && (typeof declared !== 'string' || !/^(0|[1-9][0-9]*)$/.test(declared) || !Number.isSafeInteger(Number(declared)))) failRequest(400, 'invalid_content_length');
    const expectedBytes = declared === undefined ? undefined : Number(declared);
    if (expectedBytes !== undefined && expectedBytes > limit) failRequest(413, 'attachment_too_large');
    adapter.validateText(name);
    return { sessionId, name, kind, mediaType, limit, expectedBytes };
  }

  async function upload(uploadId, headers, data, signal) {
    const meta = metadata(uploadId, headers);
    assertHome(meta.sessionId);
    prune(meta.sessionId);
    if (pending.has(uploadId) || pending.size >= 2) failRequest(429, 'upload_busy');
    const existing = staged.get(uploadId);
    if (recentExpiration(uploadId)) failRequest(410, 'attachment_expired');
    if (existing && (existing.name !== meta.name || existing.kind !== meta.kind || existing.mediaType !== meta.mediaType)) failRequest(409, 'upload_id_conflict');
    // Unknown admission retains its reservation until Host consumes/revokes the receipt.
    const unbound = [...staged.values()];
    const reserve = existing ? 0 : (meta.expectedBytes ?? meta.limit);
    if (!existing && (unbound.length + pending.size >= 5 || unbound.reduce((sum, item) => sum + item.bytes, 0) + reservedBytes + reserve > MAX_FILE_BYTES)) {
      failRequest(413, 'attachment_batch_too_large');
    }
    const controller = new AbortController();
    pending.set(uploadId, { controller, sessionId: meta.sessionId });
    reservedBytes += reserve;
    controllers.add(controller);
    const combined = AbortSignal.any([controller.signal, AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
    let bytes = 0;
    let completed = false;
    let localError;
    const hash = createHash('sha256');
    async function* bounded() {
      try {
        for await (const chunk of abortableChunks(data, combined)) {
          combined.throwIfAborted();
          if (!(chunk instanceof Uint8Array)) failRequest(400, 'invalid_upload_body');
          bytes += chunk.byteLength;
          if (bytes > meta.limit) failRequest(413, 'attachment_too_large');
          if (meta.expectedBytes !== undefined && bytes > meta.expectedBytes) failRequest(400, 'upload_incomplete');
          hash.update(chunk);
          yield chunk;
        }
        combined.throwIfAborted();
        if (meta.expectedBytes !== undefined && bytes !== meta.expectedBytes) failRequest(400, 'upload_incomplete');
        completed = true;
      } catch (error) { localError = error; throw error; }
    }
    try {
      combined.throwIfAborted();
      const agent = await adapter.prepareUploadSession(meta.sessionId);
      combined.throwIfAborted();
      assertHome(meta.sessionId);
      const session = agent.session;
      if (existing) {
        for await (const unused of bounded()) { /* Hash retries without writing a second native upload. */ }
        if (existing.agent !== agent || existing.session !== session || !ctx.fileUploads.resolve(agent, existing.receiptId)) failRequest(410, 'attachment_expired');
        if (existing.digest !== hash.digest('hex') || existing.bytes !== bytes) failRequest(409, 'upload_id_conflict');
        assertHome(meta.sessionId);
        return describe(uploadId, existing);
      }
      const input = { sessionId: meta.sessionId, name: meta.name, data: bounded(), signal: combined };
      const result = meta.kind === 'image'
        ? await ctx.fileUploads.uploadImageStream({ ...input, mediaType: meta.mediaType })
        : await ctx.fileUploads.uploadStream(input);
      combined.throwIfAborted();
      if (!completed) failRequest(503, 'upload_incomplete');
      assertHome(meta.sessionId);
      if (ctx.agents.get(meta.sessionId) !== agent || agent.session !== session) failRequest(410, 'attachment_expired');
      const ref = result[meta.kind];
      const attachment = messageAttachments({ content: [{ type: meta.kind, attachment: ref }] })[0]?.descriptor;
      if (!attachment || typeof result.receiptId !== 'string' || !ctx.fileUploads.resolve(agent, result.receiptId)) failRequest(503, 'upload_unavailable');
      const item = { ...meta, agent, session, receiptId: result.receiptId, bytes, digest: hash.digest('hex'), attachment, expiresAt: Date.now() + TTL };
      staged.set(uploadId, item);
      return describe(uploadId, item);
    } catch (error) {
      if (localError?.status) throw localError;
      if (combined.aborted) failRequest(408, 'upload_cancelled');
      if (error.status) throw error;
      if (knownAttachmentRejection(error)) failRequest(422, 'attachment_rejected');
      failRequest(503, 'upload_unavailable');
    } finally {
      pending.delete(uploadId);
      reservedBytes -= reserve;
      controllers.delete(controller);
    }
  }

  function discard(uploadId, headers) {
    requireAvailable();
    if (!UUID.test(uploadId)) failRequest(400, 'invalid_upload_id');
    const sessionId = headers['x-fish-session-id'];
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) failRequest(400, 'invalid_session_id');
    assertHome(sessionId);
    const item = staged.get(uploadId);
    const expired = recentExpiration(uploadId);
    const running = pending.get(uploadId);
    if ((item && item.sessionId !== sessionId) || (expired && expired.sessionId !== sessionId) ||
        (running && running.sessionId !== sessionId)) failRequest(409, 'session_rotated');
    if (item?.requestId) failRequest(409, 'attachment_bound');
    if (running) {
      running.controller.abort();
      rememberExpired(uploadId, sessionId);
      return { removed: true };
    }
    if (!item) return { removed: false };
    rememberExpired(uploadId, sessionId);
    return { removed: true };
  }

  function describe(uploadId, item) {
    return { uploadId, sessionId: item.sessionId, attachment: item.attachment };
  }

  function resolve(body, agent) {
    if (!body.attachments.length) return [];
    const limits = requireAvailable();
    prune(body.sessionId);
    const items = body.attachments.map(id => {
      const item = staged.get(id);
      if (!item || item.sessionId !== body.sessionId || item.agent !== agent || item.session !== agent.session ||
          (item.requestId && item.requestId !== body.requestId) || !ctx.fileUploads.resolve(agent, item.receiptId)) failRequest(410, 'attachment_expired');
      adapter.validateText(item.name);
      return item;
    });
    const images = items.filter(item => item.kind === 'image');
    adapter.validateText([body.text, ...items.map(item => item.name)].join('\n'));
    if (items.reduce((sum, item) => sum + item.bytes, 0) > MAX_FILE_BYTES || images.length > limits.maxImages ||
        images.some(item => item.bytes > limits.maxImageBytes) ||
        images.reduce((sum, item) => sum + item.bytes, 0) > limits.maxImageTotalBytes) failRequest(413, 'attachment_batch_too_large');
    return items;
  }

  function bind(items, requestId) {
    for (const item of items) item.requestId = requestId;
  }

  async function read(messageId, index, signal) {
    requireAvailable();
    const home = requireHome();
    const snapshot = await adapter.readSession(home.sessionId);
    assertHome(home.sessionId);
    let message;
    for (const event of snapshot.events) {
      const visible = visibleMessage(event, adapter);
      if (visible?.id === messageId) message = visible;
    }
    const item = message && messageAttachments(message)[index];
    if (!item) failRequest(404, 'attachment_not_found');
    if (item.ref.bytes > MAX_FILE_BYTES) failRequest(413, 'attachment_too_large');
    const combined = AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
    const chunks = [];
    let bytes = 0;
    try {
      const stream = item.descriptor.kind === 'image'
        ? [(await ctx.attachments.readImage(item.ref, combined)).data]
        : ctx.attachments.readFileStream(item.ref, combined);
      for await (const chunk of abortableChunks(stream, combined)) {
        combined.throwIfAborted();
        bytes += chunk.byteLength;
        if (bytes > MAX_FILE_BYTES) failRequest(413, 'attachment_too_large');
        chunks.push(Buffer.from(chunk));
      }
      if (bytes !== item.ref.bytes) failRequest(503, 'attachment_unavailable');
      combined.throwIfAborted();
      assertHome(home.sessionId);
      return { data: Buffer.concat(chunks, bytes), attachment: item.descriptor };
    } catch (error) {
      if (error.status) throw error;
      if (combined.aborted) failRequest(408, 'attachment_cancelled');
      failRequest(503, 'attachment_unavailable');
    }
  }

  return { capabilities, upload, discard, resolve, bind, read, get pending() { return pending.size; },
    dispose() { disposed = true; for (const controller of controllers) controller.abort(); staged.clear(); tombstones.clear(); } };
}

async function* abortableChunks(data, signal) {
  const iterator = (data[Symbol.asyncIterator] ?? data[Symbol.iterator]).call(data);
  let onAbort;
  const aborted = new Promise((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  let done = false;
  try {
    signal.throwIfAborted();
    while (true) {
      const next = await Promise.race([iterator.next(), aborted]);
      if (next.done) { done = true; break; }
      yield next.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    // A stuck source must not keep the HTTP/concurrency slot after cancellation.
    if (!done) Promise.resolve(iterator.return?.()).catch(() => {});
  }
}

export function knownAttachmentRejection(error) {
  return error?.isDSHRemoteError === true && ['session/attachment-invalid', 'subagent/attachment-invalid'].includes(error.code);
}
