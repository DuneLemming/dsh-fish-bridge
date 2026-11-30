const { ClientError, validateBaseUrl, validateKey, validateText, validateUuid, validateCursor,
  validateStatus, validateHistory, validateEvents, validateRequest } = require('./contract.cjs');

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
          response.status === 409 ? 'CONFLICT' : response.status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR';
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
    return validateStatus(await this.fetchJson('status', 'GET', undefined, 200));
  }

  async getHistory() {
    return validateHistory(await this.fetchJson('history', 'GET', undefined, 200));
  }

  async getEvents(after) {
    validateCursor(after);
    return validateEvents(await this.fetchJson(`events?after=${after}&limit=100`, 'GET', undefined, 200), after);
  }

  async postMessage(requestId, text) {
    validateUuid(requestId);
    validateText(text);
    return validateRequest(await this.fetchJson('messages', 'POST', { requestId, text }, 202), requestId, true);
  }

  async getRequest(requestId) {
    validateUuid(requestId);
    return validateRequest(await this.fetchJson(`messages/${requestId}`, 'GET', undefined, 200), requestId, false);
  }
}

module.exports = { FishApi, readJson };
