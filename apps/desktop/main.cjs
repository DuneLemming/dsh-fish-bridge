const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, session, safeStorage, dialog, screen, Menu, Tray, nativeImage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ClientStore } = require('./src/store.cjs');
const { FishApi } = require('./src/api.cjs');
const { FishController } = require('./src/controller.cjs');
const { ClientError, requireValue, validateConnection, validateTheme, validateFontSize } = require('./src/contract.cjs');
const { fitBounds, placeChat, placeReader, buildChatShape, buildPetShape } = require('./src/layout.cjs');

let petWindow;
let chatWindow;
let compactWindow;
let readerWindow;
let chatView;
let settingsWindow;
let tray;
let controller = null;
let store;
let config = null;
let preferences;
let saving = false;
let savingPreferences = false;
let quitting = false;
let drag = null;
let chatMode = 'compact';
let anchor = 'side';
let petOccluded = false;
const pages = new Map();

function getSnapshot() {
  const state = controller ? controller.getSnapshot() : {
    configured: false, baseUrl: '', sessionId: null, cursor: null, connected: false,
    busy: false, pendingRequestId: null, messages: [], lastRequest: null, notice: 'SETUP_REQUIRED',
    unreadCount: 0, unreadRevision: 0, historyReady: false, appearancePose: 'auto'
  };
  return { ...state, theme: preferences.theme, fontSize: preferences.fontSize, chatMode, anchor, version: app.getVersion(),
    chatVisible: Boolean(chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible()),
    chatFocused: Boolean(chatWindow && !chatWindow.isDestroyed() && chatWindow.isFocused()) };
}

function publishState() {
  const state = getSnapshot();
  for (const contents of [petWindow?.webContents, chatView?.webContents, settingsWindow?.webContents]) {
    if (contents && !contents.isDestroyed()) contents.send('fish:state', state);
  }
}

function validateSender(event, allowedPage) {
  const entry = pages.get(event.sender.id);
  requireValue(entry && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame.url === entry.url && (allowedPage === undefined ||
      (Array.isArray(allowedPage) ? allowedPage.includes(entry.page) : entry.page === allowedPage)), 'IPC_DENIED');
}

function registerHandler(channel, allowedPage, operation) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      validateSender(event, allowedPage);
      return { ok: true, data: await operation(payload) };
    } catch (error) {
      return { ok: false, code: error instanceof ClientError ? error.code : 'LOCAL_ERROR' };
    }
  });
}

function registerAction(channel, allowedPage, operation) {
  registerHandler(channel, allowedPage, payload => {
    requireValue(payload === undefined, 'INVALID_INPUT');
    return operation();
  });
}

function hardenContents(contents, page) {
  const url = pathToFileURL(path.join(__dirname, 'ui', `${page}.html`)).href;
  pages.set(contents.id, { url, page });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-frame-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  const id = contents.id;
  contents.on('destroyed', () => pages.delete(id));
  contents.on('did-fail-load', () => {
    dialog.showErrorBox('页面加载失败', '本地客户端文件无法加载，请重新解压完整安装包。');
    app.quit();
  });
  contents.on('did-finish-load', publishState);
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isComposing || page === 'pet') return;
    event.preventDefault();
    if (page === 'chat') hideChat();
    else hideSettings();
  });
  contents.loadURL(url).catch(() => app.quit());
}

function resizeChatView() {
  const bounds = chatWindow.getContentBounds();
  chatView.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
}

function syncPetShape() {
  const bounds = petWindow.getBounds();
  const visible = chatMode === 'compact' && compactWindow.isVisible();
  const chat = compactWindow.getBounds();
  const shape = visible ? buildPetShape(bounds, chat, buildChatShape(chat, anchor)) : [];
  const occluded = visible && shape.length === 0;
  // setShape([]) 表示恢复矩形；完全遮盖时隐藏人物，避免重新挡住聊天。
  if (occluded) petWindow.hide();
  else {
    petWindow.setShape(shape);
    if (petOccluded) petWindow.showInactive();
  }
  petOccluded = occluded;
}

