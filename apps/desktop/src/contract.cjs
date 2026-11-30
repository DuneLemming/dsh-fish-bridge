const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_STATES = new Set(['submitting', 'accepted', 'running', 'completed', 'failed', 'uncertain']);
const ACTIVE_STATES = new Set(['submitting', 'accepted', 'running', 'uncertain']);

class ClientError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function requireValue(condition, code = 'INVALID_RESPONSE') {
  if (!condition) throw new ClientError(code);
}

function validateBaseUrl(value) {
  requireValue(typeof value === 'string' && value.length <= 2048 && value === value.trim(), 'INVALID_URL');
  requireValue(/^https:\/\/[^/?#]+\//i.test(value) && !value.split('/')[2].includes('@'), 'INVALID_URL');
  let url;
  try { url = new URL(value); } catch { throw new ClientError('INVALID_URL'); }
  requireValue(url.protocol === 'https:' && url.hostname && !url.username && !url.password &&
    !url.search && !url.hash && !value.includes('?') && !value.includes('#') &&
    !value.includes('\\') && !/[\s\u0000-\u001f]/.test(value) && url.pathname.endsWith('/'), 'INVALID_URL');
  return url.href;
}

function validateKey(value) {
  requireValue(typeof value === 'string' && /^[A-Za-z0-9._~+\/-]+=*$/.test(value) &&
    value.length >= 16 && value.length <= 4096, 'INVALID_KEY');
  return value;
}

function validateConnection(value) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === 'baseUrl,key', 'INVALID_CONFIG');
  return { baseUrl: validateBaseUrl(value.baseUrl), key: validateKey(value.key) };
}

function validateTheme(value) {
  requireValue(value === 'light' || value === 'dark', 'INVALID_THEME');
  return value;
}

function validateFontSize(value) {
  requireValue(value === 'small' || value === 'medium' || value === 'large', 'INVALID_FONT_SIZE');
  return value;
}

function validateText(value) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.length <= 4000 &&
    !value.includes('\u0000'), 'INVALID_TEXT');
  return value;
}

function validateUuid(value) {
  requireValue(typeof value === 'string' && UUID.test(value), 'INVALID_REQUEST_ID');
  return value;
}

function validateId(value) {
  requireValue(typeof value === 'string' && value.length > 0 && value.length <= 512);
  return value;
}

function validateCursor(value) {
  requireValue(Number.isSafeInteger(value) && value >= 0);
  return value;
}

function validateAppearance(data) {
  // Older bridges omit this additive field. A present but invalid declaration
  // is rejected instead of letting a server supply arbitrary paths or URLs.
  if (data === undefined) return null;
  requireValue(data && typeof data === 'object' && !Array.isArray(data) &&
    Object.keys(data).sort().join(',') === 'expiresAt,pose,revision,serverTime,updatedAt,version');
  requireValue(data.version === 1 && ['auto', 'idle', 'coding', 'thinking'].includes(data.pose));
  requireValue(Number.isSafeInteger(data.revision) && data.revision >= 0 &&
    Number.isSafeInteger(data.serverTime) && data.serverTime >= 0);
  requireValue(data.updatedAt === null || (Number.isSafeInteger(data.updatedAt) && data.updatedAt >= 0));
  if (data.pose === 'auto') requireValue(data.expiresAt === null);
  else requireValue(data.updatedAt !== null && Number.isSafeInteger(data.expiresAt) &&
    data.expiresAt > data.updatedAt && data.expiresAt - data.updatedAt <= 1800000 &&
    data.expiresAt - data.serverTime <= 1800000);
  return { version: 1, pose: data.pose, revision: data.revision, updatedAt: data.updatedAt,
    expiresAt: data.expiresAt, serverTime: data.serverTime };
}

function validateStatus(data) {
  requireValue(data && data.version === 1 && typeof data.busy === 'boolean');
  return { version: 1, sessionId: validateId(data.sessionId), busy: data.busy, cursor: validateCursor(data.cursor),
    appearance: validateAppearance(data.appearance) };
}

function validateHistory(data) {
  requireValue(data && Array.isArray(data.messages));
  const ids = new Set();
  const messages = data.messages.map(message => {
    requireValue(message && ['user', 'assistant'].includes(message.role) && typeof message.text === 'string');
    const id = validateId(message.id);
    requireValue(!ids.has(id));
    ids.add(id);
    return { id, role: message.role, text: message.text };
  });
  return { sessionId: validateId(data.sessionId), messages };
}

function validateEvents(data, after) {
  requireValue(data && Array.isArray(data.events) && data.events.length <= 100);
  const cursor = validateCursor(data.cursor);
  requireValue(cursor >= after);
  let previous = -1;
  const events = data.events.map(event => {
    requireValue(event && ['assistant', 'status', 'session'].includes(event.kind));
    const id = validateCursor(event.id);
    requireValue(id > previous && id <= cursor);
    previous = id;
    const result = { id, kind: event.kind, sessionId: validateId(event.sessionId) };
    if (event.requestId !== undefined) result.requestId = validateUuid(event.requestId);
    if (event.messageId !== undefined) result.messageId = validateId(event.messageId);
    if (event.status !== undefined) {
      requireValue(REQUEST_STATES.has(event.status) || event.status === 'idle');
      result.status = event.status;
    }
    if (event.kind === 'assistant') {
      requireValue(typeof event.text === 'string');
      result.text = event.text;
    }
    return result;
  });
  return { events, cursor };
}

function validateRequest(data, requestId, accepted) {
  requireValue(data && data.requestId === requestId && REQUEST_STATES.has(data.status));
  const result = { requestId, status: data.status, sessionId: validateId(data.sessionId), reply: null, error: null };
  if (!accepted) {
    requireValue(data.reply === null || typeof data.reply === 'string');
    if (data.status === 'completed') requireValue(typeof data.reply === 'string');
    result.reply = data.reply;
    if (data.error !== null && data.error !== undefined) result.error = 'REQUEST_FAILED';
  }
  return result;
}

module.exports = { ClientError, requireValue, validateBaseUrl, validateKey, validateConnection, validateTheme, validateFontSize, validateText, validateUuid,
  validateAppearance, validateStatus, validateHistory, validateEvents, validateRequest, validateCursor, validateId, ACTIVE_STATES };
