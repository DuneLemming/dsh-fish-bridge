import { failRequest } from './validation.mjs';

export const APPEARANCE_CATALOG = Object.freeze([
  Object.freeze({ id: 'auto', name: '自动', description: '由客户端按连接与忙闲状态选择形象，不指定姿态。' }),
  Object.freeze({ id: 'idle', name: '东张西望', description: '清醒地东张西望的姿态。' }),
  Object.freeze({ id: 'coding', name: '写代码', description: '在电脑前写代码的姿态。' }),
  Object.freeze({ id: 'thinking', name: '在琢磨事情', description: '停下来琢磨事情、冒出思考气泡的姿态。' }),
]);
const POSES = new Set(APPEARANCE_CATALOG.map(item => item.id));

function isRecord(value) {
  return value !== null && typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

export function validateAppearanceQuery(input) {
  if (!isRecord(input) || Reflect.ownKeys(input).length !== 0) failRequest(400, 'invalid_appearance');
}

export function validateAppearanceChange(input) {
  if (!isRecord(input) || !Object.hasOwn(input, 'pose') || !POSES.has(input.pose) ||
      Reflect.ownKeys(input).some(key => key !== 'pose' && key !== 'duration') ||
      (Object.hasOwn(input, 'duration') && (input.pose === 'auto' ||
        !Number.isInteger(input.duration) || input.duration < 1 || input.duration > 1800))) {
    failRequest(400, 'invalid_appearance');
  }
  return { pose: input.pose, duration: input.pose === 'auto' ? null : (input.duration ?? 300) };
}

// 仅运行态：不写入数据库或会话；每次读取先收敛过期/轮换，再返回独立快照。
export function createAppearanceState({ now = Date.now } = {}) {
  let homeId = null;
  let pose = 'auto';
  let revision = 0;
  let updatedAt = null;
  let expiresAt = null;
  let lastObservedAt = null;
  let disposed = false;

  function requireActive() {
    if (disposed) failRequest(503, 'appearance_unavailable');
  }

  function update(nextPose, at, expiry) {
    if (revision === Number.MAX_SAFE_INTEGER) failRequest(503, 'appearance_revision_exhausted');
    pose = nextPose;
    revision++;
    updatedAt = at;
    expiresAt = expiry;
  }

  function settle(sessionId, at) {
    requireActive();
    if (!Number.isSafeInteger(at) || at < 0) failRequest(503, 'appearance_clock_invalid');
    const rotated = homeId !== null && homeId !== sessionId;
    const rolledBack = lastObservedAt !== null && at < lastObservedAt;
    // A wall-clock correction must never extend a temporary declaration or
    // produce a remaining lifetime larger than the 30-minute client bound.
    if (rotated || (expiresAt !== null && (at >= expiresAt || rolledBack))) update('auto', at, null);
    homeId = sessionId;
    lastObservedAt = at;
  }

  function value(at) {
    return { version: 1, pose, revision, updatedAt, expiresAt, serverTime: at };
  }

  function syncHome(sessionId) {
    settle(sessionId, now());
  }

  function snapshot(sessionId) {
    const at = now();
    settle(sessionId, at);
    return value(at);
  }

  function set(sessionId, input) {
    requireActive();
    const change = validateAppearanceChange(input);
    const at = now();
    settle(sessionId, at);
    update(change.pose, at, change.duration === null ? null : at + change.duration * 1000);
    return value(at);
  }

  function dispose() {
    disposed = true;
    homeId = null;
    pose = 'auto';
    revision = 0;
    updatedAt = expiresAt = lastObservedAt = null;
  }

  return { syncHome, snapshot, set, dispose };
}
