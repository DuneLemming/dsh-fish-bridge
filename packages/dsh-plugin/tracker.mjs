import { ACTIVE } from './validation.mjs';
import { publicMessage } from './conversation.mjs';

export function createTracker(store, initialAdapter) {
  const turns = new Map();
  let adapter = initialAdapter;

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
      if (turns.has(sessionId)) observeClaim(sessionId, event.data, turns.get(sessionId));
      // Native DSH humans have no bridge request; classification must precede mirroring.
      if (mirror && adapter?.isHumanMessage(event.data)) publishMessage(sessionId, event);
      return;
    }
    if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
      const { turn } = event.data;
      const message = publicMessage(sessionId, event, store);
      const records = store.getTurn(sessionId, turn);
      if (message) for (const record of records) {
        const messages = new Map(JSON.parse(record.replyMessages).map(item => [item.id, item]));
        messages.set(message.id, { ...message, requestId: record.requestId });
        store.updateRequest(record.requestId, { replyMessages: [...messages.values()],
          reply: [...messages.values()].map(item => item.text).filter(Boolean).join('\n\n') });
      }
      if (mirror && message) publishMessage(sessionId, event);
      return;
    }
    if (event.type === 'turn/end') {
      for (const record of store.getTurn(sessionId, event.data.turn)) {
        const kind = event.data.reason.kind;
        const status = kind === 'completed' ? 'completed' : 'failed';
        store.updateRequest(record.requestId, { status, error: status === 'failed' ? `turn_${kind}` : null });
      }
      if (turns.get(sessionId) === event.data.turn) turns.delete(sessionId);
      if (mirror) publishStatus(sessionId, event, 'idle');
    }
  }

  function publishMessage(sessionId, event) {
    const message = publicMessage(sessionId, event, store);
    if (!message) return;
    const { id: messageId, role: kind, ...fields } = message;
    store.appendEvent(`${sessionId}:${event.seq}`, { kind, sessionId, messageId, ...fields });
  }

  function publishStatus(sessionId, event, status) {
    store.appendEvent(`${sessionId}:${event.seq}`, { kind: 'status', sessionId, status });
  }

  function reconcileSession(sessionId, events) {
    for (const event of events) observeEvent(sessionId, event, false);
    for (const record of store.listUnsettled().filter(item => item.sessionId === sessionId)) {
      if (ACTIVE.has(record.status)) store.updateRequest(record.requestId, { status: 'uncertain', error: 'settlement_not_observed' });
    }
  }

  return { observeClaim, observeEvent, reconcileSession, setAdapter(value) { adapter = value; } };
}
