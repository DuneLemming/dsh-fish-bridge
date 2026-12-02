import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:http';
import { createBridge } from '../bridge.mjs';
import { createTracker } from '../tracker.mjs';
import { openStore } from '../store.mjs';
import { createHttpServer } from '../http.mjs';
import { MAX_FILE_BYTES } from '../uploads.mjs';
import { failRequest, hashText } from '../validation.mjs';

const key = `fish_${'a'.repeat(43)}`;
const sessionId = `session-${randomUUID()}`;
const errorIs = (status, code) => error => error.status === status && error.code === code;
const bytes = Buffer.from('synthetic test bytes');
const imageRef = { attachmentId: 'opaque-image', name: '照片.png', bytes: bytes.length, mediaType: 'image/png', width: 2, height: 3 };
const fileRef = { attachmentId: 'opaque-file', name: '笔记.txt', bytes: bytes.length };
const block = (kind, ref) => ({ type: kind, attachment: ref });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fish-v2-test-'));
  const file = join(dir, 'ledger.sqlite');
  const f = { file, home: sessionId, store: openStore(file), events: [], calls: { prompt: [], upload: [], source: [], guards: [], read: [] } };
  f.agent = { session: { id: sessionId }, status: 'idle' };
  const receipts = new Map();
  f.receipts = receipts;
  const ctx = f.ctx = {
    agents: new Map([[sessionId, f.agent]]), logger: { error() {}, warn() {} },
    attachments: {
      imageLimits: { maxImageBytes: 100, maxImagesPerMessage: 2, maxMessageImageBytes: 150, mediaTypes: ['image/png', 'image/jpeg'] },
      async readImage(ref) { f.calls.read.push(ref); return { ref, data: bytes }; },
      async *readFileStream(ref) { f.calls.read.push(ref); yield bytes; },
    },
    fileUploads: {
      resolve(agent, id) { const item = receipts.get(id); return item?.agent === agent ? item : undefined; },
      async uploadStream(input) { return upload('file', input); },
      async uploadImageStream(input) { return upload('image', input); },
    },
  };
  async function upload(kind, input) {
    f.calls.upload.push({ kind, input });
    let size = 0;
    for await (const chunk of input.data) { input.signal.throwIfAborted(); size += chunk.length; }
    const receiptId = randomUUID();
    const ref = { ...(kind === 'image' ? imageRef : fileRef), name: input.name, bytes: size };
    receipts.set(receiptId, { agent: f.agent, type: kind, attachment: ref });
    return { receiptId, [kind]: ref };
  }
  const adapter = f.adapter = {
    readHome() { return { sessionId: f.home }; },
    validateText(text) { f.calls.guards.push(text); if (text.includes('rewrite-secret')) failRequest(422, 'rewrite_blocked'); },
    isHumanMessage(message) { return message?.source?.kind === 'user' && !message.source.rpcId?.startsWith('wake-'); },
    isSessionCandidate(session) { return session.id === sessionId || session.id === f.home; },
    getBusy() { return f.agent.status !== 'idle'; }, isBusy(agent) { return agent.status !== 'idle'; },
    async readSession(id) { f.calls.read.push(id); return { events: f.events }; },
    async prepareSession() { return f.agent; }, async prepareUploadSession() { return f.agent; },
    async withSessionLock(fn) { return fn(); },
    declareSource(rpcId) { f.calls.source.push(rpcId); },
    async prompt(input) { f.calls.prompt.push(input); return { accepted: true }; },
  };
  f.tracker = createTracker(f.store, adapter);
  f.bridge = createBridge(ctx, { timeZone: 'Asia/Shanghai' }, adapter, f.store, f.tracker);
  f.headers = (kind = 'file', name = '笔记.txt') => ({ 'content-type': 'application/octet-stream', 'content-length': String(bytes.length),
    'x-fish-session-id': f.home, 'x-fish-filename': encodeURIComponent(name), 'x-fish-kind': kind,
    ...(kind === 'image' ? { 'x-fish-media-type': 'image/png' } : {}) });
  f.upload = async (kind = 'file', id = randomUUID(), data = [bytes], headers = f.headers(kind)) => {
    const result = await f.bridge.uploadAttachment(id, headers, data);
    return result.uploadId;
  };
  f.body = (attachments = [], text = 'hello') => ({ requestId: randomUUID(), sessionId: f.home, text, attachments });
  f.observe = event => { f.events.push(event); f.bridge.observeEvent({ id: f.home }, event); };
  t.after(() => { f.bridge.dispose(); f.store.closeStore(); rmSync(dir, { recursive: true, force: true }); });
  return f;
}

