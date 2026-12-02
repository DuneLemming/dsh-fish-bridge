const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..', 'ui');

function createEventTarget() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
    async dispatch(name, properties = {}) {
      const event = { type: name, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...properties };
      for (const callback of listeners.get(name) || []) await callback(event);
      return event;
    }
  };
}

function createTextNode(text) {
  return { nodeType: 3, textContent: text, get length() { return this.textContent.length; },
    get isConnected() { return this.parentElement?.isConnected ?? false; } };
}

function walkText(element) {
  return element.childNodes.flatMap(node => node.nodeType === 3 ? [node] : walkText(node));
}

function createElement(tagName = 'div') {
  let scrollTop = 0;
  const classes = new Set();
  const captures = new Set();
  const element = {
    ...createEventTarget(), nodeType: 1, tagName: tagName.toUpperCase(), value: '', hidden: false, disabled: false, open: false, className: '', childNodes: [],
    get children() { return this.childNodes.filter(node => node.nodeType === 1); },
    dataset: {}, attributes: new Map(), scrollHeight: 100, clientHeight: 100, textWrites: 0, replacements: 0, appends: 0,
    get textContent() { return this.childNodes.map(node => node.textContent).join(''); },
    set textContent(value) { this.replaceChildren(); if (value) this.append(createTextNode(value)); this.textWrites += 1; },
    get firstChild() { return this.childNodes[0] ?? null; },
    isConnected: true,
    getBoundingClientRect() { return { top: 0, bottom: 100 }; },
    measureText() { return this.getBoundingClientRect(); },
    get scrollTop() { return scrollTop; },
    set scrollTop(value) { scrollTop = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
    replaceChildren(...children) {
      for (const node of this.childNodes) { node.parentElement = null; if (node.nodeType === 1) node.isConnected = false; }
      this.childNodes = []; this.append(...children); this.replacements += 1;
    },
    append(...children) {
      for (let child of children) {
        if (typeof child === 'string') child = createTextNode(child);
        if (child.parentElement) {
          const siblings = child.parentElement.childNodes;
          siblings.splice(siblings.indexOf(child), 1);
        }
        child.parentElement = this;
        if (child.nodeType === 1) child.isConnected = true;
        this.childNodes.push(child);
      }
      this.appends += children.length;
    },
    insertBefore(child, before) {
      if (child.parentElement) child.parentElement.removeChild(child);
      const index = this.childNodes.indexOf(before);
      assert.ok(index >= 0);
      this.childNodes.splice(index, 0, child);
      child.parentElement = this;
      child.isConnected = true;
    },
    removeChild(child) {
      const index = this.childNodes.indexOf(child);
      assert.ok(index >= 0);
      this.childNodes.splice(index, 1);
      child.parentElement = null;
      child.isConnected = false;
      return child;
    },
    replaceChild(child, previous) {
      this.insertBefore(child, previous);
      this.removeChild(previous);
      return previous;
    },
    setAttribute(name, value) { this.attributes.set(name, value); },
    getAttribute(name) { return this.attributes.get(name); },
    classList: { add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains(name) { return classes.has(name); } },
    focus() { this.focused = true; },
    setPointerCapture(id) { captures.add(id); },
    hasPointerCapture(id) { return captures.has(id); },
    releasePointerCapture(id) { captures.delete(id); },
    play() { this.plays = (this.plays || 0) + 1; return Promise.resolve(); }
  };
  element.requestSubmit = () => element.dispatch('submit');
  return element;
}

async function createRenderer(name = 'chat', overrides = {}) {
  const elements = new Map();
  const html = await fs.readFile(path.join(root, `${name}.html`), 'utf8');
  for (const match of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    const element = createElement();
    element.hidden = /\bhidden(?:\s|>)/.test(match[0]);
    element.disabled = /\bdisabled(?:\s|>)/.test(match[0]);
    elements.set(match[1], element);
  }
  const document = {
    ...createEventTarget(), documentElement: createElement(), visibilityState: 'visible', focused: true,
    hasFocus() { return this.focused; },
    getElementById(id) { assert.ok(elements.has(id), `Missing element ${id}`); return elements.get(id); },
    createElement, createTextNode,
    createTreeWalker(element) {
      const nodes = walkText(element);
      let index = 0;
      return { nextNode() { return nodes[index++] ?? null; } };
    },
    createRange() {
      return {
        selectNodeContents(node) { this.node = node; this.whole = true; },
        setStart(node, offset) { assert.ok(offset < node.length); this.node = node; this.offset = offset; this.whole = false; },
        setEnd(node, offset) { assert.ok(offset <= node.length); },
        getBoundingClientRect() {
          let element = this.node.parentElement;
          while (element.parentElement && element.className !== 'message-content') element = element.parentElement;
          const nodes = walkText(element);
          const preceding = nodes.slice(0, nodes.indexOf(this.node)).reduce((total, node) => total + node.length, 0);
          if (this.whole) {
            const start = element.measureText(preceding);
            const end = element.measureText(preceding + this.node.length - 1);
            return { top: start.top, bottom: end.bottom, height: end.bottom - start.top };
          }
          return element.measureText(preceding + this.offset);
        }
      };
    }
  };
  let receiveState;
  const calls = [];
  const fish = {
    onState(callback) { receiveState = callback; },
    getSnapshot() { return new Promise(() => {}); }
  };
  for (const method of ['submitMessage', 'configureConnection', 'showChat', 'toggleChat', 'hideChat', 'toggleReading',
    'showSettings', 'hideSettings', 'setTheme', 'setFontSize', 'markRead', 'showMenu', 'quitApplication', 'movePet',
    'chooseAttachments', 'addAttachments', 'removeAttachment', 'previewAttachment', 'saveAttachment', 'cancelAttachmentUpload']) {
    fish[method] = (...args) => { calls.push({ method, args }); return Promise.resolve({ ok: true, data: {} }); };
  }
  Object.assign(fish, overrides);
  const window = { ...createEventTarget(), document, fish, innerWidth: 384, innerHeight: 500 };
  const frames = [];
  const timers = new Map();
  let timerId = 0;
  const context = vm.createContext({
    document, window, NodeFilter: { SHOW_TEXT: 4 }, requestAnimationFrame(callback) { frames.push(callback); },
    setTimeout(callback) { timerId += 1; timers.set(timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); }
  });
  for (const [, script] of html.matchAll(/<script src="([^"]+)" defer><\/script>/g)) {
    vm.runInContext(await fs.readFile(path.join(root, script), 'utf8'), context);
  }
  return {
    elements, fish, document, window, calls, frames, timers, renderState: state => receiveState(state),
    async flushFrames() { for (const callback of frames.splice(0)) await callback(); }
  };
}

function createState(messages = [], properties = {}) {
  return {
    configured: true, baseUrl: 'https://api.example.test/fish/v1/', sessionId: 's', cursor: 1,
    connected: true, busy: false, pendingRequestId: null, messages, lastRequest: null, notice: null, historyReady: true,
    theme: 'light', fontSize: 'medium', chatMode: 'compact', chatVisible: true, chatFocused: true, anchor: 'upper-left', unreadCount: 0, unreadRevision: 0,
    ...properties
  };
}

function getCalls(renderer, method) {
  return renderer.calls.filter(call => call.method === method).map(call => call.args);
}

async function writeDraft(renderer, text = '请检查当前任务是否已完成') {
  const input = renderer.elements.get('message');
  input.value = text;
  await input.dispatch('input');
  return input;
}

test('all windows apply the persisted manual theme and settings changes use fixed IPC', async () => {
  for (const name of ['chat', 'settings', 'pet']) {
    const renderer = await createRenderer(name);
    renderer.renderState(createState());
    assert.equal(renderer.document.documentElement.dataset.theme, 'light');
    renderer.renderState(createState([], { theme: 'dark' }));
    assert.equal(renderer.document.documentElement.dataset.theme, 'dark');
    if (name === 'settings') {
      assert.equal(renderer.elements.get('theme-dark').getAttribute('aria-pressed'), 'true');
      await renderer.elements.get('theme-light').dispatch('click');
      assert.deepEqual(getCalls(renderer, 'setTheme'), [['light']]);
      assert.equal(renderer.document.documentElement.dataset.theme, 'dark');
      renderer.renderState(createState([], { theme: 'light' }));
      assert.equal(renderer.document.documentElement.dataset.theme, 'light');
    }
  }
});

