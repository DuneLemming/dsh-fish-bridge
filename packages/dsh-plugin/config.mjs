import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export function validateFields(value, fields, label) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Reflect.ownKeys(value).length !== fields.length ||
      fields.some(field => {
        const descriptor = Object.getOwnPropertyDescriptor(value, field);
        return !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value');
      })) {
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
  if (url.protocol !== 'https:' || url.username || url.password || value.includes('?') || value.includes('#') ||
      url.pathname !== '/fish/v1/' || url.href !== value) {
    throw new Error('publicUrl 必须是无凭据、无参数的完整 HTTPS /fish/v1/ 地址');
  }
  return value;
}

export function validateSetup(input) {
  validateFields(input, ['fishRoot', 'publicUrl', 'port', 'timeZone'], '桌面连接');
  const config = { ...input };
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('适配器端口无效');
  if (typeof config.timeZone !== 'string' || !config.timeZone) throw new Error('缺少时区');
  new Intl.DateTimeFormat('en', { timeZone: config.timeZone }).format();
  if (config.fishRoot === null && config.publicUrl === null) return config;
  if (config.fishRoot === null || config.publicUrl === null) throw new Error('fishRoot 与 publicUrl 必须同时配置或同时为 null');
  validatePath(config.fishRoot, 'fishRoot', 'directory');
  validatePublicUrl(config.publicUrl);
  return config;
}

export function resolvePackageDirectory(ctx, name) {
  const found = ctx.pluginPackages.packageOf(name, import.meta.url);
  if (!found) throw new Error(`宿主未找到当前实际包: ${name}`);
  validatePath(found.dir, `${name}.dir`, 'directory');
  return found.dir;
}

export function loadConfig(input, ctx) {
  const config = validateSetup(input);
  if (config.fishRoot === null) return null;
  if (typeof ctx?.pluginPackages?.packageOf !== 'function') throw new Error('宿主缺少 pluginPackages.packageOf 接口');
  const adapter = {
    driver: 'legacy-fish-1.1.3',
    root: config.fishRoot,
    packageDir: resolvePackageDirectory(ctx, '@ssamurias/dsh-fish'),
    hostPackageDir: resolvePackageDirectory(ctx, '@deepseek-ai/dsh'),
  };
  return { adapter, port: config.port, timeZone: config.timeZone, publicUrl: config.publicUrl };
}
