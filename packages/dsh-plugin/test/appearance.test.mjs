import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppearanceState, APPEARANCE_CATALOG, validateAppearanceChange, validateAppearanceQuery } from '../appearance.mjs';
import { createRequire } from 'node:module';
const { validateAppearance } = createRequire(import.meta.url)('../../../apps/desktop/src/contract.cjs');

const initialTime = 1800000000000;

function fixture() {
  let at = initialTime;
  const state = createAppearanceState({ now: () => at });
  return { state, time(value) { at = value; } };
}

test('形象运行态初始/重启为 auto，目录只有稳定 ID 和中文文字', () => {
  const { state, time } = fixture();
  assert.deepEqual(state.snapshot('home-1'), { version: 1, pose: 'auto', revision: 0,
    updatedAt: null, expiresAt: null, serverTime: initialTime });
  assert.deepEqual(APPEARANCE_CATALOG.map(item => item.id), ['auto', 'idle', 'coding', 'thinking']);
  for (const item of APPEARANCE_CATALOG) {
    assert.deepEqual(Object.keys(item).sort(), ['description', 'id', 'name']);
    assert.match(item.name, /\p{Script=Han}/u);
    assert.doesNotMatch(JSON.stringify(item), /https?:|data:|\.png|\.svg/);
  }
  const selected = state.set('home-1', { pose: 'coding' });
  assert.deepEqual(selected, { version: 1, pose: 'coding', revision: 1,
    updatedAt: initialTime, expiresAt: initialTime + 300000, serverTime: initialTime });
  selected.pose = 'thinking';
  time(initialTime + 20);
  assert.equal(state.snapshot('home-1').pose, 'coding');
  assert.equal(state.snapshot('home-1').serverTime, initialTime + 20);
  assert.equal(state.snapshot('home-1').updatedAt, initialTime);
  const restarted = fixture().state.snapshot('home-1');
  assert.equal(restarted.pose, 'auto');
  assert.equal(restarted.revision, 0);
  assert.equal(restarted.updatedAt, null);
});

test('有效 duration 1/1800、覆盖与 auto 清除均递增 revision', () => {
  const { state, time } = fixture();
  for (const [index, pose] of ['idle', 'coding', 'thinking'].entries()) {
    const duration = index === 0 ? 1 : 1800;
    time(initialTime + index);
    const result = state.set('home', { pose, duration });
    assert.equal(result.pose, pose);
    assert.equal(result.revision, index + 1);
    assert.equal(result.expiresAt, initialTime + index + duration * 1000);
  }
  time(initialTime + 3);
  assert.deepEqual(state.set('home', { pose: 'auto' }), { version: 1, pose: 'auto', revision: 4,
    updatedAt: initialTime + 3, expiresAt: null, serverTime: initialTime + 3 });
  time(initialTime + 2000000);
  assert.equal(state.snapshot('home').revision, 4);
});

test('到期边界自动恢复且只递增一次；轮换先清旧且不恢复旧 Home', () => {
  const { state, time } = fixture();
  state.set('home-1', { pose: 'thinking', duration: 1 });
  time(initialTime + 999);
  assert.equal(state.snapshot('home-1').pose, 'thinking');
  time(initialTime + 1000);
  assert.deepEqual(state.snapshot('home-1'), { version: 1, pose: 'auto', revision: 2,
    updatedAt: initialTime + 1000, expiresAt: null, serverTime: initialTime + 1000 });
  time(initialTime + 1001);
  assert.equal(state.snapshot('home-1').revision, 2);
  state.set('home-1', { pose: 'coding' });
  time(initialTime + 1002);
  state.syncHome('home-2');
  assert.deepEqual(state.snapshot('home-2'), { version: 1, pose: 'auto', revision: 4,
    updatedAt: initialTime + 1002, expiresAt: null, serverTime: initialTime + 1002 });
  assert.equal(state.snapshot('home-1').pose, 'auto');
  assert.equal(state.snapshot('home-1').revision, 5);
});

test('未知参数、文件路径、URL、非整数 duration 和 auto+duration 均不改变状态', () => {
  const { state } = fixture();
  const before = state.snapshot('home');
  for (const input of [undefined, null, [], '', {}, { pose: null }, { pose: 'busy' },
    { pose: '../idle.png' }, { pose: 'file:///tmp/fish.png' }, { pose: 'https://example.com/fish.png' },
    { pose: 'idle', path: '/tmp/fish.png' }, { pose: 'idle', url: 'https://example.com/fish.png' },
    ...[0, -1, 1801, 1.5, NaN, Infinity, '300', null, undefined, true].map(duration => ({ pose: 'idle', duration })),
    ...[0, 1, null, undefined].map(duration => ({ pose: 'auto', duration })),
    JSON.parse('{"pose":"idle","__proto__":{}}')]) {
    assert.throws(() => validateAppearanceChange(input), { code: 'invalid_appearance' });
    assert.throws(() => state.set('home', input), { code: 'invalid_appearance' });
    assert.deepEqual(state.snapshot('home'), before);
  }
  for (const input of [undefined, null, [], '', { pose: 'auto' }, { path: '/tmp/fish' }, { url: 'https://example.com' }]) {
    assert.throws(() => validateAppearanceQuery(input), { code: 'invalid_appearance' });
  }
  assert.doesNotThrow(() => validateAppearanceQuery({}));
});

test('卸载立即清理状态，旧访问引用不能继续读写', () => {
  const { state } = fixture();
  state.set('home', { pose: 'coding' });
  state.dispose();
  state.dispose();
  for (const action of [() => state.snapshot('home'), () => state.syncHome('home'), () => state.set('home', { pose: 'idle' })]) {
    assert.throws(action, { code: 'appearance_unavailable' });
  }
});


test('服务端时钟回拨清除临时形象，不延长有效期或使桌面协议失效', () => {
  for (const duration of [1, 300, 1800]) {
    const { state, time } = fixture();
    state.set('home', { pose: 'thinking', duration });
    time(initialTime - 1);
    const after = state.snapshot('home');
    assert.equal(after.pose, 'auto');
    assert.equal(after.expiresAt, null);
    assert.equal(after.revision, 2);
    assert.doesNotThrow(() => validateAppearance(after));
    time(initialTime + 100);
    assert.equal(state.snapshot('home').pose, 'auto');
    const next = state.set('home', { pose: 'thinking', duration });
    assert.doesNotThrow(() => validateAppearance(next));
    assert.equal(next.expiresAt - next.serverTime, duration * 1000);
  }
});
