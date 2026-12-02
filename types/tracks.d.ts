import type * as THREE from 'three/webgpu';
import type { DuneTerrain } from './three.d.ts';

export interface FootprintOptions {
  /** Prints kept before the oldest is reused (default 400). */
  max?: number;
  length?: number;
  width?: number;
  /** Metres between prints (default 0.72). */
  stride?: number;
  /** Metres each foot sits off the centre line (default 0.11). */
  gait?: number;
  /** 0..1 (default 0.5). */
  darkness?: number;
  /** Seconds a walked print lasts before it fades (default 3; 0 keeps them). Trails laid with trail() never fade. */
  life?: number;
  /** No prints where the sand is thinner than this, metres (default 0.03). */
  minSand?: number;
}

export interface Footprints {
  mesh: THREE.InstancedMesh;
  /** One print at (x, z) pointing along heading (radians, 0 = +Z). */
  stamp(x: number, z: number, heading: number): void;
  /** Call with the walker's position each frame. */
  walk(x: number, z: number): void;
  /** Lays a whole trail through [x, z] waypoints. */
  trail(points: Array<[number, number]>): void;
  clear(): void;
  dispose(): void;
}

export function createFootprints(params: { terrain: DuneTerrain; options?: FootprintOptions }): Footprints;
