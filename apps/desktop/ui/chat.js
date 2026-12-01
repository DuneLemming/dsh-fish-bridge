(() => {
  const ui = window.fishUI;
  const history = document.getElementById('history');
  const messageList = document.getElementById('messages');
  const messageInput = document.getElementById('message');
  const sendButton = document.getElementById('send');
  const jumpButton = document.getElementById('new-messages');
  const noticeLabel = document.getElementById('notice');
  const attachmentsUI = window.fishAttachments;
  const messageForm = document.getElementById('message-form');
  const chooseButton = document.getElementById('choose-attachments');
  const draftList = document.getElementById('draft-attachments');
  const attachmentProgress = document.getElementById('attachment-progress');
  const cancelUploadButton = document.getElementById('cancel-attachment-upload');
  let cancellingUpload = false;
  let renderedDrafts = [];
  let renderedNodes = [];
  let changingAttachments = false;
  let dragDepth = 0;
  const readingButton = document.getElementById('toggle-reading');
  let latestState = null;
  let renderedMessages = [];
  let initializedHistory = false;
  let historySessionId = null;
  let submitting = false;
  let composing = false;
  let pendingDraft = null;
  let draftRevision = 0;
  let sessionRevision = 0;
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
    const elements = renderedMessages.flatMap(message => [message.textElement, ...message.attachmentCards]);
    for (const element of elements) {
      if (element.getBoundingClientRect().bottom <= top) continue;
      if (element.className === 'attachment-card') {
        position.anchor = { element, top: element.getBoundingClientRect().top - top, block: true };
        return position;
      }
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
    else if (anchor.element.isConnected && (anchor.block || anchor.element.textContent.length > 0)) {
      if (anchor.block) history.scrollTop += anchor.element.getBoundingClientRect().top - history.getBoundingClientRect().top - anchor.top;
      else {
        const point = textPoint(anchor.element, Math.min(anchor.offset, anchor.element.textContent.length - 1));
        if (point !== null) history.scrollTop += measureTextPoint(point.node, point.offset).top - history.getBoundingClientRect().top - anchor.top;
      }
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
    transition.timeout = setTimeout(() => finishReadingTransition(transition, 'WINDOW_READING_LAYOUT_TIMEOUT'), 5000);
    readingButton.disabled = true;
    const result = await ui.runAction(() => window.fish.toggleReading(), showNotice);
    if (readingTransition !== transition) return;
    if (!result.ok) { finishReadingTransition(transition, result.code); return; }
    const target = result.data;
    if (target === null || typeof target !== 'object' || target.chatMode !== transition.targetMode ||
      !Number.isSafeInteger(target.width) || target.width <= 0 || !Number.isSafeInteger(target.height) || target.height <= 0) {
      finishReadingTransition(transition, 'WINDOW_READING_TARGET_INVALID');
      return;
    }
    transition.target = target;
    settleReadingTransition();
  }

  function isReadingChat() {
    return latestState !== null && latestState.chatVisible && latestState.chatFocused &&
      document.visibilityState === 'visible' && document.hasFocus();
  }

  function getDrafts() {
    return Array.isArray(latestState?.draftAttachments) ? latestState.draftAttachments : [];
  }

  function attachmentActionsBlocked() {
    return submitting || changingAttachments || latestState === null || latestState.attachmentsSupported !== true ||
      !latestState.configured || !latestState.connected || latestState.busy ||
      latestState.pendingRequestId != null || latestState.sendingAttachments === true;
  }

  function updateSendButton() {
    const hasAttachments = getDrafts().length > 0;
    sendButton.disabled = submitting || changingAttachments || latestState === null || !latestState.configured || !latestState.connected ||
      latestState.busy || latestState.pendingRequestId != null || latestState.sendingAttachments === true ||
      (hasAttachments && latestState.attachmentsSupported !== true) ||
      (messageInput.value.trim().length === 0 && !hasAttachments) || messageInput.value.length > 4000;
    chooseButton.disabled = attachmentActionsBlocked();
    chooseButton.title = latestState?.attachmentsSupported === false ? '服务端需升级后才能添加附件' : '添加图片或文件';
    for (const draft of renderedDrafts) draft.button.disabled = attachmentActionsBlocked();
  }

  function preserveLayout(action) {
    const previous = readingBookmark;
    if (previous === null) readingBookmark = captureReadingPosition();
    action();
    restoreReadingPosition();
    readingBookmark = previous;
    updateJumpButton();
  }

  async function changeAttachments(action) {
    if (attachmentActionsBlocked()) return;
    changingAttachments = true;
    showNotice(null);
    updateSendButton();
    try { return await ui.runAction(action, showNotice); }
    finally { changingAttachments = false; updateSendButton(); }
  }

  function addFiles(files) {
    return changeAttachments(async () => {
      const owner = { baseUrl: latestState.baseUrl, sessionId: latestState.sessionId };
      if (files.length + getDrafts().length > 5) return { ok: false, code: 'ATTACHMENT_LIMIT' };
      const total = files.reduce((bytes, file) => bytes + (file.size || 0), 0) +
        getDrafts().reduce((bytes, file) => bytes + file.bytes, 0);
      if (total > 25 * 1024 * 1024) return { ok: false, code: 'ATTACHMENT_TOO_LARGE' };
      const added = await Promise.all(files.map(async file => ({
        name: file.name, mediaType: file.type, data: await file.arrayBuffer()
      })));
      if (latestState.baseUrl !== owner.baseUrl || latestState.sessionId !== owner.sessionId) {
        return { ok: false, code: 'SESSION_CHANGED' };
      }
      if (!latestState.connected) return { ok: false, code: 'NOT_CONNECTED' };
      if (latestState.busy || latestState.pendingRequestId != null || latestState.sendingAttachments === true) {
        return { ok: false, code: 'BUSY' };
      }
      return window.fish.addAttachments(added);
    });
  }

  function transferredFiles(transfer) {
    const files = Array.from(transfer?.files || []);
    if (files.length > 0) return files;
    return Array.from(transfer?.items || []).filter(item => item.kind === 'file')
      .map(item => item.getAsFile()).filter(Boolean);
  }

  function renderDrafts() {
    const previous = new Map(renderedDrafts.map(draft => [draft.id, draft]));
    const next = getDrafts().map(attachment => {
      const key = JSON.stringify(attachment);
      const existing = previous.get(attachment.id);
      if (existing?.key === key) return existing;
      return { id: attachment.id, key, ...attachmentsUI.createDraft(attachment,
        id => changeAttachments(() => window.fish.removeAttachment(id))) };
    });
    if (next.length !== renderedDrafts.length || next.some((draft, index) => draft !== renderedDrafts[index])) {
      preserveLayout(() => {
        draftList.replaceChildren(...next.map(draft => draft.card));
        draftList.hidden = next.length === 0;
      });
    }
    renderedDrafts = next;
    const progress = latestState.attachmentProgress;
    const uploading = latestState.sendingAttachments === true;
    document.getElementById('attachment-upload').hidden = !uploading;
    cancelUploadButton.disabled = !uploading || cancellingUpload;
    ui.setText(attachmentProgress, uploading ?
      (progress && Number.isInteger(progress.completed) && Number.isInteger(progress.total) ?
        `正在上传附件 ${progress.completed} / ${progress.total}` : '正在上传附件…') : '');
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
    text.hidden = message.text.length === 0;
    const attachments = Array.isArray(message.attachments) ? message.attachments : [];
    const attached = attachmentsUI.createHistory(message.id, attachments, showNotice, preserveLayout);
    article.append(label, text, attached.list);
    return { id: message.id, role: message.role, text: message.text, article, textElement: text,
      attachmentsKey: attachmentsUI.signature(attachments), attachmentsElement: attached.list, attachmentCards: attached.cards,
      separator: null };
  }

  function validTime(value) {
    return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function formatTime(time) {
    const date = new Date(time);
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    if (sameDay(date, today)) return `今天 ${clock}`;
    if (sameDay(date, yesterday)) return `昨天 ${clock}`;
    return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${clock}`;
  }

  function reconcileNodes(container, nodes) {
    for (let index = 0; index < nodes.length; index += 1) {
      const current = container.children[index];
      if (current !== nodes[index]) {
        if (current) container.insertBefore(nodes[index], current);
        else container.append(nodes[index]);
      }
    }
    while (container.children.length > nodes.length) container.removeChild(container.children[nodes.length]);
  }

  function renderMessages(messages) {
    const previous = new Map(renderedMessages.map(message => [message.id, message]));
    const next = [];
    const nodes = [];
    const seen = new Set();
    let previousTime = null;
    let lastKnownTime = null;
    for (const message of messages) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      let existing = previous.get(message.id);
      if (!existing || existing.role !== message.role) existing = createMessage(message);
      if (existing.text !== message.text) {
        window.fishMarkdown.render(existing.textElement, message.text);
        existing.textElement.hidden = message.text.length === 0;
        existing.text = message.text;
      }
      const attachments = Array.isArray(message.attachments) ? message.attachments : [];
      const attachmentsKey = attachmentsUI.signature(attachments);
      if (existing.attachmentsKey !== attachmentsKey) {
        const attached = attachmentsUI.createHistory(message.id, attachments, showNotice, preserveLayout);
        existing.article.replaceChild(attached.list, existing.attachmentsElement);
        existing.attachmentsElement = attached.list;
        existing.attachmentCards = attached.cards;
        existing.attachmentsKey = attachmentsKey;
      }
      const time = validTime(message.time) ? message.time : null;
      const separate = time !== null && (lastKnownTime === null ||
        !sameDay(new Date(time), new Date(lastKnownTime)) ||
        (previousTime !== null && time - previousTime >= 5 * 60 * 1000));
      if (separate) {
        if (existing.separator === null) {
          existing.separator = document.createElement('time');
          existing.separator.className = 'time-separator';
        }
        const precise = new Date(time).toLocaleString();
        ui.setText(existing.separator, formatTime(time));
        existing.separator.dateTime = new Date(time).toISOString();
        existing.separator.title = precise;
        existing.separator.setAttribute('aria-label', precise);
        nodes.push(existing.separator);
      }
      if (time !== null) lastKnownTime = time;
      previousTime = time;
      nodes.push(existing.article);
      next.push(existing);
    }
    if (renderedNodes.length !== nodes.length || nodes.some((node, index) => node !== renderedNodes[index])) {
      reconcileNodes(messageList, nodes);
    }
    renderedNodes = nodes;
    renderedMessages = next;
    document.getElementById('empty-history').hidden = next.length !== 0;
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

  function settlePendingDraft(state) {
    if (pendingDraft === null) return;
    const pending = pendingDraft;
    if (pending.sessionRevision !== sessionRevision || pending.draftRevision !== draftRevision) {
      pendingDraft = null;
      return;
    }
    const request = state.lastRequest;
    if (request?.requestId !== pending.requestId ||
      !['accepted', 'running', 'completed', 'failed'].includes(request.status)) return;
    pendingDraft = null;
    if (messageInput.value === pending.text) {
      messageInput.value = '';
      updateCounter();
    }
    if (localNotice === 'OUTCOME_UNKNOWN') showNotice(state.notice === 'OUTCOME_UNKNOWN' ? null : state.notice);
  }

  function renderState(state) {
    if (latestState !== null && (state.sessionId !== latestState.sessionId || state.baseUrl !== latestState.baseUrl)) {
      sessionRevision += 1;
      pendingDraft = null;
    }
    if (readingTransition !== null) readingTransition.userScrolling = false;
    const newSession = state.sessionId !== null && state.sessionId !== historySessionId;
    if (newSession) { readingBookmark = null; renderedMessages = []; }
    const presentationChanged = latestState !== null &&
      (latestState.fontSize !== state.fontSize || latestState.chatMode !== state.chatMode);
    const following = readingBookmark === null ? isAtBottom() : readingBookmark.followBottom;
    const followBottom = state.historyReady && (!initializedHistory || newSession ||
      (following && (presentationChanged || (isReadingChat() && state.chatVisible && state.chatFocused))));
    const position = history.scrollTop;
    const transientBookmark = !newSession && !followBottom && !isAtBottom() && readingBookmark === null ? captureReadingPosition() : null;
    if (latestState !== null && (latestState.notice !== state.notice || latestState.lastRequest?.status !== state.lastRequest?.status)) localNotice = null;
    latestState = state;
    settlePendingDraft(state);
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
    renderDrafts();
    history.scrollTop = followBottom ? history.scrollHeight : position;
    if (transientBookmark !== null) {
      readingBookmark = transientBookmark;
      restoreReadingPosition();
      readingBookmark = null;
    }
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
    const submittedDraftRevision = draftRevision;
    const submittedSessionRevision = sessionRevision;
    pendingDraft = null;
    submitting = true;
    showNotice(null);
    updateSendButton();
    try {
      const result = await ui.runAction(() => window.fish.submitMessage(text), showNotice);
      if (!result.ok) showNotice(result.code);
      else if (result.data.status === 'rejected') showNotice('SUBMISSION_REJECTED');
      else if (result.data.status === 'uncertain') {
        showNotice('OUTCOME_UNKNOWN');
        if (typeof result.data.requestId === 'string' && result.data.requestId.length > 0 &&
          submittedSessionRevision === sessionRevision && submittedDraftRevision === draftRevision) {
          pendingDraft = { requestId: result.data.requestId, text,
            sessionRevision: submittedSessionRevision, draftRevision: submittedDraftRevision };
          settlePendingDraft(latestState);
        }
      }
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

  messageForm.addEventListener('submit', submitMessage);
  chooseButton.addEventListener('click', () => changeAttachments(() => window.fish.chooseAttachments()));
  cancelUploadButton.addEventListener('click', async () => {
    if (latestState?.sendingAttachments !== true || cancellingUpload) return;
    cancellingUpload = true;
    cancelUploadButton.disabled = true;
    try { await ui.runAction(() => window.fish.cancelAttachmentUpload(), showNotice); }
    finally { cancellingUpload = false; cancelUploadButton.disabled = latestState?.sendingAttachments !== true; }
  });
  messageForm.addEventListener('paste', event => {
    const files = transferredFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    return addFiles(files);
  });
  function isFileDrag(event) {
    return Array.from(event.dataTransfer?.types || []).includes('Files') || transferredFiles(event.dataTransfer).length > 0;
  }
  // 阻止文件落在输入区之外时触发 Electron 默认导航。
  document.addEventListener('dragover', event => { if (isFileDrag(event)) event.preventDefault(); });
  document.addEventListener('drop', event => { if (isFileDrag(event)) event.preventDefault(); });
  messageForm.addEventListener('dragenter', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth += 1;
    messageForm.classList[attachmentActionsBlocked() ? 'remove' : 'add']('dragging-files');
  });
  messageForm.addEventListener('dragover', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = attachmentActionsBlocked() ? 'none' : 'copy';
  });
  messageForm.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) messageForm.classList.remove('dragging-files');
  });
  messageForm.addEventListener('drop', event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth = 0;
    messageForm.classList.remove('dragging-files');
    const files = transferredFiles(event.dataTransfer);
    if (files.length > 0) return addFiles(files);
  });
  messageInput.addEventListener('input', () => { draftRevision += 1; pendingDraft = null; updateCounter(); });
  messageInput.addEventListener('compositionstart', () => { composing = true; draftRevision += 1; pendingDraft = null; });
  messageInput.addEventListener('compositionend', () => { composing = false; updateCounter(); });
  messageInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229 || composing) return;
    event.preventDefault();
    document.getElementById('message-form').requestSubmit();
  });
  history.addEventListener('scroll', handleReadingPosition);
  for (const event of ['wheel', 'touchmove', 'pointerdown', 'keydown']) history.addEventListener(event, beginReadingScroll);
  window.addEventListener('resize', handleViewportChange);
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
