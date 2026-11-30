const { randomUUID } = require('node:crypto');
const { ClientError, requireValue, validateText, ATTACHMENT_LIMIT, ACTIVE_STATES } = require('./contract.cjs');

class FishController {
  constructor(api, store, progress, publish, clock = () => performance.now()) {
    this.api = api;
    this.store = store;
    this.publish = publish;
    this.clock = clock;
    this.appearance = null;
    this.appearanceDeadline = 0;
    this.appearanceTimer = null;
    this.cursor = progress === null ? null : progress.cursor;
    this.sessionId = progress === null ? null : progress.sessionId;
    this.pendingRequestId = progress === null ? null : progress.pendingRequestId;
    this.messages = [];
    this.capabilities = null;
    this.sendingAttachments = false;
    this.uploadController = null;
    this.attachmentProgress = null;
    this.historyCursor = null;
    this.historyMessageIds = new Set();
    this.replayedMessages = 0;
    this.unreadIds = new Set();
    this.unreadRevision = 0;
    this.busy = false;
    this.connected = false;
    this.initialized = false;
    this.lastRequest = null;
    this.notice = null;
    this.failures = 0;
    this.timer = null;
    this.stopped = false;
    this.queue = Promise.resolve();
  }

  getSnapshot() {
    return { configured: true, baseUrl: this.api.baseUrl, sessionId: this.sessionId, cursor: this.cursor,
      connected: this.connected, busy: this.busy, pendingRequestId: this.pendingRequestId,
      appearancePose: this.appearance && this.clock() < this.appearanceDeadline ? this.appearance.pose : 'auto',
      attachmentsSupported: this.capabilities?.attachments != null,
      sendingAttachments: this.sendingAttachments, attachmentProgress: this.attachmentProgress,
      messages: this.messages, lastRequest: this.lastRequest, notice: this.notice,
      unreadCount: this.unreadIds.size, unreadRevision: this.unreadRevision, historyReady: this.initialized };
  }

  updateAppearance(appearance, requestStarted) {
    clearTimeout(this.appearanceTimer);
    this.appearanceTimer = null;
    this.appearance = appearance ?? null;
    // Compare server-relative lifetime against a local monotonic clock. Charge
    // the full round trip conservatively, so clock skew cannot extend a pose.
    const remaining = appearance?.pose && appearance.pose !== 'auto' ?
      Math.max(0, appearance.expiresAt - appearance.serverTime - (this.clock() - requestStarted)) : 0;
    this.appearanceDeadline = this.clock() + remaining;
    if (remaining > 0) {
      this.appearanceTimer = setTimeout(() => {
        this.appearanceDeadline = 0;
        this.appearanceTimer = null;
        this.publish(this.getSnapshot());
      }, remaining);
      this.appearanceTimer.unref?.();
    }
  }

  markRead(revision) {
    requireValue(Number.isSafeInteger(revision) && revision >= 0, 'INVALID_UNREAD_REVISION');
    if (revision !== this.unreadRevision || this.unreadIds.size === 0) return false;
    this.unreadIds.clear();
    this.publish(this.getSnapshot());
    return true;
  }

  advanceUnreadRevision() {
    requireValue(this.unreadRevision < Number.MAX_SAFE_INTEGER, 'UNREAD_REVISION_EXHAUSTED');
    this.unreadRevision += 1;
  }

