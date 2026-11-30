const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const root = path.join(__dirname, '..');

async function createApplication(configured = true) {
  const windows = [];
  const handlers = new Map();
  const calls = { reads: [], submitted: [], preferences: [] };
  let nextId = 1;
  const views = [];
  function createContents(owner) {
    const contents = new EventEmitter();
    contents.id = nextId++;
    contents.mainFrame = { url: '' };
    contents.send = (channel, state) => { owner.state = state; };
    contents.setWindowOpenHandler = callback => { owner.openPolicy = callback; };
    contents.loadURL = url => { contents.mainFrame.url = url; owner.loads = (owner.loads || 0) + 1; return Promise.resolve(); };
    contents.isDestroyed = () => Boolean(owner.destroyed);
    contents.close = () => { owner.destroyed = true; contents.emit('destroyed'); };
    contents.focus = () => { owner.contentsFocused = true; };
    return contents;
  }
  class FakeView {
    constructor() { this.webContents = createContents(this); views.push(this); }
    setBackgroundColor(value) { this.backgroundColor = value; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    getBounds() { return { ...this.bounds }; }
  }
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height };
      this.visible = false;
      this.focused = false;
      this.webContents = createContents(this);
      this.resizable = options.resizable;
      this.topmost = options.alwaysOnTop;
      this.children = [];
      this.contentView = {
        addChildView: view => { this.children.push(view); },
        removeChildView: view => { this.children = this.children.filter(child => child !== view); }
      };
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    isFocused() { return this.focused; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    getBounds() { return { ...this.bounds }; }
    getContentBounds() { return this.getBounds(); }
    setShape(shape) { this.shape = shape; }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; this.emit('move'); }
    setMinimumSize(width, height) { this.minimum = [width, height]; }
    setResizable(value) { this.resizable = value; }
    setAlwaysOnTop(value) { this.topmost = value; }
    setSkipTaskbar(value) { this.skipTaskbar = value; }
    setBackgroundColor(color) { this.backgroundColor = color; }
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; this.focused = false; }
    focus() {
      for (const window of windows) window.focused = false;
      this.focused = true;
      this.emit('focus');
    }
  }
  class FakeStore {
    async loadConfig() { return configured ? { baseUrl: 'https://example.test/fish/v1/', key: 'not-a-real-secret' } : null; }
    async loadProgress() { return null; }
    async loadPreferences() { return { version: 2, theme: 'light', fontSize: 'medium' }; }
    async savePreferences(theme, fontSize) {
      if (calls.saveError) throw new Error('disk failure');
      if (calls.savePending) await calls.savePending;
      calls.preferences.push({ theme, fontSize });
      return { version: 2, theme, fontSize };
    }
    async saveConfig(baseUrl, key) { return { baseUrl, key }; }
    async clearProgress() { calls.cleared = true; }
  }
  class FakeController {
    constructor() { calls.controller = this; }
    getSnapshot() {
      return { configured: true, baseUrl: 'https://example.test/fish/v1/', messages: [],
        connected: true, pendingRequestId: null, unreadCount: 1, unreadRevision: 7 };
    }
    startPolling() { this.stopped = false; }
    async stopPolling() { this.stopped = true; }
    markRead(revision) { calls.reads.push(revision); }
    runExclusive(operation) { return operation(); }
    submitMessage(text) { calls.submitted.push(text); }
  }
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => ({ workArea: area }),
    getDisplayMatching: () => ({ workArea: area }),
    getDisplayNearestPoint: () => ({ workArea: area }),
    getCursorScreenPoint: () => ({ x: 300, y: 500 })
  });
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => new Promise(() => {}),
    getPath: () => '/mock-data', setPath() {}, getVersion: () => '0.1.5', quit() { calls.quit = true; }
  });
  const electron = {
    app, BrowserWindow: FakeWindow, BaseWindow: FakeWindow, WebContentsView: FakeView, screen,
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on() {} },
    Menu: { setApplicationMenu() {}, buildFromTemplate: items => ({ popup() {}, items }) },
    Tray: class extends EventEmitter { setToolTip() {} setContextMenu() {} },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false, resize() { return this; } }) },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {},
      webRequest: { onBeforeRequest() {} } } },
    safeStorage: {}, dialog: { showErrorBox() {} }
  };
  const context = vm.createContext({
    __dirname: root, process: { platform: 'win32' }, console, Buffer,
    require(name) {
      if (name === 'electron') return electron;
      if (name === 'node:fs/promises') return { access: async () => {} };
      if (name === './src/store.cjs') return { ClientStore: FakeStore };
      if (name === './src/controller.cjs') return { FishController: FakeController };
      return name.startsWith('.') ? require(path.join(root, name)) : require(name);
    }
  });
  vm.runInContext(await fs.readFile(path.join(root, 'main.cjs'), 'utf8'), context);
  await vm.runInContext('startApplication()', context);
  const [pet, compact, reader, settings] = windows;
  const view = views[0];
  for (const window of [compact, reader]) {
    window.webContents = view.webContents;
    Object.defineProperty(window, 'state', { get: () => view.state });
  }
  function invoke(channel, window, payload, frame = window.webContents.mainFrame) {
    return handlers.get(channel)({ sender: window.webContents, senderFrame: frame }, payload);
  }
  return { pet, compact, reader, view, settings, invoke, calls, screen, nativeApp: app,
    get chat() { return view.state?.chatMode === 'reading' ? reader : compact; } };

}

