const { randomUUID } = require('node:crypto');
const { basename, extname } = require('node:path');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { ClientError, requireValue, ATTACHMENT_LIMIT, IMAGE_TYPES } = require('./contract.cjs');

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

class AttachmentDraft {
  constructor(preview = () => undefined) { this.items = []; this.owner = null; this.preview = preview; }
  clear() { this.items = []; this.owner = null; }
  bind(owner) { if (owner !== this.owner) { this.clear(); this.owner = owner; } }
  snapshot() { return this.items.map(({ id, name, kind, data, previewUrl }) => ({ id, name, kind, bytes: data.length, ...(previewUrl ? { previewUrl } : {}) })); }
  remove(id) { requireValue(typeof id === 'string', 'ATTACHMENT_INVALID'); this.items = this.items.filter(item => item.id !== id); }
  add(inputs) {
    requireValue(Array.isArray(inputs) && inputs.length > 0 && this.items.length + inputs.length <= 5, 'ATTACHMENT_LIMIT');
    let total = this.items.reduce((sum, item) => sum + item.data.length, 0);
    const next = [];
    for (const input of inputs) {
      requireValue(input && typeof input.name === 'string' && input.name.length > 0 && input.name.length <= 512 &&
        !/[\\/\u0000-\u001f]/.test(input.name) && input.name !== '.' && input.name !== '..', 'ATTACHMENT_INVALID');
      requireValue(Buffer.isBuffer(input.data) || input.data instanceof ArrayBuffer || ArrayBuffer.isView(input.data), 'ATTACHMENT_INVALID');
      const length = input.data.byteLength;
      total += length;
      requireValue(length <= ATTACHMENT_LIMIT && total <= ATTACHMENT_LIMIT, 'ATTACHMENT_TOO_LARGE');
      const data = Buffer.isBuffer(input.data) ? Buffer.from(input.data) : input.data instanceof ArrayBuffer ?
        Buffer.from(new Uint8Array(input.data)) : Buffer.from(new Uint8Array(input.data.buffer, input.data.byteOffset, input.data.byteLength));
      const mediaType = IMAGE_TYPES.includes(input.mediaType) ? input.mediaType : TYPES[extname(input.name).toLowerCase()];
      const kind = mediaType ? 'image' : 'file';
      const previewUrl = kind === 'image' ? this.preview(data) : undefined;
      next.push({ id: randomUUID(), name: input.name, kind, mediaType, data, previewUrl });
    }
    this.items.push(...next);
    return this.snapshot();
  }
}

async function readChosenFiles(paths) {
  requireValue(Array.isArray(paths) && paths.length > 0 && paths.length <= 5, 'ATTACHMENT_LIMIT');
  const result = []; let total = 0;
  for (const path of paths) {
    let handle;
    try {
      const stat = await fs.lstat(path);
      requireValue(stat.isFile() && !stat.isSymbolicLink(), 'ATTACHMENT_INVALID');
      total += stat.size;
      requireValue(stat.size <= ATTACHMENT_LIMIT && total <= ATTACHMENT_LIMIT, 'ATTACHMENT_TOO_LARGE');
      handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const opened = await handle.stat();
      requireValue(opened.isFile() && opened.size === stat.size && opened.ino === stat.ino && opened.dev === stat.dev, 'ATTACHMENT_CHANGED');
      // Bound the read even if the selected file grows after stat.
      const chunks = []; let size = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 64 * 1024 })) {
        size += chunk.length;
        requireValue(size <= stat.size && size <= ATTACHMENT_LIMIT, 'ATTACHMENT_TOO_LARGE');
        chunks.push(chunk);
      }
      const after = await handle.stat();
      requireValue(size === stat.size && after.size === opened.size && after.mtimeMs === opened.mtimeMs, 'ATTACHMENT_CHANGED');
      result.push({ name: basename(path), data: Buffer.concat(chunks) });
    } catch (error) {
      if (error instanceof ClientError) throw error;
      throw new ClientError('ATTACHMENT_INVALID');
    } finally { await handle?.close(); }
  }
  return result;
}

module.exports = { AttachmentDraft, readChosenFiles };
