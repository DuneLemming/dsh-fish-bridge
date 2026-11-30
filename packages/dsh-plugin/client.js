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
          value.version !== '0.3.0' || value.adapter !== 'legacy-fish-1.1.3' || typeof value.ready !== 'boolean' ||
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

      const fieldStyle = { width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid currentColor',
        borderRadius: '6px', background: 'transparent', color: 'inherit', font: 'inherit' };
      const buttonStyle = { marginTop: '8px', padding: '7px 12px', cursor: 'pointer', color: 'inherit',
        background: 'transparent', border: '1px solid currentColor', borderRadius: '6px' };
      function renderField(name, label, type, placeholder) {
        return h('label', { htmlFor: `fish-bridge-${name}` }, label,
          h('input', { id: `fish-bridge-${name}`, name, type, value: form[name], placeholder, required: true,
            disabled: saving, autoComplete: 'off', spellCheck: false, style: fieldStyle,
            ...(name === 'port' ? { min: 1024, max: 65535, step: 1 } : {}),
            onChange: event => setForm({ ...form, [name]: event.target.value }) }));
      }
      return h('section', { style: { display: 'grid', gap: '16px', maxWidth: '720px', lineHeight: 1.7 } },
        h('h2', { style: { margin: 0, fontSize: '20px' } }, 'dsh-fish 桌面连接'),
        h('p', { style: { margin: 0 } }, '连接已有鱼的 Home 会话，不创建新身份、不发送测试消息，也不添加提示词。'),
        h('ol', { style: { margin: 0, paddingLeft: '24px' } },
          h('li', null, '先在当前 DSH 安装并启动已有的 dsh-fish，打开鱼的 Home 会话。',
            h('a', { href: 'https://github.com/mochi-fish/dsh-fish', target: '_blank', rel: 'noopener noreferrer' }, '上游鱼插件')),
          h('li', null, '填写运行 DSH 的主机上这条鱼的数据绝对目录、HTTPS 连接地址、监听端口和时区。这里不是桌面电脑的目录。'),
          h('li', null, '点击“保存连接配置”。服务端会只读核对已有 Home 会话，成功后由宿主保存并应用配置。'),
          h('li', null, '配置 HTTPS 反向代理：把公开地址的 /fish/v1/ 转发到 DSH 主机的 127.0.0.1:监听端口/fish/v1/。',
            h('a', { href: 'https://github.com/DuneLemming/dsh-fish-bridge#readme', target: '_blank', rel: 'noopener noreferrer' }, '部署 README')),
          h('li', null, '查看并复制 Key，将已保存的 HTTPS 连接地址与 Key 填入桌面客户端，再连接同一条鱼。')),
        error ? h('p', { role: 'alert' }, error) : null,
        notice ? h('p', { role: 'status' }, notice) : null,
        info ? h('div', { style: { display: 'grid', gap: '16px' } },
          h('p', { role: 'status', style: { margin: 0 } }, info.ready ? '状态：桥接监听已就绪（仍需配置 HTTPS 反代）。'
            : info.fishRoot === null ? '状态：尚未配置，请按上方步骤连接已有鱼。' : '状态：配置已保存，桥接尚未就绪。'),
          h('p', { style: { margin: 0 } }, `已保存的主机鱼目录：${info.fishRoot === null ? '尚未配置' : info.fishRoot}`),
          h('p', { style: { margin: 0 } }, `已保存的连接地址：${info.publicUrl === null ? '尚未配置' : info.publicUrl}`),
          h('p', { style: { margin: 0 } }, `桥接状态目录：${info.stateDir}`),
          h('form', { onSubmit: saveConfig, style: { display: 'grid', gap: '12px' } },
            renderField('fishRoot', '鱼数据目录（DSH 主机绝对路径）', 'text', '/absolute/path/to/fish'),
            renderField('publicUrl', '桌面连接地址（HTTPS）', 'url', 'https://fish.example.com/fish/v1/'),
            renderField('port', '本机监听端口', 'number', '1024–65535'),
            renderField('timeZone', '时区', 'text', 'Asia/Shanghai'),
            h('button', { type: 'submit', disabled: saving, style: buttonStyle }, saving ? '正在校验并保存…' : '保存连接配置')),
          h('div', null,
            h('label', { htmlFor: 'fish-bridge-key' }, '主人访问 Key'),
            h('input', { id: 'fish-bridge-key', readOnly: true, value: key, placeholder: '默认隐藏，点击下方按钮查看',
              autoComplete: 'off', spellCheck: false, style: fieldStyle, onFocus: event => event.target.select() }),
            h('button', { type: 'button', disabled: busy || saving, onClick: revealKey, style: buttonStyle },
              busy ? '正在读取…' : key ? '隐藏 Key' : '查看 Key'),
            key ? h('button', { type: 'button', onClick: copyKey, style: buttonStyle }, '复制 Key') : null),
          h('p', { style: { margin: 0 } }, 'Key 可读取私聊并以主人身份发消息。仅粘贴到你信任的客户端，不要截图、分享或放进 URL；复制后注意清理剪贴板历史。显示 30 秒后或窗口失焦时自动隐藏。'),
          h('p', { style: { margin: 0, opacity: 0.75 } }, `插件 ${info.version} · 适配器 ${info.adapter}。Key 固定保存，重启不会更换。`)) : null);
    }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
        { name: 'settings.section', id: 'fish-bridge', order: 8, label: () => 'dsh-fish 桌面连接' }, renderSettings,
      ), 'fish-bridge.settings'), 'fish-bridge.settings');
    }

    return { inject: ['slots'], apply };
  },
});
