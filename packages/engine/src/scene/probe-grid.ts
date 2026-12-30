import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import {
	LIGHT_PROBE_VALUE_COUNT,
	LIGHT_PROBE_VALUE_COUNTS,
	LIGHT_PROBE_VALUE_ENVIRONMENT_WEIGHT,
	LIGHT_PROBE_VALUE_INTENSITY,
	LIGHT_PROBE_VALUE_LAMP_INTENSITY,
	LIGHT_PROBE_VALUE_LATER_BOUNCES,
	LIGHT_PROBE_VALUE_LIVE_BOUNCE,
	LIGHT_PROBE_VALUE_ORIGIN,
	LIGHT_PROBE_VALUE_SEES_SKY,
	LIGHT_PROBE_VALUE_SPACING,
} from '../generated/core';
import type { CoreMemory, ViewHolder } from './memory';
import type { Texture } from './textures';

// The light probe grid that a scene draws with. Every start loads this module, so it holds the
// scene's setting alone: the bake, the packing of its texels and the baked files are in
// `light-probes.ts`, which loads with the first grid that a page bakes or reads from a file.

/** The sub-volumes of a probe's texture along Z: three of coefficients and one of its masks. */
export const PROBE_SUBVOLUMES = 4;

/** The texels along each side of a 3D texture that every device holds, as the core's limit. */
export const VOLUME_TEXELS = 256;

/**
 * The most probes along x, along y and along z. Along z the four sub-volumes and their padding
 * slices share one side of the 3D texture.
 */
export const MOST_PROBES: ProbeCounts = [
	VOLUME_TEXELS,
	VOLUME_TEXELS,
	Math.floor(VOLUME_TEXELS / PROBE_SUBVOLUMES) - 2,
];

/** The probes along each axis. */
export type ProbeCounts = [number, number, number];

/**
 * The options of `scene.setLightProbeGrid`: a grid of irradiance probes, baked by `bakeProbes`
 * or elsewhere. `LightProbeGridData` gives the texture and the grid's three-number values, which
 * pass in as they are.
 *
 * @category api/environment
 */
export interface LightProbeGridOptions {
	/** The 3D texture of the probes' coefficients, from `LightProbeGridData.toTexture`. */
	texture: Texture;
	/** The grid's corner of least x, y and z, in the world: three numbers. */
	origin: ArrayLike<number>;
	/** The distance between probes along each axis, in meters: three numbers. */
	spacing: ArrayLike<number>;
	/** The probes along each axis: three whole numbers. */
	counts: ArrayLike<number>;
	/**
	 * The factor of the grid's light on every surface. The default is 1. A factor of 0 lights
	 * nothing from the grid, and the grid still takes the share of the environment's light that
	 * `environmentWeight` names. A fade to 0 then gives no environment light back.
	 */
	intensity?: number;
	/**
	 * The share of the environment's diffuse light that the grid takes over, 0 to 1. The default
	 * is 1. The grid then gives a surface the light that its probes baked from their surroundings,
	 * plus the live environment's light times how much sky each probe sees, so the sky follows the
	 * hour without a new bake.
	 */
	environmentWeight?: number;
	/**
	 * The factor of the light that the bake took from lamps and glowing surfaces, 0 or more, beside
	 * `intensity`. The default is 1. Bake the lamps at their full light, then set this factor as
	 * they burn: 0 by day, where the grid also reads fewer texels, and 1 at night. It needs a grid
	 * baked with `liveBounce`, which keeps that light apart from the sun's and the sky's.
	 */
	lampIntensity?: number;
}

const CALL = 'setLightProbeGrid';

/** @internal The scene's light probe grid as the core holds it. */
export class SceneLightProbeGrid implements ViewHolder {
	private values: Float32Array | undefined;
	private generation = -1;
	constructor(private readonly core: CoreMemory) {
		core.holdViews(this);
	}

	/** Forgets the view of the block, which the next write makes again. */
	dropViews(): void {
		this.values = undefined;
	}

	/**
	 * Lights the scene with `grid`, or with none for null, from the next frame on. Throws E1203 for
	 * a number that is not finite, E1108 for a value out of range, E1213 for something that is not
	 * a texture, E1222 for a texture that is not a 3D texture, and E1101 for a texture that was
	 * destroyed.
	 */
	set(grid: LightProbeGridOptions | null): void {
		if (DEV) checkGrid(grid);
		const values = this.block();
		values.fill(0);
		if (grid) {
			const { origin, spacing, counts, intensity = 1, environmentWeight = 1 } = grid;
			values[LIGHT_PROBE_VALUE_LAMP_INTENSITY] = grid.lampIntensity ?? 1;
			values[LIGHT_PROBE_VALUE_LATER_BOUNCES] = grid.texture.laterBounces ? 1 : 0;
			for (let k = 0; k < 3; k++) {
				values[LIGHT_PROBE_VALUE_ORIGIN + k] = origin[k] as number;
				values[LIGHT_PROBE_VALUE_SPACING + k] = spacing[k] as number;
				values[LIGHT_PROBE_VALUE_COUNTS + k] = counts[k] as number;
			}
			values[LIGHT_PROBE_VALUE_INTENSITY] = intensity;
			values[LIGHT_PROBE_VALUE_ENVIRONMENT_WEIGHT] = environmentWeight;
			values[LIGHT_PROBE_VALUE_LIVE_BOUNCE] = grid.texture.liveBounce ? 1 : 0;
			values[LIGHT_PROBE_VALUE_SEES_SKY] = grid.texture.seesSky ? 1 : 0;
		}
		const status = this.core.glue.setLightProbeGrid(grid ? grid.texture.handle : 0);
		this.core.check(status, CALL, 'a light probe grid', true);
	}

