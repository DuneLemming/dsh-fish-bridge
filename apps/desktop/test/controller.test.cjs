const test = require('node:test');
const assert = require('node:assert/strict');
const { FishController } = require('../src/controller.cjs');
const { ClientError } = require('../src/contract.cjs');

const requestId = '2fa23a8d-7ce0-4c29-9d32-385b98c5989e';
function createFixture(progress = null) {
  const saved = [];
  const published = [];
  const calls = { post: [], after: [], request: [] };
  const api = {
    baseUrl: 'https://api.example.test/fish/v1/',
    getStatus: async () => ({ version: 1, sessionId: 'session-a', busy: false, cursor: 10 }),
    getHistory: async () => ({ sessionId: 'session-a', messages: [] }),
    getEvents: async after => { calls.after.push(after); return { events: [], cursor: after }; },
    postMessage: async (id, text) => {
      calls.post.push({ id, text });
      return { requestId: id, status: 'accepted', sessionId: 'session-a', reply: null, error: null };
    },
    getRequest: async id => {
      calls.request.push(id);
      return { requestId: id, status: 'running', sessionId: 'session-a', reply: '', error: null };
    }
  };
  const store = { saveProgress: async data => saved.push(structuredClone(data)) };
  const controller = new FishController(api, store, progress, data => published.push(structuredClone(data)));
  return { controller, api, store, saved, calls, published };
}

test('saved progress does not claim history is ready before a successful baseline load', async () => {
  const fixture = createFixture({ cursor: 4, sessionId: 'session-a', pendingRequestId: null });
  assert.equal(fixture.controller.getSnapshot().historyReady, false);
  const loadHistory = fixture.api.getHistory;
  fixture.api.getHistory = async () => { throw new ClientError('NETWORK_ERROR'); };
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().historyReady, false);
  fixture.api.getHistory = loadHistory;
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().historyReady, true);
  assert.deepEqual(fixture.controller.messages, []);
});

test('initial history and older replay establish a read baseline without rolling back snapshot text', async () => {
  const fixture = createFixture({ cursor: 4, sessionId: 'session-a', pendingRequestId: null });
  fixture.api.getHistory = async () => ({ sessionId: 'session-a', messages: [
    { id: 'recent', role: 'assistant', text: '已经完整的回复' }
  ] });
  fixture.api.getEvents = async () => ({ cursor: 10, events: [
    { id: 5, kind: 'assistant', sessionId: 'session-a', messageId: 'older', text: '旧回复片段' },
    { id: 6, kind: 'assistant', sessionId: 'session-a', messageId: 'older', text: '旧回复全文' },
    { id: 8, kind: 'assistant', sessionId: 'session-a', messageId: 'recent', text: '尚未完成的片段' }
  ] });
  await fixture.controller.pollOnce();
  assert.deepEqual(fixture.controller.messages.map(message => message.text), ['旧回复全文', '已经完整的回复']);
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 0);
  fixture.api.getEvents = async () => ({ cursor: 11, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'recent', text: '已经完整的回复' }
  ] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 0);
});

test('live messages count unique unread ids and changed text advances revision', async () => {
  const fixture = createFixture();
  fixture.api.getHistory = async () => ({ sessionId: 'session-a', messages: [
    { id: 'existing', role: 'assistant', text: '历史回复' }
  ] });
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => ({ cursor: 14, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'new', text: '实时片段' },
    { id: 12, kind: 'assistant', sessionId: 'session-a', messageId: 'new', text: '实时完整回复' },
    { id: 13, kind: 'assistant', sessionId: 'session-a', messageId: 'existing', text: '历史回复的实时补充' },
    { id: 14, kind: 'status', sessionId: 'session-a', status: 'idle' }
  ] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 2);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 3);
  assert.deepEqual(fixture.controller.messages.map(message => message.text), ['历史回复的实时补充', '实时完整回复']);
  assert.equal(fixture.published.at(-1).unreadCount, 2);
});

test('duplicate events and unchanged text do not advance unread state even after reading', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  const event = { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'live', text: '实时回复' };
  fixture.api.getEvents = async () => ({ cursor: 11, events: [event] });
  await fixture.controller.pollOnce();
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 1);
  fixture.api.getEvents = async () => ({ cursor: 12, events: [event, { ...event, id: 12 }] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 1);
  assert.equal(fixture.controller.markRead(1), true);
  fixture.api.getEvents = async () => ({ cursor: 13, events: [{ ...event, id: 13 }] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 1);
  assert.equal(fixture.controller.messages.length, 1);
});

