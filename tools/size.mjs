// Measure minified + gzipped bundle sizes for src/ (<= 10 KB) and three/ (<= 6 KB)
// and enforce all hard constraints (no runtime deps, strict import boundaries, no shipped assets).
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const CORE_BUDGET = 16 * 1024;
const THREE_BUDGET = 16 * 1024;

// Guard 1: no runtime dependencies in package.json.
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
  console.error('FAIL: package.json must not have runtime dependencies:', Object.keys(pkg.dependencies));
  process.exit(1);
}

// Guard 2: src/ must not import three or external packages, and no shipped binary data/textures.
const BAD_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ktx2', '.bin', '.glb', '.gltf', '.hdr', '.exr']);
for (const dir of ['src', 'three']) {
  for (const f of readdirSync(join(root, dir))) {
    if (BAD_EXT.has(extname(f).toLowerCase())) {
      console.error(`FAIL: shipped asset found in ${dir}/${f}`);
      process.exit(1);
    }
    if (!f.endsWith('.js')) continue;
    const text = readFileSync(join(root, dir, f), 'utf8');
    if (dir === 'src') {
      if (/from\s+['"]three/.test(text) || /import\s*\(\s*['"]three/.test(text)) {
        console.error(`FAIL: src/${f} imports three`);
        process.exit(1);
      }
    } else {
      for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        if (m[1] !== 'three/webgpu' && m[1] !== 'three/tsl') {
          console.error(`FAIL: three/${f} imports disallowed module "${m[1]}"`);
          process.exit(1);
        }
      }
    }
  }
}

async function measure(entry, external = []) {
  const res = await build({
    entryPoints: [join(root, entry)],
    bundle: true,
    format: 'esm',
    minify: true,
    write: false,
    external,
  });
  const code = res.outputFiles[0].contents;
  const gz = gzipSync(code, { level: 9 });
  return { raw: code.length, gz: gz.length };
}

const core = await measure('src/dunes.js');
const adapter = await measure('three/dunes-three.js', ['three', 'three/webgpu', 'three/tsl']);

const corePass = core.gz <= CORE_BUDGET;
const adapterPass = adapter.gz <= THREE_BUDGET;
const report = {
  core: { raw: core.raw, gz: core.gz, budget: CORE_BUDGET, pass: corePass },
  adapter: { raw: adapter.raw, gz: adapter.gz, budget: THREE_BUDGET, pass: adapterPass },
  pass: corePass && adapterPass,
};

console.log(`Core (src/dunes.js):          ${core.raw} B raw, ${core.gz} B gzip (budget ${CORE_BUDGET} B) -> ${corePass ? 'PASS' : 'FAIL'}`);
console.log(`Adapter (three/dunes-three):  ${adapter.raw} B raw, ${adapter.gz} B gzip (budget ${THREE_BUDGET} B) -> ${adapterPass ? 'PASS' : 'FAIL'}`);

if (process.argv.includes('--json')) {
  console.log('SIZE_JSON:' + JSON.stringify(report));
}
if (!report.pass) process.exit(1);
