import { join } from 'node:path';
import { loadConfig } from './config.mjs';
import { loadFishAdapter } from './adapters/legacy-fish-1.1.3.mjs';
import { openStore } from './store.mjs';
import { createTracker } from './tracker.mjs';
import { createBridge } from './bridge.mjs';
import { createHttpServer } from './http.mjs';
import { registerSettings } from './settings.mjs';

export { loadConfig } from './config.mjs';
export const name = 'dsh-fish-bridge';
export const inject = ['sessionController', 'sessionQuery', 'agents', 'webServer', 'connection'];

export async function apply(ctx, input) {
  const config = loadConfig(input);
  const adapter = await loadFishAdapter(ctx, config.adapter);
  const store = openStore(join(config.stateDir, 'bridge.sqlite'));
  const tracker = createTracker(store);
  const bridge = createBridge(ctx, { timeZone: config.timeZone }, adapter, store, tracker);
  const server = createHttpServer(bridge, store, config.key, ctx.logger);
  let disposed = false;
  ctx.effect(() => async () => {
    disposed = true;
    try {
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } finally {
      store.closeStore();
    }
  }, 'fish-bridge.shutdown');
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
  registerSettings(ctx, config);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '127.0.0.1', resolve);
  });
  server.on('error', bridge.recordFailure);
  ctx.logger.info(`fish-bridge 0.2.1: 127.0.0.1:${config.port}，Bearer 鉴权已启用`);
}
