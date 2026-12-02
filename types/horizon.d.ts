import type * as THREE from 'three/webgpu';

export interface DuneHorizonOptions {
  /** Distance of the escarpment from the camera in metres (default 11000). Keep it inside camera.far. */
  radius?: number;
  /** Height of the tallest plateau in metres (default 420). */
  height?: number;
  /** Share of the horizon that has high ground, 0..1 (default 0.55). */
  arc?: number;
  seed?: number;
  /** Rock colour before the scene's fog (default 0x6b5a52). */
  color?: number;
  segments?: number;
}

export interface DuneHorizon {
  mesh: THREE.Mesh;
  /** Call once per frame: keeps the escarpment at its distance from the camera. */
  update(camera: THREE.Camera, baseY?: number): void;
  dispose(): void;
}

export function createDuneHorizon(params?: { options?: DuneHorizonOptions }): DuneHorizon;
