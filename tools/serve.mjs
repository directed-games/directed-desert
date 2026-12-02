// Simple static HTTP server for test/ and demo/, plus /api/size endpoint.
import { createServer } from 'node:http';
import { readFile, appendFile, mkdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export function startServer(port = 0, { fallback = false } = {}) {
  return new Promise((resolveServer, rejectServer) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/api/size') {
          const { stdout } = await execFileAsync(process.execPath, [join(root, 'tools/size.mjs'), '--json']);
          const line = stdout.split('\n').find((l) => l.startsWith('SIZE_JSON:'));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(line ? line.slice(10) : '{}');
          return;
        }
        // Blind-test quiz (tools/blind-test.mjs): each finished run is appended to .cache/shots/blind-results.jsonl,
        // and the real reference photos are served read-only from the folder the quiz was built with.
        if (url.pathname === '/api/blind' && req.method === 'POST') {
          let body = '';
          for await (const chunk of req) { body += chunk; if (body.length > 1e5) break; }
          const run = JSON.parse(body);
          await mkdir(join(root, '.cache', 'shots'), { recursive: true });
          await appendFile(join(root, '.cache', 'shots', 'blind-results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...run }) + '\n');
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"saved":true}');
          return;
        }
        if (url.pathname.startsWith('/refs/')) {
          const dir = (await readFile(join(root, '.cache', 'shots', 'blind-refs.txt'), 'utf8')).trim();
          const file = resolve(dir, decodeURIComponent(url.pathname.slice(6)));
          if (!file.startsWith(resolve(dir))) { res.writeHead(403); res.end('Forbidden'); return; }
          res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
          res.end(await readFile(file));
          return;
        }
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/test/index.html';
        const full = resolve(root, '.' + rel);
        if (!full.startsWith(root)) { res.writeHead(403); res.end('Forbidden'); return; }
        const data = await readFile(full);
        res.writeHead(200, { 'content-type': MIME[extname(full)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    let current = port;
    server.on('error', (err) => {
      if (fallback && err.code === 'EADDRINUSE' && current > 0 && current < 65535) {
        current += 1;
        server.listen(current, '127.0.0.1');
      } else {
        rejectServer(err);
      }
    });
    server.listen(current, '127.0.0.1', () => {
      resolveServer({ server, port: server.address().port });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const requested = Number(process.argv[2] || process.env.PORT) || 8788;
  const { port } = await startServer(requested, { fallback: true });
  console.log(`Serving directed-desert at http://127.0.0.1:${port}/`);
  console.log(`  3D Walkable Demo: http://127.0.0.1:${port}/demo/index.html`);
  console.log(`  Preset Gallery:   http://127.0.0.1:${port}/demo/gallery.html`);
  console.log(`  2D Heightmap:     http://127.0.0.1:${port}/demo/heightmap.html`);
  console.log(`  Test Suite:       http://127.0.0.1:${port}/test/index.html`);
  console.log(`  Blind quiz:       http://127.0.0.1:${port}/.cache/shots/blind.html  (after npm run shots and npm run blind; results saved to .cache/shots/blind-results.jsonl)`);
}