test('startup keeps configured chat hidden; first setup opens only settings', async () => {
  for (const configured of [true, false]) {
    const app = await createApplication(configured);
    app.pet.emit('ready-to-show');
    app.settings.emit('ready-to-show');
    assert.equal(app.pet.isVisible(), true);
    assert.equal(app.pet.isFocused(), false);
    assert.equal(app.chat.isVisible(), false);
    assert.equal(app.settings.isVisible(), !configured);
  }
});

test('toggle and close hide the same window, blur never collapses and reading mode is reversible', async () => {
  const app = await createApplication();
  await app.invoke('fish:toggle-chat', app.pet);
  assert.equal(app.chat.isVisible(), true);
  app.chat.focused = false;
  app.chat.emit('blur');
  assert.equal(app.chat.isVisible(), true);
  await app.invoke('fish:reading', app.chat);
  assert.equal(app.chat.resizable, true);
  assert.equal(app.chat.topmost, false);
  assert.equal(app.chat.state.chatMode, 'reading');
  await app.invoke('fish:reading', app.chat);
  assert.equal(app.chat.resizable, false);
  assert.equal(app.chat.state.chatMode, 'compact');
  let prevented = false;
  app.chat.emit('close', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(app.chat.isVisible(), false);
  await app.invoke('fish:toggle-chat', app.pet);
  assert.equal(app.chat.isVisible(), true);
});

test('settings temporarily removes pet and compact chat topmost without hiding or resetting either window', async () => {
  const app = await createApplication();
  await app.invoke('fish:show-chat', app.pet);
  await app.invoke('fish:show-settings', app.chat);
  assert.equal(app.settings.isFocused(), true);
  assert.equal(app.chat.isVisible(), true);
  assert.equal(app.pet.topmost, false);
  assert.equal(app.chat.topmost, false);
  await app.invoke('fish:reading', app.chat);
  await app.invoke('fish:reading', app.chat);
  assert.equal(app.chat.topmost, false);
  await app.invoke('fish:hide-settings', app.settings);
  assert.equal(app.pet.topmost, true);
  assert.equal(app.chat.topmost, true);
  await app.invoke('fish:reading', app.chat);
  await app.invoke('fish:show-settings', app.chat);
  await app.invoke('fish:hide-settings', app.settings);
  assert.equal(app.chat.topmost, false);
  assert.equal(app.chat.state.chatMode, 'reading');
});

test('Escape hides the focused panel but does not interfere with IME composition', async () => {
  const app = await createApplication();
  await app.invoke('fish:show-chat', app.pet);
  let prevented = false;
  const event = { preventDefault() { prevented = true; } };
  app.chat.webContents.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isComposing: true });
  assert.equal(app.chat.isVisible(), true);
  assert.equal(prevented, false);
  app.chat.webContents.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isComposing: false });
  assert.equal(app.chat.isVisible(), false);
  assert.equal(prevented, true);
  await app.invoke('fish:show-settings', app.pet);
  app.settings.webContents.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isComposing: false });
  assert.equal(app.settings.isVisible(), false);
});

