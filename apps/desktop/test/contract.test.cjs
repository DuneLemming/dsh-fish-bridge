const test = require('node:test');
const assert = require('node:assert/strict');
const { validateBaseUrl, validateKey, validateConnection, validateTheme, validateFontSize, validateText, validateEvents, validateStatus, validateAppearance, validateRequest } = require('../src/contract.cjs');
const { FishApi } = require('../src/api.cjs');

const baseUrl = 'https://api.example.test/fish/v1/';
const key = 'test-bearer-key-not-real';
const requestId = '2fa23a8d-7ce0-4c29-9d32-385b98c5989e';
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('HTTPS base URL is explicit and rejects credential/query/fragment/path ambiguity', () => {
  assert.equal(validateBaseUrl(baseUrl), baseUrl);
  for (const value of ['http://api.test/fish/', 'https://user:pass@api.test/', 'https://api.test/?key=x',
    'https://api.test/#x', 'https://api.test/?', 'https://api.test/#', 'https://api.test/no-slash',
    ' https://api.test/', 'https://api.test/\n', 'https:\\api.test/', 'https:api.test/', 'https://@api.test/']) {
    assert.throws(() => validateBaseUrl(value), /INVALID_URL/);
  }
});

test('theme validation accepts only exact light and dark strings', () => {
  assert.equal(validateTheme('light'), 'light');
  assert.equal(validateTheme('dark'), 'dark');
  for (const value of ['system', 'Light', 'DARK', ' light', 'dark ', 'light\n', '', null,
    undefined, 0, false, {}, ['dark'], new String('light')]) {
    assert.throws(() => validateTheme(value), error => error.code === 'INVALID_THEME');
  }
});

test('font size validation accepts only exact small, medium and large strings', () => {
  for (const value of ['small', 'medium', 'large']) assert.equal(validateFontSize(value), value);
  for (const value of ['system', 'Small', 'MEDIUM', ' large', 'small ', 'medium\n', '', null,
    undefined, 0, false, {}, ['medium'], new String('small')]) {
    assert.throws(() => validateFontSize(value), error => error.code === 'INVALID_FONT_SIZE');
  }
});

test('main-process validation does not trust renderer text or key', () => {
  assert.equal(validateText('请完整解释这个调用链。'), '请完整解释这个调用链。');
  for (const value of ['', '  ', 'x'.repeat(4001), {}, 'a\u0000b']) assert.throws(() => validateText(value));
  for (const value of ['', 'short', 'key with spaces and more', `${key}\nX: y`]) assert.throws(() => validateKey(value));
});

test('connection IPC rejects missing, extra or invalid fields without changing the supplied key', () => {
  assert.deepEqual(validateConnection({ baseUrl, key }), { baseUrl, key });
  for (const input of [null, [], 'text', {}, { baseUrl }, { baseUrl, key, file: 'secret.key' },
    { baseUrl, key: '' }, { baseUrl, key: 123 }, { baseUrl, key: ` ${key}` },
    { baseUrl, key: `${key}\n` }, { baseUrl: 'http://api.test/', key }]) {
    assert.throws(() => validateConnection(input), error => /^INVALID_/.test(error.code) && !error.message.includes(key));
  }
});

test('contract rejects malformed statuses and unsorted events without truncating replies', () => {
  assert.throws(() => validateStatus({ version: 2, sessionId: 's', busy: false, cursor: 1 }));
  assert.throws(() => validateEvents({ events: [{ id: 3, kind: 'session', sessionId: 's' },
    { id: 2, kind: 'session', sessionId: 's' }], cursor: 3 }, 0));
  const reply = '完整回复\n'.repeat(20000);
  assert.equal(validateRequest({ requestId, status: 'completed', sessionId: 's', reply, error: null }, requestId, false).reply, reply);
  assert.equal(validateEvents({ events: [{ id: 1, kind: 'assistant', sessionId: 's', text: '<script>bad()</script>' }], cursor: 1 }, 0).events[0].text, '<script>bad()</script>');
  assert.equal(validateEvents({ events: [{ id: 2, kind: 'status', sessionId: 's', status: 'idle' }], cursor: 2 }, 1).events[0].status, 'idle');
});

