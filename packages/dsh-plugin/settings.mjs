import { loadConfig, validateSetup } from './config.mjs';
import { loadFishAdapter } from './adapters/legacy-fish-1.1.3.mjs';
import { sendJson } from './http.mjs';
import { readBody } from './validation.mjs';

const savingEntries = new WeakSet();
const bodyErrors = new Map([['invalid_json', 400], ['body_too_large', 413], ['json_required', 415], ['encoding_forbidden', 415]]);

async function preflightConfig(ctx, input) {
  const config = loadConfig(input, ctx);
  const adapter = await loadFishAdapter(ctx, config.adapter);
  const home = adapter.readHome();
  await adapter.readSession(home.sessionId);
}

export function createSettingsHandler(ctx, { input, state, ready, canConfigure, beginConfiguration }) {
  if (typeof ctx.connection.admit !== 'function') throw new Error('宿主缺少公开 connection.admit 接口');
  if (typeof ready !== 'boolean' || typeof canConfigure !== 'function' || typeof beginConfiguration !== 'function') {
    throw new Error('设置缺少就绪状态或配置安全检查');
  }
  const logger = ctx.logger;

  async function saveConfig(request, response) {
    if (typeof request.headers.origin !== 'string' || !request.headers.origin ||
        request.headers['sec-fetch-site'] !== 'same-origin') {
      return sendJson(response, 403, { error: 'same_origin_required', message: '请从 DSH 同源设置页面保存配置。' });
    }
    const editor = ctx.get('configEditor');
    const entry = ctx.fiber?.entry;
    if (!editor || typeof editor.edit !== 'function' || !entry) {
      return sendJson(response, 503, { error: 'config_editor_unavailable', message: '宿主配置编辑服务或插件配置条目不可用，无法保存。' });
    }
    if (savingEntries.has(entry)) return sendJson(response, 409, { error: 'configuration_busy', message: '已有配置正在保存，请稍后重试。' });
    if (canConfigure() !== true) return sendJson(response, 409, { error: 'pending_requests', message: '仍有处理中或状态未确认的桥接请求，暂不能修改连接配置。' });
    savingEntries.add(entry);
    try {
      const body = await readBody(request);
      let validatedInput;
      try {
        validatedInput = validateSetup(body);
        if (validatedInput.fishRoot === null || validatedInput.publicUrl === null) throw new Error('保存配置不允许空值');
      } catch {
        return sendJson(response, 400, { error: 'invalid_configuration', message: '配置必须且只能包含 fishRoot、publicUrl、port、timeZone：填写绝对目录、完整 HTTPS /fish/v1/ 地址、1024–65535 整数端口和有效时区，不允许空值。' });
      }
      try {
        await preflightConfig(ctx, validatedInput);
      } catch (error) {
        logger.error(`fish-bridge: settings preflight ${error.code || error.name}`);
        return sendJson(response, 400, { error: 'invalid_configuration', message: '无法读取已有鱼的 Home 会话。请确认鱼已在当前 DSH 启动、目录属于这条鱼、Home 已创建，且宿主与鱼插件版本受支持。' });
      }
      if (canConfigure() !== true) return sendJson(response, 409, { error: 'pending_requests', message: '仍有处理中或状态未确认的桥接请求，暂不能修改连接配置。' });
      const releaseConfiguration = beginConfiguration();
      if (typeof releaseConfiguration !== 'function') throw new Error('配置锁缺少释放接口');
      try {
        // 原生保存会释放当前插件；等待重载完成后仅使用已捕获的响应、日志和释放函数。
        await editor.edit(entry, () => {
          if (canConfigure() !== true) {
            const error = new Error('pending_requests');
            error.code = 'pending_requests';
            error.status = 409;
            throw error;
          }
          return validatedInput;
        });
      } finally {
        releaseConfiguration();
      }
      return sendJson(response, 200, { saved: true });
    } finally {
      savingEntries.delete(entry);
    }
  }

  return async function handleSettings(request, response) {
    try {
      const admission = ctx.connection.admit(request);
      if ('rejection' in admission) return sendJson(response, admission.rejection, { error: 'dsh_auth_required' });
      if (admission.peer.principal.kind !== 'owner') return sendJson(response, 403, { error: 'owner_required' });
      if (request.headers['sec-fetch-site'] === 'cross-site') return sendJson(response, 403, { error: 'cross_site_forbidden' });
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.search) return sendJson(response, 400, { error: 'query_forbidden' });
      if (url.pathname === '/dsh-fish-bridge/settings/config') {
        if (request.method !== 'POST') return sendJson(response, 405, { error: 'method_not_allowed' });
        return await saveConfig(request, response);
      }
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'method_not_allowed' });
      if (url.pathname === '/dsh-fish-bridge/settings') {
        return sendJson(response, 200, { version: '0.3.2-preview.1', ready, fishRoot: input.fishRoot,
          publicUrl: input.publicUrl, port: input.port, timeZone: input.timeZone,
          adapter: 'legacy-fish-1.1.3', stateDir: state.stateDir });
      }
      if (url.pathname === '/dsh-fish-bridge/settings/key') return sendJson(response, 200, { key: state.key });
      return sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      if (error.status === 409 && error.code === 'pending_requests') {
        return sendJson(response, 409, { error: 'pending_requests', message: '仍有处理中或状态未确认的桥接请求，暂不能修改连接配置。' });
      }
      if (error.status === 409 && error.code === 'configuration_busy') {
        return sendJson(response, 409, { error: 'configuration_busy', message: '已有配置正在保存，请稍后重试。' });
      }
      if (bodyErrors.has(error.code) && bodyErrors.get(error.code) === error.status) {
        return sendJson(response, error.status, { error: error.code });
      }
      logger.error(`fish-bridge: settings ${error.code || error.name}`);
      return sendJson(response, 503, { error: 'settings_unavailable', message: '设置读取或保存失败，请检查宿主插件状态后重试。' });
    }
  };
}

export function registerSettings(ctx, options) {
  const handler = createSettingsHandler(ctx, options);
  for (const path of ['/dsh-fish-bridge/settings', '/dsh-fish-bridge/settings/key', '/dsh-fish-bridge/settings/config']) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler }), `fish-bridge.settings:${path}`);
  }
}
