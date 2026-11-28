/**
 * Local Convex backend for authenticated Playwright.
 * Listens on 127.0.0.1 only. Next proxies browser calls and never loads convex-test itself.
 */
import { createServer } from 'node:http';

const env = process.env as { NODE_ENV?: string };
env.NODE_ENV = 'development';
process.env.MAF_E2E_AUTH = '1';

const { dispatchE2eConvex } = await import('../e2e/support/backend');

const port = Number(process.env.E2E_CONVEX_PORT ?? 3198);

function send(res: import('node:http').ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(payload);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/dispatch') {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let parsed: { kind?: unknown; name?: unknown; args?: unknown; userId?: unknown };
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof parsed;
    } catch {
      send(res, 400, { error: 'Invalid JSON' });
      return;
    }
    const kind = parsed.kind;
    const name = parsed.name;
    if ((kind !== 'query' && kind !== 'mutation' && kind !== 'action') || typeof name !== 'string' || name.length === 0) {
      send(res, 400, { error: 'Invalid request' });
      return;
    }
    const userId = typeof parsed.userId === 'string' ? parsed.userId : null;
    try {
      const value = await dispatchE2eConvex(kind, name, parsed.args ?? {}, userId);
      send(res, 200, { value });
    } catch (error) {
      send(res, 400, { error: error instanceof Error ? error.message : 'E2E Convex call failed' });
    }
    return;
  }

  send(res, 404, { error: 'Not found' });
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`e2e convex backend listening on ${port}\n`);
});
