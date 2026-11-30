import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomBytes } from 'node:crypto';

const directory = process.argv[2];
if (!directory) throw new Error('用法: node generate-key.mjs <私有运行目录>');
const root = resolve(directory);
mkdirSync(root, { recursive: true, mode: 0o700 });
if (statSync(root).mode & 0o077) throw new Error('运行目录权限必须为 0700');
const file = join(root, 'api-key');
writeFileSync(file, `fish_${randomBytes(32).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
console.log(`已生成专用 Key: ${file}（不写入终端日志）`);
