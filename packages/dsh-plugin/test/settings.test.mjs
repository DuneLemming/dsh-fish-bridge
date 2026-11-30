import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsHandler, registerSettings } from '../settings.mjs';

const config = { publicUrl: 'https://api.example.com/fish/v1/', key: `fish_${'a'.repeat(43)}`, adapter: { driver: 'legacy-fish-1.1.3' } };

function createFixture(admission) {
  const logs = [];
  const ctx = { connection: { admit() { return admission; } }, logger: { error(message) { logs.push(message); } } };
  const handler = createSettingsHandler(ctx, config);
  function callRequest(url = '/dsh-fish-bridge/settings/key', method = 'GET', headers = {}) {
    const result = {};
    handler({ url, method, headers }, {
      writeHead(status, value) { result.status = status; result.headers = value; },
      end(body) { result.body = JSON.parse(body); },
    });
    return result;
  }
  return { ctx, logs, callRequest };
}

test('设置元信息不包含Key，只有明确查看Key路径返回固定凭据', () => {
  const { callRequest } = createFixture({ peer: { principal: { kind: 'owner' } } });
  const info = callRequest('/dsh-fish-bridge/settings');
  assert.equal(info.status, 200);
  assert.deepEqual(info.body, { version: '0.2.1', publicUrl: config.publicUrl, adapter: config.adapter.driver });
  const result = callRequest();
  assert.deepEqual(result.body, { key: config.key });
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.equal(result.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(Object.hasOwn(result.headers, 'Access-Control-Allow-Origin'), false);
});

test('匿名、宿主拒绝、非owner、跨站、额外参数和写请求不能查看Key', () => {
  for (const [admission, expected] of [
    [{ rejection: 401 }, 401], [{ rejection: 403 }, 403],
    [{ peer: { principal: { kind: 'member' } } }, 403],
  ]) {
    const result = createFixture(admission).callRequest(undefined, 'GET', { authorization: `Bearer ${config.key}` });
    assert.equal(result.status, expected);
    assert.equal(JSON.stringify(result).includes(config.key), false);
  }
  const { callRequest } = createFixture({ peer: { principal: { kind: 'owner' } } });
  for (const [url, method, headers, status] of [
    ['/dsh-fish-bridge/settings/key', 'GET', { 'sec-fetch-site': 'cross-site' }, 403],
    ['/dsh-fish-bridge/settings/key?token=anything', 'GET', {}, 400],
    ['/dsh-fish-bridge/settings/key', 'POST', {}, 405],
    ['/dsh-fish-bridge/settings/key/extra', 'GET', {}, 404],
  ]) {
    const result = callRequest(url, method, headers);
    assert.equal(result.status, status);
    assert.equal(JSON.stringify(result).includes(config.key), false);
  }
});

test('缺少鉴权接口启动失败，鉴权异常不泄漏详情或Key', () => {
  assert.throws(() => createSettingsHandler({ connection: {} }, config), /connection.admit/);
  const fixture = createFixture(null);
  fixture.ctx.connection.admit = () => { throw new Error(config.key); };
  const result = fixture.callRequest();
  assert.equal(result.status, 503);
  assert.equal(JSON.stringify([result, fixture.logs]).includes(config.key), false);
});

test('设置路由注册到宿主且按插件生命周期卸载', () => {
  const registrations = [];
  const cleanups = [];
  let disposed = 0;
  const fixture = createFixture({ rejection: 401 });
  fixture.ctx.webServer = { register(route) { registrations.push(route); return () => { disposed++; }; } };
  fixture.ctx.effect = effect => cleanups.push(effect());
  registerSettings(fixture.ctx, config);
  assert.deepEqual(registrations.map(route => [route.kind, route.path]), [
    ['exact', '/dsh-fish-bridge/settings'], ['exact', '/dsh-fish-bridge/settings/key'],
  ]);
  for (const dispose of cleanups) dispose();
  assert.equal(disposed, 2);
});
