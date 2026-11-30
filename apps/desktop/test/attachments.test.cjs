const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AttachmentDraft, readChosenFiles } = require('../src/attachments.cjs');
const { ATTACHMENT_LIMIT } = require('../src/contract.cjs');

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-attachment-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('draft preserves original bytes and exposes only metadata and bounded image preview', () => {
  const draft = new AttachmentDraft(() => 'data:image/png;base64,cHJldmlldw==');
  draft.bind('endpoint:session-a');
  const data = Buffer.from('original bytes');
  draft.add([{ name: 'image.png', data }, { name: 'report.pdf', data: new Uint8Array([1, 2, 3]) }]);
  data.fill(0);
  assert.equal(draft.items[0].data.toString(), 'original bytes');
  const snapshot = draft.snapshot();
  assert.equal(snapshot[0].kind, 'image');
  assert.ok(snapshot[0].previewUrl.startsWith('data:image/png;'));
  assert.equal(snapshot[1].kind, 'file');
  assert.equal(snapshot[0].data, undefined);
  assert.equal(snapshot[0].path, undefined);
  draft.remove(snapshot[0].id);
  assert.equal(draft.items.length, 1);
  draft.bind('endpoint:session-b');
  assert.equal(draft.items.length, 0);
});

test('invalid names and count/byte limits reject atomically', () => {
  const draft = new AttachmentDraft();
  draft.add([{ name: 'keep.txt', data: Buffer.from('keep') }]);
  for (const name of ['../secret', 'a/b', 'a\\b', '.', '..', '', 'bad\0name']) {
    assert.throws(() => draft.add([{ name, data: Buffer.alloc(0) }]), /ATTACHMENT_INVALID/);
  }
  assert.throws(() => draft.add(Array(5).fill({ name: 'a', data: Buffer.alloc(0) })), /ATTACHMENT_LIMIT/);
  assert.throws(() => draft.add([{ name: 'large', data: Buffer.alloc(ATTACHMENT_LIMIT) }]), /ATTACHMENT_TOO_LARGE/);
  assert.throws(() => draft.add([{ name: 'new.txt', data: Buffer.alloc(1) }, { name: 'bad', data: 'not bytes' }]), /ATTACHMENT_INVALID/);
  assert.deepEqual(draft.items.map(item => item.name), ['keep.txt']);
});

test('native selection reads regular files only, never links or directories', async t => {
  const root = await directory(t);
  const file = path.join(root, 'report.txt');
  await fs.writeFile(file, 'hello');
  const values = await readChosenFiles([file]);
  assert.equal(values[0].name, 'report.txt');
  assert.equal(values[0].data.toString(), 'hello');
  assert.equal(values[0].path, undefined);
  await assert.rejects(readChosenFiles([root]), /ATTACHMENT_INVALID/);
  if (process.platform !== 'win32') {
    const link = path.join(root, 'link.txt'); await fs.symlink(file, link);
    await assert.rejects(readChosenFiles([link]), /ATTACHMENT_INVALID/);
  }
  const large = path.join(root, 'large'); const handle = await fs.open(large, 'wx');
  await handle.truncate(ATTACHMENT_LIMIT + 1); await handle.close();
  await assert.rejects(readChosenFiles([large]), /ATTACHMENT_TOO_LARGE/);
});
