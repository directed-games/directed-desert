// Checks and measurements for the fidelity tiers (three/dune-quality.js, demo slider "Fidelity").
//   node tools/fidelity.mjs baseline   three frames of the 'super' look, saved as the reference
//   node tools/fidelity.mjs compare    'super' now against that reference (it must not have changed)
//   node tools/fidelity.mjs check      each tier is applied as the table says; exit code 1 on a failure
//   node tools/fidelity.mjs measure    frame time of each tier with the frame cap off
//   node tools/fidelity.mjs shots      one picture per tier and a side-by-side page
// Output goes to .cache/fidelity/ (gitignored).
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';
import { FIDELITY, fidelity } from '../three/dune-quality.js';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.cache', 'fidelity');
const DEMO = '/demo/index.html?lighting=directed';
// A still view for pictures: mid afternoon, the sun stopped, no HUD, no wind (blown sand differs frame to frame).
const VIEW = `${DEMO}&hour=15.5&day=0&hud=0&wind=0&view=215,6,520,120,-6,65`;
const kit = (o) => `&kit=${encodeURIComponent(JSON.stringify(o))}`;

async function ready(browser, route) {
  const page = await browser.open(route);
  if (!await page.waitFor('window.__DEMO_READY', 180000)) throw new Error(`demo not ready: ${route} | ${browser.logs.slice(-3).join(' | ')}`);
  return page;
}
const errors = (browser) => browser.logs.filter((l) => /^\[(error|exception)/.test(l));

// 8-bit RGB or RGBA, not interlaced: what Chrome's screenshots are. Returns RGBA.
export function decodePng(buf) {
  let p = 8, width = 0, height = 0, type = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), name = buf.toString('latin1', p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
    if (name === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); type = body[9]; if (body[8] !== 8 || (type !== 2 && type !== 6) || body[12]) throw new Error('unsupported PNG'); }
    else if (name === 'IDAT') idat.push(body);
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = width * bpp, raw = inflateSync(Buffer.concat(idat)), px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], row = y * stride, src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[row + x - bpp] : 0, b = y ? px[row - stride + x] : 0, c = x >= bpp && y ? px[row - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + x] = v;
    }
  }
  if (bpp === 4) return { width, height, data: px };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < px.length; i += 3, j += 4) { data[j] = px[i]; data[j + 1] = px[i + 1]; data[j + 2] = px[i + 2]; data[j + 3] = 255; }
  return { width, height, data };
}
// Mean absolute difference of the colour channels, 0..255.
function meanDiff(a, b) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let s = 0;
  for (let i = 0; i < a.data.length; i += 4) s += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
  return s / (a.width * a.height * 3);
}

async function frames(route, n = 3) {
  const browser = await launch({ width: 1600, height: 1000 });
  try {
    const page = await ready(browser, route);
    await sleep(3000);
    const shots = [];
    for (let i = 0; i < n; i++) { if (i) await sleep(2000); shots.push(await page.screenshot()); }
    const bad = errors(browser);
    if (bad.length) throw new Error(`page errors: ${bad.slice(0, 3).join(' | ')}`);
    return shots;
  } finally { browser.close(); }
}

async function baseline() {
  mkdirSync(OUT, { recursive: true });
  (await frames(VIEW)).forEach((png, i) => writeFileSync(join(OUT, `baseline-${i}.png`), png));
  console.log(`baseline saved: ${join(OUT, 'baseline-{0,1,2}.png')}`);
}

