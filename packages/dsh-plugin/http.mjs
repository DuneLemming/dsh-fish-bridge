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
  async function routeRequest(request, response) {
    try {
      authenticateRequest(request, key);
      if (inflight >= 8) failRequest(429, 'too_many_requests');
      inflight++;
      try {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (!url.pathname.startsWith('/fish/v1/')) failRequest(404, 'not_found');
        if (url.pathname !== '/fish/v1/events' && url.search) failRequest(400, 'query_forbidden');
        bridge.requireHome();
        if (request.method === 'GET' && url.pathname === '/fish/v1/status') {
          return sendJson(response, 200, bridge.getStatus());
        }
        if (request.method === 'GET' && url.pathname === '/fish/v1/history') {
          return sendJson(response, 200, await bridge.getHistory());
        }
        if (request.method === 'POST' && url.pathname === '/fish/v1/messages') {
          return sendJson(response, 202, await bridge.submitMessage(await readBody(request)));
        }
        if (request.method === 'GET' && url.pathname.startsWith('/fish/v1/messages/')) {
          const requestId = url.pathname.slice('/fish/v1/messages/'.length);
          if (!UUID.test(requestId)) failRequest(400, 'invalid_request_id');
          return sendJson(response, 200, bridge.getRequest(requestId));
        }
        if (request.method === 'GET' && url.pathname === '/fish/v1/events') {
          const entries = [...url.searchParams.entries()];
          if (entries.length !== 2 || url.searchParams.getAll('after').length !== 1 ||
              url.searchParams.getAll('limit').length !== 1 ||
              !/^(0|[1-9][0-9]{0,15})$/.test(url.searchParams.get('after')) ||
              !/^[1-9][0-9]{0,2}$/.test(url.searchParams.get('limit'))) failRequest(400, 'invalid_cursor');
          const after = Number(url.searchParams.get('after'));
          const limit = Number(url.searchParams.get('limit'));
          if (!Number.isSafeInteger(after) || limit > 100) failRequest(400, 'invalid_cursor');
          return sendJson(response, 200, store.readEvents(after, limit));
        }
        failRequest(404, 'not_found');
      } finally {
        inflight--;
      }
    } catch (error) {
      if (!error.status) logger.error(`fish-bridge: HTTP ${error.code || error.name}`);
      sendJson(response, error.status || 503, { error: error.status ? error.code : 'bridge_unavailable' });
    }
  }
  return createServer({ maxHeaderSize: 8192, requestTimeout: 15000, headersTimeout: 10000,
    keepAliveTimeout: 5000 }, routeRequest);
}