function user(seq, id, source, content, time = 123456789) {
  return { type: 'user/message', seq, time, surfaceOp: 'append', data: { id, role: 'user', source, content } };
}
function assistant(seq, id, turn, content, time = 123456790) {
  return { type: 'assistant/message', seq, time, surfaceOp: 'append', data: { turn, message: { id, role: 'assistant', content } } };
}
function turn(seq, number, end = false) {
  return { type: end ? 'turn/end' : 'turn/start', seq, data: { turn: number, ...(end ? { reason: { kind: 'completed' } } : {}) } };
}

test('未配置附件service明确禁用能力，v2纯文本仍可发送', async t => {
  const f = fixture(t);
  delete f.ctx.fileUploads;
  assert.deepEqual(f.bridge.getStatus().capabilities, { conversation: 2, attachments: null, desktopObservation: 1 });
  await assert.rejects(f.upload(), errorIs(503, 'attachments_unavailable'));
  assert.equal((await f.bridge.submitConversationMessage(f.body())).status, 'accepted');
});

test('v2同步所有人类与纯附件，稳定消息ID、event时间、bridge requestId且背景不泄漏', async t => {
  const f = fixture(t);
  const body = f.body();
  await f.bridge.submitConversationMessage(body);
  f.observe(turn(1, 8));
  f.observe(user(2, 'echo-id', { kind: 'user', rpcId: `fish-bridge-${body.requestId}` }, [{ type: 'text', text: 'hello' }]));
  const native = user(3, 'native-id', { kind: 'user', rpcId: 'native-not-a-uuid' }, [block('image', imageRef)]);
  f.observe(native);
  f.observe(native);
  f.observe(user(4, 'hidden', { kind: 'runtime-context' }, [{ type: 'text', text: 'context-secret' }]));
  f.observe(user(5, 'hidden-wake', { kind: 'user', rpcId: 'wake-123' }, [{ type: 'text', text: 'wake-secret' }]));
  f.observe(assistant(6, 'answer-id', 8, [block('file', fileRef), { type: 'reasoning', text: 'reason-secret' }]));
  f.observe(turn(7, 8, true));
  const history = await f.bridge.getConversationHistory();
  assert.deepEqual(history.messages.map(message => message.id), ['echo-id', 'native-id', 'answer-id']);
  assert.equal(history.messages[0].requestId, body.requestId);
  assert.equal(history.messages[0].time, 123456789);
  assert.equal(history.messages[1].requestId, undefined);
  assert.equal(history.messages[1].text, '');
  assert.deepEqual(history.messages[1].attachments, [{ kind: 'image', name: '照片.png', bytes: bytes.length, mediaType: 'image/png', width: 2, height: 3 }]);
  const events = f.store.readEvents(0, 100, true).events;
  assert.equal(events.filter(event => event.kind === 'user').length, 2);
  assert.equal(events.find(event => event.messageId === 'native-id').time, 123456789);
  const recovery = await f.bridge.getConversationRequest(body.requestId);
  assert.equal(recovery.status, 'completed');
  assert.equal(recovery.messages[0].id, 'answer-id');
  assert.deepEqual(recovery.messages[0], history.messages[2]);
  assert.doesNotMatch(JSON.stringify({ history, events, recovery }), /opaque-|context-secret|wake-secret|reason-secret|receiptId|rpcId/);
  assert.deepEqual((await f.bridge.getHistory()).messages, [{ id: 'echo-id', role: 'user', text: 'hello' }]);
});

