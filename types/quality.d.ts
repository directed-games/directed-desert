import type { ShadowQuality } from './lighting';

/** The fidelity tiers, from the fastest to the finest. `super` is the full look and the default. */
export type Fidelity = 'low' | 'mid' | 'high' | 'super' | 'super-duper';
export const FIDELITY: readonly Fidelity[];

export interface FidelitySettings {
  tier: Fidelity;
  /** A name for a menu: 'Low', 'Mid', 'High', 'Super', 'Super Duper'. */
  label: string;
  /** The canvas: `ratio` caps the renderer's pixel ratio, `budget` caps the pixels of the whole canvas (Infinity: no cap). Apply both with `pixelRatioFor`. */
  pixels: { ratio: number; budget: number };
  /** Whether the ground mesh is drawn half as fine. Apply with `terrainFor`. */
  terrain: { coarse: boolean };
  /**
   * Options for `createLighting` of `directed-desert/lighting/directed`, to spread into its `options`:
   * the shadow quality, the render scale (below 1 the kit upscales the frame with FSR 1) and the kit's
   * anti-aliasing setting.
   */
  lighting: { shadowQuality: ShadowQuality; renderScale: number; settings: { aa: string } };
}

/** A tier from a name in any case ('Super Duper', 'super_duper', 'superduper') or an index 0 to 4 (clamped). Anything else is 'super'. */
export function resolveFidelity(q?: string | number | null): Fidelity;

/** The settings of a tier, as a fresh object. An unknown tier gives 'super'. */
export function fidelity(tier?: Fidelity | string | number | null): FidelitySettings;

/**
 * The renderer pixel ratio for a canvas of `width` x `height` CSS pixels: the display's own, capped by the
 * tier's ratio and by its pixel budget, never below 0.5. Call it again when the canvas is resized.
 */
export function pixelRatioFor(tier: Fidelity | string | number | null | undefined, width: number, height: number, devicePixelRatio?: number): number;

/**
 * The clipmap mesh for a tier, from the one you would use at full fidelity. A coarse tier halves a grid of 256
 * or more and adds a level (the same reach); a mesh that is already coarse comes back unchanged.
 */
export function terrainFor(tier: Fidelity | string | number | null | undefined, mesh: { grid: number; levels: number }): { grid: number; levels: number };
