// Runs test/index.html in Chromium/Chrome over CDP with WebGPU enabled and prints the test table.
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
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const chromeBin = CHROME_PATHS.find((p) => existsSync(p));
if (!chromeBin) {
  console.error('Could not find Chrome/Edge binary. Set CHROME_PATH.');
  process.exit(1);
}

const { server, port } = await startServer(0);
const userDataDir = mkdtempSync(join(tmpdir(), 'dd-chrome-'));
const dbgPort = 9222 + Math.floor(Math.random() * 500);

const chrome = spawn(chromeBin, [
  `--remote-debugging-port=${dbgPort}`,
  `--user-data-dir=${userDataDir}`,
  '--headless=new',
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--no-first-run',
  '--no-default-browser-check',
  `http://127.0.0.1:${port}/test/index.html`,
], { stdio: 'ignore' });

async function waitForWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${dbgPort}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for Chrome DevTools Protocol');
}

let exitCode = 1;
try {
  const wsUrl = await waitForWs();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let msgId = 0;
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++msgId;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === id) { ws.removeEventListener('message', onMsg); res(m.result); }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Runtime.enable');
  let results = null;
  for (let i = 0; i < 120; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__TEST_RESULTS', returnByValue: true });
    if (r?.result?.value) { results = r.result.value; break; }
    await new Promise((res) => setTimeout(res, 250));
  }
  if (!results) throw new Error('Timed out waiting for window.__TEST_RESULTS');

  console.log('\n| # | Test | Status | Measured | Threshold |');
  console.log('| --- | --- | --- | --- | --- |');
  for (const row of results) {
    console.log(`| ${row.id} | ${row.name} | ${row.status} | ${row.measured} | ${row.threshold} |`);
  }
  const anyFail = results.some((r) => r.status === 'FAIL');
  exitCode = anyFail ? 1 : 0;
  ws.close();
} finally {
  chrome.kill();
  server.close();
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
process.exit(exitCode);