function positionChat() {
  if (!chatWindow || chatMode !== 'compact') return;
  const pet = petWindow.getBounds();
  const area = screen.getDisplayMatching(pet).workArea;
  const placement = placeChat(pet, area);
  const changed = anchor !== placement.anchor;
  anchor = placement.anchor;
  chatWindow.setBounds(placement.bounds);
  compactWindow.setShape(buildChatShape(placement.bounds, anchor));
  resizeChatView();
  syncPetShape();
  return changed;
}

function showChat() {
  positionChat();
  chatWindow.show();
  syncPetShape();
  chatWindow.focus();
  chatView.webContents.focus();
  publishState();
}

function hideChat() {
  chatWindow.hide();
  syncPetShape();
  publishState();
}

function syncWindowLayers() {
  const settingsVisible = settingsWindow.isVisible();
  petWindow.setAlwaysOnTop(!settingsVisible);
  compactWindow.setAlwaysOnTop(!settingsVisible);
  readerWindow.setAlwaysOnTop(false);
}

function showSettings() {
  const area = screen.getDisplayMatching(petWindow.getBounds()).workArea;
  const bounds = settingsWindow.getBounds();
  settingsWindow.setMinimumSize(0, 0);
  settingsWindow.setBounds(fitBounds({ ...bounds,
    x: area.x + (area.width - bounds.width) / 2,
    y: area.y + (area.height - bounds.height) / 2 }, area));
  settingsWindow.setMinimumSize(Math.min(360, area.width), Math.min(420, area.height));
  settingsWindow.show();
  syncWindowLayers();
  settingsWindow.focus();
  publishState();
}

function hideSettings() {
  settingsWindow.hide();
  syncWindowLayers();
  publishState();
}

function toggleReading() {
  const previous = chatWindow;
  previous.hide();
  previous.contentView.removeChildView(chatView);
  chatMode = chatMode === 'compact' ? 'reading' : 'compact';
  chatWindow = chatMode === 'compact' ? compactWindow : readerWindow;
  chatWindow.contentView.addChildView(chatView);
  if (chatMode === 'reading') {
    const pet = petWindow.getBounds();
    const area = screen.getDisplayMatching(pet).workArea;
    readerWindow.setMinimumSize(0, 0);
    readerWindow.setBounds(placeReader(pet, area));
    readerWindow.setMinimumSize(Math.min(400, area.width), Math.min(420, area.height));
    anchor = 'side';
    resizeChatView();
  } else positionChat();
  syncWindowLayers();
  showChat();
  const { width, height } = chatView.getBounds();
  return { chatMode, width, height };
}

function restoreWindows() {
  for (const window of [petWindow, compactWindow, readerWindow, settingsWindow]) {
    if (!window || window.isDestroyed()) continue;
    const bounds = window.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    window.setMinimumSize(0, 0);
    window.setBounds(fitBounds(bounds, area));
    if (window === settingsWindow || window === readerWindow) {
      window.setMinimumSize(Math.min(window === settingsWindow ? 360 : 400, area.width), Math.min(420, area.height));
    }
  }
  positionChat();
  resizeChatView();
  syncPetShape();
  publishState();
}