test('chat and settings apply all persisted font sizes from snapshots and state publications', async () => {
  for (const name of ['chat', 'settings']) {
    const renderer = await createRenderer(name, { getSnapshot: async () => ({ ok: true, data: createState() }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(renderer.document.documentElement.dataset.fontSize, 'medium');
    for (const fontSize of ['small', 'large', 'medium']) {
      renderer.renderState(createState([], { fontSize }));
      assert.equal(renderer.document.documentElement.dataset.fontSize, fontSize);
      if (name === 'settings') {
        for (const value of ['small', 'medium', 'large']) {
          assert.equal(renderer.elements.get(`font-${value}`).getAttribute('aria-pressed'), String(value === fontSize));
        }
      }
    }
  }
});

test('desktop observation is default hidden on legacy host and toggles only through authoritative native state', async () => {
  const legacy = await createRenderer('settings');
  legacy.renderState(createState());
  assert.equal(legacy.elements.get('desktop-observation-section').hidden, true);
  const calls = [];
  const renderer = await createRenderer('settings', { setDesktopObservation: async enabled => { calls.push(enabled); return { ok: true }; } });
  renderer.renderState(createState([], { desktopObservation: { enabled: false, state: 'disabled', error: null } }));
  const button = renderer.elements.get('desktop-observation-toggle');
  assert.equal(renderer.elements.get('desktop-observation-section').hidden, false);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  await button.dispatch('click');
  assert.deepEqual(calls, [true]);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  renderer.renderState(createState([], { desktopObservation: { enabled: true, state: 'ready', error: null } }));
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  await button.dispatch('click'); assert.deepEqual(calls,[true,false]);
});

test('desktop observation badge distinguishes allowed from taking one frame without restarting animation', async () => {
  const renderer=await createRenderer('pet');
  renderer.renderState(createState());
  assert.equal(renderer.elements.get('observation-indicator').hidden,true);
  renderer.renderState(createState([], { desktopObservation: {enabled:true,state:'ready'} }));
  assert.equal(renderer.elements.get('observation-indicator').textContent,'可看屏幕');
  renderer.renderState(createState([], { desktopObservation: {enabled:true,state:'capturing'} }));
  assert.equal(renderer.elements.get('observation-indicator').textContent,'正在看一帧');
  assert.equal(renderer.elements.get('animation').plays,1);
  await renderer.elements.get('observation-indicator').dispatch('click');
  assert.deepEqual(getCalls(renderer,'showSettings'),[[]]);
});

test('font size validation rejects missing and unknown values without a default fallback', async () => {
  for (const name of ['chat', 'settings']) {
    const renderer = await createRenderer(name);
    renderer.renderState(createState());
    for (const fontSize of [undefined, null, '', 'normal', 'MEDIUM', 14, {}, ['small']]) {
      assert.throws(() => renderer.renderState(createState([], { fontSize })), /INVALID_FONT_SIZE/);
      assert.equal(renderer.document.documentElement.dataset.fontSize, 'medium');
    }
  }
});

test('font controls use fixed IPC values and wait for authoritative state before selecting', async () => {
  const renderer = await createRenderer('settings');
  renderer.renderState(createState());
  let previous = 'medium';
  for (const fontSize of ['small', 'large', 'medium']) {
    await renderer.elements.get(`font-${fontSize}`).dispatch('click');
    assert.equal(renderer.document.documentElement.dataset.fontSize, previous);
    assert.equal(renderer.elements.get(`font-${previous}`).getAttribute('aria-pressed'), 'true');
    renderer.renderState(createState([], { fontSize }));
    assert.equal(renderer.document.documentElement.dataset.fontSize, fontSize);
    previous = fontSize;
  }
  assert.deepEqual(getCalls(renderer, 'setFontSize'), [['small'], ['large'], ['medium']]);
});

for (const preference of ['theme', 'font']) {
  test(`${preference} updates share one lock and never overwrite a newer state publication`, async () => {
    const renderer = await createRenderer('settings');
    renderer.renderState(createState());
    const ids = ['theme-light', 'theme-dark', 'font-small', 'font-medium', 'font-large'];
    const method = preference === 'theme' ? 'setTheme' : 'setFontSize';
    let complete;
    renderer.fish[method] = value => {
      renderer.calls.push({ method, args: [value] });
      return new Promise(resolve => { complete = resolve; });
    };
    const pending = renderer.elements.get(preference === 'theme' ? 'theme-dark' : 'font-large').dispatch('click');
    for (const id of ids) {
      assert.equal(renderer.elements.get(id).disabled, true);
      await renderer.elements.get(id).dispatch('click');
    }
    assert.deepEqual(getCalls(renderer, 'setTheme'), preference === 'theme' ? [['dark']] : []);
    assert.deepEqual(getCalls(renderer, 'setFontSize'), preference === 'font' ? [['large']] : []);
    renderer.renderState(createState([], { theme: 'light', fontSize: 'small' }));
    for (const id of ids) assert.equal(renderer.elements.get(id).disabled, true);
    complete({ ok: true, data: {} });
    await pending;
    for (const id of ids) assert.equal(renderer.elements.get(id).disabled, false);
    assert.equal(renderer.document.documentElement.dataset.theme, 'light');
    assert.equal(renderer.document.documentElement.dataset.fontSize, 'small');
    assert.equal(renderer.elements.get('theme-light').getAttribute('aria-pressed'), 'true');
    assert.equal(renderer.elements.get('font-small').getAttribute('aria-pressed'), 'true');
  });
}

for (const outcome of ['rejected', 'throw']) {
  test(`font IPC ${outcome} keeps the saved choice, surfaces a safe error and releases both locks`, async () => {
    const renderer = await createRenderer('settings');
    renderer.renderState(createState());
    renderer.fish.setFontSize = () => {
      if (outcome === 'throw') throw new Error('private-font-error');
      return Promise.resolve({ ok: false, code: 'INVALID_FONT_SIZE' });
    };
    await renderer.elements.get('font-large').dispatch('click');
    assert.equal(renderer.document.documentElement.dataset.fontSize, 'medium');
    assert.equal(renderer.elements.get('font-medium').getAttribute('aria-pressed'), 'true');
    assert.equal(renderer.elements.get('font-large').getAttribute('aria-pressed'), 'false');
    assert.equal(renderer.elements.get('notice').hidden, false);
    assert.equal(renderer.elements.get('notice').textContent, outcome === 'rejected' ?
      '字号配置无效，仅支持小、中、大三档。' : '本地操作失败，请重试或检查客户端状态。');
    for (const id of ['theme-light', 'theme-dark', 'font-small', 'font-medium', 'font-large']) {
      assert.equal(renderer.elements.get(id).disabled, false);
    }
    renderer.renderState(createState());
    assert.equal(renderer.elements.get('notice').hidden, false);
    await renderer.elements.get('theme-dark').dispatch('click');
    assert.deepEqual(getCalls(renderer, 'setTheme'), [['dark']]);
    assert.equal(renderer.elements.get('notice').hidden, true);
  });
}

test('font and reading changes preserve draft, selection, message nodes and scroll', async () => {
  const renderer = await createRenderer();
  const messages = [{ id: 'm', role: 'assistant', text: '完整检查结果\n'.repeat(200) }];
  const properties = { lastRequest: { requestId: 'request-id', status: 'completed', reply: '完整恢复结果\n'.repeat(200) } };
  renderer.renderState(createState(messages, properties));
  const input = await writeDraft(renderer, '请继续检查证书链\n不要重发上一请求');
  input.selectionStart = 2;
  input.selectionEnd = 9;
  input.focus();
  const history = renderer.elements.get('history');
  const article = renderer.elements.get('messages').children[0];
  history.scrollHeight = 1400;
  history.scrollTop = 241;
  for (const chatMode of ['reading', 'compact']) {
    for (const fontSize of ['small', 'large', 'medium']) {
      renderer.renderState(createState(messages, { ...properties, chatMode, fontSize }));
      assert.equal(input.value, '请继续检查证书链\n不要重发上一请求');
      assert.equal(input.selectionStart, 2);
      assert.equal(input.selectionEnd, 9);
      assert.equal(input.focused, true);
      assert.equal(history.scrollTop, 241);
      assert.equal(renderer.elements.get('messages').children[0], article);
      assert.equal(renderer.elements.has('request-reply'), false);
    }
  }
});

test('font reflow preserves the bottom or current offset without acknowledging unfocused unread', async () => {
  for (const atBottom of [false, true]) {
    const renderer = await createRenderer();
    renderer.document.focused = false;
    const state = createState([{ id: 'm', role: 'assistant', text: '尚未阅读的完整回复' }], {
      chatFocused: false, unreadCount: 1, unreadRevision: 1
    });
    renderer.renderState(state);
    const history = renderer.elements.get('history');
    history.scrollHeight = 1200;
    history.scrollTop = atBottom ? 1100 : 241;
    let fontSize = 'medium';
    Object.defineProperty(renderer.document.documentElement.dataset, 'fontSize', {
      get() { return fontSize; },
      set(value) { fontSize = value; history.scrollHeight = value === 'large' ? 1800 : 900; }
    });
    for (const value of ['large', 'small']) {
      renderer.renderState({ ...state, fontSize: value });
      assert.equal(history.scrollTop, atBottom ? history.scrollHeight - history.clientHeight : 241);
      await history.dispatch('scroll');
      await renderer.flushFrames();
      assert.deepEqual(getCalls(renderer, 'markRead'), []);
    }
  }
});

function installReadingLayout(renderer, state) {
  const history = renderer.elements.get('history');
  const text = renderer.elements.get('messages').children[0].children[1];
  history.clientHeight = 200;
  history.scrollHeight = 2000;
  text.getBoundingClientRect = () => ({ top: -history.scrollTop, bottom: history.scrollHeight - history.scrollTop });
  text.measureText = offset => {
    const columns = renderer.window.innerWidth === 384 ? 10 : 50;
    const top = Math.floor(offset / columns) * 20 - history.scrollTop;
    return { top, bottom: top + 20 };
  };
  return async (mode, order) => {
    const size = mode === 'compact' ? { width: 384, height: 500 } : { width: 760, height: 820 };
    const resize = async () => {
      renderer.window.innerWidth = size.width;
      renderer.window.innerHeight = size.height;
      history.scrollHeight = mode === 'compact' ? 2000 : 400;
      history.clientHeight = mode === 'compact' ? 200 : 300;
      history.scrollTop = history.scrollTop;
      await history.dispatch('scroll');
      await renderer.window.dispatch('resize');
    };
    const publish = () => renderer.renderState({ ...state, chatMode: mode });
    if (order === 'resize-first') { await resize(); publish(); }
    else { publish(); await resize(); }
    return { ok: true, data: { chatMode: mode, ...size } };
  };
}

for (const order of ['resize-first', 'state-first']) {
  test(`reading ${order} retains a clipped text anchor and unread intent across an untouched round trip`, async () => {
    const renderer = await createRenderer();
    const state = createState([{ id: 'long', role: 'assistant', text: '完整技术回复'.repeat(200) }], { unreadCount: 1, unreadRevision: 9 });
    renderer.renderState(state);
    const input = await writeDraft(renderer, '切换后继续排查证书链');
    input.selectionStart = 3;
    input.selectionEnd = 6;
    const history = renderer.elements.get('history');
    const button = renderer.elements.get('toggle-reading');
    const changeLayout = installReadingLayout(renderer, state);
    history.scrollTop = 1607;
    const article = renderer.elements.get('messages').children[0];
    for (const mode of ['reading', 'compact']) {
      renderer.fish.toggleReading = () => changeLayout(mode, order);
      await button.dispatch('click');
      assert.equal(button.disabled, true);
      await renderer.flushFrames();
      await history.dispatch('scroll');
      await renderer.window.dispatch('focus');
      await renderer.flushFrames();
      await renderer.flushFrames();
      assert.equal(button.disabled, false);
      assert.equal(history.scrollTop, mode === 'reading' ? 100 : 1607);
      renderer.renderState({ ...state, chatMode: mode });
      await history.dispatch('scroll');
      await renderer.flushFrames();
      assert.deepEqual(getCalls(renderer, 'markRead'), []);
      assert.equal(renderer.elements.get('new-messages').hidden, false);
      assert.equal(renderer.elements.get('messages').children[0], article);
      assert.equal(input.value, '切换后继续排查证书链');
      assert.equal(input.selectionStart, 3);
      assert.equal(input.selectionEnd, 6);
    }
  });

  test(`reading ${order} preserves bottom intent in both directions and acknowledges only after settlement`, async () => {
    const renderer = await createRenderer();
    const state = createState([{ id: 'long', role: 'assistant', text: '完整技术回复'.repeat(200) }], { unreadCount: 1, unreadRevision: 9 });
    renderer.renderState(state);
    const changeLayout = installReadingLayout(renderer, state);
    const history = renderer.elements.get('history');
    history.scrollTop = history.scrollHeight;
    for (const mode of ['reading', 'compact']) {
      renderer.calls.length = 0;
      renderer.fish.toggleReading = () => changeLayout(mode, order);
      await renderer.elements.get('toggle-reading').dispatch('click');
      await renderer.flushFrames();
      assert.deepEqual(getCalls(renderer, 'markRead'), []);
      await renderer.flushFrames();
      assert.equal(history.scrollTop, history.scrollHeight - history.clientHeight);
      await renderer.flushFrames();
      assert.deepEqual(getCalls(renderer, 'markRead'), mode === 'reading' ? [[9]] : []);
    }
  });
}

test('reading round trip anchors inside nested Markdown instead of indexing the first child', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'nested', role: 'assistant', text: '开头\n\n**' + '重点回复'.repeat(500) + '**\n\n`结尾`' }]);
  renderer.renderState(state);
  const content = renderer.elements.get('messages').children[0].children[1];
  assert.ok(walkText(content).length > 1);
  const changeLayout = installReadingLayout(renderer, state);
  const history = renderer.elements.get('history');
  history.scrollTop = 1607;
  for (const mode of ['reading', 'compact']) {
    renderer.fish.toggleReading = () => changeLayout(mode, 'state-first');
    await renderer.elements.get('toggle-reading').dispatch('click');
    await renderer.flushFrames();
    await renderer.flushFrames();
    assert.equal(history.scrollTop, mode === 'reading' ? 100 : 1607);
  }
});

