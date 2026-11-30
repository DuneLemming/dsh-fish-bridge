const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ClientStore, requireEncryption } = require('../src/store.cjs');

function createEncryption() {
  return { isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`encrypted:${Buffer.from(value).toString('base64')}`),
    decryptString: buffer => Buffer.from(buffer.toString().slice(10), 'base64').toString() };
}

test('no insecure platform or unavailable-encryption fallback', () => {
  assert.throws(() => requireEncryption(createEncryption(), 'linux'), /ENCRYPTION_UNAVAILABLE/);
  assert.throws(() => requireEncryption({ isEncryptionAvailable: () => false }, 'win32'), /ENCRYPTION_UNAVAILABLE/);
});

test('explicit missing-config setup; ciphertext only and decryption failures surfaced', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const encryption = createEncryption();
  const store = new ClientStore(directory, encryption, 'win32');
  assert.equal(await store.loadConfig(), null);
  const key = 'test-secret-with-16-characters';
  await store.saveConfig('https://api.example.test/fish/v1/', key);
  const file = await fs.readFile(path.join(directory, 'connection.json'), 'utf8');
  assert.equal(file.includes(key), false);
  assert.deepEqual(Object.keys(JSON.parse(file)).sort(), ['baseUrl', 'keyCiphertext', 'version']);
  assert.equal((await store.loadConfig()).key, key);
  encryption.decryptString = () => { throw new Error('DPAPI failure'); };
  await assert.rejects(store.loadConfig(), /DECRYPTION_FAILED/);
});

test('corrupt config is never silently replaced by setup', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, createEncryption(), 'win32');
  await fs.writeFile(path.join(directory, 'connection.json'), 'not json');
  await assert.rejects(store.loadConfig(), /STORAGE_INVALID/);
});

test('missing preferences explicitly initialize light and medium once with an atomic write', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const preferencesDirectory = path.join(directory, 'first-use');
  const store = new ClientStore(preferencesDirectory, null, 'linux');
  const file = path.join(preferencesDirectory, 'preferences.json');
  assert.deepEqual(await store.loadPreferences(), { version: 2, theme: 'light', fontSize: 'medium' });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { version: 2, theme: 'light', fontSize: 'medium' });
  assert.deepEqual(await fs.readdir(preferencesDirectory), ['preferences.json']);
  for (const theme of ['light', 'dark']) {
    for (const fontSize of ['small', 'medium', 'large']) {
      const expected = { version: 2, theme, fontSize };
      assert.deepEqual(await store.savePreferences(theme, fontSize), expected);
      const restarted = new ClientStore(preferencesDirectory, null, 'linux');
      assert.deepEqual(await restarted.loadPreferences(), expected);
      assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), expected);
      assert.deepEqual(await fs.readdir(preferencesDirectory), ['preferences.json']);
    }
  }
});

test('v1 preferences migrate atomically to v2 while preserving the selected theme', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, null, 'linux');
  const file = path.join(directory, 'preferences.json');
  for (const theme of ['light', 'dark']) {
    await fs.writeFile(file, JSON.stringify({ version: 1, theme }));
    const expected = { version: 2, theme, fontSize: 'medium' };
    assert.deepEqual(await store.loadPreferences(), expected);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), expected);
    assert.deepEqual(await fs.readdir(directory), ['preferences.json']);
    const restarted = new ClientStore(directory, null, 'linux');
    assert.deepEqual(await restarted.loadPreferences(), expected);
  }
});

test('existing invalid preference JSON, keys and versions never overwrite stored content', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, null, 'linux');
  const file = path.join(directory, 'preferences.json');
  const contents = ['null', '[]', 'true', '"dark"', '{}', '{"version":1}', '{"theme":"light"}',
    '{"version":2,"theme":"light"}', '{"version":2,"fontSize":"medium"}',
    '{"theme":"light","fontSize":"medium"}', '{"version":"1","theme":"light"}',
    '{"version":1,"theme":"light","extra":true}', '{"version":1,"theme":"dark","fontSize":"large"}',
    '{"version":2,"theme":"light","fontSize":"medium","extra":true}'];
  for (const version of [0, 3, -1, 1.5, '2', null, true]) {
    contents.push(JSON.stringify({ version, theme: 'dark', fontSize: 'medium' }));
  }
  for (const content of ['not json', '', ...contents]) {
    await fs.writeFile(file, content);
    const code = content === 'not json' || content === '' ? 'STORAGE_INVALID' : 'PREFERENCES_INVALID';
    await assert.rejects(store.loadPreferences(), error => error.code === code);
    assert.equal(await fs.readFile(file, 'utf8'), content);
    assert.deepEqual(await fs.readdir(directory), ['preferences.json']);
  }
});

