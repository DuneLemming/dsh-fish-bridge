import { closeSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { failRequest } from '../validation.mjs';

export function validateCompatibility(config) {
  for (const field of ['root', 'packageDir', 'hostPackageDir']) {
    if (typeof config?.[field] !== 'string' || !isAbsolute(config[field])) {
      throw new Error(`适配器配置必须是绝对路径: ${field}`);
    }
    if (!statSync(config[field]).isDirectory()) throw new Error(`适配器配置必须是目录: ${field}`);
  }
  const fishVersion = JSON.parse(readFileSync(join(config.packageDir, 'package.json'), 'utf8')).version;
  const hostVersion = JSON.parse(readFileSync(join(config.hostPackageDir, 'package.json'), 'utf8')).version;
  if (fishVersion !== '1.1.3' || hostVersion !== '0.2.2-rc.5') {
    throw new Error('宿主或鱼插件版本变化，必须重新核对接口');
  }
  return { fishVersion, hostVersion };
}

export async function loadFishAdapter(ctx, config) {
  validateCompatibility(config);
  const loadModule = file => import(pathToFileURL(join(config.packageDir, 'lib', file)).href);
  const guard = await loadModule('guard.js');
  const identity = await loadModule('identity.js');
  const turns = await loadModule('turns.js');
  return createFishAdapter(ctx, config, {
    looksLikeRewriting: guard.looksLikeRewriting,
    mountedCount: identity.mountedCount,
    classifyMessage: turns.classifyMessage,
  });
}

export function createFishAdapter(ctx, config, fishModules) {
  for (const name of ['looksLikeRewriting', 'mountedCount', 'classifyMessage']) {
    if (typeof fishModules?.[name] !== 'function') throw new Error(`鱼插件接口缺失: ${name}`);
  }
  const homeDir = join(config.root, 'home');
  const lockFile = join(config.root, '.talk-session.lock');

  function readHome() {
    const home = JSON.parse(readFileSync(join(config.root, 'home.json'), 'utf8'));
    const instance = JSON.parse(readFileSync(join(config.root, 'instance.json'), 'utf8'));
    const now = Date.now();
    if (typeof home?.sessionId !== 'string' || !/^session-[0-9a-f-]{36}$/.test(home.sessionId) ||
        typeof home.wsId !== 'string' || !home.wsId || instance?.pid !== process.pid ||
        instance.dataDir !== config.root || !Number.isFinite(instance.beatAt) ||
        now - instance.beatAt > 45000 || instance.beatAt > now + 5000) {
      failRequest(503, 'fish_home_unavailable');
    }
    return { sessionId: home.sessionId };
  }

  function validateSession(session) {
    if (!session || typeof session.cwd !== 'string' || realpathSync(session.cwd) !== realpathSync(homeDir)) {
      failRequest(503, 'fish_session_mismatch');
    }
  }

  function validateAgent(agent) {
    if (!agent) failRequest(503, 'fish_session_mismatch');
    validateSession(agent.session.header);
    // 仅检查已挂载段；身份 getter 和 assemble 都会触发鱼的记账副作用。
    const sections = agent.ctx.systemPrompt.layers.merge(agent, layer => layer.sections);
    if (!sections.has('fish:identity') || fishModules.mountedCount(agent) === 0) {
      failRequest(503, 'fish_identity_missing');
    }
  }

  function requireAppearanceAgent(agent) {
    try {
      const home = readHome();
      if (!agent || agent.session?.id !== home.sessionId ||
          (agent.session.header?.id !== undefined && agent.session.header.id !== home.sessionId) ||
          ctx.agents.get(home.sessionId) !== agent) {
        failRequest(403, 'appearance_agent_forbidden');
      }
      validateAgent(agent);
      return home;
    } catch (error) {
      if (['appearance_agent_forbidden', 'fish_home_unavailable', 'fish_session_mismatch', 'fish_identity_missing'].includes(error.code)) throw error;
      // 工具错误会进入模型上下文，不透传文件路径、损坏文件正文或宿主异常文本。
      failRequest(503, 'fish_home_unavailable');
    }
  }

  function isSessionCandidate(session) {
    return session.header.cwd === homeDir;
  }

  function validateText(text) {
    if (fishModules.looksLikeRewriting(text).hit) failRequest(422, 'rewrite_blocked');
  }

  function isHumanMessage(message) {
    return fishModules.classifyMessage(message) === 'human';
  }

  function isBusy(agent) {
    return agent !== undefined && (agent.status !== 'idle' || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0);
  }

  function getBusy(sessionId) {
    const agent = ctx.agents.get(sessionId);
    if (agent) validateAgent(agent);
    return isBusy(agent);
  }

  async function readSession(sessionId) {
    const snapshot = await ctx.sessionQuery.readSurface(sessionId);
    validateSession(snapshot.session);
    return snapshot;
  }

  async function prepareSession(sessionId) {
    if (isBusy(ctx.agents.get(sessionId))) failRequest(409, 'fish_busy');
    return prepareUploadSession(sessionId);
  }

  async function prepareUploadSession(sessionId) {
    // 先只读定位，缺档直接拒绝；resolveAgent 只能恢复既有会话。
    await readSession(sessionId);
    const found = await ctx.sessionController.resolveAgent(sessionId);
    if (found.error) failRequest(503, 'fish_agent_unavailable');
    validateAgent(found.agent);
    return found.agent;
  }

  async function withSessionLock(callback) {
    let lockFd;
    try {
      try {
        lockFd = openSync(lockFile, 'wx', 0o600);
      } catch (error) {
        if (error.code === 'EEXIST') failRequest(409, 'session_rotating');
        throw error;
      }
      writeFileSync(lockFd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      return await callback();
    } finally {
      if (lockFd !== undefined) {
        try { closeSync(lockFd); }
        finally { unlinkSync(lockFile); }
      }
    }
  }

  function declareSource(rpcId) {
    ctx.emit('dsh-fish/source', { rpcId, scene: 'private', owner: true, guest: false, machine: false });
  }

  function registerBusy(handler) {
    return ctx.on('dsh-fish/busy', handler);
  }

  function prompt({ rpcId, sessionId, text, content, timeZone }, signal) {
    return ctx.sessionController.prompt({ requestId: rpcId, sessionId, mode: 'queue',
      clientTimeZone: timeZone, content: content ?? [{ type: 'text', text }] }, signal);
  }

  return { readHome, validateAgent, validateSession, requireAppearanceAgent, isSessionCandidate, validateText, isHumanMessage,
    isBusy, getBusy, readSession, prepareSession, prepareUploadSession, withSessionLock, declareSource, registerBusy, prompt };
}
