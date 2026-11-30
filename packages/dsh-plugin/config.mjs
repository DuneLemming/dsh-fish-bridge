import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { validateKey } from './validation.mjs';

export function validateFields(value, fields, label) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).sort().join(',') !== [...fields].sort().join(',')) {
    throw new Error(`${label}配置字段不完整或包含未知字段`);
  }
}

export function validatePath(value, label, kind) {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error(`配置必须是绝对路径: ${label}`);
  realpathSync(value);
  const stat = statSync(value);
  if (kind === 'directory' ? !stat.isDirectory() : !stat.isFile()) throw new Error(`配置路径类型错误: ${label}`);
  return stat;
}

export function validatePublicUrl(value) {
  if (typeof value !== 'string' || !value) throw new Error('缺少 publicUrl');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/fish/v1/' || url.href !== value) {
    throw new Error('publicUrl 必须是无凭据、无参数的完整 HTTPS /fish/v1/ 地址');
  }
  return value;
}

export function loadConfig(config) {
  validateFields(config, ['adapter', 'stateDir', 'keyFile', 'port', 'timeZone', 'publicUrl'], '鱼桥');
  validateFields(config.adapter, ['driver', 'root', 'packageDir', 'hostPackageDir'], '鱼适配器');
  if (config.adapter.driver !== 'legacy-fish-1.1.3') throw new Error('不支持的鱼适配器，禁止自动回退');
  for (const key of ['root', 'packageDir', 'hostPackageDir']) validatePath(config.adapter[key], `adapter.${key}`, 'directory');
  const state = validatePath(config.stateDir, 'stateDir', 'directory');
  const keyFile = validatePath(config.keyFile, 'keyFile', 'file');
  if ((state.mode & 0o777) !== 0o700 || (keyFile.mode & 0o777) !== 0o600) {
    throw new Error('stateDir 必须为 0700，keyFile 必须为 0600');
  }
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('适配器端口无效');
  if (typeof config.timeZone !== 'string' || !config.timeZone) throw new Error('缺少时区');
  new Intl.DateTimeFormat('en', { timeZone: config.timeZone }).format();
  validatePublicUrl(config.publicUrl);
  const key = validateKey(readFileSync(config.keyFile, 'utf8').trim());
  return { ...config, adapter: { ...config.adapter }, key };
}
