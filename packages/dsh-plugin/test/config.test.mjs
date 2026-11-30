import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../config.mjs';

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-config-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const adapter = { driver: 'legacy-fish-1.1.3', root: join(root, 'fish'), packageDir: join(root, 'fish-package'), hostPackageDir: join(root, 'host-package') };
  const config = { adapter, stateDir: join(root, 'state'), keyFile: join(root, 'api-key'), port: 18888, timeZone: 'Asia/Shanghai', publicUrl: 'https://api.example.com/fish/v1/' };
  for (const path of [adapter.root, adapter.packageDir, adapter.hostPackageDir, config.stateDir]) mkdirSync(path, { mode: 0o700 });
  const key = `fish_${'a'.repeat(43)}`;
  writeFileSync(config.keyFile, `${key}\n`, { mode: 0o600 });
  return { config, key };
}

test('配置严格要求核心字段与显式版本适配器，不修改原始对象', t => {
  const { config, key } = createFixture(t);
  assert.deepEqual(loadConfig(config), { ...config, key });
  assert.equal(Object.hasOwn(config, 'key'), false);
  for (const field of Object.keys(config)) {
    const invalid = { ...config };
    delete invalid[field];
    assert.throws(() => loadConfig(invalid), /配置字段/);
  }
  for (const field of Object.keys(config.adapter)) {
    const adapter = { ...config.adapter };
    delete adapter[field];
    assert.throws(() => loadConfig({ ...config, adapter }), /配置字段/);
  }
  for (const invalid of [null, {}, [], { ...config, bindHost: '0.0.0.0' }]) assert.throws(() => loadConfig(invalid), /配置字段/);
  assert.throws(() => loadConfig({ ...config, adapter: { ...config.adapter, driver: 'auto' } }), /禁止自动回退/);
});

test('路径、权限、时区和公网连接地址错误在启动时暴露', t => {
  const { config } = createFixture(t);
  assert.throws(() => loadConfig({ ...config, stateDir: 'relative' }), /绝对路径/);
  assert.throws(() => loadConfig({ ...config, keyFile: join(config.stateDir, 'missing') }), { code: 'ENOENT' });
  assert.throws(() => loadConfig({ ...config, stateDir: config.keyFile }), /路径类型/);
  for (const port of [0, 1023, 65536, '17323', 17323.1]) assert.throws(() => loadConfig({ ...config, port }), /端口/);
  for (const timeZone of ['', null, 'bad/timezone']) assert.throws(() => loadConfig({ ...config, timeZone }));
  for (const publicUrl of ['', null, 'http://api.example.com/fish/v1/', 'https://api.example.com/fish/v1/?key=secret', 'https://user:pass@api.example.com/fish/v1/', 'https://api.example.com/', 'https://api.example.com/fish/v1/#key']) {
    assert.throws(() => loadConfig({ ...config, publicUrl }));
  }
  chmodSync(config.stateDir, 0o755);
  assert.throws(() => loadConfig(config), /0700/);
  chmodSync(config.stateDir, 0o700);
  chmodSync(config.keyFile, 0o644);
  assert.throws(() => loadConfig(config), /0600/);
  chmodSync(config.keyFile, 0o600);
  for (const key of ['', 'not-a-key', `fish_${'中'.repeat(43)}`]) {
    writeFileSync(config.keyFile, key);
    assert.throws(() => loadConfig(config), /API Key/);
  }
});
