import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { raiseWarning } from '../errors/warn';
import {
	FLAG_VISIBLE,
	LAYERS_DEFAULT,
	LIGHT_KIND_POINT,
	LIGHT_KIND_RECT,
	LIGHT_KIND_SPOT,
	LIGHT_KIND_TUBE,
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
	LIGHT_VALUE_ANGLE,
	LIGHT_VALUE_DECAY,
	LIGHT_VALUE_HEIGHT,
	LIGHT_VALUE_INTENSITY,
	LIGHT_VALUE_PENUMBRA,
	LIGHT_VALUE_RADIUS,
	LIGHT_VALUE_RANGE,
	LIGHT_VALUE_WIDTH,
	MATERIAL_PARAM_EMISSIVE,
	MATERIAL_PARAM_EMISSIVE_INTENSITY,
} from '../generated/core';
import type { Environment, EnvironmentOptions } from './environment';
import { toHalfFloat } from './half-float';
import { LIGHTING_MESH } from './lighting-roles';
import type { CoreMemory, ViewHolder } from './memory';
import type { QueryTarget, RaycastBatchHits } from './queries';
import type { Material } from './resources';
import type { Light, Scene } from './scene';
import type { Texture, Textures } from './textures';

// Light probe grids: a three-dimensional grid of irradiance probes, each holding L1 spherical
// harmonics of the light that reaches its point (see `.dev/decisions/D-146-light-probe-grid.md`).
// Standard materials read the grid per pixel, four hardware-filtered reads each, to light a scene
// with the light that its own walls, ground and sky bounce back, which one scene-wide environment
// cannot show.
//
// This module holds the shape of the grid and the maths that the bake and the shaders share, so the
// CPU bake and the WGSL sampling agree. The renderer binds the packed texels as one RGBA16F 3D
// texture: four sub-volumes along Z, three that hold a probe's four RGB coefficients and one that
// holds its validity and its sky visibility, each with one padding slice at either end, so hardware
// trilinear filtering never blends across sub-volumes. The coefficient order is the shader's, which
// is three.js's own: L0, then L1 along y, along z and along x, four RGB coefficients in all.
//
// A probe's coefficients hold the light that its surroundings bounce back. They leave out the sky
// itself, which no longer has to bake: the fourth sub-volume holds how much sky the probe sees, and
// the shader weights that by the surface's tilt toward the sky and multiplies it by the live
// environment's light, so time of day needs no new bake. A bake with a live bounce goes further: its
// coefficients hold the bounce of a plain white sky, and the renderer multiplies them by the live
// sky and the scene's directional lights. Its fourth sub-volume holds the sky that the probe sees as
// an L1 expansion, so a wall takes the sky in front of it, and a filled probe lights as an open one
// does, so uneven ground draws no dark patches over the probes inside it. In a plain grid a probe that lies inside geometry cannot light anything,
// and its validity is 0, which keeps its light from leaking through the wall around it.
//
// A live grid whose bake counted lamps or glowing surfaces keeps that fixed bounce in a second
// block of three sub-volumes, packed across x or y with a one-texel gap or after the fourth
// sub-volume along z, so the hour scales only the sky and sun bounce. A plain grid adds fixed
// bounce to its coefficients directly.
//
// The first bounce comes from the environment, the lamps and the glowing surfaces. Each later one
// casts the probes' own rays again, and lights the surfaces that they hit with the grid of the
// bounce before it (see `.dev/decisions/D-565-later-bounces-in-the-probe-bake.md`).

/** The sub-volumes of a probe's texture along Z: three of coefficients and one of its masks. */
export const PROBE_SUBVOLUMES = 4;

/** The texels along each side of a 3D texture that every device holds, as the core's limit. */
export const VOLUME_TEXELS = 256;

/** The probes along the least axis of a grid. */
export const FEWEST_PROBES = 2;
/**
 * The most probes along x, along y and along z. Along z the four sub-volumes and their padding
 * slices share one side of the 3D texture.
 */
export const MOST_PROBES: ProbeCounts = [
	VOLUME_TEXELS,
	VOLUME_TEXELS,
	Math.floor(VOLUME_TEXELS / PROBE_SUBVOLUMES) - 2,
];

/** The floats of one probe's four RGB coefficients. */
export const PROBE_FLOATS = 12;

/** The channels that a sample interpolates: twelve coefficients and the four of the masks. */
export const PROBE_CHANNELS = PROBE_FLOATS + 4;

/** The numbers that hold the sky a probe sees: its share, and in a live grid also its direction. */
export function skyFloats(live: boolean): number {
	return live ? 4 : 1;
}

/** The probes along each axis. */
export type ProbeCounts = [number, number, number];

/** Directions of a Fibonacci sphere, evenly spread: three numbers per direction. */
export function fibonacciDirections(count: number, out: Float32Array): void {
	// The golden angle spreads each point as far as it can from the one before, so even a small
	// count covers the sphere.
	const step = Math.PI * (3 - Math.sqrt(5));
	const offset = 2 / count;
	for (let i = 0; i < count; i++) {
		const y = i * offset - 1 + offset / 2;
		const r = Math.sqrt(Math.max(0, 1 - y * y));
		const phi = i * step;
		out[i * 3] = Math.cos(phi) * r;
		out[i * 3 + 1] = y;
		out[i * 3 + 2] = Math.sin(phi) * r;
	}
}

// The Ramamoorthi coefficients that turn a radiance expansion into irradiance, folded into the
// constants of the first four real spherical harmonics (0.282095 and 0.488603), so `l1Irradiance`
// does one multiply per coefficient. They are the shader's first four `sh_irradiance` terms.

/** The scale of the L0 coefficient: pi times 0.282095. */
const L0_SCALE = 0.886227;
/** The scale of each L1 coefficient: 2 times 2*pi/3 times 0.488603, so 2*0.511664. */
const L1_SCALE = 1.023328;

/**
 * The irradiance of a surface of unit normal `(x, y, z)` from the four RGB coefficients at `at` in
 * `coefficients`, in the shader's order (L0, then L1 along y, z and x), three numbers into `out`,
 * as the shader's first four `sh_irradiance` terms.
 */
export function l1Irradiance(
	coefficients: Float32Array,
	at: number,
	x: number,
	y: number,
	z: number,
	out: Float32Array,
): void {
	for (let c = 0; c < 3; c++)
		out[c] =
			(coefficients[at + c] as number) * L0_SCALE +
			L1_SCALE *
				((coefficients[at + 3 + c] as number) * y +
					(coefficients[at + 6 + c] as number) * z +
					(coefficients[at + 9 + c] as number) * x);
}

/**
 * The irradiance that a grid of `counts` probes gives a surface at world position `(px, py, pz)`
 * with unit normal `(nx, ny, nz)`, as the shader reads it. `origin` and `spacing` place the grid,
 * `coefficients` holds four RGB coefficients per probe, `validity` holds one number per probe and
 * `skyVisibility` as many as `skyFloats` says, and the sample point moves half a probe spacing along the normal, so light does
 * not leak across a wall. `work` holds at least 16 numbers, the interpolated channels. Writes four
 * numbers into `out`: the light of the coefficients, and the share of the environment's own light
 * that the sky gives, both weighted by the interpolated validity unless the grid is `live`. The caller multiplies the
 * environment's irradiance by the latter, so the sky needs no bake. The share weights the
 * interpolated sky visibility by the surface's tilt toward the sky above the horizon, because the
 * visibility counts the whole sphere and the irradiance covers one hemisphere. A `live` grid holds the
 * sky by direction and needs no such guess. A place outside the grid reads its nearest edge, where
 * the shader fades the grid out if its probes see the sky.
 */
