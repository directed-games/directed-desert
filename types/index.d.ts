export interface WindEntry {
  /** Direction the wind blows toward, in degrees (+X = 0, +Z = 90). */
  dir: number;
  /** Relative transport share. Default 1. */
  weight?: number;
}

export interface BakeCacheHook {
  load(key: string): Promise<ArrayBuffer | null> | ArrayBuffer | null;
  save(key: string, data: ArrayBuffer): Promise<void> | void;
}

export type PresetName = 'transverse' | 'barchan' | 'linear' | 'star';

export interface BakeOptions {
  preset?: PresetName;
  seed?: number;
  N?: 64 | 128 | 256 | 512 | 1024;
  cellSize?: number;
  mode?: 'physics' | 'fast' | 'seed';
  wavelength?: number;
  amplitude?: number;
  winds?: WindEntry[];
  windCycle?: number;
  sandDepth?: number;
  supplyMask?: Float32Array | null;
  /** [frequency, min, max] for makeNoiseMask: builds a supplyMask from the seed when none is given (the barchan preset uses it). */
  supplyNoise?: [number, number, number] | null;
  stabilityMask?: Float32Array | null;
  flatMask?: Float32Array | null;
  flatHeight?: number;
  bedrock?: Float32Array | null;
  initialHeight?: Float32Array | null;
  origin?: [number, number];
  periodic?: boolean;
  steps?: number;
  /** Conservative smoothing steps after the avalanche (default 0). About 10 rounds the grid staircase off crest lines. */
  smooth?: number;
  /** Coarsening growth used to pre-shrink the seed so the final spacing matches `wavelength`; 0 disables. */
  coarsen?: number;
  /** Recompute the flow-separation envelope every n physics steps (default 2). */
  shadowEvery?: number;
  A?: number;
  B?: number;
  threshold?: number;
  repose?: number;
  relax?: number;
  separation?: number;
  slopeCoupling?: number;
  lateralShear?: boolean;
  shadow?: boolean;
  avalanche?: boolean;
  skew?: number;
  dt?: number;
  angularPower?: number;
  cache?: boolean | BakeCacheHook;
  device?: GPUDevice | null;
}

export interface MaskSample {
  nx: number;
  ny: number;
  nz: number;
  slip: number;
  ripple: number;
}

export interface BakeStats {
  mode: string;
  bakeMs: number;
  avalIters: number;
  lsat: number;
  crestAngleDeg: number;
  cached: boolean;
  key: string | null;
  region?: RegionSpec;
}

export interface DuneField {
  N: number;
  cellSize: number;
  origin: [number, number];
  periodic: boolean;
  height: Float32Array;
  bedrock: Float32Array;
  /** Packed RGBA8 [normal.x, normal.z, slipFace, rippleStrength]. */
  masks: Uint8Array;
  stats: BakeStats;
  options: BakeOptions;
  heightAt(x: number, z: number): number | null;
  normalAt(x: number, z: number): [number, number, number];
  maskAt(x: number, z: number): MaskSample | null;
  sampleChunk(x0: number, z0: number, size: number, res: number): Float32Array;
}

export interface SpectrumAnalysis {
  wavelength: number;
  orientationDeg: number;
  bandwidth: number;
  spreadDeg: number;
}

export interface RegionSpec {
  x: number;
  z: number;
  radius: number;
  feather?: number;
}

export const VERSION: string;
export const DEFAULTS: Required<Pick<BakeOptions, 'seed' | 'N' | 'cellSize' | 'mode' | 'wavelength' | 'amplitude' | 'winds' | 'windCycle' | 'sandDepth' | 'flatHeight' | 'steps' | 'A' | 'B' | 'threshold' | 'repose' | 'relax' | 'separation' | 'slopeCoupling' | 'lateralShear' | 'skew' | 'dt'>>;
export const PRESETS: Record<PresetName, Partial<BakeOptions>>;

export function bakeDunes(options?: BakeOptions): Promise<DuneField>;
export function evolveDunes(field: DuneField, options?: BakeOptions): Promise<DuneField>;
export function rebakeRegion(field: DuneField, region: RegionSpec, options?: BakeOptions & { reseed?: boolean }): Promise<DuneField>;
export function analyzeSpectrum(height: Float32Array, N: number, cellSize: number, windowSize?: number): SpectrumAnalysis;
export function makeNoiseMask(N: number, seed?: number, freq?: number, min?: number, max?: number): Float32Array;
export function makePatchMask(N: number, border?: number): Float32Array;
export function deriveLsat(wavelength: number, A?: number, B?: number): number;
export function bedformNormalAngle(winds: WindEntry[]): number;
export function createRng(seed?: number): () => number;