async function compare() {
  const base = [0, 1, 2].map((i) => join(OUT, `baseline-${i}.png`));
  if (!base.every(existsSync)) throw new Error('no baseline: run "node tools/fidelity.mjs baseline" on the code before the change');
  const old = base.map((f) => decodePng(readFileSync(f)));
  // FIDELITY_QUERY adds URL parameters to the frames compared (to see that a real change is caught).
  const now = (await frames(VIEW + (process.env.FIDELITY_QUERY || ''))).map((png, i) => { writeFileSync(join(OUT, `now-${i}.png`), png); return decodePng(png); });
  const noise = Math.max(meanDiff(old[0], old[1]), meanDiff(old[1], old[2]), meanDiff(old[0], old[2]));
  const diffs = now.map((n) => Math.min(...old.map((o) => meanDiff(n, o))));
  if (process.env.FIDELITY_QUERY) console.log(`now against itself: ${Math.max(meanDiff(now[0], now[1]), meanDiff(now[1], now[2])).toFixed(3)}`);
  const worst = Math.max(...diffs), limit = Math.max(noise * 1.5, 0.05);
  console.log(`baseline against itself: ${noise.toFixed(3)} | now against baseline: ${diffs.map((d) => d.toFixed(3)).join(', ')} | limit ${limit.toFixed(3)}`);
  console.log(worst <= limit ? "PASS: 'super' is the frame it was" : "FAIL: 'super' changed");
  return worst <= limit;
}

