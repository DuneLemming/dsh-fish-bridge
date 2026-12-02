(() => {
  const ui = window.fishUI;
  const pet = document.getElementById('pet');
  const animation = document.getElementById('animation');
  const unreadButton = document.getElementById('unread');
  const animationFiles = {
    idle: '../assets/webm/东张西望.webm',
    coding: '../assets/webm/写代码.webm',
    thinking: '../assets/webm/工作状态-思考冒泡.webm',
    offline: '../assets/webm/原地小憩沉眠.webm'
  };
  let currentAnimation = null;
  let pointerStart = null;
  let moved = false;
  let moveScheduled = false;
  let dragEpoch = 0;

  function showError(code) {
    ui.showNotice(document.getElementById('error'), code);
  }

  function renderState(state) {
    ui.applyTheme(state.theme);
    const observation = state.desktopObservation;
    const indicator = document.getElementById('observation-indicator');
    indicator.hidden = !observation?.enabled;
    const capturing = ['capturing', 'uploading'].includes(observation?.state);
    indicator.dataset.active = String(capturing);
    ui.setText(indicator, capturing ? '正在看一帧' : observation?.state === 'error' ? '看屏暂不可用' : '可看屏幕');
    pet.setAttribute('aria-expanded', String(state.chatVisible));
    unreadButton.hidden = state.unreadCount === 0;
    unreadButton.setAttribute('aria-label', `打开 ${state.unreadCount} 条未读回复`);
    unreadButton.title = `${state.unreadCount} 条未读回复`;
    const explicit = ['idle', 'coding', 'thinking'].includes(state.appearancePose) ? state.appearancePose : null;
    const mode = !state.connected ? 'offline' : explicit ?? (state.busy ? 'coding' : 'idle');
    const description = { idle: '东张西望', coding: '写代码', thinking: '在琢磨事情', offline: '离线 · 小憩' }[mode];
    pet.title = description;
    pet.setAttribute('aria-label', `${description}；单击展开或隐藏对话，拖动移动桌宠`);
    if (currentAnimation === mode) return;
    currentAnimation = mode;
    animation.src = animationFiles[mode];
    animation.play().catch(error => {
      if (error.name !== 'AbortError') showError('ANIMATION_PLAY_FAILED');
    });
  }

  function movePet(action) {
    try {
      window.fish.movePet(action);
    } catch {
      showError('LOCAL_ERROR');
    }
  }

  function toggleChat() {
    pet.classList.remove('pulse');
    requestAnimationFrame(() => pet.classList.add('pulse'));
    return ui.runAction(() => window.fish.toggleChat(), showError);
  }

  function finishDrag(event) {
    if (pointerStart === null || event.pointerId !== pointerStart.id) return;
    const dragged = moved || Math.hypot(event.screenX - pointerStart.x, event.screenY - pointerStart.y) > 4;
    // Flush the newest cursor position before ending; never lose the last move
    // when pointerup arrives before the scheduled animation frame.
    if (moved && event.type === 'pointerup') movePet('move');
    pointerStart = null;
    moveScheduled = false;
    dragEpoch += 1;
    movePet('end');
    pet.classList.remove('dragging');
    if (pet.hasPointerCapture(event.pointerId)) pet.releasePointerCapture(event.pointerId);
    if (!dragged && event.type === 'pointerup') toggleChat();
  }

  pet.addEventListener('pointerdown', event => {
    if (event.button !== 0 || pointerStart !== null) return;
    pointerStart = { x: event.screenX, y: event.screenY, id: event.pointerId };
    moved = false;
    moveScheduled = false;
    dragEpoch += 1;
    pet.setPointerCapture(event.pointerId);
    movePet('begin');
  });
  pet.addEventListener('pointermove', event => {
    if (pointerStart === null || event.pointerId !== pointerStart.id) return;
    if (Math.hypot(event.screenX - pointerStart.x, event.screenY - pointerStart.y) > 4) moved = true;
    if (!moved) return;
    pet.classList.add('dragging');
    if (moveScheduled) return;
    moveScheduled = true;
    const epoch = dragEpoch;
    requestAnimationFrame(() => {
      if (epoch !== dragEpoch) return;
      moveScheduled = false;
      if (pointerStart !== null && moved) movePet('move');
    });
  });
  pet.addEventListener('pointerup', finishDrag);
  pet.addEventListener('pointercancel', finishDrag);
  pet.addEventListener('lostpointercapture', () => {
    if (pointerStart === null) return;
    pointerStart = null;
    moveScheduled = false;
    dragEpoch += 1;
    pet.classList.remove('dragging');
    movePet('end');
  });
  pet.addEventListener('keydown', event => {
    if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
      event.preventDefault();
      toggleChat();
    }
  });
  pet.addEventListener('click', event => { if (event.detail === 0) toggleChat(); });
  pet.addEventListener('contextmenu', event => { event.preventDefault(); ui.runAction(() => window.fish.showMenu(), showError); });
  animation.addEventListener('error', () => showError('ANIMATION_FILE_INVALID'));
  unreadButton.addEventListener('click', () => ui.runAction(() => window.fish.showChat(), showError));
  document.getElementById('observation-indicator').addEventListener('click', () => ui.runAction(() => window.fish.showSettings(), showError));
  ui.observeState(renderState, showError);
})();
