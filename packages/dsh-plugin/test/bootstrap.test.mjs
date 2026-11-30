import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeState } from '../bootstrap.mjs';

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'fish-bootstrap-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const homeDir = join(root, 'dsh-home');
  mkdirSync(homeDir, { mode: 0o700 });
  const stateDir = join(homeDir, 'dsh-fish-bridge');
  const keyFile = join(stateDir, 'api-key');
  const calls = [];
  const ctx = { dshHomePath(...segments) { calls.push(segments); return join(homeDir, ...segments); } };
  return { root, homeDir, stateDir, keyFile, ctx, calls };
}

test('首次初始化仅创建专用 0700 目录和 0600 Key，二次启用保持同一 Key', t => {
  const { homeDir, stateDir, keyFile, ctx, calls } = createFixture(t);
  assert.equal(existsSync(stateDir), false);
  const first = initializeState(ctx);
  assert.deepEqual(Object.keys(first).sort(), ['key', 'keyFile', 'stateDir']);
  assert.equal(first.stateDir, stateDir);
  assert.equal(first.keyFile, keyFile);
  assert.match(first.key, /^fish_[A-Za-z0-9_-]{43}$/);
  const encoded = first.key.slice(5);
  assert.equal(Buffer.from(encoded, 'base64url').length, 32);
  assert.equal(Buffer.from(encoded, 'base64url').toString('base64url'), encoded);
  assert.equal(readFileSync(keyFile, 'utf8'), `${first.key}\n`);
  const directory = lstatSync(stateDir);
  const key = lstatSync(keyFile);
  assert.equal(directory.mode & 0o7777, 0o700);
  assert.equal(key.mode & 0o7777, 0o600);
  assert.equal(key.nlink, 1);
  assert.equal(key.isFile(), true);
  assert.deepEqual(initializeState(ctx), first);
  assert.equal(lstatSync(keyFile).ino, key.ino);
  assert.equal(lstatSync(keyFile).mtimeMs, key.mtimeMs);
  assert.deepEqual(readdirSync(homeDir), ['dsh-fish-bridge']);
  assert.deepEqual(readdirSync(stateDir), ['api-key']);
  assert.deepEqual(calls, [[], ['dsh-fish-bridge'], [], ['dsh-fish-bridge']]);
});

test('没有宿主路径接口或返回非法路径时直接报错，不猜测 HOME', t => {
  const { homeDir, ctx } = createFixture(t);
  for (const missing of [undefined, null, {}, { dshHomePath: null }]) {
    assert.throws(() => initializeState(missing), /dshHomePath/);
  }
  for (const value of [undefined, null, '', 'relative', 42, `${homeDir}/../dsh-home`]) {
    assert.throws(() => initializeState({ dshHomePath() { return value; } }), /规范绝对路径/);
  }
  const outside = join(homeDir, '..', 'outside');
  assert.throws(() => initializeState({ dshHomePath(...parts) { return parts.length ? outside : ctx.dshHomePath(); } }), /DSH home/);
  assert.deepEqual(readdirSync(homeDir), []);
});

test('已有 DSH home 必须存在且为目录，禁止额外创建 home', t => {
  const { homeDir, ctx } = createFixture(t);
  rmSync(homeDir, { recursive: true });
  assert.throws(() => initializeState(ctx), { code: 'ENOENT' });
  assert.equal(existsSync(homeDir), false);
  writeFileSync(homeDir, 'not a directory');
  assert.throws(() => initializeState(ctx), /非符号链接目录/);
  assert.equal(readFileSync(homeDir, 'utf8'), 'not a directory');
});

test('拒绝 DSH home 本身或祖先的符号链接，不逃离受信任目录', t => {
  const { root, homeDir, ctx } = createFixture(t);
  const outside = join(root, 'outside');
  mkdirSync(outside, { mode: 0o700 });
  rmSync(homeDir, { recursive: true });
  symlinkSync(outside, homeDir);
  assert.throws(() => initializeState(ctx), /非符号链接目录/);
  assert.deepEqual(readdirSync(outside), []);
  const ancestor = join(root, 'linked-parent');
  symlinkSync(outside, ancestor);
  mkdirSync(join(outside, 'nested-home'), { mode: 0o700 });
  const nestedHome = join(ancestor, 'nested-home');
  assert.throws(() => initializeState({ dshHomePath(...parts) { return join(nestedHome, ...parts); } }), /非符号链接目录/);
  assert.deepEqual(readdirSync(join(outside, 'nested-home')), []);
});

