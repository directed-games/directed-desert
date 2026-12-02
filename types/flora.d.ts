import type * as THREE from 'three';
import type { DuneTerrain } from './three';

export interface DuneFloraOptions {
  /** How many: 0 none, 1 the default scatter; each further whole unit lays the scatter again (default 1). */
  amount?: number;
  /** Scatter radius around the camera, metres. */
  radius?: number;
  /** Lattice spacing, metres. */
  spacing?: number;
  /** Share of lattice cells holding a plant inside a stand. */
  density?: number;
  /** Share of the ground that carries stands. */
  cover?: number;
  /** Size of a stand, metres. */
  patchSize?: number;
  /** Only where the sand over the floor is thinner than this, metres. */
  maxSand?: number;
  /** Bushes: a hummock of sand under each shrub (default true). */
  mounds?: boolean;
  /** Scale of wind-blown sand skirts around bushes/trees, 0..1.2 (default 1). */
  sandSkirts?: number;
  /**
   * Branches thinner than a pixel are drawn wider with matching partial coverage (alpha to coverage), so far
   * plants do not shimmer when the camera moves. 'auto' (default): on in a multisampled pass into a render
   * target (the directed lighting kit), off when drawing straight to the canvas. true: on wherever there is
   * multisampling. false: off.
   */
  thinBranches?: boolean | 'auto';
  /** Trees: distance in metres from which a soft ground shadow stands in for the shadow map (default 280; 0 off). Match it to your shadow distance. */
  farShadowFrom?: number;
  /** Bushes only: steepest ground they grow on, degrees. */
  maxSlope?: number;
  seed?: number;
  /** Instance cap per plant shape. */
  max?: number;
  /** Multiplied onto every plant's own bark colour (default white). */
  barkTint?: THREE.ColorRepresentation;
  /** Multiplied onto every plant's own foliage colour (default white). */
  leafTint?: THREE.ColorRepresentation;
  /** Optional bark scans; a plant shape picks one by index (0 grey furrowed, 1 dark in the built-in shapes). The library ships none. */
  barkMaps?: { albedo: THREE.Texture; normal?: THREE.Texture }[] | null;
  /** Brightness of scanned bark (default 1.5). */
  barkGain?: number;
  /** Strength of the bark relief map (default 1.2 bushes, 1.4 trees). */
  barkRelief?: number;
  /** Sway of thin wood, 0 for none (default 1 for bushes, 0.4 for trees). */
  wind?: number;
}

export interface DuneFlora {
  mesh: THREE.Group;
  update(camera: THREE.Camera): void;
  /** Instances drawn this frame, after culling and levels of detail (not the number placed). */
  readonly count: number;
  setAmount(amount: number): void;
  /** Unit vector toward the sun or moon; aims the trees' far ground shadows. */
  setSun(dir: THREE.Vector3): void;
  setWind(strength: number): void;
  setColors(colors: { bark?: THREE.ColorRepresentation; leaf?: THREE.ColorRepresentation }): void;
  setShadowQuality(opts?: { enabled?: boolean; maxDist?: number; lod0Leaves?: boolean; farShadowFrom?: number | null }): void;
  setSandSkirts(scale: number): void;
  refresh(): void;
  dispose(): void;
}

/** Twiggy desert shrubs in stands on thin sand and the floor between the dunes. */
export function createDuneBushes(args: { terrain: DuneTerrain; options?: DuneFloraOptions }): DuneFlora;
/** Trees standing far apart on the bare floor: dead, leafless ones and a tamarisk whose two trunks twine round each other. */
export function createDuneTrees(args: { terrain: DuneTerrain; options?: DuneFloraOptions }): DuneFlora;
