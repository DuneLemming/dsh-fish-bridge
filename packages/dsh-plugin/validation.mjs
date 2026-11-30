import { createHash, timingSafeEqual } from 'node:crypto';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ACTIVE = new Set(['submitting', 'accepted', 'running']);

export function failRequest(status, code) {
  const error = new Error(code);
  error.status = status;
  error.code = code;
  throw error;
}

export function hashText(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function validateKey(key) {
  if (typeof key !== 'string' || !/^fish_[A-Za-z0-9_-]{43}$/.test(key)) {
    throw new Error('API Key 格式无效；请恢复完整凭据文件，不要重建已有运行态');
  }
  return key;
}

export function authenticateRequest(request, key) {
  const supplied = request.headers.authorization;
  const expected = `Bearer ${key}`;
  if (typeof supplied !== 'string' || !/^Bearer fish_[A-Za-z0-9_-]{43}$/.test(supplied) || supplied.length !== expected.length ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) failRequest(401, 'unauthorized');
  if (request.headers.origin !== undefined) failRequest(403, 'browser_origin_forbidden');
}

export function validateMessage(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).sort().join(',') !== 'requestId,text' ||
      typeof body.requestId !== 'string' || !UUID.test(body.requestId) ||
      typeof body.text !== 'string' || !body.text.trim() || body.text.length > 4000 ||
      !body.text.isWellFormed() || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/u.test(body.text)) {
    failRequest(400, 'invalid_message');
  }
  return body;
}

export function validateConversationMessage(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).sort().join(',') !== 'attachments,requestId,sessionId,text' ||
      typeof body.requestId !== 'string' || !UUID.test(body.requestId) ||
      typeof body.sessionId !== 'string' || !/^session-[0-9a-f-]{36}$/.test(body.sessionId) ||
      typeof body.text !== 'string' || body.text.length > 4000 || !body.text.isWellFormed() ||
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/u.test(body.text) ||
      !Array.isArray(body.attachments) || body.attachments.length > 5 ||
      body.attachments.some(id => typeof id !== 'string' || !UUID.test(id)) ||
      new Set(body.attachments).size !== body.attachments.length ||
      (!body.text.trim() && !body.attachments.length)) failRequest(400, 'invalid_message');
  return body;
}

export function hashConversation(body) {
  return hashText(JSON.stringify([body.sessionId, body.text, body.attachments]));
}

export function extractText(message) {
  return (Array.isArray(message?.content) ? message.content : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('');
}

export async function readBody(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] || '')) {
    failRequest(415, 'json_required');
  }
  if (request.headers['content-encoding'] !== undefined) failRequest(415, 'encoding_forbidden');
  const parts = [];
  let length = 0;
  for await (const part of request) {
    length += part.length;
    if (length > 24576) failRequest(413, 'body_too_large');
    parts.push(part);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  } catch {
    failRequest(400, 'invalid_json');
  }
}