  runExclusive(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  async persistProgress() {
    await this.store.saveProgress({ baseUrl: this.api.baseUrl, sessionId: this.sessionId,
      cursor: this.cursor, pendingRequestId: this.pendingRequestId });
  }

  async syncHistory(resetCursor) {
    const requestStarted = this.clock();
    const status = await this.api.getStatus();
    this.capabilities = status.capabilities ?? null;
    const history = await this.api.getHistory();
    requireValue(status.sessionId === history.sessionId, 'SESSION_CHANGED');
    if (resetCursor || this.cursor === null || this.sessionId !== status.sessionId) this.cursor = status.cursor;
    requireValue(this.cursor <= status.cursor, 'CURSOR_AHEAD');
    if (this.initialized) this.advanceUnreadRevision();
    this.unreadIds.clear();
    this.sessionId = status.sessionId;
    this.messages = history.messages;
    this.historyMessageIds = new Set(history.messages.map(message => message.id));
    this.historyCursor = status.cursor;
    this.replayedMessages = 0;
    this.busy = status.busy;
    this.updateAppearance(status.appearance, requestStarted);
    this.initialized = true;
  }

  async consumeEvents() {
    let batch;
    try { batch = await this.api.getEvents(this.cursor); }
    catch (error) {
      if (error.status !== 409) throw error;
      await this.syncHistory(true);
      this.notice = 'HISTORY_RESYNC';
      return;
    }
    for (const event of batch.events) {
      if (event.id <= this.cursor) continue;
      if (event.sessionId !== this.sessionId || event.kind === 'session') {
        await this.syncHistory(true);
        this.notice = 'SESSION_RESYNC';
        return;
      }
      if (event.kind === 'assistant' || event.kind === 'user') this.applyAssistant(event);
      this.cursor = event.id;
    }
    this.cursor = batch.cursor;
  }

  applyAssistant(event) {
    const id = event.messageId === undefined ? `event-${event.id}` : event.messageId;
    const role = event.kind === 'user' ? 'user' : 'assistant';
    const localIndex = role === 'user' && event.requestId ? this.messages.findIndex(message => message.id === `local-${event.requestId}`) : -1;
    if (event.requestId) {
      this.messages = this.messages.filter(message => !(message.role === role && message.requestId === event.requestId &&
        (message.id.startsWith('local-') || message.id.startsWith('recovery-')) && message.id !== id));
    }
    const index = this.messages.findIndex(message => message.id === id);
    const historical = this.historyCursor !== null && event.id <= this.historyCursor;
    if (index >= 0) {
      requireValue(this.messages[index].role === role, 'MESSAGE_ID_CONFLICT');
      if (historical) {
        this.replayedMessages = Math.max(this.replayedMessages, index + 1);
        // 历史快照已包含较新文本，旧事件不能回滚后再制造虚假的实时更新。
        if (this.historyMessageIds.has(id)) return;
      }
      if (this.messages[index].text === event.text && JSON.stringify(this.messages[index].attachments) === JSON.stringify(event.attachments) && this.messages[index].time === event.time) return;
    }
    if (role === 'assistant' && this.historyCursor !== null && !historical) {
      this.advanceUnreadRevision();
      this.unreadIds.add(id);
    }
    if (index >= 0) {
      Object.assign(this.messages[index], { text: event.text, ...this.messageMetadata(event) });
      return;
    }
    const message = { id, role, text: event.text, ...this.messageMetadata(event) };
    // 重启重放可能比近期历史更早，不能把旧回复追加到新回复之后。
    if (localIndex >= 0) {
      this.messages.splice(localIndex, 0, message);
    } else if (historical) {
      this.messages.splice(this.replayedMessages, 0, message);
      this.replayedMessages += 1;
    } else {
      this.messages.push(message);
    }
  }

  messageMetadata(message) {
    return Object.fromEntries(['requestId', 'time', 'attachments'].filter(key => message[key] !== undefined).map(key => [key, message[key]]));
  }

  mergeRecovery(request) {
    if (request.sessionId !== this.sessionId) return;
    if (Array.isArray(request.messages) && request.messages.length > 0) {
      this.messages = this.messages.filter(message => message.id !== `recovery-${request.requestId}`);
      for (let index = 0; index < request.messages.length; index++) {
        const message = request.messages[index];
        const value = { ...message, requestId: request.requestId };
        const existing = this.messages.find(item => item.id === message.id);
        if (existing) { requireValue(existing.role === 'assistant', 'MESSAGE_ID_CONFLICT'); Object.assign(existing, value); }
        else {
          const laterIds = new Set(request.messages.slice(index + 1).map(item => item.id));
          const next = this.messages.findIndex(item => laterIds.has(item.id));
          const previousId = request.messages[index - 1]?.id;
          const previous = previousId ? this.messages.findIndex(item => item.id === previousId) : -1;
          if (next >= 0) this.messages.splice(next, 0, value);
          else if (previous >= 0) this.messages.splice(previous + 1, 0, value);
          else {
            const after = message.time == null ? -1 : this.messages.findIndex(item => item.time != null && item.time > message.time);
            if (after >= 0) this.messages.splice(after, 0, value); else this.messages.push(value);
          }
        }
      }
      return;
    }
    // Legacy bridges lack stable IDs in request replies. Refresh authoritative
    // history first, and use a temporary row only when the reply is still absent.
    const reply = request.reply;
    if (!reply) return;
    const matched = this.messages.filter(message => message.role === 'assistant');
    if (matched.some(message => message.text === reply) || matched.map(message => message.text).join('\n\n').includes(reply)) return;
    this.applyAssistant({ id: this.historyCursor ?? this.cursor, messageId: `recovery-${request.requestId}`, kind: 'assistant',
      text: reply, requestId: request.requestId });
  }

  async queryPending() {
    if (this.pendingRequestId === null) return;
    let result;
    try { result = await this.api.getRequest(this.pendingRequestId); }
    catch (error) {
      if (error.status !== 404) throw error;
      this.notice = 'REQUEST_NOT_FOUND';
      this.lastRequest = { requestId: this.pendingRequestId, status: 'uncertain', reply: null, error: null };
      return;
    }
    this.lastRequest = result;
    if (!ACTIVE_STATES.has(result.status)) {
      if (!Array.isArray(result.messages) && result.reply && result.sessionId === this.sessionId) {
        const history = await this.api.getHistory();
        requireValue(history.sessionId === this.sessionId, 'SESSION_CHANGED');
        // The terminal request confirms this particular local echo was admitted;
        // use canonical history for it, never text-match unrelated user messages.
        this.messages = this.messages.filter(message => message.id !== `local-${result.requestId}`);
        for (const message of history.messages) {
          if (!this.messages.some(item => item.id === message.id)) this.messages.push(message);
        }
      }
      this.mergeRecovery(result);
      this.pendingRequestId = null;
    }
    if (result.status === 'uncertain') this.notice = 'OUTCOME_UNKNOWN';
    else if (['OUTCOME_UNKNOWN', 'REQUEST_NOT_FOUND'].includes(this.notice)) this.notice = null;
  }

  async pollOnce() {
    try {
      if (!this.initialized) await this.syncHistory(false);
      await this.consumeEvents();
      await this.queryPending();
      const requestStarted = this.clock();
      const status = await this.api.getStatus();
      if (status.sessionId !== this.sessionId) {
        await this.syncHistory(true);
        this.notice = 'SESSION_RESYNC';
      } else {
        this.capabilities = status.capabilities ?? null;
        this.busy = status.busy;
        this.updateAppearance(status.appearance, requestStarted);
      }
      await this.persistProgress();
      this.connected = true;
      this.failures = 0;
      if (['NETWORK_ERROR', 'TIMEOUT', 'AUTH_REJECTED', 'HTTP_ERROR'].includes(this.notice)) this.notice = null;
    } catch (error) {
      this.connected = false;
      this.updateAppearance(null, this.clock());
      this.failures += 1;
      this.notice = error instanceof ClientError ? error.code : 'STORAGE_ERROR';
    }
    this.publish(this.getSnapshot());
  }

  startPolling() {
    this.stopped = false;
    const tick = async () => {
      await this.runExclusive(() => this.pollOnce());
      if (!this.stopped) {
        const delay = this.failures === 0 ? 2000 : Math.min(30000, 2000 * (2 ** Math.min(this.failures, 4)));
        this.timer = setTimeout(tick, delay);
      }
    };
    this.timer = setTimeout(tick, 0);
  }

  async stopPolling() {
    this.uploadController?.abort();
    this.stopped = true;
    clearTimeout(this.timer);
    await this.queue;
    this.updateAppearance(null, this.clock());
  }

  cancelAttachmentUpload() { this.uploadController?.abort(); }

  async submitMessage(text, attachments = [], expectedSessionId = this.sessionId) {
    requireValue(expectedSessionId === this.sessionId, 'SESSION_CHANGED');
    validateText(text, attachments.length > 0);
    requireValue(this.connected && this.initialized, 'NOT_CONNECTED');
    requireValue(!this.busy && !this.sendingAttachments && this.pendingRequestId === null, 'BUSY');
    const uploaded = [];
    const attempted = [];
    const uploadSessionId = this.sessionId;
    const discardUploads = async () => {
      if (typeof this.api.discardAttachment !== 'function') return;
      await Promise.all(attempted.map(id => this.api.discardAttachment(id, uploadSessionId).catch(() => {})));
    };
    if (attachments.length > 0) {
      const limits = this.capabilities?.attachments;
      requireValue(limits != null, 'ATTACHMENTS_UNSUPPORTED');
      requireValue(attachments.length <= Math.min(5, limits.maxCount), 'ATTACHMENT_LIMIT');
      requireValue(attachments.reduce((sum, item) => sum + item.data.length, 0) <= Math.min(ATTACHMENT_LIMIT, limits.maxTotalBytes), 'ATTACHMENT_TOO_LARGE');
      const images = attachments.filter(item => item.kind === 'image');
      requireValue(images.length <= limits.maxImages, 'ATTACHMENT_LIMIT');
      requireValue(images.reduce((sum, item) => sum + item.data.length, 0) <= limits.maxImageTotalBytes, 'ATTACHMENT_TOO_LARGE');
      for (const item of attachments) {
        requireValue(item.data.length <= Math.min(ATTACHMENT_LIMIT, limits.maxFileBytes), 'ATTACHMENT_TOO_LARGE');
        if (item.kind === 'image') requireValue(limits.imageMediaTypes.includes(item.mediaType) && item.data.length <= limits.maxImageBytes, 'ATTACHMENT_INVALID');
      }
      this.uploadController = new AbortController();
      this.sendingAttachments = true;
      this.attachmentProgress = { completed: 0, total: attachments.length };
      this.publish(this.getSnapshot());
      try {
        for (const item of attachments) {
          this.uploadController.signal.throwIfAborted();
          const uploadId = randomUUID();
          attempted.push(uploadId);
          uploaded.push(await this.api.uploadAttachment({ ...item, uploadId }, uploadSessionId, this.uploadController.signal));
          this.attachmentProgress.completed = uploaded.length;
          this.publish(this.getSnapshot());
        }
        this.uploadController.signal.throwIfAborted();
      } catch (error) {
        await discardUploads();
        if (this.uploadController.signal.aborted) throw new ClientError('UPLOAD_CANCELLED');
        throw error;
      } finally {
        this.uploadController = null;
        this.sendingAttachments = false; this.attachmentProgress = null;
        this.publish(this.getSnapshot());
      }
    }
    const requestId = randomUUID();
    this.pendingRequestId = requestId;
    this.lastRequest = { requestId, status: 'submitting', reply: null, error: null };
    // 先保存 UUID，再发出唯一一次 POST；进程退出后仍可查询同一请求。
    try { await this.persistProgress(); }
    catch (error) { this.pendingRequestId = null; await discardUploads(); throw error; }
    this.publish(this.getSnapshot());
    try {
      const result = await this.api.postMessage(requestId, text, uploaded.map(item => item.uploadId), this.sessionId);
      this.lastRequest = result;
      this.messages.push({ id: `local-${requestId}`, role: 'user', text, requestId, time: Date.now(), attachments: uploaded.map(item => item.attachment) });
      this.busy = ACTIVE_STATES.has(result.status);
      this.notice = result.status === 'uncertain' ? 'OUTCOME_UNKNOWN' : null;
    } catch (error) {
      if ([400, 401, 403, 404, 409, 410, 413, 415, 422, 429].includes(error.status)) {
        await discardUploads();
        this.pendingRequestId = null;
        this.lastRequest = { requestId, status: 'rejected', reply: null, error: error.code };
        this.notice = error.status === 409 ? 'BUSY_NOT_SUBMITTED' : 'SUBMISSION_REJECTED';
      } else {
        this.lastRequest = { requestId, status: 'uncertain', reply: null, error: null };
        this.notice = 'OUTCOME_UNKNOWN';
      }
    }
    await this.persistProgress();
    this.publish(this.getSnapshot());
    return this.lastRequest;
  }
}

module.exports = { FishController };
