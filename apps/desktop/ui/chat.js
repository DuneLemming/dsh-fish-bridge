(() => {
  const ui = window.fishUI;
  const history = document.getElementById('history');
  const messageList = document.getElementById('messages');
  const messageInput = document.getElementById('message');
  const sendButton = document.getElementById('send');
  const jumpButton = document.getElementById('new-messages');
  const noticeLabel = document.getElementById('notice');
  const resultPanel = document.getElementById('request-result');
  const readingButton = document.getElementById('toggle-reading');
  let latestState = null;
  let renderedMessages = [];
  let initializedHistory = false;
  let historySessionId = null;
  let submitting = false;
  let composing = false;
  let localNotice = null;
  let acknowledgedRevision = 0;
  const scheduledRevisions = new Set();
  let readingTransition = null;
  let readingBookmark = null;

  function showNotice(code) {
    localNotice = code;
    ui.showNotice(noticeLabel, code);
  }

  function isAtBottom() {
    return history.scrollHeight - history.scrollTop - history.clientHeight <= 2;
  }

  function measureTextPoint(node, offset) {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect();
  }

  function textPoint(element, offset) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (offset < node.length) return { node, offset };
      offset -= node.length;
    }
    return null;
  }

  function captureReadingPosition() {
    const position = { followBottom: isAtBottom(), scrollTop: history.scrollTop, anchor: null, appliedTop: history.scrollTop };
    if (position.followBottom) return position;
    const top = history.getBoundingClientRect().top;
    const elements = renderedMessages.map(message => message.textElement);
    if (resultPanel.open) elements.push(document.getElementById('request-reply'));
    for (const element of elements) {
      if (element.getBoundingClientRect().bottom <= top) continue;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node;
      let offset = 0;
      while ((node = walker.nextNode())) {
        const range = document.createRange();
        range.selectNodeContents(node);
        // Markdown 中表格各单元格不按垂直方向单调排列，先定位文本节点再查字符。
        const rect = range.getBoundingClientRect();
        if (node.length > 0 && rect.height > 0 && rect.bottom > top) {
          let start = 0;
          let end = node.length - 1;
          while (start < end) {
            const middle = Math.floor((start + end) / 2);
            if (measureTextPoint(node, middle).bottom <= top) start = middle + 1;
            else end = middle;
          }
          position.anchor = { element, offset: offset + start, top: measureTextPoint(node, start).top - top };
          return position;
        }
        offset += node.length;
      }
    }
    return position;
  }

  function restoreReadingPosition() {
    if (readingBookmark === null) return;
    const { followBottom, scrollTop, anchor } = readingBookmark;
    if (followBottom) history.scrollTop = history.scrollHeight;
    else if (anchor === null) history.scrollTop = scrollTop;
    else if (anchor.element.isConnected && anchor.element.textContent.length > 0) {
      const point = textPoint(anchor.element, Math.min(anchor.offset, anchor.element.textContent.length - 1));
      if (point !== null) history.scrollTop += measureTextPoint(point.node, point.offset).top - history.getBoundingClientRect().top - anchor.top;
    } else {
      // 历史重同步删除了锚点，不能再把旧内容的位置套在新消息上。
      readingBookmark = null;
      return;
    }
    readingBookmark.appliedTop = history.scrollTop;
  }

  function matchesReadingTarget(transition) {
    return readingTransition === transition && transition.target !== null &&
      latestState.chatMode === transition.target.chatMode &&
      window.innerWidth === transition.target.width && window.innerHeight === transition.target.height;
  }

  function finishReadingTransition(transition, error) {
    if (readingTransition !== transition) return;
    clearTimeout(transition.timeout);
    if (error !== null) showNotice(error);
    updateJumpButton();
    restoreReadingPosition();
    readingTransition = null;
    readingButton.disabled = false;
    if (readingBookmark !== null && readingBookmark.followBottom) readingBookmark = null;
    if (error === null) scheduleRead();
  }

  function settleReadingTransition() {
    const transition = readingTransition;
    if (transition === null || transition.framePending || !matchesReadingTarget(transition)) return;
    transition.framePending = true;
    // state 和原生 viewport 可按任意顺序到达；两帧内保持抑制，吸收布局和 scroll 事件。
    requestAnimationFrame(() => {
      if (!matchesReadingTarget(transition)) { transition.framePending = false; return; }
      restoreReadingPosition();
      requestAnimationFrame(() => {
        transition.framePending = false;
        if (matchesReadingTarget(transition)) finishReadingTransition(transition, null);
      });
    });
  }

  async function toggleReading() {
    if (latestState === null || readingTransition !== null) return;
    // 保留字符锚点而非夹取后的像素位置，未经用户滚动的往返切换才能回到同一行。
    if (readingBookmark === null) readingBookmark = captureReadingPosition();
    const transition = {
      targetMode: latestState.chatMode === 'compact' ? 'reading' : 'compact',
      target: null, timeout: null, framePending: false, userScrolling: false
    };
    readingTransition = transition;
    transition.timeout = setTimeout(() => finishReadingTransition(transition, 'LOCAL_ERROR'), 5000);
    readingButton.disabled = true;
    const result = await ui.runAction(() => window.fish.toggleReading(), showNotice);
    if (readingTransition !== transition) return;
    if (!result.ok) { finishReadingTransition(transition, result.code); return; }
    const target = result.data;
    if (target === null || typeof target !== 'object' || target.chatMode !== transition.targetMode ||
      !Number.isSafeInteger(target.width) || target.width <= 0 || !Number.isSafeInteger(target.height) || target.height <= 0) {
      finishReadingTransition(transition, 'LOCAL_ERROR');
      return;
    }
    transition.target = target;
    settleReadingTransition();
  }

  function isReadingChat() {
    return latestState !== null && latestState.chatVisible && latestState.chatFocused &&
      document.visibilityState === 'visible' && document.hasFocus();
  }

  function updateSendButton() {
    sendButton.disabled = submitting || latestState === null || !latestState.configured || !latestState.connected ||
      latestState.busy || latestState.pendingRequestId !== null || messageInput.value.trim().length === 0 ||
      messageInput.value.length > 4000;
  }

  function updateCounter() {
    ui.setText(document.getElementById('counter'), `${messageInput.value.length} / 4000`);
    updateSendButton();
  }

  function createMessage(message) {
    const article = document.createElement('article');
    article.className = message.role === 'assistant' ? 'message assistant' : 'message user';
    const label = document.createElement('span');
    label.className = 'sr-only';
    label.textContent = message.role === 'assistant' ? 'Fish' : '你';
    const text = document.createElement('div');
    text.className = 'message-content';
    window.fishMarkdown.render(text, message.text);
    article.append(label, text);
    return { id: message.id, role: message.role, text: message.text, article, textElement: text };
  }

  function renderMessages(messages) {
    const previous = new Map(renderedMessages.map(message => [message.id, message]));
    const next = messages.map(message => {
      const existing = previous.get(message.id);
      if (!existing || existing.role !== message.role) return createMessage(message);
      if (existing.text !== message.text) {
        window.fishMarkdown.render(existing.textElement, message.text);
        existing.text = message.text;
      }
      return existing;
    });
    const samePrefix = renderedMessages.length <= next.length && renderedMessages.every((message, index) => message === next[index]);
    if (samePrefix) {
      for (const message of next.slice(renderedMessages.length)) messageList.append(message.article);
    } else {
      messageList.replaceChildren(...next.map(message => message.article));
    }
    renderedMessages = next;
    document.getElementById('empty-history').hidden = messages.length !== 0;
  }

  function updateJumpButton() {
    jumpButton.hidden = readingBookmark === null ? isAtBottom() : readingBookmark.followBottom;
    ui.setText(jumpButton, latestState !== null && latestState.unreadCount > 0 ?
      `${latestState.unreadCount} 条未读 · 回到最新 ↓` : '回到最新消息 ↓');
  }

  function scheduleRead() {
    if (readingTransition !== null || (readingBookmark !== null && !readingBookmark.followBottom) ||
      !isReadingChat() || !isAtBottom() || latestState.unreadCount === 0) return;
    const revision = latestState.unreadRevision;
    if (revision <= acknowledgedRevision || scheduledRevisions.has(revision)) return;
    scheduledRevisions.add(revision);
    // 只确认本次渲染的版本，不能把下一次到达的回复一并标成已读。
    requestAnimationFrame(async () => {
      try {
        if (readingTransition !== null || (readingBookmark !== null && !readingBookmark.followBottom) ||
          !isReadingChat() || !isAtBottom()) return;
        const result = await window.fish.markRead(revision);
        if (result.ok) acknowledgedRevision = Math.max(acknowledgedRevision, revision);
      } catch {
        showNotice('LOCAL_ERROR');
      } finally {
        scheduledRevisions.delete(revision);
      }
    });
  }

  function renderRequest(request) {
    resultPanel.hidden = request === null;
    if (request === null) {
      ui.setText(document.getElementById('request-reply'), '');
      resultPanel.open = false;
      return;
    }
    ui.setText(document.getElementById('request-title'), `请求查询原文 · ${ui.getRequestStatus(request.status)}`);
    ui.setText(document.getElementById('request-reply'), request.reply === null ? '' : request.reply);
  }

  function renderState(state) {
    if (readingTransition !== null) readingTransition.userScrolling = false;
    const newSession = state.sessionId !== null && state.sessionId !== historySessionId;
    if (newSession) readingBookmark = null;
    const presentationChanged = latestState !== null &&
      (latestState.fontSize !== state.fontSize || latestState.chatMode !== state.chatMode);
    const following = readingBookmark === null ? isAtBottom() : readingBookmark.followBottom;
    const followBottom = state.historyReady && (!initializedHistory || newSession ||
      (following && (presentationChanged || (isReadingChat() && state.chatVisible && state.chatFocused))));
    const position = history.scrollTop;
    if (latestState !== null && (latestState.notice !== state.notice || latestState.lastRequest?.status !== state.lastRequest?.status)) localNotice = null;
    latestState = state;
    ui.applyTheme(state.theme);
    ui.applyFontSize(state.fontSize);
    document.documentElement.dataset.chatMode = state.chatMode;
    document.documentElement.dataset.anchor = state.chatMode === 'compact' ? state.anchor : 'side';
    const status = document.getElementById('status');
    ui.setText(status, ui.getStatus(state));
    status.dataset.connected = String(state.configured && state.connected);
    const reading = state.chatMode === 'reading';
    readingButton.title = reading ? '收起为紧凑对话' : '展开阅读';
    readingButton.setAttribute('aria-label', readingButton.title);
    readingButton.setAttribute('aria-pressed', String(reading));
    document.getElementById('expand-icon').hidden = reading;
    document.getElementById('compact-icon').hidden = !reading;
    ui.showNotice(noticeLabel, localNotice === null ? state.notice : localNotice);
    renderMessages(state.messages);
    renderRequest(state.lastRequest);
    history.scrollTop = followBottom ? history.scrollHeight : position;
    initializedHistory = state.historyReady;
    if (state.historyReady) historySessionId = state.sessionId;
    updateSendButton();
    updateJumpButton();
    if (readingBookmark !== null && (readingTransition !== null || !readingBookmark.followBottom || followBottom)) restoreReadingPosition();
    settleReadingTransition();
    scheduleRead();
  }

  async function submitMessage(event) {
    event.preventDefault();
    if (sendButton.disabled || composing) return;
    const text = messageInput.value;
    submitting = true;
    showNotice(null);
    updateSendButton();
    try {
      const result = await window.fish.submitMessage(text);
      if (!result.ok) showNotice(result.code);
      else if (result.data.status === 'rejected') showNotice('SUBMISSION_REJECTED');
      else if (result.data.status === 'uncertain') showNotice('OUTCOME_UNKNOWN');
      else if (['accepted', 'running', 'completed', 'failed'].includes(result.data.status) && messageInput.value === text) messageInput.value = '';
    } catch {
      showNotice('LOCAL_ERROR');
    } finally {
      submitting = false;
      updateCounter();
    }
  }

  function handleReadingPosition(event) {
    if (event?.type === 'scroll' && readingBookmark !== null && history.scrollTop !== readingBookmark.appliedTop) {
      if (readingTransition === null) readingBookmark = null;
      else if (readingTransition.userScrolling) readingBookmark = captureReadingPosition();
    }
    updateJumpButton();
    scheduleRead();
  }

  function beginReadingScroll(event) {
    if (event.type === 'keydown' && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
    if (readingTransition !== null) readingTransition.userScrolling = true;
  }

  function handleViewportChange() {
    if (readingTransition !== null) readingTransition.userScrolling = false;
    updateJumpButton();
    restoreReadingPosition();
    settleReadingTransition();
  }

  document.getElementById('message-form').addEventListener('submit', submitMessage);
  messageInput.addEventListener('input', updateCounter);
  messageInput.addEventListener('compositionstart', () => { composing = true; });
  messageInput.addEventListener('compositionend', () => { composing = false; updateCounter(); });
  messageInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || composing) return;
    event.preventDefault();
    document.getElementById('message-form').requestSubmit();
  });
  history.addEventListener('scroll', handleReadingPosition);
  for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) history.addEventListener(event, beginReadingScroll);
  window.addEventListener('resize', handleViewportChange);
  resultPanel.addEventListener('toggle', handleReadingPosition);
  window.addEventListener('focus', handleReadingPosition);
  document.addEventListener('visibilitychange', handleReadingPosition);
  jumpButton.addEventListener('click', () => {
    readingBookmark = null;
    history.scrollTop = history.scrollHeight;
    if (readingTransition !== null) readingBookmark = captureReadingPosition();
    handleReadingPosition();
  });
  document.getElementById('close-chat').addEventListener('click', () => ui.runAction(() => window.fish.hideChat(), showNotice));
  document.getElementById('open-settings').addEventListener('click', () => ui.runAction(() => window.fish.showSettings(), showNotice));
  readingButton.addEventListener('click', toggleReading);
  ui.observeState(renderState, showNotice);
})();
