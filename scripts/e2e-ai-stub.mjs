/**
 * OpenAI-compatible stub for authenticated e2e builds.
 *
 * A prompt containing E2E_HOLD stays open until the client aborts, which is how
 * the cancellation spec reaches the Stop button. Every other completion returns
 * a small static project that passes generated-project validation.
 */
import { createServer } from 'node:http';

const port = Number(process.env.E2E_AI_PORT ?? 3199);

const project = [
  '```html:index.html',
  '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><main><h1>Invoice desk</h1></main><script src="script.js" defer></script></body></html>',
  '```',
  '```css:styles.css',
  'body { margin: 0; font-family: sans-serif; }',
  '```',
  '```javascript:script.js',
  'const heading = document.querySelector("h1"); if (heading) heading.dataset.ready = "yes";',
  '```',
].join('\n');

function completion(content) {
  return JSON.stringify({
    id: 'chatcmpl-e2e',
    object: 'chat.completion',
    created: 0,
    model: 'claude-sonnet-4-6',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 48, total_tokens: 60 },
  });
}

function send(res, status, body, type) {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname === '/health') {
    send(res, 200, 'ok', 'text/plain');
    return;
  }

  if (req.method === 'GET' && url.pathname.endsWith('/models')) {
    send(res, 200, JSON.stringify({ object: 'list', data: [{ id: 'claude-sonnet-4-6' }] }), 'application/json');
    return;
  }

  if (req.method === 'POST' && url.pathname.endsWith('/chat/completions')) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (raw.includes('E2E_HOLD')) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 20_000);
        req.on('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (res.writableEnded || req.destroyed) return;
    }
    send(res, 200, completion(project), 'application/json');
    return;
  }

  send(res, 404, JSON.stringify({ error: `No stub for ${req.method} ${url.pathname}` }), 'application/json');
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`e2e ai stub listening on ${port}\n`);
});
