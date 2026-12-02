import { randomUUID } from 'node:crypto';
import { ACTIVE, extractText, failRequest, hashText, hashConversation, validateMessage, validateConversationMessage } from './validation.mjs';
import { conversationHistory } from './conversation.mjs';
import { createUploads, knownAttachmentRejection } from './uploads.mjs';
import { describeRequest } from './store.mjs';
import { createAppearanceState } from './appearance.mjs';
import { createDesktopObservation } from './desktop-observation.mjs';

export function createBridge(ctx, config, adapter, store, tracker) {
  let submitting = false;
  let configuring = false;
  let fault = null;
  let lastSessionId = null;
  const appearance = createAppearanceState();
  const desktop = createDesktopObservation({ requireHome });
  const uploads = createUploads(ctx, adapter, requireHome);
  tracker.setAdapter?.(adapter);

  function requireHome() {
    if (fault) failRequest(503, 'bridge_unhealthy');
    const home = adapter.readHome();
    appearance.syncHome(home.sessionId);
    desktop.syncHome(home.sessionId);
    if (home.sessionId !== lastSessionId) {
      store.appendEvent(`home:${randomUUID()}`, { kind: 'session', sessionId: home.sessionId });
      lastSessionId = home.sessionId;
    }
    return home;
  }

  function recordFailure(error) {
    if (fault) return;
    fault = error;
    ctx.logger.error(`fish-bridge: ${error.code || error.name}; 适配器已停止接收请求`);
  }

  function observeEvent(session, event) {
    try {
      if (!adapter.isSessionCandidate(session)) return;
      const home = requireHome();
      const relevant = session.id === home.sessionId || store.listUnsettled().some(item => item.sessionId === session.id);
      if (!relevant) return;
      tracker.observeEvent(session.id, event, session.id === home.sessionId);
    } catch (error) {
      if (error.code !== 'fish_home_unavailable') recordFailure(error);
    }
  }

  function expireRequests() {
    for (const record of store.listUnsettled()) {
      if (ACTIVE.has(record.status) && Date.now() - record.createdAt > 15 * 60 * 1000) {
        store.updateRequest(record.requestId, { status: 'uncertain', error: 'response_timeout' });
      }
    }
  }

  function getStatus() {
    const home = requireHome();
    expireRequests();
    const busy = adapter.getBusy(home.sessionId);
    return { version: 1, build: '0.4.0', sessionId: home.sessionId,
      busy: submitting || store.hasActive() || busy, cursor: store.getCursor(),
      appearance: appearance.snapshot(home.sessionId),
      capabilities: { conversation: 2, attachments: uploads.capabilities(), desktopObservation: 1 } };
  }

  async function getHistory() {
    const home = requireHome();
    const snapshot = await adapter.readSession(home.sessionId);
    const messages = [];
    for (const event of snapshot.events) {
      if (event.type !== 'assistant/message' && event.type !== 'user/message') continue;
      const message = event.type === 'assistant/message' ? event.data.message : event.data;
      if (message.role === 'user' && !adapter.isHumanMessage(message)) continue;
      const text = extractText(message);
      if (text) messages.push({ id: message.id, role: message.role, text });
    }
    if (requireHome().sessionId !== home.sessionId) failRequest(409, 'session_rotated');
    return { sessionId: home.sessionId, messages: messages.slice(-100) };
  }

  async function getConversationHistory() {
    const home = requireHome();
    const snapshot = await adapter.readSession(home.sessionId);
    const messages = conversationHistory(home.sessionId, snapshot.events, adapter, store);
    if (requireHome().sessionId !== home.sessionId) failRequest(409, 'session_rotated');
    return { sessionId: home.sessionId, messages };
  }

  async function getConversationRequest(requestId) {
    getRequest(requestId);
    let record = store.getRequest(requestId);
    // Older databases have no message descriptors. Recover only the exact recorded turn.
    if (record.replyMessages === '[]' && record.turn !== null) {
      const snapshot = await adapter.readSession(record.sessionId);
      const messages = conversationHistory(record.sessionId, snapshot.events.filter(event =>
        event.type === 'assistant/message' && event.data.turn === record.turn), adapter, store, Infinity);
      // Live assistant events may have arrived while the snapshot was loading.
      record = store.getRequest(requestId);
      if (record.replyMessages === '[]') record = store.updateRequest(requestId, { replyMessages: messages });
    }
    return { ...describeRequest(record), messages: JSON.parse(record.replyMessages) };
  }

  async function submitConversationMessage(body) {
    if (configuring) failRequest(409, 'configuration_busy');
    validateConversationMessage(body);
    const textHash = hashConversation(body);
    const existing = store.getRequest(body.requestId);
    if (existing) {
      if (existing.textHash !== textHash) failRequest(409, 'request_id_conflict');
      return getConversationRequest(body.requestId);
    }
    adapter.validateText(body.text);
    if (requireHome().sessionId !== body.sessionId) failRequest(409, 'session_rotated');
    if (submitting || store.hasActive()) failRequest(409, 'fish_busy');
    submitting = true;
    try {
      return await adapter.withSessionLock(async () => {
        if (requireHome().sessionId !== body.sessionId) failRequest(409, 'session_rotated');
        const agent = await adapter.prepareSession(body.sessionId);
        if (requireHome().sessionId !== body.sessionId) failRequest(409, 'session_rotated');
        if (adapter.isBusy(agent)) failRequest(409, 'fish_busy');
        const items = uploads.resolve(body, agent);
        const content = [...(body.text ? [{ type: 'text', text: body.text }] : []),
          ...items.map(item => ({ type: 'file', receiptId: item.receiptId }))];
        const record = { requestId: body.requestId, textHash, sessionId: body.sessionId, rpcId: `fish-bridge-${body.requestId}` };
        store.insertRequest(record);
        uploads.bind(items, body.requestId);
        adapter.declareSource(record.rpcId);
        try {
          const result = await adapter.prompt({ rpcId: record.rpcId, sessionId: body.sessionId, content, timeZone: config.timeZone }, AbortSignal.timeout(15000));
          if (result.accepted !== true) throw new Error('prompt_not_accepted');
          if (store.getRequest(body.requestId).status === 'submitting') store.updateRequest(body.requestId, { status: 'accepted' });
        } catch (error) {
          const current = store.getRequest(body.requestId);
          if (knownAttachmentRejection(error) && current.status === 'submitting') {
            store.updateRequest(body.requestId, { status: 'failed', error: 'attachment_rejected' });
            uploads.bind(items, undefined);
            failRequest(422, 'attachment_rejected');
          }
          if (ACTIVE.has(current.status)) store.updateRequest(body.requestId, { status: 'uncertain', error: 'admission_uncertain' });
          ctx.logger.warn(`fish-bridge: ${body.requestId} admission_uncertain`);
        }
        const current = store.getRequest(body.requestId);
        return { ...describeRequest(current), messages: JSON.parse(current.replyMessages) };
      });
    } finally { submitting = false; }
  }

  async function uploadAttachment(uploadId, headers, data, signal) {
    if (configuring) failRequest(409, 'configuration_busy');
    return uploads.upload(uploadId, headers, data, signal);
  }

  async function submitMessage(body) {
    if (configuring) failRequest(409, 'configuration_busy');
    validateMessage(body);
    adapter.validateText(body.text);
    requireHome();
    const existing = store.getRequest(body.requestId);
    if (existing) {
      if (existing.textHash !== hashText(body.text)) failRequest(409, 'request_id_conflict');
      return describeRequest(existing);
    }
    if (submitting || store.hasActive()) failRequest(409, 'fish_busy');
    submitting = true;
    try {
      return await adapter.withSessionLock(async () => {
        const home = requireHome();
        const agent = await adapter.prepareSession(home.sessionId);
        if (requireHome().sessionId !== home.sessionId) failRequest(409, 'session_rotated');
        if (adapter.isBusy(agent)) failRequest(409, 'fish_busy');
        const record = { requestId: body.requestId, textHash: hashText(body.text),
          sessionId: home.sessionId, rpcId: `fish-bridge-${body.requestId}` };
        store.insertRequest(record);
        adapter.declareSource(record.rpcId);
        try {
          const result = await adapter.prompt({ rpcId: record.rpcId, sessionId: home.sessionId,
            text: body.text, timeZone: config.timeZone }, AbortSignal.timeout(15000));
          if (result.accepted !== true) throw new Error('prompt_not_accepted');
          if (store.getRequest(body.requestId).status === 'submitting') {
            store.updateRequest(body.requestId, { status: 'accepted' });
          }
        } catch (error) {
          const current = store.getRequest(body.requestId);
          if (ACTIVE.has(current.status)) {
            store.updateRequest(body.requestId, { status: 'uncertain', error: 'admission_uncertain' });
          }
          ctx.logger.warn(`fish-bridge: ${body.requestId} admission_uncertain`);
        }
        return describeRequest(store.getRequest(body.requestId));
      });
    } finally {
      submitting = false;
    }
  }

  function getRequest(requestId) {
    requireHome();
    let record = store.getRequest(requestId);
    if (!record) failRequest(404, 'request_not_found');
    if (ACTIVE.has(record.status) && Date.now() - record.createdAt > 15 * 60 * 1000) {
      record = store.updateRequest(requestId, { status: 'uncertain', error: 'response_timeout' });
    }
    return describeRequest(record);
  }

  function beginConfiguration() {
    if (configuring) failRequest(409, 'configuration_busy');
    if (submitting || uploads.pending || store.listUnsettled().length > 0) failRequest(409, 'pending_requests');
    configuring = true;
    return () => { configuring = false; };
  }

  function requireAppearanceHome(sessionId) {
    if (fault) failRequest(503, 'bridge_unhealthy');
    const home = adapter.readHome();
    appearance.syncHome(home.sessionId);
    if (sessionId !== home.sessionId) failRequest(409, 'session_rotated');
    return home;
  }

  function getAppearance(sessionId) {
    return appearance.snapshot(requireAppearanceHome(sessionId).sessionId);
  }

  function setAppearance(sessionId, input) {
    return appearance.set(requireAppearanceHome(sessionId).sessionId, input);
  }

  return { requireHome, recordFailure, observeEvent, getStatus, getHistory, submitMessage, getRequest, beginConfiguration,
    getConversationHistory, getConversationRequest, submitConversationMessage, uploadAttachment, discardAttachment: uploads.discard, readAttachment: uploads.read,
    getAppearance, setAppearance, desktop, dispose() { desktop.dispose(); uploads.dispose(); appearance.dispose(); },
    getBusy: sessionId => {
      expireRequests();
      return sessionId === lastSessionId && (submitting || store.hasActive());
    } };
}
