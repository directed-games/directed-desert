// Captures a PNG screenshot of a demo page (default: the preset gallery) into .cache/gallery.
// Usage: node tools/capture-gallery.mjs [outDir] [route] [file.png] [--headed] [--verbose]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from './cdp.mjs';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const outDir = args[0] || join(process.cwd(), '.cache', 'gallery');
const route = args[1] || '/demo/gallery.html';
const outName = args[2] || 'gallery.png';
const isGallery = route.includes('gallery');
mkdirSync(outDir, { recursive: true });

const browser = await launch({ headed: process.argv.includes('--headed'), verbose: process.argv.includes('--verbose') });
try {
  const page = await browser.open(route);
  const done = await page.waitFor(isGallery ? 'window.__GALLERY_DONE' : 'window.__DEMO_READY', 90000);
  if (!done) {
    console.error(browser.logs.slice(-10).join('\n'));
    throw new Error('Timed out waiting for page ready');
  }
  console.log('Ready:', JSON.stringify(done));
  writeFileSync(join(outDir, outName), await page.screenshot(isGallery));
  console.log('Saved:', join(outDir, outName));
  browser.closeSocket();
} finally {
  browser.close();
}