test('stale acknowledgements cannot clear newer text or arrivals and current acknowledgements publish', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  const event = { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'live', text: '回复片段' };
  fixture.api.getEvents = async () => ({ cursor: 11, events: [event] });
  await fixture.controller.pollOnce();
  const firstRevision = fixture.controller.getSnapshot().unreadRevision;
  fixture.api.getEvents = async () => ({ cursor: 12, events: [{ ...event, id: 12, text: '完整回复' }] });
  await fixture.controller.pollOnce();
  const publishedBeforeAck = fixture.published.length;
  assert.equal(fixture.controller.markRead(firstRevision), false);
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.published.length, publishedBeforeAck);
  const currentRevision = fixture.controller.getSnapshot().unreadRevision;
  assert.equal(fixture.controller.markRead(currentRevision + 1), false);
  assert.equal(fixture.controller.markRead(currentRevision), true);
  assert.equal(fixture.published.length, publishedBeforeAck + 1);
  assert.equal(fixture.published.at(-1).unreadCount, 0);
  assert.equal(fixture.published.at(-1).unreadRevision, currentRevision);
  assert.equal(fixture.controller.markRead(currentRevision), false);
  assert.equal(fixture.published.length, publishedBeforeAck + 1);
  fixture.api.getEvents = async () => ({ cursor: 13, events: [{ ...event, id: 13, text: '又有补充' }] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.markRead(currentRevision), false);
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.markRead(fixture.controller.getSnapshot().unreadRevision), true);
});

test('markRead rejects non-safe or negative revisions without changing unread state', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => ({ cursor: 11, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'live', text: '待阅读回复' }
  ] });
  await fixture.controller.pollOnce();
  const publishedBeforeAck = fixture.published.length;
  for (const revision of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', null, undefined, {}, true]) {
    assert.throws(() => fixture.controller.markRead(revision), error => error.code === 'INVALID_UNREAD_REVISION');
  }
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 1);
  assert.equal(fixture.published.length, publishedBeforeAck);
});

test('expired cursor resync clears unread and invalidates previous acknowledgements without notifying history', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => ({ cursor: 11, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'live', text: '待阅读回复' }
  ] });
  await fixture.controller.pollOnce();
  const oldRevision = fixture.controller.getSnapshot().unreadRevision;
  fixture.api.getEvents = async () => { throw new ClientError('CONFLICT', 409); };
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-a', busy: false, cursor: 20 });
  fixture.api.getHistory = async () => ({ sessionId: 'session-a', messages: [
    { id: 'recent', role: 'assistant', text: '同步得到的历史回复' }
  ] });
  await fixture.controller.pollOnce();
  const resyncRevision = fixture.controller.getSnapshot().unreadRevision;
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.ok(resyncRevision > oldRevision);
  assert.equal(fixture.controller.notice, 'HISTORY_RESYNC');
  assert.equal(fixture.controller.markRead(oldRevision), false);
  fixture.api.getEvents = async () => ({ cursor: 21, events: [
    { id: 20, kind: 'assistant', sessionId: 'session-a', messageId: 'recent', text: '同步得到的历史回复' },
    { id: 21, kind: 'assistant', sessionId: 'session-a', messageId: 'next', text: '同步后的实时回复' }
  ] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, resyncRevision + 1);
  assert.equal(fixture.controller.markRead(oldRevision), false);
  assert.equal(fixture.controller.markRead(resyncRevision), false);
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
});

