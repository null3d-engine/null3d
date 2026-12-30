// Ground that hides what is behind it. The core reads the ground's lowest heights to tell, before a
// frame draws, that no camera sees the surfaces which show a reflection, so the reflection rests.
import { EngineError } from '../errors/engine-error';
import type { Vec3Like } from '../math/types';
import type { CoreMemory } from './memory';

/** The most cells along each side of a ground cover. */
const MOST_CELLS = 512;

/**
 * The ground that `scene.createGroundCover` takes.
 *
 * @category api/scene
 */
export interface GroundCoverOptions {
	/** The width and the depth of the ground, in meters. Its middle is the world's origin. */
	readonly size: number;
	/** The cells along each side, from 1 to 512. */
	readonly cells: number;
	/**
	 * The lowest height of the ground in each cell, in meters, row by row from the least z and each
	 * row from the least x. A height above the ground that draws could hide what shows.
	 */
	readonly lows: Float32Array;
}

/**
 * Ground that hides the surfaces of a reflection pass, which `scene.createGroundCover` makes.
 *
 * @category api/scene
 */
export class GroundCover {
	private live = true;

	/** @internal */
	constructor(
		private readonly core: CoreMemory,
		{ size, cells, lows }: GroundCoverOptions,
	) {
		const call = 'scene.createGroundCover';
		if (!(size > 0 && Number.isFinite(size)))
			throw new EngineError('E1208', `${call}() got the size ${size}; it takes meters above 0.`);
		if (!(Number.isInteger(cells) && cells >= 1 && cells <= MOST_CELLS))
			throw new EngineError(
				'E1208',
				`${call}() got ${cells} cells; it takes a whole number from 1 to ${MOST_CELLS}.`,
			);
		if (lows?.length !== cells * cells)
			throw new EngineError(
				'E1208',
				`${call}() got ${lows?.length} lowest heights; ${cells} cells along each side take ${cells * cells}.`,
			);
		const at = core.checkGrowth(core.glue.coverStaging(lows.length), call);
		core.f32(at, lows.length).set(lows);
		core.callValues()[0] = size;
		core.checkGrowth(core.glue.setGroundCover(cells), call, undefined, true);
	}

	/**
	 * Says how the ground draws from the next frame on, so that the engine knows how far the drawn
	 * surface may lie from the heights between two of its vertices. `finest` is the distance between
	 * two neighboring vertices, in meters. Ground that draws wider cells far from the camera also
	 * gives the camera's place `eye` that it picked its cells for, and `perMeter`, the widest cell
	 * for each meter of its distance from there. Call it again when the ground picks other cells.
	 */
	show(finest: number, eye?: Vec3Like, perMeter = 0): void {
		this.send(finest, eye, perMeter, true);
	}

	/** Says that the ground does not draw from the next frame on, so it hides nothing. */
	hide(): void {
		this.send(0, undefined, 0, false);
	}

	/** Takes the ground away. */
	destroy(): void {
		if (!this.live) return;
		this.live = false;
		this.core.check(this.core.glue.setGroundCover(0), 'cover.destroy', undefined, true);
	}

	/** @internal Ends a cover whose place in the core a newer one took: its calls do nothing. */
	end(): void {
		this.live = false;
	}

	private send(finest: number, eye: Vec3Like | undefined, perMeter: number, drawn: boolean): void {
		if (!this.live) return;
		const { core } = this;
		const values = core.callValues();
		values[0] = eye?.[0] ?? 0;
		values[1] = eye?.[1] ?? 0;
		values[2] = eye?.[2] ?? 0;
		values[3] = finest;
		values[4] = perMeter;
		core.check(
			core.glue.setGroundCells(drawn),
			drawn ? 'cover.show' : 'cover.hide',
			undefined,
			true,
		);
	}
}
