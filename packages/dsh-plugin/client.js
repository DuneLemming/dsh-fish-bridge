window.__ModuleLoader__.load({
  id: 'dsh-fish-bridge',
  factory: require => {
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const endpoint = new URL('dsh-fish-bridge/settings', document.baseURI);
    if (endpoint.origin !== window.location.origin) throw new Error('桌面连接设置必须与 DSH 同源');

    function hasFields(value, fields) {
      return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).sort().join(',') === [...fields].sort().join(',');
    }

    function validateInput(value) {
      if (!hasFields(value, ['fishRoot', 'publicUrl', 'port', 'timeZone']) ||
          typeof value.fishRoot !== 'string' || !value.fishRoot.startsWith('/') || value.fishRoot.includes('\0') ||
          typeof value.publicUrl !== 'string' || typeof value.timeZone !== 'string' || !value.timeZone ||
          !Number.isInteger(value.port) || value.port < 1024 || value.port > 65535) {
        throw new Error('请完整填写鱼数据绝对目录、HTTPS 连接地址、1024–65535 整数端口和有效时区。');
      }
      let url;
      try { url = new URL(value.publicUrl); }
      catch { throw new Error('连接地址必须是完整 HTTPS /fish/v1/ 地址。'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
          url.pathname !== '/fish/v1/' || url.href !== value.publicUrl) {
        throw new Error('连接地址必须是无凭据、无参数的完整 HTTPS /fish/v1/ 地址。');
      }
      try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).format(); }
      catch { throw new Error('请输入有效时区，例如 Asia/Shanghai。'); }
      return value;
    }

    function validateInfo(value) {
      if (!hasFields(value, ['version', 'ready', 'fishRoot', 'publicUrl', 'port', 'timeZone', 'adapter', 'stateDir']) ||
          value.version !== '0.3.2-preview.1' || value.adapter !== 'legacy-fish-1.1.3' || typeof value.ready !== 'boolean' ||
          typeof value.stateDir !== 'string' || !value.stateDir.startsWith('/') || value.stateDir.includes('\0') ||
          !Number.isInteger(value.port) || value.port < 1024 || value.port > 65535 ||
          typeof value.timeZone !== 'string' || !value.timeZone) throw new Error('桌面连接设置响应格式不正确。');
      try {
        new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).format();
        if (value.fishRoot === null && value.publicUrl === null) {
          if (value.ready) throw new Error('未配置状态不能就绪');
        } else {
          validateInput({ fishRoot: value.fishRoot, publicUrl: value.publicUrl, port: value.port, timeZone: value.timeZone });
        }
      } catch { throw new Error('桌面连接设置响应格式不正确。'); }
      return value;
    }

    async function requestSettings(path, signal, input) {
      const options = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
        headers: { Accept: 'application/json' } };
      if (input !== undefined) {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(input);
      }
      const response = await fetch(`${endpoint.href}${path}`, options);
      const value = await response.json();
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error('仅 DSH 主人可在同源设置页面操作，请确认登录权限。');
        if (hasFields(value, ['error', 'message']) && typeof value.error === 'string' && typeof value.message === 'string') {
          throw new Error(value.message);
        }
        throw new Error('桌面连接设置请求失败，请检查插件状态。');
      }
      return value;
    }

    const settingsCss = `
      .dfbridge { display: flex; flex-direction: column; gap: 16px; min-width: 0; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }
      .dfbridge * { box-sizing: border-box; }
      .dfbridge h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; }
      .dfbridge h3 { margin: 0; font-size: 14px; line-height: 22px; font-weight: 500; }
      .dfbridge h3 label { font: inherit; color: inherit; }
      .dfbridge p { margin: 0; }
      .dfbridge .dfb-heading, .dfbridge .dfb-actions, .dfbridge .dfb-key-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .dfbridge .dfb-heading { justify-content: space-between; }
      .dfbridge .dfb-intro { margin-top: 4px; color: var(--dsw-alias-label-tertiary); font-size: 13px; line-height: 20px; }
      .dfbridge .dfb-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-warn-label); }
      .dfbridge .dfb-status::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
      .dfbridge .dfb-ready { color: var(--dsw-alias-state-success-primary); }
      .dfbridge .dfb-card { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 14px 16px; border: .5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-settings-card-fill); }
      .dfbridge .dfb-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .dfbridge label { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
      .dfbridge .dfb-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
      .dfbridge input { width: 100%; min-width: 0; height: 34px; padding: 0 10px; border: .5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; }
      .dfbridge input::placeholder { color: var(--dsw-alias-label-dimmed); }
      .dfbridge input:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }
      .dfbridge .dfb-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: 12px; }
      .dfbridge .dfb-actions { justify-content: flex-end; }
      .dfbridge .dfb-actions .dfb-hint { flex: 1 1 180px; }
      .dfbridge button, .dfbridge .dfb-link { display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 12px; border: .5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; text-decoration: none; white-space: nowrap; cursor: pointer; }
      .dfbridge .dfb-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
      .dfbridge button:disabled, .dfbridge input:disabled { opacity: .6; cursor: default; }
      .dfbridge button:focus-visible, .dfbridge a:focus-visible, .dfbridge summary:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
      .dfbridge .dfb-key-row input { flex: 1 1 190px; font-family: ui-monospace, monospace; }
      .dfbridge .dfb-key-actions { display: flex; gap: 8px; }
      .dfbridge .dfb-feedback { padding: 10px 12px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-module-platform); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
      .dfbridge .dfb-error { color: var(--dsw-alias-state-error-primary); }
      .dfbridge .dfb-notice { color: var(--dsw-alias-state-success-primary); }
      .dfbridge details { border-top: .5px solid var(--dsw-alias-border-l2); padding-top: 12px; }
      .dfbridge summary { display: flex; align-items: center; gap: 8px; width: fit-content; border-radius: var(--dsw-radius-sm); cursor: pointer; list-style: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 20px; }
      .dfbridge summary::-webkit-details-marker { display: none; }
      .dfbridge summary::before { content: ''; width: 5px; height: 5px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg); }
      .dfbridge details[open] > summary::before { transform: rotate(45deg); }
      .dfbridge .dfb-details-body { display: flex; flex-direction: column; gap: 12px; padding-top: 12px; font-size: 12px; line-height: 20px; color: var(--dsw-alias-label-secondary); }
      .dfbridge ol { margin: 0; padding-left: 18px; }
      .dfbridge li + li { margin-top: 6px; }
      .dfbridge .dfb-links { display: flex; flex-wrap: wrap; gap: 8px; }
      .dfbridge dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 12px; margin: 0; }
      .dfbridge dt { color: var(--dsw-alias-label-tertiary); }
      .dfbridge dd { margin: 0; overflow-wrap: anywhere; }
      @media (hover: hover) {
        .dfbridge button:hover:not(:disabled), .dfbridge .dfb-link:hover { background: var(--dsw-alias-interactive-bg-hover); }
        .dfbridge .dfb-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
        .dfbridge summary:hover { color: var(--dsw-alias-label-primary); }
      }
    `;

    function renderSettings() {
      const [info, setInfo] = useState(null);
      const [form, setForm] = useState(null);
      const [key, setKey] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [busy, setBusy] = useState(false);
      const [saving, setSaving] = useState(false);
      const request = useRef(null);
      const saveRequest = useRef(null);
      const expiry = useRef(null);
      const alive = useRef(false);

      function hideKey() {
        request.current?.abort();
        clearTimeout(expiry.current);
        setKey('');
        setBusy(false);
      }

      function applyInfo(value) {
        setInfo(value);
        setForm({ fishRoot: value.fishRoot === null ? '' : value.fishRoot,
          publicUrl: value.publicUrl === null ? '' : value.publicUrl,
          port: String(value.port), timeZone: value.timeZone });
      }

      useEffect(() => {
        alive.current = true;
        const controller = new AbortController();
        requestSettings('', controller.signal).then(validateInfo).then(value => {
          if (alive.current) applyInfo(value);
        }).catch(reason => {
          if (!controller.signal.aborted && alive.current) setError(reason.message);
        });
        function handleVisibility() { if (document.hidden) hideKey(); }
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('blur', hideKey);
        return () => {
          alive.current = false;
          controller.abort();
          request.current?.abort();
          saveRequest.current?.abort();
          clearTimeout(expiry.current);
          document.removeEventListener('visibilitychange', handleVisibility);
          window.removeEventListener('blur', hideKey);
        };
      }, []);

      async function saveConfig(event) {
        event.preventDefault();
        if (saveRequest.current) return;
        hideKey();
        setError('');
        setNotice('');
        let input;
        try {
          if (!/^[0-9]+$/.test(form.port)) throw new Error('监听端口必须是 1024–65535 的整数。');
          input = validateInput({ ...form, port: Number(form.port) });
        } catch (reason) { setError(reason.message); return; }
        const controller = new AbortController();
        saveRequest.current = controller;
        setSaving(true);
        let saved = false;
        try {
          const result = await requestSettings('/config', controller.signal, input);
          if (!hasFields(result, ['saved']) || result.saved !== true) throw new Error('配置保存响应格式不正确。');
          saved = true;
          if (!alive.current || controller.signal.aborted) return;
          const value = validateInfo(await requestSettings('', controller.signal));
          if (!alive.current || controller.signal.aborted) return;
          applyInfo(value);
          setNotice('连接配置已保存。请完成 HTTPS 反向代理，再将连接地址与 Key 填入桌面端。');
        } catch (reason) {
          if (alive.current && !controller.signal.aborted) setError(saved
            ? '配置已保存，但重新读取状态失败，请刷新设置页检查插件状态。'
            : reason.message);
        } finally {
          if (saveRequest.current === controller) saveRequest.current = null;
          if (alive.current) setSaving(false);
        }
      }

      async function revealKey() {
        if (key) { hideKey(); return; }
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError('');
        try {
          const result = await requestSettings('/key', controller.signal);
          if (!hasFields(result, ['key']) || typeof result.key !== 'string' || !/^fish_[A-Za-z0-9_-]{43}$/.test(result.key)) {
            throw new Error('桌面连接 Key 响应格式不正确。');
          }
          if (!alive.current || controller.signal.aborted) return;
          setKey(result.key);
          expiry.current = setTimeout(hideKey, 30000);
        } catch (reason) {
          if (alive.current && !controller.signal.aborted) setError(reason.message);
        } finally {
          if (alive.current && request.current === controller) setBusy(false);
        }
      }

      async function copyKey() {
        try {
          await navigator.clipboard.writeText(key);
          if (alive.current) setNotice('Key 已复制，请仅粘贴到你信任的桌面客户端，并清理剪贴板历史。');
        } catch {
          if (alive.current) setError('复制失败，请选中 Key 手动复制。');
        }
      }

      function renderField(name, label, type, placeholder, hint) {
        const id = `fish-bridge-${name}`;
        return h('div', { className: 'dfb-field' },
          h('label', { htmlFor: id }, label),
          h('input', { id, name, type, value: form[name], placeholder, required: true,
            disabled: saving, autoComplete: 'off', spellCheck: false, 'aria-describedby': hint ? `${id}-hint` : undefined,
            ...(name === 'port' ? { min: 1024, max: 65535, step: 1 } : {}),
            onChange: event => setForm({ ...form, [name]: event.target.value }) }),
          hint ? h('p', { id: `${id}-hint`, className: 'dfb-hint' }, hint) : null);
      }
      return h('section', { className: 'dfbridge', 'aria-labelledby': 'fish-bridge-title' },
        h('style', null, settingsCss),
        h('header', null,
          h('div', { className: 'dfb-heading' },
            h('h2', { id: 'fish-bridge-title' }, 'dsh-fish-bridge'),
            info ? h('span', { role: 'status', className: `dfb-status${info.ready ? ' dfb-ready' : ''}` },
              info.ready ? '监听已就绪' : info.fishRoot === null ? '尚未配置' : '尚未就绪') : null),
          h('p', { className: 'dfb-intro' }, '让桌面客户端连接已有鱼的 Home 会话。')),
        error ? h('p', { role: 'alert', className: 'dfb-feedback dfb-error' }, error) : null,
        notice ? h('p', { role: 'status', className: 'dfb-feedback dfb-notice' }, notice) : null,
        info ? h('form', { onSubmit: saveConfig, className: 'dfb-card', 'aria-labelledby': 'fish-bridge-connection-title' },
          h('h3', { id: 'fish-bridge-connection-title' }, '连接配置'),
          renderField('fishRoot', '鱼数据目录', 'text', '/absolute/path/to/fish', 'DSH 主机上的绝对路径，不是桌面电脑的目录。'),
          renderField('publicUrl', '桌面连接地址', 'url', 'https://fish.example.com/fish/v1/', '完整 HTTPS 地址，以 /fish/v1/ 结尾。'),
          h('div', { className: 'dfb-columns' },
            renderField('port', '本机监听端口', 'number', '1024–65535'),
            renderField('timeZone', '时区', 'text', 'Asia/Shanghai')),
          h('div', { className: 'dfb-actions' },
            h('p', { className: 'dfb-hint' }, '仅监听 127.0.0.1，HTTPS 反向代理需单独配置。'),
            h('button', { type: 'submit', disabled: saving, className: 'dfb-primary' }, saving ? '正在校验并保存…' : '保存连接配置'))) : null,
        info ? h('section', { className: 'dfb-card', 'aria-labelledby': 'fish-bridge-access-title' },
          h('div', { className: 'dfb-heading' },
            h('h3', { id: 'fish-bridge-access-title' }, h('label', { htmlFor: 'fish-bridge-key' }, '客户端访问 Key')),
            h('span', { className: 'dfb-hint' }, '固定凭据 · 重启不变')),
          h('div', { className: 'dfb-key-row' },
            h('input', { id: 'fish-bridge-key', readOnly: true, value: key, placeholder: '默认隐藏，按需查看',
              autoComplete: 'off', spellCheck: false, 'aria-describedby': 'fish-bridge-key-hint', onFocus: event => event.target.select() }),
            h('div', { className: 'dfb-key-actions' },
              h('button', { type: 'button', disabled: busy || saving, onClick: revealKey },
                busy ? '正在读取…' : key ? '隐藏 Key' : '查看 Key'),
              key ? h('button', { type: 'button', onClick: copyKey }, '复制 Key') : null)),
          h('p', { id: 'fish-bridge-key-hint', className: 'dfb-hint' }, '可读私聊并以主人身份发消息，请勿分享。显示 30 秒或窗口失焦后自动隐藏。')) : null,
        !info && !error ? h('p', { role: 'status', className: 'dfb-hint' }, '正在读取连接配置…') : null,
        h('details', null,
          h('summary', null, '部署与连接指引'),
          h('div', { className: 'dfb-details-body' },
            h('p', null, '连接同一条鱼，不创建新身份、不发送测试消息，也不添加提示词。'),
            h('ol', null,
              h('li', null, '在当前 DSH 安装并启动 dsh-fish，打开已有鱼的 Home 会话。'),
              h('li', null, '填写主机鱼目录、HTTPS 地址、端口和时区，点击“保存连接配置”。服务端只读核对 Home，再由宿主保存并应用。'),
              h('li', null, '配置 HTTPS 反向代理，将 /fish/v1/ 原样转发到 DSH 主机的 127.0.0.1:监听端口/fish/v1/。监听就绪不代表公网已连通。'),
              h('li', null, '查看并复制 Key，将已保存的地址与 Key 填入可信桌面客户端。不要截图或放入 URL，复制后清理剪贴板历史。')),
            h('div', { className: 'dfb-links' },
              h('a', { className: 'dfb-link', href: 'https://github.com/DuneLemming/dsh-fish-bridge#readme', target: '_blank', rel: 'noopener noreferrer' }, '部署文档'),
              h('a', { className: 'dfb-link', href: 'https://github.com/mochi-fish/dsh-fish', target: '_blank', rel: 'noopener noreferrer' }, '上游 dsh-fish')))),
        info ? h('details', null,
          h('summary', null, '运行信息'),
          h('div', { className: 'dfb-details-body' },
            h('dl', null,
              h('dt', null, '插件版本'), h('dd', null, info.version),
              h('dt', null, '鱼适配器'), h('dd', null, info.adapter),
              h('dt', null, '状态目录'), h('dd', null, info.stateDir),
              h('dt', null, '已保存地址'), h('dd', null, info.publicUrl === null ? '尚未配置' : info.publicUrl)))) : null);
    }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
        { name: 'settings.section', id: 'fish-bridge', order: 8, label: () => 'dsh-fish-bridge' }, renderSettings,
      ), 'fish-bridge.settings'), 'fish-bridge.settings');
    }

    return { inject: ['slots'], apply };
  },
});
