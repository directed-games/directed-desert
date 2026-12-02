// A steady shadow filter for the lighting kits.
//
// three's PCFShadowMap filter (r182 on) takes five taps on a disc and turns the disc by a different angle at
// every screen pixel (interleaved gradient noise). Nothing in this project averages such a pattern (4x MSAA,
// no temporal filter), so the edge of every shadow is a dither fixed to the screen, and a thin shadow (a
// twig's) is all edge: a row of dots that boils whenever the shadow moves under the pattern, which with a
// running day or a walking camera is always.
//
// This is the same softness without the noise: a tent n texels wide (5: about the kit's radius of 2.5; 3: a
// plain light's radius of 1), taken exactly with (n + 1)^2 / 4 bilinear comparison taps. The weights and
// offsets are the usual ones for hardware 2 x 2 comparison (MJP, "A Sampling of Shadow Techniques", after
// The Witness).
import { Fn, vec2, float, floor, texture, reference, renderGroup } from 'three/tsl';

const tent = (n) => Fn(({ depthTexture, shadowCoord, shadow, depthLayer }) => {
  const tap = (uv) => { let d = texture(depthTexture, uv); if (depthTexture.isArrayTexture) d = d.depth(depthLayer); return d.compare(shadowCoord.z); };
  const size = reference('mapSize', 'vec2', shadow).setGroup(renderGroup);
  const uv = shadowCoord.xy.mul(size), base = floor(uv.add(0.5)).toVar(), f = uv.add(0.5).sub(base).toVar(), o = base.sub(0.5);
  const w = n === 5 ? [f.mul(-3.0).add(4.0), vec2(7.0), f.mul(3.0).add(1.0)] : [f.mul(-2.0).add(3.0), f.mul(2.0).add(1.0)];
  const p = n === 5
    ? [f.mul(-2.0).add(3.0).div(w[0]).sub(2.0), f.add(3.0).div(7.0), f.div(w[2]).add(2.0)]
    : [f.negate().add(2.0).div(w[0]).sub(1.0), f.div(w[1]).add(1.0)];
  let sum = float(0.0);
  for (let j = 0; j < w.length; j++) for (let i = 0; i < w.length; i++) {
    sum = sum.add(tap(o.add(vec2(p[i].x, p[j].y)).div(size)).mul(w[i].x.mul(w[j].y)));
  }
  return sum.div(n === 5 ? 144.0 : 16.0);
});

const filters = {};

/**
 * Gives `light`'s shadow the steady filter (`texels`: 5 or 3 wide), also in the copies CSMShadowNode makes of
 * the shadow for its cascades (LightShadow.copy leaves `filterNode` behind). Call it before the first render.
 */
export function steadyShadow(light, texels = 5) {
  const shadow = light && light.shadow;
  if (!shadow) return;
  const n = texels === 3 ? 3 : 5;
  shadow.filterNode = filters[n] || (filters[n] = tent(n));
  const clone = shadow.clone.bind(shadow);
  shadow.clone = () => { const c = clone(); c.filterNode = shadow.filterNode; return c; };
}
