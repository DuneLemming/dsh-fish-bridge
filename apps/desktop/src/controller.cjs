const { randomUUID } = require('node:crypto');
const { ClientError, requireValue, validateText, ACTIVE_STATES } = require('./contract.cjs');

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
      if (event.kind === 'assistant') this.applyAssistant(event);
      this.cursor = event.id;
    }
    this.cursor = batch.cursor;
  }

  applyAssistant(event) {
    const id = event.messageId === undefined ? `event-${event.id}` : event.messageId;
    const index = this.messages.findIndex(message => message.id === id);
    const historical = this.historyCursor !== null && event.id <= this.historyCursor;
    if (index >= 0) {
      requireValue(this.messages[index].role === 'assistant', 'MESSAGE_ID_CONFLICT');
      if (historical) {
        this.replayedMessages = Math.max(this.replayedMessages, index + 1);
        // 历史快照已包含较新文本，旧事件不能回滚后再制造虚假的实时更新。
        if (this.historyMessageIds.has(id)) return;
      }
      if (this.messages[index].text === event.text) return;
    }
    if (this.historyCursor !== null && !historical) {
      this.advanceUnreadRevision();
      this.unreadIds.add(id);
    }
    if (index >= 0) {
      this.messages[index].text = event.text;
      return;
    }
    const message = { id, role: 'assistant', text: event.text };
    // 重启重放可能比近期历史更早，不能把旧回复追加到新回复之后。
    if (historical) {
      this.messages.splice(this.replayedMessages, 0, message);
      this.replayedMessages += 1;
    } else {
      this.messages.push(message);
    }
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
    if (!ACTIVE_STATES.has(result.status)) this.pendingRequestId = null;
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
    this.stopped = true;
    clearTimeout(this.timer);
    await this.queue;
    this.updateAppearance(null, this.clock());
  }

  async submitMessage(text) {
    validateText(text);
    requireValue(this.connected && this.initialized, 'NOT_CONNECTED');
    requireValue(!this.busy && this.pendingRequestId === null, 'BUSY');
    const requestId = randomUUID();
    this.pendingRequestId = requestId;
    this.lastRequest = { requestId, status: 'submitting', reply: null, error: null };
    // 先保存 UUID，再发出唯一一次 POST；进程退出后仍可查询同一请求。
    await this.persistProgress();
    this.publish(this.getSnapshot());
    try {
      const result = await this.api.postMessage(requestId, text);
      this.lastRequest = result;
      this.messages.push({ id: `local-${requestId}`, role: 'user', text });
      this.busy = ACTIVE_STATES.has(result.status);
      this.notice = result.status === 'uncertain' ? 'OUTCOME_UNKNOWN' : null;
    } catch (error) {
      if ([400, 401, 403, 404, 409, 413, 415, 422, 429].includes(error.status)) {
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
