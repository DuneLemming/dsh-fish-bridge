const { ClientError, validateBaseUrl, validateKey, validateText, validateUuid, validateCursor,
  validateStatus, validateHistory, validateEvents, validateRequest, validateId, validateAttachment, requireValue, ATTACHMENT_LIMIT } = require('./contract.cjs');

const RESPONSE_LIMIT = 32 * 1024 * 1024;

async function readJson(response) {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    throw new ClientError('INVALID_RESPONSE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > RESPONSE_LIMIT) throw new ClientError('RESPONSE_TOO_LARGE');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel();
  }
}

class FishApi {
  constructor(baseUrl, key, fetchRequest) {
    this.baseUrl = validateBaseUrl(baseUrl);
    this.key = validateKey(key);
    this.fetchRequest = fetchRequest;
    this.conversation = false;
  }

  async fetchJson(path, method, body, expectedStatus) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await this.fetchRequest(new URL(path, this.baseUrl).href, {
        method,
        headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store'
      });
      if (response.status !== expectedStatus) {
        await response.body?.cancel();
        const code = response.status === 401 || response.status === 403 ? 'AUTH_REJECTED' :
          response.status === 409 ? 'CONFLICT' : response.status === 404 ? 'NOT_FOUND' :
          response.status === 413 ? 'ATTACHMENT_TOO_LARGE' : response.status === 422 ? 'ATTACHMENT_INVALID' : 'HTTP_ERROR';
        throw new ClientError(code, response.status);
      }
      return await readJson(response);
    } catch (error) {
      if (error instanceof ClientError) throw error;
      throw new ClientError(controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus() {
    const status = validateStatus(await this.fetchJson('status', 'GET', undefined, 200));
    this.conversation = status.capabilities?.conversation === 2;
    return status;
  }

  async getHistory() {
    return validateHistory(await this.fetchJson(this.conversation ? 'conversation/history' : 'history', 'GET', undefined, 200));
  }

  async getEvents(after) {
    validateCursor(after);
    return validateEvents(await this.fetchJson(`${this.conversation ? 'conversation/' : ''}events?after=${after}&limit=100`, 'GET', undefined, 200), after, this.conversation);
  }

  async postMessage(requestId, text, attachments = [], sessionId) {
    validateUuid(requestId);
    validateText(text, attachments.length > 0);
    requireValue(Array.isArray(attachments) && attachments.length <= 5, 'ATTACHMENT_LIMIT');
    attachments.forEach(validateUuid);
    if (this.conversation) {
      validateId(sessionId);
      return validateRequest(await this.fetchJson('conversation/messages', 'POST', { requestId, text, sessionId, attachments }, 202), requestId, true, true);
    }
    requireValue(attachments.length === 0, 'ATTACHMENTS_UNSUPPORTED');
    return validateRequest(await this.fetchJson('messages', 'POST', { requestId, text }, 202), requestId, true);
  }

  async getRequest(requestId) {
    validateUuid(requestId);
    return validateRequest(await this.fetchJson(`${this.conversation ? 'conversation/' : ''}messages/${requestId}`, 'GET', undefined, 200), requestId, false, this.conversation);
  }

  async transfer(path, options, consume, outerSignal, timeoutMs = 120000) {
    const controller = new AbortController();
    const signal = outerSignal ? AbortSignal.any([outerSignal, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchRequest(new URL(path, this.baseUrl).href, {
        ...options, signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: { ...options.headers, Authorization: `Bearer ${this.key}` }
      });
      if (!response.ok) {
        await response.body?.cancel();
        const code = [401, 403].includes(response.status) ? 'AUTH_REJECTED' : response.status === 409 ? 'SESSION_CHANGED' :
          response.status === 413 ? 'ATTACHMENT_TOO_LARGE' : response.status === 404 ? 'NOT_FOUND' : 'ATTACHMENT_INVALID';
        throw new ClientError(code, response.status);
      }
      return await consume(response);
    } catch (error) {
      if (error instanceof ClientError) throw error;
      throw new ClientError(signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
    } finally { clearTimeout(timer); }
  }

  async uploadAttachment(item, sessionId, signal) {
    requireValue(this.conversation, 'ATTACHMENTS_UNSUPPORTED');
    validateUuid(item.uploadId); validateId(sessionId);
    requireValue(Buffer.isBuffer(item.data) && item.data.length <= ATTACHMENT_LIMIT, 'ATTACHMENT_TOO_LARGE');
    return this.transfer(`attachments/${item.uploadId}`, { method: 'POST', body: item.data,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Fish-Filename': encodeURIComponent(item.name),
        'X-Fish-Kind': item.kind, 'X-Fish-Session-ID': sessionId,
        ...(item.kind === 'image' ? { 'X-Fish-Media-Type': item.mediaType } : {}) }
    }, async response => {
      const result = await readJson(response);
      requireValue(result.uploadId === item.uploadId && result.sessionId === sessionId);
      return { uploadId: item.uploadId, sessionId, attachment: validateAttachment(result.attachment) };
    }, signal);
  }

  async discardAttachment(uploadId, sessionId) {
    validateUuid(uploadId); validateId(sessionId);
    return this.transfer(`attachments/${uploadId}`, { method: 'DELETE', headers: { 'X-Fish-Session-ID': sessionId } },
      readJson, undefined, 10000);
  }

  async readAttachment(messageId, index, expected, signal) {
    requireValue(this.conversation, 'ATTACHMENTS_UNSUPPORTED');
    validateId(messageId);
    requireValue(Number.isSafeInteger(index) && index >= 0 && index < 100, 'ATTACHMENT_INVALID');
    requireValue(expected.bytes <= ATTACHMENT_LIMIT, 'ATTACHMENT_TOO_LARGE');
    return this.transfer(`conversation/messages/${encodeURIComponent(messageId)}/attachments/${index}`, { method: 'GET' }, async response => {
      const mediaType = response.headers.get('content-type')?.split(';')[0].trim();
      if (expected.kind === 'image') requireValue(mediaType === expected.mediaType, 'ATTACHMENT_INVALID');
      const reader = response.body.getReader(); const chunks = []; let bytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          bytes += value.byteLength;
          requireValue(bytes <= ATTACHMENT_LIMIT && bytes <= expected.bytes, 'ATTACHMENT_TOO_LARGE');
          chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel(); }
      requireValue(bytes === expected.bytes, 'ATTACHMENT_INVALID');
      return { data: Buffer.concat(chunks), mediaType };
    }, signal);
  }

}

module.exports = { FishApi, readJson };