function createWindows() {
  const icon = path.join(__dirname, 'assets', 'icon.png');
  const webPreferences = { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false,
    contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
    webviewTag: false, devTools: false, spellcheck: false, backgroundThrottling: false };
  const backgroundColor = preferences.theme === 'light' ? '#f9fbfc' : '#17212a';
  petWindow = new BrowserWindow({ width: 136, height: 166, show: false, frame: false, transparent: true,
    alwaysOnTop: true, resizable: false, skipTaskbar: true, hasShadow: false,
    backgroundColor: '#00000000', icon, webPreferences });
  const area = screen.getPrimaryDisplay().workArea;
  petWindow.setBounds(fitBounds({ x: area.x + area.width - 156, y: area.y + area.height - 186,
    width: 136, height: 166 }, area));
  compactWindow = new BaseWindow({ width: 384, height: 500, show: false, frame: false,
    transparent: true, resizable: false, maximizable: false, alwaysOnTop: true, skipTaskbar: true,
    hasShadow: false, title: 'Fish Desktop · 对话', backgroundColor: '#00000000', icon });
  readerWindow = new BaseWindow({ width: 760, height: 820, show: false, frame: false,
    resizable: true, alwaysOnTop: false, skipTaskbar: false,
    title: 'Fish Desktop · 阅读', backgroundColor, icon });
  chatView = new WebContentsView({ webPreferences: { ...webPreferences, transparent: true } });
  chatView.setBackgroundColor('#00000000');
  chatWindow = compactWindow;
  chatWindow.contentView.addChildView(chatView);
  settingsWindow = new BrowserWindow({ width: 480, height: 640, show: false, frame: false,
    resizable: true, roundedCorners: true, title: 'Fish Desktop · 设置', backgroundColor, icon, webPreferences });
  for (const window of [compactWindow, readerWindow, settingsWindow]) {
    window.on('close', event => {
      if (!quitting) {
        event.preventDefault();
        if (window === settingsWindow) hideSettings();
        else hideChat();
      }
    });
    window.on('focus', publishState);
    window.on('blur', publishState);
  }
  for (const window of [compactWindow, readerWindow]) {
    window.on('resize', () => { if (window === chatWindow) resizeChatView(); });
  }
  compactWindow.on('move', syncPetShape);
  petWindow.on('move', () => { if (positionChat()) publishState(); });
  petWindow.on('closed', () => app.quit());
  petWindow.once('ready-to-show', () => { if (!petOccluded) petWindow.showInactive(); });
  if (!config) settingsWindow.once('ready-to-show', showSettings);
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, restoreWindows);
  hardenContents(petWindow.webContents, 'pet');
  hardenContents(chatView.webContents, 'chat');
  hardenContents(settingsWindow.webContents, 'settings');
  positionChat();
}

function createMenu() {
  return Menu.buildFromTemplate([
    { label: '打开对话', click: showChat },
    { label: '设置', click: showSettings },
    { type: 'separator' },
    { label: '退出 Fish Desktop', click: () => app.quit() }
  ]);
}

function createTray() {
  const image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  requireValue(!image.isEmpty(), 'ICON_INVALID');
  tray = new Tray(image.resize({ width: 32, height: 32 }));
  tray.setToolTip('Fish Desktop');
  tray.setContextMenu(createMenu());
  tray.on('click', showChat);
}

async function configureConnection(payload) {
  const { baseUrl, key } = validateConnection(payload);
  requireValue(!saving, 'CONFIG_BUSY');
  saving = true;
  try {
    if (controller) await controller.stopPolling();
    requireValue(!controller?.pendingRequestId || config.baseUrl === baseUrl, 'PENDING_ENDPOINT_CHANGE');
    const sameEndpoint = config !== null && config.baseUrl === baseUrl;
    if (config && !sameEndpoint) await store.clearProgress();
    config = await store.saveConfig(baseUrl, key);
    const api = new FishApi(baseUrl, key, globalThis.fetch);
    if (controller && sameEndpoint) {
      controller.api = api;
    } else {
      const previousRevision = controller === null ? 0 : controller.getSnapshot().unreadRevision;
      const progress = await store.loadProgress(baseUrl);
      controller = new FishController(api, store, progress, publishState);
      controller.unreadRevision = previousRevision + 1;
    }
    controller.startPolling();
    publishState();
    return { baseUrl };
  } catch (error) {
    if (controller?.stopped) controller.startPolling();
    throw error;
  } finally {
    saving = false;
  }
}

async function changePreferences(theme, fontSize) {
  validateTheme(theme);
  validateFontSize(fontSize);
  requireValue(!savingPreferences, 'CONFIG_BUSY');
  savingPreferences = true;
  try {
    preferences = await store.savePreferences(theme, fontSize);
    const color = theme === 'light' ? '#fcfdfd' : '#24313e';
    readerWindow.setBackgroundColor(color);
    settingsWindow.setBackgroundColor(theme === 'light' ? '#f9fbfc' : '#17212a');
    publishState();
    return { theme, fontSize };
  } finally {
    savingPreferences = false;
  }
}

