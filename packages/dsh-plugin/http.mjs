import { createServer } from 'node:http';
import { authenticateRequest, failRequest, readBody, UUID } from './validation.mjs';

export function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}) });
  response.end(JSON.stringify(body));
}

export function createHttpServer(bridge, store, key, logger) {
  let inflight = 0;
  let binaryInflight = 0;
  async function routeRequest(request, response) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.once('aborted', abort);
    const onClose = () => { if (!response.writableFinished) abort(); };
    response.once('close', onClose);
    let timeout;
    try {
      authenticateRequest(request, key);
      if (inflight >= 8) failRequest(429, 'too_many_requests');
      inflight++;
      try {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (!url.pathname.startsWith('/fish/v1/')) failRequest(404, 'not_found');
        const conversation = url.pathname.startsWith('/fish/v1/conversation/');
        const route = conversation ? url.pathname.replace('/conversation/', '/') : url.pathname;
        if (route !== '/fish/v1/events' && url.search) failRequest(400, 'query_forbidden');
        bridge.requireHome();
        if (!conversation && request.method === 'POST' && (route === '/fish/v1/desktop/poll' || route === '/fish/v1/desktop/result')) {
          if (!bridge.desktop) failRequest(503, 'desktop_unavailable');
          timeout = setTimeout(() => { abort(); request.destroy(); }, 15000);
          timeout.unref();
          const body = await readBody(request);
          return sendJson(response, 200, route.endsWith('/poll') ? bridge.desktop.poll(body) : bridge.desktop.result(body));
        }
        if (!conversation && request.method === 'DELETE' && route.startsWith('/fish/v1/attachments/')) {
          if (request.headers['transfer-encoding'] !== undefined || (request.headers['content-length'] !== undefined && request.headers['content-length'] !== '0')) failRequest(400, 'body_forbidden');
          return sendJson(response, 200, bridge.discardAttachment(route.slice('/fish/v1/attachments/'.length), request.headers));
        }
        const upload = !conversation && request.method === 'POST' && route.startsWith('/fish/v1/attachments/');
        const asset = conversation && request.method === 'GET' && /^\/fish\/v1\/messages\/[^/]+\/attachments\/[0-9]+$/.test(route);
        timeout = setTimeout(() => { abort(); request.destroy(); }, upload || asset ? 60000 : 15000);
        timeout.unref();
        if (upload || asset) {
          if (binaryInflight >= 2) failRequest(429, 'upload_busy');
          binaryInflight++;
          try {
            if (upload && route.startsWith('/fish/v1/attachments/desktop/')) {
              if (!bridge.desktop) failRequest(503, 'desktop_unavailable');
              const requestId = route.slice('/fish/v1/attachments/desktop/'.length);
              return sendJson(response, 201, await bridge.desktop.upload(requestId, request.headers, request.iterator({ destroyOnReturn: false }), controller.signal));
            }
            if (upload) {
              const uploadId = route.slice('/fish/v1/attachments/'.length);
              return sendJson(response, 201, await bridge.uploadAttachment(uploadId, request.headers, request.iterator({ destroyOnReturn: false }), controller.signal));
            }
            const parts = route.split('/');
            let messageId;
            try { messageId = decodeURIComponent(parts[4]); } catch { failRequest(400, 'invalid_message_id'); }
            if (!messageId || messageId.length > 256 || /[\u0000-\u001f\u007f]/u.test(messageId)) failRequest(400, 'invalid_message_id');
            const index = Number(parts[6]);
            if (!Number.isSafeInteger(index) || index < 0 || !/^(0|[1-9][0-9]*)$/.test(parts[6])) failRequest(400, 'invalid_attachment_index');
            const { data, attachment } = await bridge.readAttachment(messageId, index, controller.signal);
            controller.signal.throwIfAborted();
            const encodedName = encodeURIComponent(attachment.name).replace(/['()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
            response.writeHead(200, { 'Content-Type': attachment.kind === 'image' ? attachment.mediaType : 'application/octet-stream',
              'Content-Length': data.byteLength, 'Content-Disposition': `attachment; filename="attachment"; filename*=UTF-8''${encodedName}`,
              'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            return response.end(data);
          } finally { binaryInflight--; }
        }
        if (request.method === 'GET' && route === '/fish/v1/status' && !conversation) return sendJson(response, 200, bridge.getStatus());
        if (request.method === 'GET' && route === '/fish/v1/history') {
          return sendJson(response, 200, await (conversation ? bridge.getConversationHistory() : bridge.getHistory()));
        }
        if (request.method === 'POST' && route === '/fish/v1/messages') {
          const body = await readBody(request);
          return sendJson(response, 202, await (conversation ? bridge.submitConversationMessage(body) : bridge.submitMessage(body)));
        }
        if (request.method === 'GET' && route.startsWith('/fish/v1/messages/')) {
          const requestId = route.slice('/fish/v1/messages/'.length);
          if (!UUID.test(requestId)) failRequest(400, 'invalid_request_id');
          return sendJson(response, 200, await (conversation ? bridge.getConversationRequest(requestId) : bridge.getRequest(requestId)));
        }
        if (request.method === 'GET' && route === '/fish/v1/events') {
          const entries = [...url.searchParams.entries()];
          if (entries.length !== 2 || url.searchParams.getAll('after').length !== 1 || url.searchParams.getAll('limit').length !== 1 ||
              !/^(0|[1-9][0-9]{0,15})$/.test(url.searchParams.get('after')) || !/^[1-9][0-9]{0,2}$/.test(url.searchParams.get('limit'))) failRequest(400, 'invalid_cursor');
          const after = Number(url.searchParams.get('after'));
          const limit = Number(url.searchParams.get('limit'));
          if (!Number.isSafeInteger(after) || limit > 100) failRequest(400, 'invalid_cursor');
          return sendJson(response, 200, store.readEvents(after, limit, conversation));
        }
        failRequest(404, 'not_found');
      } finally { inflight--; }
    } catch (error) {
      if (!error.status) logger.error(`fish-bridge: HTTP ${error.code || error.name}`);
      if (!response.destroyed && !response.headersSent) sendJson(response, error.status || 503, { error: error.status ? error.code : 'bridge_unavailable' });
      else if (!response.destroyed) response.destroy();
    } finally {
      clearTimeout(timeout);
      request.removeListener('aborted', abort);
      response.removeListener('close', onClose);
    }
  }
  return createServer({ maxHeaderSize: 8192, requestTimeout: 65000, headersTimeout: 10000,
    keepAliveTimeout: 5000 }, routeRequest);
}
