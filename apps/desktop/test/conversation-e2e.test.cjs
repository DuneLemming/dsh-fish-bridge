const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { FishApi } = require('../src/api.cjs');
const { FishController } = require('../src/controller.cjs');

test('real bridge HTTP and desktop API synchronize DSH users, native receipts and recovered replies exactly once', async t => {
  const { createBridge } = await import('../../../packages/dsh-plugin/bridge.mjs');
  const { createTracker } = await import('../../../packages/dsh-plugin/tracker.mjs');
  const { createHttpServer } = await import('../../../packages/dsh-plugin/http.mjs');
  const { openStore } = await import('../../../packages/dsh-plugin/store.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'fish-full-conversation-'));
  const store = openStore(join(directory, 'bridge.sqlite'));
  const sessionId = `session-${randomUUID()}`;
  const agent = { session: { id: sessionId }, status: 'idle' };
  const events = []; const receipts = new Map(); const objects = new Map(); const prompts = [];
  let seq = 0; let currentTurn = 0; let bridge;
  const observe = (type, data) => {
    const event = { type, seq: ++seq, time: 1700000000000 + seq * 1000, data,
      ...(['user/message', 'assistant/message'].includes(type) ? { surfaceOp: 'append' } : {}) };
    events.push(event); bridge.observeEvent({ id: sessionId }, event);
  };
  const ctx = { agents: new Map([[sessionId, agent]]), logger: { error() {}, warn() {} },
    attachments: { imageLimits: { mediaTypes: ['image/png'], maxImageBytes: 10000, maxMessageImageBytes: 20000, maxImagesPerMessage: 4 },
      async readImage(ref) { return { ref, data: objects.get(ref.attachmentId) }; },
      async *readFileStream(ref) { yield objects.get(ref.attachmentId); } },
    fileUploads: { resolve(candidate, id) { return candidate === agent ? receipts.get(id) : undefined; },
      async uploadStream(input) { return upload('file', input); },
      async uploadImageStream(input) { return upload('image', input); } } };
  async function upload(kind, input) {
    const chunks = [];
    for await (const bytes of input.data) chunks.push(bytes);
    const data = Buffer.concat(chunks); const receiptId = randomUUID(); const attachmentId = randomUUID();
    const ref = { attachmentId, name: input.name, bytes: data.length,
      ...(kind === 'image' ? { mediaType: 'image/png', width: 2, height: 3 } : {}) };
    receipts.set(receiptId, { type: kind, attachment: ref }); objects.set(attachmentId, data);
    return { receiptId, [kind]: ref };
  }
  const adapter = { readHome: () => ({ sessionId }), getBusy: () => false, isBusy: () => false,
    validateText() {}, isHumanMessage: message => message.source.kind === 'user',
    isSessionCandidate: session => session.id === sessionId, async readSession() { return { events }; },
    async prepareSession() { return agent; }, async prepareUploadSession() { return agent; },
    async withSessionLock(fn) { return fn(); }, declareSource() {},
    async prompt(input) {
      prompts.push(input); const turn = ++currentTurn;
      observe('turn/start', { turn });
      const content = input.content.map(part => part.type === 'file' ? receipts.get(part.receiptId) : part);
      assert.ok(content.every(Boolean));
      observe('user/message', { id: `desktop-user-${turn}`, role: 'user', source: { kind: 'user', rpcId: input.rpcId }, content });
      for (const part of input.content) if (part.receiptId) receipts.delete(part.receiptId);
      observe('assistant/message', { turn, message: { id: `answer-${turn}`, role: 'assistant', content: [{ type: 'text', text: '已收到附件' }] } });
      observe('turn/end', { turn, reason: { kind: 'completed' } });
      return { accepted: true };
    } };
  bridge = createBridge(ctx, {}, adapter, store, createTracker(store, adapter));
  const key = `fish_${'a'.repeat(43)}`;
  const server = createHttpServer(bridge, store, key, ctx.logger);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    bridge.dispose(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve)); store.closeStore(); await rm(directory, { recursive: true, force: true });
  });
  const routes = [];
  const fetchLocal = (url, options) => {
    const parsed = new URL(url); routes.push(parsed.pathname);
    return fetch(`http://127.0.0.1:${server.address().port}${parsed.pathname}${parsed.search}`, options);
  };
  const api = new FishApi('https://example.test/fish/v1/', key, fetchLocal);
  const saved = [];
  const controller = new FishController(api, { saveProgress: async value => saved.push(value) }, null, () => {});
  t.after(() => controller.stopPolling());
  await controller.pollOnce();
  assert.equal(controller.getSnapshot().attachmentsSupported, true);
  observe('user/message', { id: 'from-dsh', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '从DSH发来的文字' }] });
  await controller.pollOnce();
  assert.deepEqual(controller.messages.map(message => message.id), ['from-dsh']);
  assert.equal(controller.getSnapshot().unreadCount, 0);
  const sent = await controller.submitMessage('', [{ name: 'image.png', kind: 'image', mediaType: 'image/png', data: Buffer.from('synthetic png bytes') },
    { name: 'report.txt', kind: 'file', data: Buffer.from('original file bytes') }]);
  assert.equal(sent.status, 'completed');
  await controller.pollOnce(); await controller.pollOnce();
  assert.deepEqual(controller.messages.map(message => message.id), ['from-dsh', 'desktop-user-1', 'answer-1']);
  assert.equal(prompts.length, 1);
  const user = controller.messages[1];
  assert.deepEqual(user.attachments.map(a => a.kind), ['image', 'file']);
  assert.equal((await api.readAttachment(user.id, 1, user.attachments[1])).data.toString(), 'original file bytes');
  assert.equal((await api.readAttachment(user.id, 0, user.attachments[0])).data.toString(), 'synthetic png bytes');
  assert.equal(controller.messages[2].text, '已收到附件');
  assert.equal(saved.at(-1).pendingRequestId, null);
  assert.ok(routes.includes('/fish/v1/conversation/events'));
  assert.ok(routes.includes('/fish/v1/conversation/messages'));
  // A reconfigured transport must handshake before it can advance the shared cursor.
  controller.api = new FishApi('https://example.test/fish/v1/', key, fetchLocal); controller.initialized = false;
  observe('user/message', { id: 'after-config', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '重配后也同步' }] });
  const before = routes.length;
  await controller.pollOnce();
  assert.equal(routes[before], '/fish/v1/status');
  assert.ok(controller.messages.some(message => message.id === 'after-config'));
});