function movePet(action) {
  requireValue(['begin', 'move', 'end'].includes(action), 'INVALID_DRAG');
  if (action === 'end') { drag = null; return; }
  const point = screen.getCursorScreenPoint();
  if (action === 'begin') {
    drag = { point, bounds: petWindow.getBounds(), lastMove: 0, startedAt: Date.now() };
    return;
  }
  if (!drag || Date.now() - drag.lastMove < 30) return;
  if (Date.now() - drag.startedAt > 60000) { drag = null; return; }
  drag.lastMove = Date.now();
  const area = screen.getDisplayNearestPoint(point).workArea;
  const bounds = fitBounds({ ...drag.bounds,
    x: drag.bounds.x + point.x - drag.point.x, y: drag.bounds.y + point.y - drag.point.y }, area);
  petWindow.setPosition(bounds.x, bounds.y);
}

function registerIpc() {
  registerAction('fish:snapshot', undefined, getSnapshot);
  registerHandler('fish:configure', 'settings', configureConnection);
  registerHandler('fish:theme', 'settings', theme => changePreferences(theme, preferences.fontSize));
  registerHandler('fish:font-size', 'settings', fontSize => changePreferences(preferences.theme, fontSize));
  registerHandler('fish:submit', 'chat', text => {
    requireValue(controller !== null && !saving, 'NOT_CONFIGURED');
    return controller.runExclusive(() => controller.submitMessage(text));
  });
  registerHandler('fish:read', 'chat', revision => {
    requireValue(Number.isSafeInteger(revision) && revision >= 0, 'INVALID_INPUT');
    requireValue(chatWindow.isVisible() && chatWindow.isFocused(), 'CHAT_NOT_FOCUSED');
    if (controller) controller.markRead(revision);
  });
  registerAction('fish:show-chat', ['pet', 'settings'], showChat);
  registerAction('fish:toggle-chat', 'pet', () => chatWindow.isVisible() ? hideChat() : showChat());
  registerAction('fish:hide-chat', 'chat', hideChat);
  registerAction('fish:reading', 'chat', toggleReading);
  registerAction('fish:show-settings', ['pet', 'chat'], showSettings);
  registerAction('fish:hide-settings', 'settings', hideSettings);
  registerAction('fish:menu', 'pet', () => createMenu().popup({ window: petWindow }));
  registerAction('fish:quit', 'settings', () => app.quit());
  ipcMain.on('fish:drag', (event, action) => {
    try { validateSender(event, 'pet'); movePet(action); }
    catch { drag = null; }
  });
}

async function startApplication() {
  requireValue(process.platform === 'win32', 'WINDOWS_REQUIRED');
  app.setPath('userData', path.join(app.getPath('appData'), 'fish-desktop-client'));
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', event => event.preventDefault());
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const root = pathToFileURL(`${__dirname}${path.sep}`).href;
    callback({ cancel: !details.url.startsWith(root) });
  });
  await fs.access(path.join(__dirname, 'assets', 'icon.png'));
  store = new ClientStore(app.getPath('userData'), safeStorage, process.platform);
  config = await store.loadConfig();
  preferences = await store.loadPreferences();
  for (const name of ['东张西望.webm', '写代码.webm', '原地小憩沉眠.webm', '工作状态-思考冒泡.webm']) {
    await fs.access(path.join(__dirname, 'assets', 'webm', name));
  }
  if (config) {
    const progress = await store.loadProgress(config.baseUrl);
    controller = new FishController(new FishApi(config.baseUrl, config.key, globalThis.fetch), store, progress, publishState);
  }
  registerIpc();
  createWindows();
  createTray();
  controller?.startPolling();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (chatWindow) showChat(); });
  app.on('before-quit', () => {
    quitting = true;
    controller?.stopPolling();
    if (chatView && !chatView.webContents.isDestroyed()) chatView.webContents.close();
  });
  app.whenReady().then(startApplication).catch(error => {
    dialog.showErrorBox('Fish Desktop 启动失败', error instanceof ClientError ? error.code : 'LOCAL_STARTUP_ERROR');
    app.quit();
  });
}
