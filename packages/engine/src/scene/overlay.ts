// Overlays: the objects of some layers, drawn over the finished picture at the canvas's own pixels.
// The engine core holds the layers, the camera and the state of each one; this is the sketch's
// handle on it, with the checks of development builds.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import * as C from '../generated/core';
import type { Material, MeshGeometry } from './resources';
import type { Camera, InstanceBatch, Mesh, Object3D, Scene } from './scene';

/**
 * Options for `scene.createOverlay`.
 *
 * @category api/overlays
 */
export interface OverlayOptions {
	/**
	 * The layers whose objects the overlay draws, as a 32-bit mask. An object on one of them leaves
	 * the scene: no camera, shadow, reflection or render pass shows it. Layer 0 holds every object
	 * that names no layer, so the mask cannot include it.
	 */
	layers: number;
	/**
	 * The camera that the overlay draws from. Left out, one unit is one CSS pixel: the origin is the
	 * canvas's top-left corner, x points right and y points up, so the canvas lies at negative y.
	 */
	camera?: Camera;
}

/**
 * Objects that draw over the finished picture, at the canvas's own pixels: a menu, a score or a
 * map. `scene.createOverlay` makes one. They show their own sRGB colors, and no render scale and
 * no effect of the scene touches them. They draw in the order that `setRenderOrder` gives, lower
 * first, with no depth test, so an overlay always covers the scene.
 *
 * @category api/overlays
 */
export class Overlay {
	/** @internal The overlay's place in the engine core, from 1, or 0 once it is destroyed. */
	place: number;
	private shown = true;

	/** @internal */
	constructor(
		private readonly scene: Scene,
		place: number,
		/** The layers whose objects the overlay draws, as a 32-bit mask. */
		readonly layers: number,
		private cameraValue: Camera | null,
	) {
		this.place = place;
		if (cameraValue) this.sendLens(cameraValue);
	}

	/** True until `destroy` removes the overlay. */
	get live(): boolean {
		return this.place > 0;
	}

	/** True while the overlay draws. */
	get enabled(): boolean {
		return this.shown;
	}

	/** The camera that the overlay draws from, or null while it measures in CSS pixels. */
	get camera(): Camera | null {
		return this.cameraValue;
	}

	/**
	 * Shows or hides the overlay from the next frame on. A hidden overlay costs no draw, and its
	 * objects stay out of the scene. It allocates nothing.
	 */
	setEnabled(enabled: boolean): void {
		if (DEV) this.checkLive('setEnabled');
		this.scene.core.glue.setOverlayEnabled(this.place, enabled);
		this.shown = enabled;
	}

	/** Draws the overlay from `camera` from the next frame on, or in CSS pixels again with null. */
	setCamera(camera: Camera | null): void {
		if (DEV) {
			this.checkLive('setCamera');
			if (camera) checkOverlayCamera('setCamera', camera);
		}
		this.cameraValue = camera;
		if (camera) this.sendLens(camera);
		else this.scene.core.glue.clearOverlayCamera(this.place);
	}

	/** @internal Gives the engine core the lens of `camera`, the overlay's own. */
	sendLens(camera: Camera): void {
		camera.sendLens(this.scene.core, C.CAMERA_TARGET_OVERLAYS + this.place);
	}

	/**
	 * Removes the overlay from the next frame on. Its objects stay, and draw again for the cameras
	 * that see their layers.
	 */
	destroy(): void {
		if (this.place === 0) return;
		this.scene.core.glue.destroyOverlay(this.place);
		this.scene.forgetOverlay(this);
		this.place = 0;
	}

	private checkLive(call: string): void {
		if (this.place === 0)
			throw new EngineError(
				'E1101',
				`${call}() was called on an overlay that was removed. Make a new one with scene.createOverlay().`,
			);
	}
}

/** Throws E1213 for a value that is not a live camera of the engine. */
function checkOverlayCamera(call: string, camera: Camera): void {
	if (typeof camera?.sendLens !== 'function')
		throw new EngineError('E1213', `${call}() got a value for camera that is not a camera.`);
	if (camera.destroyedFrame >= 0)
		throw new EngineError('E1101', `${call}() got ${camera.describe()}, which was destroyed.`);
}

/** Throws E1213 for options that an overlay does not take. Development builds only. */
export function checkOverlayOptions(call: string, options: OverlayOptions): void {
	const mask = options.layers >>> 0;
	if (mask === 0)
		throw new EngineError(
			'E1213',
			`${call}() got the layers 0, which name no layer. Give the layer of the overlay's objects, such as 1 << 8.`,
		);
	if (mask & C.LAYERS_DEFAULT)
		throw new EngineError(
			'E1213',
			`${call}() got layers that include layer 0, where every object of the scene starts. Give the overlay's objects a layer of their own, such as 1 << 8.`,
		);
	if (options.camera !== undefined) checkOverlayCamera(call, options.camera);
}

/**
 * Finds the objects on an overlay's layers that an overlay does not draw, such as one with a lit
 * material. Development builds only.
 */
export class OverlayCheck {
	private reported = new WeakSet<object>();
	private edits = -1;

	constructor(private readonly scene: Scene) {}

	/**
	 * The error of the first object that no overlay draws and that no call has named, or undefined.
	 * It looks through the objects only after one came, or changed its layers, mesh or material.
	 */
	check(
		layers: number,
		objects: readonly (Object3D | undefined)[],
		batches: readonly (InstanceBatch | undefined)[],
	): EngineError | undefined {
		const edits = this.scene.lightingEdits;
		if (this.edits === edits) return undefined;
		for (const object of objects) {
			if (!object || object.destroyedFrame >= 0 || (object.layerMask & layers) === 0) continue;
			const { mesh, material } = object as Partial<Mesh>;
			if (!mesh || !material) continue;
			const error = this.judge(object, mesh, material, object.slot);
			if (error) return error;
		}
		for (const batch of batches) {
			if (!batch || batch.destroyedFrame >= 0 || (batch.layerMask & layers) === 0) continue;
			const { meshes, materials } = batch.uses;
			for (let k = 0; k < meshes.length; k++) {
				const error = this.judge(batch, meshes[k] as MeshGeometry, materials[k], 0);
				if (error) return error;
			}
		}
		this.edits = edits;
		return undefined;
	}

	private judge(
		drawn: { describe(): string },
		mesh: MeshGeometry,
		material: Material | undefined,
		slot: number,
	): EngineError | undefined {
		const { glue } = this.scene.core;
		// What draws with a destroyed mesh or material draws nowhere, and its id names nothing.
		if (!mesh.live || material?.live === false || this.reported.has(drawn)) return undefined;
		// A batch of lines names no material.
		if (material && glue.drawsOnOverlay(mesh.id, material.place, slot)) return undefined;
		this.reported.add(drawn);
		return new EngineError(
			'E1227',
			`${drawn.describe()} is on a layer of an overlay, which draws nothing of it: its material takes light, or an overlay does not draw its kind.`,
		);
	}
}
