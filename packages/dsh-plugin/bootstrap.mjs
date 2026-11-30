import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { validateKey } from './validation.mjs';

export function resolveStateDirectory(ctx) {
  if (typeof ctx?.dshHomePath !== 'function') throw new Error('宿主缺少 dshHomePath 接口');
  const homeDir = ctx.dshHomePath();
  const stateDir = ctx.dshHomePath('dsh-fish-bridge');
  for (const value of [homeDir, stateDir]) {
    if (typeof value !== 'string' || !isAbsolute(value) || resolve(value) !== value) {
      throw new Error('宿主 dshHomePath 必须返回规范绝对路径');
    }
  }
  if (stateDir !== join(homeDir, 'dsh-fish-bridge')) throw new Error('专用状态目录必须位于 DSH home 内');
  for (let directory = homeDir; ; directory = dirname(directory)) {
    const stat = lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('DSH home 及祖先必须是非符号链接目录');
    if (dirname(directory) === directory) break;
  }
  if (realpathSync(homeDir) !== homeDir) throw new Error('DSH home 实际路径不一致');
  return stateDir;
}

export function validateStateDirectory(stateDir) {
  const stat = lstatSync(stateDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('stateDir 必须是非符号链接目录');
  if ((stat.mode & 0o7777) !== 0o700) throw new Error('stateDir 权限必须为 0700');
  if (realpathSync(stateDir) !== stateDir) throw new Error('stateDir 实际路径不一致');
}

export function validateKeyFile(stat) {
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('api-key 必须是非符号链接普通文件');
  if ((stat.mode & 0o7777) !== 0o600) throw new Error('api-key 权限必须为 0600');
  if (stat.nlink !== 1) throw new Error('api-key 不允许硬链接');
}

export function createStateDirectory(stateDir, keyFile) {
  mkdirSync(stateDir, { mode: 0o700 });
  validateStateDirectory(stateDir);
  const fd = openSync(keyFile, 'wx', 0o600);
  try {
    validateKeyFile(fstatSync(fd));
    writeFileSync(fd, `fish_${randomBytes(32).toString('base64url')}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const directoryFd = openSync(stateDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(directoryFd);
  } finally {
    closeSync(directoryFd);
  }
}

export function readApiKey(keyFile) {
  const original = lstatSync(keyFile);
  validateKeyFile(original);
  const fd = openSync(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    validateKeyFile(stat);
    if (stat.dev !== original.dev || stat.ino !== original.ino) throw new Error('api-key 在读取时被替换');
    if (stat.size !== 48 && stat.size !== 49) throw new Error('API Key 文件格式无效');
    const content = readFileSync(fd, 'utf8');
    if (!/^fish_[A-Za-z0-9_-]{43}\n?$/.test(content)) throw new Error('API Key 文件格式无效');
    const key = validateKey(content.endsWith('\n') ? content.slice(0, -1) : content);
    const encoded = key.slice(5);
    if (Buffer.from(encoded, 'base64url').toString('base64url') !== encoded) throw new Error('API Key 编码无效');
    return key;
  } finally {
    closeSync(fd);
  }
}

export function initializeState(ctx) {
  const stateDir = resolveStateDirectory(ctx);
  const keyFile = join(stateDir, 'api-key');
  if (lstatSync(stateDir, { throwIfNoEntry: false }) === undefined) createStateDirectory(stateDir, keyFile);
  validateStateDirectory(stateDir);
  const key = readApiKey(keyFile);
  return { stateDir, keyFile, key };
}