test('v1过滤user和纯附件助手，空批仍按扫描行推进不跳过下一条assistant', t => {
  const f = fixture(t);
  f.store.appendEvent('user', { kind: 'user', messageId: 'human', text: 'private' });
  f.store.appendEvent('image', { kind: 'assistant', messageId: 'image', text: '', attachments: [{}], time: 1 });
  f.store.appendEvent('answer', { kind: 'assistant', messageId: 'answer', sessionId, text: 'answer', attachments: [], time: 2 });
  const first = f.store.readEvents(0, 2);
  assert.deepEqual(first.events, []);
  assert.equal(first.cursor, 2);
  assert.deepEqual(f.store.readEvents(first.cursor, 2).events, [{ id: 3, kind: 'assistant', messageId: 'answer', sessionId, text: 'answer' }]);
});

test('图片/文件原生receipt提交，纯附件允许，无source/Hostref泄漏；忙时上传不prompt', async t => {
  const f = fixture(t);
  f.agent.status = 'running';
  const image = await f.upload('image');
  const file = await f.upload();
  assert.equal(f.calls.prompt.length, 0);
  assert.equal(f.calls.source.length, 0);
  f.agent.status = 'idle';
  const body = f.body([image, file], '');
  assert.equal((await f.bridge.submitConversationMessage(body)).status, 'accepted');
  const input = f.calls.prompt[0];
  assert.equal(input.content.length, 2);
  assert.ok(input.content.every(item => item.type === 'file' && typeof item.receiptId === 'string'));
  assert.deepEqual(Object.keys(input.content[0]).sort(), ['receiptId', 'type']);
  f.receipts.clear();
  assert.equal((await f.bridge.submitConversationMessage(body)).status, 'accepted');
  assert.equal(f.calls.prompt.length, 1);
});

test('上传UUID同bytes幂等且不同内容/metadata冲突，严格basename与guard', async t => {
  const f = fixture(t);
  const id = randomUUID();
  await f.upload('file', id);
  await f.upload('file', id);
  assert.equal(f.calls.upload.length, 1);
  await assert.rejects(f.upload('file', id, [Buffer.alloc(bytes.length, 1)]), errorIs(409, 'upload_id_conflict'));
  await assert.rejects(f.upload('file', id, [bytes], f.headers('file', 'other.txt')), errorIs(409, 'upload_id_conflict'));
  for (const name of ['../secret', 'a/b', 'a\\b', '.', '..', 'a\r\nx', 'a\0x']) {
    await assert.rejects(f.upload('file', randomUUID(), [bytes], f.headers('file', name)), errorIs(400, 'invalid_filename'));
  }
  await assert.rejects(f.upload('file', randomUUID(), [bytes], f.headers('file', 'rewrite-secret.txt')), errorIs(422, 'rewrite_blocked'));
  await assert.rejects(f.bridge.submitConversationMessage(f.body([], 'rewrite-secret')), errorIs(422, 'rewrite_blocked'));
  assert.equal(f.calls.prompt.length, 0);
});

test('轮转/Session对象替换/撤销/TTL/重启token失效，已入账请求不重发', async t => {
  const f = fixture(t);
  const id = await f.upload();
  const body = f.body([id]);
  await f.bridge.submitConversationMessage(body);
  f.store.updateRequest(body.requestId, { status: 'uncertain' });
  f.receipts.clear();
  await assert.rejects(f.bridge.submitConversationMessage(f.body([id])), errorIs(410, 'attachment_expired'));
  assert.equal((await f.bridge.submitConversationMessage(body)).status, 'uncertain');
  const oldHome = f.home;
  f.home = `session-${randomUUID()}`;
  await assert.rejects(f.bridge.submitConversationMessage(f.body([id])), errorIs(410, 'attachment_expired'));
  await assert.rejects(f.upload('file', id), errorIs(410, 'attachment_expired'));
  await assert.rejects(f.bridge.submitConversationMessage({ ...f.body(), sessionId: oldHome }), errorIs(409, 'session_rotated'));
  f.home = oldHome;
  const fresh = await f.upload();
  const oldAgent = f.agent;
  f.agent = { ...f.agent, session: { id: sessionId } };
  f.ctx.agents.set(sessionId, f.agent);
  await assert.rejects(f.bridge.submitConversationMessage(f.body([fresh])), errorIs(410, 'attachment_expired'));
  f.agent = oldAgent;
  f.ctx.agents.set(sessionId, oldAgent);
  const expires = await f.upload();
  const originalNow = Date.now;
  Date.now = () => originalNow() + 31 * 60 * 1000;
  try { await assert.rejects(f.bridge.submitConversationMessage(f.body([expires])), errorIs(410, 'attachment_expired')); }
  finally { Date.now = originalNow; }
  f.bridge.dispose();
  f.store.closeStore();
  f.store = openStore(f.file);
  f.tracker = createTracker(f.store, f.adapter);
  f.bridge = createBridge(f.ctx, {}, f.adapter, f.store, f.tracker);
  assert.equal((await f.bridge.submitConversationMessage(body)).status, 'uncertain');
  assert.equal(f.calls.prompt.length, 1);
});

