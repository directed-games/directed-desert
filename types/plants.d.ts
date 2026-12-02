import type * as THREE from 'three/webgpu';
import type { DuneTerrain } from './three.d.ts';

export interface DuneGrassOptions {
  /** Scatter radius around the camera in metres (default 170). */
  radius?: number;
  /** Metres between candidate spots (default 5). */
  spacing?: number;
  /** Share of spots inside a patch that grow a tuft, 0..1 (default 0.55). */
  density?: number;
  /** Size of the patches tufts gather in, metres (default 90). */
  patchSize?: number;
  /** Roughly the share of the ground that is patch, 0..1 (default 0.42). */
  cover?: number;
  /** Steepest slope a tuft grows on, degrees (default 14). Slip faces never get one. */
  maxSlope?: number;
  seed?: number;
  /** Blades per tuft (default 260). */
  blades?: number;
  baseColor?: number;
  tipColor?: number;
  /** Colour of cured (dead, straw) blades; clumps vary from green to fully cured (default 0xbfa772). */
  dryColor?: THREE.ColorRepresentation;
  /** Sway strength (default 1, 0 holds the grass still). */
  wind?: number;
  /** How much grass: 0 none, 1 the default scatter, 2 dense (default 1). */
  amount?: number;
  /** Share of spots round the edge of a bare pan that grow a tuft, against density (default 0.5). */
  fringe?: number;
  /** A low bank of sand at the foot of the bigger clumps (default true). */
  mounds?: boolean;
  /** Scale of those banks, 0..1.2 (default 1). Also setSandSkirts. */
  sandSkirts?: number;
  /** Tufts cast shadows through the scene shadow map (default true). */
  castShadow?: boolean;
}

export interface DuneGrass {
  /** Group holding the clump kinds at each level of detail, and their sand banks. */
  mesh: THREE.Group;
  /** Instances drawn this frame, after culling and levels of detail (not the number placed). */
  readonly count: number;
  /** Does nothing: no part of the grass follows the sun. Kept so a host can call it on every add-on alike. */
  setSun(direction: THREE.Vector3): void;
  /** Call once per frame; the scatter is redone only when the camera has moved or turned enough. */
  update(camera: THREE.Camera): void;
  /** Forces a re-scatter on the next update (after the terrain's heights change). */
  refresh(): void;
  setAmount(amount: number): void;
  setWind(strength: number): void;
  setShadowQuality(opts?: { enabled?: boolean; maxDist?: number }): void;
  setSandSkirts(scale: number): void;
  dispose(): void;
}

export function createDuneGrass(params: { terrain: DuneTerrain; options?: DuneGrassOptions }): DuneGrass;
