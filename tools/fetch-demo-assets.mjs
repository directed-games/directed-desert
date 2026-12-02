// Downloads the demo's optional sand detail textures: CC0 photo scans from Poly Haven (polyhaven.com).
// They are NOT part of the library and are never shipped: src/ and three/ stay asset-free, and the demo runs
// without them. Files go to demo/assets/ (gitignored). Each file is checked against the MD5 Poly Haven
// publishes for it. Usage: npm run assets
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'demo', 'assets');
const UA = { 'User-Agent': 'directed-desert-demo-assets' };
// id on polyhaven.com, the maps wanted (API names), and what the demo uses it for.
export const ASSETS = [
  { id: 'aerial_sand', maps: ['Diffuse', 'nor_gl'], use: 'trampled sand with footprints and tracks, 15 m tile' },
  { id: 'dense_sand', maps: ['Diffuse', 'nor_gl'], use: 'close-up grain and mottle, 1.8 m tile' },
  { id: 'mud_cracked_dry_03', maps: ['Diffuse', 'nor_gl', 'Displacement'], use: 'bare floor base: cracked clay plates, 1.5 m tile' },
  { id: 'sandstone_cracks', maps: ['Diffuse', 'nor_gl'], use: 'bare floor: smooth hardpan patches, 2 m tile' },
  { id: 'dry_ground_rocks', maps: ['Diffuse', 'nor_gl'], use: 'bare floor: stony patches, 4 m tile' },
  { id: 'rock_boulder_cracked', maps: ['Diffuse'], use: 'surface of the scattered rocks' },
  { id: 'bark_willow_02', maps: ['Diffuse', 'nor_gl'], use: 'grey furrowed bark: shrubs and the twined tree' },
  { id: 'bark_willow', maps: ['Diffuse', 'nor_gl'], use: 'dark bark: the dead trees' },
];
const RES = '2k';

mkdirSync(outDir, { recursive: true });
let failed = 0;
for (const a of ASSETS) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${a.id}`, { headers: UA })).json();
  for (const map of a.maps) {
    const f = files?.[map]?.[RES]?.jpg;
    if (!f) { console.error(`FAIL ${a.id} ${map}: not offered at ${RES}`); failed++; continue; }
    const out = join(outDir, `${a.id}_${map}.jpg`);
    const md5 = (buf) => createHash('md5').update(buf).digest('hex');
    if (existsSync(out) && md5(readFileSync(out)) === f.md5) { console.log(`ok   ${a.id}_${map}.jpg (already present)`); continue; }
    const buf = Buffer.from(await (await fetch(f.url, { headers: UA })).arrayBuffer());
    if (md5(buf) !== f.md5) { console.error(`FAIL ${a.id} ${map}: checksum mismatch`); failed++; continue; }
    writeFileSync(out, buf);
    console.log(`got  ${a.id}_${map}.jpg (${(buf.length / 1e6).toFixed(1)} MB)`);
  }
}
if (failed) process.exit(1);