test('session resync clears old unread ids and revisions remain monotonic when ids are reused', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => ({ cursor: 11, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'reused', text: '旧会话的实时回复' }
  ] });
  await fixture.controller.pollOnce();
  const oldRevision = fixture.controller.getSnapshot().unreadRevision;
  fixture.api.getEvents = async () => ({ cursor: 12, events: [{ id: 12, kind: 'session', sessionId: 'session-b' }] });
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-b', busy: false, cursor: 12 });
  fixture.api.getHistory = async () => ({ sessionId: 'session-b', messages: [
    { id: 'reused', role: 'assistant', text: '新会话的历史回复' }
  ] });
  await fixture.controller.pollOnce();
  const resyncRevision = fixture.controller.getSnapshot().unreadRevision;
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.ok(resyncRevision > oldRevision);
  assert.equal(fixture.controller.notice, 'SESSION_RESYNC');
  fixture.api.getEvents = async () => ({ cursor: 13, events: [
    { id: 13, kind: 'assistant', sessionId: 'session-b', messageId: 'reused', text: '新会话的实时补充' }
  ] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.ok(fixture.controller.getSnapshot().unreadRevision > resyncRevision);
  assert.equal(fixture.controller.markRead(oldRevision), false);
  assert.equal(fixture.controller.markRead(resyncRevision), false);
  assert.equal(fixture.controller.markRead(fixture.controller.getSnapshot().unreadRevision), true);
});

test('failed history resync preserves unread state until a valid baseline is available', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => ({ cursor: 11, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', messageId: 'live', text: '尚未阅读的回复' }
  ] });
  await fixture.controller.pollOnce();
  const revision = fixture.controller.getSnapshot().unreadRevision;
  fixture.api.getEvents = async () => { throw new ClientError('CONFLICT', 409); };
  fixture.api.getHistory = async () => { throw new ClientError('NETWORK_ERROR'); };
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, revision);
  assert.equal(fixture.controller.messages[0].text, '尚未阅读的回复');
  assert.equal(fixture.controller.connected, false);
});

test('session changes observed by status also invalidate the read baseline', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  const oldRevision = fixture.controller.getSnapshot().unreadRevision;
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-b', busy: false, cursor: 20 });
  fixture.api.getHistory = async () => ({ sessionId: 'session-b', messages: [
    { id: 'new', role: 'assistant', text: '新会话已有历史' }
  ] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().sessionId, 'session-b');
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.ok(fixture.controller.getSnapshot().unreadRevision > oldRevision);
  assert.equal(fixture.controller.markRead(oldRevision), false);
});

test('event-only message ids are deduplicated without fabricating request replies', async () => {
  const fixture = createFixture({ cursor: 10, sessionId: 'session-a', pendingRequestId: requestId });
  fixture.api.getRequest = async id => ({ requestId: id, status: 'completed', sessionId: 'session-a', reply: '恢复的完整回复', error: null });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.messages.length, 1);
  assert.equal(fixture.controller.messages[0].text, '恢复的完整回复');
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  fixture.api.getEvents = async () => ({ cursor: 11, events: [
    { id: 11, kind: 'assistant', sessionId: 'session-a', requestId, text: '恢复的完整回复' }
  ] });
  await fixture.controller.pollOnce();
  await fixture.controller.pollOnce();
  assert.deepEqual(fixture.controller.messages, [{ id: 'event-11', role: 'assistant', text: '恢复的完整回复', requestId }]);
  assert.equal(fixture.controller.lastRequest.reply, '恢复的完整回复');
  assert.equal(fixture.controller.getSnapshot().unreadCount, 1);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 1);
  assert.equal(fixture.calls.post.length, 0);
});

test('fresh start begins at status cursor, not at zero', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  assert.deepEqual(fixture.calls.after, [10]);
  assert.equal(fixture.controller.connected, true);
});

test('reconnect preserves sequence and deduplicates event/message ids', async () => {
  const fixture = createFixture({ cursor: 4, sessionId: 'session-a', pendingRequestId: null });
  let fail = true;
  fixture.api.getEvents = async after => {
    fixture.calls.after.push(after);
    if (fail) { fail = false; throw new ClientError('NETWORK_ERROR'); }
    return { cursor: 6, events: [
      { id: 4, kind: 'assistant', sessionId: 'session-a', messageId: 'old', text: '旧事件' },
      { id: 5, kind: 'assistant', sessionId: 'session-a', messageId: 'message-a', text: '第一条' },
      { id: 6, kind: 'assistant', sessionId: 'session-a', messageId: 'message-b', text: '第二条' }
    ] };
  };
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.cursor, 4);
  await fixture.controller.pollOnce();
  await fixture.controller.pollOnce();
  assert.deepEqual(fixture.calls.after, [4, 4, 6]);
  assert.deepEqual(fixture.controller.messages.map(message => message.text), ['第一条', '第二条']);
});