test('transport uses exact routes, Bearer auth, no redirects and finite cancellation', async () => {
  const calls = [];
  const api = new FishApi(baseUrl, key, async (url, options) => {
    calls.push({ url, options });
    return jsonResponse({ requestId, status: 'accepted', sessionId: 's' }, 202);
  });
  await api.postMessage(requestId, '检查工作状态');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${baseUrl}messages`);
  assert.equal(calls[0].options.headers.Authorization, `Bearer ${key}`);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(calls[0].options.body), { requestId, text: '检查工作状态' });
});

test('HTTP and network errors never echo remote content or secret', async () => {
  const api = new FishApi(baseUrl, key, async () => new Response(`secret=${key}`, { status: 500 }));
  await assert.rejects(api.getStatus(), error => error.code === 'HTTP_ERROR' && !error.message.includes(key));
  const broken = new FishApi(baseUrl, key, async () => { throw new Error(`Bearer ${key}`); });
  await assert.rejects(broken.getStatus(), error => error.code === 'NETWORK_ERROR' && !error.message.includes(key));
});

test('events request has bounded page size and numeric cursor', async () => {
  let calledUrl;
  const api = new FishApi(baseUrl, key, async url => {
    calledUrl = url;
    return jsonResponse({ events: [], cursor: 42 });
  });
  await api.getEvents(42);
  assert.equal(calledUrl, `${baseUrl}events?after=42&limit=100`);
  await assert.rejects(api.getEvents('42&secret=x'));
});

test('failed redirect is never retried by transport', async () => {
  let calls = 0;
  const api = new FishApi(baseUrl, key, async () => { calls += 1; throw new TypeError('redirect'); });
  await assert.rejects(api.postMessage(requestId, '测试'), /NETWORK_ERROR/);
  assert.equal(calls, 1);
});


test('appearance is optional on old bridges and admits only bounded built-in poses', () => {
  const status = { version: 1, sessionId: 's', busy: true, cursor: 1 };
  assert.equal(validateStatus(status).appearance, null);
  const base = { version: 1, pose: 'thinking', revision: 2, updatedAt: 1000, expiresAt: 301000, serverTime: 2000 };
  assert.deepEqual(validateStatus({ ...status, appearance: base }).appearance, base);
  for (const pose of ['idle', 'coding', 'thinking']) assert.equal(validateAppearance({ ...base, pose }).pose, pose);
  assert.equal(validateAppearance({ ...base, pose: 'auto', updatedAt: null, expiresAt: null }).pose, 'auto');
  assert.equal(validateAppearance({ ...base, serverTime: 400000 }).pose, 'thinking'); // elapsed is handled locally
  for (const value of [null, {}, [], { ...base, version: 2 }, { ...base, pose: 'sleep' },
    { ...base, pose: 'https://host/video.webm' }, { ...base, src: '/tmp/a.webm' },
    { ...base, revision: -1 }, { ...base, updatedAt: null }, { ...base, serverTime: '2000' },
    { ...base, expiresAt: 1000 }, { ...base, expiresAt: 1801001 },
    { ...base, pose: 'auto' }, { ...base, expiresAt: null }]) {
    assert.throws(() => validateAppearance(value), /INVALID_RESPONSE/);
  }
});


test('v2 transport negotiates conversation routes and accepts image-only messages', async () => {
  const calls = [];
  const caps = { conversation: 2, attachments: { maxCount: 5, maxFileBytes: 26214400, maxTotalBytes: 26214400,
    imageMediaTypes: ['image/png'], maxImageBytes: 1000, maxImages: 4, maxImageTotalBytes: 4000 } };
  const api = new FishApi(baseUrl, key, async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/status')) return jsonResponse({ version: 1, sessionId: 's', busy: false, cursor: 0, capabilities: caps });
    if (url.endsWith('/conversation/history')) return jsonResponse({ sessionId: 's', messages: [{ id: 'web', role: 'user', text: '', time: 1000,
      attachments: [{ kind: 'image', name: 'cat.png', bytes: 3, mediaType: 'image/png', width: 1, height: 1 }] }] });
    return jsonResponse({ requestId, status: 'accepted', sessionId: 's' }, 202);
  });
  assert.deepEqual((await api.getStatus()).capabilities, caps);
  assert.equal((await api.getHistory()).messages[0].attachments[0].name, 'cat.png');
  await api.postMessage(requestId, '', [requestId], 's');
  assert.equal(calls.at(-1).url, baseUrl + 'conversation/messages');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { requestId, text: '', sessionId: 's', attachments: [requestId] });
  assert.equal(validateEvents({ cursor: 1, events: [{ id: 1, kind: 'user', sessionId: 's', messageId: 'u', text: 'web', time: 1000, attachments: [] }] }, 0, true).events[0].kind, 'user');
  assert.throws(() => validateEvents({ cursor: 1, events: [{ id: 1, kind: 'user', sessionId: 's', text: 'web' }] }, 0));
});

test('upload sends original bytes and safe metadata without forwarding cookies or redirects', async () => {
  const api = new FishApi(baseUrl, key, async (url, options) => {
    assert.equal(url, baseUrl + 'attachments/' + requestId);
    assert.equal(options.redirect, 'error');assert.equal(options.credentials, 'omit');
    assert.equal(options.headers['X-Fish-Filename'], encodeURIComponent('文件.txt'));
    assert.equal(options.headers['X-Fish-Session-ID'], 's');
    assert.equal(options.headers['X-Fish-Kind'], 'file');assert.equal(options.headers['X-Fish-Media-Type'], undefined);
    assert.deepEqual(options.body, Buffer.from('abc'));
    return jsonResponse({ uploadId: requestId, sessionId: 's', attachment: { kind: 'file', name: '文件.txt', bytes: 3 } }, 201);
  });
  api.conversation = true;
  const result = await api.uploadAttachment({ uploadId: requestId, kind: 'file', name: '文件.txt', data: Buffer.from('abc') }, 's');
  assert.equal(result.attachment.bytes, 3);
});

test('download is addressed only by message ID/index and checks bytes and image MIME', async () => {
  const api = new FishApi(baseUrl, key, async url => {
    assert.equal(url, baseUrl + 'conversation/messages/message%2Fone/attachments/0');
    return new Response(Buffer.from('abc'), { headers: { 'Content-Type': 'image/png' } });
  });
  api.conversation = true;
  const descriptor = { kind: 'image', name: 'a.png', bytes: 3, mediaType: 'image/png', width: 1, height: 1 };
  assert.equal((await api.readAttachment('message/one', 0, descriptor)).data.toString(), 'abc');
  await assert.rejects(api.readAttachment('message/one', 0, { ...descriptor, bytes: 4 }), /ATTACHMENT_INVALID/);
  await assert.rejects(api.readAttachment('message/one', 0, { ...descriptor, mediaType: 'image/jpeg' }), /ATTACHMENT_INVALID/);
});
