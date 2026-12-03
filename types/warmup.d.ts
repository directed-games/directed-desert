import type * as THREE from 'three/webgpu';

/**
 * Draws one frame with everything under `roots` shown (every mesh visible, never culled, at least one instance
 * of each), then puts every flag back. three compiles a mesh's shaders the first time it is drawn, in the scene
 * and in every shadow cascade, and the scatter add-ons hide what has nothing to show, so without this the
 * compiles land in the middle of a walk as stalls of up to a second. Call it in place of your render call for
 * the first few frames (four is enough), behind a loading screen, and again after replacing the lighting rig.
 * Entries that are null or undefined are skipped.
 */
export function warmRender(roots: Array<THREE.Object3D | null | undefined>, render: () => void): void;
