// Compare two Float32Array heightfield dumps (e.g. Windows D3D12 vs macOS Metal) for Test 9.
// Usage: node tools/determinism.mjs <fileA.f32> <fileB.f32>
import { readFileSync } from 'node:fs';

const [aPath, bPath] = process.argv.slice(2);
if (!aPath || !bPath) {
  console.log('Usage: node tools/determinism.mjs <bake-win.f32> <bake-mac.f32>');
  process.exit(0);
}
const a = new Float32Array(readFileSync(aPath).buffer);
const b = new Float32Array(readFileSync(bPath).buffer);
if (a.length !== b.length) {
  console.error(`Length mismatch: ${a.length} vs ${b.length}`);
  process.exit(1);
}
let sq = 0, maxD = 0, bits = 0;
const ua = new Uint32Array(a.buffer), ub = new Uint32Array(b.buffer);
for (let i = 0; i < a.length; i++) {
  if (ua[i] !== ub[i]) bits++;
  const d = Math.abs(a[i] - b[i]);
  sq += d * d;
  if (d > maxD) maxD = d;
}
console.log(`Cells: ${a.length}, bitDiffs: ${bits}, RMS: ${Math.sqrt(sq / a.length).toFixed(6)} m, maxDiff: ${maxD.toFixed(6)} m`);
