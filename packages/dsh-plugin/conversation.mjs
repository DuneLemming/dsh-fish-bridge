import { extractText } from './validation.mjs';

export function displayName(name, fallback = 'attachment') {
  if (typeof name !== 'string') return fallback;
  const clean = name.split(/[\\/]/u).at(-1).replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').slice(0, 255);
  return clean && clean !== '.' && clean !== '..' && clean.isWellFormed() ? clean : fallback;
}

// Only durable native attachment blocks may be exposed. References never leave the bridge.
export function messageAttachments(message) {
  return (Array.isArray(message?.content) ? message.content : []).flatMap(block => {
    const ref = block?.attachment;
    if (!['image', 'file'].includes(block?.type) || !ref || typeof ref.attachmentId !== 'string' ||
        !Number.isSafeInteger(ref.bytes) || ref.bytes < 0) return [];
    const descriptor = { kind: block.type, name: displayName(ref.name, block.type === 'image' ? 'image' : 'attachment'), bytes: ref.bytes };
    if (block.type === 'image') {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(ref.mediaType) ||
          !Number.isSafeInteger(ref.width) || ref.width < 1 || !Number.isSafeInteger(ref.height) || ref.height < 1) return [];
      Object.assign(descriptor, { mediaType: ref.mediaType, width: ref.width, height: ref.height });
    }
    return [{ descriptor, ref }];
  });
}

export function publicMessage(sessionId, event, store) {
  const role = event.type === 'user/message' ? 'user' : 'assistant';
  const message = role === 'user' ? event.data : event.data.message;
  if (typeof message?.id !== 'string' || !message.id) return null;
  const text = extractText(message);
  const attachments = messageAttachments(message).map(item => item.descriptor);
  if (!text && !attachments.length) return null;
  const result = { id: message.id, role, text, time: Number.isFinite(event.time) ? event.time : null, attachments };
  const records = role === 'user' ? [store.getRpc(message.source?.rpcId ?? '')].filter(Boolean)
    : (Number.isSafeInteger(event.data.turn) ? store.getTurn(sessionId, event.data.turn) : []);
  if (records.length === 1 && records[0].sessionId === sessionId) result.requestId = records[0].requestId;
  return result;
}

export function visibleMessage(event, adapter) {
  if (event.type === 'assistant/message') return event.data?.message;
  if (event.type === 'user/message' && adapter.isHumanMessage(event.data)) return event.data;
  return null;
}

export function conversationHistory(sessionId, events, adapter, store, limit = 100) {
  const messages = new Map();
  for (const event of events) {
    if (!visibleMessage(event, adapter)) continue;
    const message = publicMessage(sessionId, event, store);
    if (message) messages.set(message.id, message);
  }
  return [...messages.values()].slice(-limit);
}