export function sampleGrid(
	coefficients: Float32Array,
	validity: Float32Array,
	skyVisibility: Float32Array,
	counts: ProbeCounts,
	origin: ArrayLike<number>,
	spacing: ArrayLike<number>,
	px: number,
	py: number,
	pz: number,
	nx: number,
	ny: number,
	nz: number,
	work: Float32Array,
	out: Float32Array,
	live = false,
): void {
	// The sample point moves half a spacing along the normal, then clamps into the grid.
	const gx = clampGrid(
		(px - (origin[0] as number) + nx * (spacing[0] as number) * 0.5) / (spacing[0] as number),
		counts[0],
	);
	const gy = clampGrid(
		(py - (origin[1] as number) + ny * (spacing[1] as number) * 0.5) / (spacing[1] as number),
		counts[1],
	);
	const gz = clampGrid(
		(pz - (origin[2] as number) + nz * (spacing[2] as number) * 0.5) / (spacing[2] as number),
		counts[2],
	);
	const i0 = Math.floor(gx);
	const j0 = Math.floor(gy);
	const k0 = Math.floor(gz);
	const i1 = Math.min(i0 + 1, counts[0] - 1);
	const j1 = Math.min(j0 + 1, counts[1] - 1);
	const k1 = Math.min(k0 + 1, counts[2] - 1);
	const [fx, fy, fz] = [gx - i0, gy - j0, gz - k0];
	const at = (i: number, j: number, k: number) =>
		((k * counts[1] + j) * counts[0] + i) * PROBE_FLOATS;
	const where = (i: number, j: number, k: number) => (k * counts[1] + j) * counts[0] + i;
	// The eight probes' channels interpolate first: irradiance is linear in the coefficients, so
	// this gives the same light as interpolating its value at each of the eight.
	const masks = live ? 4 : 2;
	for (let c = 0; c < PROBE_FLOATS + masks; c++) {
		const read = (i: number, j: number, k: number) => {
			if (c < PROBE_FLOATS) return coefficients[at(i, j, k) + c] as number;
			const probe = where(i, j, k);
			if (live) return skyVisibility[probe * 4 + c - PROBE_FLOATS] as number;
			return (c === PROBE_FLOATS ? validity : skyVisibility)[probe] as number;
		};
		const x0 = mix(read(i0, j0, k0), read(i1, j0, k0), fx);
		const x1 = mix(read(i0, j1, k0), read(i1, j1, k0), fx);
		const x2 = mix(read(i0, j0, k1), read(i1, j0, k1), fx);
		const x3 = mix(read(i0, j1, k1), read(i1, j1, k1), fx);
		work[c] = mix(mix(x0, x1, fy), mix(x2, x3, fy), fz);
	}
	l1Irradiance(work, 0, nx, ny, nz, out);
	const first = work[PROBE_FLOATS] as number;
	const sky = work[PROBE_FLOATS + 1] as number;
	if (live) {
		for (let c = 0; c < 3; c++) out[c] = Math.max(0, out[c] as number);
		const toward =
			sky * ny + (work[PROBE_FLOATS + 2] as number) * nz + (work[PROBE_FLOATS + 3] as number) * nx;
		out[3] = Math.min(1, Math.max(0, first + toward));
		return;
	}
	for (let c = 0; c < 3; c++) out[c] = (out[c] as number) * first;
	// The visibility counts the whole sphere and the environment's irradiance the hemisphere around
	// the normal, so a surface that faces a sky above the horizon takes twice the share. The weight
	// fades as the sky wraps around the probe.
	const tilt = Math.min(1, 2 * (1 - sky));
	// The shader saturates the whole product, not its factor: a surface facing an open sky takes
	// twice the visibility, which can exceed one before the clamp, and that is what keeps a probe
	// that sees half the sphere from giving half the light.
	const share = Math.min(1, Math.max(0, sky * (1 + ny * tilt)));
	out[3] = first * share;
}

