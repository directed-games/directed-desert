import type * as THREE from 'three';
import type { DuneTerrain } from './three';

export interface DuneRocksOptions {
  /** How many rocks: 0 none, 1 the default scatter, 2 a boulder field (default 1). */
  amount?: number;
  /** Scatter radius around the camera, metres (default 140). */
  radius?: number;
  /** Lattice spacing, metres (default 1.6). */
  spacing?: number;
  /** Share of lattice cells holding a rock inside a rock field (default 0.5). */
  density?: number;
  /** Share of the bare floor that carries rock fields (default 0.45). */
  cover?: number;
  /** Rocks only where the sand is thinner than this, metres (default 0.12). */
  maxSand?: number;
  /** Bank wind-blown sand against stones bigger than a fist (default true). */
  mounds?: boolean;
  /** How far sand colour rides up a stone's foot, 0..1 (default 1). */
  sandFoot?: number;
  /** Scale of wind-blown sand skirts banked around stones, 0..1.2 (default 1). */
  sandSkirts?: number;
  /** Share of lattice cells along the foot of the dunes that hold a stone, outside the rock fields (default 0.5). */
  foot?: number;
  seed?: number;
  /** Instance cap per rock shape (default 6000). */
  max?: number;
  color?: THREE.ColorRepresentation;
  /** Optional rock scan for the surface (repeat-wrapped). The library ships none. */
  albedo?: THREE.Texture | null;
}

export interface DuneRocks {
  mesh: THREE.Group;
  update(camera: THREE.Camera): void;
  /** Instances drawn this frame, after culling and levels of detail (not the number placed). */
  readonly count: number;
  setColor(color: THREE.ColorRepresentation): void;
  setAmount(amount: number): void;
  setShadowQuality(opts?: { enabled?: boolean; maxDist?: number; minSize?: number }): void;
  setSandSkirts(scale: number): void;
  refresh(): void;
  dispose(): void;
}

export function createDuneRocks(args: { terrain: DuneTerrain; options?: DuneRocksOptions }): DuneRocks;
