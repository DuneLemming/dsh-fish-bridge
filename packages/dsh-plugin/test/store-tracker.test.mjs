import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openStore, describeRequest } from '../store.mjs';
import { createTracker } from '../tracker.mjs';
import { hashText } from '../validation.mjs';

const sessionId = 'session-11111111-1111-4111-8111-111111111111';

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-store-test-'));
  const file = join(root, 'bridge.sqlite');
  const fixture = { file, store: openStore(file) };
  t.after(() => {
    fixture.store.closeStore();
    rmSync(root, { recursive: true, force: true });
  });
  return fixture;
}

function insertRequest(store, status = 'accepted') {
  const requestId = randomUUID();
  const record = { requestId, textHash: hashText('今天一起吃晚饭。'), sessionId, rpcId: `fish-desktop-${requestId}` };
  store.insertRequest(record);
  store.updateRequest(requestId, { status });
  return store.getRequest(requestId);
}

function createEvent(type, seq, data) {
  return { type, seq, surfaceOp: 'append', data };
}

function createUser(record, seq) {
  return createEvent('user/message', seq, {
    id: `user-${seq}`, role: 'user', source: { kind: 'user', rpcId: record.rpcId },
    content: [{ type: 'text', text: '今天一起吃晚饭。' }],
  });
}

function createAssistant(seq, turn, id, text) {
  return createEvent('assistant/message', seq, { turn, message: {
    id, role: 'assistant', content: [
      { type: 'reasoning', text: '内部思考秘密' },
      { type: 'text', text },
      { type: 'tool-call', name: 'readFile', input: { secret: '工具输入秘密' } },
      { type: 'tool-result', text: '工具输出秘密' },
    ],
  } });
}

function checkError(status, code) {
  return error => {
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  };
}

test('store 持久化只保存 textHash，重复 requestId 和 rpcId 不覆盖已有记录', t => {
  const { store, file } = createFixture(t);
  const record = insertRequest(store);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(Object.hasOwn(record, 'text'), false);
  assert.equal(JSON.stringify(record).includes('今天一起吃晚饭'), false);
  assert.throws(() => store.insertRequest({ ...record, textHash: hashText('另一个请求') }));
  assert.throws(() => store.insertRequest({ ...record, requestId: randomUUID() }));
  assert.deepEqual(store.getRequest(record.requestId), record);
  assert.deepEqual(store.getRpc(record.rpcId), record);
  assert.throws(() => store.updateRequest(randomUUID(), { status: 'completed' }), /request_missing/);
  assert.deepEqual(Object.keys(describeRequest(record)).sort(), ['error', 'reply', 'requestId', 'sessionId', 'status']);
});

test('store 重启将所有活动请求标记 uncertain，但保留终态和答复', t => {
  const fixture = createFixture(t);
  const records = ['submitting', 'accepted', 'running', 'completed', 'failed', 'uncertain'].map(status => insertRequest(fixture.store, status));
  fixture.store.updateRequest(records[3].requestId, { reply: '晚饭已经准备好了。' });
  fixture.store.appendEvent('event-1', { kind: 'status', sessionId, status: 'idle' });
  fixture.store.closeStore();
  fixture.store = openStore(fixture.file);
  for (const record of records.slice(0, 3)) {
    assert.equal(fixture.store.getRequest(record.requestId).status, 'uncertain');
    assert.equal(fixture.store.getRequest(record.requestId).error, 'bridge_restarted');
  }
  for (const record of records.slice(3)) assert.equal(fixture.store.getRequest(record.requestId).status, record.status);
  assert.equal(fixture.store.getRequest(records[3].requestId).reply, '晚饭已经准备好了。');
  assert.equal(fixture.store.hasActive(), false);
  assert.equal(fixture.store.listUnsettled().length, 4);
  assert.equal(fixture.store.readEvents(0, 10).events.length, 1);
});

test('store 事件去重并按返回 cursor 连续分页，不跳过未读事件', t => {
  const { store } = createFixture(t);
  assert.deepEqual(store.readEvents(0, 10), { events: [], cursor: 0 });
  for (let i = 0; i < 5; i++) store.appendEvent(`event-${i}`, { kind: 'assistant', text: `晚饭${i}` });
  store.appendEvent('event-2', { kind: 'assistant', text: '不能覆盖原消息' });
  const first = store.readEvents(0, 2);
  assert.equal(first.events.length, 2);
  assert.equal(first.cursor, first.events[1].id);
  assert.notEqual(first.cursor, store.getCursor());
  const second = store.readEvents(first.cursor, 2);
  const third = store.readEvents(second.cursor, 2);
  assert.deepEqual([...first.events, ...second.events, ...third.events].map(event => event.text), ['晚饭0', '晚饭1', '晚饭2', '晚饭3', '晚饭4']);
  assert.deepEqual(store.readEvents(third.cursor, 2), { events: [], cursor: third.cursor });
  assert.throws(() => store.readEvents(store.getCursor() + 1, 10), checkError(409, 'cursor_expired'));
});

