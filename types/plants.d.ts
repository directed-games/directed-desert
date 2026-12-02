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
  /** Darkness of the ground shadow, 0..1 (default 0.5). */
  shadow?: number;
  /** How much grass: 0 none, 1 the default scatter, 2 dense (default 1). */
  amount?: number;
  /** Tufts cast real shadows through the scene shadow map (default true); the decal then keeps only the contact shadow. */
  castShadow?: boolean;
}

export interface DuneGrass {
  /** Group holding the tuft variants and their ground-shadow decals. */
  mesh: THREE.Group;
  /** Instances drawn this frame, after culling and levels of detail (not the number placed). */
  readonly count: number;
  /** Unit vector toward the sun: sets the direction and length of the ground shadows. */
  setSun(direction: THREE.Vector3): void;
  /** Call once per frame; re-scatters only when the camera has moved one spacing. */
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