test('1001连续上传丢弃后LRU仅保留近期失效记录，不阻止新上传或改变持久请求幂等', async t => {
  const f = fixture(t);
  const acceptedId = await f.upload();
  const acceptedBody = f.body([acceptedId]);
  await f.bridge.submitConversationMessage(acceptedBody);
  f.store.updateRequest(acceptedBody.requestId, { status: 'completed' });
  f.receipts.clear(); // Host consumed the accepted request's receipt.
  const ids = [];
  for (let i = 0; i < 1001; i++) {
    const id = await f.upload();
    ids.push(id);
    assert.deepEqual(f.bridge.discardAttachment(id, { 'x-fish-session-id': f.home }), { removed: true });
    // Touch the oldest recent tombstone to distinguish LRU from FIFO eviction.
    if (i === 999) await assert.rejects(f.upload('file', ids[0]), errorIs(410, 'attachment_expired'));
  }
  await assert.rejects(f.upload('file', ids[0]), errorIs(410, 'attachment_expired'));
  await assert.rejects(f.upload('file', ids.at(-1)), errorIs(410, 'attachment_expired'));
  await assert.rejects(f.bridge.submitConversationMessage(f.body([ids[1]])), errorIs(410, 'attachment_expired'));
  await assert.rejects(f.bridge.submitConversationMessage(f.body([acceptedId])), errorIs(410, 'attachment_expired'));
  assert.equal((await f.bridge.submitConversationMessage(acceptedBody)).status, 'completed');
  assert.equal(f.calls.prompt.length, 1);
  const nativeUploads = f.calls.upload.length;
  assert.equal(await f.upload('file', ids[1], [Buffer.alloc(bytes.length, 42)]), ids[1]);
  assert.equal(f.calls.upload.length, nativeUploads + 1); // Evicted UUID requires a fresh native upload.
  f.bridge.discardAttachment(ids[1], { 'x-fish-session-id': f.home });
  for (let i = 0; i < 5; i++) assert.ok(await f.upload());
  await assert.rejects(f.upload(), errorIs(413, 'attachment_batch_too_large'));
  assert.equal((await f.bridge.submitConversationMessage(acceptedBody)).status, 'completed');
  assert.equal(f.calls.prompt.length, 1);
});

test('TTL与Host消费回收活token配额，近期过期UUID重传仍410', async t => {
  const f = fixture(t);
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(await f.upload());
  const originalNow = Date.now;
  let fresh;
  Date.now = () => originalNow() + 31 * 60 * 1000;
  try {
    fresh = await f.upload();
    await assert.rejects(f.upload('file', ids[0]), errorIs(410, 'attachment_expired'));
  } finally { Date.now = originalNow; }
  await assert.rejects(f.bridge.submitConversationMessage(f.body([ids[0]])), errorIs(410, 'attachment_expired'));
  f.receipts.clear();
  assert.ok(await f.upload());
  await assert.rejects(f.upload('file', fresh), errorIs(410, 'attachment_expired'));
  assert.equal(f.calls.prompt.length, 0);
});

