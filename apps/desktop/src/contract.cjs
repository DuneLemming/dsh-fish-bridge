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

function validateText(value, allowEmpty = false) {
  requireValue(typeof value === 'string' && (allowEmpty || value.trim().length > 0) && value.length <= 4000 &&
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

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const ATTACHMENT_LIMIT = 25 * 1024 * 1024;

function validateAttachment(data) {
  requireValue(data && ['image', 'file'].includes(data.kind) && typeof data.name === 'string' &&
    data.name.length > 0 && data.name.length <= 512 && !/[\\/\u0000-\u001f]/.test(data.name) &&
    Number.isSafeInteger(data.bytes) && data.bytes >= 0);
  const value = { kind: data.kind, name: data.name, bytes: data.bytes };
  if (data.kind === 'image') {
    requireValue(IMAGE_TYPES.includes(data.mediaType) && Number.isSafeInteger(data.width) && data.width > 0 &&
      Number.isSafeInteger(data.height) && data.height > 0);
    Object.assign(value, { mediaType: data.mediaType, width: data.width, height: data.height });
  }
  return value;
}

function validateCapabilities(data) {
  if (data === undefined) return null;
  requireValue(data && data.conversation === 2);
  const a = data.attachments;
  if (a === null) return { conversation: 2, attachments: null };
  const limits = {};
  for (const key of ['maxCount', 'maxFileBytes', 'maxTotalBytes', 'maxImageBytes', 'maxImages', 'maxImageTotalBytes']) {
    requireValue(Number.isSafeInteger(a?.[key]) && a[key] > 0);
    limits[key] = a[key];
  }
  requireValue(Array.isArray(a.imageMediaTypes) && a.imageMediaTypes.every(type => IMAGE_TYPES.includes(type)));
  return { conversation: 2, attachments: { ...limits, imageMediaTypes: [...a.imageMediaTypes] } };
}

function messageMetadata(data) {
  const value = {};
  if (data.time !== undefined) {
    requireValue(data.time === null || (Number.isSafeInteger(data.time) && data.time >= 0 && data.time <= 8640000000000000));
    value.time = data.time;
  }
  if (data.requestId !== undefined) value.requestId = validateUuid(data.requestId);
  if (data.attachments !== undefined) {
    requireValue(Array.isArray(data.attachments) && data.attachments.length <= 100);
    value.attachments = data.attachments.map(validateAttachment);
  }
  return value;
}

function validateMessage(data) {
  requireValue(data && ['user', 'assistant'].includes(data.role) && typeof data.text === 'string');
  return { id: validateId(data.id), role: data.role, text: data.text, ...messageMetadata(data) };
}

function validateStatus(data) {
  requireValue(data && data.version === 1 && typeof data.busy === 'boolean');
  return { version: 1, sessionId: validateId(data.sessionId), busy: data.busy, cursor: validateCursor(data.cursor),
    appearance: validateAppearance(data.appearance), capabilities: validateCapabilities(data.capabilities) };
}

function validateHistory(data) {
  requireValue(data && Array.isArray(data.messages));
  const ids = new Set();
  const messages = data.messages.map(message => {
    const validated = validateMessage(message);
    const id = validated.id;
    requireValue(!ids.has(id));
    ids.add(id);
    return validated;
  });
  return { sessionId: validateId(data.sessionId), messages };
}

function validateEvents(data, after, conversation = false) {
  requireValue(data && Array.isArray(data.events) && data.events.length <= 100);
  const cursor = validateCursor(data.cursor);
  requireValue(cursor >= after);
  let previous = -1;
  const events = data.events.map(event => {
    requireValue(event && (conversation ? ['assistant', 'user', 'status', 'session'] : ['assistant', 'status', 'session']).includes(event.kind));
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
    if (event.kind === 'assistant' || event.kind === 'user') {
      requireValue(typeof event.text === 'string');
      result.text = event.text;
      Object.assign(result, messageMetadata(event));
    }
    return result;
  });
  return { events, cursor };
}

function validateRequest(data, requestId, accepted, conversation = false) {
  requireValue(data && data.requestId === requestId && REQUEST_STATES.has(data.status));
  const result = { requestId, status: data.status, sessionId: validateId(data.sessionId), reply: null, error: null };
  if (!accepted) {
    requireValue(data.reply === null || typeof data.reply === 'string');
    if (data.status === 'completed') requireValue(typeof data.reply === 'string');
    result.reply = data.reply;
    if (data.error !== null && data.error !== undefined) result.error = 'REQUEST_FAILED';
  }
  if (conversation && data.messages !== undefined) {
    requireValue(Array.isArray(data.messages));
    result.messages = data.messages.map(validateMessage);
    requireValue(result.messages.every(message => message.role === 'assistant'));
  }
  return result;
}

module.exports = { ClientError, requireValue, validateBaseUrl, validateKey, validateConnection, validateTheme, validateFontSize, validateText, validateUuid,
  IMAGE_TYPES, ATTACHMENT_LIMIT, validateAttachment, validateCapabilities, validateMessage, validateAppearance, validateStatus, validateHistory, validateEvents, validateRequest, validateCursor, validateId, ACTIVE_STATES };