test('actual scrolling discards the old compact anchor and transfers the new text position back', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'long', role: 'assistant', text: '完整技术回复'.repeat(200) }]);
  renderer.renderState(state);
  const changeLayout = installReadingLayout(renderer, state);
  const history = renderer.elements.get('history');
  history.scrollTop = 1607;
  renderer.fish.toggleReading = () => changeLayout('reading', 'resize-first');
  await renderer.elements.get('toggle-reading').dispatch('click');
  await renderer.flushFrames();
  await renderer.flushFrames();
  await history.dispatch('wheel');
  history.scrollTop = 40;
  await history.dispatch('scroll');
  renderer.fish.toggleReading = () => changeLayout('compact', 'state-first');
  await renderer.elements.get('toggle-reading').dispatch('click');
  await renderer.flushFrames();
  await renderer.flushFrames();
  assert.equal(history.scrollTop, 200);
});

test('scrolling during a pending reading IPC replaces the original anchor before restoration', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'long', role: 'assistant', text: '完整技术回复'.repeat(200) }]);
  renderer.renderState(state);
  const changeLayout = installReadingLayout(renderer, state);
  const history = renderer.elements.get('history');
  history.scrollTop = 1607;
  let complete;
  renderer.fish.toggleReading = () => new Promise(resolve => { complete = resolve; });
  const pending = renderer.elements.get('toggle-reading').dispatch('click');
  const target = await changeLayout('reading', 'resize-first');
  await history.dispatch('wheel');
  history.scrollTop = 40;
  await history.dispatch('scroll');
  complete(target);
  await pending;
  await renderer.flushFrames();
  await renderer.flushFrames();
  assert.equal(history.scrollTop, 40);
  renderer.fish.toggleReading = () => changeLayout('compact', 'state-first');
  await renderer.elements.get('toggle-reading').dispatch('click');
  await renderer.flushFrames();
  await renderer.flushFrames();
  assert.equal(history.scrollTop, 200);
});

test('settled bottom transition does not make unfocused incoming replies follow on later polls', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'long', role: 'assistant', text: '完整技术回复'.repeat(200) }]);
  renderer.renderState(state);
  const changeLayout = installReadingLayout(renderer, state);
  const history = renderer.elements.get('history');
  history.scrollTop = history.scrollHeight;
  renderer.fish.toggleReading = () => changeLayout('reading', 'resize-first');
  await renderer.elements.get('toggle-reading').dispatch('click');
  await renderer.flushFrames();
  await renderer.flushFrames();
  renderer.document.focused = false;
  history.scrollHeight += 400;
  const hiddenState = { ...state, chatMode: 'reading', chatFocused: false, unreadCount: 1, unreadRevision: 12 };
  renderer.renderState(hiddenState);
  assert.equal(history.scrollTop, 100);
  renderer.document.focused = true;
  renderer.renderState({ ...hiddenState, chatFocused: true });
  await renderer.flushFrames();
  assert.equal(history.scrollTop, 100);
  assert.deepEqual(getCalls(renderer, 'markRead'), []);
});

test('reading waits for both published mode and exact viewport and ignores repeated clicks', async () => {
  const renderer = await createRenderer();
  const state = createState();
  renderer.renderState(state);
  const button = renderer.elements.get('toggle-reading');
  renderer.fish.toggleReading = async () => {
    renderer.calls.push({ method: 'toggleReading', args: [] });
    return { ok: true, data: { chatMode: 'reading', width: 760, height: 820 } };
  };
  await button.dispatch('click');
  await button.dispatch('click');
  renderer.renderState({ ...state, chatMode: 'reading' });
  await renderer.flushFrames();
  assert.equal(button.disabled, true);
  renderer.window.innerWidth = 760;
  renderer.window.innerHeight = 819;
  await renderer.window.dispatch('resize');
  await renderer.flushFrames();
  assert.equal(button.disabled, true);
  renderer.window.innerHeight = 820;
  await renderer.window.dispatch('resize');
  await renderer.flushFrames();
  await renderer.flushFrames();
  assert.equal(button.disabled, false);
  assert.deepEqual(getCalls(renderer, 'toggleReading'), [[]]);
});

for (const outcome of ['rejected', 'throw', 'invalid-target', 'timeout']) {
  test(`reading ${outcome} reports failure, restores reading and releases its lock`, async () => {
    const renderer = await createRenderer();
    renderer.renderState(createState());
    const history = renderer.elements.get('history');
    history.scrollHeight = 1500;
    history.scrollTop = 470;
    renderer.fish.toggleReading = async () => {
      history.scrollTop = 0;
      if (outcome === 'throw') throw new Error('private-failure');
      if (outcome === 'rejected') return { ok: false, code: 'LOCAL_ERROR' };
      return { ok: true, data: outcome === 'invalid-target' ? {} : { chatMode: 'reading', width: 760, height: 820 } };
    };
    const button = renderer.elements.get('toggle-reading');
    await button.dispatch('click');
    if (outcome === 'timeout') for (const callback of [...renderer.timers.values()]) callback();
    assert.equal(button.disabled, false);
    assert.equal(history.scrollTop, 470);
    const message = renderer.elements.get('notice').textContent;
    if (outcome === 'timeout') assert.match(message, /WINDOW_READING_LAYOUT_TIMEOUT/);
    else if (outcome === 'invalid-target') assert.match(message, /WINDOW_READING_TARGET_INVALID/);
    else assert.equal(message, '本地操作失败，请重试或检查客户端状态。');
    assert.deepEqual(getCalls(renderer, 'markRead'), []);
  });
}

test('Markdown renders formatting for both roles without executing raw HTML', async () => {
  const renderer = await createRenderer();
  for (const role of ['assistant', 'user']) {
    renderer.renderState(createState([{ id: 'm', role, text: '# 标题\n\n**重点**与 `code`\n\n<img src=x onerror=alert(1)>' }]));
    const content = renderer.elements.get('messages').children[0].children[1];
    const descendants = element => [element, ...element.children.flatMap(descendants)];
    const tags = descendants(content).map(element => element.tagName);
    for (const tag of ['H1', 'STRONG', 'CODE']) assert.ok(tags.includes(tag), tag);
    assert.ok(!tags.includes('IMG'));
    assert.ok(content.textContent.includes('<img src=x onerror=alert(1)>'));
    const replacements = content.replacements;
    const paragraph = content.children[1];
    renderer.renderState(createState([{ id: 'm', role, text: '# 标题\n\n**重点**与 `code`\n\n<img src=x onerror=alert(1)>' }]));
    assert.equal(content.replacements, replacements);
    assert.equal(content.children[1], paragraph);
  }
});

test('very long replies remain complete with a plain-text fallback rather than clipping', async () => {
  const renderer = await createRenderer();
  const text = '<img src=x onerror=alert(1)>\n' + '完整技术回复，不截断。\n'.repeat(20000);
  renderer.renderState(createState([{ id: 'm', role: 'assistant', text }]));
  const content = renderer.elements.get('messages').children[0].children[1];
  assert.equal(content.textContent.replaceAll('\n', ''), text.replaceAll('\n', ''));
});

test('chat owns settings action and connection dot follows configured and connected state', async () => {
  const renderer = await createRenderer();
  for (const properties of [{}, { busy: true }, { connected: false }, { configured: false, connected: false }]) {
    const state = createState([], properties);
    renderer.renderState(state);
    assert.equal(renderer.elements.get('status').dataset.connected, String(state.configured && state.connected));
  }
  await renderer.elements.get('open-settings').dispatch('click');
  assert.deepEqual(getCalls(renderer, 'showSettings'), [[]]);
  renderer.fish.showSettings = async () => ({ ok: false, code: 'LOCAL_ERROR' });
  await renderer.elements.get('open-settings').dispatch('click');
  assert.equal(renderer.elements.get('notice').hidden, false);
});

test('first real history after a hidden empty startup opens at latest without marking it read', async () => {
  const renderer = await createRenderer();
  renderer.document.focused = false;
  renderer.renderState(createState([], { sessionId: null, historyReady: false, connected: false, chatVisible: false, chatFocused: false }));
  const history = renderer.elements.get('history');
  const list = renderer.elements.get('messages');
  list.append = (...children) => { list.childNodes.push(...children); history.scrollHeight = 1200; };
  renderer.renderState(createState([{ id: 'old', role: 'assistant', text: '首次历史' }], { chatVisible: false, chatFocused: false }));
  assert.equal(history.scrollTop, 1100);
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), []);
  history.scrollTop = 100;
  renderer.renderState(createState([{ id: 'old', role: 'assistant', text: '首次历史' }], { chatVisible: false, chatFocused: false }));
  assert.equal(history.scrollTop, 100);
});

test('saved session id is not mistaken for loaded history and an empty baseline is consumed once', async () => {
  for (const empty of [false, true]) {
    const renderer = await createRenderer();
    renderer.document.focused = false;
    const properties = { sessionId: 'saved-session', chatVisible: false, chatFocused: false };
    renderer.renderState(createState([], { ...properties, historyReady: false, connected: false }));
    const history = renderer.elements.get('history');
    const list = renderer.elements.get('messages');
    list.append = (...children) => { list.childNodes.push(...children); history.scrollHeight = 1200; };
    const messages = empty ? [] : [{ id: 'old', role: 'assistant', text: '启动历史' }];
    renderer.renderState(createState(messages, properties));
    assert.equal(history.scrollTop, empty ? 0 : 1100);
    renderer.renderState(createState([...messages, { id: 'live', role: 'assistant', text: '实时消息' }], properties));
    assert.equal(history.scrollTop, empty ? 0 : 1100);
    await renderer.flushFrames();
    assert.deepEqual(getCalls(renderer, 'markRead'), []);
  }
});

test('identical polling and appended messages preserve existing DOM and history position', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'm', role: 'assistant', text: '已读内容' }]);
  renderer.renderState(state);
  const list = renderer.elements.get('messages');
  const history = renderer.elements.get('history');
  const article = list.children[0];
  const writes = article.children[1].textWrites;
  history.scrollHeight = 1200;
  history.scrollTop = 17;
  renderer.renderState(structuredClone(state));
  assert.equal(list.children[0], article);
  assert.equal(article.children[1].textWrites, writes);
  assert.equal(list.replacements, 0);
  assert.equal(history.scrollTop, 17);
  renderer.renderState(createState([...state.messages, { id: 'n', role: 'assistant', text: '新回复' }]));
  assert.equal(list.children[0], article);
  assert.equal(history.scrollTop, 17);
  assert.equal(list.replacements, 0);
  assert.equal(renderer.elements.get('new-messages').hidden, false);
});

