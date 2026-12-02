(() => {
  const errorLabels = {
    SETUP_REQUIRED: '请先在设置中填写 HTTPS 地址和 API Key。',
    NOT_CONFIGURED: '尚未配置连接，请先打开设置。',
    INVALID_THEME: '主题配置无效，仅支持明亮或深色。',
    INVALID_FONT_SIZE: '字号配置无效，仅支持小、中、大三档。',
    INVALID_URL: '地址必须使用 HTTPS、以 / 结尾，且不含账号、查询参数或片段。',
    INVALID_KEY: '密钥需为 16–4096 个合法 Bearer 字符，不含 Bearer 前缀、空格或换行。',
    INVALID_TEXT: '请输入 1–4000 字符的消息，或添加附件。',
    ATTACHMENT_TOO_LARGE: '附件过大，请选择较小的文件。',
    ATTACHMENT_LIMIT: '附件数量已达上限，请移除部分附件后重试。',
    ATTACHMENTS_UNSUPPORTED: '服务端暂不支持附件，请升级服务端后重试。',
    ATTACHMENT_INVALID: '附件格式无效或无法读取，请重新选择。',
    ATTACHMENT_CHANGED: '附件已变化，请重新选择后发送。',
    SESSION_CHANGED: '会话已变化，请检查当前会话后重新添加附件。',
    ATTACHMENT_SAVE_FAILED: '附件保存失败，请重新选择保存位置后重试。',
    ATTACHMENT_UPLOAD_FAILED: '附件上传失败，草稿已保留，请重试。',
    UPLOAD_CANCELLED: '附件上传已取消，草稿已保留。',
    AUTH_REJECTED: '鉴权被拒绝，请在设置中核实地址并轮换密钥。',
    NETWORK_ERROR: '网络或 TLS 连接失败，正在重连。不会自动重发消息。',
    TIMEOUT: '请求超时，正在重试读取。不会自动重发消息。',
    HTTP_ERROR: '服务端请求失败，请检查服务状态。',
    INVALID_RESPONSE: '服务端响应不符合接口约定，请检查服务端版本。',
    HISTORY_RESYNC: '历史游标已过期，已重新读取近期历史；未重发消息。',
    SESSION_RESYNC: '服务端会话已变化，已同步当前会话。',
    OUTCOME_UNKNOWN: '发送结果待核实。仅查询原请求，请勿重复提交。',
    REQUEST_NOT_FOUND: '服务端暂未找到原请求，仍锁定发送；请联系管理员核实。',
    BUSY_NOT_SUBMITTED: '服务端忙碌，本次未提交，草稿已保留。',
    SUBMISSION_REJECTED: '服务端拒绝提交，草稿已保留。',
    PENDING_ENDPOINT_CHANGE: '存在待确认请求，不能更换地址；可为原地址轮换密钥。',
    NOT_CONNECTED: '尚未连接，消息未提交。',
    BUSY: '服务端忙碌或请求待确认，消息未提交。',
    REQUEST_FAILED: '原请求执行失败，请检查服务端。',
    STORAGE_ERROR: '本地请求状态保存失败。不要重复发送；请保留待确认请求并检查磁盘权限或空间。',
    STORAGE_WRITE_FAILED: '本地数据保存失败，请检查磁盘权限或可用空间。',
    STORAGE_RESTART_REQUIRED: '连接保存过程被中断，旧连接已停用。请先检查磁盘，再退出并重启客户端恢复；不要重复发送或删除待确认状态。',
    MIGRATION_ENDPOINT_MISMATCH: '旧客户端仍需恢复连接，请为保留的原地址重新输入 Key。',
    PROGRESS_ENDPOINT_MISMATCH: '本地待确认状态与地址不一致，不能覆盖，请先恢复原连接。',
    RESPONSE_TOO_LARGE: '响应超过 32 MiB 上限，未将截断内容当作完整回复。',
    CURSOR_AHEAD: '本地游标领先于服务端，同步已停止，请核实是否恢复了旧备份。',
    ANIMATION_PLAY_FAILED: '动画无法播放，请检查本地素材。',
    ANIMATION_FILE_INVALID: '动画素材缺失或损坏，请重新核对安装包。',
    OBSERVATION_UNAVAILABLE: '桌面观察暂不可用，请检查 Windows 版本、显示模式与连接。',
    OBSERVATION_STOP_FAILED: '桌面观察已撤权，但停止过程未确认完成，请退出客户端。',
    OBSERVATION_CONFIG_INVALID: '桌面观察配置无效，未自动启用，请检查本地配置。',
    HOST_STARTING: '客户端仍在初始化，请稍后再试。',
    HOST_START_TIMEOUT: '客户端初始化超时，请退出后重新启动。（HOST_START_TIMEOUT）',
    IPC_TRANSPORT_ERROR: '界面与本地宿主通信失败，请退出后重新启动。（IPC_TRANSPORT_ERROR）',
    IPC_DENIED: '本地界面操作校验未通过，请重新启动客户端。（IPC_DENIED）',
    WINDOW_CHAT_FAILED: '打开或收起对话窗口失败。（WINDOW_CHAT_FAILED）',
    WINDOW_READING_FAILED: '切换阅读窗口失败，已尝试恢复原窗口。（WINDOW_READING_FAILED）',
    WINDOW_READING_LAYOUT_TIMEOUT: '阅读窗口布局未能及时同步，请收起后重新展开。（WINDOW_READING_LAYOUT_TIMEOUT）',
    WINDOW_READING_TARGET_INVALID: '阅读窗口返回的尺寸无效，请重新启动。（WINDOW_READING_TARGET_INVALID）',
    WINDOW_SETTINGS_FAILED: '打开或收起设置窗口失败。（WINDOW_SETTINGS_FAILED）',
    WINDOW_MENU_FAILED: '打开人物菜单失败。（WINDOW_MENU_FAILED）',
    WINDOW_DRAG_FAILED: '启动原生拖动失败，请松开鼠标后重试。（WINDOW_DRAG_FAILED）',
    WINDOW_THEME_FAILED: '设置已保存，但窗口主题同步失败，请重新启动。（WINDOW_THEME_FAILED）',
    LOCAL_ERROR: '本地操作失败，请重试或检查客户端状态。'
  };
  const requestLabels = {
    submitting: '正在提交', accepted: '已接收', running: '处理中', completed: '已完成',
    failed: '执行失败', uncertain: '结果待核实', rejected: '未提交'
  };

  function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }

  function applyTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') throw new Error('INVALID_THEME');
    document.documentElement.dataset.theme = theme;
  }

  function applyFontSize(fontSize) {
    if (!['small', 'medium', 'large'].includes(fontSize)) throw new Error('INVALID_FONT_SIZE');
    document.documentElement.dataset.fontSize = fontSize;
  }

  function showNotice(element, code) {
    element.hidden = code === null;
    setText(element, code === null ? '' : Object.hasOwn(errorLabels, code) ? errorLabels[code] : errorLabels.LOCAL_ERROR);
  }

  function getStatus(state) {
    if (!state.configured) return '等待配置';
    if (!state.connected) return '离线 · 状态未知';
    if (state.pendingRequestId !== null && !state.busy) return '请求待核实';
    return state.busy ? '正在处理' : '已连接';
  }

  function getRequestStatus(status) {
    return requestLabels[status];
  }

  async function runAction(action, showError) {
    try {
      const result = await action();
      if (!result.ok) showError(result.code);
      return result;
    } catch {
      showError('LOCAL_ERROR');
      return { ok: false, code: 'LOCAL_ERROR' };
    }
  }

  function observeState(renderState, showError) {
    let receivedState = false;
    window.fish.onState(state => {
      receivedState = true;
      renderState(state);
    });
    runAction(() => window.fish.getSnapshot(), code => {
      // A live authoritative state may beat an earlier startup request's error.
      // Do not let that stale failure leave a warning on a healthy interface.
      if (!receivedState) showError(code);
    }).then(result => {
      if (result.ok && !receivedState) renderState(result.data);
    });
  }

  window.fishUI = Object.freeze({ setText, applyTheme, applyFontSize, showNotice, getStatus, getRequestStatus, runAction, observeState });
})();
