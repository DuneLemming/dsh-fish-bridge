import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createSettingsHandler } from '../settings.mjs';

const key = `fish_${'a'.repeat(43)}`;

test('宿主HTTP承载设置路由，Key不会出现在公共元信息或错误响应', async t => {
  const ctx = {
    connection: {
      admit(request) {
        if (request.headers.host !== '127.0.0.1:' + server.address().port) return { rejection: 403 };
        if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) return { rejection: 403 };
        if (request.headers.cookie === 'isolated-owner=true') return { peer: { principal: { kind: 'owner' } } };
        if (request.headers.cookie === 'isolated-member=true') return { peer: { principal: { kind: 'member' } } };
        return { rejection: 401 };
      },
    },
    logger: { error() {} },
  };
  const server = createServer(createSettingsHandler(ctx, {
    input: { fishRoot: '/isolated/fish', publicUrl: 'https://api.example.com/fish/v1/', port: 17323, timeZone: 'Asia/Shanghai' },
    state: { key, stateDir: '/isolated/dsh-home/dsh-fish-bridge' }, ready: true,
    canConfigure: () => true, beginConfiguration: () => () => {},
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [headers, status] of [
    [{}, 401], [{ authorization: `Bearer ${key}` }, 401],
    [{ cookie: 'isolated-member=true' }, 403],
    [{ cookie: 'isolated-owner=true', origin: 'https://evil.example' }, 403],
  ]) {
    const response = await fetch(`${base}/dsh-fish-bridge/settings/key`, { headers });
    assert.equal(response.status, status);
    assert.equal((await response.text()).includes(key), false);
  }
  const headers = { cookie: 'isolated-owner=true' };
  const info = await fetch(`${base}/dsh-fish-bridge/settings`, { headers });
  assert.equal(info.status, 200);
  assert.equal((await info.text()).includes(key), false);
  const response = await fetch(`${base}/dsh-fish-bridge/settings/key`, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { key });
});
