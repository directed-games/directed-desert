// Wind for a dune terrain: sand blown off the crests (spindrift) and sand streaming along the ground
// (saltation), and the dust a walker's steps kick up. Optional add-on to dunes-three.js.
//
// Wherever the surface turns over a brink and falls away downwind, the sand that was hopping up the windward
// slope is thrown into the air and streams off as a thin plume: dense and low where it leaves the crest, thinner
// and deeper as it is carried out over the slip face. Each brink point carries one such plume, drawn as a small
// volume: the pixel works out how much sand its line of sight passes through, so a row of them is a veil from
// above, a ragged fringe on the skyline from below, and a cloud streaming off the crest seen along it. Threads
// and dashes travel through it at the wind's speed, gusts cross the whole field, and the sun lights it with a
// forward-scattering phase: faint with the sun behind the viewer, glowing when the sun is behind the crest.
// (Dashes travelling along a stream of sand, lit with a forward phase, are after the falling-sand streams in
// mrdoob's Codevember 2026, day 19, MIT; the plume itself is a different construction.)
//
// Brinks are found on the CPU from the terrain's own heights, per cached tile, along lines that run with the
// wind: the same place always has the same plume. Nothing is computed on the GPU but the drawing.
import * as THREE from 'three/webgpu';
import {
  Fn, If, select, vec2, vec3, vec4, float, attribute, uniform, varying, positionLocal, positionWorld, positionView,
  cameraPosition, cameraWorldMatrix, normalize, cross, dot, length, max, min, mix, clamp, smoothstep, floor, fract, sin,
  exp, pow, sqrt, mod, abs, sign, dFdx, dFdy, uv,
} from 'three/tsl';