test('store 过期 cursor 被拒绝，保留区间的边界 cursor 仍可读', t => {
  const { store } = createFixture(t);
  store.db.exec('BEGIN');
  try {
    for (let i = 0; i < 2005; i++) store.appendEvent(`event-${i}`, { kind: 'status', status: 'idle' });
    store.db.exec('COMMIT');
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
  const firstId = store.db.prepare('SELECT MIN(id) AS id FROM events').get().id;
  assert.ok(firstId > 1);
  assert.throws(() => store.readEvents(0, 10), checkError(409, 'cursor_expired'));
  assert.throws(() => store.readEvents(firstId - 2, 10), checkError(409, 'cursor_expired'));
  assert.equal(store.readEvents(firstId - 1, 1).events[0].id, firstId);
});

test('tracker 忽略背景回合结束，仅由 rpcId 绑定外围 turn 后收集助手正文', t => {
  const { store } = createFixture(t);
  const tracker = createTracker(store);
  const record = insertRequest(store);
  tracker.observeEvent(sessionId, createEvent('turn/start', 1, { turn: 40 }), true);
  tracker.observeEvent(sessionId, createAssistant(2, 40, 'background', '这是后台提醒。'), true);
  tracker.observeEvent(sessionId, createEvent('turn/end', 3, { turn: 40, reason: { kind: 'completed' } }), true);
  assert.equal(store.getRequest(record.requestId).status, 'accepted');
  assert.equal(store.getRequest(record.requestId).turn, null);
  assert.equal(store.getRequest(record.requestId).reply, '');
  tracker.observeEvent(sessionId, createEvent('turn/start', 4, { turn: 41 }), true);
  const user = createUser(record, 5);
  assert.equal(Object.hasOwn(user.data, 'turn'), false);
  tracker.observeEvent(sessionId, user, true);
  assert.equal(store.getRequest(record.requestId).status, 'running');
  assert.equal(store.getRequest(record.requestId).turn, 41);
  tracker.observeEvent(sessionId, createAssistant(6, 40, 'wrong-turn', '别的回合不能串入答复。'), true);
  tracker.observeEvent(sessionId, createAssistant(7, 41, 'answer-1', '先吃饭。'), true);
  tracker.observeEvent(sessionId, createAssistant(8, 41, 'answer-1', '先吃饭，再聊天。'), true);
  tracker.observeEvent(sessionId, createAssistant(9, 41, 'answer-2', '晚饭想吃什么？'), true);
  tracker.observeEvent(sessionId, createEvent('turn/end', 10, { turn: 40, reason: { kind: 'completed' } }), true);
  assert.equal(store.getRequest(record.requestId).status, 'running');
  tracker.observeEvent(sessionId, createEvent('turn/end', 11, { turn: 41, reason: { kind: 'completed' } }), true);
  const result = store.getRequest(record.requestId);
  assert.equal(result.status, 'completed');
  assert.equal(result.error, null);
  assert.equal(result.reply, '先吃饭，再聊天。\n\n晚饭想吃什么？');
  const events = store.readEvents(0, 100).events;
  const background = events.find(event => event.messageId === 'background');
  assert.equal(Object.hasOwn(background, 'requestId'), false);
  assert.equal(events.find(event => event.messageId === 'answer-2').requestId, record.requestId);
  assert.doesNotMatch(JSON.stringify(events), /内部思考秘密|工具输入秘密|工具输出秘密|今天一起吃晚饭/);
});

test('tracker 拒绝跨会话、未知 rpcId、非 append 和缺少外围 turn 的映射', t => {
  const { store } = createFixture(t);
  const tracker = createTracker(store);
  const record = insertRequest(store);
  tracker.observeEvent(sessionId, createUser(record, 1), true);
  assert.equal(store.getRequest(record.requestId).turn, null);
  const otherSession = `session-${randomUUID()}`;
  tracker.observeEvent(otherSession, createEvent('turn/start', 2, { turn: 1 }), true);
  tracker.observeEvent(otherSession, createUser(record, 3), true);
  tracker.observeEvent(sessionId, createEvent('turn/start', 4, { turn: 2 }), true);
  tracker.observeEvent(sessionId, createUser({ rpcId: 'unknown-rpc' }, 5), true);
  tracker.observeEvent(sessionId, { ...createUser(record, 6), surfaceOp: 'replace' }, true);
  assert.equal(store.getRequest(record.requestId).turn, null);
  tracker.observeEvent(sessionId, createUser(record, 7), true);
  tracker.observeEvent(sessionId, { ...createAssistant(8, 2, 'ignored', '替换事件不能当新回复。'), surfaceOp: 'replace' }, true);
  tracker.observeEvent(sessionId, createEvent('assistant/message', 9, { turn: 2, message: {
    id: 'reasoning-only', role: 'assistant', content: [{ type: 'reasoning', text: '不向客户端公开' }],
  } }), true);
  assert.equal(store.getRequest(record.requestId).turn, 2);
  assert.equal(store.getRequest(record.requestId).reply, '');
  assert.equal(store.readEvents(0, 100).events.some(event => event.kind === 'assistant'), false);
});

test('tracker claim 在 user/message 落盘前失败也能准确结算，拒绝跨会话领取', t => {
  const { store } = createFixture(t);
  const tracker = createTracker(store);
  const record = insertRequest(store);
  const message = createUser(record, 2).data;
  tracker.observeClaim('session-other', message, 7);
  assert.equal(store.getRequest(record.requestId).turn, null);
  tracker.observeClaim(sessionId, message, 8);
  assert.equal(store.getRequest(record.requestId).turn, 8);
  assert.throws(() => tracker.observeClaim(sessionId, message, 9), /claim_turn_conflict/);
  assert.equal(store.getRequest(record.requestId).turn, 8);
  tracker.observeEvent(sessionId, createEvent('turn/end', 3, { turn: 7, reason: { kind: 'completed' } }), true);
  assert.equal(store.getRequest(record.requestId).status, 'running');
  tracker.observeEvent(sessionId, createEvent('turn/end', 4, { turn: 8, reason: { kind: 'error' } }), true);
  assert.equal(store.getRequest(record.requestId).status, 'failed');
  assert.equal(store.getRequest(record.requestId).error, 'turn_error');
  tracker.observeClaim(sessionId, message, 9);
  assert.equal(store.getRequest(record.requestId).turn, 8);
});

for (const kind of ['error', 'aborted']) {
  test(`tracker ${kind} 回合进入 failed，保留已产生正文但不暴露内部错误`, t => {
    const { store } = createFixture(t);
    const tracker = createTracker(store);
    const record = insertRequest(store);
    tracker.observeEvent(sessionId, createEvent('turn/start', 1, { turn: 8 }), true);
    tracker.observeEvent(sessionId, createUser(record, 2), true);
    tracker.observeEvent(sessionId, createAssistant(3, 8, 'partial-answer', '先喝口水。'), true);
    tracker.observeEvent(sessionId, createEvent('turn/end', 4, { turn: 8, reason: { kind, error: { message: '宿主内部凭据秘密' } } }), true);
    const result = describeRequest(store.getRequest(record.requestId));
    assert.equal(result.status, 'failed');
    assert.equal(result.error, `turn_${kind}`);
    assert.equal(result.reply, '先喝口水。');
    assert.doesNotMatch(JSON.stringify(result), /宿主内部凭据秘密/);
  });
}

test('tracker 重启后回放完整回合可恢复 completed，不镜像旧事件且可重复回放', t => {
  const fixture = createFixture(t);
  const record = insertRequest(fixture.store, 'running');
  fixture.store.closeStore();
  fixture.store = openStore(fixture.file);
  assert.equal(fixture.store.getRequest(record.requestId).status, 'uncertain');
  const tracker = createTracker(fixture.store);
  const events = [
    createEvent('turn/start', 1, { turn: 5 }), createUser(record, 2),
    createAssistant(3, 5, 'recovered', '晚饭吃面吧。'),
    createEvent('turn/end', 4, { turn: 5, reason: { kind: 'completed' } }),
  ];
  tracker.reconcileSession(sessionId, events);
  tracker.reconcileSession(sessionId, events);
  assert.equal(fixture.store.getRequest(record.requestId).status, 'completed');
  assert.equal(fixture.store.getRequest(record.requestId).reply, '晚饭吃面吧。');
  assert.equal(fixture.store.getRequest(record.requestId).error, null);
  assert.equal(fixture.store.getCursor(), 0);
});

test('tracker 未看到结束的回放保持 uncertain，未匹配请求不被背景回合结算', t => {
  const { store } = createFixture(t);
  const tracker = createTracker(store);
  const matched = insertRequest(store, 'uncertain');
  const unmatched = insertRequest(store, 'uncertain');
  store.updateRequest(unmatched.requestId, { error: 'bridge_restarted' });
  tracker.reconcileSession(sessionId, [
    createEvent('turn/start', 1, { turn: 3 }),
    createEvent('turn/end', 2, { turn: 3, reason: { kind: 'completed' } }),
    createEvent('turn/start', 3, { turn: 4 }), createUser(matched, 4),
    createAssistant(5, 4, 'unfinished', '我正在准备晚饭。'),
  ]);
  assert.equal(store.getRequest(matched.requestId).status, 'uncertain');
  assert.equal(store.getRequest(matched.requestId).error, 'settlement_not_observed');
  assert.equal(store.getRequest(matched.requestId).reply, '我正在准备晚饭。');
  assert.equal(store.getRequest(unmatched.requestId).status, 'uncertain');
  assert.equal(store.getRequest(unmatched.requestId).error, 'bridge_restarted');
  assert.equal(store.getRequest(unmatched.requestId).turn, null);
  assert.equal(store.hasActive(), false);
});
