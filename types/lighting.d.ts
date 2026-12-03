import type * as THREE from 'three/webgpu';

export type ShadowQuality = 'off' | 'low' | 'mid' | 'high' | 'super' | 'super-duper';

export interface LightingOptions {
  /** Time of day, 0..24. */
  hour?: number;
  /** Kit-specific look name; a kit may ignore it. */
  look?: string;
  /** Shadow quality tier (directed kit: 'off' | 'low' | 'mid' | 'high' | 'super' | 'super-duper', or 0..5). */
  shadowQuality?: ShadowQuality | number;
  /**
   * Directed kit: the share of the canvas the kit draws before it enlarges the frame with FSR 1, 0.25 to 1
   * (clamped). At 1 there is no upscaling. Left out, the kit's own value stands: 0.67, the look this plugin was
   * tuned at. The fidelity tiers of `directed-desert/quality` set it.
   */
  renderScale?: number;
  /**
   * Directed kit: its graphics settings by key and option id, as in the kit's SETTINGS table
   * (for example `{ aa: 'smaa' }`). They are applied over this plugin's own (4x MSAA and the shadow quality's).
   */
  settings?: Record<string, string>;
  /** Shadow edges filtered without per-pixel noise (lighting/shadow-filter.js), so shadows do not flicker when the sun or the camera moves. Default true; false gives three's own filter. */
  steadyShadows?: boolean;
  /**
   * Directed kit: overrides for its night settings (NIGHT in lighting/directed.js). `handover` is the hours over
   * which the sun fades to nothing before it sets and the moon rises from nothing after (and the reverse at
   * dawn), so the one light changes sides while it is dark; default 0.25, 0 gives the kit's instant switch.
   */
  night?: { handover?: number; moonFloor?: number; moonGain?: number; twilight?: number; sky?: number; [key: string]: unknown };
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
  /** Optional: current daytime horizon heat haze strength (directed kit; 0 off, 1 default). */
  heatHaze?: number;
  /** Optional: live toggle/scale for daytime horizon heat haze (0 off, 1 default). */
  setHeatHaze?(amount: number): void;
  /** Optional: how far into the night it is, 0 (day) to 1 (night). Pass it to the terrain's setSun as the third argument. */
  dark?: number;
  readonly hour: number;
  setHour(hour: number): void;
  /** Optional: runs the day by itself, minutes of real time for 24 hours; 0 stops it. */
  setDayMinutes?(minutes: number): void;
  /** Optional: one wind for the kit's own dust and haze. direction: degrees, the way it blows toward, as the terrain's windDir; strength: 0 calm to 1 strong and over. */
  setWind?(direction: number, strength: number): void;
  /** Optional: true when setSandstorm does something (the directed kit, from the version that has rig.setSandstorm). */
  canStorm?: boolean;
  /** Optional: 0 clear air to 1 a full sandstorm: the air thickens and turns tan, the sky loses its blue, the sun pales and dims. */
  setSandstorm?(amount: number): void;
  /** Call once per frame after the camera moved; target is the point the sun shadow centres on. */
  update(dt: number, target?: THREE.Vector3): void;
  /** Draws the frame, in place of renderer.render(scene, camera). */
  render(): void;
  dispose(): void;
  /** Kit-specific handle (the directed kit exposes its directed-lighting rig). */
  rig?: unknown;
  /** Optional: the shadow tier in force (directed kit). */
  shadowQuality?: ShadowQuality;
  /** Optional: that tier's shadow-casting budgets for the scatter add-ons, keyed rocks, bushes, trees and grass: pass each to that add-on's setShadowQuality (directed kit). */
  shadowPreset?: Record<string, unknown>;
}

/** Returns a renderer that is already init()-ed with shadow maps enabled. */
export function createRenderer(options?: Record<string, unknown>): Promise<THREE.WebGPURenderer>;

export function createLighting(params: {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  options?: LightingOptions;
}): Lighting;
