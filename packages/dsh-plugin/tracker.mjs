import { ACTIVE, extractText } from './validation.mjs';

export function createTracker(store) {
  const turns = new Map();
  const replies = new Map();

  function observeClaim(sessionId, message, turn) {
    const record = store.getRpc(message.source?.rpcId ?? '');
    if (!record || record.sessionId !== sessionId || !Number.isSafeInteger(turn) || turn < 1) return;
    if (!ACTIVE.has(record.status) && record.status !== 'uncertain') return;
    if (record.turn !== null && record.turn !== turn) throw new Error('claim_turn_conflict');
    store.updateRequest(record.requestId, { status: 'running', turn, error: null });
  }

  function observeEvent(sessionId, event, mirror) {
    if (event.type === 'turn/start') {
      turns.set(sessionId, event.data.turn);
      if (mirror) publishStatus(sessionId, event, 'running');
      return;
    }
    if (event.type === 'user/message' && event.surfaceOp === 'append') {
      const record = store.getRpc(event.data.source?.rpcId ?? '');
      if (!record || record.sessionId !== sessionId || !turns.has(sessionId)) return;
      const turn = turns.get(sessionId);
      store.updateRequest(record.requestId, { status: 'running', turn, error: null });
      return;
    }
    if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
      const { turn, message } = event.data;
      const text = extractText(message);
      const records = store.getTurn(sessionId, turn);
      for (const record of records) {
        if (!replies.has(record.requestId)) replies.set(record.requestId, new Map());
        const messages = replies.get(record.requestId);
        messages.set(message.id, text);
        store.updateRequest(record.requestId, { reply: [...messages.values()].filter(Boolean).join('\n\n') });
      }
      if (mirror && text) {
        const payload = { kind: 'assistant', sessionId, messageId: message.id, text };
        if (records.length === 1) payload.requestId = records[0].requestId;
        store.appendEvent(`${sessionId}:${event.seq}`, payload);
      }
      return;
    }
    if (event.type === 'turn/end') {
      const records = store.getTurn(sessionId, event.data.turn);
      for (const record of records) {
        const kind = event.data.reason.kind;
        const status = kind === 'completed' ? 'completed' : 'failed';
        store.updateRequest(record.requestId, { status, error: status === 'failed' ? `turn_${kind}` : null });
        replies.delete(record.requestId);
      }
      if (turns.get(sessionId) === event.data.turn) turns.delete(sessionId);
      if (mirror) publishStatus(sessionId, event, 'idle');
    }
  }

  function publishStatus(sessionId, event, status) {
    store.appendEvent(`${sessionId}:${event.seq}`, { kind: 'status', sessionId, status });
  }

  function reconcileSession(sessionId, events) {
    for (const event of events) observeEvent(sessionId, event, false);
    for (const record of store.listUnsettled().filter(item => item.sessionId === sessionId)) {
      if (ACTIVE.has(record.status)) {
        store.updateRequest(record.requestId, { status: 'uncertain', error: 'settlement_not_observed' });
      }
    }
  }

  return { observeClaim, observeEvent, reconcileSession };
}