function mix(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function clampGrid(value: number, count: number): number {
	if (!(value > 0)) return 0;
	return value < count - 1 ? value : count - 1;
}

/** The axis along which a live grid's fixed bounce is packed, or `none` for the plain layout. */
export type ProbePackAxis = 'none' | 'x' | 'y' | 'z';

/** The GPU texels and packing axis of a probe grid. */
export interface ProbeLayout {
	readonly axis: ProbePackAxis;
	readonly width: number;
	readonly height: number;
	readonly depth: number;
}

/**
 * The layout of a probe grid's 3D texture. A plain grid keeps its four sub-volumes along z. A
 * live grid with fixed lamp and emissive bounce needs seven sub-volumes' worth of data, so it
 * packs a second block beside the first along the fitting axis that takes the least texels, or
 * seven sub-volumes along z when no side fits a second block.
 */
export function probeLayout(counts: ProbeCounts, fixed = false): ProbeLayout {
	const [nx, ny, nz] = counts;
	const stride = nz + 2;
	if (!fixed) {
		return { axis: 'none', width: nx, height: ny, depth: PROBE_SUBVOLUMES * stride };
	}
	const candidates: {
		axis: ProbePackAxis;
		width: number;
		height: number;
		depth: number;
		texels: number;
	}[] = [];
	if (4 * stride <= VOLUME_TEXELS && 2 * nx + 1 <= VOLUME_TEXELS)
		candidates.push({
			axis: 'x',
			width: 2 * nx + 1,
			height: ny,
			depth: 4 * stride,
			texels: (2 * nx + 1) * ny * 4 * stride,
		});
	if (4 * stride <= VOLUME_TEXELS && 2 * ny + 1 <= VOLUME_TEXELS)
		candidates.push({
			axis: 'y',
			width: nx,
			height: 2 * ny + 1,
			depth: 4 * stride,
			texels: nx * (2 * ny + 1) * 4 * stride,
		});
	if (7 * stride <= VOLUME_TEXELS)
		candidates.push({
			axis: 'z',
			width: nx,
			height: ny,
			depth: 7 * stride,
			texels: nx * ny * 7 * stride,
		});
	const best = candidates.sort((a, b) => a.texels - b.texels)[0];
	if (!best)
		throw new EngineError(
			'E1108',
			`bakeProbes() cannot pack the fixed lamp bounce of a live grid with ${nx} x ${ny} x ${nz} probes; a live grid with lamps or glowing surfaces needs an axis of 127 probes or fewer, or 34 along z. Use a larger spacing.`,
		);
	return { axis: best.axis, width: best.width, height: best.height, depth: best.depth };
}

/** The texels of the packed grid along each axis: `width`, `height` and `depth`. */
export function gridTexels(counts: ProbeCounts, fixed = false): [number, number, number] {
	const layout = probeLayout(counts, fixed);
	return [layout.width, layout.height, layout.depth];
}

/** The GPU bytes of a packed grid: 32 per probe in the plain layout, and the packed size otherwise. */
export function gridBytes(counts: ProbeCounts, fixed = false): number {
	const [w, h, d] = gridTexels(counts, fixed);
	return w * h * d * 8;
}

/**
 * Packs four RGB coefficients, a validity and a sky visibility per probe into the RGBA16F texels of
 * the grid's 3D texture: half floats in rows from the bottom up, slice after slice. The first texel
 * of a probe holds L0's red, green and blue and L1y's red, the first texel of the fourth sub-volume
 * holds the probe's validity and sky visibility, and the padding slices stay zero, so a filter
 * across one fades to no light instead of to a neighbour's coefficients.
 *
 * With `live`, the fourth sub-volume holds the sky that the probe sees in four numbers instead: its
 * share, and its direction along y, z and x.
 */
export function packProbes(
	counts: ProbeCounts,
	coefficients: Float32Array,
	validity: Float32Array,
	skyVisibility: Float32Array,
	texels: Uint16Array,
	toHalf: (value: number) => number,
	live = false,
	fixed?: Float32Array,
): void {
	const [nx, ny, nz] = counts;
	const stride = nz + 2;
	const layout = probeLayout(counts, fixed !== undefined);
	const [width, height] = [layout.width, layout.height];
	const set = (x: number, y: number, z: number, c: number, value: number) => {
		const texel = ((z * height + y) * width + x) * 4 + c;
		texels[texel] = toHalf(value);
	};
	for (let k = 0; k < nz; k++) {
		for (let j = 0; j < ny; j++) {
			for (let i = 0; i < nx; i++) {
				const probe = (k * ny + j) * nx + i;
				const at = probe * PROBE_FLOATS;
				for (let s = 0; s < PROBE_SUBVOLUMES - 1; s++) {
					for (let c = 0; c < 4; c++)
						set(i, j, s * stride + 1 + k, c, coefficients[at + s * 4 + c] as number);
				}
				const maskZ = 3 * stride + 1 + k;
				if (live) {
					for (let c = 0; c < 4; c++) set(i, j, maskZ, c, skyVisibility[probe * 4 + c] as number);
				} else {
					set(i, j, maskZ, 0, validity[probe] as number);
					set(i, j, maskZ, 1, skyVisibility[probe] as number);
				}
				if (fixed === undefined) continue;
				const fixedX = layout.axis === 'x' ? nx + 1 + i : i;
				const fixedY = layout.axis === 'y' ? ny + 1 + j : j;
				for (let s = 0; s < PROBE_SUBVOLUMES - 1; s++) {
					const z = layout.axis === 'z' ? (4 + s) * stride + 1 + k : s * stride + 1 + k;
					for (let c = 0; c < 4; c++) set(fixedX, fixedY, z, c, fixed[at + s * 4 + c] as number);
				}
			}
		}
	}
}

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
function checkCounts(call: string, counts: ArrayLike<number>): void {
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

/**
 * The options of `bakeProbes`: the box the probes cover, how fine they are, and where the light
 * comes from.
 *
 * @category api/environment
 */
export interface BakeProbesOptions {
	/** The box the probes cover, in the world. */
	box: { min: readonly [number, number, number]; max: readonly [number, number, number] };
	/**
	 * The distance between probes along each axis, in meters, or one number for every axis. The
	 * default is 2. The grid starts at the box's least corner and takes as many probes as fit the
	 * box at that spacing, at least two along each axis.
	 */
	spacing?: number | readonly [number, number, number];
	/** The directions cast from each probe: 8 to 1024, the default 64. */
	samples?: number;
	/**
	 * The layers whose objects the rays meet and whose local lights the bake counts, as a 32-bit
	 * mask like `Object3D.setLayers` takes. The default is layer 0. Put leaves, grass and what
	 * moves on other layers, so they shade no probe, and put a light on another layer so the bake
	 * leaves it out.
	 */
	layers?: number;
	/** How far a ray reaches before it counts as the sky, in meters. The default is the box's diagonal. */
	distance?: number;
	/**
	 * Bakes a bounce that follows the hour: the sun, the moon and the sky light it in each frame,
	 * with no new bake. Turn it on for every outdoor scene with a sun. The bake then lights the
	 * surroundings with a plain white sky and reads no `environment`. It casts more rays from each
	 * surface that a ray hits, so the bake takes several times as long. The default is false, for a scene that
	 * a fixed environment lights alone, such as a room.
	 */
	liveBounce?: boolean;
	/**
	 * The scene's environment: the light that a surface sends back when a ray hits it. Without
	 * one, and without `liveBounce`, the bake counts no bounce from the environment; lamps and
	 * glowing surfaces still add their own bounce. The sky itself never bakes, because the shader
	 * reads the environment's live light for it.
	 */
	environment?: Environment | null;
	/**
	 * The intensity and rotation that `scene.setEnvironment` got, so the bounce light matches the
	 * scene's. The defaults are those of `scene.setEnvironment`.
	 */
	environmentOptions?: EnvironmentOptions;
	/**
	 * The color a ray takes when it hits a surface, for the colored bounces: the surface sends
	 * back that share of the environment's light and the direct light of the scene's local lights
	 * at its normal, as a matte surface does. The bounce sees the whole sky, so the light of a hit
	 * has no occlusion of its own, unless `liveBounce` is on. The bake counts the direct light of
	 * the scene's visible point, spot, rectangle and tube lights on the bake's layers, with a
	 * visibility ray for every local light (the center of an area light) so a wall hides its
	 * bounce, and the constant emissive radiance of standard materials, using the hit part's
	 * material in a multi-part batch. A glowing surface counts only where a ray from the probe
	 * reaches its front face, so a wall hides it as well. `bounces` says how often that light goes
	 * on to the next surface.
	 * A ray whose hit has no color gives no reflected bounce light, so a scene without this bakes
	 * the probes' sky visibility, validity and the constant emissive radiance of its glowing
	 * surfaces. `normal` is reused from hit to hit, so copy what you keep, and return the same
	 * array each time where you can: the bake calls this for every hit.
	 *
	 * `fromSky` is true where the surface sends on the light that comes straight from the sky or the
	 * environment, and false for the light of lamps and of later bounces. Give a surface its true
	 * color where it is false, if its color for the sky also makes up for light that the bake does
	 * not see, such as light through leaves.
	 */
	albedo?: (
		object: QueryTarget | null,
		instance: number,
		normal: Float32Array,
		fromSky: boolean,
	) => readonly [number, number, number] | undefined;
	/**
	 * How many surfaces the baked light meets before it stops, 1 to 16, the default 8. The light of a
	 * pale wall then reaches the next wall, and goes on from there. The bake ends sooner, once a
	 * bounce adds less than a thousandth of the light. It needs `albedo`. In a bake without
	 * `liveBounce`, the environment's light bounces once and only the light of lamps and glowing
	 * surfaces goes on, because each hit there takes the whole sky, as if nothing hid any of it.
	 * With 1, the grid holds one bounce, and materials brighten their pale corners by a formula.
	 */
	bounces?: number;
	/**
	 * The light that a glowing surface sends out, in linear RGB, for a surface whose glow the bake
	 * cannot read by itself: a custom material, an `emissiveMap`, or a lamp that is dark during the
	 * bake. It takes the hit object, its row in an instance batch and the material of the hit part.
	 * Return undefined to keep what the bake reads, which is a standard material's constant
	 * `emissive`, and a color of zeros for no light.
	 */
	emissive?: (
		object: QueryTarget | null,
		instance: number,
		material: Material | undefined,
	) => readonly [number, number, number] | undefined;
	/**
	 * How far around a lamp surfaces let its light through, in meters, for a lamp that stands inside
	 * its own glass, cage or stone lantern. The default is 0: every surface between the lamp and a
	 * wall blocks it. A wall nearer to the lamp than this blocks nothing either.
	 */
	lampClearance?: number;
}

/**
 * A baked grid: its placement, the L1 coefficients of its probes, the two masks that the shader
 * reads beside them and, for a live grid, an optional fixed bounce.
 *
 * @category api/environment
 */
export class LightProbeGridData {
	/**
	 * The fixed bounce of the scene's lamps and glowing surfaces, four RGB coefficients per probe
	 * in the same order as `coefficients`, or undefined when there is none. A live grid keeps it
	 * beside the white-sky bounce, so the hour moves only the sky and sun part; a plain grid adds
	 * it to `coefficients`.
	 */
	fixedCoefficients: Float32Array | undefined;

	/**
	 * True where the coefficients hold the light of more than one bounce. The grid's texture carries
	 * it to the scene, and materials then take their ambient occlusion plain, without the formula
	 * that brightens pale corners: the grid holds that light already. A bake without `liveBounce`
	 * sets it only where no `environment` lit the surfaces, since that light bounces once there. Set
	 * it on a grid that another tool baked with every bounce.
	 */
	laterBounces = false;

	constructor(
		/** The grid's corner of least x, y and z. */
		readonly origin: Float32Array,
		/** The spacing between probes along each axis. */
		readonly spacing: Float32Array,
		/** The probes along each axis. */
		readonly counts: [number, number, number],
		/** Four RGB coefficients per probe, of the light that its surroundings bounce back. */
		readonly coefficients: Float32Array,
		/**
		 * One number per probe: 1 where the probe stands in open space and 0 where geometry
		 * encloses it. A probe with 0 gives no light, which keeps it from leaking through the
		 * wall around it. With `liveBounce` it gives the light of the open probes around it.
		 */
		readonly validity: Float32Array,
		/**
		 * One number per probe: the share of the sky that its rays reached, 0 to 1. With
		 * `liveBounce`, four numbers per probe: that share, then how far the sky it sees leans
		 * along y, z and x.
		 */
		readonly skyVisibility: Float32Array,
		/**
		 * True where the coefficients hold the bounce of a plain white sky, which the live sky and
		 * the scene's directional lights color. The grid's texture carries it to the scene.
		 */
		readonly liveBounce = false,
		fixedCoefficients: Float32Array | undefined = undefined,
	) {
		if (!liveBounce && fixedCoefficients !== undefined)
			throw new Error(
				'a plain light probe grid has no fixed coefficients; fixed bounce needs liveBounce',
			);
		this.fixedCoefficients = fixedCoefficients;
	}

	/**
	 * @internal True for a bake whose box holds probes in open space and none of them sees the sky.
	 * The bake may put its last probes past the box, on the far side of a wall, and what those see
	 * says nothing about the room.
	 */
	closed = false;

	/** @internal The numbers of the grid's texture. */
	texels(): Uint16Array {
		if (!this.liveBounce && this.fixedCoefficients !== undefined)
			throw new Error(
				'a plain light probe grid has no fixed coefficients; fixed bounce needs liveBounce',
			);
		const [width, height, depth] = gridTexels(this.counts, this.fixedCoefficients !== undefined);
		const texels = new Uint16Array(width * height * depth * 4);
		packProbes(
			this.counts,
			this.coefficients,
			this.validity,
			this.skyVisibility,
			texels,
			toHalfFloat,
			this.liveBounce,
			this.fixedCoefficients,
		);
		return texels;
	}

	/**
	 * The `rgba16float` 3D texture that `scene.setLightProbeGrid` takes. The texture keeps the grid
	 * in memory, and fills itself from it again after the browser takes the GPU away.
	 */
	toTexture(textures: Textures): Texture {
		const call = 'LightProbeGridData.toTexture';
		if (!this.liveBounce && this.fixedCoefficients !== undefined)
			throw new Error(
				'a plain light probe grid has no fixed coefficients; fixed bounce needs liveBounce',
			);
		const [width, height, depth] = gridTexels(this.counts, this.fixedCoefficients !== undefined);
		const texture = textures.fromVolumeData(
			width,
			height,
			depth,
			'rgba16float',
			this.texels(),
			call,
		);
		textures.remakesWith(texture, () => textures.setData(texture, this.texels(), call));
		texture.liveBounce = this.liveBounce;
		texture.laterBounces = this.laterBounces;
		const each = skyFloats(this.liveBounce);
		texture.seesSky =
			!this.closed && this.skyVisibility.some((value, at) => at % each === 0 && value > 0);
		return texture;
	}
}

// The constants of the real spherical harmonics of the first two bands, in three.js's order.
const Y00 = 0.282095;
const Y1 = 0.488603;

/**
 * The irradiance at a surface of unit normal `(x, y, z)` from nine RGB coefficients of radiance,
 * into `out`, as the shader's `sh_irradiance`.
 */
function shIrradiance(sh: Float32Array, x: number, y: number, z: number, out: Float32Array): void {
	for (let c = 0; c < 3; c++)
		out[c] =
			(sh[c] as number) * L0_SCALE +
			L1_SCALE *
				((sh[3 + c] as number) * y + (sh[6 + c] as number) * z + (sh[9 + c] as number) * x) +
			2 *
				0.429043 *
				((sh[12 + c] as number) * x * y +
					(sh[15 + c] as number) * y * z +
					(sh[21 + c] as number) * x * z) +
			(sh[18 + c] as number) * (0.743125 * z * z - 0.247708) +
			(sh[24 + c] as number) * 0.429043 * (x * x - y * y);
}

/**
 * The rows that turn a direction in the world back into the environment map's own, for Euler
 * angles in the order X, Y, Z: the same matrix as the renderer gives the shaders' `map_direction`.
 */
function inverseRotation(rotation: readonly [number, number, number], out: Float32Array): void {
	const a = Math.cos(rotation[0]);
	const b = Math.sin(rotation[0]);
	const c = Math.cos(rotation[1]);
	const d = Math.sin(rotation[1]);
	const e = Math.cos(rotation[2]);
	const f = Math.sin(rotation[2]);
	out.set([
		c * e,
		a * f + b * e * d,
		b * f - a * e * d,
		-c * f,
		a * e - b * f * d,
		b * e + a * f * d,
		d,
		-b * c,
		a * c,
	]);
}

/** The rays toward the sky from each surface that a ray of a live bounce's bake hits. */
const SKY_RAYS = 8;
/** How far those rays start above the surface, in meters, so they do not meet it again. */
const SKY_RAY_LIFT = 0.01;
/** How far a lamp's shadow ray starts above the hit surface, in meters. */
const SHADOW_RAY_LIFT = 0.005;
/** How much nearer than the lamp an occluder must lie for a shadow ray to count it. */
const SHADOW_RAY_GAP = 0.001;

/** The bounces that a bake follows unless it is told, and the most that it takes. */
const BOUNCES = 8;
const MOST_BOUNCES = 16;
/** The share of the grid's light under which another bounce no longer shows, so the bake ends. */
const LEAST_BOUNCE = 1e-3;

/** A local light as the probe bake reads it, with its color already multiplied by its intensity. */
export interface ProbeLamp {
	readonly kind: number;
	readonly color: readonly [number, number, number];
	readonly position: readonly [number, number, number];
	readonly forward: readonly [number, number, number];
	readonly xAxis: readonly [number, number, number];
	readonly yAxis: readonly [number, number, number];
	readonly range: number;
	readonly decay: number;
	readonly angle: number;
	readonly penumbra: number;
	readonly width: number;
	readonly height: number;
	readonly radius: number;
}

/** A small vector helper, kept local so the bake's hot loops do not depend on engine math objects. */
type Vec3 = [number, number, number];

function unitOr(x: number, y: number, z: number, fallback: Vec3): Vec3 {
	const length = Math.hypot(x, y, z);
	return length > 1e-12 ? [x / length, y / length, z / length] : [...fallback];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function anyPerpendicular(v: Vec3): Vec3 {
	const other: Vec3 = Math.abs(v[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
	return unitOr(...cross3(v, other), [1, 0, 0]);
}

/** The irradiance at a hit, from one local light, as the shader's lighting gives it. */
export function lampIrradiance(
	lamp: ProbeLamp,
	px: number,
	py: number,
	pz: number,
	nx: number,
	ny: number,
	nz: number,
	out: Float32Array,
): boolean {
	const [lx, ly, lz] = lamp.position;
	const tx = lx - px;
	const ty = ly - py;
	const tz = lz - pz;
	if (lamp.kind === LIGHT_KIND_POINT || lamp.kind === LIGHT_KIND_SPOT) {
		const distance = Math.hypot(tx, ty, tz);
		if (!(distance > 1e-6) || (lamp.range > 0 && distance >= lamp.range)) return false;
		const ndl = (nx * tx + ny * ty + nz * tz) / distance;
		if (!(ndl > 0)) return false;
		let falloff = 1 / Math.max(distance ** lamp.decay, 0.01);
		if (lamp.range > 0) {
			const ratio2 = (distance / lamp.range) ** 2;
			const window = Math.max(0, 1 - ratio2 * ratio2);
			falloff *= window * window;
		}
		let cone = 1;
		if (lamp.kind === LIGHT_KIND_SPOT) {
			const [fx, fy, fz] = lamp.forward;
			const cos = -(tx * fx + ty * fy + tz * fz) / distance;
			const coneCos = Math.cos(lamp.angle);
			if (cos < coneCos) return false;
			const penumbraCos = Math.cos(lamp.angle * (1 - lamp.penumbra));
			if (penumbraCos > coneCos) {
				const k = Math.min(1, Math.max(0, (cos - coneCos) / (penumbraCos - coneCos)));
				cone = k * k * (3 - 2 * k);
			}
		}
		const scale = ndl * falloff * cone;
		let lit = false;
		for (let c = 0; c < 3; c++) {
			out[c] = (lamp.color[c] as number) * scale;
			lit ||= (out[c] as number) > 0;
		}
		return lit;
	}
	if (lamp.kind !== LIGHT_KIND_RECT && lamp.kind !== LIGHT_KIND_TUBE) return false;
	const toward: Vec3 = [tx, ty, tz];
	const gap = Math.hypot(tx, ty, tz);
	if (!(gap > 1e-6) || !(lamp.range > 0) || gap >= lamp.range) return false;
	let halfWidth: Vec3;
	let halfHeight: Vec3;
	if (lamp.kind === LIGHT_KIND_RECT) {
		halfWidth = lamp.xAxis.map((v) => v * 0.5 * lamp.width) as Vec3;
		halfHeight = lamp.yAxis.map((v) => v * 0.5 * lamp.height) as Vec3;
	} else {
		halfWidth = lamp.forward.map((v) => v * 0.5 * lamp.width) as Vec3;
		const across = cross3(toward, halfWidth);
		const acrossLength = Math.hypot(...across);
		const axis = unitOr(...halfWidth, [0, 0, 1]);
		const side =
			acrossLength > 1e-6 ? (across.map((v) => v / acrossLength) as Vec3) : anyPerpendicular(axis);
		halfHeight = side.map((v) => v * lamp.radius) as Vec3;
	}
	const corners: [Vec3, Vec3, Vec3, Vec3] = [
		[
			toward[0] + halfWidth[0] - halfHeight[0],
			toward[1] + halfWidth[1] - halfHeight[1],
			toward[2] + halfWidth[2] - halfHeight[2],
		],
		[
			toward[0] - halfWidth[0] - halfHeight[0],
			toward[1] - halfWidth[1] - halfHeight[1],
			toward[2] - halfWidth[2] - halfHeight[2],
		],
		[
			toward[0] - halfWidth[0] + halfHeight[0],
			toward[1] - halfWidth[1] + halfHeight[1],
			toward[2] - halfWidth[2] + halfHeight[2],
		],
		[
			toward[0] + halfWidth[0] + halfHeight[0],
			toward[1] + halfWidth[1] + halfHeight[1],
			toward[2] + halfWidth[2] + halfHeight[2],
		],
	];
	const edge0: Vec3 = [
		corners[1][0] - corners[0][0],
		corners[1][1] - corners[0][1],
		corners[1][2] - corners[0][2],
	];
	const edge1: Vec3 = [
		corners[3][0] - corners[0][0],
		corners[3][1] - corners[0][1],
		corners[3][2] - corners[0][2],
	];
	if (dot3(cross3(edge0, edge1), corners[0]) > 0) return false;
	const normal: Vec3 = [nx, ny, nz];
	const first = anyPerpendicular(normal);
	const second = cross3(normal, first).map((v) => -v) as Vec3;
	const frame: Vec3[] = corners.map((c) => [dot3(first, c), dot3(second, c), dot3(normal, c)]);
	const qff = quadFormFactor(frame);
	const ratio2 = (gap / lamp.range) ** 2;
	const window = Math.max(0, 1 - ratio2 * ratio2);
	const scale = Math.PI * window * window * qff;
	let lit = false;
	for (let c = 0; c < 3; c++) {
		out[c] = (lamp.color[c] as number) * scale;
		lit ||= (out[c] as number) > 0;
	}
	return lit;
}

/** The vector form factor of one edge of a polygon on the unit sphere. */
function edgeFormFactor(a: Vec3, b: Vec3): Vec3 {
	const x = dot3(a, b);
	const y = Math.abs(x);
	const p = 0.8543985 + (0.4965155 + 0.0145206 * y) * y;
	const q = 3.417594 + (4.1616724 + y) * y;
	const v = p / q;
	const thetaSin = x > 0 ? v : 0.5 / Math.sqrt(Math.max(1 - x * x, 1e-7)) - v;
	return cross3(a, b).map((value) => value * thetaSin) as Vec3;
}

/** The integral of a clamped cosine over a quad around +Z, as the area lights' shader gives it. */
function quadFormFactor(corners: readonly Vec3[]): number {
	const unit = corners.map(([x, y, z]) => unitOr(x, y, z, [0, 0, 1]));
	let sum: Vec3 = [0, 0, 0];
	for (let i = 0; i < 4; i++) {
		const edge = edgeFormFactor(unit[i] as Vec3, unit[(i + 1) & 3] as Vec3);
		sum = [sum[0] + edge[0], sum[1] + edge[1], sum[2] + edge[2]];
	}
	const size = Math.hypot(...sum);
	return Math.max((size * size + sum[2]) / (size + 1), 0);
}

/** The material that a ray hit draws with: a mesh's material, or the batch's material of its hit part. */
export function targetMaterial(object: QueryTarget | null, part = 0): Material | undefined {
	if (!object) return undefined;
	if ((object as { lightingRole?: number }).lightingRole === LIGHTING_MESH) {
		return (object as { material?: Material }).material;
	}
	const materials = (object as { uses?: { materials?: readonly Material[] } }).uses?.materials;
	if (!materials || part < 0 || part >= materials.length) return undefined;
	return materials[part];
}

/** Reads a material's constant emissive radiance in linear RGB, or returns false. */
export function materialEmissive(material: Material | undefined, out: Float32Array): boolean {
	if (!material?.mapState || !material.live || material.mapState.options.emissiveMap !== undefined)
		return false;
	const { core } = material;
	const address = core.glue.materialRow(material.id);
	if (address === 0) return false;
	const heap = core.heap(Float32Array);
	const row = address >>> 2;
	const intensity = heap[row + MATERIAL_PARAM_EMISSIVE_INTENSITY] as number;
	let lit = false;
	for (let c = 0; c < 3; c++) {
		const value = (heap[row + MATERIAL_PARAM_EMISSIVE + c] as number) * intensity;
		out[c] = Number.isFinite(value) ? value : 0;
		lit ||= (out[c] as number) > 0;
	}
	return lit;
}

/** Reads a scene light for the probe bake, or returns undefined for a kind it does not count. */
export function probeLamp(light: Light, matrix: Float64Array): ProbeLamp | undefined {
	if (light.destroyedFrame !== -1 || (light.flags & FLAG_VISIBLE) === 0) return undefined;
	const kind = light.lightKind;
	if (
		kind !== LIGHT_KIND_POINT &&
		kind !== LIGHT_KIND_SPOT &&
		kind !== LIGHT_KIND_RECT &&
		kind !== LIGHT_KIND_TUBE
	)
		return undefined;
	const numbers = light.numbers;
	const intensity = numbers[LIGHT_VALUE_INTENSITY] as number;
	if (!(intensity > 0) || typeof light.getWorldMatrix !== 'function') return undefined;
	light.getWorldMatrix(matrix);
	const position: Vec3 = [matrix[12] as number, matrix[13] as number, matrix[14] as number];
	const z = unitOr(matrix[8] as number, matrix[9] as number, matrix[10] as number, [0, 0, 1]);
	const xRaw: Vec3 = [matrix[0] as number, matrix[1] as number, matrix[2] as number];
	const along = dot3(xRaw, z);
	const x = unitOr(
		xRaw[0] - along * z[0],
		xRaw[1] - along * z[1],
		xRaw[2] - along * z[2],
		[1, 0, 0],
	);
	const y = cross3(z, x);
	const color: [number, number, number] = [
		(light.linear[0] as number) * intensity,
		(light.linear[1] as number) * intensity,
		(light.linear[2] as number) * intensity,
	];
	if (!(color[0] > 0 || color[1] > 0 || color[2] > 0)) return undefined;
	const range = numbers[LIGHT_VALUE_RANGE] as number;
	if (!(range > 0)) return undefined;
	return {
		kind,
		color,
		position,
		forward: [-z[0], -z[1], -z[2]],
		xAxis: x,
		yAxis: y,
		range,
		decay: numbers[LIGHT_VALUE_DECAY] as number,
		angle: numbers[LIGHT_VALUE_ANGLE] as number,
		penumbra: numbers[LIGHT_VALUE_PENUMBRA] as number,
		width: numbers[LIGHT_VALUE_WIDTH] as number,
		height: numbers[LIGHT_VALUE_HEIGHT] as number,
		radius: numbers[LIGHT_VALUE_RADIUS] as number,
	};
}

/**
 * A progressive bake of a light probe grid: `step` bakes the next probes and `finish` gives the
 * grid. Bake a few probes a frame from `onUpdate`, so a loading screen can show progress, or call
 * `finish` once.
 *
 * @category api/environment
 */
export class ProbeBake {
	/** The grid, filled probe by probe. */
	readonly grid: LightProbeGridData;
	/** How many probes the grid holds. */
	readonly total: number;
	private readonly samples: number;
	private readonly distance: number;
	private readonly directions: Float32Array;
	private readonly rays: Float32Array;
	private readonly distances: Float32Array;
	private readonly points: Float32Array;
	private readonly normals: Float32Array;
	private readonly objects: (QueryTarget | null)[];
	private readonly instances: Int32Array;
	private readonly parts: Int32Array;
	private readonly hits: RaycastBatchHits;
	/** 1 for each ray that met the back of a surface, which means geometry encloses the probe. */
	private readonly backFacing: Uint8Array;
	private readonly sky: Float32Array | null;
	private readonly intensity: number;
	/** The rows that turn a world direction into the environment map's. */
	private readonly turn = new Float32Array(9);
	private readonly rayOptions: { maxDistance: number; layers?: number };
	/** The hit normal that the albedo callback reads, reused from hit to hit. */
	private readonly hitNormal = new Float32Array(3);
	/** The neighbours of the probe that the fill reads, reused from probe to probe. */
	private readonly near = new Uint32Array(6);
	/** How many surfaces the light meets, and the bounce that the bake is on, from 1. */
	private readonly bounces: number;
	private bounce = 1;
	/** The light of the last bounce, and the next bounce as the probes gather it, for each block. */
	private waves: Wave[] = [];
	/** Whether the grid's light ends past its box, as the shader fades it. */
	private fades = false;
	/** The light of the last bounce at a hit. */
	private readonly arriving = new Float32Array(3);
	/** The neighbours that the fill's queue reads, kept apart from the list that a visit writes. */
	private readonly around = new Uint32Array(6);
	/** The rays from the hits of a live bounce toward the sky, and what they met. */
	private readonly skyRays: Float32Array | undefined;
	private readonly skyHits: RaycastBatchHits | undefined;
	private readonly skyFaces: Uint8Array | undefined;
	/** The scene's local lights, as the bake reads them. */
	private readonly lamps: ProbeLamp[] = [];
	private lampsRead = false;
	/** The number of local lights whose visibility the bake tests from each front hit. */
	private shadowCount = 0;
	private shadowRays: Float32Array | undefined;
	private shadowDistances: Float32Array | undefined;
	private shadowFaces: Uint8Array | undefined;
	private shadowSlots: Int32Array | undefined;
	private readonly shadowRayOptions: { layers?: number };
	/** How near its lamp a surface lets the lamp's light through. */
	private readonly clearance: number;
	/** The fixed bounce of lamps and glowing surfaces, beside the environment's, made lazily. */
	private fixed: Float32Array | undefined;
	/** Scratch arrays for the hit's material and lamp light. */
	private readonly emitted = new Float32Array(3);
	private readonly lampLight = new Float32Array(3);
	private readonly lampMatrix = new Float64Array(16);
	/** The probes along each axis that stand inside the box. */
	private readonly inside: [number, number, number] = [0, 0, 0];
	/** Whether a probe inside the box stands in open space, and whether one there sees the sky. */
	private insideOpen = false;
	private insideSky = false;
	private next = 0;
	private filled = false;
	/** True once a ray met a surface. A bake whose rays all miss is empty, which is a mistake. */
	private met = false;

	/** @internal */
	constructor(
		private readonly scene: Scene,
		private readonly options: BakeProbesOptions,
	) {
		const min = options.box.min;
		const max = options.box.max;
		const step = options.spacing ?? 2;
		const per = typeof step === 'number' ? [step, step, step] : step;
		const spacing = new Float32Array(3);
		const counts = [FEWEST_PROBES, FEWEST_PROBES, FEWEST_PROBES];
		let diagonal = 0;
		for (let k = 0; k < 3; k++) {
			const span = Math.max((max[k] as number) - (min[k] as number), 0.01);
			spacing[k] = Math.max(per[k] as number, 0.01);
			counts[k] = Math.max(FEWEST_PROBES, Math.round(span / (spacing[k] as number)) + 1);
			// The margin keeps a probe on the box's own side inside it, whatever the division rounds to.
			this.inside[k] = Math.floor(span / (spacing[k] as number) + 1e-3) + 1;
			diagonal += span * span;
		}
		const shown = counts as ProbeCounts;
		if (DEV) {
			checkCounts('bakeProbes', shown);
			checkBake(options);
		}
		this.bounces = options.albedo ? (options.bounces ?? BOUNCES) : 1;
		this.samples = Math.max(8, Math.min(options.samples ?? 64, 1024));
		this.distance = options.distance ?? (Math.sqrt(diagonal) || 1);
		this.total = shown[0] * shown[1] * shown[2];
		this.grid = new LightProbeGridData(
			new Float32Array([min[0] as number, min[1] as number, min[2] as number]),
			spacing,
			shown,
			new Float32Array(this.total * PROBE_FLOATS),
			new Float32Array(this.total).fill(1),
			new Float32Array(this.total * skyFloats(options.liveBounce === true)),
			options.liveBounce === true,
		);
		if (options.liveBounce && options.albedo) {
			const count = this.samples * SKY_RAYS;
			this.skyRays = new Float32Array(count * 6);
			this.skyHits = { distances: new Float32Array(count) };
			this.skyFaces = new Uint8Array(count);
		}
		this.directions = new Float32Array(this.samples * 3);
		fibonacciDirections(this.samples, this.directions);
		this.rays = new Float32Array(this.samples * 6);
		this.distances = new Float32Array(this.samples);
		this.points = new Float32Array(this.samples * 3);
		this.normals = new Float32Array(this.samples * 3);
		this.objects = new Array<QueryTarget | null>(this.samples).fill(null);
		this.instances = new Int32Array(this.samples);
		this.parts = new Int32Array(this.samples);
		this.backFacing = new Uint8Array(this.samples);
		this.hits = {
			distances: this.distances,
			objects: this.objects,
			instances: this.instances,
			parts: this.parts,
			points: this.points,
			normals: this.normals,
		};
		this.sky = options.environment ? options.environment.sh : null;
		this.intensity = options.environmentOptions?.intensity ?? 1;
		inverseRotation(options.environmentOptions?.rotation ?? [0, 0, 0], this.turn);
		this.rayOptions = { maxDistance: this.distance, layers: options.layers };
		this.shadowRayOptions = { layers: options.layers };
		this.clearance = options.lampClearance ?? 0;
	}

	/**
	 * How much of the bake is done, from 0 to `total`. It reaches `total` when the grid is whole,
	 * with its later bounces.
	 */
	get done(): number {
		if (this.filled) return this.total;
		const work = (this.bounce - 1) * this.total + this.next;
		return Math.min(Math.floor(work / this.bounces), this.total - 1);
	}

	/**
	 * Bakes one bounce of light for up to `budget` probes. Returns true when the grid holds every
	 * bounce for every probe.
	 */
	step(budget = 4): boolean {
		for (let n = 0; n < budget && !this.filled; n++) {
			if (this.bounce === 1) this.bakeProbe(this.next++);
			else {
				// A probe that geometry encloses takes the light of the probes around it, and casts no ray.
				while (this.next < this.total && this.grid.validity[this.next] === 0) this.next++;
				if (this.next < this.total) this.gatherProbe(this.next++);
			}
			if (this.next === this.total) this.endBounce();
		}
		return this.filled;
	}

	/** Bakes every remaining probe and bounce, and returns the grid. */
	finish(): LightProbeGridData {
		while (!this.step(64));
		return this.grid;
	}

	/** Ends a bounce of every probe: starts the next one, or completes the grid. */
	private endBounce(): void {
		const { grid } = this;
		const live = grid.liveBounce;
		this.next = 0;
		if (this.bounce === 1) {
			if (DEV && !this.met)
				raiseWarning(
					'W1450',
					'bakeProbes() met no surface with any ray, so the grid is empty. Create the objects before the bake, and check its box, distance and layers.',
				);
			grid.closed = this.insideOpen && !this.insideSky;
			const each = skyFloats(live);
			this.fades =
				!grid.closed && grid.skyVisibility.some((value, at) => at % each === 0 && value > 0);
			this.fill(grid.skyVisibility, each);
			this.fill(grid.coefficients, PROBE_FLOATS);
			if (this.fixed) this.fill(this.fixed, PROBE_FLOATS);
			if (this.bounces > 1) {
				// Each hit of a plain bake takes the whole sky, so only its lamps' light goes on.
				const blocks = [live ? grid.coefficients : undefined, this.fixed];
				// So a plain grid that also holds the environment's bounce keeps its corners' fit.
				const every = live || grid.coefficients.every((value) => value === 0);
				for (const whole of blocks)
					if (whole?.some((value) => value !== 0)) {
						this.waves.push({ whole, last: whole.slice(), next: new Float32Array(whole.length) });
						grid.laterBounces = every;
					}
			}
		} else {
			let grows = false;
			for (const wave of this.waves) {
				const { whole, last, next } = wave;
				this.fill(next, PROBE_FLOATS);
				let added = 0;
				let held = 0;
				for (let at = 0; at < whole.length; at++) {
					whole[at] = (whole[at] as number) + (next[at] as number);
					// The first three numbers of a probe hold the light from all around it.
					if (at % PROBE_FLOATS >= 3) continue;
					added += next[at] as number;
					held += whole[at] as number;
				}
				grows ||= added > held * LEAST_BOUNCE;
				wave.last = next;
				wave.next = last.fill(0);
			}
			if (!grows) this.waves = [];
		}
		if (this.waves.length > 0 && this.bounce < this.bounces) {
			this.bounce++;
			return;
		}
		this.waves = [];
		if (live) grid.fixedCoefficients = this.fixed;
		else if (this.fixed)
			for (let at = 0; at < this.fixed.length; at++)
				grid.coefficients[at] = (grid.coefficients[at] as number) + (this.fixed[at] as number);
		this.filled = true;
	}

	private readLamps(): void {
		this.lampsRead = true;
		const lights = (this.scene as { litLights?: Iterable<Light> }).litLights;
		if (!lights) return;
		const layers = this.options.layers ?? LAYERS_DEFAULT;
		for (const light of lights) {
			if (((light.layerMask ?? LAYERS_DEFAULT) & layers) === 0) continue;
			const lamp = probeLamp(light, this.lampMatrix);
			if (lamp) this.lamps.push(lamp);
		}
		this.shadowCount = this.lamps.length;
		if (this.shadowCount === 0 || !this.options.albedo) return;
		const slots = this.samples * this.shadowCount;
		this.shadowRays = new Float32Array(slots * 6);
		this.shadowDistances = new Float32Array(slots);
		this.shadowFaces = new Uint8Array(slots);
		this.shadowSlots = new Int32Array(slots);
	}

	/**
	 * The array a fixed lamp or emissive bounce goes into. A plain grid adds it to its coefficients
	 * once the bake ends, since the light of its environment bounces no further.
	 */
	private fixedTarget(): Float32Array {
		if (!this.fixed) {
			if (this.grid.liveBounce) probeLayout(this.grid.counts, true);
			this.fixed = new Float32Array(this.total * PROBE_FLOATS);
		}
		return this.fixed;
	}

	/** Adds RGB radiance from a direction to one probe's four L1 coefficients, in the shader's order. */
	private addRadiance(
		target: Float32Array,
		at: number,
		red: number,
		green: number,
		blue: number,
		dx: number,
		dy: number,
		dz: number,
		scale: number,
	): void {
		target[at] = (target[at] as number) + red * Y00 * scale;
		target[at + 1] = (target[at + 1] as number) + green * Y00 * scale;
		target[at + 2] = (target[at + 2] as number) + blue * Y00 * scale;
		const y1 = dy * Y1 * scale;
		const z1 = dz * Y1 * scale;
		const x1 = dx * Y1 * scale;
		target[at + 3] = (target[at + 3] as number) + red * y1;
		target[at + 4] = (target[at + 4] as number) + green * y1;
		target[at + 5] = (target[at + 5] as number) + blue * y1;
		target[at + 6] = (target[at + 6] as number) + red * z1;
		target[at + 7] = (target[at + 7] as number) + green * z1;
		target[at + 8] = (target[at + 8] as number) + blue * z1;
		target[at + 9] = (target[at + 9] as number) + red * x1;
		target[at + 10] = (target[at + 10] as number) + green * x1;
		target[at + 11] = (target[at + 11] as number) + blue * x1;
	}

	/**
	 * Casts a visibility ray from each front hit toward every local light, to the center of an area
	 * light, into one batch for the probe. A hit before the lamp stops that lamp's light there.
	 */
	private castShadowRays(): void {
		const slots = this.shadowSlots as Int32Array;
		slots.fill(-1);
		const rays = this.shadowRays as Float32Array;
		const countLamps = this.shadowCount;
		const { distances, points, normals, backFacing, lamps } = this;
		let count = 0;
		for (let s = 0; s < this.samples; s++) {
			if ((distances[s] as number) < 0 || backFacing[s] !== 0) continue;
			const px = points[s * 3] as number;
			const py = points[s * 3 + 1] as number;
			const pz = points[s * 3 + 2] as number;
			const nx = normals[s * 3] as number;
			const ny = normals[s * 3 + 1] as number;
			const nz = normals[s * 3 + 2] as number;
			const ox = px + nx * SHADOW_RAY_LIFT;
			const oy = py + ny * SHADOW_RAY_LIFT;
			const oz = pz + nz * SHADOW_RAY_LIFT;
			for (let k = 0; k < countLamps; k++) {
				const lamp = lamps[k] as ProbeLamp;
				const hx = lamp.position[0] - px;
				const hy = lamp.position[1] - py;
				const hz = lamp.position[2] - pz;
				if (!(Math.hypot(hx, hy, hz) < lamp.range)) continue;
				const area = lamp.kind === LIGHT_KIND_RECT || lamp.kind === LIGHT_KIND_TUBE;
				if (!area && nx * hx + ny * hy + nz * hz <= 0) continue;
				const tx = lamp.position[0] - ox;
				const ty = lamp.position[1] - oy;
				const tz = lamp.position[2] - oz;
				const distance = Math.hypot(tx, ty, tz);
				if (!(distance > 1e-4)) continue;
				const at = count * 6;
				rays[at] = ox;
				rays[at + 1] = oy;
				rays[at + 2] = oz;
				rays[at + 3] = tx / distance;
				rays[at + 4] = ty / distance;
				rays[at + 5] = tz / distance;
				slots[s * countLamps + k] = count++;
			}
		}
		if (count === 0) return;
		const hits: RaycastBatchHits = {
			distances: (this.shadowDistances as Float32Array).subarray(0, count),
		};
		this.scene.raycastBatchFaces(
			rays.subarray(0, count * 6),
			this.shadowRayOptions,
			hits,
			(this.shadowFaces as Uint8Array).subarray(0, count),
		);
	}

	/** Casts the `samples` rays of probe `index`, the same ones in every bounce. */
	private castRays(index: number): void {
		const { origin, spacing, counts } = this.grid;
		const columns = counts[0];
		const rows = counts[1];
		const x = (origin[0] as number) + (index % columns) * (spacing[0] as number);
		const y = (origin[1] as number) + (Math.floor(index / columns) % rows) * (spacing[1] as number);
		const z = (origin[2] as number) + Math.floor(index / (columns * rows)) * (spacing[2] as number);
		const { rays, directions } = this;
		for (let s = 0; s < this.samples; s++) {
			rays[s * 6] = x;
			rays[s * 6 + 1] = y;
			rays[s * 6 + 2] = z;
			rays[s * 6 + 3] = directions[s * 3] as number;
			rays[s * 6 + 4] = directions[s * 3 + 1] as number;
			rays[s * 6 + 5] = directions[s * 3 + 2] as number;
		}
		// Both faces are tested, so a ray from inside a wall meets the back of the wall and says so.
		this.scene.raycastBatchFaces(rays, this.rayOptions, this.hits, this.backFacing);
	}

	/**
	 * Adds one more bounce to probe `index`: each surface that its rays hit sends back the light that
	 * the last bounce put on it, which the grid's own probes give there, as they give it to a pixel.
	 */
	private gatherProbe(index: number): void {
		const albedoOf = this.options.albedo as NonNullable<BakeProbesOptions['albedo']>;
		const { directions, normals, points, hitNormal, arriving, grid } = this;
		const at = index * PROBE_FLOATS;
		const scale = (4 * Math.PI) / this.samples;
		this.castRays(index);
		for (let s = 0; s < this.samples; s++) {
			if ((this.distances[s] as number) < 0 || this.backFacing[s] !== 0) continue;
			const nx = normals[s * 3] as number;
			const ny = normals[s * 3 + 1] as number;
			const nz = normals[s * 3 + 2] as number;
			hitNormal[0] = nx;
			hitNormal[1] = ny;
			hitNormal[2] = nz;
			const albedo = albedoOf(
				this.objects[s] as QueryTarget | null,
				this.instances[s] as number,
				hitNormal,
				false,
			);
			if (!albedo) continue;
			const px = points[s * 3] as number;
			const py = points[s * 3 + 1] as number;
			const pz = points[s * 3 + 2] as number;
			for (const { last, next } of this.waves) {
				if (!gridBounce(grid, last, this.fades, px, py, pz, nx, ny, nz, arriving)) continue;
				// A surface sends back no more than it takes, or the light would grow with each bounce.
				this.addRadiance(
					next,
					at,
					(Math.min(albedo[0] as number, 1) * (arriving[0] as number)) / Math.PI,
					(Math.min(albedo[1] as number, 1) * (arriving[1] as number)) / Math.PI,
					(Math.min(albedo[2] as number, 1) * (arriving[2] as number)) / Math.PI,
					directions[s * 3] as number,
					directions[s * 3 + 1] as number,
					directions[s * 3 + 2] as number,
					scale,
				);
			}
		}
	}

	/** Reads the light that the hit surface of ray `s` sends out by itself, or returns false. */
	private glow(object: QueryTarget | null, s: number): boolean {
		const { emitted } = this;
		const material = targetMaterial(object, this.parts[s] as number);
		const told = this.options.emissive?.(object, this.instances[s] as number, material);
		if (!told) return materialEmissive(material, emitted);
		emitted[0] = told[0];
		emitted[1] = told[1];
		emitted[2] = told[2];
		return told[0] > 0 || told[1] > 0 || told[2] > 0;
	}

	/**
	 * Casts `samples` rays from probe `index`, adds the light that their surfaces bounce to its
	 * coefficients, and records how much sky it sees and whether geometry encloses it.
	 */
	private bakeProbe(index: number): void {
		const { counts, coefficients, validity, skyVisibility } = this.grid;
		const columns = counts[0];
		const rows = counts[1];
		const column = index % columns;
		const row = Math.floor(index / columns) % rows;
		const layer = Math.floor(index / (columns * rows));
		const { directions, backFacing } = this;
		this.castRays(index);
		if (!this.lampsRead) this.readLamps();
		const at = index * PROBE_FLOATS;
		// Monte Carlo projection over the whole sphere: each direction stands for 4 pi / samples.
		const scale = (4 * Math.PI) / this.samples;
		const { normals, hitNormal } = this;
		const live = this.grid.liveBounce;
		if (this.skyRays) this.castSkyRays(index, this.skyRays);
		if (this.shadowRays) this.castShadowRays();
		let front = 0;
		let sky = 0;
		let [skyX, skyY, skyZ] = [0, 0, 0];
		let enclosed = 0;
		for (let s = 0; s < this.samples; s++) {
			const dx = directions[s * 3] as number;
			const dy = directions[s * 3 + 1] as number;
			const dz = directions[s * 3 + 2] as number;
			if ((this.distances[s] as number) >= 0) this.met = true;
			else {
				sky++;
				skyX += dx;
				skyY += dy;
				skyZ += dz;
				continue;
			}
			// A ray that met the back of a surface came from inside geometry, and the light it
			// gathers is that of the solid, not of the space around the probe.
			if ((backFacing[s] as number) !== 0) {
				enclosed++;
				continue;
			}
			const object = this.objects[s] as QueryTarget | null;
			if (this.glow(object, s)) {
				// A glowing surface sends its emissive radiance directly, without reflecting the sky.
				this.addRadiance(
					this.fixedTarget(),
					at,
					this.emitted[0] as number,
					this.emitted[1] as number,
					this.emitted[2] as number,
					dx,
					dy,
					dz,
					scale,
				);
			}
			if (!this.options.albedo) continue;
			const place = front++;
			hitNormal[0] = normals[s * 3] as number;
			hitNormal[1] = normals[s * 3 + 1] as number;
			hitNormal[2] = normals[s * 3 + 2] as number;
			const instance = this.instances[s] as number;
			const albedo = this.options.albedo(object, instance, hitNormal, true);
			if (albedo) {
				// A matte surface sends back albedo times its irradiance over pi.
				const light = live
					? this.whiteIrradiance(place)
					: this.environmentIrradiance(
							hitNormal[0] as number,
							hitNormal[1] as number,
							hitNormal[2] as number,
						);
				this.addRadiance(
					coefficients,
					at,
					((albedo[0] as number) * (light[0] as number)) / Math.PI,
					((albedo[1] as number) * (light[1] as number)) / Math.PI,
					((albedo[2] as number) * (light[2] as number)) / Math.PI,
					dx,
					dy,
					dz,
					scale,
				);
			}
			if (this.lamps.length === 0) continue;
			const px = this.points[s * 3] as number;
			const py = this.points[s * 3 + 1] as number;
			const pz = this.points[s * 3 + 2] as number;
			let lr = 0;
			let lg = 0;
			let lb = 0;
			const nx = hitNormal[0] as number;
			const ny = hitNormal[1] as number;
			const nz = hitNormal[2] as number;
			for (let li = 0; li < this.lamps.length; li++) {
				const lamp = this.lamps[li] as ProbeLamp;
				if (this.shadowSlots) {
					const slot = s * this.shadowCount + li;
					const ray = this.shadowSlots[slot] as number;
					if (ray >= 0) {
						const blocked = (this.shadowDistances as Float32Array)[ray] as number;
						if (blocked >= 0) {
							const ox = px + nx * SHADOW_RAY_LIFT;
							const oy = py + ny * SHADOW_RAY_LIFT;
							const oz = pz + nz * SHADOW_RAY_LIFT;
							const reach = Math.hypot(
								lamp.position[0] - ox,
								lamp.position[1] - oy,
								lamp.position[2] - oz,
							);
							if (blocked < reach - SHADOW_RAY_GAP - this.clearance) continue;
						}
					}
				}
				if (!lampIrradiance(lamp, px, py, pz, nx, ny, nz, this.lampLight)) continue;
				lr += this.lampLight[0] as number;
				lg += this.lampLight[1] as number;
				lb += this.lampLight[2] as number;
			}
			if (!(lr > 0 || lg > 0 || lb > 0)) continue;
			const lit = this.options.albedo(object, instance, hitNormal, false);
			if (!lit) continue;
			this.addRadiance(
				this.fixedTarget(),
				at,
				((lit[0] as number) * lr) / Math.PI,
				((lit[1] as number) * lg) / Math.PI,
				((lit[2] as number) * lb) / Math.PI,
				dx,
				dy,
				dz,
				scale,
			);
		}
		const held = index * skyFloats(live);
		skyVisibility[held] = sky / this.samples;
		if (live) {
			// The share of an open sky that a surface sees is linear in its normal, to the first order.
			skyVisibility[held + 1] = (2 * skyY) / this.samples;
			skyVisibility[held + 2] = (2 * skyZ) / this.samples;
			skyVisibility[held + 3] = (2 * skyX) / this.samples;
		}
		// A probe that most rays enter from behind stands inside geometry. Its light is the solid's,
		// so it takes none, and the fill below hands it the light of the probes around it.
		const open = enclosed * 2 <= this.samples;
		validity[index] = open ? 1 : 0;
		const [across, up, deep] = this.inside;
		if (open && column < across && row < up && layer < deep) {
			this.insideOpen = true;
			this.insideSky ||= sky > 0;
		}
	}

	/**
	 * Casts the rays that find how much of a white sky the surfaces around probe `index`
	 * see, from each point where its rays hit a surface's front, in the order of the rays. Their
	 * directions follow the cosine about the surface's normal, so the share that gets away is the share of the
	 * light. A sequence that spreads evenly gives each hit its own directions, so the many hits of a
	 * probe smooth out the few rays of each. The sequence runs on from probe to probe, since rays
	 * that every probe shares would leave the whole grid one false tint.
	 */
	private castSkyRays(index: number, rays: Float32Array): void {
		const { distances, points, normals, backFacing } = this;
		let count = 0;
		for (let s = 0; s < this.samples; s++) {
			if ((distances[s] as number) < 0 || backFacing[s] !== 0) continue;
			const nx = normals[s * 3] as number;
			const ny = normals[s * 3 + 1] as number;
			const nz = normals[s * 3 + 2] as number;
			// Two axes across the normal, with no branch where the normal is nearly along an axis.
			const side = nz >= 0 ? 1 : -1;
			const a = -1 / (side + nz);
			const b = nx * ny * a;
			for (let r = 0; r < SKY_RAYS; r++) {
				const at = count++ * 6;
				const order = (index * this.samples + s) * SKY_RAYS + r + 1;
				const out = (order * 0.7548776662466927) % 1;
				const turn = 2 * Math.PI * ((order * 0.5698402909980532) % 1);
				const across = Math.sqrt(out);
				const u = across * Math.cos(turn);
				const v = across * Math.sin(turn);
				const w = Math.sqrt(1 - out);
				rays[at] = (points[s * 3] as number) + nx * SKY_RAY_LIFT;
				rays[at + 1] = (points[s * 3 + 1] as number) + ny * SKY_RAY_LIFT;
				rays[at + 2] = (points[s * 3 + 2] as number) + nz * SKY_RAY_LIFT;
				rays[at + 3] = u * (1 + side * nx * nx * a) + v * b + w * nx;
				rays[at + 4] = u * side * b + v * (side + ny * ny * a) + w * ny;
				rays[at + 5] = -u * side * nx - v * ny + w * nz;
			}
		}
		if (count === 0) return;
		this.scene.raycastBatchFaces(
			rays.subarray(0, count * 6),
			this.rayOptions,
			this.skyHits as RaycastBatchHits,
			this.skyFaces as Uint8Array,
		);
	}

	/** The irradiance of a white sky of radiance 1 at the surface of a probe's hit `place`. */
	private whiteIrradiance(place: number): Float32Array {
		const distances = (this.skyHits as RaycastBatchHits).distances;
		let free = 0;
		for (let r = 0; r < SKY_RAYS; r++) if ((distances[place * SKY_RAYS + r] as number) < 0) free++;
		return SKY.fill((Math.PI * free) / SKY_RAYS);
	}

	/**
	 * Fills each probe that geometry encloses, in `values` of `size` numbers a probe, with the light
	 * of the probes that it reaches, so a wall's probe holds the light of the room beside it. Its
	 * validity stays 0, so the light it takes is a smooth falloff for the filter and never a source
	 * of its own.
	 */
	private fill(values: Float32Array, size: number): void {
		const { counts, validity } = this.grid;
		const [nx, ny, nz] = counts;
		const total = this.total;
		// 1 for a probe that the bake left valid, 2 for one that the fill has given light.
		const state = new Uint8Array(total);
		const queue = new Uint32Array(total);
		const near = this.near;
		const around = this.around;
		let head = 0;
		let tail = 0;
		for (let p = 0; p < total; p++)
			if ((validity[p] as number) > 0) {
				state[p] = 1;
				queue[tail++] = p;
			}
		const visit = (p: number) => {
			if (state[p] !== 0) return;
			const count = neighbours(p, nx, ny, nz, near);
			let resolved = 0;
			for (let q = 0; q < count; q++) if ((state[near[q] as number] as number) !== 0) resolved++;
			if (resolved === 0) return;
			for (let c = 0; c < size; c++) {
				let sum = 0;
				for (let q = 0; q < count; q++) {
					const other = near[q] as number;
					if ((state[other] as number) !== 0) sum += values[other * size + c] as number;
				}
				values[p * size + c] = sum / resolved;
			}
			state[p] = 2;
			queue[tail++] = p;
		};
		while (head < tail) {
			const p = queue[head++] as number;
			// The visit writes its own neighbour list, so the loop reads a list of its own.
			const count = neighbours(p, nx, ny, nz, around);
			for (let q = 0; q < count; q++) visit(around[q] as number);
		}
	}

	/**
	 * The environment's irradiance at a surface whose unit normal is `(x, y, z)`, turned and scaled
	 * as the scene's. Zero without an environment.
	 */
	private environmentIrradiance(x: number, y: number, z: number): Float32Array {
		const sky = this.sky;
		if (!sky) return ZERO;
		const t = this.turn;
		shIrradiance(
			sky,
			(t[0] as number) * x + (t[1] as number) * y + (t[2] as number) * z,
			(t[3] as number) * x + (t[4] as number) * y + (t[5] as number) * z,
			(t[6] as number) * x + (t[7] as number) * y + (t[8] as number) * z,
			SKY,
		);
		for (let c = 0; c < 3; c++) SKY[c] = (SKY[c] as number) * this.intensity;
		return SKY;
	}
}

/** Writes the probes that sit next to probe `p` into `out`, and returns how many, at most six. */
function neighbours(p: number, nx: number, ny: number, nz: number, out: Uint32Array): number {
	const i = p % nx;
	const j = Math.floor(p / nx) % ny;
	const k = Math.floor(p / (nx * ny));
	let count = 0;
	if (i > 0) out[count++] = p - 1;
	if (i + 1 < nx) out[count++] = p + 1;
	if (j > 0) out[count++] = p - nx;
	if (j + 1 < ny) out[count++] = p + nx;
	if (k > 0) out[count++] = p - nx * ny;
	if (k + 1 < nz) out[count++] = p + nx * ny;
	return count;
}

/** The light of one bounce in one block of a grid's numbers. */
interface Wave {
	/** The sum of every bounce so far, which the grid keeps. */
	readonly whole: Float32Array;
	/** The bounce before this one, whole. */
	last: Float32Array;
	/** This bounce, as far as the probes have gathered it. */
	next: Float32Array;
}

/**
 * The irradiance that one block of a grid's numbers, `values`, gives a surface at `(px, py, pz)`
 * with unit normal `(nx, ny, nz)`, three numbers into `out`, as `sampleGrid` and the shader give it:
 * half a spacing along the normal, between the eight probes there. With `fades`, the light ends past
 * the grid's box as `probe_grid_share` ends it. Returns false for a surface that takes none. The
 * bake calls it for every hit of every bounce, so it reads each probe once and allocates nothing.
 */
export function gridBounce(
	grid: Pick<LightProbeGridData, 'origin' | 'spacing' | 'counts' | 'validity' | 'liveBounce'>,
	values: Float32Array,
	fades: boolean,
	px: number,
	py: number,
	pz: number,
	nx: number,
	ny: number,
	nz: number,
	out: Float32Array,
): boolean {
	const { origin, spacing, counts, validity, liveBounce } = grid;
	const x = (px - (origin[0] as number)) / (spacing[0] as number);
	const y = (py - (origin[1] as number)) / (spacing[1] as number);
	const z = (pz - (origin[2] as number)) / (spacing[2] as number);
	const share = fades ? held(x, counts[0]) * held(y, counts[1]) * held(z, counts[2]) : 1;
	out.fill(0);
	if (share <= 0) return false;
	const gx = clampGrid(x + nx * 0.5, counts[0]);
	const gy = clampGrid(y + ny * 0.5, counts[1]);
	const gz = clampGrid(z + nz * 0.5, counts[2]);
	const i = Math.floor(gx);
	const j = Math.floor(gy);
	const k = Math.floor(gz);
	let open = 0;
	for (let corner = 0; corner < 8; corner++) {
		const a = corner & 1;
		const b = (corner >> 1) & 1;
		const c = corner >> 2;
		const weight =
			(a ? gx - i : 1 - gx + i) * (b ? gy - j : 1 - gy + j) * (c ? gz - k : 1 - gz + k);
		// The far side of an axis weighs nothing where the place lies on the grid's last probe.
		if (weight === 0) continue;
		const probe = ((k + c) * counts[1] + j + b) * counts[0] + i + a;
		open += weight * (validity[probe] as number);
		const at = probe * PROBE_FLOATS;
		for (let color = 0; color < 3; color++)
			out[color] =
				(out[color] as number) +
				weight *
					((values[at + color] as number) * L0_SCALE +
						L1_SCALE *
							((values[at + 3 + color] as number) * ny +
								(values[at + 6 + color] as number) * nz +
								(values[at + 9 + color] as number) * nx));
	}
	// A plain grid dims by the probes that geometry encloses, and a live one lights at full strength.
	const factor = share * (liveBounce ? 1 : open);
	for (let color = 0; color < 3; color++) out[color] = Math.max(0, out[color] as number) * factor;
	return (out[0] as number) > 0 || (out[1] as number) > 0 || (out[2] as number) > 0;
}

/** The share of the grid's light at `at` probes along an axis of `count`, as the shader fades it. */
function held(at: number, count: number): number {
	const past = Math.min(1, Math.max(0, Math.max(-at, at - (count - 1)) - 1));
	return 1 - past * past * (3 - 2 * past);
}

/** Throws E1108 for a bake option out of its range. Call it inside `if (DEV)`. */
function checkBake({ bounces = BOUNCES, lampClearance = 0 }: BakeProbesOptions): void {
	if (!Number.isInteger(bounces) || bounces < 1 || bounces > MOST_BOUNCES)
		throw new EngineError(
			'E1108',
			`bakeProbes() got ${bounces} bounces; it takes a whole number from 1 to ${MOST_BOUNCES}.`,
		);
	if (!Number.isFinite(lampClearance) || lampClearance < 0)
		throw new EngineError(
			'E1108',
			`bakeProbes() got the lampClearance ${lampClearance}; it takes 0 or more meters.`,
		);
}

const ZERO = new Float32Array(3);
const SKY = new Float32Array(3);

/**
 * Bakes a light probe grid over `options.box`, progressively (see `ProbeBake`).
 *
 * @category api/environment
 */
export function bakeProbes(scene: Scene, options: BakeProbesOptions): ProbeBake {
	return new ProbeBake(scene, options);
}
