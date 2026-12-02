import type * as THREE from 'three/webgpu';
import type { DuneTerrain } from './three.d.ts';

export interface DuneWindOptions {
  /** 0 calm, 0.5 a fresh breeze (the tall crests smoke as gusts pass), 1 strong wind (every crest), 1.5 a gale (default 0.5). */
  strength?: number;
  /** Degrees, the way the wind blows toward, as the terrain's windDir (default: the terrain's). Fixed once made. */
  direction?: number;
  /** Metres within which every brink, small dunes included, carries a plume (default 380). */
  radius?: number;
  /** Metres to which the tall crests keep their plumes (default 2400). */
  farRadius?: number;
  /** Metres per second the sand and the gusts travel at strength 1 (default 9). */
  speed?: number;
  /** Multiplies how thick the plumes are (default 1). */
  density?: number;
  /** Multiplies the sand streaming along the ground (default 1). 0 when made leaves the terrain's material alone; otherwise its colour node is wrapped until dispose. */
  ground?: number;
  /** Plumes drawn at most (default 14000). */
  max?: number;
}

export interface DuneWind {
  /** One mesh, every plume an instance, with the walker's dust as its child. Add it to the scene. It writes no depth and casts no shadow. */
  mesh: THREE.Mesh;
  /** Call every frame: moves the wind on, and picks the plumes round the camera when it has moved or turned. */
  update(camera: THREE.Camera): void;
  /** Unit vector toward the sun (or the moon) and its colour times its strength, as the lighting kit gives them. */
  setSun(direction: THREE.Vector3, color?: THREE.Color): void;
  /** 0 calm, 0.5 a fresh breeze, 1 strong wind, 1.5 a gale; more only lengthens the plumes (the demo's slider runs to 3 and raises the lighting kit's sandstorm past a gale). */
  setStrength(value: number): void;
  readonly strength: number;
  setDensity(value: number): void;
  /** Multiplies the sand streaming along the ground (0 none). Does nothing if the add-on was made with ground: 0. */
  setGround(value: number): void;
  /** Plumes drawn this frame. */
  readonly count: number;
  /** Current gust factor (~0.3 lull, ~0.7 typical, up to 1.8 gust; 0 when calm) at world (x, z), matching the GPU gust field. */
  gustAt(x: number, z: number): number;
  /** Where the walker's feet are, every frame: lays a puff of dust each stride, carried off downwind (on loose sand, when there is wind). */
  step(x: number, y: number, z: number): void;
  /** Call after the terrain's heights change (updateField, a morph): the brinks are found again. */
  refresh(): void;
  dispose(): void;
}

/** Sand blown off the dune crests and streaming along the ground. Brinks are found on the CPU from terrain.heightAt; nothing but drawing runs on the GPU. dispose() also puts the terrain material's colour node back. */
export function createDuneWind(params: { terrain: DuneTerrain; options?: DuneWindOptions }): DuneWind;
