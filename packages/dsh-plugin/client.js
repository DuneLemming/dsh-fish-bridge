window.__ModuleLoader__.load({
  id: 'dsh-fish-bridge',
  factory: require => {
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const endpoint = new URL('dsh-fish-bridge/settings', document.baseURI);
    if (endpoint.origin !== window.location.origin) throw new Error('鱼桥设置必须与 DSH 同源');

    async function readSettings(path, signal) {
      const response = await fetch(`${endpoint.href}${path}`, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 403
        ? '仅 DSH 主人可查看连接信息，请确认登录权限。' : '鱼桥设置读取失败，请检查插件状态。');
      return response.json();
    }

    function renderSettings() {
      const [info, setInfo] = useState(null);
      const [key, setKey] = useState('');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const request = useRef(null);
      const expiry = useRef(null);
      const alive = useRef(false);

      function hideKey() {
        request.current?.abort();
        clearTimeout(expiry.current);
        setKey('');
        setBusy(false);
      }

      useEffect(() => {
        alive.current = true;
        const controller = new AbortController();
        readSettings('', controller.signal).then(value => {
          if (typeof value.publicUrl !== 'string' || typeof value.adapter !== 'string' || typeof value.version !== 'string') {
            throw new Error('鱼桥设置响应格式不正确。');
          }
          if (alive.current) setInfo(value);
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
          clearTimeout(expiry.current);
          document.removeEventListener('visibilitychange', handleVisibility);
          window.removeEventListener('blur', hideKey);
        };
      }, []);

      async function revealKey() {
        if (key) { hideKey(); return; }
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError('');
        try {
          const result = await readSettings('/key', controller.signal);
          if (typeof result.key !== 'string' || !/^fish_[A-Za-z0-9_-]{43}$/.test(result.key)) throw new Error('鱼桥 Key 响应格式不正确。');
          if (!alive.current || controller.signal.aborted) return;
          setKey(result.key);
          expiry.current = setTimeout(hideKey, 30000);
        } catch (reason) {
          if (alive.current && !controller.signal.aborted) setError(reason.message);
        } finally {
          if (alive.current && request.current === controller) setBusy(false);
        }
      }

      const fieldStyle = { width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid currentColor',
        borderRadius: '6px', background: 'transparent', color: 'inherit', font: 'inherit' };
      return h('section', { style: { display: 'grid', gap: '16px', maxWidth: '720px', lineHeight: 1.7 } },
        h('h2', { style: { margin: 0, fontSize: '20px' } }, '鱼桥'),
        h('p', { style: { margin: 0 } }, '连接桌面端及其他授权客户端。所有入口共用现有鱼的会话，不创建新身份或添加提示词。'),
        error ? h('p', { role: 'alert' }, error) : null,
        info ? h('div', { style: { display: 'grid', gap: '16px' } },
          h('label', null, '连接地址', h('input', { readOnly: true, value: info.publicUrl, style: fieldStyle, onFocus: event => event.target.select() })),
          h('div', null,
            h('label', { htmlFor: 'fish-bridge-key' }, '主人访问 Key'),
            h('input', { id: 'fish-bridge-key', readOnly: true, value: key, placeholder: '默认隐藏，点击下方按钮查看',
              autoComplete: 'off', spellCheck: false, style: fieldStyle, onFocus: event => event.target.select() }),
            h('button', { type: 'button', disabled: busy, onClick: revealKey, style: { marginTop: '8px', padding: '7px 12px', cursor: 'pointer', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: '6px' } },
              busy ? '正在读取…' : key ? '隐藏 Key' : '查看 Key')),
          h('p', { style: { margin: 0 } }, 'Key 可读取私聊并以主人身份发消息。仅粘贴到你信任的客户端，不要截图、分享或放进 URL；复制后注意清理剪贴板历史。显示 30 秒后或窗口失焦时自动隐藏。'),
          h('p', { style: { margin: 0, opacity: 0.75 } }, `插件 ${info.version} · 适配器 ${info.adapter}。Key 固定保存，重启不会更换。`)) : null);
    }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register(
        { name: 'settings.section', id: 'fish-bridge', order: 8, label: () => '鱼桥' }, renderSettings,
      ), 'fish-bridge.settings'), 'fish-bridge.settings');
    }

    return { inject: ['slots'], apply };
  },
});
