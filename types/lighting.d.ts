import type * as THREE from 'three/webgpu';

export type ShadowQuality = 'off' | 'low' | 'mid' | 'high' | 'super' | 'super-duper';

export interface LightingOptions {
  /** Time of day, 0..24. */
  hour?: number;
  /** Kit-specific look name; a kit may ignore it. */
  look?: string;
  /** Shadow quality tier (directed kit: 'off' | 'low' | 'mid' | 'high' | 'super' | 'super-duper', or 0..5). */
  shadowQuality?: ShadowQuality | number;
}

/** The contract every lighting kit in lighting/ implements. See lighting/README.md. */
export interface Lighting {
  name: string;
  /** Unit vector pointing toward the sun, kept current by setHour() and update(). */
  sunDirection: THREE.Vector3;
  /** Optional: the sun's colour times its intensity, kept current. The terrain uses it for bounce light in shadows. */
  sunColor?: THREE.Color;
  /** Optional: true while the moon is the light (directed kit). */
  night?: boolean;
  /** Optional: true while volumetric fog and god rays are on (directed kit; option `volumetrics`, default true). */
  volumetrics?: boolean;
  /** Optional: how far into the night it is, 0 (day) to 1 (night). Pass it to the terrain's setSun as the third argument. */
  dark?: number;
  readonly hour: number;
  setHour(hour: number): void;
  /** Optional: runs the day by itself, minutes of real time for 24 hours; 0 stops it. */
  setDayMinutes?(minutes: number): void;
  /** Call once per frame after the camera moved; target is the point the sun shadow centres on. */
  update(dt: number, target?: THREE.Vector3): void;
  /** Draws the frame, in place of renderer.render(scene, camera). */
  render(): void;
  dispose(): void;
  /** Kit-specific handle (the directed kit exposes its directed-lighting rig). */
  rig?: unknown;
}

/** Returns a renderer that is already init()-ed with shadow maps enabled. */
export function createRenderer(options?: Record<string, unknown>): Promise<THREE.WebGPURenderer>;

export function createLighting(params: {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  options?: LightingOptions;
}): Lighting;
