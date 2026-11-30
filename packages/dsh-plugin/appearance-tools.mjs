import { APPEARANCE_CATALOG, validateAppearanceQuery, validateAppearanceChange } from './appearance.mjs';
import { failRequest } from './validation.mjs';

const poseSchema = { type: 'string', enum: APPEARANCE_CATALOG.map(item => item.id) };
const timestampSchema = { oneOf: [{ type: 'integer' }, { type: 'null' }] };
const appearanceSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    version: { type: 'integer', const: 1 }, pose: poseSchema,
    revision: { type: 'integer', description: '非负安全整数；状态改变时递增。' },
    updatedAt: timestampSchema, expiresAt: timestampSchema,
    serverTime: { type: 'integer', description: '此快照的服务端 epoch 毫秒时间。' },
  },
  required: ['version', 'pose', 'revision', 'updatedAt', 'expiresAt', 'serverTime'],
};
const catalogSchema = {
  type: 'array', items: {
    type: 'object', additionalProperties: false,
    properties: { id: poseSchema, name: { type: 'string' }, description: { type: 'string' } },
    required: ['id', 'name', 'description'],
  },
};

function output(includeCatalog) {
  return {
    schema: {
      type: 'object', additionalProperties: false,
      properties: {
        ...(includeCatalog ? { catalog: catalogSchema } : {}), appearance: appearanceSchema,
        delivery: { type: 'string', const: 'server-only' }, message: { type: 'string' },
      },
      required: [...(includeCatalog ? ['catalog'] : []), 'appearance', 'delivery', 'message'],
    },
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
  };
}

export function registerAppearanceTools(ctx, adapter, bridge) {
  let disposed = false;
  const cleanups = [];

  function when({ agent, signal }) {
    if (disposed || signal.aborted) return false;
    try {
      adapter.requireAppearanceAgent(agent);
      return !signal.aborted;
    } catch {
      // Home 尚未就绪、旧会话及非鱼 agent 都是不可用，不让普通 step 准备失败。
      return false;
    }
  }

  function requireCaller(exec) {
    exec.signal.throwIfAborted();
    if (disposed) failRequest(503, 'appearance_unavailable');
    // when 的授权只属于当时的 step；执行前重新校验当前 Home 和同一个 registry 对象。
    const home = adapter.requireAppearanceAgent(exec.agent);
    exec.signal.throwIfAborted();
    return home;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const cleanup of cleanups.reverse()) cleanup();
  }

  try {
    cleanups.push(ctx.tools.register({
      name: 'fish_get_appearance',
      description: '查看可选形象的稳定 ID、中文名称与说明，以及当前服务端形象状态；不返回图片，也不代表客户端已展示。',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      output: output(true),
      async execute(args, exec) {
        const home = requireCaller(exec);
        validateAppearanceQuery(args);
        return {
          catalog: APPEARANCE_CATALOG.map(item => ({ ...item })),
          appearance: bridge.getAppearance(home.sessionId), delivery: 'server-only',
          message: '这是服务端状态和文字目录；没有读取图片，也没有客户端展示确认。',
        };
      },
    }, { when }));
    cleanups.push(ctx.tools.register({
      name: 'fish_set_appearance',
      description: '临时选择自己的形象，或恢复自动；仅保存在服务端内存，不代表客户端已接收或展示。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          pose: { ...poseSchema, description: 'auto 恢复自动；idle 东张西望，coding 写代码，thinking 在琢磨事情。' },
          duration: { type: 'integer',
            description: '非 auto 时保持的秒数，1–1800 的整数，省略为 300 秒；auto 不得提供此参数。' },
        },
        required: ['pose'],
      },
      output: output(false),
      async execute(args, exec) {
        const home = requireCaller(exec);
        validateAppearanceChange(args);
        return {
          appearance: bridge.setAppearance(home.sessionId, args), delivery: 'server-only',
          message: '仅已保存服务端形象状态；没有客户端接收或展示确认。',
        };
      },
    }, { when }));
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}