function hash(a, b) {
  let h = (Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// terrain: the object returned by createDuneTerrain (heightAt, shadowNode, slopeNode, material, colors, windDir).
// options:
//   strength   0 calm, 0.5 a fresh breeze (the tall crests smoke as gusts pass, the small dunes hardly at all),
//              1 strong wind (every crest), 1.5 a gale (default 0.5; setStrength at run time)
//   direction  degrees, the way the wind blows toward, as the terrain's windDir (default: the terrain's)
//   radius     metres within which every brink, small dunes included, is drawn (default 380)
//   farRadius  metres to which the tall crests keep their plumes (default 2400)
//   speed      metres per second the sand and the gusts travel at strength 1 (default 9)
//   density    multiplies how thick the plumes are (default 1)
//   ground     multiplies the sand streaming along the ground (default 1; setGround at run time). 0 when made
//              leaves the terrain's material alone; otherwise its colour node is wrapped until dispose
//   max        plumes drawn at most (default 14000)
export function createDuneWind({ terrain, options = {} }) {
  const o = { strength: 0.5, direction: terrain.windDir ?? 0, radius: 380, farRadius: 2400, speed: 9, density: 1, ground: 1, max: 14000, ...options };
  const wd = o.direction * Math.PI / 180, wx = Math.cos(wd), wz = Math.sin(wd);
  // Two sets of tiles, laid in a frame turned to the wind (u downwind, c across): every brink near the eye, and
  // only the tall ones far away. gap: metres between scan lines; step: metres between heights along a line.
  const LEVELS = [
    { size: 48, gap: 1.2, step: 0.75, minDrop: 0.45, keep: 420 },
    { size: 384, gap: 9.6, step: 3, minDrop: 5, keep: 220 },
  ];
  const STRIDE = 7, SLIP = 0.3, LAUNCH = 0.22; // floats per brink; a brink is where the downwind slope passes -SLIP; the steepest a plume leaves
  const hAt = (u, c) => terrain.heightAt(u * wx - c * wz, u * wz + c * wx);

  function buildTile(L, tu, tc) {
    const out = [], d = L.step, n = Math.round(L.size / d), k0 = Math.round(tc * L.size / L.gap), k1 = Math.round((tc + 1) * L.size / L.gap);
    let minY = Infinity, maxY = -Infinity;
    for (let k = k0; k < k1; k++) {
      const c = (k + 0.5 + (hash(k, 7) - 0.5) * 0.6) * L.gap;
      let u = tu * L.size, hCur = hAt(u, c), hPrev = hAt(u - d, c);
      if (hCur === null || hPrev === null) continue;
      let sPrev = (hCur - hPrev) / d;
      for (let i = 0; i < n; i++, u += d) {
        const hNext = hAt(u + d, c);
        if (hNext === null) break;
        const s = (hNext - hCur) / d;
        if (s < -SLIP && sPrev >= -SLIP) {
          // Walk back up to the top of the crest. A baked crest is rounded over several metres, so the surface
          // may already be falling gently here; the plume leaves where it starts to roll over (-0.15). Meeting
          // a steep fall before the top means this was only a wobble part-way down a slip face.
          let ua = u, ha = hCur, top = NaN, ub = u;
          for (let j = 0; j < 36; j++) {
            const hb = hAt(ua - d, c);
            if (hb === null) break;
            const sl = (ha - hb) / d;
            if (sl < -SLIP * 1.3) break;
            if (sl >= 0) { top = ua; break; }
            if (sl < -0.15) ub = ua - d;
            ua -= d; ha = hb;
          }
          if (top === top) {
            let drop = hCur - hNext, hh = hNext, uu = u + d;
            for (let j = 0; j < 90; j++) { const hn = hAt(uu + d, c); if (hn === null || (hn - hh) / d > -0.18) break; drop += hh - hn; hh = hn; uu += d; }
            if (drop >= L.minDrop) {
              // The slope the sand comes up, taken over a stretch that grows with the dune (the top itself is round and level).
              const back = Math.max(2 * d, Math.min(16, drop * 0.4)), hUp = hAt(top - back, c), rise = hUp === null ? 0 : Math.max(0, (hAt(top, c) - hUp) / back);
              const x = ub * wx - c * wz, z = ub * wz + c * wx, y = terrain.heightAt(x, z);
              // Which way the brink runs: along the contour of the slip face just below it.
              const e = L.gap * 0.5, ha = hAt(u + d, c + e), hb = hAt(u + d, c - e), lean = ha === null || hb === null ? 0 : (ha - hb) / (2 * e) / -s;
              if (y !== null && Math.abs(lean) < 1.5) { out.push(x, y, z, drop, lean, k, Math.min(LAUNCH, rise * 0.45)); if (y < minY) minY = y; if (y > maxY) maxY = y; }
            }
          }
        }
        sPrev = s; hCur = hNext;
      }
    }
    const uc = (tu + 0.5) * L.size, cc = (tc + 0.5) * L.size;
    return {
      data: new Float32Array(out),
      sphere: new THREE.Sphere(new THREE.Vector3(uc * wx - cc * wz, out.length ? (minY + maxY) / 2 : 0, uc * wz + cc * wx), L.size * 0.72 + (out.length ? (maxY - minY) / 2 : 0) + 30),
    };
  }

  // One box a plume.
  const geo = new THREE.InstancedBufferGeometry().copy(new THREE.BoxGeometry(1, 1, 1));
  const A = new THREE.InstancedBufferAttribute(new Float32Array(o.max * 4), 4), B = new THREE.InstancedBufferAttribute(new Float32Array(o.max * 4), 4);
  geo.setAttribute('wa', A); geo.setAttribute('wb', B); geo.instanceCount = 0;

  const uStrength = uniform(o.strength), uDensity = uniform(o.density), uSun = uniform(new THREE.Vector3(0.4, 0.8, 0.4).normalize()), uSunCol = uniform(new THREE.Color(3, 3, 3));
  const W = vec3(wx, 0, wz), P = vec3(-wz, 0, wx);
  // Value noise that repeats every 256 cells, so what scrolls through it can be wrapped and stay exact for hours.
  const h2 = (p) => fract(sin(dot(mod(p.add(16384.0), 256.0), vec2(127.1, 311.7))).mul(43758.5453));
  const vn = (p) => { const i = floor(p), f = fract(p), s = f.mul(f).mul(f.mul(-2.0).add(3.0)); return mix(mix(h2(i), h2(i.add(vec2(1, 0))), s.x), mix(h2(i.add(vec2(0, 1))), h2(i.add(vec2(1, 1))), s.x), s.y); };
  // How far the wind has carried things, kept on the CPU and wrapped where every pattern repeats: metres for the
  // threads, cells for the two sizes of gust. (Time x speed in the shader would jump when the strength changes.)
  const uPh = uniform(new THREE.Vector3()), WRAP = 36864;
  // Gusts: patches of stronger wind some tens of metres across, carried downwind at the wind's speed (ua, ca:
  // metres downwind and across). About 0.3 in a lull, 0.7 most of the time, up to 1.8.
  const gustAt = (ua, ca) => { const g = vn(vec2(ua.div(120.0).sub(uPh.y), ca.div(70.0))).mul(0.65).add(vn(vec2(ua.div(31.0).sub(uPh.z), ca.div(23.0).add(40.0))).mul(0.35)); return g.mul(g).mul(1.5).add(0.3); };
  // CPU mirror of gustAt(ua, ca) so plants and the lighting kit pulse in lockstep with the spindrift gust fronts.
  const h2Cpu = (x, y) => { const mx = (((x + 16384) % 256) + 256) % 256, my = (((y + 16384) % 256) + 256) % 256, s = Math.sin(mx * 127.1 + my * 311.7) * 43758.5453; return s - Math.floor(s); };
  const vnCpu = (x, y) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), a = h2Cpu(ix, iy), b = h2Cpu(ix + 1, iy), c = h2Cpu(ix, iy + 1), d = h2Cpu(ix + 1, iy + 1); return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy; };
  function gustAtWorld(x, z) {
    if (o.strength <= 0.02) return 0;
    const ua = x * wx + z * wz, ca = z * wx - x * wz, ph = uPh.value;
    const g = vnCpu(ua / 120 - ph.y, ca / 70) * 0.65 + vnCpu(ua / 31 - ph.z, ca / 23 + 40) * 0.35;
    return g * g * 1.5 + 0.3;
  }

  // Each plume is drawn as the box that holds it, and every pixel of the box works out how much blown sand its
  // line of sight passes through. So a plume is right from any side: a faint veil from above, a low fringe along
  // the crest from the ground, a wedge of smoke seen along the crest. What was tried first, and why it failed:
  //   - a strip along each plume, turned to the eye about its length: from the ground a crest was a row of
  //     eyelashes, then of little flags, because a flat sheet seen edge-on has no height to draw;
  //   - one rectangle facing the eye through the plume's middle: the dune cut it wherever the rectangle dipped
  //     under the sand, so each plume ended at a hard edge and a crest was a row of plates. The near faces of
  //     a box are where a line of sight enters the plume, so the depth test there is the right one.
  //
  // The plume in its own frame (x downwind from the brink, y along the crest, z up): its middle leaves along the
  // windward slope and sinks (RISE x its length lower at its end); it is a layer whose thickness (one sigma)
  // starts at that of the hopping sand on the slope, SIG0 + SIG1 x length, and grows by S1 of the distance; the
  // sand in a column thins toward the end, so the layer gets fainter as it gets thicker. Its root is not square
  // to the wind but lies along the brink (`lean`, the brink's run downwind per metre along the crest), so that
  // on a crest that crosses the wind at a slant neighbouring plumes make one veil and not a flight of steps.
  const RISE = 0.14, S1 = 0.08, SIG0 = 0.08, SIG1 = 0.014, STEPS = 5, DENS = 0.6;
  const ZLO = -(RISE + 2.3 * (S1 + SIG1)), ZHI = LAUNCH - RISE + 2.3 * (S1 + SIG1), ZPAD = 2.3 * SIG0; // the box's floor and roof: x length, + metres
  // Sand in the air, lit by the sun: with the sun behind the eye about as bright as the sunlit slope behind it
  // and a little paler (at 40% white a crest wore a chalk line), several times brighter looking toward the sun
  // through it (Henyey-Greenstein, g = 0.7), and in a dune's shadow (shade) lit as the shaded sand is.
  const HG = 0.7, sandLit = (ray, shade) => {
    const hg = float((1 - HG * HG) / (4 * Math.PI)).div(pow(float(1 + HG * HG).sub(dot(ray, uSun).mul(2 * HG)), 1.5));
    return mix(vec3(terrain.colors.sand), vec3(1.0), 0.15).mul(uSunCol.mul(hg.mul(1.2).add(0.15).mul(shade).mul(smoothstep(-0.02, 0.06, uSun.y))).add(uSunCol.mul(vec3(0.08, 0.084, 0.092))));
  };
  const vRel = varying(vec3(), 'vWindRel'), vPar = varying(vec4(), 'vWindPar'), vAux = varying(vec3(), 'vWindAux');
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  mat.positionNode = Fn(() => {
    const I = attribute('wa', 'vec4'), J = attribute('wb', 'vec4'), far = J.w, lean = J.x, wide = J.y;
    const gust = gustAt(dot(I.xz, W.xz), dot(I.xz, P.xz));
    // How much sand a brink gives: tall crests stand in faster air and are fed by a longer slope.
    const tall = sqrt(clamp(I.w.div(15.0), 0.0, 1.0)), power = clamp(uStrength.mul(gust).mul(tall.mul(0.55).add(0.45)).sub(0.3).div(0.35), 0.0, 1.0);
    const dist = length(I.xz.sub(cameraPosition.xz));
    const near = float(1.0).sub(smoothstep(o.radius * 0.72, o.radius, dist)), fade = mix(near, float(1.0).sub(near).mul(float(1.0).sub(smoothstep(o.farRadius * 0.75, o.farRadius, dist))), far);
    const len = pow(I.w, 0.55).mul(1.5).mul(uStrength.add(0.45)).mul(power.mul(0.4).add(0.6));
    const zlo = len.mul(ZLO).sub(ZPAD), zhi = len.mul(ZHI).add(ZPAD);
    // The eye in the plume's frame: when the camera walks inside (or within 0.4 m of) a plume box, reflecting
    // positionLocal.y reverses triangle winding so FrontSide culling automatically draws the box's back faces
    // instead of its near-clipped front faces, letting the sand veil stream right past the eye.
    const rel = cameraPosition.sub(I.xyz), ey = dot(rel.xz, P.xz), ex = dot(rel.xz, W.xz).sub(lean.mul(ey));
    const out = vec3(max(max(ex.negate(), ex.sub(len)), 0.0), max(abs(ey).sub(wide), 0.0), max(max(zlo.sub(rel.y), rel.y.sub(zhi)), 0.0));
    const outD = length(out), inside = outD.lessThan(0.4);
    // Where a crest runs nearly with the wind, the wind does not blow over it: no plume.
    const live = power.mul(fade).mul(tall.mul(0.7).add(0.3)).mul(float(1.0).sub(smoothstep(0.9, 1.5, abs(lean)))).mul(mix(float(0.85), float(1.0), smoothstep(0.0, 1.5, outD)));
    vRel.assign(rel);
    vPar.assign(vec4(len, wide, J.z, live));
    const core = I.xyz.add(W.mul(len.mul(0.3))).add(vec3(0, 0.3, 0));
    vAux.assign(vec3(terrain.shadowNode ? terrain.shadowNode(core) : 1.0, lean, wide.div(1.2)));
    const ly = select(inside, positionLocal.y.negate(), positionLocal.y);
    const y = ly.mul(-2.0).mul(wide), x = positionLocal.x.add(0.5).mul(len).add(lean.mul(y));
    return I.xyz.add(W.mul(x).add(P.mul(y)).add(vec3(0, 1, 0).mul(mix(zlo, zhi, positionLocal.z.add(0.5)))).mul(smoothstep(0.0, 0.02, live)));
  })();

  mat.colorNode = Fn(() => {
    const len = vPar.x, wide = vPar.y, slope = vPar.z, live = vPar.w, lean = vAux.y, k = vAux.z; // k: 1 near the eye; coarser plumes carry coarser threads
    const ray = normalize(positionWorld.sub(cameraPosition)), rw = dot(ray.xz, W.xz), ey = dot(vRel.xz, P.xz);
    // The line of sight in the plume's frame (x counted from the brink), cut to the box.
    const e = vec3(dot(vRel.xz, W.xz).sub(lean.mul(ey)), ey, vRel.y), r = vec3(rw.sub(lean.mul(dot(ray.xz, P.xz))), dot(ray.xz, P.xz), ray.y);
    const inv = (v) => float(1.0).div(select(abs(v).lessThan(1e-5), float(1e-5), v));
    const ix = inv(r.x), iy = inv(r.y), iz = inv(r.z);
    const xa = e.x.negate().mul(ix), xb = len.sub(e.x).mul(ix), ya = wide.negate().sub(e.y).mul(iy), yb = wide.sub(e.y).mul(iy);
    const za = len.mul(ZLO).sub(ZPAD).sub(e.z).mul(iz), zb = len.mul(ZHI).add(ZPAD).sub(e.z).mul(iz);
    const t0 = max(max(min(xa, xb), min(ya, yb)), max(min(za, zb), 0.2)), t1 = min(min(max(xa, xb), max(ya, yb)), max(za, zb));
    const dt = max(t1.sub(t0), 0.0).div(STEPS), sum = float(0).toVar(), at = float(0).toVar(), s0 = float(SIG0).div(len).add(SIG1);
    If(t1.greaterThan(t0), () => {
      // Along each of a few stretches the height above the layer's middle, counted in its thicknesses, runs
      // nearly straight, and the bell curve of the layer then has an exact sum (the difference of two S-curves:
      // a logistic stands in for the error function). Sampling the layer at points instead would miss it
      // wherever the line of sight goes steeply through.
      const q = [], S = [], us = [];
      for (let i = 0; i <= STEPS; i++) {
        const t = t0.add(dt.mul(i)), u = e.x.add(r.x.mul(t)).div(len);
        const qi = clamp(e.z.add(r.z.mul(t)).div(len).sub(u.mul(slope.sub(u.mul(RISE)))).div(u.mul(S1).add(s0)), -20.0, 20.0);
        q.push(qi); S.push(float(1.0).div(exp(qi.mul(-1.702)).add(1.0))); us.push(u);
      }
      for (let i = 0; i < STEPS; i++) {
        const u = clamp(us[i].add(us[i + 1]).mul(0.5), 0.0, 1.0), v = e.y.add(r.y.mul(t0.add(dt.mul(i + 0.5)))).div(wide);
        const dq = q[i + 1].sub(q[i]), sm = S[i].add(S[i + 1]).mul(0.5);
        const bell = select(abs(dq).lessThan(0.05), sm.mul(float(1.0).sub(sm)).mul(1.702), S[i + 1].sub(S[i]).div(dq));
        const along = smoothstep(0.0, 0.14, u).mul(float(1.0).sub(u)).mul(sqrt(float(1.0).sub(u))), across = max(float(1.0).sub(v.mul(v)), 0.0);
        const w = bell.mul(along).mul(across).mul(across).mul(s0.div(u.mul(S1).add(s0)));
        sum.addAssign(w); at.addAssign(w.mul(i + 0.5));
      }
    });
    // Threads broken into dashes that run downwind, over slower, broader pulses; read where the line of sight
    // meets most of the sand, and evened out where it crosses many threads. They are laid in the world, not in
    // the plume, so neighbouring plumes carry one pattern (each with its own, a crest was a row of blobs).
    const ts = t0.add(dt.mul(at.div(sum.max(1e-6)))), xs = dot(cameraPosition.xz, W.xz).add(rw.mul(ts)), ys = dot(cameraPosition.xz, P.xz).add(r.y.mul(ts));
    const n1 = vn(vec2(xs.sub(uPh.x).div(k.mul(0.9)), ys.div(k.mul(0.2))));
    const n2 = vn(vec2(xs.sub(uPh.x.mul(0.6)).div(k.mul(3.6)).add(90.0), ys.div(k.mul(0.75))));
    const crossed = abs(r.y).mul(dt).mul(STEPS).div(k.mul(0.4));
    const threads = mix(float(0.62), mix(0.3, 1.0, smoothstep(0.3, 0.72, n1)).mul(n2.add(0.45)), float(1.0).div(crossed.mul(0.5).add(1.0)));
    const tau = sum.mul(dt).mul(2.5066 * DENS).mul(threads).mul(live).mul(uDensity);
    return vec4(sandLit(ray, vAux.x), float(1.0).sub(exp(tau.negate())));
  })();
  // Saltation. In a strong wind the sand on the move is a layer a hand's breadth deep, streaming over every
  // surface the wind reaches and gathered into long winding streamers that run downwind, come and go with the
  // gusts, and stop in the lee of every crest. It is drawn on the terrain itself: this wraps the terrain
  // material's colour node (dispose puts the old one back), so the layer is lit and shadowed as the sand is.
  // How much of the surface it hides follows how far the line of sight runs through the layer: faint underfoot,
  // a pale flowing haze at a grazing view. Each size of streamer fades before a pixel is too large to hold it;
  // far away only the gusts are left, crossing the windward slopes as paler patches.
  const uGround = uniform(o.ground), tm = o.ground > 0 ? terrain.material : null, base = tm ? tm.colorNode : null;
  if (base) {
    tm.colorNode = Fn(() => {
      const c = vec3(base).toVar();
      // Taken before any branch, and from the position relative to the eye (exact near the eye, where the world
      // position is not): the facet the pixel lies on, and the pixel's footprint along and across the wind.
      const dx = dFdx(positionView), dy = dFdy(positionView), nv = normalize(cross(dx, dy));
      const n0 = cameraWorldMatrix.mul(vec4(nv, 0.0)).xyz, nw = n0.mul(sign(n0.y));
      const ax = cameraWorldMatrix.mul(vec4(dx, 0.0)).xz, ay = cameraWorldMatrix.mul(vec4(dy, 0.0)).xz;
      const fU = abs(dot(ax, W.xz)).add(abs(dot(ay, W.xz))), fC = abs(dot(ax, P.xz)).add(abs(dot(ay, P.xz)));
      const dist = length(positionView), cosV = abs(dot(nv, positionView)).div(dist);
      If(uStrength.mul(uGround).greaterThan(0.44).and(dist.lessThan(700.0)), () => {
        // How steeply the surface falls away downwind: from the terrain's own filtered slopes where it gives them
        // (the facet under the pixel turns in steps at a brink, and the layer then ended in a staircase there).
        const u = dot(positionWorld.xz, W.xz), cc = dot(positionWorld.xz, P.xz), lean = terrain.slopeNode ? dot(terrain.slopeNode(positionWorld.xz), W.xz).negate() : dot(nw.xz, W.xz);
        // Sand moves only above a threshold wind, so at a breeze it streams in the strongest gusts alone. Less
        // where the surface falls away downwind and none in the lee, more on slopes that face the wind. (The fade
        // starts before the surface is level, so that it is spread over the rounded top of a crest: begun at the
        // brink itself, the layer ended there at an edge as straight as the mesh.)
        const pw = clamp(uStrength.mul(gustAt(u, cc)).sub(0.8).div(0.6), 0.0, 1.0).mul(uGround)
          .mul(float(1.0).sub(smoothstep(-0.1, 0.2, lean))).mul(clamp(lean.negate(), 0.0, 0.5).mul(1.2).add(1.0))
          .mul(float(1.0).sub(smoothstep(350.0, 700.0, dist)));
        If(pw.greaterThan(0.003), () => {
          // Wind shadow behind upwind dunes (Kroy ~14 deg separation bubble, tan(14) = 0.25): calm flat ground in the
          // lee of a tall ridge before spending the streamer noise taps.
          let pwUse = pw;
          if (terrain.sampleHeightNode) {
            const h0 = positionWorld.y;
            let sh = float(0.0);
            for (const dUp of [18.0, 52.0, 120.0]) {
              sh = max(sh, terrain.sampleHeightNode(positionWorld.xz.sub(W.xz.mul(dUp))).sub(h0).div(dUp));
            }
            pwUse = pw.mul(float(1.0).sub(smoothstep(0.14, 0.26, sh)));
          }
          If(pwUse.greaterThan(0.003), () => {
            const wF = float(1.0).sub(smoothstep(0.1, 0.3, fC)).mul(float(1.0).sub(smoothstep(1.0, 3.0, fU)));
            const wB = float(1.0).sub(smoothstep(0.25, 0.8, fC)).mul(float(1.0).sub(smoothstep(4.0, 10.0, fU)));
            // Streamers: lines that run with the wind about 0.6 m apart, pushed sideways by two sheets of stretched
            // noise sliding downwind at different speeds, so they wind, crowd and part, and never stay as they were;
            // a third, broader sheet makes them wide and strong in some places and thin and faint in others.
            // (Lines of equal value of the noise itself were tried first: they close into rings, like a map's contours.)
            const cm = cc.add(vn(vec2(u.sub(uPh.x.mul(0.5)).div(9.0), cc.div(5.0))).sub(0.5).mul(1.6));
            const a1 = vn(vec2(u.sub(uPh.x).div(4.0), cm.div(0.9))), a2 = vn(vec2(u.sub(uPh.x.mul(1.25)).div(5.0).add(31.0), cm.div(0.4).add(7.0)));
            const broad = smoothstep(0.3, 0.8, vn(vec2(u.sub(uPh.x.mul(0.75)).div(13.5).add(60.0), cm.div(1.3))));
            const off = abs(fract(cm.div(0.6).add(a1.mul(2.2)).add(a2.mul(0.9))).sub(0.5)).mul(2.0);
            const line = float(1.0).sub(smoothstep(0.0, broad.mul(0.5).add(0.4), off));
            const fil = line.mul(smoothstep(0.25, 0.7, a2)).mul(broad.mul(0.75).add(0.25));
            const S = mix(float(0.16), fil.mul(0.8), wF).add(mix(float(0.26), broad.mul(0.65), wB)).add(0.14);
            const hide = float(1.0).sub(exp(pwUse.mul(S).mul(-0.5).div(max(cosV, 0.22)))).mul(0.85);
            c.assign(mix(c, mix(vec3(terrain.colors.sand), vec3(1.0), 0.18), hide));
          });
        });
      });
      return c;
    })();
    tm.needsUpdate = true;
  }

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'dune-wind'; mesh.frustumCulled = false; mesh.renderOrder = 3; mesh.castShadow = false; mesh.receiveShadow = false;

  // Dust at the walker's feet: each step kicks up a little sand, and what is fine enough is carried off downwind
  // as a low puff that spreads and is gone in a second or two. Soft discs turned to the eye, a ring of PUFFS of
  // them, each remembering where and when it was kicked up; step() lays one every stride. In still air the sand
  // falls straight back, so there are none. (After the 64 puffs of day 19's rolling ball, MIT, mrdoob.)
  const PUFFS = 48, STRIDE_M = 0.72, pg = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1));
  const PA = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 4).fill(-1e4), 4);
  pg.setAttribute('pa', PA); pg.instanceCount = PUFFS;
  const uNow = uniform(0), t00 = performance.now(), vPuff = varying(vec3(), 'vWindPuff');
  const pm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  pm.positionNode = Fn(() => {
    const I = attribute('pa', 'vec4'), age = uNow.sub(I.w), rnd = fract(I.w.mul(7.31)), k = clamp(age.div(rnd.mul(0.6).add(1.3)), 0.0, 1.0);
    const blow = clamp(uStrength, 0.0, 1.5), r = blow.mul(0.35).add(0.2).mul(sqrt(k)).add(0.1);
    // Kicked from rest, then taken by the wind near the ground (a quarter of its speed higher up) and lifted a little.
    const c = I.xyz.add(W.mul(blow.mul(o.speed * 0.25).mul(age).mul(age).div(age.add(0.3)))).add(vec3(0, 1, 0).mul(r.mul(0.75).add(age.mul(0.12)).add(0.03)));
    const eye = normalize(cameraPosition.sub(c)), right = normalize(cross(vec3(0, 1, 0), eye)), up = cross(eye, right);
    vPuff.assign(vec3(smoothstep(0.0, 0.1, k).mul(pow(float(1.0).sub(k), 1.5)).mul(smoothstep(0.1, 0.7, uStrength)).mul(rnd.mul(0.4).add(0.6)).mul(0.3), terrain.shadowNode ? terrain.shadowNode(c) : 1.0, rnd));
    return c.add(right.mul(positionLocal.x.mul(r).mul(2.8)).add(up.mul(positionLocal.y.mul(r).mul(1.5))).mul(float(1.0).sub(smoothstep(0.98, 1.0, k))));
  })();
  pm.colorNode = Fn(() => {
    // Faint toward its lower edge: a disc that dips into the sand is cut there along a straight line.
    const f = float(1.0).sub(smoothstep(0.15, 1.0, length(uv().sub(0.5)).mul(2.0))).mul(smoothstep(0.0, 0.45, uv().y));
    return vec4(sandLit(normalize(positionWorld.sub(cameraPosition)), vPuff.y), f.mul(f).mul(vPuff.x).mul(vn(uv().mul(4.0).add(vPuff.z.mul(50.0))).mul(0.6).add(0.7)));
  })();
  const puffs = new THREE.Mesh(pg, pm);
  puffs.name = 'dune-wind-dust'; puffs.frustumCulled = false; puffs.renderOrder = 3; puffs.castShadow = false; puffs.receiveShadow = false;
  mesh.add(puffs);
  let sx = NaN, sz = NaN, walked = 0, puff = 0;

  const cache = LEVELS.map(() => new Map());
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), dir = new THREE.Vector3(), lastDir = new THREE.Vector3(), ball = new THREE.Sphere();
  let lastX = NaN, lastZ = NaN, pending = false, dirty = true, drawn = 0, clock = 0;

  function update(camera) {
    uNow.value = (performance.now() - t00) / 1000;
    mesh.visible = o.strength > 0.02;
    if (!mesh.visible) { drawn = 0; dirty = true; return; }
    const now = performance.now(), travel = Math.min(0.1, clock ? (now - clock) / 1000 : 0) * o.speed * (0.4 + 0.6 * o.strength), ph = uPh.value;
    clock = now;
    ph.x = (ph.x + travel) % WRAP; ph.y = (ph.y + travel * 0.6 / 120) % 256; ph.z = (ph.z + travel * 0.8 / 31) % 256;
    camera.getWorldDirection(dir);
    const cx = camera.position.x, cz = camera.position.z, moved = Math.hypot(cx - lastX, cz - lastZ);
    if (!dirty && !pending && moved < 1 && dir.dot(lastDir) > 0.998) return;
    const cold = Number.isNaN(lastX) || moved > 200;
    lastX = cx; lastZ = cz; lastDir.copy(dir); dirty = false; pending = false;
    frustum.setFromProjectionMatrix(pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const cu = cx * wx + cz * wz, cc = cz * wx - cx * wz, a = A.array, b = B.array;
    let n = 0, built = 0;
    for (let li = 0; li < LEVELS.length; li++) {
      const L = LEVELS[li], tiles = cache[li], r0 = li ? o.radius * 0.72 : 0, r1 = li ? o.farRadius : o.radius;
      const u0 = Math.floor((cu - r1) / L.size), u1 = Math.floor((cu + r1) / L.size), c0 = Math.floor((cc - r1) / L.size), c1 = Math.floor((cc + r1) / L.size);
      for (let tc = c0; tc <= c1; tc++) for (let tu = u0; tu <= u1; tu++) {
        const td = Math.hypot((tu + 0.5) * L.size - cu, (tc + 0.5) * L.size - cc);
        if (td - L.size * 0.75 > r1 || td + L.size * 0.75 < r0) continue;
        const key = tu + ',' + tc;
        let tile = tiles.get(key);
        if (!tile) {
          if (!cold && built >= (li ? 1 : 3)) { pending = true; continue; }
          tile = buildTile(L, tu, tc); built++;
          tiles.set(key, tile);
          if (tiles.size > L.keep) tiles.delete(tiles.keys().next().value);
        }
        const d = tile.data;
        if (!d.length) continue;
        if (td > L.size) { ball.copy(tile.sphere); if (!frustum.intersectsSphere(ball)) continue; }
        for (let k = 0; k < d.length && n < o.max; k += STRIDE) {
          const x = d[k], z = d[k + 2], drop = d[k + 3], dist = Math.hypot(x - cx, z - cz);
          if (dist > r1 || dist < r0) continue;
          // Nothing leaves this brink at this strength even in the strongest gust.
          if (o.strength * 1.8 * (0.45 + 0.55 * Math.sqrt(Math.min(1, drop / 15))) < 0.3) continue;
          // Fewer, wider plumes where they are far or large.
          const stride = li ? 1 : Math.max(dist < 90 ? 1 : dist < 200 ? 2 : 4, drop < 4 ? 1 : drop < 12 ? 2 : 4);
          if (stride > 1 && ((d[k + 5] % stride) + stride) % stride !== 0) continue;
          const q = n * 4;
          a[q] = x; a[q + 1] = d[k + 1]; a[q + 2] = z; a[q + 3] = drop;
          b[q] = d[k + 4]; b[q + 1] = L.gap * stride; b[q + 2] = d[k + 6]; b[q + 3] = li;
          n++;
        }
      }
    }
    drawn = geo.instanceCount = n;
    if (n > 0) {
      A.clearUpdateRanges(); A.addUpdateRange(0, n * 4); A.needsUpdate = true;
      B.clearUpdateRanges(); B.addUpdateRange(0, n * 4); B.needsUpdate = true;
    }
  }

  return {
    mesh, update,
    /** Plumes drawn this frame. */
    get count() { return drawn; },
    /** Current gust factor (~0.3 lull, ~0.7 typical, up to 1.8 gust; 0 when calm) at world (x, z), matching the GPU gust field. */
    gustAt: gustAtWorld,
    /** Unit vector toward the sun (or moon) and its colour times its strength, as the lighting kit gives them. */
    setSun(direction, color) { uSun.value.copy(direction).normalize(); if (color) uSunCol.value.copy(color); },
    /** 0 calm, 0.5 a fresh breeze, 1 strong wind, 1.5 a gale. */
    setStrength(v) { o.strength = Math.max(0, v); uStrength.value = o.strength; dirty = true; },
    get strength() { return o.strength; },
    setDensity(v) { uDensity.value = v; },
    /** Multiplies the sand streaming along the ground (0 none). */
    setGround(v) { uGround.value = v; },
    /** Where the walker's feet are, every frame: lays a puff of dust each stride (on loose sand, when there is wind). */
    step(x, y, z) {
      const d = Math.hypot(x - sx, z - sz);
      sx = x; sz = z;
      if (!(d < 3)) { walked = 0; return; }
      if ((walked += d) < STRIDE_M) return;
      walked = 0;
      if (o.strength < 0.1 || (terrain.sandDepthAt && terrain.sandDepthAt(x, z) < 0.03)) return;
      PA.array.set([x + (hash(puff, 3) - 0.5) * 0.2, y, z + (hash(puff, 5) - 0.5) * 0.2, uNow.value], (puff++ % PUFFS) * 4);
      PA.needsUpdate = true;
    },
    /** Call after the terrain's heights change (updateField, a morph). */
    refresh() { for (const m of cache) m.clear(); lastX = NaN; dirty = true; },
    dispose() { geo.dispose(); mat.dispose(); pg.dispose(); pm.dispose(); if (base) { tm.colorNode = base; tm.needsUpdate = true; } },
  };
}
