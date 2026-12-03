// Fidelity tiers: one control that trades look for frame rate, in five steps. Data and three small functions,
// no imports. A tier has three parts, one for each place a host applies it:
//   pixels    how many pixels the canvas may have (a pixel ratio cap and a budget for the whole canvas)
//   terrain   whether the ground mesh is drawn half as fine
//   lighting  options for directed-desert/lighting/directed: shadow quality, render scale, kit settings
//
// 'super' is the full look and the default. Measured in the demo on an Apple M1 Max in Chrome (mains power, a
// 2250 x 1311 window at a pixel ratio of 1.6, frame cap off): low 2.9 ms a frame, mid 5.6, high 9.8, super 15.6,
// super-duper 27.6. Most of a frame is its pixels. Of the rest, measured on the same machine in macOS Low Power
// Mode (which makes every figure about 1.6 times larger) at a 2268 x 1473 canvas where the full look took
// 15.8 ms: no upscaling costs 6.8 ms more, a mesh half as fine saves 3.5 ms, 4x MSAA costs 2.9 ms, shadows
// 1.6 ms, and plants, rocks, wind, fog and haze nothing measurable, so no tier takes those away. Below render
// scale 1 the lighting kit draws the scene smaller and enlarges it with FSR 1.
// Cost follows the pixel count, so the lower tiers give the canvas a budget instead of a ratio: a larger window
// then gets a lower pixel ratio and not a slower frame.

export const FIDELITY = ['low', 'mid', 'high', 'super', 'super-duper'];

const TIERS = {
  low: { label: 'Low', ratio: 1.5, budget: 1500000, coarse: true, shadowQuality: 'low', renderScale: 0.5, aa: 'smaa' },
  mid: { label: 'Mid', ratio: 1.5, budget: 2500000, coarse: true, shadowQuality: 'mid', renderScale: 0.59, aa: '4-msaa' },
  high: { label: 'High', ratio: 1.5, budget: 3300000, coarse: false, shadowQuality: 'high', renderScale: 0.67, aa: '4-msaa' },
  super: { label: 'Super', ratio: 1.5, budget: Infinity, coarse: false, shadowQuality: 'super', renderScale: 0.67, aa: '4-msaa' },
  'super-duper': { label: 'Super Duper', ratio: 2, budget: Infinity, coarse: false, shadowQuality: 'super-duper', renderScale: 1, aa: '4-msaa' },
};

// A tier name from a name in any case ('Super Duper', 'super_duper', 'superduper') or an index 0..4 (clamped).
// Anything else is 'super'.
export function resolveFidelity(q) {
  const at = (n) => FIDELITY[Math.max(0, Math.min(FIDELITY.length - 1, Math.round(n)))];
  if (typeof q === 'number') return Number.isFinite(q) ? at(q) : 'super';
  if (typeof q !== 'string') return 'super';
  const k = q.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (k === 'superduper') return 'super-duper';
  if (Object.hasOwn(TIERS, k)) return k;
  return k !== '' && Number.isFinite(Number(k)) ? at(Number(k)) : 'super';
}

// The settings of a tier, as a fresh object.
export function fidelity(tier) {
  const name = resolveFidelity(tier), t = TIERS[name];
  return {
    tier: name, label: t.label,
    pixels: { ratio: t.ratio, budget: t.budget },
    terrain: { coarse: t.coarse },
    lighting: { shadowQuality: t.shadowQuality, renderScale: t.renderScale, settings: { aa: t.aa } },
  };
}

// The renderer pixel ratio for a canvas of width x height CSS pixels: the display's own, capped by the tier's
// ratio and by its pixel budget, and never below 0.5.
export function pixelRatioFor(tier, width, height, devicePixelRatio = 1) {
  const p = TIERS[resolveFidelity(tier)], area = width * height;
  return Math.max(0.5, Math.min(devicePixelRatio, p.ratio, area > 0 ? Math.sqrt(p.budget / area) : Infinity));
}

// The clipmap mesh for a tier. A coarse tier halves a grid of 256 or more and adds a level, which keeps the
// reach; a mesh that is already coarse is left as it is.
export function terrainFor(tier, { grid, levels }) {
  return TIERS[resolveFidelity(tier)].coarse && grid >= 256 ? { grid: grid / 2, levels: levels + 1 } : { grid, levels };
}