test('IPC checks exact page, main frame, payload and focused visible chat before read acknowledgement', async () => {
  const app = await createApplication();
  assert.equal((await app.invoke('fish:read', app.chat, 7)).code, 'CHAT_NOT_FOCUSED');
  await app.invoke('fish:show-chat', app.pet);
  assert.equal((await app.invoke('fish:read', app.chat, 7)).ok, true);
  assert.deepEqual(app.calls.reads, [7]);
  assert.equal((await app.invoke('fish:read', app.pet, 7)).code, 'IPC_DENIED');
  assert.equal((await app.invoke('fish:read', app.chat, -1)).code, 'INVALID_INPUT');
  assert.equal((await app.invoke('fish:snapshot', app.chat, undefined, { url: app.chat.webContents.mainFrame.url })).code, 'IPC_DENIED');
  assert.equal((await app.invoke('fish:theme', app.chat, 'dark')).code, 'IPC_DENIED');
  assert.equal((await app.invoke('fish:configure', app.chat, {})).code, 'IPC_DENIED');
  assert.equal((await app.invoke('fish:submit', app.settings, 'hello')).code, 'IPC_DENIED');
  assert.equal((await app.invoke('fish:toggle-chat', app.pet, true)).code, 'INVALID_INPUT');
  assert.deepEqual(app.calls.submitted, []);
});

test('same-endpoint key rotation preserves the controller and pending endpoint change remains prohibited', async () => {
  const app = await createApplication();
  const controller = app.calls.controller;
  const key = 'offline-test-key-not-secret';
  assert.equal((await app.invoke('fish:configure', app.settings, {
    baseUrl: 'https://example.test/fish/v1/', key
  })).ok, true);
  assert.equal(app.calls.controller, controller);
  assert.equal(controller.api.key, key);
  controller.pendingRequestId = '2fa23a8d-7ce0-4c29-9d32-385b98c5989e';
  assert.equal((await app.invoke('fish:configure', app.settings, {
    baseUrl: 'https://other.test/fish/v1/', key
  })).code, 'PENDING_ENDPOINT_CHANGE');
  assert.equal(controller.stopped, false);
  assert.equal(app.calls.cleared, undefined);
});

test('transparent compact and opaque reader share one page without reload or user resizing the transparent shell', async () => {
  const app = await createApplication();
  assert.equal(app.compact.options.transparent, true);
  assert.equal(app.compact.options.resizable, false);
  assert.notEqual(app.reader.options.transparent, true);
  assert.equal(app.reader.options.resizable, true);
  assert.equal(app.view.backgroundColor, '#00000000');
  assert.equal(app.view.loads, 1);
  await app.invoke('fish:show-chat', app.pet);
  const page = app.view.webContents;
  assert.deepEqual(app.compact.children, [app.view]);
  assert.ok(app.pet.shape.length > 0);
  await app.invoke('fish:reading', app.chat);
  assert.deepEqual(app.reader.children, [app.view]);
  assert.deepEqual(app.compact.children, []);
  assert.equal(app.pet.shape.length, 0);
  assert.equal(app.view.webContents, page);
  await app.invoke('fish:reading', app.chat);
  assert.deepEqual(app.compact.children, [app.view]);
  assert.equal(app.view.loads, 1);
  assert.equal(app.compact.resizable, false);
  await app.invoke('fish:hide-chat', app.chat);
  assert.equal(app.pet.shape.length, 0);
  app.nativeApp.emit('before-quit');
  assert.equal(app.view.destroyed, true);
});