test('only focused readers already at bottom follow incoming messages', async () => {
  for (const focused of [true, false]) {
    const renderer = await createRenderer();
    renderer.renderState(createState());
    const history = renderer.elements.get('history');
    const list = renderer.elements.get('messages');
    history.scrollHeight = 600;
    history.scrollTop = 500;
    renderer.document.focused = focused;
    list.append = (...children) => { list.childNodes.push(...children); history.scrollHeight = 1200; };
    renderer.renderState(createState([{ id: 'new', role: 'assistant', text: '新的真实回复' }]));
    assert.equal(history.scrollTop, focused ? 1100 : 500);
  }
});

test('edited message updates only its text node without replacing message elements', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([{ id: 'm', role: 'assistant', text: '第一版' }]));
  const list = renderer.elements.get('messages');
  const article = list.children[0];
  renderer.renderState(createState([{ id: 'm', role: 'assistant', text: '服务端更新的完整回复' }]));
  assert.equal(list.children[0], article);
  assert.equal(article.children[1].textContent, '服务端更新的完整回复');
  assert.equal(list.replacements, 0);
});

test('recovered replies render once as messages and request diagnostics remain in settings', async () => {
  const renderer = await createRenderer();
  const reply = '真实恢复回复\n'.repeat(12000);
  const requestId = '2fa23a8d-7ce0-4c29-9d32-385b98c5989e';
  const message = { id: 'recovered', role: 'assistant', text: reply, requestId };
  const state = createState([message, message], { lastRequest: { requestId, status: 'completed', reply } });
  renderer.renderState(state);
  for (const id of ['request-result', 'request-title', 'request-reply']) assert.equal(renderer.elements.has(id), false);
  const list = renderer.elements.get('messages');
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].children[1].textContent.replaceAll('\n', ''), reply.replaceAll('\n', ''));
  assert.ok(!list.textContent.includes(requestId));
  const content = list.children[0].children[1];
  const replacements = content.replacements;
  renderer.renderState(structuredClone(state));
  assert.equal(content.replacements, replacements);
  const settings = await createRenderer('settings');
  settings.renderState(state);
  assert.equal(settings.elements.get('request-id').textContent, requestId);
});

test('Enter submits, Shift Enter adds newline, and all IME guards prevent submitting', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState());
  renderer.fish.submitMessage = async text => { renderer.calls.push({ method: 'submitMessage', args: [text] }); return { ok: true, data: { status: 'accepted' } }; };
  const input = await writeDraft(renderer);
  for (const properties of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
    const event = await input.dispatch('keydown', { key: 'Enter', ...properties });
    assert.equal(event.defaultPrevented, false);
  }
  await input.dispatch('compositionstart');
  await input.dispatch('keydown', { key: 'Enter' });
  await renderer.elements.get('message-form').dispatch('submit');
  assert.equal(getCalls(renderer, 'submitMessage').length, 0);
  await input.dispatch('compositionend');
  const enter = await input.dispatch('keydown', { key: 'Enter' });
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(getCalls(renderer, 'submitMessage'), [['请检查当前任务是否已完成']]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, '');
});

for (const outcome of ['accepted', 'running', 'completed', 'failed', 'rejected', 'uncertain', 'error', 'throw']) {
  test(`draft handling preserves unaccepted text for ${outcome}`, async () => {
    const renderer = await createRenderer();
    renderer.renderState(createState());
    const input = await writeDraft(renderer);
    renderer.fish.submitMessage = async () => {
      if (outcome === 'throw') throw new Error('remote-private-detail');
      if (outcome === 'error') return { ok: false, code: 'BUSY_NOT_SUBMITTED' };
      return { ok: true, data: { status: outcome } };
    };
    await renderer.elements.get('message-form').dispatch('submit');
    assert.equal(input.value, ['accepted', 'running', 'completed', 'failed'].includes(outcome) ? '' : '请检查当前任务是否已完成');
    assert.ok(!renderer.elements.get('notice').textContent.includes('remote-private-detail'));
  });
}

for (const status of ['accepted', 'running', 'completed', 'failed']) {
  test(`uncertain draft is cleared only when the same request is confirmed ${status}`, async () => {
    const renderer = await createRenderer('chat', { submitMessage: async () => ({ ok: true, data: { requestId: 'same-request', status: 'uncertain' } }) });
    renderer.renderState(createState());
    const input = await writeDraft(renderer, '等待核实的原文');
    await renderer.elements.get('message-form').dispatch('submit');
    assert.equal(input.value, '等待核实的原文');
    renderer.renderState(createState([], { pendingRequestId: 'same-request', lastRequest: { requestId: 'same-request', status: 'uncertain' } }));
    assert.equal(input.value, '等待核实的原文');
    renderer.renderState(createState([], { pendingRequestId: null, lastRequest: { requestId: 'same-request', status } }));
    assert.equal(input.value, '');
    assert.equal(renderer.elements.get('counter').textContent, '0 / 4000');
    assert.equal(renderer.elements.get('send').disabled, true);
    assert.equal(renderer.elements.get('notice').hidden, true);
    await writeDraft(renderer, '等待核实的原文');
    renderer.renderState(createState([], { lastRequest: { requestId: 'same-request', status } }));
    assert.equal(input.value, '等待核实的原文', 'the consumed marker must not clear a later draft');
  });
}

test('uncertain and not-found results or another request cannot clear the pending draft', async () => {
  const renderer = await createRenderer('chat', { submitMessage: async () => ({ ok: true, data: { requestId: 'pending', status: 'uncertain' } }) });
  renderer.renderState(createState());
  const input = await writeDraft(renderer, '仍需保留');
  await renderer.elements.get('message-form').dispatch('submit');
  for (const properties of [
    { pendingRequestId: 'pending', lastRequest: { requestId: 'pending', status: 'uncertain' }, notice: 'OUTCOME_UNKNOWN' },
    { pendingRequestId: 'pending', lastRequest: { requestId: 'pending', status: 'uncertain' }, notice: 'REQUEST_NOT_FOUND' },
    { pendingRequestId: null, lastRequest: { requestId: 'different', status: 'completed' } },
    { pendingRequestId: null, lastRequest: { requestId: 'pending', status: 'rejected' } }
  ]) {
    renderer.renderState(createState([], properties));
    assert.equal(input.value, '仍需保留');
  }
});

for (const editMode of ['new-text', 'edit-back', 'composition', 'during-submit']) {
  test(`recovered request does not clear user changes: ${editMode}`, async () => {
    const renderer = await createRenderer();
    renderer.renderState(createState());
    const input = await writeDraft(renderer, '原文');
    let complete;
    renderer.fish.submitMessage = () => new Promise(resolve => { complete = resolve; });
    const submitted = renderer.elements.get('message-form').dispatch('submit');
    if (editMode === 'during-submit') { await writeDraft(renderer, '中间输入'); await writeDraft(renderer, '原文'); }
    complete({ ok: true, data: { requestId: 'same-request', status: 'uncertain' } });
    await submitted;
    if (editMode === 'new-text') await writeDraft(renderer, '新草稿');
    if (editMode === 'edit-back') { await writeDraft(renderer, '中间输入'); await writeDraft(renderer, '原文'); }
    if (editMode === 'composition') await input.dispatch('compositionstart');
    renderer.renderState(createState([], { lastRequest: { requestId: 'same-request', status: 'completed' } }));
    assert.equal(input.value, editMode === 'new-text' ? '新草稿' : '原文');
  });
}

for (const change of ['session', 'endpoint', 'round-trip', 'during-submit']) {
  test(`recovered request discards its pending draft marker across ${change} change`, async () => {
    const renderer = await createRenderer();
    const original = createState();
    renderer.renderState(original);
    const input = await writeDraft(renderer, '会话草稿');
    let complete;
    renderer.fish.submitMessage = () => new Promise(resolve => { complete = resolve; });
    const submitted = renderer.elements.get('message-form').dispatch('submit');
    if (change === 'during-submit') renderer.renderState({ ...original, sessionId: 'new' });
    complete({ ok: true, data: { requestId: 'same-request', status: 'uncertain' } });
    await submitted;
    const changed = change === 'endpoint' ? { ...original, baseUrl: 'https://other.example.test/fish/v1/' } : { ...original, sessionId: 'new' };
    renderer.renderState(changed);
    if (change === 'round-trip' || change === 'during-submit') renderer.renderState(original);
    renderer.renderState({ ...(change === 'round-trip' || change === 'during-submit' ? original : changed),
      lastRequest: { requestId: 'same-request', status: 'completed' } });
    assert.equal(input.value, '会话草稿');
  });
}

test('confirmation arriving before the uncertain IPC response still clears the unchanged draft', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState());
  const input = await writeDraft(renderer, '先收到状态');
  renderer.fish.submitMessage = async () => {
    renderer.renderState(createState([], { lastRequest: { requestId: 'same-request', status: 'completed' } }));
    return { ok: true, data: { requestId: 'same-request', status: 'uncertain' } };
  };
  await renderer.elements.get('message-form').dispatch('submit');
  assert.equal(input.value, '');
  assert.equal(renderer.elements.get('notice').hidden, true);
});

test('pending submission locks duplicates and accepted response never clears a changed draft', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState());
  const input = await writeDraft(renderer);
  let resolve;
  let submitted = 0;
  renderer.fish.submitMessage = () => { submitted += 1; return new Promise(done => { resolve = done; }); };
  const form = renderer.elements.get('message-form');
  const pending = form.dispatch('submit');
  assert.equal(renderer.elements.get('send').disabled, true);
  await form.dispatch('submit');
  assert.equal(submitted, 1);
  await writeDraft(renderer, '等待期间编辑的新草稿');
  renderer.renderState(createState([], { pendingRequestId: 'request-id' }));
  resolve({ ok: true, data: { status: 'accepted' } });
  await pending;
  assert.equal(input.value, '等待期间编辑的新草稿');
  assert.equal(renderer.elements.get('send').disabled, true);
});

