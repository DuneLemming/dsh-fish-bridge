import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const root = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.join(root, '../desktop');
const output = path.join(root, 'web');
await fs.mkdir(path.join(output, 'ui'), { recursive: true });
await fs.mkdir(path.join(output, 'assets/webm'), { recursive: true });
await fs.mkdir(path.join(root, 'src-tauri/icons'), { recursive: true });
const files = [];
for (const directory of ['ui', 'assets', 'assets/webm']) {
  for (const entry of await fs.readdir(path.join(desktop, directory), { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const relative = `${directory}/${entry.name}`;
    let data = await fs.readFile(path.join(desktop, relative));
    if (relative.endsWith('.html')) {
      // Tauri injects its audited IPC-only policy; do not retain an Electron meta
      // policy that blocks ipc.localhost or broaden it to arbitrary network.
      data = Buffer.from(data.toString('utf8').replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, ''));
    }
    await fs.writeFile(path.join(output, relative), data);
    files.push({ path: relative, sha256: createHash('sha256').update(data).digest('hex') });
  }
}
await fs.copyFile(path.join(desktop, 'LICENSE'), path.join(root, 'LICENSE'));
const png = await fs.readFile(path.join(desktop, 'assets/icon.png'));
await fs.writeFile(path.join(root, 'src-tauri/icons/icon.png'), png);
// Vista+ ICO supports a PNG payload, preserving the original licensed image.
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4);
ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14); ico.writeUInt32LE(22, 18);
await fs.writeFile(path.join(root, 'src-tauri/icons/icon.ico'), Buffer.concat([ico, png]));
await fs.writeFile(path.join(root, 'web-assets.json'), JSON.stringify({ source: '../desktop', generated: true, files }, null, 2) + '\n');
console.log(`Prepared ${files.length} desktop UI/assets for WebView2; original source files unchanged.`);
