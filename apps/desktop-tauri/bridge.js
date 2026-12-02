(() => {
  'use strict';
  const invoke = (operation, payload = null) => window.__TAURI_INTERNALS__.invoke('fish_command', { operation, payload })
    .catch(() => ({ ok: false, code: 'IPC_TRANSPORT_ERROR' }));
  const listeners = new Set();
  let started = false;
  let dragQueue = Promise.resolve();
  let newest = 0;
  let petPointer = null;
  let nativeDragStarted = false;
  let lastState = null;
  let snapshotRequest = null;
  function showMigration(state) {
    const notice = document.getElementById('tauri-migration-notice');
    if (!notice) return;
    const migration = state.migration;
    notice.hidden = !migration?.needsKey;
    if (migration?.needsKey) notice.textContent = '已保留旧客户端的偏好和待确认请求，但旧密钥无法自动解密。请为原 HTTPS 地址重新输入 Key；不会自动重发待确认消息。';
    const endpoint = document.getElementById('base-url');
    if (endpoint && migration?.needsKey && migration.baseUrl) { endpoint.value = migration.baseUrl; endpoint.readOnly = true; }
    else if (endpoint) endpoint.readOnly = false;
  }
  const deliver = state => {
    lastState = state;
    for (const fn of listeners) { try { fn(state); } catch { /* One view callback must not break others. */ } }
    showMigration(state);
  };
  Object.defineProperty(window, '__fishReceiveState', { configurable: false, writable: false,
    value: state => { newest++; deliver(state); } });
  async function readSnapshot() {
    // Only a read-only startup snapshot may retry. Never replay submit/configure
    // or another side effect after an IPC/native failure.
    for (let attempt = 0; attempt < 40; attempt++) {
      const result = await invoke('snapshot');
      if (result.ok || result.code !== 'HOST_STARTING') return result;
      if (lastState) return { ok: true, data: lastState };
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return { ok: false, code: 'HOST_START_TIMEOUT' };
  }
  function getSnapshot() {
    if (!snapshotRequest) snapshotRequest = readSnapshot().finally(() => { snapshotRequest = null; });
    return snapshotRequest;
  }
  async function subscribe() {
    if (started) return;
    started = true;
    await window.__TAURI__.event.listen('fish:window-state', async () => {
      const revision = ++newest;
      const result = await getSnapshot();
      if (result.ok && revision === newest) deliver(result.data);
    });
    const revision = newest;
    const result = await getSnapshot();
    if (result.ok && revision === newest) deliver(result.data);
  }
  function encodeFiles(files) {
    if (!Array.isArray(files) || files.length < 1 || files.length > 5) throw new Error('ATTACHMENT_LIMIT');
    let total = 0;
    return files.map(file => {
      const bytes = new Uint8Array(file.data);
      total += bytes.byteLength;
      if (total > 25 * 1024 * 1024) throw new Error('ATTACHMENT_TOO_LARGE');
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      return { name: file.name, mediaType: file.mediaType ?? '', dataBase64: btoa(binary) };
    });
  }
  Object.defineProperty(window, 'fish', { configurable: false, writable: false, value: Object.freeze({
    getSnapshot,
    configureConnection: (baseUrl, key) => invoke('configure', { baseUrl, key }),
    submitMessage: text => invoke('submit', text),
    cancelAttachmentUpload: () => invoke('cancel-attachment-upload'),
    chooseAttachments: () => invoke('choose-attachments'),
    addAttachments: files => { try { return invoke('add-attachments', encodeFiles(files)); } catch { return Promise.resolve({ ok: false, code: 'ATTACHMENT_TOO_LARGE' }); } },
    removeAttachment: id => invoke('remove-attachment', id),
    previewAttachment: (messageId, index) => invoke('preview-attachment', { messageId, index }),
    saveAttachment: (messageId, index) => invoke('save-attachment', { messageId, index }),
    showChat: () => invoke('show-chat'), toggleChat: () => invoke('toggle-chat'), hideChat: () => invoke('hide-chat'),
    toggleReading: () => invoke('reading'), showSettings: () => invoke('show-settings'), hideSettings: () => invoke('hide-settings'),
    setTheme: theme => invoke('theme', theme), setFontSize: size => invoke('font-size', size),
    setDesktopObservation: enabled => invoke('desktop-observation', enabled),
    markRead: revision => invoke('read', revision), showMenu: () => invoke('menu'), quitApplication: () => invoke('quit'),
    movePet: action => {
      if (action === 'begin') nativeDragStarted = false;
      if (action === 'move' && nativeDragStarted) return;
      if (action === 'move') nativeDragStarted = true;
      dragQueue = dragQueue.then(() => invoke('drag', action));
      if (action === 'move' && petPointer !== null) {
        const pet = document.getElementById('pet');
        if (pet?.hasPointerCapture(petPointer)) pet.releasePointerCapture(petPointer);
      }
      if (action === 'end') petPointer = null;
    },
    onState: callback => { listeners.add(callback); subscribe().catch(() => { started = false; }); return () => listeners.delete(callback); }
  }) });
  document.addEventListener('DOMContentLoaded', () => {
    if (location.pathname.endsWith('/settings.html')) {
      const notice = document.createElement('p');
      notice.id = 'tauri-migration-notice'; notice.className = 'notice'; notice.hidden = true;
      document.getElementById('connection-form')?.before(notice);
      if (lastState) showMigration(lastState);
    }
    document.addEventListener('pointerdown', event => {
      if (event.button === 0 && event.target.closest('#pet')) petPointer = event.pointerId;
    }, true);
    document.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.target.closest('.titlebar') || event.target.closest('button,input,textarea,a,select')) return;
      event.preventDefault(); invoke('start-window-drag');
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || location.pathname.endsWith('/pet.html')) return;
      event.preventDefault(); invoke(location.pathname.endsWith('/settings.html') ? 'hide-settings' : 'hide-chat');
    });
    document.addEventListener('contextmenu', event => event.preventDefault());
  }, { once: true });
})();