test('chat blur does not hide, and hide/reopen preserves draft and scroll', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([{ id: 'm', role: 'assistant', text: '长历史' }]));
  const input = await writeDraft(renderer, '未发送的草稿');
  const history = renderer.elements.get('history');
  history.scrollHeight = 1400;
  history.scrollTop = 241;
  renderer.document.focused = false;
  await renderer.window.dispatch('blur');
  assert.equal(getCalls(renderer, 'hideChat').length, 0);
  await renderer.elements.get('close-chat').dispatch('click');
  assert.deepEqual(getCalls(renderer, 'hideChat'), [[]]);
  renderer.renderState(createState([], { chatVisible: false, chatFocused: false }));
  renderer.renderState(createState([], { chatVisible: true, chatFocused: true }));
  assert.equal(input.value, '未发送的草稿');
  assert.equal(history.scrollTop, 241);
  await renderer.elements.get('toggle-reading').dispatch('click');
  assert.deepEqual(getCalls(renderer, 'toggleReading'), [[]]);
  renderer.renderState(createState([], { chatMode: 'reading' }));
  assert.equal(renderer.elements.get('toggle-reading').getAttribute('aria-pressed'), 'true');
  assert.equal(renderer.elements.get('expand-icon').hidden, true);
  assert.equal(renderer.elements.get('compact-icon').hidden, false);
  assert.equal(renderer.document.documentElement.dataset.anchor, 'side');
});

test('settings clears the key before IPC begins and never restores it while pending', async () => {
  const renderer = await createRenderer('settings');
  renderer.renderState(createState());
  const key = renderer.elements.get('api-key');
  key.value = 'test-bearer-key-not-real';
  let complete;
  const calls = [];
  renderer.fish.configureConnection = (baseUrl, secret) => {
    assert.equal(key.value, '');
    calls.push({ baseUrl, secret });
    return new Promise(resolve => { complete = resolve; });
  };
  const form = renderer.elements.get('connection-form');
  const pending = form.dispatch('submit');
  assert.equal(key.disabled, true);
  assert.deepEqual(calls, [{ baseUrl: 'https://api.example.test/fish/v1/', secret: 'test-bearer-key-not-real' }]);
  await form.dispatch('submit');
  assert.equal(calls.length, 1);
  renderer.renderState(createState());
  assert.equal(key.value, '');
  complete({ ok: true, data: { baseUrl: 'https://api.example.test/fish/v1/' } });
  await pending;
  assert.equal(key.value, '');
  assert.equal(key.disabled, false);
  assert.equal(renderer.elements.get('connection-saved').hidden, false);
});

for (const outcome of ['rejected', 'throw']) {
  test(`settings ${outcome} never exposes a key or arbitrary exception`, async () => {
    const renderer = await createRenderer('settings');
    renderer.renderState(createState());
    const secret = 'test-bearer-key-not-real';
    renderer.elements.get('api-key').value = secret;
    renderer.fish.configureConnection = () => {
      if (outcome === 'throw') throw new Error(secret);
      return Promise.resolve({ ok: false, code: 'INVALID_KEY' });
    };
    await renderer.elements.get('connection-form').dispatch('submit');
    assert.equal(renderer.elements.get('api-key').value, '');
    assert.equal(renderer.elements.get('api-key').disabled, false);
    assert.equal(renderer.elements.get('configure').disabled, false);
    assert.ok(!renderer.elements.get('notice').textContent.includes(secret));
  });
}

test('settings discards unsaved key on blur, hidden document, pagehide and close', async () => {
  const renderer = await createRenderer('settings');
  const key = renderer.elements.get('api-key');
  for (const event of ['blur', 'pagehide']) {
    key.value = 'test-bearer-key-not-real';
    await renderer.window.dispatch(event);
    assert.equal(key.value, '');
  }
  key.value = 'test-bearer-key-not-real';
  renderer.document.visibilityState = 'hidden';
  await renderer.document.dispatch('visibilitychange');
  assert.equal(key.value, '');
  key.value = 'test-bearer-key-not-real';
  renderer.fish.hideSettings = async () => { assert.equal(key.value, ''); return { ok: true }; };
  await renderer.elements.get('close-settings').dispatch('click');
  assert.equal(key.value, '');
});

for (const blockedBy of ['documentFocus', 'windowFocus', 'documentHidden', 'windowHidden', 'history']) {
  test(`unread acknowledgement is blocked by ${blockedBy}`, async () => {
    const renderer = await createRenderer();
    renderer.renderState(createState());
    const properties = { unreadCount: 1, unreadRevision: 1 };
    if (blockedBy === 'documentFocus') renderer.document.focused = false;
    if (blockedBy === 'windowFocus') properties.chatFocused = false;
    if (blockedBy === 'documentHidden') renderer.document.visibilityState = 'hidden';
    if (blockedBy === 'windowHidden') properties.chatVisible = false;
    if (blockedBy === 'history') {
      renderer.elements.get('history').scrollHeight = 1000;
      renderer.elements.get('history').scrollTop = 200;
    }
    renderer.renderState(createState([{ id: 'm', role: 'assistant', text: '新的真实回复' }], properties));
    await renderer.flushFrames();
    await renderer.window.dispatch('focus');
    await renderer.elements.get('history').dispatch('scroll');
    await renderer.flushFrames();
    assert.equal(getCalls(renderer, 'markRead').length, 0);
  });
}

test('bottom acknowledgement occurs after render and is deduplicated for one revision', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'm', role: 'assistant', text: '新回复' }], { unreadCount: 1, unreadRevision: 7 });
  renderer.renderState(state);
  renderer.renderState(structuredClone(state));
  assert.equal(getCalls(renderer, 'markRead').length, 0);
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), [[7]]);
  await renderer.window.dispatch('focus');
  await renderer.elements.get('history').dispatch('scroll');
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), [[7]]);
});

test('scheduled read checks focus and bottom again before acknowledging', async () => {
  for (const blockedBy of ['focus', 'scroll']) {
    const renderer = await createRenderer();
    renderer.renderState(createState([], { unreadCount: 1, unreadRevision: 1 }));
    if (blockedBy === 'focus') renderer.document.focused = false;
    else { renderer.elements.get('history').scrollHeight = 1000; renderer.elements.get('history').scrollTop = 50; }
    await renderer.flushFrames();
    assert.equal(getCalls(renderer, 'markRead').length, 0);
  }
});

test('stale scheduled acknowledgement sends captured revision, never a newer unseen revision', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([], { unreadCount: 1, unreadRevision: 4 }));
  const history = renderer.elements.get('history');
  history.scrollHeight = 1000;
  history.scrollTop = 0;
  renderer.renderState(createState([{ id: 'new', role: 'assistant', text: '后到达的回复' }], { unreadCount: 2, unreadRevision: 5 }));
  history.scrollTop = history.scrollHeight;
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), [[4]]);
  await history.dispatch('scroll');
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), [[4], [5]]);
});

test('unfocused incoming messages preserve scroll, then explicit jump acknowledges', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState());
  const history = renderer.elements.get('history');
  history.scrollHeight = 600;
  history.scrollTop = 500;
  renderer.document.focused = false;
  history.scrollHeight = 1200;
  const state = createState([{ id: 'new', role: 'assistant', text: '新回复' }], { unreadCount: 1, unreadRevision: 1 });
  renderer.renderState(state);
  assert.equal(history.scrollTop, 500);
  renderer.document.focused = true;
  await renderer.window.dispatch('focus');
  await renderer.flushFrames();
  assert.equal(getCalls(renderer, 'markRead').length, 0);
  await renderer.elements.get('new-messages').dispatch('click');
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), [[1]]);
});

test('failed focus acknowledgement can retry when main process confirms focus again', async () => {
  const renderer = await createRenderer();
  let attempts = 0;
  renderer.fish.markRead = async revision => {
    renderer.calls.push({ method: 'markRead', args: [revision] });
    attempts += 1;
    return attempts === 1 ? { ok: false, code: 'CHAT_NOT_FOCUSED' } : { ok: true };
  };
  const state = createState([], { unreadCount: 1, unreadRevision: 3 });
  renderer.renderState(state);
  await renderer.flushFrames();
  renderer.renderState(structuredClone(state));
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'markRead'), [[3], [3]]);
});

test('late snapshot cannot overwrite a newer state publication', async () => {
  let complete;
  const renderer = await createRenderer('chat', { getSnapshot: () => new Promise(resolve => { complete = resolve; }) });
  renderer.renderState(createState([{ id: 'new', role: 'assistant', text: '新的状态' }], { theme: 'dark', fontSize: 'large' }));
  complete({ ok: true, data: createState([]) });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(renderer.document.documentElement.dataset.theme, 'dark');
  assert.equal(renderer.document.documentElement.dataset.fontSize, 'large');
  assert.equal(renderer.elements.get('messages').children.length, 1);
});

test('late startup snapshot failure cannot replace an already received healthy state', async () => {
  let complete;
  const renderer = await createRenderer('chat', { getSnapshot: () => new Promise(resolve => { complete = resolve; }) });
  renderer.renderState(createState([{ id: 'live', role: 'assistant', text: '正常状态' }]));
  complete({ ok: false, code: 'IPC_TRANSPORT_ERROR' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(renderer.elements.get('notice').hidden, true);
  assert.ok(renderer.elements.get('messages').textContent.includes('正常状态'));
});

test('pet click toggles, drag and cancellation never toggle, unread always opens', async () => {
  const renderer = await createRenderer('pet');
  renderer.fish.movePet = action => { renderer.calls.push({ method: 'movePet', args: [action] }); };
  renderer.renderState(createState([], { unreadCount: 2, unreadRevision: 2 }));
  const pet = renderer.elements.get('pet');
  const point = { button: 0, pointerId: 1, screenX: 100, screenY: 100 };
  await pet.dispatch('pointerdown', point);
  await pet.dispatch('pointerup', point);
  assert.equal(getCalls(renderer, 'toggleChat').length, 1);
  await pet.dispatch('pointerdown', point);
  await pet.dispatch('pointermove', { ...point, screenX: 140 });
  await pet.dispatch('pointerup', { ...point, screenX: 140 });
  await pet.dispatch('pointerdown', point);
  await pet.dispatch('pointercancel', point);
  assert.equal(getCalls(renderer, 'toggleChat').length, 1);
  assert.deepEqual(getCalls(renderer, 'movePet'), [['begin'], ['end'], ['begin'], ['move'], ['end'], ['begin'], ['end']]);
  assert.equal(renderer.elements.get('unread').hidden, false);
  await renderer.elements.get('unread').dispatch('click');
  assert.deepEqual(getCalls(renderer, 'showChat'), [[]]);
  assert.equal(renderer.elements.has('open-settings'), false);
  assert.equal(renderer.elements.get('error').hidden, true);
});

test('pet coalesces pointer bursts per animation frame and flushes the final move without stale callbacks', async () => {
  const renderer = await createRenderer('pet');
  const pet = renderer.elements.get('pet');
  const point = { button: 0, pointerId: 1, screenX: 100, screenY: 100 };
  await pet.dispatch('pointerdown', point);
  for (let x = 110; x < 160; x++) await pet.dispatch('pointermove', { ...point, screenX: x });
  assert.deepEqual(getCalls(renderer, 'movePet'), [['begin']]);
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'movePet'), [['begin'], ['move']]);
  await pet.dispatch('pointermove', { ...point, screenX: 180 });
  await pet.dispatch('pointerup', { ...point, screenX: 180 });
  assert.deepEqual(getCalls(renderer, 'movePet'), [['begin'], ['move'], ['move'], ['end']]);
  await pet.dispatch('pointerdown', point);
  await renderer.flushFrames();
  assert.deepEqual(getCalls(renderer, 'movePet').at(-1), ['begin']);
  await pet.dispatch('pointercancel', point);
  assert.equal(getCalls(renderer, 'toggleChat').length, 0);
});