async function check() {
  let failed = 0;
  const ok = (cond, what, got) => { if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${cond ? '' : ` (got ${JSON.stringify(got)})`}`); };
  const upscale = `(() => { const u = window.__DEMO.lighting.rig.upscale; return { scale: u.scale, fsr: !!u.fsr }; })()`;
  // The lighting option on its own, through the demo's kit=<json> parameter.
  const browser = await launch({ width: 1280, height: 800 });
  try {
    for (const [q, scale, what] of [[kit({ renderScale: 0.5 }), 0.5, 'renderScale 0.5'], ['', 0.67, 'renderScale left out'], [kit({ renderScale: 7 }), 1, 'renderScale 7 (clamped to 1)'], [kit({ renderScale: 'x' }), 0.67, 'renderScale "x" (ignored)']]) {
      const page = await ready(browser, `${DEMO}&hour=15.5&day=0${q}`);
      const u = await page.evaluate(upscale);
      ok(u.scale === scale && u.fsr === scale < 1, `${what}: the kit draws at ${scale}${scale < 1 ? ' and upscales' : ', no upscaling'}`, u);
    }
    ok(errors(browser).length === 0, 'no page errors', errors(browser).slice(0, 3));
  } finally { browser.close(); }
  // Each tier from the URL, in the window the owner's report was measured in (2250 x 1311 at a pixel ratio of 1.6).
  // mode=fast: the quick bake, the state is the same.
  const state = `(() => { const d = window.__DEMO, s = d.state(), u = d.lighting.rig.upscale; return { fidelity: s.fidelity, canvas: s.canvas, mesh: s.mesh, shadows: s.shadows, light: s.light, scale: u.scale, fsr: !!u.fsr }; })()`;
  const big = await launch({ width: 2250, height: 1311, deviceScaleFactor: 1.6 });
  try {
    for (const tier of [...FIDELITY, 'ultra']) {
      const want = fidelity(tier), page = await ready(big, `${DEMO}&mode=fast&hour=15.5&day=0&fidelity=${tier}`), s = await page.evaluate(state);
      const px = s.canvas ? s.canvas[0] * s.canvas[1] : NaN;
      ok(s.fidelity === want.tier, `fidelity=${tier}: the demo is at '${want.tier}'`, s.fidelity);
      ok(s.scale === want.lighting.renderScale && s.fsr === want.lighting.renderScale < 1, `fidelity=${tier}: render scale ${want.lighting.renderScale}`, { scale: s.scale, fsr: s.fsr });
      ok(s.shadows === want.lighting.shadowQuality, `fidelity=${tier}: shadows '${want.lighting.shadowQuality}'`, s.shadows);
      ok(s.light?.settings?.aa === want.lighting.settings.aa, `fidelity=${tier}: anti-aliasing '${want.lighting.settings.aa}'`, s.light);
      ok(px <= want.pixels.budget * 1.01, `fidelity=${tier}: canvas inside ${want.pixels.budget} pixels`, s.canvas);
      ok(JSON.stringify(s.mesh) === JSON.stringify(want.terrain.coarse ? { grid: 256, levels: 12 } : { grid: 512, levels: 11 }), `fidelity=${tier}: mesh ${want.terrain.coarse ? 'half as fine' : 'as before'}`, s.mesh);
      // 'super' is the look before the tiers: the canvas the old cap of 1.5 gave in this window.
      if (want.tier === 'super') ok(s.canvas && Math.abs(s.canvas[0] - 3375) <= 1 && Math.abs(s.canvas[1] - 1967) <= 1, `fidelity=${tier}: the canvas is 3375 x 1967, as before`, s.canvas);
    }
    ok(errors(big).length === 0, 'no page errors', errors(big).slice(0, 3));
  } finally { big.close(); }
  // A resize after a tier is chosen keeps the canvas inside the tier's budget.
  const small = await launch({ width: 1280, height: 800 });
  try {
    const page = await ready(small, `${DEMO}&mode=fast&hour=15.5&day=0&fidelity=high`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 2250, height: 1311, deviceScaleFactor: 1.6, mobile: false });
    await sleep(1500);
    const c = await page.evaluate('window.__DEMO.state().canvas');
    ok(c[0] * c[1] <= fidelity('high').pixels.budget * 1.01 && c[0] > 2250, `resize at 'high': the canvas stays inside ${fidelity('high').pixels.budget} pixels`, c);
    ok(errors(small).length === 0, 'no page errors', errors(small).slice(0, 3));
  } finally { small.close(); }
  // Two choices in a row while the world is building: the last one wins, and there is one terrain.
  // Then back to 'super', and how long a change takes (the dunes are not baked again).
  const live = await launch({ width: 1280, height: 800 });
  try {
    const page = await ready(live, `${DEMO}&hour=15.5&day=0&fidelity=super`);
    await page.evaluate(`(() => { window.__DEMO.setFidelity('low'); window.__DEMO.setFidelity('mid'); })()`);
    await page.waitFor('window.__DEMO_READY', 120000);
    let s = await page.evaluate(state);
    const terrains = () => page.evaluate('window.__DEMO.state().terrains');
    ok(s.fidelity === 'mid' && s.scale === 0.59 && s.shadows === 'mid', `'low' then 'mid' at once: the demo is at 'mid'`, s);
    ok(JSON.stringify(s.mesh) === '{"grid":256,"levels":12}' && await terrains() === 1, `'low' then 'mid' at once: one terrain, half as fine`, [s.mesh, await terrains()]);
    const t0 = Date.now();
    await page.evaluate(`window.__DEMO.setFidelity('super').then(() => 1)`);
    await page.waitFor('window.__DEMO_READY', 120000);
    const took = Date.now() - t0;
    s = await page.evaluate(state);
    ok(s.fidelity === 'super' && s.scale === 0.67 && s.shadows === 'super' && JSON.stringify(s.mesh) === '{"grid":512,"levels":11}' && await terrains() === 1, `back to 'super': the full mesh, scale 0.67, super shadows`, s);
    ok(took < 10000, `a tier change does not bake the dunes again (took ${took} ms, a bake is 15 to 20 s)`, took);
    ok(errors(live).length === 0, 'no page errors', errors(live).slice(0, 3));
  } finally { live.close(); }
  console.log(failed ? `${failed} FAILED` : 'all passed');
  return failed === 0;
}

const SIZES = [{ width: 2250, height: 1311, deviceScaleFactor: 1.6 }, { width: 1512, height: 982, deviceScaleFactor: 2 }];
const settle = async (page, tier) => {
  await page.evaluate(`window.__DEMO.setFidelity('${tier}').then(() => 1)`);
  if (!await page.waitFor('window.__DEMO_READY', 120000)) throw new Error(`not ready at ${tier}`);
};

// Frame time of each tier with Chrome's frame cap off (the GPU timer is not usable on Apple GPUs).
async function measure() {
  mkdirSync(OUT, { recursive: true });
  const rows = [];
  for (const size of SIZES) {
    const browser = await launch({ ...size, flags: ['--disable-frame-rate-limit', '--disable-gpu-vsync'] });
    try {
      const page = await ready(browser, `${DEMO}&hour=15.5&day=0`);
      for (const tier of FIDELITY) {
        await settle(page, tier);
        await sleep(5000);
        const dts = await page.evaluate(`new Promise((res) => { const d = []; let last = 0; const t0 = performance.now(); const f = (t) => { if (last) d.push(t - last); last = t; if (performance.now() - t0 < 6000) requestAnimationFrame(f); else res(d); }; requestAnimationFrame(f); })`);
        dts.sort((a, b) => a - b);
        const canvas = await page.evaluate('window.__DEMO.state().canvas');
        const row = { window: `${size.width}x${size.height}@${size.deviceScaleFactor}`, tier, canvas, megapixels: +(canvas[0] * canvas[1] / 1e6).toFixed(2), medianMs: +dts[dts.length >> 1].toFixed(1), p95Ms: +dts[Math.floor(dts.length * 0.95)].toFixed(1) };
        rows.push(row);
        console.log(`${row.window.padEnd(14)} ${tier.padEnd(12)} ${String(canvas[0]).padStart(4)}x${String(canvas[1]).padEnd(4)} ${row.megapixels.toFixed(2).padStart(5)} MP  median ${row.medianMs.toFixed(1).padStart(5)} ms (${(1000 / row.medianMs).toFixed(0)} fps)  p95 ${row.p95Ms.toFixed(1)} ms`);
      }
      const bad = errors(browser);
      if (bad.length) console.log(`page errors: ${bad.slice(0, 3).join(' | ')}`);
    } finally { browser.close(); }
  }
  writeFileSync(join(OUT, 'measure.json'), JSON.stringify(rows, null, 1));
}

// One picture per tier at the still view, and a page that sets them side by side.
async function shots() {
  mkdirSync(OUT, { recursive: true });
  const size = SIZES[0], browser = await launch(size);
  const times = existsSync(join(OUT, 'measure.json')) ? JSON.parse(readFileSync(join(OUT, 'measure.json'), 'utf8')).filter((r) => r.window.startsWith(`${size.width}x`)) : [];
  const cells = [];
  try {
    const page = await ready(browser, VIEW);
    for (const tier of FIDELITY) {
      await settle(page, tier);
      await sleep(4000);
      writeFileSync(join(OUT, `${tier}.png`), await page.screenshot());
      const canvas = await page.evaluate('window.__DEMO.state().canvas'), t = times.find((r) => r.tier === tier);
      cells.push({ tier, note: `${fidelity(tier).label}: canvas ${canvas[0]} x ${canvas[1]}${t ? `, ${t.medianMs} ms a frame (${(1000 / t.medianMs).toFixed(0)} fps)` : ''}` });
      console.log(`saved ${tier}.png`);
    }
  } finally { browser.close(); }
  const W = size.width * size.deviceScaleFactor;
  writeFileSync(join(OUT, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Fidelity tiers, side by side</title>
<style>body{margin:16px;background:#111;color:#ddd;font:14px system-ui}.row{display:grid;grid-template-columns:repeat(${cells.length},1fr);gap:8px;margin-bottom:24px}img{width:100%;display:block}.crop{height:400px;background-repeat:no-repeat;background-size:${W}px auto;background-position:-${Math.round(W * 0.1)}px -${Math.round(size.height * size.deviceScaleFactor * 0.3)}px}p{margin:6px 0}</style>
<h3>The whole frame</h3><div class="row">${cells.map((c) => `<div><img src="${c.tier}.png"><p>${c.note}</p></div>`).join('')}</div>
<h3>The same piece of each at full size (skyline and shrubs)</h3><div class="row">${cells.map((c) => `<div><div class="crop" style="background-image:url(${c.tier}.png)"></div><p>${c.tier}</p></div>`).join('')}</div>
`);
  // The page as one picture, for a quick look without a browser.
  const sheet = await launch({ width: 2600, height: 1100 });
  try {
    const page = await sheet.open('/.cache/fidelity/index.html');
    await page.waitFor(`document.images.length === ${cells.length} && [...document.images].every((i) => i.complete && i.naturalWidth > 0)`, 60000);
    await sleep(1500);
    writeFileSync(join(OUT, 'sheet.png'), await page.screenshot(true));
  } finally { sheet.close(); }
  console.log(`side by side: ${join(OUT, 'index.html')} and sheet.png`);
}

const cmd = process.argv[2];
const run = { baseline, compare, check, measure, shots }[cmd];
if (!run) { console.error('usage: node tools/fidelity.mjs baseline | compare | check | measure | shots'); process.exit(2); }
const pass = await run();
process.exit(pass === false ? 1 : 0);
