const { app, BaseWindow, BrowserWindow, WebContentsView, ipcMain, session, safeStorage, dialog, screen, Menu, Tray, nativeImage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { AttachmentDraft, readChosenFiles } = require('./src/attachments.cjs');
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
let positioningChat = false;
let compactShapeKey = null;
let petShapeKey = null;
let cachedChatShapeKey = null;
let cachedChatShape = [];
let attachmentOperation = false;
let submittingMessage = false;
let uncertainAttachments = null;
const attachmentDraft = new AttachmentDraft(data => {
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) return undefined; // Some valid GIF/WebP sources have no native thumbnail; Host validates bytes.
  return image.resize({ width: 112, height: 84, quality: 'good' }).toDataURL();
});
const pages = new Map();

function getSnapshot() {
  const state = controller ? controller.getSnapshot() : {
    configured: false, baseUrl: '', sessionId: null, cursor: null, connected: false,
    busy: false, pendingRequestId: null, messages: [], lastRequest: null, notice: 'SETUP_REQUIRED',
    unreadCount: 0, unreadRevision: 0, historyReady: false, appearancePose: 'auto'
  };
  attachmentDraft.bind(state.sessionId && config ? `${config.baseUrl}:${state.sessionId}` : null);
  if (uncertainAttachments) {
    if (uncertainAttachments.owner !== attachmentDraft.owner) uncertainAttachments = null;
    else if (state.lastRequest?.requestId === uncertainAttachments.requestId &&
      ['accepted', 'running', 'completed', 'failed'].includes(state.lastRequest.status)) {
      for (const id of uncertainAttachments.ids) attachmentDraft.remove(id);
      uncertainAttachments = null;
    }
  }
  return { ...state, draftAttachments: attachmentDraft.snapshot(),
    sendingAttachments: state.sendingAttachments || false,
    theme: preferences.theme, fontSize: preferences.fontSize, chatMode, anchor, version: app.getVersion(),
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
  const previous = chatView.getBounds();
  if (previous.width !== bounds.width || previous.height !== bounds.height) {
    chatView.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
  }
}

function chatShape(bounds) {
  const key = `${bounds.width}:${bounds.height}:${anchor}`;
  if (cachedChatShapeKey !== key) {
    cachedChatShape = buildChatShape(bounds, anchor);
    cachedChatShapeKey = key;
  }
  return cachedChatShape;
}

function syncPetShape() {
  if (positioningChat) return;
  const bounds = petWindow.getBounds();
  const visible = chatMode === 'compact' && compactWindow.isVisible();
  const chat = compactWindow.getBounds();
  // Shape depends on relative geometry, not the two windows' screen location.
  const key = visible ? `${bounds.width}:${bounds.height}:${chat.x - bounds.x}:${chat.y - bounds.y}:${chat.width}:${chat.height}:${anchor}` : 'uncovered';
  if (petShapeKey === key) return;
  const shape = visible ? buildPetShape(bounds, chat, chatShape(chat)) : [];
  const occluded = visible && shape.length === 0;
  // setShape([]) 表示恢复矩形；完全遮盖时隐藏人物，避免重新挡住聊天。
  if (occluded) petWindow.hide();
  else {
    petWindow.setShape(shape);
    if (petOccluded) petWindow.showInactive();
  }
  petOccluded = occluded;
  petShapeKey = key;
}

function positionChat(force = false) {
  if (!chatWindow || chatMode !== 'compact' || (!force && !compactWindow.isVisible())) return false;
  const pet = petWindow.getBounds();
  const area = screen.getDisplayMatching(pet).workArea;
  const placement = placeChat(pet, area);
  const changed = anchor !== placement.anchor;
  anchor = placement.anchor;
  const previous = chatWindow.getBounds();
  positioningChat = true;
  try {
    if (Object.keys(placement.bounds).some(key => previous[key] !== placement.bounds[key])) chatWindow.setBounds(placement.bounds);
    const shapeKey = `${placement.bounds.width}:${placement.bounds.height}:${anchor}`;
    if (compactShapeKey !== shapeKey) {
      compactWindow.setShape(chatShape(placement.bounds));
      compactShapeKey = shapeKey;
    }
    resizeChatView();
  } finally { positioningChat = false; }
  syncPetShape();
  return changed;
}

function showChat() {
  positionChat(true);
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
  petWindow.setAlwaysOnTop(true, 'screen-saver');
  compactWindow.setAlwaysOnTop(!settingsVisible, 'floating');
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
  } else positionChat(true);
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
  petWindow.once('ready-to-show', () => { syncWindowLayers(); if (!petOccluded) petWindow.showInactive(); });
  if (!config) settingsWindow.once('ready-to-show', showSettings);
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, restoreWindows);
  syncWindowLayers();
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
  requireValue(!submittingMessage && !attachmentOperation, 'BUSY');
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
      controller.initialized = false; // New transport must negotiate before advancing the shared event cursor.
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
    drag = { point, bounds: petWindow.getBounds(), startedAt: Date.now() };
    return;
  }
  if (!drag) return;
  if (Date.now() - drag.startedAt > 60000) { drag = null; return; }
  const area = screen.getDisplayNearestPoint(point).workArea;
  const bounds = fitBounds({ ...drag.bounds,
    x: drag.bounds.x + point.x - drag.point.x, y: drag.bounds.y + point.y - drag.point.y }, area);
  const current = petWindow.getBounds();
  if (current.x !== bounds.x || current.y !== bounds.y) petWindow.setPosition(bounds.x, bounds.y);
}

