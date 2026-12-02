import { join } from 'node:path';
import { loadConfig, validateSetup } from './config.mjs';
import { initializeState } from './bootstrap.mjs';
import { loadFishAdapter } from './adapters/legacy-fish-1.1.3.mjs';
import { openStore } from './store.mjs';
import { createTracker } from './tracker.mjs';
import { createBridge } from './bridge.mjs';
import { createHttpServer } from './http.mjs';
import { registerSettings } from './settings.mjs';
import { registerAppearanceTools } from './appearance-tools.mjs';
import { registerDesktopTools } from './desktop-tools.mjs';

export { loadConfig } from './config.mjs';
export const name = 'dsh-fish-bridge';
export const inject = ['sessionController', 'sessionQuery', 'agents', 'webServer', 'connection', 'pluginPackages', 'tools', 'fileUploads', 'attachments'];
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-fish-bridge',
    validate(input) {
      try { return { value: validateSetup(input) }; }
      catch (error) { return { issues: [{ message: error.message }] }; }
    },
  },
};

export async function apply(ctx, input) {
  const config = loadConfig(input, ctx);
  const state = initializeState(ctx);
  if (config === null) {
    registerSettings(ctx, { input, state, ready: false, canConfigure: () => true, beginConfiguration: () => () => {} });
    ctx.logger.info('fish-bridge 0.4.0: 等待在 DSH 设置中完成桌面连接配置，未启动聊天端口');
    return;
  }
  const adapter = await loadFishAdapter(ctx, config.adapter);
  await startBridge(ctx, input, config, state, adapter);
}

export async function startBridge(ctx, input, config, state, adapter) {
  const store = openStore(join(state.stateDir, 'bridge.sqlite'));
  const tracker = createTracker(store, adapter);
  const bridge = createBridge(ctx, { timeZone: config.timeZone }, adapter, store, tracker);
  const server = createHttpServer(bridge, store, state.key, ctx.logger);
  let disposed = false;
  let disposeTools = () => {};
  let disposeDesktopTools = () => {};
  ctx.effect(() => async () => {
    disposed = true;
    disposeDesktopTools();
    disposeTools();
    bridge.dispose();
    try {
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } finally {
      store.closeStore();
    }
  }, 'fish-bridge.shutdown');
  disposeTools = registerAppearanceTools(ctx, adapter, bridge);
  disposeDesktopTools = registerDesktopTools(ctx, adapter, bridge.desktop);
  for (const sessionId of new Set(store.listUnsettled().map(record => record.sessionId))) {
    const snapshot = await ctx.sessionQuery.readSession(sessionId);
    tracker.reconcileSession(sessionId, snapshot.events);
  }
  ctx.on('session/event', (session, event) => {
    if (!disposed) bridge.observeEvent(session, event);
  });
  ctx.on('agent/inbox/claimed', payload => {
    if (disposed) return;
    try {
      const record = store.getRpc(payload.message.source?.rpcId ?? '');
      if (record?.sessionId === payload.agent.session.id) adapter.declareSource(record.rpcId);
      tracker.observeClaim(payload.agent.session.id, payload.message, payload.turn);
    } catch (error) {
      bridge.recordFailure(error);
    }
  });
  adapter.registerBusy(bridge.getBusy);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '127.0.0.1', resolve);
  });
  server.on('error', bridge.recordFailure);
  registerSettings(ctx, { input, state, ready: true,
    canConfigure: () => !disposed && store.listUnsettled().length === 0, beginConfiguration: bridge.beginConfiguration });
  ctx.logger.info(`fish-bridge 0.4.0: 127.0.0.1:${config.port}，Bearer 鉴权已启用`);
}