test('提交hash包含session和ordered tokens，禁裸receipt/ref/路径/空消息', async t => {
  const f = fixture(t);
  const ids = [await f.upload(), await f.upload()];
  const body = f.body(ids);
  await f.bridge.submitConversationMessage(body);
  for (const patch of [{ text: 'changed' }, { attachments: [...ids].reverse() }, { sessionId: `session-${randomUUID()}` }]) {
    await assert.rejects(f.bridge.submitConversationMessage({ ...body, ...patch }), errorIs(409, 'request_id_conflict'));
  }
  for (const invalid of [{ ...f.body(), content: [] }, { ...f.body(), attachments: [{ receiptId: 'host' }] },
    { ...f.body(), attachments: ['/etc/passwd'] }, f.body([], ' '), { ...f.body(), sessionId: undefined }, f.body([ids[0], ids[0]])]) {
    await assert.rejects(f.bridge.submitConversationMessage(invalid), errorIs(400, 'invalid_message'));
  }
  assert.equal(f.calls.prompt.length, 1);
});

test('已知Host附件拒绝failed+422，未知异常uncertain且任何重复都零重发', async t => {
  for (const known of [true, false]) {
    const f = fixture(t);
    const id = await f.upload();
    let calls = 0;
    f.adapter.prompt = async () => { calls++; throw Object.assign(new Error('host-secret-path'), known ?
      { isDSHRemoteError: true, code: 'session/attachment-invalid', details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } } : {}); };
    const body = f.body([id]);
    if (known) await assert.rejects(f.bridge.submitConversationMessage(body), errorIs(422, 'attachment_rejected'));
    else assert.equal((await f.bridge.submitConversationMessage(body)).status, 'uncertain');
    const repeated = await f.bridge.submitConversationMessage(body);
    assert.equal(repeated.status, known ? 'failed' : 'uncertain');
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify(repeated), /host-secret/);
  }
});

test('上传字节限额/host image限额/预留并发quota/取消并清理，无wake', async t => {
  const f = fixture(t);
  await assert.rejects(f.upload('file', randomUUID(), [bytes], { ...f.headers(), 'content-length': String(MAX_FILE_BYTES + 1) }), errorIs(413, 'attachment_too_large'));
  await assert.rejects(f.upload('image', randomUUID(), [bytes], { ...f.headers('image'), 'content-length': '101' }), errorIs(413, 'attachment_too_large'));
  await assert.rejects(f.upload('image', randomUUID(), [Buffer.alloc(101)], { ...f.headers('image'), 'content-length': undefined }), errorIs(413, 'attachment_too_large'));
  await assert.rejects(f.upload('file', randomUUID(), [bytes], { ...f.headers(), 'content-length': '1' }), errorIs(400, 'upload_incomplete'));
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  async function* slow() { await waiting; yield bytes; }
  const controller = new AbortController();
  const active = f.bridge.uploadAttachment(randomUUID(), { ...f.headers(), 'content-length': undefined }, slow(), controller.signal);
  await assert.rejects(f.upload(), errorIs(413, 'attachment_batch_too_large'));
  assert.throws(() => f.bridge.beginConfiguration(), errorIs(409, 'pending_requests'));
  controller.abort();
  release();
  await assert.rejects(active, errorIs(408, 'upload_cancelled'));
  assert.ok(await f.upload());
  assert.equal(f.calls.prompt.length, 0);
  assert.equal(f.calls.source.length, 0);
});

test('图片消息count与源字节总量取host限额，预收最多5件', async t => {
  const f = fixture(t);
  const ids = [await f.upload('image'), await f.upload('image'), await f.upload('image')];
  await assert.rejects(f.bridge.submitConversationMessage(f.body(ids)), errorIs(413, 'attachment_batch_too_large'));
  f.ctx.attachments.imageLimits.maxImagesPerMessage = 5;
  f.ctx.attachments.imageLimits.maxMessageImageBytes = 30;
  await assert.rejects(f.bridge.submitConversationMessage(f.body(ids)), errorIs(413, 'attachment_batch_too_large'));
  await f.upload(); await f.upload();
  await assert.rejects(f.upload(), errorIs(413, 'attachment_batch_too_large'));
  assert.equal(f.calls.prompt.length, 0);
});

