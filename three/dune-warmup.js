// Shader warm-up for the scatter add-ons (grass, rocks, bushes, trees, wind, footprints), exported as
// directed-desert/warmup.
//
// three compiles a mesh's shaders the first time the mesh is drawn, once for each pass that draws it (the scene,
// and every shadow cascade). The add-ons hide whatever has nothing to show (visible = count > 0), so a level of
// detail nobody has stood near yet, or a kind of rock that has not come into view, is first drawn in the middle
// of a walk, and that frame waits for the compile. Measured on an Apple M1 Max in Chrome: six stalls of 50 to
// 983 ms in 45 seconds of sprinting, five of them in the frames in which new shader modules and pipelines were
// made, with the script idle.
//
// warmRender(roots, render) draws one frame with everything under `roots` shown (every mesh visible, never
// culled, at least one instance of each) and then puts every flag back. Call it in place of your own render
// call for the first few frames, behind a loading screen: an instance that was never placed draws nothing, but
// one left over from an earlier place would show.
export function warmRender(roots, render) {
  const undo = [];
  const set = (o, k, v) => { if (o[k] !== v) { const was = o[k]; undo.push(() => { o[k] = was; }); o[k] = v; } };
  for (const root of roots) {
    if (root) root.traverse((o) => {
      set(o, 'visible', true);
      if (o.isMesh) set(o, 'frustumCulled', false);
      if (o.isInstancedMesh && o.count === 0) set(o, 'count', 1);
      const g = o.geometry;
      if (g && g.isInstancedBufferGeometry && g.instanceCount === 0) set(g, 'instanceCount', 1);
    });
  }
  try { render(); } finally { for (let i = undo.length; i--;) undo[i](); }
}