function editableAttachmentOwner() {
  requireValue(controller !== null && !saving, 'NOT_CONFIGURED');
  const state = controller.getSnapshot();
  requireValue(state.connected && state.sessionId, 'NOT_CONNECTED');
  requireValue(state.attachmentsSupported, 'ATTACHMENTS_UNSUPPORTED');
  requireValue(!submittingMessage && !state.sendingAttachments && !state.busy && state.pendingRequestId === null, 'BUSY');
  const owner = `${config.baseUrl}:${state.sessionId}`;
  attachmentDraft.bind(owner);
  return owner;
}

async function chooseAttachments() {
  requireValue(!attachmentOperation, 'BUSY');
  const owner = editableAttachmentOwner();
  attachmentOperation = true;
  try {
    const result = await dialog.showOpenDialog(chatWindow, { title: '添加图片或附件', properties: ['openFile', 'multiSelections'] });
    if (result.canceled) return { cancelled: true };
    const files = await readChosenFiles(result.filePaths);
    requireValue(editableAttachmentOwner() === owner, 'SESSION_CHANGED');
    attachmentDraft.add(files);
    publishState();
    return { cancelled: false };
  } finally { attachmentOperation = false; }
}

function messageAttachment(input) {
  requireValue(input && typeof input === 'object' && Object.keys(input).sort().join(',') === 'index,messageId' &&
    typeof input.messageId === 'string' && Number.isSafeInteger(input.index) && input.index >= 0, 'ATTACHMENT_INVALID');
  requireValue(controller !== null && !saving, 'NOT_CONFIGURED');
  const message = controller.messages.find(item => item.id === input.messageId);
  const attachment = message?.attachments?.[input.index];
  requireValue(attachment !== undefined, 'ATTACHMENT_INVALID');
  return { attachment, active: controller, sessionId: controller.sessionId };
}

async function previewAttachment(input) {
  const { attachment, active, sessionId } = messageAttachment(input);
  requireValue(attachment.kind === 'image', 'ATTACHMENT_INVALID');
  const { data, mediaType } = await active.api.readAttachment(input.messageId, input.index, attachment);
  requireValue(controller === active && active.sessionId === sessionId, 'SESSION_CHANGED');
  return { dataUrl: `data:${mediaType};base64,${data.toString('base64')}` };
}

async function saveAttachment(input) {
  requireValue(!attachmentOperation, 'BUSY');
  const { attachment, active, sessionId } = messageAttachment(input);
  attachmentOperation = true;
  let temporary;
  try {
    const result = await dialog.showSaveDialog(chatWindow, { title: '保存附件', defaultPath: attachment.name });
    if (result.canceled || !result.filePath) return { cancelled: true };
    requireValue(controller === active && active.sessionId === sessionId, 'SESSION_CHANGED');
    const { data } = await active.api.readAttachment(input.messageId, input.index, attachment);
    requireValue(controller === active && active.sessionId === sessionId, 'SESSION_CHANGED');
    // Only the trusted native dialog supplies the path; the renderer never does.
    temporary = path.join(path.dirname(result.filePath), `.fish-save-${randomUUID()}.tmp`);
    await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, result.filePath);
    temporary = null;
    return { cancelled: false };
  } catch (error) {
    if (error instanceof ClientError) throw error;
    throw new ClientError('ATTACHMENT_SAVE_FAILED');
  } finally {
    if (temporary) await fs.unlink(temporary).catch(() => {});
    attachmentOperation = false;
  }
}

function registerIpc() {
  registerAction('fish:snapshot', undefined, getSnapshot);
  registerHandler('fish:configure', 'settings', configureConnection);
  registerHandler('fish:theme', 'settings', theme => changePreferences(theme, preferences.fontSize));
  registerHandler('fish:font-size', 'settings', fontSize => changePreferences(preferences.theme, fontSize));
  registerHandler('fish:submit', 'chat', async text => {
    requireValue(controller !== null && !saving, 'NOT_CONFIGURED');
    requireValue(!submittingMessage && !attachmentOperation, 'BUSY');
    const active = controller;
    const expectedSessionId = active.sessionId;
    const expectedApi = active.api;
    const items = [...attachmentDraft.items];
    submittingMessage = true;
    publishState();
    try {
      const result = await active.runExclusive(() => {
        requireValue(controller === active && active.api === expectedApi && active.sessionId === expectedSessionId, 'SESSION_CHANGED');
        return active.submitMessage(text, items, expectedSessionId);
      });
      if (result && ['accepted', 'running', 'completed', 'failed'].includes(result.status)) attachmentDraft.clear();
      else if (result?.status === 'uncertain') uncertainAttachments = { owner: attachmentDraft.owner, requestId: result.requestId, ids: items.map(item => item.id) };
      return result;
    } finally { submittingMessage = false; publishState(); }
  });
  registerAction('fish:cancel-attachment-upload', 'chat', () => { controller?.cancelAttachmentUpload(); return {}; });
  registerAction('fish:choose-attachments', 'chat', chooseAttachments);
  registerHandler('fish:add-attachments', 'chat', inputs => {
    requireValue(!attachmentOperation, 'BUSY'); editableAttachmentOwner();
    attachmentDraft.add(inputs); publishState(); return {};
  });
  registerHandler('fish:remove-attachment', 'chat', id => {
    requireValue(!attachmentOperation, 'BUSY'); editableAttachmentOwner();
    attachmentDraft.remove(id); publishState(); return {};
  });
  registerHandler('fish:preview-attachment', 'chat', previewAttachment);
  registerHandler('fish:save-attachment', 'chat', saveAttachment);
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
    callback({ cancel: !details.url.startsWith(root) && !/^data:image\/(png|jpeg|webp|gif);base64,/.test(details.url) });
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
