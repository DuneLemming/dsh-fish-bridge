import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../../', import.meta.url);

function readProject(path) { return readFileSync(new URL(path, root), 'utf8'); }

test('根包提供标准bundle和同名客户端入口，分发清单排除运行态与Electron', () => {
  const pkg = JSON.parse(readProject('package.json'));
  assert.equal(pkg.name, 'dsh-fish-bridge');
  assert.equal(pkg.private, undefined);
  assert.equal(pkg.exports['.'], './packages/dsh-plugin/index.mjs');
  assert.equal(pkg.exports['./client'], './packages/dsh-plugin/client.js');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.engines.dsh, '0.2.2-rc.1 || 0.2.2-rc.5');
  assert.ok(pkg.keywords.includes('dsh-plugin'));
  assert.deepEqual(pkg.dependencies, {});
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(pkg.scripts[script], undefined);
  assert.doesNotMatch(pkg.files.join('\n'), /apps\/|runtime|node_modules|dist\//);
  const patch = readProject('cordis.patch.yml');
  assert.match(patch, /name: dsh-fish-bridge/);
  assert.doesNotMatch(patch, /\/opt\/|api-key|keyFile|hmr/);
});

test('桥接核心不访问鱼内部路径、模块、身份段或协作事件', () => {
  for (const file of ['index.mjs', 'bridge.mjs', 'tracker.mjs', 'http.mjs', 'store.mjs', 'settings.mjs']) {
    const source = readProject(`packages/dsh-plugin/${file}`);
    assert.doesNotMatch(source, /home\.json|instance\.json|talk-session\.lock|fish:identity|mountedCount|classifyMessage|guard\.js|identity\.js|turns\.js|dsh-fish\/source|dsh-fish\/busy/, file);
  }
  const tests = new URL('packages/dsh-plugin/test/', root);
  for (const file of readdirSync(tests).filter(file => file.endsWith('.mjs'))) {
    const source = readFileSync(new URL(file, tests), 'utf8');
    assert.doesNotMatch(source, /from ['"]\/opt\//, file);
  }
});

test('桌面端保留旧用户数据标识与构建名称', () => {
  const pkg = JSON.parse(readProject('apps/desktop/package.json'));
  assert.equal(pkg.name, 'fish-desktop-client');
  assert.equal(pkg.build.appId, 'world.lemming.fishdesktop');
  assert.equal(pkg.build.productName, 'Fish Desktop');
});