test('附件只能当前可见message/index取native ref，摘要错误/超限/轮转在响应前失败', async t => {
  const f = fixture(t);
  f.events = [user(1, 'hidden', { kind: 'runtime-context' }, [block('file', fileRef)]),
    user(2, 'human', { kind: 'user' }, [block('file', fileRef), block('image', imageRef)])];
  assert.deepEqual((await f.bridge.readAttachment('human', 0)).data, bytes);
  assert.deepEqual((await f.bridge.readAttachment('human', 1)).data, bytes);
  for (const [id, index] of [['hidden', 0], ['opaque-file', 0], ['human', 2], ['/etc/passwd', 0]]) {
    await assert.rejects(f.bridge.readAttachment(id, index), errorIs(404, 'attachment_not_found'));
  }
  f.ctx.attachments.readFileStream = async function* () { yield bytes; throw new Error('digest mismatch secret'); };
  await assert.rejects(f.bridge.readAttachment('human', 0), errorIs(503, 'attachment_unavailable'));
  f.events[1].data.content[0].attachment = { ...fileRef, bytes: MAX_FILE_BYTES + 1 };
  await assert.rejects(f.bridge.readAttachment('human', 0), errorIs(413, 'attachment_too_large'));
  f.events[1].data.content[0].attachment = fileRef;
  f.ctx.attachments.readFileStream = async function* () { yield Buffer.alloc(MAX_FILE_BYTES + 1); };
  await assert.rejects(f.bridge.readAttachment('human', 0), errorIs(413, 'attachment_too_large'));
  f.ctx.attachments.readFileStream = async function* () { yield bytes; f.home = `session-${randomUUID()}`; };
  await assert.rejects(f.bridge.readAttachment('human', 0), errorIs(409, 'session_rotated'));
});

test('旧SQLite schema迁移保留台账，恢复只按请求turn不按相同正文猜', async t => {
  const f = fixture(t);
  f.store.closeStore();
  const db = new DatabaseSync(f.file);
  db.exec('DROP TABLE requests; CREATE TABLE requests (requestId TEXT PRIMARY KEY,textHash TEXT NOT NULL,sessionId TEXT NOT NULL,rpcId TEXT NOT NULL UNIQUE,status TEXT NOT NULL,turn INTEGER,reply TEXT NOT NULL,error TEXT,createdAt INTEGER NOT NULL)');
  const id = randomUUID();
  db.prepare('INSERT INTO requests VALUES (?,?,?,?,?,?,?,?,?)').run(id, hashText('x'), sessionId, `fish-desktop-${id}`, 'completed', 7, 'same', null, Date.now());
  db.close();
  f.store = openStore(f.file);
  f.tracker = createTracker(f.store, f.adapter);
  f.bridge = createBridge(f.ctx, {}, f.adapter, f.store, f.tracker);
  f.events = [assistant(1, 'wrong', 6, [{ type: 'text', text: 'same' }]),
    assistant(2, 'right', 7, [{ type: 'text', text: 'same' }], 987), assistant(3, 'wrong2', 8, [{ type: 'text', text: 'same' }])];
  const result = await f.bridge.getConversationRequest(id);
  assert.deepEqual(result.messages.map(message => message.id), ['right']);
  assert.equal(result.messages[0].time, 987);
  assert.equal(result.reply, 'same');
  assert.deepEqual(Object.keys(f.bridge.getRequest(id)).sort(), ['error', 'reply', 'requestId', 'sessionId', 'status']);
});

async function serverFixture(t) {
  const f = fixture(t);
  const server = createHttpServer(f.bridge, f.store, key, f.ctx.logger);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  f.port = server.address().port;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return f;
}
function http(f, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: f.port, method, path, headers: { authorization: `Bearer ${key}`, ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, data: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end(body);
  });
}