test('invalid stored themes and font sizes are rejected without migration or replacement', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, null, 'linux');
  const file = path.join(directory, 'preferences.json');
  const cases = [];
  for (const theme of ['system', 'Dark', ' light ', '', null, 0, false, {}, ['light']]) {
    cases.push([{ version: 1, theme }, 'INVALID_THEME'],
      [{ version: 2, theme, fontSize: 'medium' }, 'INVALID_THEME']);
  }
  for (const fontSize of ['system', 'Small', ' medium ', '', null, 0, false, {}, ['medium']]) {
    cases.push([{ version: 2, theme: 'dark', fontSize }, 'INVALID_FONT_SIZE']);
  }
  for (const [data, code] of cases) {
    const content = JSON.stringify(data);
    await fs.writeFile(file, content);
    await assert.rejects(store.loadPreferences(), error => error.code === code);
    assert.equal(await fs.readFile(file, 'utf8'), content);
    assert.deepEqual(await fs.readdir(directory), ['preferences.json']);
  }
});

test('preference writes require valid theme and font size without defaults', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, null, 'linux');
  const file = path.join(directory, 'preferences.json');
  await store.savePreferences('dark', 'large');
  const content = await fs.readFile(file, 'utf8');
  for (const theme of ['system', ' light ', '', null, undefined, 0, {}, ['light']]) {
    await assert.rejects(store.savePreferences(theme, 'medium'), error => error.code === 'INVALID_THEME');
    assert.equal(await fs.readFile(file, 'utf8'), content);
  }
  for (const fontSize of ['system', ' medium ', '', null, undefined, 0, {}, ['medium']]) {
    await assert.rejects(store.savePreferences('light', fontSize), error => error.code === 'INVALID_FONT_SIZE');
    assert.equal(await fs.readFile(file, 'utf8'), content);
  }
  await assert.rejects(store.savePreferences('light'), error => error.code === 'INVALID_FONT_SIZE');
  await assert.rejects(store.savePreferences(), error => error.code === 'INVALID_THEME');
  assert.equal(await fs.readFile(file, 'utf8'), content);
  assert.deepEqual(await fs.readdir(directory), ['preferences.json']);
});

test('preference filesystem failures are surfaced without fallback', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, null, 'linux');
  const file = path.join(directory, 'preferences.json');
  await fs.mkdir(file);
  await assert.rejects(store.loadPreferences(), error => error.code === 'EISDIR');
  await assert.rejects(store.savePreferences('light', 'medium'), error => error.code === 'EISDIR');
  await fs.rm(file, { recursive: true });
  await fs.rm(`${file}.tmp`);
  await fs.mkdir(`${file}.tmp`);
  await assert.rejects(store.loadPreferences(), error => error.code === 'EISDIR');
  await assert.rejects(fs.access(file), error => error.code === 'ENOENT');
});

test('failed atomic preference writes preserve existing v1 and v2 files', async t => {
  for (const operation of ['writeFile', 'rename']) {
    await t.test(operation, async t => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-preferences-'));
      t.after(() => fs.rm(directory, { recursive: true, force: true }));
      const store = new ClientStore(directory, null, 'linux');
      const file = path.join(directory, 'preferences.json');
      for (const data of [{ version: 1, theme: 'dark' }, { version: 2, theme: 'dark', fontSize: 'large' }]) {
        const content = JSON.stringify(data);
        await fs.writeFile(file, content);
        const failure = Object.assign(new Error('write denied'), { code: 'EACCES' });
        const mock = t.mock.method(fs, operation, async () => { throw failure; });
        try {
          const pending = data.version === 1 ? store.loadPreferences() : store.savePreferences('light', 'small');
          await assert.rejects(pending, error => error === failure);
          assert.equal(mock.mock.callCount(), 1);
          assert.equal(await fs.readFile(file, 'utf8'), content);
        } finally {
          mock.mock.restore();
        }
      }
    });
  }
});

test('cursor and pending request survive restart and endpoint mixing is rejected', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-client-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ClientStore(directory, createEncryption(), 'win32');
  const baseUrl = 'https://api.example.test/fish/v1/';
  await store.saveProgress({ baseUrl, sessionId: 'session-a', cursor: 99,
    pendingRequestId: '2fa23a8d-7ce0-4c29-9d32-385b98c5989e' });
  assert.equal((await store.loadProgress(baseUrl)).cursor, 99);
  await assert.rejects(store.loadProgress('https://other.example.test/'), /PROGRESS_ENDPOINT_MISMATCH/);
});
