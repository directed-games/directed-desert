// Renders the fixed shot list in tools/shots.json through the walkable demo and writes a contact sheet
// (.cache/shots/index.html) with each render beside the reference photo it imitates.
// Usage: npm run shots -- [--refs <dir>] [--only <name>] [--headed]
//   --refs / DD_REFS: folder holding the reference photos. They are linked by path, never copied.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, sleep } from './cdp.mjs';

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const refsDir = opt('--refs') || process.env.DD_REFS || null;
const only = opt('--only');
const outDir = join(root, '.cache', 'shots');
mkdirSync(outDir, { recursive: true });

const { width, height, settleFrames, shots: allShots } = JSON.parse(readFileSync(join(root, 'tools', 'shots.json'), 'utf8'));
const shots = only ? allShots.filter((s) => s.name === only) : allShots;
if (!shots.length) { console.error(`No shot named "${only}"`); process.exit(1); }

// Top-down hillshade of the four presets: the yardstick for dune shape. Runs inside the demo page.
const TOPDOWN = `(async () => {
  const m = await import('/src/dunes.js');
  const N = 512, names = ['transverse', 'barchan', 'linear', 'star'];
  const c = document.createElement('canvas'); c.width = N * 4; c.height = N;
  const ctx = c.getContext('2d');
  const el = 22 * Math.PI / 180, az = 200 * Math.PI / 180;
  const lx = Math.cos(el) * Math.cos(az), ly = Math.sin(el), lz = Math.cos(el) * Math.sin(az);
  for (let p = 0; p < 4; p++) {
    const f = await m.bakeDunes({ preset: names[p], N, seed: 3 });
    const h = f.height, img = ctx.createImageData(N, N), d = img.data, fin = Number.isFinite(f.options.sandDepth);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const xm = (i - 1) & (N - 1), xp = (i + 1) & (N - 1), ym = (j - 1) & (N - 1), yp = (j + 1) & (N - 1), k = j * N + i;
      const gx = (h[j * N + xp] - h[j * N + xm]) * 0.5, gz = (h[yp * N + i] - h[ym * N + i]) * 0.5;
      const v = Math.min(1, Math.max(0, (-gx * lx + ly - gz * lz) / Math.hypot(gx, 1, gz)) / ly * 0.55);
      const bare = fin && h[k] - f.bedrock[k] <= 1e-3;
      d[k * 4] = (bare ? 120 : 240) * v; d[k * 4 + 1] = (bare ? 110 : 190) * v; d[k * 4 + 2] = (bare ? 100 : 130) * v; d[k * 4 + 3] = 255;
    }
    ctx.putImageData(img, p * N, 0);
  }
  return c.toDataURL('image/png');
})()`;

const browser = await launch({ width, height, headed: argv.includes('--headed') });
const failed = [];
try {
  for (const shot of shots) {
    const q = new URLSearchParams({ hud: '0', ...shot.params }).toString();
    const page = await browser.open(`/demo/index.html?${q}`);
    await sleep(300);
    const ready = await page.waitFor('window.__DEMO_READY', 90000);
    const state = ready ? await page.evaluate('JSON.stringify(window.__DEMO.state())') : null;
    if (!ready) { failed.push(shot.name); console.error(`FAIL ${shot.name}: page never became ready\n${browser.logs.slice(-5).join('\n')}`); continue; }
    // Let temporal effects (TRAA, exposure) settle before the capture.
    await page.evaluate(`new Promise((res) => { let n = ${settleFrames}; const f = () => (--n > 0 ? requestAnimationFrame(f) : res(1)); f(); })`);
    writeFileSync(join(outDir, `${shot.name}.png`), await page.screenshot());
    const st = JSON.parse(state);
    console.log(`shot ${shot.name}: lighting=${st.lighting}`);
    // A shot rendered under the fallback kit is not comparable with the others: count it as failed.
    if (st.fallback) { failed.push(shot.name); console.error(`FAIL ${shot.name}: lighting kit "${shot.params.lighting}" unavailable, rendered with ${st.lighting}`); }
  }
  if (!only) {
    const page = await browser.open('/demo/index.html?lighting=basic&hud=0');
    await sleep(300);
    await page.waitFor('window.__DEMO_READY', 90000);
    const url = await page.evaluate(TOPDOWN);
    if (url) { writeFileSync(join(outDir, 'topdown.png'), Buffer.from(url.split(',')[1], 'base64')); console.log('topdown.png: transverse | barchan | linear | star'); }
    else { failed.push('topdown'); console.error('FAIL topdown'); }
  }
  browser.closeSocket();
} finally {
  browser.close();
}

// Contact sheet: render beside reference. A missing folder or photo shows the render alone.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rows = allShots.map((s) => {
  const refPath = refsDir && s.ref ? join(resolve(refsDir), s.ref) : null;
  const ref = refPath && existsSync(refPath)
    ? `<img src="${esc(pathToFileURL(refPath).href)}" alt="reference">`
    : `<div class="none">no reference${s.ref ? ` (${esc(s.ref)} not found${refsDir ? '' : '; pass --refs &lt;dir&gt;'})` : ''}</div>`;
  return `<section><h2>${esc(s.name)} <small>${esc(s.note || '')}</small></h2><div class="pair"><figure><img src="${esc(s.name)}.png" alt="render"><figcaption>render · ${esc(new URLSearchParams(s.params).toString())}</figcaption></figure><figure>${ref}<figcaption>reference</figcaption></figure></div></section>`;
}).join('\n');
writeFileSync(join(outDir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>directed-desert match-shots</title>
<style>body{margin:20px;background:#141414;color:#ddd;font:14px system-ui}h2{font-size:15px;margin:22px 0 8px}small{color:#888;font-weight:400}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:10px}figure{margin:0}img{width:100%;display:block;border-radius:4px}
figcaption{color:#888;font-size:11px;margin-top:4px;word-break:break-all}.none{aspect-ratio:16/9;display:grid;place-items:center;border:1px dashed #444;border-radius:4px;color:#777}</style>
<h1>Match-shots</h1>
${rows}
<section><h2>Dune shape, top-down <small>transverse · barchan · linear · star (512 m tiles, seed 3)</small></h2><img src="topdown.png" alt="top-down hillshade"></section>
`);
console.log('Contact sheet:', join(outDir, 'index.html'));
if (failed.length) { console.error('Failed:', failed.join(', ')); process.exit(1); }
