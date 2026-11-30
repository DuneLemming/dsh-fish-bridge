import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, validateSetup } from '../config.mjs';

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-config-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fishRoot = join(root, 'fish');
  const packageDir = join(root, 'fish-package');
  const hostPackageDir = join(root, 'host-package');
  for (const directory of [fishRoot, packageDir, hostPackageDir]) mkdirSync(directory, { mode: 0o700 });
  const config = { fishRoot, publicUrl: 'https://api.example.com/fish/v1/', port: 17323, timeZone: 'Asia/Shanghai' };
  const calls = [];
  const packages = new Map([
    ['@ssamurias/dsh-fish', { dir: packageDir }],
    ['@deepseek-ai/dsh', { dir: hostPackageDir }],
  ]);
  const ctx = { pluginPackages: { packageOf(name, anchor) { calls.push({ name, anchor }); return packages.get(name); } } };
  return { root, config, packageDir, hostPackageDir, ctx, calls, packages };
}

function createSetup() {
  return { fishRoot: null, publicUrl: null, port: 17323, timeZone: 'Asia/Shanghai' };
}

test('显式双 null 为安装态，保留端口时区并返回新对象，不访问包服务', () => {
  const input = Object.freeze(createSetup());
  const validated = validateSetup(input);
  assert.deepEqual(validated, input);
  assert.notEqual(validated, input);
  const ctx = { get pluginPackages() { throw new Error('安装态不可访问包服务'); } };
  assert.equal(loadConfig(input, ctx), null);
  assert.equal(loadConfig(input), null);
  for (const port of [1024, 65535]) assert.equal(validateSetup({ ...input, port }).port, port);
});

test('配置严格要求四字段，旧格式、未知字段和隐式缺省均拒绝', t => {
  const { config, root } = createFixture(t);
  for (const base of [config, createSetup()]) {
    for (const field of Object.keys(base)) {
      const missing = { ...base };
      delete missing[field];
      assert.throws(() => validateSetup(missing), /配置字段/);
    }
    const invalidValues = [null, undefined, [], {}, 'config', { ...base, bindHost: '127.0.0.1' },
      { ...base, [Symbol('unknown')]: true }, Object.create(base),
      Object.defineProperty({ ...base }, 'secret', { value: true }),
      Object.defineProperty({ ...base }, 'fishRoot', { get() { throw new Error('不应读取 getter'); } })];
    for (const invalid of invalidValues) assert.throws(() => validateSetup(invalid), /配置字段/);
  }
  const legacy = { adapter: { driver: 'legacy-fish-1.1.3', root }, stateDir: join(root, 'state'),
    keyFile: join(root, 'api-key'), port: 17323, timeZone: 'Asia/Shanghai', publicUrl: config.publicUrl };
  assert.throws(() => loadConfig(legacy), /配置字段/);
});

test('完整配置与安装态均校验端口和时区，拒绝混合 null 和空值', t => {
  const { config } = createFixture(t);
  for (const base of [config, createSetup()]) {
    for (const port of [null, undefined, 0, 1023, 65536, '17323', 17323.1, NaN, Infinity]) {
      assert.throws(() => validateSetup({ ...base, port }), /端口/);
    }
    for (const timeZone of ['', ' ', null, undefined, 8, 'bad/timezone']) {
      assert.throws(() => validateSetup({ ...base, timeZone }));
    }
  }
  for (const input of [{ ...config, fishRoot: null }, { ...config, publicUrl: null }]) {
    assert.throws(() => validateSetup(input), /同时配置/);
  }
  for (const fishRoot of ['', 'relative', undefined, false]) assert.throws(() => validateSetup({ ...config, fishRoot }), /绝对路径/);
  assert.throws(() => validateSetup({ ...config, fishRoot: join(config.fishRoot, 'missing') }), { code: 'ENOENT' });
  const file = join(config.fishRoot, 'not-directory');
  writeFileSync(file, 'fixture');
  assert.throws(() => validateSetup({ ...config, fishRoot: file }), /路径类型/);
});

test('公网地址严格要求规范 HTTPS /fish/v1/，拒绝凭据、参数和编码绕过', t => {
  const { config } = createFixture(t);
  for (const publicUrl of ['', undefined, false, 'http://api.example.com/fish/v1/',
    'https://api.example.com/fish/v1/?key=secret', 'https://api.example.com/fish/v1/?',
    'https://user:pass@api.example.com/fish/v1/', 'https://api.example.com/fish/v1/#key',
    'https://api.example.com/fish/v1/#', 'https://api.example.com/', 'https://api.example.com/fish/v1',
    'https://api.example.com/%66ish/v1/', 'https://api.example.com/fish/./v1/',
    'https://API.example.com/fish/v1/', ' https://api.example.com/fish/v1/', 'https://api.example.com/fish/v1/\n']) {
    assert.throws(() => validateSetup({ ...config, publicUrl }));
  }
});

test('从实际宿主包服务解析适配器目录，不读取鱼内部或包版本且不修改输入', t => {
  const { config, packageDir, hostPackageDir, ctx, calls } = createFixture(t);
  const before = { ...config };
  Object.freeze(config);
  const validated = validateSetup(config);
  assert.deepEqual(validated, before);
  assert.notEqual(validated, config);
  const result = loadConfig(config, ctx);
  assert.deepEqual(result, {
    adapter: { driver: 'legacy-fish-1.1.3', root: config.fishRoot, packageDir, hostPackageDir },
    port: config.port, timeZone: config.timeZone, publicUrl: config.publicUrl,
  });
  assert.deepEqual(calls, ['@ssamurias/dsh-fish', '@deepseek-ai/dsh'].map(name => ({
    name, anchor: new URL('../config.mjs', import.meta.url).href,
  })));
  for (const directory of [config.fishRoot, packageDir, hostPackageDir]) assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(config, before);
});

test('宿主包接口、包信息及实际目录缺失都直接失败，禁止猜测路径', t => {
  const { config, ctx, packages, root } = createFixture(t);
  for (const missing of [undefined, {}, { pluginPackages: {} }, { pluginPackages: { packageOf: null } }]) {
    assert.throws(() => loadConfig(config, missing), /pluginPackages.packageOf/);
  }
  for (const name of packages.keys()) {
    const original = packages.get(name);
    for (const info of [undefined, null]) {
      packages.set(name, info);
      assert.throws(() => loadConfig(config, ctx), /未找到当前实际包/);
    }
    for (const dir of [undefined, '', 'relative', join(root, 'missing')]) {
      packages.set(name, { dir });
      assert.throws(() => loadConfig(config, ctx));
    }
    const file = join(root, 'not-package-directory');
    writeFileSync(file, '{}');
    packages.set(name, { dir: file });
    assert.throws(() => loadConfig(config, ctx), /路径类型/);
    packages.set(name, original);
  }
  ctx.pluginPackages.packageOf = () => { throw new Error('包服务故障'); };
  assert.throws(() => loadConfig(config, ctx), /包服务故障/);
});
