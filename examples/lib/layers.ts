// The layers of the showcase scenes: what fills the air, plants, and what has a viewable inside each
// draw on a layer of their own, so a ray, a light or a mirror can take the scene's solid objects
// alone. This is a leaf module, so the scene builders that mark their batches import nothing else.
import type { Mesh } from '@null3d/engine';

/**
 * The layer of an object whose inside a visitor may see, such as a cave mouth. The scene's camera
 * draws this layer, and a ray for solid objects passes it.
 */
export const INTERIOR_LAYER = 1 << 30;
/**
 * The layer of what fills the air, such as falling snow, mist and fairy lights. The scene's camera
 * draws this layer, and a ray for solid objects passes it.
 */
export const EFFECT_LAYER = 1 << 29;
/**
 * The layer of plants: trees, shrubs and their far cards. The scene's camera, its sun and its
 * mirrors draw this layer as they draw the default one, and a ray for solid objects passes it.
 */
export const PLANT_LAYER = 1 << 28;
/**
 * The layers of a showcase scene's sun. A light's layers pick the objects that cast its shadows, so
 * an object with an inside, such as a cave's rock, casts too and the sun never shines through it.
 * Plants cast as well. What fills the air casts none.
 */
export const SUN_LAYERS = 1 | INTERIOR_LAYER | PLANT_LAYER;
/** The layers of the solid objects: every layer below the plants', interiors' and effects'. */
export const SOLID_LAYERS = PLANT_LAYER - 1;
/** The layers a showcase scene's camera draws: the default, the unreflected and every marker. */
export const CAMERA_LAYERS = 1 | (1 << 1) | INTERIOR_LAYER | EFFECT_LAYER | PLANT_LAYER;

/** Puts an object on the interior layer alone, so a ray for solid objects passes it. */
export function markInterior(mesh: Mesh): void {
	mesh.setLayers(INTERIOR_LAYER);
}

/** Puts a plant's batch on the plant layer alone, so a ray for solid objects passes it. */
export function markPlant<T extends { setLayers(mask: number): void }>(batch: T): T {
	batch.setLayers(PLANT_LAYER);
	return batch;
}

/** Puts an object that fills the air on the effect layer alone, so a ray for solid objects passes it. */
export function markEffect<T extends { setLayers(mask: number): void }>(batch: T): T {
	batch.setLayers(EFFECT_LAYER);
	return batch;
}