test('restart inserts older replay before recent history and deduplicates overlap', async () => {
  const fixture = createFixture({ cursor: 4, sessionId: 'session-a', pendingRequestId: null });
  fixture.api.getHistory = async () => ({ sessionId: 'session-a', messages: [{ id: 'recent', role: 'assistant', text: '近期回复' }] });
  fixture.api.getEvents = async () => ({ cursor: 10, events: [
    { id: 5, kind: 'assistant', sessionId: 'session-a', messageId: 'older', text: '更早回复' },
    { id: 10, kind: 'assistant', sessionId: 'session-a', messageId: 'recent', text: '近期回复' }
  ] });
  await fixture.controller.pollOnce();
  assert.deepEqual(fixture.controller.messages.map(message => message.text), ['更早回复', '近期回复']);
});

test('cursor expiry explicitly resyncs history and never submits', async () => {
  const fixture = createFixture({ cursor: 1, sessionId: 'session-a', pendingRequestId: null });
  fixture.api.getEvents = async () => { throw new ClientError('CONFLICT', 409); };
  fixture.api.getHistory = async () => ({ sessionId: 'session-a', messages: [{ id: 'm', role: 'assistant', text: '近期完整历史' }] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.cursor, 10);
  assert.equal(fixture.controller.notice, 'HISTORY_RESYNC');
  assert.equal(fixture.controller.messages[0].text, '近期完整历史');
  assert.equal(fixture.calls.post.length, 0);
});

test('unknown POST outcome keeps UUID, blocks second send, and only queries same UUID', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.postMessage = async id => {
    assert.equal(fixture.saved.at(-1).pendingRequestId, id);
    fixture.calls.post.push(id);
    throw new ClientError('NETWORK_ERROR');
  };
  const result = await fixture.controller.submitMessage('请继续处理已有任务');
  assert.equal(result.status, 'uncertain');
  await assert.rejects(fixture.controller.submitMessage('重复'), /BUSY/);
  await fixture.controller.pollOnce();
  await fixture.controller.pollOnce();
  assert.equal(fixture.calls.post.length, 1);
  assert.deepEqual(fixture.calls.request, [result.requestId, result.requestId]);
  assert.equal(fixture.controller.pendingRequestId, result.requestId);
});

test('409 busy means not submitted and does not queue a retry', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.postMessage = async id => { fixture.calls.post.push(id); throw new ClientError('CONFLICT', 409); };
  const result = await fixture.controller.submitMessage('查询任务');
  assert.equal(result.status, 'rejected');
  assert.equal(fixture.controller.pendingRequestId, null);
  assert.equal(fixture.controller.notice, 'BUSY_NOT_SUBMITTED');
  await fixture.controller.pollOnce();
  assert.equal(fixture.calls.post.length, 1);
  assert.deepEqual(fixture.calls.request, []);
});

test('restart recovers pending UUID without retaining user plaintext', async () => {
  const fixture = createFixture({ cursor: 10, sessionId: 'session-a', pendingRequestId: requestId });
  const reply = '真实长回复\n'.repeat(25000);
  fixture.api.getRequest = async id => {
    fixture.calls.request.push(id);
    return { requestId: id, status: 'completed', sessionId: 'session-a', reply, error: null };
  };
  await fixture.controller.pollOnce();
  assert.deepEqual(fixture.calls.request, [requestId]);
  assert.equal(fixture.controller.lastRequest.reply, reply);
  assert.equal(fixture.controller.messages.length, 1);
  assert.equal(fixture.controller.messages[0].text, reply);
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.equal(fixture.controller.getSnapshot().unreadRevision, 0);
  assert.equal(fixture.controller.pendingRequestId, null);
  assert.equal(fixture.calls.post.length, 0);
  assert.deepEqual(Object.keys(fixture.saved.at(-1)).sort(), ['baseUrl', 'cursor', 'pendingRequestId', 'sessionId']);
});

test('request 404 remains uncertain and never becomes an automatic resend', async () => {
  const fixture = createFixture({ cursor: 10, sessionId: 'session-a', pendingRequestId: requestId });
  fixture.api.getRequest = async () => { throw new ClientError('NOT_FOUND', 404); };
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.pendingRequestId, requestId);
  assert.equal(fixture.controller.notice, 'REQUEST_NOT_FOUND');
  assert.equal(fixture.calls.post.length, 0);
});

test('persistence failure prevents POST', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.store.saveProgress = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(fixture.controller.submitMessage('不能丢失 UUID'), /disk unavailable/);
  assert.equal(fixture.calls.post.length, 0);
});

