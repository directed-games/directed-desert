// Shared headless-Chrome helper for the capture tools: serve the repo, open a page with WebGPU, and drive it over CDP.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './serve.mjs';

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Opens a browser on the repo server. Returns { open(route), close(), logs }.
// open(route) navigates and returns a page handle: { evaluate, waitFor, screenshot, send }.
// flags: extra Chrome switches (e.g. '--disable-frame-rate-limit', '--disable-gpu-vsync' to measure frame cost
// with the frame cap off). deviceScaleFactor: the pixel ratio the page sees.
export async function launch({ width = 1280, height = 900, headed = false, verbose = false, flags = [], deviceScaleFactor = 1 } = {}) {
  const chromeBin = CHROME_PATHS.find((p) => existsSync(p));
  if (!chromeBin) throw new Error('Chrome/Edge not found (set CHROME_PATH)');
  const { server, port } = await startServer(0);
  const userDataDir = mkdtempSync(join(tmpdir(), 'dd-cdp-'));
  const dbgPort = 9322 + Math.floor(Math.random() * 600);
  const chrome = spawn(chromeBin, [
    `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${userDataDir}`,
    ...(headed ? [] : ['--headless=new']),
    `--window-size=${width},${height}`, '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--no-first-run',
    ...flags,
    'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
      wsUrl = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? null;
    } catch {}
    if (!wsUrl) await sleep(150);
  }
  const close = () => {
    chrome.kill();
    server.close();
    try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };
  if (!wsUrl) { close(); throw new Error('Timed out waiting for CDP'); }

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const logs = [];
  let msgId = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result ?? { error: m.error }); pending.delete(m.id); return; }
    let line = null;
    if (m.method === 'Runtime.consoleAPICalled') line = `[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
    if (m.method === 'Runtime.exceptionThrown') line = '[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (line) { logs.push(line); if (verbose) console.log(line.slice(0, 500)); }
  });
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r?.result?.value;
  };
  const page = {
    send, evaluate,
    // Polls a JS expression until it is truthy; returns its value, or null on timeout.
    async waitFor(expression, timeoutMs = 60000) {
      for (const t0 = Date.now(); Date.now() - t0 < timeoutMs;) {
        const v = await evaluate(expression);
        if (v) return v;
        await sleep(250);
      }
      return null;
    },
    async screenshot(full = false) {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full });
      return Buffer.from(shot.data, 'base64');
    },
  };
  return {
    logs, close,
    async open(route) {
      await send('Page.navigate', { url: `http://127.0.0.1:${port}${route}` });
      return page;
    },
    closeSocket: () => ws.close(),
  };
}