test('pet state polling does not restart animation and keyboard supports opening', async () => {
  const renderer = await createRenderer('pet');
  renderer.renderState(createState());
  renderer.renderState(createState([], { theme: 'dark' }));
  assert.equal(renderer.elements.get('animation').plays, 1);
  await renderer.elements.get('pet').dispatch('keydown', { key: 'Enter', repeat: false });
  await renderer.elements.get('pet').dispatch('keydown', { key: 'Enter', repeat: true });
  assert.deepEqual(getCalls(renderer, 'toggleChat'), [[]]);
  renderer.renderState(createState([], { connected: false }));
  assert.equal(renderer.elements.get('animation').src, '../assets/webm/原地小憩沉眠.webm');
});

test('explicit thinking overrides busy visually while offline always wins and polling keeps playback', async () => {
  const renderer = await createRenderer('pet');
  const video = renderer.elements.get('animation');
  const pet = renderer.elements.get('pet');
  renderer.renderState(createState([], { busy: true, appearancePose: 'thinking' }));
  assert.equal(video.src, '../assets/webm/工作状态-思考冒泡.webm');
  assert.match(pet.getAttribute('aria-label'), /在琢磨事情/);
  renderer.renderState(createState([], { busy: true, appearancePose: 'thinking' }));
  assert.equal(video.plays, 1);
  renderer.renderState(createState([], { busy: true, appearancePose: 'idle' }));
  assert.equal(video.src, '../assets/webm/东张西望.webm');
  renderer.renderState(createState([], { busy: false, appearancePose: 'coding' }));
  assert.equal(video.src, '../assets/webm/写代码.webm');
  renderer.renderState(createState([], { connected: false, busy: true, appearancePose: 'thinking' }));
  assert.equal(video.src, '../assets/webm/原地小憩沉眠.webm');
  renderer.renderState(createState([], { busy: true, appearancePose: 'auto' }));
  assert.equal(video.src, '../assets/webm/写代码.webm');
  renderer.renderState(createState([], { busy: false, appearancePose: 'https://untrusted.test/a.webm' }));
  assert.equal(video.src, '../assets/webm/东张西望.webm');
  assert.deepEqual(getCalls(renderer, 'submitMessage'), []);
});

test('appearance cannot enable sending during actual busy or pending requests', async () => {
  const renderer = await createRenderer('chat');
  await writeDraft(renderer);
  for (const appearancePose of ['thinking', 'idle', 'coding', 'auto']) {
    renderer.renderState(createState([], { busy: true, appearancePose }));
    assert.equal(renderer.elements.get('send').disabled, true);
    assert.equal(renderer.elements.get('status').textContent, '正在处理');
    renderer.renderState(createState([], { busy: false, pendingRequestId: 'pending', appearancePose }));
    assert.equal(renderer.elements.get('send').disabled, true);
  }
});