test('存在专用目录但缺 Key 视为初始化中断，保留现场且不得补发', t => {
  const { stateDir, keyFile, ctx } = createFixture(t);
  mkdirSync(stateDir, { mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) assert.throws(() => initializeState(ctx), { code: 'ENOENT' });
  assert.equal(existsSync(keyFile), false);
  assert.deepEqual(readdirSync(stateDir), []);
});

test('首次创建权限受 umask 破坏时保留中断现场，下次启动也不补 Key', t => {
  const { stateDir, keyFile, ctx } = createFixture(t);
  const originalMask = process.umask(0o777);
  try {
    assert.throws(() => initializeState(ctx), /0700/);
  } finally {
    process.umask(originalMask);
  }
  assert.equal(lstatSync(stateDir).mode & 0o7777, 0);
  assert.equal(existsSync(keyFile), false);
  chmodSync(stateDir, 0o700);
  assert.throws(() => initializeState(ctx), { code: 'ENOENT' });
  assert.equal(existsSync(keyFile), false);
});

test('已有专用目录权限必须精确为 0700，不自动修复或覆盖 Key', t => {
  const { stateDir, keyFile, ctx } = createFixture(t);
  const initialized = initializeState(ctx);
  for (const mode of [0o755, 0o750, 0o770, 0o1700, 0o2700]) {
    chmodSync(stateDir, mode);
    assert.throws(() => initializeState(ctx), /0700/);
    assert.equal(lstatSync(stateDir).mode & 0o7777, mode);
    assert.equal(readFileSync(keyFile, 'utf8'), `${initialized.key}\n`);
  }
  chmodSync(stateDir, 0o700);
});

test('专用目录为普通文件、符号链接或悬空链接均拒绝', t => {
  const { root, stateDir, ctx } = createFixture(t);
  writeFileSync(stateDir, 'not a directory', { mode: 0o700 });
  assert.throws(() => initializeState(ctx), /非符号链接目录/);
  unlinkSync(stateDir);
  for (const target of [join(root, 'outside'), join(root, 'missing')]) {
    if (target.endsWith('outside')) mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, stateDir);
    assert.throws(() => initializeState(ctx), /非符号链接目录/);
    assert.equal(lstatSync(stateDir).isSymbolicLink(), true);
    unlinkSync(stateDir);
  }
  assert.deepEqual(readdirSync(join(root, 'outside')), []);
});

test('Key 权限必须精确为 0600，坏权限保持原状不生成替代', t => {
  const { keyFile, ctx } = createFixture(t);
  const initialized = initializeState(ctx);
  for (const mode of [0o644, 0o660, 0o400, 0o700, 0o1600]) {
    chmodSync(keyFile, mode);
    assert.throws(() => initializeState(ctx), /0600/);
    assert.equal(lstatSync(keyFile).mode & 0o7777, mode);
    assert.equal(readFileSync(keyFile, 'utf8'), `${initialized.key}\n`);
  }
  chmodSync(keyFile, 0o600);
});

test('Key 必须为无符号链接和无硬链接的普通文件', t => {
  const { root, keyFile, ctx } = createFixture(t);
  const initialized = initializeState(ctx);
  const target = join(root, 'external-key');
  writeFileSync(target, `${initialized.key}\n`, { mode: 0o600 });
  unlinkSync(keyFile);
  for (const destination of [target, join(root, 'missing')]) {
    symlinkSync(destination, keyFile);
    assert.throws(() => initializeState(ctx), /非符号链接普通文件/);
    unlinkSync(keyFile);
  }
  mkdirSync(keyFile, { mode: 0o600 });
  assert.throws(() => initializeState(ctx), /非符号链接普通文件/);
  rmSync(keyFile, { recursive: true });
  linkSync(target, keyFile);
  assert.throws(() => initializeState(ctx), /硬链接/);
  assert.equal(readFileSync(target, 'utf8'), `${initialized.key}\n`);
  assert.equal(lstatSync(target).nlink, 2);
});

test('空 Key、非法编码、额外空白和残缺内容都报错且不覆盖', t => {
  const { keyFile, ctx } = createFixture(t);
  const initialized = initializeState(ctx);
  for (const invalid of ['', 'not-a-key', `fish_${'中'.repeat(43)}`, `fish_${'a'.repeat(43)}`,
    ` ${initialized.key}`, `${initialized.key} `, `${initialized.key}\r\n`, `${initialized.key}\n\n`,
    `${initialized.key}\0`, initialized.key.slice(0, -1)]) {
    writeFileSync(keyFile, invalid);
    assert.throws(() => initializeState(ctx), /API Key/);
    assert.equal(readFileSync(keyFile, 'utf8'), invalid);
  }
  writeFileSync(keyFile, initialized.key);
  assert.deepEqual(initializeState(ctx), initialized);
});

test('已启用后删除 Key 不能触发重新生成', t => {
  const { keyFile, ctx } = createFixture(t);
  initializeState(ctx);
  unlinkSync(keyFile);
  assert.throws(() => initializeState(ctx), { code: 'ENOENT' });
  assert.equal(existsSync(keyFile), false);
});
