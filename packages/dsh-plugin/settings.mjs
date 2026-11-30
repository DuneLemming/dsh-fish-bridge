import { sendJson } from './http.mjs';

export function createSettingsHandler(ctx, config) {
  if (typeof ctx.connection.admit !== 'function') throw new Error('宿主缺少公开 connection.admit 接口');
  return function handleSettings(request, response) {
    try {
      const admission = ctx.connection.admit(request);
      if ('rejection' in admission) return sendJson(response, admission.rejection, { error: 'dsh_auth_required' });
      if (admission.peer.principal.kind !== 'owner') return sendJson(response, 403, { error: 'owner_required' });
      if (request.headers['sec-fetch-site'] === 'cross-site') return sendJson(response, 403, { error: 'cross_site_forbidden' });
      if (request.method !== 'GET') return sendJson(response, 405, { error: 'method_not_allowed' });
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.search) return sendJson(response, 400, { error: 'query_forbidden' });
      if (url.pathname === '/dsh-fish-bridge/settings') {
        return sendJson(response, 200, { version: '0.2.1', publicUrl: config.publicUrl, adapter: config.adapter.driver });
      }
      if (url.pathname === '/dsh-fish-bridge/settings/key') return sendJson(response, 200, { key: config.key });
      return sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      ctx.logger.error(`fish-bridge: settings ${error.code || error.name}`);
      return sendJson(response, 503, { error: 'settings_unavailable' });
    }
  };
}

export function registerSettings(ctx, config) {
  const handler = createSettingsHandler(ctx, config);
  for (const path of ['/dsh-fish-bridge/settings', '/dsh-fish-bridge/settings/key']) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path, handler }), `fish-bridge.settings:${path}`);
  }
}