test('fully covered pet hides instead of resetting its native shape and reappears without taking focus', async () => {
  for (const action of ['move', 'hide', 'reading']) {
    const app = await createApplication();
    app.pet.emit('ready-to-show');
    await app.invoke('fish:show-chat', app.pet);
    const pet = app.pet.getBounds();
    app.compact.setBounds({ x: pet.x - 50, y: pet.y - 50, width: 384, height: 420 });
    app.compact.emit('move');
    assert.equal(app.pet.isVisible(), false);
    assert.ok(app.pet.shape.length > 0);
    if (action === 'move') {
      app.compact.setPosition(pet.x - 400, pet.y - 400);
    } else if (action === 'hide') {
      await app.invoke('fish:hide-chat', app.chat);
    } else {
      await app.invoke('fish:reading', app.chat);
    }
    assert.equal(app.pet.isVisible(), true);
    assert.equal(app.pet.isFocused(), false);
  }
});

test('reading IPC returns the final target viewport for renderer scroll restoration', async () => {
  const app = await createApplication();
  await app.invoke('fish:show-chat', app.pet);
  const expanded = await app.invoke('fish:reading', app.chat);
  assert.equal(expanded.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(expanded.data)), { chatMode: 'reading', width: 760, height: 820 });
  const collapsed = await app.invoke('fish:reading', app.chat);
  assert.equal(collapsed.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(collapsed.data)), { chatMode: 'compact', width: 384, height: 500 });
});

test('font preference rejects arbitrary renderer values and preserves theme with a shared write lock', async () => {
  const app = await createApplication();
  assert.equal((await app.invoke('fish:font-size', app.chat, 'small')).code, 'IPC_DENIED');
  for (const value of ['12px', 12, null, {}, 'SMALL']) {
    assert.equal((await app.invoke('fish:font-size', app.settings, value)).code, 'INVALID_FONT_SIZE');
  }
  assert.equal((await app.invoke('fish:font-size', app.settings, 'small')).ok, true);
  assert.equal(app.chat.state.fontSize, 'small');
  assert.equal((await app.invoke('fish:theme', app.settings, 'dark')).ok, true);
  assert.equal(app.chat.state.fontSize, 'small');
  assert.equal(app.compact.options.backgroundColor, '#00000000');
  assert.equal(app.compact.backgroundColor, undefined);
  let complete;
  app.calls.savePending = new Promise(resolve => { complete = resolve; });
  const pending = app.invoke('fish:font-size', app.settings, 'large');
  assert.equal((await app.invoke('fish:theme', app.settings, 'light')).code, 'CONFIG_BUSY');
  assert.equal(app.chat.state.fontSize, 'small');
  complete();
  assert.equal((await pending).ok, true);
  app.calls.saveError = true;
  assert.equal((await app.invoke('fish:font-size', app.settings, 'medium')).ok, false);
  assert.equal(app.chat.state.fontSize, 'large');
  assert.equal(app.chat.state.theme, 'dark');
});

test('theme changes only after validation and persistence, publishing to all three pages', async () => {
  const app = await createApplication();
  assert.equal((await app.invoke('fish:theme', app.settings, 'system')).ok, false);
  assert.deepEqual(app.calls.preferences, []);
  assert.equal((await app.invoke('fish:theme', app.settings, 'dark')).ok, true);
  assert.deepEqual(app.calls.preferences, [{ theme: 'dark', fontSize: 'medium' }]);
  for (const window of [app.pet, app.chat, app.settings]) assert.equal(window.state.theme, 'dark');
});
