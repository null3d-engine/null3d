// The layers that the showcase scenes' clearance guard uses: what fills the air is not a wall, a
// plant's crown may be flown through, and what has a viewable inside may be entered. This is a leaf module, so the scene builders that mark
// their batches import it without reaching the guard's own module and its module graph.
import type { Mesh } from '@null3d/engine';

/**
 * The layer of an object whose inside a visitor may see, such as a cave mouth. The scene's camera
 * draws this layer; the clearance guard never tests it, so the camera may enter it.
 */
export const INTERIOR_LAYER = 1 << 30;
/**
 * The layer of what fills the air, such as falling snow, mist and fairy lights. The scene's camera
 * draws this layer; the clearance guard never tests it, since a sprite is not a wall.
 */
export const EFFECT_LAYER = 1 << 29;
/**
 * The layer of plants: trees, shrubs and their far cards. The scene's camera, its sun and its
 * mirrors draw this layer as they draw the default one; the clearance guard never tests it, so the
 * route may pass through a crown.
 */
export const PLANT_LAYER = 1 << 28;
/**
 * The layers of a showcase scene's sun. A light's layers pick the objects that cast its shadows, so
 * an object with an inside, such as a cave's rock, casts too and the sun never shines through it.
 * Plants cast as well. What fills the air casts none.
 */
export const SUN_LAYERS = 1 | INTERIOR_LAYER | PLANT_LAYER;
/** The layers that the clearance guard tests: every layer below the plants', interiors' and effects'. */
export const SOLID_LAYERS = PLANT_LAYER - 1;
/** The layers a showcase scene's camera draws: the default, the unreflected and every marker. */
export const CAMERA_LAYERS = 1 | (1 << 1) | INTERIOR_LAYER | EFFECT_LAYER | PLANT_LAYER;

/** Puts an object on the interior layer alone, so the camera may enter it. */
export function markInterior(mesh: Mesh): void {
	mesh.setLayers(INTERIOR_LAYER);
}

/** Puts a plant's batch on the plant layer alone, so the guard lets the route pass through it. */
export function markPlant<T extends { setLayers(mask: number): void }>(batch: T): T {
	batch.setLayers(PLANT_LAYER);
	return batch;
}

/** Puts an object that fills the air on the effect layer alone, so the guard never treats it as a wall. */
export function markEffect<T extends { setLayers(mask: number): void }>(batch: T): T {
	batch.setLayers(EFFECT_LAYER);
	return batch;
}
