const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.join(__dirname, '..');

test('window isolation, navigation policy and sandbox stay explicit', async () => {
  const main = await fs.readFile(path.join(root, 'main.cjs'), 'utf8');
  for (const setting of ['nodeIntegration: false', 'contextIsolation: true', 'sandbox: true',
    'webSecurity: true', 'webviewTag: false', 'devTools: false', "action: 'deny'"]) {
    assert.ok(main.includes(setting), setting);
  }
  assert.ok(main.includes("'will-navigate'"));
  assert.ok(main.includes('event.senderFrame === event.sender.mainFrame'));
  assert.ok(main.includes('event.senderFrame.url === entry.url'));
});

test('renderer has no key retrieval, direct network, HTML injection or node access', async () => {
  for (const name of ['chat.js', 'pet.js', 'settings.js', 'shared.js', 'markdown.js', 'attachments.js']) {
    const source = await fs.readFile(path.join(root, 'ui', name), 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|\beval\(|\bfetch\(|\brequire\(|localStorage|sessionStorage|Authorization|keyCiphertext/);
  }
  const preload = await fs.readFile(path.join(root, 'preload.cjs'), 'utf8');
  assert.doesNotMatch(preload, /getKey|readFile|\.key\b|shell|exec/);
  for (const name of ['chat.html', 'pet.html', 'settings.html']) {
    const source = await fs.readFile(path.join(root, 'ui', name), 'utf8');
    assert.ok(source.includes("connect-src 'none'"));
    assert.ok(source.includes("default-src 'none'"));
    assert.doesNotMatch(source, /unsafe-inline|unsafe-eval/);
  }
});

test('key entry is masked and file import is removed while main-process validation remains mandatory', async () => {
  const html = await fs.readFile(path.join(root, 'ui', 'settings.html'), 'utf8');
  assert.match(html, /id="api-key" type="password" required minlength="16" maxlength="4096" autocomplete="off"/);
  const main = await fs.readFile(path.join(root, 'main.cjs'), 'utf8');
  assert.ok(main.includes('const { baseUrl, key } = validateConnection(payload)'));
  assert.doesNotMatch(main, /selectKeyFile|KEY_SELECTION_CANCELLED/);
  assert.ok(main.includes('return { baseUrl };'));
  const preload = await fs.readFile(path.join(root, 'preload.cjs'), 'utf8');
  assert.ok(preload.includes("ipcRenderer.invoke('fish:configure', { baseUrl, key })"));
});

test('application icon is packaged and executable resource editing remains enabled', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.build.win.icon, 'assets/icon.png');
  assert.equal(manifest.build.win.signExecutable, false);
  assert.notEqual(manifest.build.win.signAndEditExecutable, false);
  assert.ok(manifest.build.files.includes('assets/**'));
  const icon = await fs.readFile(path.join(root, manifest.build.win.icon));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(icon.readUInt32BE(16) >= 256);
  assert.equal(icon.readUInt32BE(16), icon.readUInt32BE(20));
  assert.equal(icon.subarray(-8).toString('hex'), '49454e44ae426082');
  const main = await fs.readFile(path.join(root, 'main.cjs'), 'utf8');
  assert.ok(main.includes("await fs.access(path.join(__dirname, 'assets', 'icon.png'))"));
  assert.equal((main.match(/icon, webPreferences/g) || []).length, 2);
  assert.equal((main.match(/backgroundColor[^\n]*icon \}\)/g) || []).length, 2);
  assert.ok(main.includes('new WebContentsView({ webPreferences: { ...webPreferences, transparent: true } })'));
});

test('four fixed upstream animation assets, no upstream runtime dependency', async () => {
  const files = await fs.readdir(path.join(root, 'assets', 'webm'));
  assert.deepEqual(files.sort(), ['东张西望.webm', '写代码.webm', '原地小憩沉眠.webm', '工作状态-思考冒泡.webm'].sort());
  const { createHash } = require('node:crypto');
  const thinking = await fs.readFile(path.join(root, 'assets', 'webm', '工作状态-思考冒泡.webm'));
  assert.equal(createHash('sha256').update(thinking).digest('hex'), 'b4a36cfa28ea5d7089e362a01972c6e880297c6dcd0d39f1994efd889a3c1be5');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies, undefined);
  assert.deepEqual(Object.keys(manifest.devDependencies).sort(), ['electron', 'electron-builder']);
});
