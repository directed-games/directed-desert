// Builds a local blind-test page from the match-shot renders and a folder of real reference photos:
// .cache/shots/blind.html shows them one at a time in shuffled order under neutral labels, asks
// "photo or render?", and reports the score at the end. This is the human check for realism.
// Usage: npm run blind -- --refs <dir>     (run `npm run shots` first)
// Reference photos are linked by path, never copied; the page works offline from disk. Opened through
// `npm run serve` (http://127.0.0.1:8788/.cache/shots/blind.html) each finished run is also saved to
// .cache/shots/blind-results.jsonl.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve, extname } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const refsDir = opt('--refs') || process.env.DD_REFS;
const outDir = join(root, '.cache', 'shots');
if (!refsDir || !existsSync(refsDir)) { console.error('Pass the folder of real photos with --refs <dir> (or DD_REFS).'); process.exit(1); }
if (!existsSync(outDir)) { console.error('No renders found. Run `npm run shots` first.'); process.exit(1); }

const isImg = (f) => ['.png', '.jpg', '.jpeg', '.webp'].includes(extname(f).toLowerCase());
const renders = readdirSync(outDir).filter((f) => isImg(f) && f !== 'topdown.png').map((f) => ({ src: f, real: false }));
const photos = readdirSync(resolve(refsDir)).filter(isImg).map((f) => ({ src: pathToFileURL(join(resolve(refsDir), f)).href, http: '/refs/' + encodeURIComponent(f), real: true }));
writeFileSync(join(outDir, 'blind-refs.txt'), resolve(refsDir)); // lets `npm run serve` serve the photos to the quiz
if (!renders.length || !photos.length) { console.error(`Need both renders (${renders.length}) and photos (${photos.length}).`); process.exit(1); }

writeFileSync(join(outDir, 'blind.html'), `<!doctype html><meta charset="utf-8"><title>Photo or render?</title>
<style>
  body{margin:0;background:#111;color:#ddd;font:15px system-ui;display:grid;grid-template-rows:auto 1fr auto;height:100vh}
  header,footer{padding:12px 18px;display:flex;gap:14px;align-items:center;justify-content:center}
  main{display:grid;place-items:center;overflow:hidden;padding:0 18px}
  img{max-width:100%;max-height:100%;object-fit:contain;border-radius:4px}
  button{font:inherit;padding:10px 26px;border-radius:6px;border:1px solid #555;background:#222;color:#eee;cursor:pointer}
  button:hover{background:#2f3b4a} table{border-collapse:collapse;margin:14px auto} td,th{padding:4px 12px;border-bottom:1px solid #333;text-align:left}
  .ok{color:#7c7}.no{color:#e77} #done{padding:20px;overflow:auto}
</style>
<header><span id="count"></span><span>Is this a real photograph or a computer render?</span></header>
<main><img id="pic" alt=""><div id="done" hidden></div></main>
<footer><button id="real">Photo (P)</button><button id="render">Render (R)</button></footer>
<script>
const items = ${JSON.stringify([...renders, ...photos])};
for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
let n = 0; const answers = [], served = location.protocol.startsWith('http');
const pic = document.getElementById('pic'), count = document.getElementById('count');
function show() {
  if (n >= items.length) return finish();
  pic.src = (served && items[n].http) || items[n].src; count.textContent = (n + 1) + ' / ' + items.length;
}
function answer(saidReal) { if (n >= items.length) return; answers.push(saidReal); n++; show(); }
function finish() {
  pic.hidden = true; document.querySelector('footer').hidden = true; count.textContent = 'Done';
  let right = 0, fooled = 0, renders = 0, rows = '';
  items.forEach((it, i) => {
    const ok = answers[i] === it.real; if (ok) right++;
    if (!it.real) { renders++; if (answers[i]) fooled++; }
    rows += '<tr><td>' + (i + 1) + '</td><td>' + (it.real ? 'photo' : 'render') + '</td><td>' + (answers[i] ? 'photo' : 'render') + '</td><td class="' + (ok ? 'ok">right' : 'no">wrong') + '</td></tr>';
  });
  const d = document.getElementById('done'); d.hidden = false;
  d.innerHTML = '<h2>' + right + ' of ' + items.length + ' correct</h2><p>Renders taken for photos: <b>' + fooled + ' of ' + renders +
    '</b>. Guessing would get about half right; a render "passes" when people call it a photo about as often as they call the real photos photos.</p>' +
    '<p id="saved">Result line to copy: <code>renders taken for photos ' + fooled + '/' + renders + ', overall ' + right + '/' + items.length + '</code></p>' +
    '<table><tr><th>#</th><th>was</th><th>you said</th><th></th></tr>' + rows + '</table>';
  // Opened through npm run serve, the run is also written to .cache/shots/blind-results.jsonl.
  if (served) fetch('/api/blind', { method: 'POST', body: JSON.stringify({ right, total: items.length, fooled, renders, answers: items.map((it, i) => ({ image: it.src.split('/').pop(), real: it.real, saidReal: answers[i] })) }) })
    .then(() => { document.getElementById('saved').append(' (saved)'); }).catch(() => {});
}
document.getElementById('real').onclick = () => answer(true);
document.getElementById('render').onclick = () => answer(false);
addEventListener('keydown', (e) => { if (e.key === 'p' || e.key === 'P') answer(true); if (e.key === 'r' || e.key === 'R') answer(false); });
show();
</script>
`);
console.log(`Blind test: ${join(outDir, 'blind.html')}  (${renders.length} renders, ${photos.length} photos)`);