	/** True while the scene has a probe grid: one with no grid holds no probe counts. */
	get on(): boolean {
		return (this.block()[LIGHT_PROBE_VALUE_COUNTS] as number) > 0;
	}

	/** The grid's intensity, or 0 without a grid. */
	get intensity(): number {
		return this.block()[LIGHT_PROBE_VALUE_INTENSITY] as number;
	}

	/** The share of the environment's diffuse light that the grid takes, or 0 without a grid. */
	get environmentWeight(): number {
		return this.block()[LIGHT_PROBE_VALUE_ENVIRONMENT_WEIGHT] as number;
	}

	/** The core's block of values, through a view made again after the memory grew. */
	private block(): Float32Array {
		const { core } = this;
		if (!this.values || this.generation !== core.generation) {
			this.values = core.f32(core.glue.lightProbeValues(), LIGHT_PROBE_VALUE_COUNT);
			this.generation = core.generation;
		}
		return this.values;
	}
}

/** Throws the errors that `SceneLightProbeGrid.set` names. Call it inside `if (DEV)`. */
function checkGrid(grid: LightProbeGridOptions | null): void {
	if (grid === null) return;
	if (typeof grid.texture !== 'object' || grid.texture === null)
		throw new EngineError(
			'E1213',
			`${CALL}() got ${String(grid.texture)} for texture, which takes a texture from textures.fromData().`,
		);
	for (const [name, value] of [
		['origin', grid.origin],
		['spacing', grid.spacing],
		['counts', grid.counts],
	] as const) {
		if (!isTriple(value))
			throw new EngineError(
				'E1203',
				`${CALL}() got ${String(value)} for ${name}, which takes three finite numbers.`,
			);
	}
	if (Array.from(grid.spacing).some((s) => s <= 0))
		throw new EngineError(
			'E1108',
			`${CALL}() got a spacing of 0 or less; probes need a positive spacing.`,
		);
	if (Array.from(grid.counts).some((c) => !Number.isInteger(c) || c < 2))
		throw new EngineError(
			'E1108',
			`${CALL}() got a count below 2 or a fraction; give whole numbers of 2 or more.`,
		);
	checkCounts(CALL, grid.counts);
	const intensity = grid.intensity ?? 1;
	if (!Number.isFinite(intensity) || intensity < 0)
		throw new EngineError('E1108', `${CALL}() got the intensity ${intensity}; it takes 0 or more.`);
	const weight = grid.environmentWeight ?? 1;
	if (!Number.isFinite(weight) || weight < 0 || weight > 1)
		throw new EngineError(
			'E1108',
			`${CALL}() got the environmentWeight ${weight}; it takes 0 to 1.`,
		);
	const lamps = grid.lampIntensity ?? 1;
	if (!Number.isFinite(lamps) || lamps < 0)
		throw new EngineError('E1108', `${CALL}() got the lampIntensity ${lamps}; it takes 0 or more.`);
	if (lamps !== 1 && !grid.texture.liveBounce)
		throw new EngineError(
			'E1108',
			`${CALL}() got the lampIntensity ${lamps} for a grid whose lamps are mixed with its other light. Bake the grid with liveBounce: true, which keeps them apart.`,
		);
}

/** Throws E1108 for more probes along an axis than a grid's texture holds. */
export function checkCounts(call: string, counts: ArrayLike<number>): void {
	for (let k = 0; k < 3; k++)
		if ((counts[k] as number) > (MOST_PROBES[k] as number))
			throw new EngineError(
				'E1108',
				`${call}() got ${counts[k]} probes along ${'xyz'[k]}, more than the ${MOST_PROBES[k]} that a grid holds. Use a larger spacing or a smaller box.`,
			);
}

/** True for three finite numbers in an array or a typed array. */
function isTriple(value: unknown): boolean {
	if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return false;
	const list = value as unknown as ArrayLike<unknown>;
	if (list.length !== 3) return false;
	for (let k = 0; k < 3; k++) if (!Number.isFinite(list[k])) return false;
	return true;
}
