import type * as THREE from 'three/webgpu';
import type { DuneField, MaskSample } from './index.d.ts';

/** [r, g, b] in linear 0..1, a THREE.Color, or a hex number (hex and Color are read as sRGB). */
export type DuneColor = [number, number, number] | THREE.Color | number;

/** One layer of host-supplied photographic detail. The library ships no textures. */
export interface DuneDetailMap {
  /** Albedo scan. Used as a ratio to its own average, so it adds grain and marks without changing the sand hue. */
  albedo?: THREE.Texture;
  /** Tangent-space normal map (OpenGL convention). */
  normal?: THREE.Texture;
  /** Metres covered by one tile. */
  size: number;
  /** 0..1 (default 0.6). */
  strength?: number;
  /** Default 0.7. */
  normalStrength?: number;
  /** Show the layer only in wandering patches (for tracks and footprints) instead of everywhere. */
  patchy?: boolean;
}

/** One scanned material for the bare floor between the dunes. The library ships no textures. */
export interface DuneFloorMap {
  /** Albedo scan (sRGB). The floor takes its colour from the scans, not from setColors. */
  albedo: THREE.Texture;
  /** Tangent-space normal map (OpenGL convention). */
  normal?: THREE.Texture;
  /** Height map; on the base layer it also becomes real geometry near the eye (see clayRelief). */
  height?: THREE.Texture;
  /** Metres covered by one tile. */
  size: number;
  /** Share of the floor a non-base layer covers, 0..1 (default 0.35). */
  cover?: number;
  /** Default 1. */
  normalStrength?: number;
  /** Metres between the height map's black and white (default 0.07). */
  depth?: number;
  /** Height-map value of the plate tops, 0..1 (default 0.8). */
  top?: number;
}

export interface DuneTerrainOptions {
  baseCell?: number;
  detailGain?: number;
  morphable?: boolean;
  /** Number of clipmap rings (default 6). Each level doubles the view distance. */
  levels?: number;
  /** Quads per ring side, a power of two (default 128). */
  grid?: number;
  /** March the macro heightfield toward the sun for long dune shadows (default true). Needs setSun(). */
  farShadow?: boolean;
  /** Shadow edges widen by this fraction per metre from the eye (default 0.0015). */
  shadowSoften?: number;
  /** How dark the most distant shadows stay relative to near ones, 0..1 (default 0.8). */
  shadowFarDepth?: number;
  /** Clay plates as real geometry on rings with cells under 7 cm (default true; needs baseCell below 0.07). */
  clayRelief?: boolean;
  /** Sunlight bounced off surrounding sand into shadows, as a fraction of the sun (default 0.06). Needs setSun(dir, color). */
  bounce?: number;
  /** Macro cells the small-dune layer is kept back from big-dune crests and slip faces (default 5). */
  detailErode?: number;
  /** Optional scanned materials for the bare floor: layer 0 is the base, later layers take over in patches. They are packed into two array textures, so the count is not limited by samplers. */
  floorMaps?: DuneFloorMap[] | null;
  /** Resolution of the packed floor array textures (default 2048, capped at the first albedo's width). */
  floorSize?: number;
  /** Optional photo detail layers supplied by the host (repeat-wrapped, mipmapped textures). */
  detailMaps?: DuneDetailMap[] | null;
  /** Depth of old-footprint pits along winding trails (default 0.12, 0 = pristine sand). */
  trample?: number;
  /** Strength of sun glints on individual grains near the camera (default 1.5, 0 disables). */
  sparkle?: number;
  windDir?: number;
  rippleWavelength?: number;
  rippleStrength?: number;
  sandColor?: DuneColor;
  /** Omit to let the slip-face tint follow the sand colour. */
  slipColor?: DuneColor | null;
  bedrockColor?: DuneColor;
}

export interface DuneTerrain {
  mesh: THREE.Group;
  material: THREE.MeshStandardNodeMaterial;
  /** Live colour uniforms; each .value is a THREE.Color in linear working space. */
  colors: { sand: { value: THREE.Color }; slip: { value: THREE.Color }; bedrock: { value: THREE.Color } };
  /** Recolour without a shader rebuild. Slip follows sand until slip is set explicitly. */
  setColors(next: { sand?: DuneColor; slip?: DuneColor; bedrock?: DuneColor }): void;
  /** Unit vector pointing toward the sun; call when the sun moves. Drives far shadows and sparkle. */
  setSun(direction: THREE.Vector3, color?: THREE.Color): void;
  /** Strength of grain glints near the camera (0 disables). */
  setSparkle(strength: number): void;
  /** Sand thickness over the floor at a point, metres, capped at 1 (0 on bare floor). */
  sandDepthAt(x: number, z: number): number;
  /** Depth of the old-footprint pits, live (0 removes them). */
  setTrample(depth: number): void;
  sampleHeightNode: unknown;
  /** TSL function: world-space vec3 -> 0 (in a dune's shadow) .. 1 (lit). For objects standing on the terrain; null when farShadow is off. */
  shadowNode: unknown;
  /** Apply a dune-shadow factor once per directional light via the material's lighting model (avoids per-cascade duplication). */
  applyDuneShadow(material: THREE.MeshStandardNodeMaterial, factorNode: unknown): void;
  /** Wind direction in degrees (the direction the sand moves toward), as used for ripples and sand banks. */
  windDir: number;
  update(camera: THREE.Camera): void;
  updateField(nextMacro: DuneField, nextDetail?: DuneField | null): void;
  setMorphTarget(nextMacro: DuneField): void;
  setMorphAlpha(alpha: number): void;
  heightAt(x: number, z: number): number | null;
  normalAt(x: number, z: number, out?: [number, number, number]): [number, number, number];
  maskAt(x: number, z: number, out?: MaskSample): MaskSample | null;
  sampleChunk(x0: number, z0: number, size: number, res: number): Float32Array;
  dispose(): void;
}

export function createDuneTerrain(params: {
  renderer?: THREE.WebGPURenderer | null;
  macro: DuneField;
  detail?: DuneField | null;
  options?: DuneTerrainOptions;
}): DuneTerrain;