test('session rotation reloads current history without sending model input', async () => {
  const fixture = createFixture();
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => ({ cursor: 11, events: [{ id: 11, kind: 'session', sessionId: 'session-b' }] });
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-b', busy: false, cursor: 11 });
  fixture.api.getHistory = async () => ({ sessionId: 'session-b', messages: [{ id: 'new', role: 'assistant', text: '新会话历史' }] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.sessionId, 'session-b');
  assert.equal(fixture.controller.messages[0].text, '新会话历史');
  assert.equal(fixture.controller.notice, 'SESSION_RESYNC');
});


const appearance = (pose = 'thinking', revision = 1) => ({ version: 1, pose, revision,
  updatedAt: 1000, expiresAt: pose === 'auto' ? null : 301000, serverTime: 2000 });

test('appearance follows status without changing busy, unread, requests or persisted progress', async t => {
  const fixture = createFixture();
  t.after(() => fixture.controller.stopPolling());
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-a', busy: true, cursor: 10, appearance: appearance() });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'thinking');
  assert.equal(fixture.controller.busy, true);
  assert.equal(fixture.controller.getSnapshot().unreadCount, 0);
  assert.deepEqual(fixture.calls.post, []);
  assert.ok(fixture.saved.every(value => !('appearance' in value) && !('appearancePose' in value)));
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-a', busy: true, cursor: 10 });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'auto');
  assert.equal(fixture.controller.busy, true);
});

test('appearance lifetime uses server duration and charges round-trip time, not wall-clock offset', async t => {
  const fixture = createFixture();
  t.after(() => fixture.controller.stopPolling());
  let monotonic = 900000000;
  fixture.controller.clock = () => monotonic;
  fixture.api.getStatus = async () => {
    monotonic += 100;
    return { version: 1, sessionId: 'session-a', busy: false, cursor: 10,
      appearance: { ...appearance(), serverTime: 300000 } };
  };
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'thinking');
  monotonic += 899;
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'thinking');
  monotonic += 1;
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'auto');
});

test('offline, Home rotation and stopping clear temporary appearance without storing it', async () => {
  const fixture = createFixture();
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-a', busy: false, cursor: 10, appearance: appearance() });
  await fixture.controller.pollOnce();
  fixture.api.getEvents = async () => { throw new ClientError('NETWORK_ERROR'); };
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.connected, false);
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'auto');
  fixture.api.getEvents = async after => ({ events: [], cursor: after });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'thinking');
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-b', busy: false, cursor: 20, appearance: appearance('auto', 0) });
  fixture.api.getHistory = async () => ({ sessionId: 'session-b', messages: [] });
  await fixture.controller.pollOnce();
  assert.equal(fixture.controller.sessionId, 'session-b');
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'auto');
  fixture.controller.updateAppearance(appearance(), fixture.controller.clock());
  await fixture.controller.stopPolling();
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'auto');
  assert.equal(fixture.controller.appearanceTimer, null);
});

test('appearance expires and publishes even while the next poll is pending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = createFixture();
  fixture.controller.updateAppearance({ ...appearance(), expiresAt: 2100 }, fixture.controller.clock());
  assert.equal(fixture.controller.getSnapshot().appearancePose, 'thinking');
  t.mock.timers.tick(101);
  assert.equal(fixture.published.at(-1).appearancePose, 'auto');
  assert.equal(fixture.controller.appearanceTimer, null);
  await fixture.controller.stopPolling();
});


const limits = { maxCount: 5, maxFileBytes: 26214400, maxTotalBytes: 26214400,
  imageMediaTypes: ['image/png'], maxImageBytes: 1024, maxImages: 4, maxImageTotalBytes: 2048 };
function conversation(fixture) {
  fixture.api.getStatus = async () => ({ version: 1, sessionId: 'session-a', busy: false, cursor: 10,
    capabilities: { conversation: 2, attachments: limits } });
}

