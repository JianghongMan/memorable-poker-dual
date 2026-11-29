import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRooms, GameError } from './src/rooms.mjs';

const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};
const actions = new Set(['join', 'name', 'ready', 'settings', 'start', 'confirm', 'next', 'rematch']);

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  let oversized = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) oversized = true;
    else chunks.push(chunk);
  }
  if (oversized) throw new GameError(413, 'BODY_SIZE', '提交的数据太大。');
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new GameError(400, 'BODY', '提交的数据格式无效。');
  }
}

export function createGameServer({ rooms = createRooms() } = {}) {
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    try {
      const { pathname } = new URL(request.url, 'http://localhost');
      if (pathname.startsWith('/api/')) {
        const route = /^\/api\/rooms(?:\/([\w-]{12})(?:\/([a-z]+))?)?$/.exec(pathname);
        const id = route?.[1];
        const action = route?.[2];
        const creation = route && !id && request.method === 'POST';
        const state = id && !action && request.method === 'GET';
        const mutation = id && actions.has(action) && request.method === 'POST';
        if (!creation && !state && !mutation) throw new GameError(404, 'ROUTE', '接口不存在。');
        const token = /^Bearer ([\da-f]{64})$/.exec(request.headers.authorization ?? '')?.[1];
        if (!token) throw new GameError(401, 'TOKEN', '座位凭证无效。');
        if (creation) return json(response, 201, rooms.create(token));
        if (state) return json(response, 200, rooms.request(id, token, 'state'));
        const body = await readBody(request);
        return json(response, 200, rooms.request(id, token, action, body));
      }

      const asset = Object.hasOwn(assets, pathname) && assets[pathname];
      if (!asset || !['GET', 'HEAD'].includes(request.method)) {
        return json(response, 404, { code: 'ROUTE', message: '页面不存在。' });
      }
      const [filename, type] = asset;
      const content = await readFile(new URL('./public/' + filename, import.meta.url));
      response.writeHead(200, { 'content-type': type });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (error instanceof GameError) return json(response, error.status, { code: error.code, message: error.message });
      console.error('[memory-holdem] Request failed', error);
      return json(response, 500, { code: 'SERVER', message: '服务器暂时无法处理请求。' });
    }
  });
  const cleanup = setInterval(() => rooms.cleanup(), 60 * 60 * 1000);
  cleanup.unref();
  server.once('close', () => clearInterval(cleanup));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    host: { type: 'string' }, port: { type: 'string' }, strictPort: { type: 'boolean' },
  } });
  const port = Number(values.port ?? process.env.PORT ?? 3000);
  const host = values.host ?? process.env.HOST ?? '0.0.0.0';
  const server = createGameServer();
  server.listen(port, host, () => console.log('记忆牌局已启动 · ' + server.address().address + ':' + server.address().port));
}