test('未完成上传即时取消释放slot，上传期间轮换/卸载不能mint token', async t => {
  const f = fixture(t);
  const controller = new AbortController();
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const never = { [Symbol.asyncIterator]() { return this; }, next() { entered(); return new Promise(() => {}); }, return() { return Promise.resolve({ done: true }); } };
  const pending = f.bridge.uploadAttachment(randomUUID(), f.headers(), never, controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(pending, errorIs(408, 'upload_cancelled'));
  assert.ok(await f.upload());
  async function* rotates() { yield bytes; f.home = `session-${randomUUID()}`; }
  await assert.rejects(f.bridge.uploadAttachment(randomUUID(), f.headers(), rotates()), errorIs(409, 'session_rotated'));
  f.home = sessionId;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  async function* slow() { await wait; yield bytes; }
  const active = f.bridge.uploadAttachment(randomUUID(), f.headers(), slow());
  f.bridge.dispose();
  release();
  await assert.rejects(active, errorIs(408, 'upload_cancelled'));
  assert.equal(f.calls.prompt.length, 0);
});

test('旧事件v2补null时间/空附件，原始v1形状保持且长回合恢复全部消息', async t => {
  const f = fixture(t);
  f.store.appendEvent('legacy', { kind: 'assistant', sessionId, messageId: 'legacy-id', text: 'same' });
  const old = f.store.readEvents(0, 1).events[0];
  const upgraded = f.store.readEvents(0, 1, true).events[0];
  assert.equal(Object.hasOwn(old, 'time'), false);
  assert.equal(upgraded.time, null);
  assert.deepEqual(upgraded.attachments, []);
  const id = randomUUID();
  f.store.insertRequest({ requestId: id, textHash: hashText('x'), sessionId, rpcId: `fish-bridge-${id}` });
  f.store.updateRequest(id, { status: 'completed', turn: 9, reply: 'same' });
  f.events = Array.from({ length: 105 }, (_, i) => assistant(i, `reply-${i}`, 9, [{ type: 'text', text: 'same' }]));
  assert.equal((await f.bridge.getConversationHistory()).messages.length, 100);
  assert.equal((await f.bridge.getConversationRequest(id)).messages.length, 105);
});

test('HTTP断流取消native upload，二进制并发上限与chunked超限返回明确413', async t => {
  const f = await serverFixture(t);
  const promises = [];
  const connections = [];
  for (let i = 0; i < 2; i++) {
    promises.push(new Promise(resolve => {
      const req = request({ host: '127.0.0.1', port: f.port, method: 'POST', path: `/fish/v1/attachments/${randomUUID()}`,
        headers: { authorization: `Bearer ${key}`, ...f.headers(), 'content-length': '100' } });
      req.on('error', () => resolve());
      req.on('close', resolve);
      req.write('x');
      connections.push(req);
    }));
  }
  // A loopback request provides a scheduling barrier while the two bodies remain incomplete.
  await http(f, '/fish/v1/status');
  const third = await http(f, `/fish/v1/attachments/${randomUUID()}`, { method: 'POST', headers: f.headers(), body: bytes });
  assert.equal(third.status, 429);
  connections.forEach(req => req.destroy());
  await Promise.all(promises);
  await new Promise(resolve => setImmediate(resolve));
  const headers = { ...f.headers('image') }; delete headers['content-length'];
  const tooLarge = await http(f, `/fish/v1/attachments/${randomUUID()}`, { method: 'POST', headers, body: Buffer.alloc(101) });
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(JSON.parse(tooLarge.data), { error: 'attachment_too_large' });
  const good = await http(f, `/fish/v1/attachments/${randomUUID()}`, { method: 'POST', headers: f.headers(), body: bytes });
  assert.equal(good.status, 201);
  assert.equal(f.calls.prompt.length, 0);
});

test('DELETE暂存token回收quota幂等、拒绝跨Home/已bound，可取消仍在上传', async t => {
  const f = await serverFixture(t);
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(await f.upload());
  await assert.rejects(f.upload(), errorIs(413, 'attachment_batch_too_large'));
  const remove = (id, headers = { 'x-fish-session-id': f.home }) => http(f, `/fish/v1/attachments/${id}`, { method: 'DELETE', headers });
  assert.equal((await remove(ids[0], { 'x-fish-session-id': f.home, authorization: 'invalid' })).status, 401);
  assert.equal((await remove(ids[0], { 'x-fish-session-id': f.home, origin: 'null' })).status, 403);
  assert.equal((await remove(ids[0], {})).status, 400);
  assert.deepEqual(JSON.parse((await remove(randomUUID())).data), { removed: false });
  assert.deepEqual(JSON.parse((await remove(ids[0])).data), { removed: true });
  assert.deepEqual(JSON.parse((await remove(ids[0])).data), { removed: false });
  assert.ok(await f.upload());
  await assert.rejects(f.upload('file', ids[0]), errorIs(410, 'attachment_expired'));
  const body = f.body([ids[1]]);
  await f.bridge.submitConversationMessage(body);
  const bound = await remove(ids[1]);
  assert.equal(bound.status, 409);
  assert.deepEqual(JSON.parse(bound.data), { error: 'attachment_bound' });
  f.home = `session-${randomUUID()}`;
  assert.equal((await remove(ids[2])).status, 409);
  f.home = sessionId;
  for (const id of ids.slice(2)) await remove(id);
  const uploadId = randomUUID();
  let entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const stuck = { [Symbol.asyncIterator]() { return this; }, next() { entered(); return new Promise(() => {}); }, return() { return Promise.resolve({ done: true }); } };
  const pending = f.bridge.uploadAttachment(uploadId, f.headers(), stuck);
  await ready;
  const rejected = assert.rejects(pending, errorIs(408, 'upload_cancelled'));
  assert.deepEqual(JSON.parse((await remove(uploadId)).data), { removed: true });
  await rejected;
  assert.equal(f.calls.prompt.length, 1);
});

test('HTTP新路由鉴权/Origin/二进制响应安全/独立上传body上限/错误脱敏', async t => {
  const f = await serverFixture(t);
  f.events = [user(1, 'native', { kind: 'user' }, [block('file', { ...fileRef, name: 'a\";bad.html' }), block('image', imageRef)])];
  const paths = ['/fish/v1/conversation/history', '/fish/v1/conversation/events?after=0&limit=100',
    `/fish/v1/conversation/messages/${randomUUID()}`, '/fish/v1/conversation/messages/native/attachments/0', `/fish/v1/attachments/${randomUUID()}`];
  for (const path of paths) {
    assert.equal((await http(f, path, { headers: { authorization: 'invalid' } })).status, 401);
    assert.equal((await http(f, path, { headers: { origin: 'null' } })).status, 403);
  }
  const downloaded = await http(f, '/fish/v1/conversation/messages/native/attachments/0');
  assert.equal(downloaded.status, 200);
  assert.deepEqual(downloaded.data, bytes);
  assert.equal(downloaded.headers['content-type'], 'application/octet-stream');
  assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');
  assert.match(downloaded.headers['content-disposition'], /attachment; filename="attachment"; filename\*=UTF-8''a%22%3Bbad.html/);
  assert.equal((await http(f, '/fish/v1/conversation/messages/native/attachments/1')).headers['content-type'], 'image/png');
  const id = randomUUID();
  const payload = Buffer.alloc(25000);
  const uploaded = await http(f, `/fish/v1/attachments/${id}`, { method: 'POST', body: payload, headers: { ...f.headers(), 'content-length': String(payload.length) } });
  assert.equal(uploaded.status, 201);
  assert.equal(JSON.parse(uploaded.data).uploadId, id);
  assert.doesNotMatch(uploaded.data.toString(), /receiptId|attachmentId|opaque-/);
  const body = f.body([id], '');
  const accepted = await http(f, '/fish/v1/conversation/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(accepted.status, 202);
  assert.deepEqual(JSON.parse(accepted.data).messages, []);
  f.ctx.attachments.readFileStream = async function* () { yield bytes; throw new Error('/private/secret'); };
  const denied = await http(f, '/fish/v1/conversation/messages/native/attachments/0');
  assert.equal(denied.status, 503);
  assert.deepEqual(JSON.parse(denied.data), { error: 'attachment_unavailable' });
});