test('live DSH user messages arrive without unread increments and local echoes reconcile by requestId', async () => {
  const f = createFixture(); conversation(f); await f.controller.pollOnce();
  f.api.getEvents = async () => ({ cursor: 11, events: [{ id: 11, kind: 'user', sessionId: 'session-a', messageId: 'web-user', text: '来自DSH', time: 1000, attachments: [] }] });
  await f.controller.pollOnce();
  assert.equal(f.controller.messages[0].text, '来自DSH');
  assert.equal(f.controller.getSnapshot().unreadCount, 0);
  const sent = await f.controller.submitMessage('来自桌面');
  f.api.getRequest = async id => ({ requestId: id, status: 'running', sessionId: 'session-a', reply: '', error: null, messages: [] });
  f.api.getEvents = async () => ({ cursor: 13, events: [
    { id: 12, kind: 'user', sessionId: 'session-a', messageId: 'canonical-user', requestId: sent.requestId, text: '来自桌面', time: 2000, attachments: [] },
    { id: 13, kind: 'assistant', sessionId: 'session-a', messageId: 'answer', requestId: sent.requestId, text: '回复', time: 3000, attachments: [] }
  ] });
  await f.controller.pollOnce(); await f.controller.pollOnce();
  assert.deepEqual(f.controller.messages.map(x => x.id), ['web-user', 'canonical-user', 'answer']);
  assert.equal(f.controller.getSnapshot().unreadCount, 1);
});

test('v2 request restoration merges canonical assistant IDs without repeating earlier message text', async () => {
  const f = createFixture({ cursor: 10, sessionId: 'session-a', pendingRequestId: requestId }); conversation(f);
  const message = { id: 'canonical-answer', role: 'assistant', text: '完整结果', time: 1000, attachments: [], requestId };
  f.api.getRequest = async id => ({ requestId: id, status: 'completed', sessionId: 'session-a', reply: '完整结果', error: null, messages: [message] });
  await f.controller.pollOnce();
  assert.equal(f.controller.messages.length, 1);
  f.api.getEvents = async () => ({ cursor: 11, events: [{ ...message, id: 11, messageId: message.id, kind: 'assistant', sessionId: 'session-a' }] });
  await f.controller.pollOnce();
  assert.equal(f.controller.messages.length, 1);
  assert.equal(f.controller.messages[0].id, 'canonical-answer');
  assert.equal(f.controller.pendingRequestId, null);
});

test('attachment-only submission uploads to the same Home before sending one prompt and storing UUID', async () => {
  const f = createFixture(); conversation(f); await f.controller.pollOnce();
  const uploads = []; const posts = [];
  f.api.uploadAttachment = async (item, sessionId) => {
    assert.equal(f.controller.pendingRequestId, null);
    uploads.push({ item, sessionId });
    return { uploadId: item.uploadId, sessionId, attachment: { name: item.name, bytes: item.data.length, kind: 'file' } };
  };
  f.api.postMessage = async (id, text, ids, sessionId) => {
    assert.equal(f.saved.at(-1).pendingRequestId, id);
    posts.push({ id, text, ids, sessionId }); return { requestId: id, status: 'accepted', sessionId, reply: '', error: null, messages: [] };
  };
  const result = await f.controller.submitMessage('', [{ name: 'report.txt', data: Buffer.from('hi'), kind: 'file' }]);
  assert.equal(result.status, 'accepted');assert.equal(uploads.length, 1);assert.equal(posts.length, 1);
  assert.equal(posts[0].sessionId, 'session-a');assert.equal(posts[0].text, '');
  assert.deepEqual(posts[0].ids, [uploads[0].item.uploadId]);
  assert.equal(f.controller.messages[0].attachments[0].name, 'report.txt');
  assert.equal(f.controller.getSnapshot().sendingAttachments, false);
});

test('failed or cancelled upload never creates a message UUID or sends a prompt', async () => {
  for (const cancelled of [false, true]) {
    const f = createFixture(); conversation(f); await f.controller.pollOnce();
    f.api.uploadAttachment = async () => { if (cancelled) f.controller.cancelAttachmentUpload(); throw new ClientError('ATTACHMENT_INVALID'); };
    await assert.rejects(f.controller.submitMessage('', [{ name: 'report.txt', data: Buffer.from('hi'), kind: 'file' }]), cancelled ? /UPLOAD_CANCELLED/ : /ATTACHMENT_INVALID/);
    assert.equal(f.controller.pendingRequestId, null);assert.equal(f.calls.post.length, 0);assert.equal(f.controller.getSnapshot().sendingAttachments, false);
  }
});