test('approved compact styles keep original video scale, symmetric tails and state-independent title sizing', async () => {
  const chatHtml = await fs.readFile(path.join(root, 'chat.html'), 'utf8');
  const chatCss = await fs.readFile(path.join(root, 'chat.css'), 'utf8');
  const petHtml = await fs.readFile(path.join(root, 'pet.html'), 'utf8');
  const petCss = await fs.readFile(path.join(root, 'pet.css'), 'utf8');
  const settingsHtml = await fs.readFile(path.join(root, 'settings.html'), 'utf8');
  const settingsCss = await fs.readFile(path.join(root, 'settings.css'), 'utf8');
  assert.doesNotMatch(chatHtml, /brand-mark|<footer>|今天/);
  assert.match(chatHtml, /id="open-settings"/);
  assert.doesNotMatch(petHtml, /open-settings|pet-gear/);
  assert.match(chatHtml, /<h1>对话<\/h1>/);
  assert.match(chatHtml, /<textarea[^>]*rows="1"/);
  assert.match(chatHtml, /class="chat-tail"/);
  assert.match(chatCss, /body \{ padding: 12px 12px 24px;/);
  assert.match(chatCss, /\.titlebar \{ min-height: 50px;/);
  assert.match(chatCss, /#history \{[^}]*padding: 6px 14px 0;/);
  assert.match(chatCss, /\.titlebar h1 \{ font-size: 15px;/);
  assert.match(chatCss, /\.chat-tail \{[^}]*right: 12px;/);
  for (const anchor of ['upper-right', 'lower-right']) {
    assert.ok(chatCss.includes(`:root[data-anchor="${anchor}"] .chat-tail {`));
    const rule = chatCss.split(`:root[data-anchor="${anchor}"] .chat-tail {`)[1].split('}')[0];
    assert.match(rule, /left: 12px;/);
  }
  for (const [fontSize, pixels, lineHeight] of [['small', 12, '1.45'], ['medium', 14, '1.5'], ['large', 16, '1.55']]) {
    assert.ok(chatCss.includes(`:root[data-font-size="${fontSize}"] { --message-font-size: ${pixels}px; --message-line-height: ${lineHeight}; }`));
  }
  assert.match(chatCss, /\.message-content \{[^}]*font-size: var\(--message-font-size\); line-height: var\(--message-line-height\);/);
  assert.match(chatCss, /#message \{[^}]*font-size: var\(--message-font-size\); line-height: var\(--message-line-height\);/);
  assert.match(chatCss, /#status\[data-connected="true"\]::before \{ background: #26834a;/);
  assert.match(chatCss, /data-theme="dark"[^\n]*#status\[data-connected="true"\]::before \{ background: #70d995;/);
  assert.doesNotMatch(chatCss, /\.message strong\s*\{/);
  assert.match(chatCss, /\.markdown-task-item > input \+ p \{ display: inline;/);
  assert.match(chatCss, /\.message-content pre::-webkit-scrollbar-thumb, \.markdown-table-wrap::-webkit-scrollbar-thumb \{ background: var\(--border\);/);
  for (const alignment of ['left', 'center', 'right']) assert.ok(chatCss.includes(`.markdown-align-${alignment} { text-align: ${alignment}; }`));
  assert.doesNotMatch(chatCss, /data-chat-mode="reading"[^}]*font-size:|line-clamp|text-overflow:\s*ellipsis/);
  assert.match(petCss, /#pet \{[^}]*top: 22px;/);
  assert.match(petCss, /video \{[^}]*width: 320px; height: 180px; left: -92px; top: -27px;/);
  assert.match(petCss, /#unread \{[^}]*left: 5px; top: 9px; width: 36px; height: 28px;/);
  assert.match(petCss, /\.bubble-outline \{ fill: #f9fbfc; stroke: #8fa8bb;/);
  assert.match(petHtml, /viewBox="0 0 36 28"/);
  assert.match(petHtml, /class="bubble-lines"/);
  assert.match(settingsCss, /html, body \{[^}]*background: var\(--surface\);/);
  assert.match(settingsCss, /body \{ padding: 0; \}/);
  assert.match(settingsCss, /\.settings-shell \{[^}]*border: 0; border-radius: 0; box-shadow: none;/);
  assert.match(settingsHtml, /id="font-medium"[^>]*aria-pressed="true"/);
  assert.match(settingsHtml, /默认中号，行高随字号同步调整/);
});

function messageArticles(renderer) {
  return renderer.elements.get('messages').children.filter(element => element.tagName === 'ARTICLE');
}

function timeSeparators(renderer) {
  return renderer.elements.get('messages').children.filter(element => element.tagName === 'TIME');
}

const imageAttachment = { kind: 'image', name: '截图.png', bytes: 2048, mediaType: 'image/png', width: 20, height: 10 };
const draftAttachment = { ...imageAttachment, id: 'draft-1', previewUrl: 'data:image/png;base64,YWJj' };
const attachmentsState = { attachmentsSupported: true, draftAttachments: [], sendingAttachments: false, attachmentProgress: null };

function historyAttachment(renderer, messageIndex = 0, attachmentIndex = 0) {
  return messageArticles(renderer)[messageIndex].children[2].children[attachmentIndex];
}

test('time separators use local dates, exact five-minute gaps and no invented unknown times', async () => {
  const renderer = await createRenderer();
  const date = new Date();
  const at = (day, hour, minute, second = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + day, hour, minute, second).getTime();
  const messages = [
    { id: 'unknown', time: null }, { id: 'a', time: at(-2, 23, 58) },
    { id: 'b', time: at(-1, 0, 1) }, { id: 'unknown2', time: undefined },
    { id: 'c', time: at(0, 10, 0) }, { id: 'd', time: at(0, 10, 4, 59) },
    { id: 'e', time: at(0, 10, 9, 59) }, { id: 'invalid', time: NaN }
  ].map(message => ({ ...message, role: 'assistant', text: message.id }));
  renderer.renderState(createState(messages));
  const separators = timeSeparators(renderer);
  assert.equal(separators.length, 4);
  assert.match(separators[0].textContent, /^\d{4}\/\d{2}\/\d{2} 23:58$/);
  assert.equal(separators[1].textContent, '昨天 00:01');
  assert.equal(separators[2].textContent, '今天 10:00');
  assert.equal(separators[3].textContent, '今天 10:09');
  for (const separator of separators) {
    assert.ok(separator.title);
    assert.equal(separator.getAttribute('aria-label'), separator.title);
    assert.ok(Number.isFinite(Date.parse(separator.dateTime)));
  }
  const article = messageArticles(renderer)[4];
  const content = article.children[1];
  const writes = content.replacements;
  renderer.renderState(structuredClone(createState(messages)));
  assert.equal(messageArticles(renderer)[4], article);
  assert.equal(content.replacements, writes);
  assert.deepEqual(timeSeparators(renderer), separators);
  assert.equal(renderer.elements.get('messages').replacements, 0);
});

test('time insertion and removal retain message elements and visible reading anchor', async () => {
  const renderer = await createRenderer();
  const messages = [{ id: 'a', role: 'assistant', text: '正在阅读的内容', time: null }];
  renderer.renderState(createState(messages));
  const history = renderer.elements.get('history');
  history.clientHeight = 100;
  history.scrollHeight = 1000;
  history.scrollTop = 200;
  const article = messageArticles(renderer)[0];
  const content = article.children[1];
  content.getBoundingClientRect = () => ({ top: 200 + timeSeparators(renderer).length * 30 - history.scrollTop, bottom: 220 + timeSeparators(renderer).length * 30 - history.scrollTop });
  content.measureText = () => ({ ...content.getBoundingClientRect(), height: 20 });
  renderer.renderState(createState([{ ...messages[0], time: Date.now() }]));
  assert.equal(history.scrollTop, 230);
  assert.equal(messageArticles(renderer)[0], article);
  renderer.renderState(createState(messages));
  assert.equal(history.scrollTop, 200);
  assert.equal(messageArticles(renderer)[0], article);
});

test('history attachments stay lazy, preview only allowlisted image data, and reuse DOM on polls', async () => {
  const renderer = await createRenderer();
  const messages = [{ id: 'picture', role: 'assistant', text: '', attachments: [imageAttachment, { kind: 'file', name: '<report>.txt', bytes: 3 }] }];
  renderer.renderState(createState(messages));
  const card = historyAttachment(renderer);
  const preview = card.children[0];
  const image = preview.children[1];
  assert.equal(messageArticles(renderer)[0].children[1].hidden, true);
  assert.equal(image.src, undefined);
  assert.equal(image.loading, 'lazy');
  assert.deepEqual(getCalls(renderer, 'previewAttachment'), []);
  assert.match(card.textContent, /截图\.png2 KB/);
  assert.match(historyAttachment(renderer, 0, 1).textContent, /<report>\.txt3 B/);
  renderer.fish.previewAttachment = async (...args) => {
    renderer.calls.push({ method: 'previewAttachment', args });
    return { ok: true, data: { dataUrl: 'data:image/png;base64,YWJj' } };
  };
  await preview.dispatch('click');
  assert.equal(image.src, 'data:image/png;base64,YWJj');
  assert.equal(image.hidden, false);
  assert.equal(preview.getAttribute('aria-expanded'), 'true');
  renderer.renderState(structuredClone(createState(messages)));
  assert.equal(historyAttachment(renderer), card);
  assert.equal(preview.children[1], image);
  await preview.dispatch('click');
  assert.equal(image.hidden, true);
  await preview.dispatch('click');
  assert.equal(image.hidden, false);
  assert.deepEqual(getCalls(renderer, 'previewAttachment'), [['picture', 0]]);
  assert.deepEqual(getCalls(renderer, 'saveAttachment'), []);
  await card.children[1].children[1].dispatch('click');
  await historyAttachment(renderer, 0, 1).children[0].children[1].dispatch('click');
  assert.deepEqual(getCalls(renderer, 'saveAttachment'), [['picture', 0], ['picture', 1]]);
  assert.equal(renderer.elements.get('notice').hidden, true);
});

for (const invalid of ['https://private.test/picture.png', 'file:///private.png', 'data:image/svg+xml;base64,YWJj', 'data:text/html;base64,YWJj', null]) {
  test(`preview rejects unsupported source ${invalid}`, async () => {
    const renderer = await createRenderer('chat', { previewAttachment: async () => ({ ok: true, data: { dataUrl: invalid } }) });
    renderer.renderState(createState([{ id: 'image', role: 'user', text: '', attachments: [imageAttachment] }]));
    const preview = historyAttachment(renderer).children[0];
    await preview.dispatch('click');
    assert.equal(preview.children[1].src, undefined);
    assert.equal(preview.disabled, false);
    assert.equal(renderer.elements.get('notice').textContent, '附件格式无效或无法读取，请重新选择。');
    assert.ok(!renderer.elements.get('notice').textContent.includes('private'));
  });
}

test('preview and save clicks return awaited actions, lock duplicates, handle cancellation and safe failures', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([{ id: 'image', role: 'user', text: '', attachments: [imageAttachment] }]));
  const card = historyAttachment(renderer);
  for (const [method, button] of [['previewAttachment', card.children[0]], ['saveAttachment', card.children[1].children[1]]]) {
    let complete;
    renderer.fish[method] = (...args) => {
      renderer.calls.push({ method, args });
      return new Promise(resolve => { complete = resolve; });
    };
    const pending = button.dispatch('click');
    assert.equal(button.disabled, true);
    await button.dispatch('click');
    assert.equal(getCalls(renderer, method).length, 1);
    complete(method === 'previewAttachment' ? { ok: false, code: 'ATTACHMENT_CHANGED' } : { ok: true, data: { canceled: true } });
    await pending;
    assert.equal(button.disabled, false);
    assert.ok(!renderer.elements.get('notice').textContent.includes('保存失败'));
    renderer.fish[method] = async () => { throw new Error('private-save-path'); };
    await button.dispatch('click');
    assert.equal(renderer.elements.get('notice').textContent, '本地操作失败，请重试或检查客户端状态。');
  }
});

test('new sessions cannot reuse downloaded images when message IDs repeat', async () => {
  const renderer = await createRenderer('chat', { previewAttachment: async () => ({ ok: true, data: { dataUrl: 'data:image/png;base64,YWJj' } }) });
  const messages = [{ id: 'same', role: 'assistant', text: '', attachments: [imageAttachment] }];
  renderer.renderState(createState(messages));
  const oldCard = historyAttachment(renderer);
  await oldCard.children[0].dispatch('click');
  renderer.renderState(createState(messages, { sessionId: 'other-session' }));
  const newCard = historyAttachment(renderer);
  assert.notEqual(newCard, oldCard);
  assert.equal(newCard.children[0].children[1].src, undefined);
});

test('attachment-only reading anchors survive viewport reflow', async () => {
  const renderer = await createRenderer();
  const state = createState([{ id: 'image', role: 'assistant', text: '', attachments: [imageAttachment] }]);
  renderer.renderState(state);
  const history = renderer.elements.get('history');
  history.scrollHeight = 1500;
  history.clientHeight = 200;
  history.scrollTop = 600;
  const card = historyAttachment(renderer);
  card.getBoundingClientRect = () => {
    const top = (renderer.window.innerWidth === 384 ? 620 : 220) - history.scrollTop;
    return { top, bottom: top + 210 };
  };
  for (const mode of ['reading', 'compact']) {
    renderer.fish.toggleReading = async () => {
      renderer.window.innerWidth = mode === 'reading' ? 760 : 384;
      renderer.window.innerHeight = mode === 'reading' ? 820 : 500;
      renderer.renderState({ ...state, chatMode: mode });
      await renderer.window.dispatch('resize');
      return { ok: true, data: { chatMode: mode, width: renderer.window.innerWidth, height: renderer.window.innerHeight } };
    };
    await renderer.elements.get('toggle-reading').dispatch('click');
    await renderer.flushFrames();
    await renderer.flushFrames();
    assert.equal(history.scrollTop, mode === 'reading' ? 200 : 600);
  }
});

test('attachment picker and removal wait for authoritative state and keep drafts stable across polls', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([], attachmentsState));
  const choose = renderer.elements.get('choose-attachments');
  assert.equal(choose.disabled, false);
  await choose.dispatch('click');
  assert.deepEqual(getCalls(renderer, 'chooseAttachments'), [[]]);
  assert.equal(renderer.elements.get('draft-attachments').hidden, true);
  const state = createState([], { ...attachmentsState, draftAttachments: [draftAttachment] });
  renderer.renderState(state);
  const list = renderer.elements.get('draft-attachments');
  const card = list.children[0];
  assert.equal(list.hidden, false);
  assert.equal(card.children[0].src, draftAttachment.previewUrl);
  assert.match(card.textContent, /截图\.png2 KB/);
  renderer.renderState(structuredClone(state));
  assert.equal(list.children[0], card);
  const remove = card.children[2];
  await remove.dispatch('click');
  assert.deepEqual(getCalls(renderer, 'removeAttachment'), [['draft-1']]);
  assert.equal(list.children[0], card);
  renderer.renderState(createState([], attachmentsState));
  assert.equal(list.hidden, true);
  assert.equal(renderer.elements.get('send').disabled, true);
});

test('paste and drop read binary files, leave text paste intact and prevent dropped file navigation', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([], attachmentsState));
  const form = renderer.elements.get('message-form');
  const data = new Uint8Array([0, 1, 255]).buffer;
  const file = { name: 'paste.png', type: 'image/png', size: 3, arrayBuffer: async () => data };
  const pasted = await form.dispatch('paste', { clipboardData: { files: [file] } });
  assert.equal(pasted.defaultPrevented, true);
  const text = await form.dispatch('paste', { clipboardData: { files: [], items: [{ kind: 'string' }] } });
  assert.equal(text.defaultPrevented, false);
  const transfer = { types: ['Files'], files: [file] };
  await form.dispatch('dragenter', { dataTransfer: transfer });
  assert.equal(form.classList.contains('dragging-files'), true);
  await form.dispatch('dragover', { dataTransfer: transfer });
  assert.equal(transfer.dropEffect, 'copy');
  const dropped = await form.dispatch('drop', { dataTransfer: transfer });
  assert.equal(dropped.defaultPrevented, true);
  assert.equal(form.classList.contains('dragging-files'), false);
  assert.equal((await renderer.document.dispatch('drop', { dataTransfer: transfer })).defaultPrevented, true);
  const calls = getCalls(renderer, 'addAttachments');
  assert.equal(calls.length, 2);
  for (const [files] of calls) {
    assert.equal(files.length, 1);
    assert.equal(files[0].name, 'paste.png');
    assert.equal(files[0].mediaType, 'image/png');
    assert.equal(files[0].data, data);
  }
  const clipboardItem = { kind: 'file', getAsFile: () => file };
  await form.dispatch('paste', { clipboardData: { files: [], items: [clipboardItem] } });
  assert.equal(getCalls(renderer, 'addAttachments').length, 3);
});

for (const properties of [{ attachmentsSupported: false }, { attachmentsSupported: undefined }, { connected: false }, { configured: false }, { busy: true }, { pendingRequestId: 'pending' }, { sendingAttachments: true }]) {
  test(`attachment operations are disabled for ${JSON.stringify(properties)}`, async () => {
    const renderer = await createRenderer();
    renderer.renderState(createState([], { ...attachmentsState, draftAttachments: [draftAttachment], ...properties }));
    const choose = renderer.elements.get('choose-attachments');
    assert.equal(choose.disabled, true);
    if (properties.attachmentsSupported === false) assert.match(choose.title, /升级/);
    await choose.dispatch('click');
    const remove = renderer.elements.get('draft-attachments').children[0].children[2];
    assert.equal(remove.disabled, true);
    await remove.dispatch('click');
    const file = { name: 'a', type: '', arrayBuffer: async () => { assert.fail('blocked attachment was read'); } };
    await renderer.elements.get('message-form').dispatch('paste', { clipboardData: { files: [file] } });
    await renderer.elements.get('message-form').dispatch('drop', { dataTransfer: { types: ['Files'], files: [file] } });
    assert.deepEqual(getCalls(renderer, 'chooseAttachments'), []);
    assert.deepEqual(getCalls(renderer, 'removeAttachment'), []);
    assert.deepEqual(getCalls(renderer, 'addAttachments'), []);
    assert.equal(renderer.elements.get('send').disabled, true);
  });
}

test('old state fields still allow text-only messages and disable unsupported attachment entry', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState());
  await writeDraft(renderer, '兼容旧状态');
  assert.equal(renderer.elements.get('send').disabled, false);
  assert.equal(renderer.elements.get('choose-attachments').disabled, true);
  renderer.renderState(createState([], { attachmentsSupported: false }));
  assert.equal(renderer.elements.get('send').disabled, false);
});

test('attachment preparation locks concurrent add, remove and send until binary conversion completes', async () => {
  const renderer = await createRenderer();
  const state = createState([], { ...attachmentsState, draftAttachments: [draftAttachment] });
  renderer.renderState(state);
  let complete;
  const file = { name: 'second.png', type: 'image/png', size: 3, arrayBuffer: () => new Promise(resolve => { complete = resolve; }) };
  const form = renderer.elements.get('message-form');
  const pending = form.dispatch('paste', { clipboardData: { files: [file] } });
  renderer.renderState(structuredClone(state));
  assert.equal(renderer.elements.get('send').disabled, true);
  await renderer.elements.get('choose-attachments').dispatch('click');
  await renderer.elements.get('draft-attachments').children[0].children[2].dispatch('click');
  await form.dispatch('submit');
  assert.deepEqual(getCalls(renderer, 'chooseAttachments'), []);
  assert.deepEqual(getCalls(renderer, 'removeAttachment'), []);
  assert.deepEqual(getCalls(renderer, 'submitMessage'), []);
  complete(new Uint8Array([1, 2, 3]).buffer);
  await pending;
  assert.equal(getCalls(renderer, 'addAttachments').length, 1);
  assert.equal(renderer.elements.get('send').disabled, false);
});

test('paste conversion cannot attach files to a different endpoint or session', async () => {
  for (const changed of [{ sessionId: 'new-session' }, { baseUrl: 'https://other.example.test/fish/v1/' }, { connected: false }, { busy: true }]) {
    const renderer = await createRenderer();
    const state = createState([], attachmentsState);
    renderer.renderState(state);
    let complete;
    const file = { name: 'a.png', type: 'image/png', size: 1, arrayBuffer: () => new Promise(resolve => { complete = resolve; }) };
    const pending = renderer.elements.get('message-form').dispatch('paste', { clipboardData: { files: [file] } });
    renderer.renderState({ ...state, ...changed });
    complete(new Uint8Array([1]).buffer);
    await pending;
    assert.deepEqual(getCalls(renderer, 'addAttachments'), []);
    assert.equal(renderer.elements.get('notice').hidden, false);
  }
});

test('attachment descriptor updates rebuild only attachment cards, leaving message text untouched', async () => {
  const renderer = await createRenderer();
  const message = { id: 'm', role: 'user', text: '说明内容', attachments: [imageAttachment] };
  renderer.renderState(createState([message]));
  const article = messageArticles(renderer)[0];
  const content = article.children[1];
  const oldCard = historyAttachment(renderer);
  const replacements = content.replacements;
  renderer.renderState(createState([{ ...message, attachments: [{ ...imageAttachment, name: '新截图.png' }] }]));
  assert.equal(messageArticles(renderer)[0], article);
  assert.equal(article.children[1], content);
  assert.equal(content.replacements, replacements);
  assert.notEqual(historyAttachment(renderer), oldCard);
  assert.match(historyAttachment(renderer).textContent, /新截图\.png/);
});

test('draft previews reject network URLs and adding attachments preserves text selection', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([], attachmentsState));
  const input = await writeDraft(renderer, '保留输入光标');
  input.selectionStart = 1;
  input.selectionEnd = 3;
  renderer.renderState(createState([], { ...attachmentsState, draftAttachments: [{ ...draftAttachment, previewUrl: 'https://private.test/a.png' }] }));
  const card = renderer.elements.get('draft-attachments').children[0];
  assert.ok(card.children.every(element => element.tagName !== 'IMG'));
  assert.equal(input.value, '保留输入光标');
  assert.equal(input.selectionStart, 1);
  assert.equal(input.selectionEnd, 3);
});

test('file count and byte limits reject before reading, and conversion failure stays safe', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([], attachmentsState));
  const form = renderer.elements.get('message-form');
  let reads = 0;
  const file = { name: 'large', type: '', size: 26 * 1024 * 1024, arrayBuffer: async () => { reads += 1; throw new Error('private-path'); } };
  await form.dispatch('paste', { clipboardData: { files: [file] } });
  assert.equal(reads, 0);
  assert.equal(renderer.elements.get('notice').textContent, '附件过大，请选择较小的文件。');
  await form.dispatch('paste', { clipboardData: { files: Array(6).fill({ ...file, size: 1 }) } });
  assert.equal(reads, 0);
  assert.match(renderer.elements.get('notice').textContent, /数量已达上限/);
  await form.dispatch('paste', { clipboardData: { files: [{ ...file, size: 1 }] } });
  assert.equal(reads, 1);
  assert.equal(renderer.elements.get('notice').textContent, '本地操作失败，请重试或检查客户端状态。');
  assert.equal(renderer.elements.get('choose-attachments').disabled, false);
  assert.deepEqual(getCalls(renderer, 'addAttachments'), []);
});

for (const outcome of ['accepted', 'running', 'completed', 'failed', 'rejected', 'uncertain', 'error', 'throw']) {
  test(`attachment-only submission ${outcome} uses existing draft and honors authoritative clearing`, async () => {
    const renderer = await createRenderer();
    const state = createState([], { ...attachmentsState, draftAttachments: [draftAttachment] });
    renderer.renderState(state);
    renderer.fish.submitMessage = async text => {
      renderer.calls.push({ method: 'submitMessage', args: [text] });
      if (outcome === 'throw') throw new Error('private-upload');
      if (outcome === 'error') return { ok: false, code: 'ATTACHMENT_UPLOAD_FAILED' };
      return { ok: true, data: { status: outcome } };
    };
    assert.equal(renderer.elements.get('send').disabled, false);
    const form = renderer.elements.get('message-form');
    await form.dispatch('submit');
    assert.deepEqual(getCalls(renderer, 'submitMessage'), [['']]);
    assert.equal(renderer.elements.get('draft-attachments').hidden, false);
    if (['accepted', 'running', 'completed', 'failed'].includes(outcome)) {
      renderer.renderState(createState([], attachmentsState));
      assert.equal(renderer.elements.get('draft-attachments').hidden, true);
    } else {
      renderer.renderState(structuredClone(state));
      assert.equal(renderer.elements.get('draft-attachments').hidden, false);
      assert.ok(!renderer.elements.get('notice').textContent.includes('private-upload'));
    }
  });
}

test('attachment-only Enter preserves IME guards and submission locks attachment edits', async () => {
  const renderer = await createRenderer();
  renderer.renderState(createState([], { ...attachmentsState, draftAttachments: [draftAttachment] }));
  const input = renderer.elements.get('message');
  for (const guard of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
    await input.dispatch('keydown', { key: 'Enter', ...guard });
  }
  await input.dispatch('compositionstart');
  await input.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(getCalls(renderer, 'submitMessage'), []);
  await input.dispatch('compositionend');
  let complete;
  renderer.fish.submitMessage = text => {
    renderer.calls.push({ method: 'submitMessage', args: [text] });
    return new Promise(resolve => { complete = resolve; });
  };
  await input.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(getCalls(renderer, 'submitMessage'), [['']]);
  assert.equal(renderer.elements.get('choose-attachments').disabled, true);
  assert.equal(renderer.elements.get('draft-attachments').children[0].children[2].disabled, true);
  await renderer.elements.get('message-form').dispatch('submit');
  assert.equal(getCalls(renderer, 'submitMessage').length, 1);
  complete({ ok: true, data: { status: 'accepted' } });
  await new Promise(resolve => setImmediate(resolve));
});

test('upload progress and cancellation preserve drafts and block repeated cancellation', async () => {
  const renderer = await createRenderer();
  const state = createState([], { ...attachmentsState, draftAttachments: [draftAttachment], sendingAttachments: true, attachmentProgress: { completed: 1, total: 2 } });
  renderer.renderState(state);
  assert.equal(renderer.elements.get('attachment-upload').hidden, false);
  assert.equal(renderer.elements.get('attachment-progress').textContent, '正在上传附件 1 / 2');
  assert.equal(renderer.elements.get('send').disabled, true);
  let complete;
  renderer.fish.cancelAttachmentUpload = () => {
    renderer.calls.push({ method: 'cancelAttachmentUpload', args: [] });
    return new Promise(resolve => { complete = resolve; });
  };
  const button = renderer.elements.get('cancel-attachment-upload');
  const pending = button.dispatch('click');
  assert.equal(button.disabled, true);
  await button.dispatch('click');
  renderer.renderState(structuredClone(state));
  assert.equal(button.disabled, true);
  complete({ ok: true, data: {} });
  await pending;
  assert.deepEqual(getCalls(renderer, 'cancelAttachmentUpload'), [[]]);
  renderer.renderState({ ...state, sendingAttachments: false, attachmentProgress: null, notice: 'UPLOAD_CANCELLED' });
  assert.equal(renderer.elements.get('attachment-upload').hidden, true);
  assert.equal(renderer.elements.get('draft-attachments').hidden, false);
  assert.equal(renderer.elements.get('notice').textContent, '附件上传已取消，草稿已保留。');
  assert.equal(renderer.elements.get('send').disabled, false);
});

test('attachment entrypoint loads helpers in order, accepts empty text and only expands image CSP', async () => {
  const html = await fs.readFile(path.join(root, 'chat.html'), 'utf8');
  assert.deepEqual(Array.from(html.matchAll(/<script src="([^"]+)" defer>/g), match => match[1]),
    ['shared.js', 'markdown.js', 'attachments.js', 'chat.js']);
  assert.match(html, /img-src 'self' data:;/);
  assert.match(html, /connect-src 'none';/);
  assert.doesNotMatch(html, /<textarea[^>]*\brequired\b|request-result|request-title|request-reply/);
});

test('all renderer entrypoints preserve CSP and key entry exists only in settings', async () => {
  for (const name of ['chat', 'settings', 'pet']) {
    const html = await fs.readFile(path.join(root, `${name}.html`), 'utf8');
    assert.ok(html.includes("default-src 'none'"));
    assert.ok(html.includes("connect-src 'none'"));
    assert.doesNotMatch(html, /unsafe-inline|unsafe-eval|\sstyle=|\son\w+=/);
    if (name === 'settings') assert.match(html, /id="api-key" type="password" required minlength="16" maxlength="4096" autocomplete="off"/);
    else assert.doesNotMatch(html, /id="api-key"/);
  }
  for (const name of ['shared', 'markdown', 'attachments', 'chat', 'settings', 'pet']) {
    const source = await fs.readFile(path.join(root, `${name}.js`), 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|\beval\(|\bfetch\(|\brequire\(|localStorage|sessionStorage|Authorization|keyCiphertext/);
  }
  const petCss = await fs.readFile(path.join(root, 'pet.css'), 'utf8');
  assert.match(petCss, /#unread \{[^}]*background: transparent;[^}]*box-shadow: none;/);
  assert.match(petCss, /#unread svg \{[^}]*fill: none;[^}]*filter: none;/);
});
