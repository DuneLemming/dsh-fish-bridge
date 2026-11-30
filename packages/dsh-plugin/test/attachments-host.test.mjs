import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createBridge } from '../bridge.mjs';
import { createTracker } from '../tracker.mjs';
import { openStore } from '../store.mjs';

const installDir = process.env.DSH_INSTALL_DIR;

test('真实rc.5 FileUploads+LocalAttachmentStore合成流/receipt/image/retire契约，无模型或真实文件', {
  skip: !installDir || !isAbsolute(installDir) ? '需要已安装DSH_INSTALL_DIR；不安装依赖' : false,
}, async t => {
  const require = createRequire(join(installDir, 'package.json'));
  const load = name => import(pathToFileURL(require.resolve(name)).href);
  assert.equal(require('@deepseek-ai/dsh/package.json').version, '0.2.2-rc.5');
  const { Context } = await load('@deepseek-ai/cordis');
  const { FileUploads } = await load('@deepseek-ai/dsh-client-file-upload');
  const { LocalAttachmentStore } = await load('@deepseek-ai/dsh-attachment-local');
  const localRequire = createRequire(require.resolve('@deepseek-ai/dsh-attachment-local'));
  const sharp = localRequire('sharp');
  const directory = mkdtempSync(join(tmpdir(), 'fish-native-attachments-'));
  const ctx = new Context();
  const sessionId = `session-${randomUUID()}`;
  const agent = { id: sessionId, session: { id: sessionId, header: { origin: 'user' } } };
  const agents = new Map([[sessionId, agent]]);
  ctx.provide('agents', agents);
  ctx.provide('commands', { registerFileReceiptResolver() { return () => {}; } });
  ctx.provide('connection', { fetch: { register() { return () => {}; } } });
  await ctx.plugin(LocalAttachmentStore, { dshHome: directory });
  await ctx.plugin(FileUploads);
  const store = openStore(join(directory, 'bridge.sqlite'));
  let events = [];
  const calls = [];
  const adapter = {
    readHome: () => ({ sessionId }), validateText() {}, isHumanMessage: message => message.source?.kind === 'user',
    isBusy: () => false, getBusy: () => false, async prepareSession() { return agent; }, async prepareUploadSession() { return agent; },
    async readSession() { return { events }; }, async withSessionLock(fn) { return fn(); }, declareSource() {},
    async prompt(input) {
      calls.push(input);
      // This is the same native admission boundary as SessionController, without followup/model execution.
      const admission = input.content.map(part => part.type === 'file' ? ctx.fileUploads.resolve(agent, part.receiptId) : part);
      assert.ok(admission.every(Boolean));
      const native = await ctx.attachments.admitPromptContent(admission);
      assert.deepEqual(native.map(part => part.type), ['image', 'file']);
      const binding = ctx.fileUploads.bindPrompt(agent, input.content.map(part => part.receiptId), input.rpcId);
      binding.commit();
      binding[Symbol.dispose]();
      events = [{ type: 'user/message', seq: 1, time: 123, surfaceOp: 'append',
        data: { id: 'native-message', role: 'user', source: { kind: 'user', rpcId: input.rpcId }, content: native } }];
      ctx.emit('session/event', agent.session, events[0]);
      return { accepted: true };
    },
  };
  const host = { agents, fileUploads: ctx.fileUploads, attachments: ctx.attachments, logger: { warn() {}, error() {} } };
  const bridge = createBridge(host, {}, adapter, store, createTracker(store, adapter));
  t.after(async () => { bridge.dispose(); store.closeStore(); await ctx.fiber.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const png = await sharp({ create: { width: 2, height: 3, channels: 3, background: '#336699' } }).png().toBuffer();
  const text = Buffer.from('synthetic native stream test');
  async function upload(kind, data, name) {
    const uploadId = randomUUID();
    const result = await bridge.uploadAttachment(uploadId, { 'content-type': 'application/octet-stream',
      'content-length': String(data.length), 'x-fish-session-id': sessionId, 'x-fish-kind': kind,
      'x-fish-filename': encodeURIComponent(name), ...(kind === 'image' ? { 'x-fish-media-type': 'image/png' } : {}) },
    [data.subarray(0, 2), data.subarray(2)]);
    assert.equal(result.attachment.kind, kind);
    assert.doesNotMatch(JSON.stringify(result), /receiptId|attachmentId/);
    return result.uploadId;
  }
  const image = await upload('image', png, '合成图.png');
  const file = await upload('file', text, '合成文件.txt');
  const body = { requestId: randomUUID(), sessionId, text: '', attachments: [image, file] };
  assert.equal((await bridge.submitConversationMessage(body)).status, 'accepted');
  assert.ok(calls[0].content.every(part => part.type === 'file'));
  assert.ok(calls[0].content.every(part => ctx.fileUploads.resolve(agent, part.receiptId) === undefined));
  assert.equal((await bridge.submitConversationMessage(body)).status, 'accepted');
  assert.equal(calls.length, 1);
  assert.deepEqual((await bridge.readAttachment('native-message', 1)).data, text);
  const imageData = await bridge.readAttachment('native-message', 0);
  assert.equal(imageData.attachment.width, 2);
  assert.equal(imageData.attachment.height, 3);
  assert.equal((await sharp(imageData.data).metadata()).format, 'png');
  await assert.rejects(upload('image', text, 'fake.png'), { status: 422, code: 'attachment_rejected' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(ctx.fileUploads.uploadStream({ sessionId, data: [text], signal: controller.signal, name: 'cancel.txt' }));
  const staged = await ctx.fileUploads.uploadStream({ sessionId, data: [text], name: 'session.txt' });
  assert.equal(ctx.fileUploads.resolve({ ...agent, session: { ...agent.session } }, staged.receiptId), undefined);
  ctx.emit('session/disposed', agent.session);
  assert.equal(ctx.fileUploads.resolve(agent, staged.receiptId), undefined);
});
