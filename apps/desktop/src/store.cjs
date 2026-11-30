const fs = require('node:fs/promises');
const path = require('node:path');
const { ClientError, requireValue, validateBaseUrl, validateKey, validateCursor, validateId, validateUuid, validateTheme, validateFontSize } = require('./contract.cjs');

async function readOptionalJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new ClientError('STORAGE_INVALID');
  }
}

async function writeAtomicJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data), { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

function requireEncryption(safeStorage, platform) {
  requireValue(platform === 'win32' && safeStorage.isEncryptionAvailable(), 'ENCRYPTION_UNAVAILABLE');
}

class ClientStore {
  constructor(directory, safeStorage, platform) {
    this.directory = directory;
    this.safeStorage = safeStorage;
    this.platform = platform;
  }

  async loadPreferences() {
    let content;
    try { content = await fs.readFile(path.join(this.directory, 'preferences.json'), 'utf8'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // 仅首次使用时显式初始化；已有文件损坏或版本不支持时不能覆盖。
      return this.savePreferences('light', 'medium');
    }
    let data;
    try { data = JSON.parse(content); }
    catch { throw new ClientError('STORAGE_INVALID'); }
    requireValue(data && typeof data === 'object' && !Array.isArray(data), 'PREFERENCES_INVALID');
    const keys = Object.keys(data).sort().join(',');
    if (data.version === 1) {
      requireValue(keys === 'theme,version', 'PREFERENCES_INVALID');
      return this.savePreferences(data.theme, 'medium');
    }
    requireValue(data.version === 2 && keys === 'fontSize,theme,version', 'PREFERENCES_INVALID');
    validateTheme(data.theme);
    validateFontSize(data.fontSize);
    return data;
  }

  async savePreferences(theme, fontSize) {
    const data = { version: 2, theme: validateTheme(theme), fontSize: validateFontSize(fontSize) };
    await writeAtomicJson(path.join(this.directory, 'preferences.json'), data);
    return data;
  }

  async loadConfig() {
    requireEncryption(this.safeStorage, this.platform);
    const data = await readOptionalJson(path.join(this.directory, 'connection.json'));
    if (data === null) return null;
    requireValue(data.version === 1 && typeof data.keyCiphertext === 'string' &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(data.keyCiphertext), 'CONFIG_INVALID');
    const baseUrl = validateBaseUrl(data.baseUrl);
    let key;
    try { key = this.safeStorage.decryptString(Buffer.from(data.keyCiphertext, 'base64')); }
    catch { throw new ClientError('DECRYPTION_FAILED'); }
    return { baseUrl, key: validateKey(key) };
  }

  async saveConfig(baseUrl, key) {
    requireEncryption(this.safeStorage, this.platform);
    const data = { version: 1, baseUrl: validateBaseUrl(baseUrl),
      keyCiphertext: this.safeStorage.encryptString(validateKey(key)).toString('base64') };
    await writeAtomicJson(path.join(this.directory, 'connection.json'), data);
    return { baseUrl: data.baseUrl, key };
  }

  async loadProgress(baseUrl) {
    const data = await readOptionalJson(path.join(this.directory, 'progress.json'));
    if (data === null) return null;
    requireValue(data.version === 1 && validateBaseUrl(data.baseUrl) === baseUrl, 'PROGRESS_ENDPOINT_MISMATCH');
    if (data.sessionId !== null) validateId(data.sessionId);
    if (data.cursor !== null) validateCursor(data.cursor);
    if (data.pendingRequestId !== null) validateUuid(data.pendingRequestId);
    return data;
  }

  async saveProgress(data) {
    await writeAtomicJson(path.join(this.directory, 'progress.json'), { version: 1, ...data });
  }

  async clearProgress() {
    await fs.rm(path.join(this.directory, 'progress.json'), { force: true });
  }
}

module.exports = { ClientStore, requireEncryption, readOptionalJson, writeAtomicJson };
