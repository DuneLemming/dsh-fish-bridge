(() => {
  const ui = window.fishUI;
  const baseUrlInput = document.getElementById('base-url');
  const keyInput = document.getElementById('api-key');
  const configureButton = document.getElementById('configure');
  const noticeLabel = document.getElementById('notice');
  const savedLabel = document.getElementById('connection-saved');
  const lightButton = document.getElementById('theme-light');
  const darkButton = document.getElementById('theme-dark');
  const fontButtons = ['small', 'medium', 'large'].map(value => ({ value, element: document.getElementById(`font-${value}`) }));
  const preferenceButtons = [lightButton, darkButton, ...fontButtons.map(button => button.element)];
  let initialized = false;
  let localNotice = null;
  let updatingPreferences = false;
  let observationEnabled = false;
  let updatingObservation = false;
  const observationButton = document.getElementById('desktop-observation-toggle');
  const observationStates = { disabled: '已关闭', waiting: '等待连接', unsupported: '服务端不支持', listing: '检查显示器', ready: '已允许 · 等待鱼调用', capturing: '正在取一帧', uploading: '正在返回图片', stopping: '正在停止', error: '暂不可用' };

  function showNotice(code) {
    localNotice = code;
    ui.showNotice(noticeLabel, code);
  }

  function clearKey() {
    keyInput.value = '';
  }

  function renderTheme(theme) {
    ui.applyTheme(theme);
    lightButton.setAttribute('aria-pressed', String(theme === 'light'));
    darkButton.setAttribute('aria-pressed', String(theme === 'dark'));
  }

  function renderFontSize(fontSize) {
    ui.applyFontSize(fontSize);
    for (const button of fontButtons) button.element.setAttribute('aria-pressed', String(button.value === fontSize));
  }

  function renderState(state) {
    renderTheme(state.theme);
    renderFontSize(state.fontSize);
    if (!initialized) {
      baseUrlInput.value = state.baseUrl;
      initialized = true;
      if (!state.configured) baseUrlInput.focus();
    }
    ui.setText(document.getElementById('connection-status'), ui.getStatus(state));
    ui.setText(document.getElementById('key-status'), state.configured ? '已保存 · 输入新密钥可轮换' : '尚未配置');
    ui.setText(document.getElementById('diagnostic-status'), ui.getStatus(state));
    ui.setText(document.getElementById('session'), state.sessionId === null ? '尚无会话' : state.sessionId);
    ui.setText(document.getElementById('cursor'), String(state.cursor));
    ui.setText(document.getElementById('pending-request'), state.pendingRequestId === null ? '无' : state.pendingRequestId);
    ui.setText(document.getElementById('request-id'), state.lastRequest === null ? '无' : state.lastRequest.requestId);
    ui.setText(document.getElementById('request-status'), state.lastRequest === null ? '无' : ui.getRequestStatus(state.lastRequest.status));
    ui.setText(document.getElementById('diagnostic-notice'), state.notice === null ? '无' : state.notice);
    ui.showNotice(noticeLabel, localNotice === null ? state.notice : localNotice);
    const observation = state.desktopObservation;
    document.getElementById('desktop-observation-section').hidden = !observation || typeof window.fish.setDesktopObservation !== 'function';
    if (observation) {
      observationEnabled = observation.enabled === true;
      observationButton.setAttribute('aria-pressed', String(observationEnabled));
      ui.setText(observationButton, observationEnabled ? '关闭桌面观察' : '开启桌面观察');
      ui.setText(document.getElementById('desktop-observation-status'), observationStates[observation.state] || '暂不可用');
      const error = document.getElementById('desktop-observation-error');
      error.hidden = !observation.error;
      ui.setText(error, observation.error ? '暂无法提供画面，请检查屏幕模式、锁屏状态或重试连接。错误码：' + observation.error : '');
    }
  }

  async function configureConnection(event) {
    event.preventDefault();
    if (configureButton.disabled) return;
    let key = keyInput.value;
    clearKey();
    configureButton.disabled = true;
    keyInput.disabled = true;
    baseUrlInput.disabled = true;
    savedLabel.hidden = true;
    showNotice(null);
    try {
      const pending = window.fish.configureConnection(baseUrlInput.value, key);
      key = '';
      const result = await pending;
      if (!result.ok) showNotice(result.code);
      else {
        baseUrlInput.value = result.data.baseUrl;
        savedLabel.hidden = false;
      }
    } catch {
      showNotice('LOCAL_ERROR');
    } finally {
      key = '';
      clearKey();
      keyInput.disabled = false;
      baseUrlInput.disabled = false;
      configureButton.disabled = false;
    }
  }

  async function updatePreference(action) {
    if (updatingPreferences) return;
    updatingPreferences = true;
    for (const button of preferenceButtons) button.disabled = true;
    showNotice(null);
    try {
      await ui.runAction(action, showNotice);
    } finally {
      updatingPreferences = false;
      for (const button of preferenceButtons) button.disabled = false;
    }
  }

  observationButton.addEventListener('click', async () => {
    if (updatingObservation || typeof window.fish.setDesktopObservation !== 'function') return;
    updatingObservation = true; observationButton.disabled = true;
    try { await ui.runAction(() => window.fish.setDesktopObservation(!observationEnabled), showNotice); }
    finally { updatingObservation = false; observationButton.disabled = false; }
  });

  document.getElementById('connection-form').addEventListener('submit', configureConnection);
  document.getElementById('close-settings').addEventListener('click', () => {
    clearKey();
    return ui.runAction(() => window.fish.hideSettings(), showNotice);
  });
  window.addEventListener('blur', clearKey);
  window.addEventListener('pagehide', clearKey);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') clearKey(); });
  lightButton.addEventListener('click', () => updatePreference(() => window.fish.setTheme('light')));
  darkButton.addEventListener('click', () => updatePreference(() => window.fish.setTheme('dark')));
  for (const button of fontButtons) button.element.addEventListener('click', () => updatePreference(() => window.fish.setFontSize(button.value)));
  document.getElementById('quit').addEventListener('click', () => { clearKey(); return ui.runAction(() => window.fish.quitApplication(), showNotice); });
  ui.observeState(renderState, showNotice);
})();