test('410 expired attachment is a definite rejection and discards unsubmitted uploads', async () => {
  const f = createFixture(); conversation(f); await f.controller.pollOnce();
  const discarded = [];
  f.api.uploadAttachment = async (item, sessionId) => ({ uploadId: item.uploadId, sessionId, attachment: { name: item.name, bytes: 1, kind: 'file' } });
  f.api.discardAttachment = async (id, sessionId) => discarded.push({ id, sessionId });
  f.api.postMessage = async () => { throw new ClientError('HTTP_ERROR', 410); };
  const result = await f.controller.submitMessage('', [{ name: 'a.txt', data: Buffer.from('a'), kind: 'file' }]);
  assert.equal(result.status, 'rejected'); assert.equal(f.controller.pendingRequestId, null);
  assert.equal(discarded.length, 1); assert.equal(discarded[0].sessionId, 'session-a');
});

test('partial uploads are discarded after failure but bound unknown submissions are retained', async () => {
  for (const unknown of [false, true]) {
    const f = createFixture(); conversation(f); await f.controller.pollOnce();
    const attempted = []; const discarded = [];
    f.api.uploadAttachment = async (item, sessionId) => {
      attempted.push(item.uploadId);
      if (!unknown && attempted.length === 2) throw new ClientError('NETWORK_ERROR');
      return { uploadId: item.uploadId, sessionId, attachment: { name: item.name, kind: 'file', bytes: 1 } };
    };
    f.api.discardAttachment = async id => discarded.push(id);
    f.api.postMessage = async () => { throw new ClientError('NETWORK_ERROR'); };
    const operation = f.controller.submitMessage('', [1, 2].map(n => ({ name: n+'.txt', kind: 'file', data: Buffer.from('a') })));
    if (!unknown) {
      await assert.rejects(operation, /NETWORK_ERROR/);
      assert.deepEqual(discarded.sort(), attempted.sort()); assert.equal(f.controller.pendingRequestId, null);
    } else {
      assert.equal((await operation).status, 'uncertain'); assert.deepEqual(discarded, []);
      assert.ok(f.controller.pendingRequestId);
    }
  }
});

test('restored older reply messages precede the already present tail without resetting unrelated messages', () => {
  const f = createFixture(); f.controller.sessionId = 'session-a';
  f.controller.messages = [{ id: 'user', role: 'user', text: 'question', time: 1 },
    { id: 'tail', role: 'assistant', text: 'tail', time: 30 }, { id: 'next-user', role: 'user', text: 'next', time: 40 }];
  f.controller.mergeRecovery({ sessionId: 'session-a', requestId, reply: 'first\n\ntail', messages: [
    { id: 'first', role: 'assistant', text: 'first', time: 10 }, { id: 'middle', role: 'assistant', text: 'middle', time: 20 },
    { id: 'tail', role: 'assistant', text: 'tail', time: 30 }] });
  assert.deepEqual(f.controller.messages.map(x => x.id), ['user', 'first', 'middle', 'tail', 'next-user']);
});

test('legacy request completion replaces its own local echo with authoritative history', async () => {
  const f = createFixture(); await f.controller.pollOnce();
  const submitted = await f.controller.submitMessage('hello');
  f.api.getHistory = async () => ({ sessionId: 'session-a', messages: [
    { id: 'canonical-user', role: 'user', text: 'hello' }, { id: 'answer', role: 'assistant', text: 'reply' }] });
  f.api.getRequest = async () => ({ requestId: submitted.requestId, sessionId: 'session-a', status: 'completed', reply: 'reply', error: null });
  await f.controller.pollOnce();
  assert.deepEqual(f.controller.messages.map(x => x.id), ['canonical-user', 'answer']);
});

test('queued submission refuses its captured old Home after an earlier poll rotates', async () => {
  const f = createFixture(); conversation(f); await f.controller.pollOnce();
  let release; const gate = new Promise(resolve => { release = resolve; });
  const old = f.controller.sessionId;
  const rotate = f.controller.runExclusive(async () => { await gate; f.controller.sessionId = 'session-new'; });
  let uploads = 0; f.api.uploadAttachment = async () => { uploads++; };
  const pending = f.controller.runExclusive(() => f.controller.submitMessage('', [{name:'old.txt',kind:'file',data:Buffer.from('a')}], old));
  release(); await rotate;
  await assert.rejects(pending, /SESSION_CHANGED/); assert.equal(uploads, 0); assert.deepEqual(f.calls.post, []);
});
