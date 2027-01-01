import { expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import * as C from '../generated/core';
import { readBakedLight, writeBakedProbeGrid } from './baked-light';
import { Environment } from './environment';
import { toHalfFloat } from './half-float';
import {
	bakeProbes,
	FEWEST_PROBES,
	fibonacciDirections,
	gridBounce,
	gridBytes,
	gridTexels,
	type LightProbeGridData,
	l1Irradiance,
	lampIrradiance,
	materialEmissive,
	PROBE_CHANNELS,
	PROBE_FLOATS,
	type ProbeLamp,
	packProbes,
	probeLamp,
	probeLayout,
	sampleGrid,
	targetMaterial,
} from './light-probes';
import { LIGHTING_MESH } from './lighting-roles';
import type { CoreMemory } from './memory';
import { MOST_PROBES, type ProbeCounts, SceneLightProbeGrid, VOLUME_TEXELS } from './probe-grid';
import type { QueryTarget, RaycastBatchHits } from './queries';
import type { Material } from './resources';
import type { Light, Scene } from './scene';
import type { Texture, Textures } from './textures';

/** The probe grid's shader, which decides what the grid's values mean per pixel. */
const SHADER_FILE = join(
	import.meta.dir,
	'../../../../crates/null3d-shaders/wgsl/lib/probe_grid.wgsl',
);

test('fibonacci directions are unit length and spread evenly', () => {
	const count = 64;
	const directions = new Float32Array(count * 3);
	fibonacciDirections(count, directions);
	let sx = 0;
	let sy = 0;
	let sz = 0;
	for (let i = 0; i < count; i++) {
		const x = directions[i * 3] as number;
		const y = directions[i * 3 + 1] as number;
		const z = directions[i * 3 + 2] as number;
		expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
		sx += x;
		sy += y;
		sz += z;
	}
	// Evenly spread directions cancel out: every axis's mean is near zero.
	for (const axis of [sx, sy, sz]) expect(Math.abs(axis / count)).toBeLessThan(0.05);
});

test('the L0 coefficient lights every normal the same', () => {
	const coefficients = new Float32Array(PROBE_FLOATS);
	coefficients[0] = 1;
	coefficients[1] = 2;
	coefficients[2] = 4;
	const out = new Float32Array(3);
	l1Irradiance(coefficients, 0, 0, 1, 0, out);
	expect(out[0]).toBeCloseTo(0.886227, 5);
	expect(out[1]).toBeCloseTo(2 * 0.886227, 5);
	expect(out[2]).toBeCloseTo(4 * 0.886227, 5);
	// A normal that faces the other way gives the same light.
	l1Irradiance(coefficients, 0, 0, -1, 0, out);
	expect(out[0]).toBeCloseTo(0.886227, 5);
});

test('each L1 coefficient lights the normal along its own axis and darkens the opposite one', () => {
	// The shader's order: L1 along y, then z, then x.
	for (const [slot, axis] of [
		[3, 1],
		[6, 2],
		[9, 0],
	] as const) {
		const coefficients = new Float32Array(PROBE_FLOATS);
		coefficients[slot] = 1;
		const out = new Float32Array(3);
		for (let other = 0; other < 3; other++) {
			const normal: [number, number, number] = [0, 0, 0];
			normal[other] = 1;
			l1Irradiance(coefficients, 0, ...normal, out);
			expect(out[0]).toBeCloseTo(other === axis ? 1.023328 : 0, 5);
			normal[other] = -1;
			l1Irradiance(coefficients, 0, ...normal, out);
			expect(out[0]).toBeCloseTo(other === axis ? -1.023328 : 0, 5);
		}
	}
});

test('the CPU irradiance matches the shader formula for every axis and a diagonal', () => {
	// probe_grid.wgsl: c0 * 0.886227 + 2 * 0.511664 * (c1 * n.y + c2 * n.z + c3 * n.x), where c0
	// to c3 are the four RGB coefficients in order. Each term and channel has its own value, so a
	// swapped or missing term changes the result.
	const at = PROBE_FLOATS;
	const coefficients = new Float32Array(2 * PROBE_FLOATS);
	const terms = [
		[0.9, 1.3, 1.7],
		[0.31, -0.53, 0.71],
		[-0.43, 0.67, -0.29],
		[0.59, 0.23, -0.83],
	];
	for (let term = 0; term < 4; term++)
		for (let c = 0; c < 3; c++)
			coefficients[at + term * 3 + c] = (terms[term] as number[])[c] as number;
	const shader = (x: number, y: number, z: number, c: number) => {
		const [c0, c1, c2, c3] = terms.map((term) => term[c] as number) as number[];
		return (
			(c0 as number) * 0.886227 +
			2 * 0.511664 * ((c1 as number) * y + (c2 as number) * z + (c3 as number) * x)
		);
	};
	const d = 1 / Math.sqrt(14);
	const out = new Float32Array(3);
	for (const [x, y, z] of [
		[1, 0, 0],
		[-1, 0, 0],
		[0, 1, 0],
		[0, -1, 0],
		[0, 0, 1],
		[0, 0, -1],
		[d, 2 * d, -3 * d],
	] as const) {
		l1Irradiance(coefficients, at, x, y, z, out);
		for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(shader(x, y, z, c), 5);
	}
});

test('the shader keeps a grid in place at an intensity of 0, lighting nothing', () => {
	// probe_grid.wgsl runs only on a device, so its source is the thing to check: a grid's
	// presence comes from the scene's own marker and never from the intensity, so fading the
	// intensity to 0 fades the grid's light out and does not hand the environment's back.
	const source = readFileSync(SHADER_FILE, 'utf8');
	const presence = source.slice(
		source.indexOf('fn has_probe_grid'),
		source.indexOf('/// What the probe grid gives'),
	);
	expect(presence).toContain('grid.origin.w');
	expect(presence).not.toContain('grid.bounce');
	// Both the baked light and the live sky take the intensity, so 0 gives none of either.
	expect(source).toContain('sent * keep_bounce + sky * grid.bounce_x.w * keep_sky');
	expect(source).toContain(
		'grid.bounce.xyz + grid.bounce_x.xyz * normal.x + grid.bounce_z.xyz * normal.z',
	);
	// The sky comes from the live environment and the fourth sub-volume, so it needs no bake. The
	// mask counts the whole sphere and the environment's irradiance the surface's hemisphere, so
	// the surface's own tilt toward a sky above the horizon weights the share. The weight fades as
	// the probe sees the whole sphere, where every normal takes the environment's own light.
	expect(source).toContain('let tilt = min(1.0, 2.0 * (1.0 - mask.y));');
	expect(source).toContain('let guess = mask.y * (1.0 + normal.y * tilt);');
	expect(source).toContain('let sky = environment * saturate(seen);');
	// A live grid holds the sky by direction.
	expect(source).toContain('select(guess, mask.x + dot(mask.yzw, normal.yzx), live)');
	expect(source).toContain('step * 3.0');
	// A probe that geometry encloses lends no light in a plain grid.
	expect(source).toContain('let valid = select(saturate(mask.x), 1.0, live);');
	expect(source).toContain('let irradiance = valid * (');
});

test('packing puts each coefficient in its sub-volume, the masks in the fourth, and leaves the padding zero', () => {
	const counts = [2, 2, 2] as [number, number, number];
	const probes = counts[0] * counts[1] * counts[2];
	const coefficients = new Float32Array(probes * PROBE_FLOATS);
	// Probe (1, 0, 0) holds its twelve values, one per coefficient.
	for (let c = 0; c < PROBE_FLOATS; c++) coefficients[PROBE_FLOATS + c] = c + 1;
	const validity = new Float32Array([1, 0, 1, 1, 1, 1, 1, 1]);
	const skyVisibility = new Float32Array([0, 0.25, 0.5, 0.75, 1, 0.125, 0.625, 0.875]);
	const [w, h, d] = gridTexels(counts);
	expect([w, h, d]).toEqual([2, 2, 16]);
	const texels = new Uint16Array(w * h * d * 4);
	packProbes(counts, coefficients, validity, skyVisibility, texels, toHalfFloat);
	const at = (x: number, y: number, z: number, c: number) =>
		texels[((z * h + y) * w + x) * 4 + c] as number;
	// Probe (1, 0, 0) sits one slice in, so its first texel is at x 1, y 0, z 1.
	for (let s = 0; s < 3; s++)
		for (let c = 0; c < 4; c++) expect(at(1, 0, s * 4 + 1, c)).toBe(toHalfFloat(s * 4 + c + 1));
	// The fourth sub-volume holds the probe's validity and sky visibility, and nothing else.
	expect(at(1, 0, 3 * 4 + 1, 0)).toBe(toHalfFloat(0));
	expect(at(1, 0, 3 * 4 + 1, 1)).toBe(toHalfFloat(0.25));
	expect(at(1, 0, 3 * 4 + 1, 2)).toBe(0);
	expect(at(1, 0, 3 * 4 + 1, 3)).toBe(0);
	// Every padding slice is zero, at both ends of each sub-volume.
	for (let s = 0; s < 4; s++)
		for (let c = 0; c < 4; c++) {
			expect(at(1, 0, s * 4, c)).toBe(0);
			expect(at(1, 0, s * 4 + 3, c)).toBe(0);
		}
});

test('a live grid lights beside an enclosed probe at full strength, with the sky in front', () => {
	const counts = [2, 2, 2] as [number, number, number];
	const coefficients = new Float32Array(8 * PROBE_FLOATS);
	for (let p = 0; p < 8; p++) coefficients.fill(1, p * PROBE_FLOATS, p * PROBE_FLOATS + 3);
	// The probes at x = 0 stand inside the ground.
	const validity = Float32Array.from({ length: 8 }, (_, p) => p % 2);
	// Half of the sky, which lies along +x.
	const sky = Float32Array.from({ length: 32 }, (_, k) => [0.5, 0, 0, 0.5][k % 4] as number);
	const out = new Float32Array(4);
	const light = (nx: number, live: boolean) => {
		const work = new Float32Array(PROBE_CHANNELS);
		const [origin, spacing] = [
			[0, 0, 0],
			[1, 1, 1],
		];
		sampleGrid(
			...([coefficients, validity, sky, counts, origin, spacing] as const),
			...([0.25, 0.5, 0.5, nx, 0, 0] as const),
			...([work, out, live] as const),
		);
		return Array.from(out);
	};
	expect(light(0, true)[0]).toBeCloseTo(0.886227, 5);
	// Three quarters of the filter falls on the enclosed probes, which dim a plain grid by it.
	expect(light(0, false)[0]).toBeCloseTo(0.886227 / 4, 5);
	expect(light(1, true)[3]).toBeCloseTo(1, 5);
	expect(light(0, true)[3]).toBeCloseTo(0.5, 5);
	expect(light(-1, true)[3]).toBeCloseTo(0, 5);
	const [w, h, d] = gridTexels(counts);
	const texels = new Uint16Array(w * h * d * 4);
	packProbes(counts, coefficients, validity, sky, texels, toHalfFloat, true);
	const mask = (3 * (2 + 2) + 1) * h * w * 4;
	expect(Array.from(texels.subarray(mask, mask + 4))).toEqual([0.5, 0, 0, 0.5].map(toHalfFloat));
});

test('a uniform grid gives every surface the same light as one probe does', () => {
	const counts = [3, 3, 3] as [number, number, number];
	const probes = 27;
	const coefficients = new Float32Array(probes * PROBE_FLOATS);
	const validity = new Float32Array(probes).fill(1);
	const skyVisibility = new Float32Array(probes).fill(0.5);
	for (let p = 0; p < probes; p++) {
		coefficients[p * PROBE_FLOATS] = 1;
		coefficients[p * PROBE_FLOATS + 3] = 0.5;
	}
	const origin = new Float32Array([0, 0, 0]);
	const spacing = new Float32Array([1, 1, 1]);
	const one = new Float32Array(3);
	l1Irradiance(coefficients, 0, 1, 0, 0, one);
	const out = new Float32Array(4);
	const work = new Float32Array(PROBE_CHANNELS);
	for (const [px, py, pz] of [
		[0, 0, 0],
		[1.4, 2.2, 0.6],
		[-5, 9, 9],
	])
		for (const normal of [
			[1, 0, 0],
			[0, 1, 0],
			[0.3, -0.7, 0.6],
		]) {
			l1Irradiance(
				coefficients,
				0,
				normal[0] as number,
				normal[1] as number,
				normal[2] as number,
				one,
			);
			sampleGrid(
				coefficients,
				validity,
				skyVisibility,
				counts,
				origin,
				spacing,
				px as number,
				py as number,
				pz as number,
				normal[0] as number,
				normal[1] as number,
				normal[2] as number,
				work,
				out,
			);
			expect(out[0]).toBeCloseTo(one[0] as number, 4);
			expect(out[1]).toBeCloseTo(one[1] as number, 4);
			// The probes see half the sphere, so the sky's share doubles for a normal that faces up
			// and fades to nothing for one that faces down, as the same probe's light would.
			expect(out[3]).toBeCloseTo(0.5 * (1 + (normal[1] as number)), 4);
		}
});

test('the grid interpolates the light between two probes', () => {
	const counts = [FEWEST_PROBES, 1, 1] as [number, number, number];
	const coefficients = new Float32Array(2 * PROBE_FLOATS);
	coefficients[0] = 0; // the first probe is dark
	coefficients[PROBE_FLOATS] = 1; // the second is bright
	const validity = new Float32Array([1, 1]);
	const skyVisibility = new Float32Array(2);
	const origin = new Float32Array([0, 0, 0]);
	const spacing = new Float32Array([1, 1, 1]);
	const out = new Float32Array(4);
	const work = new Float32Array(PROBE_CHANNELS);
	const at = (x: number) => {
		// The sample point moves half a spacing along +x, so the answer lags the position by 0.5.
		sampleGrid(
			coefficients,
			validity,
			skyVisibility,
			counts,
			origin,
			spacing,
			x,
			0,
			0,
			1,
			0,
			0,
			work,
			out,
		);
		return out[0] as number;
	};
	expect(at(-1)).toBeCloseTo(0, 5);
	expect(at(0)).toBeCloseTo(0.886227 / 2, 4); // sample point 0.5: halfway between the probes
	expect(at(0.6)).toBeCloseTo(0.886227, 4); // sample point 1.1, past the bright probe, clamps
});

test('the interpolated validity weights the grid light and the sky visibility', () => {
	const counts = [FEWEST_PROBES, 1, 1] as [number, number, number];
	const coefficients = new Float32Array(2 * PROBE_FLOATS);
	coefficients[0] = 1;
	coefficients[PROBE_FLOATS] = 1;
	const validity = new Float32Array([1, 0]);
	const skyVisibility = new Float32Array([1, 0]);
	const origin = new Float32Array([0, 0, 0]);
	const spacing = new Float32Array([1, 1, 1]);
	const out = new Float32Array(4);
	const work = new Float32Array(PROBE_CHANNELS);
	// A surface at the first probe with its normal along +x samples there, where every probe is
	// valid; the far side samples the invalid probe, whose light and sky are both suppressed.
	sampleGrid(
		coefficients,
		validity,
		skyVisibility,
		counts,
		origin,
		spacing,
		0,
		0,
		0,
		-1,
		0,
		0,
		work,
		out,
	);
	expect(out[0]).toBeCloseTo(0.886227, 4);
	expect(out[3]).toBeCloseTo(1, 4);
	sampleGrid(
		coefficients,
		validity,
		skyVisibility,
		counts,
		origin,
		spacing,
		1,
		0,
		0,
		1,
		0,
		0,
		work,
		out,
	);
	expect(out[0]).toBeCloseTo(0, 4);
	expect(out[3]).toBeCloseTo(0, 4);
	// Halfway between them the validity is half and the sky visibility is half, so the light takes
	// half. The sky's share doubles that half, because the normal faces a sky above the horizon, so
	// it lands on the same half.
	sampleGrid(
		coefficients,
		validity,
		skyVisibility,
		counts,
		origin,
		spacing,
		0.5,
		0,
		0,
		0,
		1,
		0,
		work,
		out,
	);
	expect(out[0]).toBeCloseTo((0.886227 * 1) / 2, 4);
	expect(out[3]).toBeCloseTo(0.5, 4);
});

test('the byte count is 32 per probe plus the padding slices', () => {
	expect(gridBytes([2, 2, 2])).toBe(2 * 2 * 4 * 4 * 8);
	expect(gridBytes([16, 4, 16])).toBe(16 * 4 * (4 * 18) * 8);
});

test('the documented bake passes its grid to the grid setter as it is, and spaces probes by meters', () => {
	setErrorFixes(ERROR_FIXES);
	// A scene whose rays all reach the sky, and a core that records the grid's values.
	const scene = {
		raycastBatchFaces(
			_rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			hits.distances.fill(-1);
			backFacing.fill(0);
		},
	} as unknown as Scene;
	const block = new Float32Array(C.LIGHT_PROBE_VALUE_COUNT);
	const handles: number[] = [];
	const core = {
		generation: 0,
		f32: () => block,
		check: (status: number) => status,
		glue: {
			lightProbeValues: () => 0,
			setLightProbeGrid(texture: number) {
				handles.push(texture);
				return 0;
			},
		},
		holdViews: () => {},
	} as unknown as CoreMemory;
	const volumes: number[][] = [];
	const textures = {
		fromVolumeData(width: number, height: number, depth: number, format: string) {
			volumes.push([width, height, depth, format === 'rgba16float' ? 1 : 0]);
			return { handle: 5 } as unknown as Texture;
		},
		remakesWith: () => {},
	} as unknown as Textures;
	const sh = new Float32Array(27);
	sh[0] = 1;
	// The calls of the scene page's bake example.
	const grey = [0.8, 0.8, 0.8] as const;
	const bake = bakeProbes(scene, {
		box: { min: [-12, 0, -12], max: [12, 8, 12] },
		spacing: [1, 2, 1],
		environment: environmentOf(sh),
		albedo: () => grey,
	});
	let baking = true;
	for (let frame = 0; frame < 10000 && baking; frame++) if (bake.step(4096)) baking = false;
	expect(baking).toBe(false);
	const grid = bake.grid;
	expect(grid.counts).toEqual([25, 5, 25]);
	new SceneLightProbeGrid(core).set({
		texture: grid.toTexture(textures),
		origin: grid.origin,
		spacing: grid.spacing,
		counts: grid.counts,
	});
	expect(handles).toEqual([5]);
	// The texture is a 3D texture of half floats, which the frame's group binds.
	expect(volumes[0]).toEqual([25, 5, 4 * (25 + 2), 1]);
	const at = (offset: number) => Array.from(block.subarray(offset, offset + 3));
	expect(at(C.LIGHT_PROBE_VALUE_ORIGIN)).toEqual([-12, 0, -12]);
	expect(at(C.LIGHT_PROBE_VALUE_SPACING)).toEqual([1, 2, 1]);
	expect(at(C.LIGHT_PROBE_VALUE_COUNTS)).toEqual([25, 5, 25]);
	// The development check still refuses a value that is not three finite numbers.
	expect(() =>
		new SceneLightProbeGrid(core).set({
			texture: grid.toTexture(textures),
			origin: new Float32Array([0, Number.NaN, 0]),
			spacing: grid.spacing,
			counts: grid.counts,
		}),
	).toThrow('E1203');
});

/** An environment whose diffuse light has the nine RGB coefficients `sh`. */
function environmentOf(sh: Float32Array): Environment {
	return new Environment({ handle: 1 } as unknown as Texture, 1, 1, 'rgb9e5ufloat', sh);
}

/**
 * Bakes one probe at the origin with 1024 directions, in a scene whose rays all reach the sky, or
 * all hit a surface 1 m away whose normal is `options.normal` when `albedo` is given. Gives the
 * probe's irradiance at a normal, and the grid that the bake made.
 */
function bakeOne(
	sh: Float32Array,
	options: {
		intensity?: number;
		rotation?: [number, number, number];
		albedo?: number;
		normal?: [number, number, number];
	} = {},
): { light: (x: number, y: number, z: number) => number[]; grid: LightProbeGridData } {
	const normal = options.normal ?? [0, 1, 0];
	const scene = {
		raycastBatchFaces(
			_rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			hits.distances.fill(options.albedo === undefined ? -1 : 1);
			const normals = hits.normals as Float32Array;
			for (let s = 0; s < hits.distances.length; s++) {
				normals[s * 3] = normal[0];
				normals[s * 3 + 1] = normal[1];
				normals[s * 3 + 2] = normal[2];
			}
			backFacing.fill(0);
		},
	} as unknown as Scene;
	const albedo = options.albedo;
	const colour = [albedo ?? 0, albedo ?? 0, albedo ?? 0] as const;
	const grid = bakeProbes(scene, {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] },
		samples: 1024,
		environment: environmentOf(sh),
		environmentOptions: { intensity: options.intensity, rotation: options.rotation },
		albedo: albedo === undefined ? undefined : () => colour,
	}).finish();
	const out = new Float32Array(3);
	return {
		grid,
		light: (x, y, z) => {
			l1Irradiance(grid.coefficients, 0, x, y, z, out);
			for (let c = 0; c < 3; c++) out[c] = (out[c] as number) * (grid.validity[0] as number);
			return Array.from(out);
		},
	};
}

const AXES = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
	[0, 0, 1],
	[0, 0, -1],
] as const;

test('the bake leaves the sky out of its coefficients and records how much each probe sees', () => {
	const sh = new Float32Array(27);
	sh.set([1, 2, 3]);
	const { light, grid } = bakeOne(sh);
	// No surface bounces, so no coefficient holds light: the shader adds the live sky instead.
	for (const [x, y, z] of AXES)
		expect((light(x, y, z) as number[]).every((value) => Math.abs(value) < 1e-6)).toBe(true);
	expect(grid.validity[0]).toBe(1);
	expect(grid.skyVisibility[0]).toBeCloseTo(1, 5);
});

test('a directional sky is not baked either, since the shader reads the live one', () => {
	// Light from +x: the L0 term and the L1 term along x, which the probes no longer hold.
	const sh = new Float32Array(27);
	sh.fill(1, 0, 3);
	sh.fill(1, 9, 12);
	for (const options of [
		{},
		{ intensity: 2, rotation: [0, Math.PI / 2, 0] as [number, number, number] },
	]) {
		const { light, grid } = bakeOne(sh, options);
		for (const [x, y, z] of AXES)
			expect((light(x, y, z) as number[]).every((value) => Math.abs(value) < 1e-6)).toBe(true);
		expect(grid.skyVisibility[0]).toBeCloseTo(1, 5);
	}
});

test("a probe enclosed by matte surfaces takes their albedo times the sky's irradiance", () => {
	const sh = new Float32Array(27);
	sh.fill(1, 0, 3);
	const { light, grid } = bakeOne(sh, { albedo: 0.5 });
	// Each wall sends back albedo * E / pi, which the probe turns into albedo * E again.
	for (const [x, y, z] of AXES) expect(light(x, y, z)[0]).toBeCloseTo(0.5 * 0.886227, 2);
	// Every ray met a front face, so the probe stands in the open room and sees no sky.
	expect(grid.skyVisibility[0]).toBeCloseTo(0, 5);
	expect(grid.validity[0]).toBe(1);
});

test("the bounce takes the environment's intensity and its rotation", () => {
	// Light from +x, and a surface that faces +z: a quarter turn about y moves that normal's light
	// from the map's +z to its -x, where the directional term subtracts.
	const sh = new Float32Array(27);
	sh.fill(1, 0, 3);
	sh.fill(1, 9, 12);
	const plain = bakeOne(sh, { albedo: 0.5, normal: [0, 0, 1] });
	expect(plain.light(0, 1, 0)[0]).toBeCloseTo(0.5 * 0.886227, 2);
	const turned = bakeOne(sh, {
		albedo: 0.5,
		normal: [0, 0, 1],
		intensity: 2,
		rotation: [0, Math.PI / 2, 0],
	});
	expect(turned.light(0, 1, 0)[0]).toBeCloseTo(0.5 * 2 * (0.886227 - 1.023328), 2);
});

/** A floor at y = 0 and, where `wall` is on, a wall at x = 0: both without end. */
function openGround(wall: boolean): Scene {
	return {
		raycastBatchFaces(
			rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			for (let i = 0; i < rays.length / 6; i++) {
				const [x, y, z, dx, dy, dz] = rays.subarray(i * 6, i * 6 + 6) as unknown as number[] &
					[number, number, number, number, number, number];
				const floor = dy < 0 ? -y / dy : Number.POSITIVE_INFINITY;
				const side = wall && dx < 0 ? -x / dx : Number.POSITIVE_INFINITY;
				const near = Math.min(floor, side);
				hits.distances[i] = Number.isFinite(near) ? near : -1;
				backFacing[i] = 0;
				hits.points?.set([x + dx * near, y + dy * near, z + dz * near], i * 3);
				hits.normals?.set(floor < side ? [0, 1, 0] : [1, 0, 0], i * 3);
			}
		},
	} as unknown as Scene;
}

/** The irradiance that a live bounce's bake gives a surface with the unit normal `n`. */
function liveLight(scene: Scene, n: [number, number, number]): number {
	const grey = [0.4, 0.4, 0.4] as const;
	const grid = bakeProbes(scene, {
		box: { min: [1, 1, 1], max: [1.01, 1.01, 1.01] },
		samples: 2048,
		liveBounce: true,
		bounces: 1,
		albedo: () => grey,
	}).finish();
	expect(grid.liveBounce).toBe(true);
	const out = new Float32Array(3);
	l1Irradiance(grid.coefficients, 0, ...n, out);
	return out[0] as number;
}

test('a live bounce bakes the light that open ground sends back under a white sky', () => {
	// The floor sees the whole sky, so it sends back its color, and a surface that faces it takes pi
	// times that.
	expect(liveLight(openGround(false), [0, -1, 0]) / (Math.PI * 0.4)).toBeCloseTo(1, 1);
});

test('a live bounce counts the sky that the surroundings hide from each other', () => {
	// A floor and a wall without end hide half of the sky from each other, so both send back half of
	// their color. They fill three quarters of the probe's sphere, and the constant and linear terms
	// that a probe holds give a surface that faces the corner this share of a full sphere's light.
	const share = 3 / 4 + Math.SQRT2 / 4;
	const corner = liveLight(openGround(true), [-Math.SQRT1_2, -Math.SQRT1_2, 0]);
	expect(corner / (Math.PI * 0.4)).toBeCloseTo(0.5 * share, 1);
});

test('a live bounce bakes the sky by direction', () => {
	// A wall and a floor without end leave a quarter of the sphere open, toward +x and up.
	const grid = bakeProbes(openGround(true), {
		box: { min: [1, 1, 1], max: [1.01, 1.01, 1.01] },
		samples: 1024,
		liveBounce: true,
	}).finish();
	const [share, y, z, x] = grid.skyVisibility;
	expect(share).toBeCloseTo(0.25, 2);
	expect(y).toBeCloseTo(0.25, 2);
	expect(x).toBeCloseTo(0.25, 2);
	expect(z).toBeCloseTo(0, 2);
});

test('a live bounce bakes the same light whatever the step, and only when it is asked for', () => {
	const box = { min: [1, 1, 1], max: [3, 3, 3] } as const;
	const options = { box, spacing: 1, samples: 32, albedo: () => [0.5, 0.5, 0.5] as const };
	const whole = bakeProbes(openGround(true), { ...options, liveBounce: true }).finish();
	const steps = bakeProbes(openGround(true), { ...options, liveBounce: true });
	while (!steps.step(5));
	expect(Array.from(steps.finish().coefficients)).toEqual(Array.from(whole.coefficients));
	const plain = bakeProbes(openGround(true), options).finish();
	expect(plain.liveBounce).toBe(false);
	expect(plain.coefficients.every((value) => value === 0)).toBe(true);
});

test('the bake casts all its rays with the layers and the distance that it was given', () => {
	const ground = openGround(true);
	const cast: unknown[] = [];
	const scene = {
		raycastBatchFaces(...args: Parameters<Scene['raycastBatchFaces']>) {
			cast.push(args[1]);
			ground.raycastBatchFaces(...args);
		},
	} as unknown as Scene;
	bakeProbes(scene, {
		box: { min: [1, 1, 1], max: [1.01, 1.01, 1.01] },
		samples: 16,
		distance: 30,
		layers: 6,
		liveBounce: true,
		albedo: () => [0.5, 0.5, 0.5],
	}).finish();
	// Each probe casts its own rays, and then the rays from the surfaces that those met.
	expect(cast.length).toBeGreaterThan(1);
	for (const options of cast) expect(options).toEqual({ maxDistance: 30, layers: 6 });
});

test('a bake whose rays all miss says that it is empty', () => {
	const warn = spyOn(console, 'warn').mockImplementation(() => {});
	try {
		const box = { min: [1, 1, 1], max: [3, 3, 3] } as const;
		bakeProbes(openGround(false), { box, spacing: 1, samples: 32 }).finish();
		expect(warn).not.toHaveBeenCalled();
		const nothing = {
			raycastBatchFaces(
				_rays: Float32Array,
				_options: unknown,
				hits: RaycastBatchHits,
				backFacing: Uint8Array,
			) {
				hits.distances.fill(-1);
				backFacing.fill(0);
			},
		} as unknown as Scene;
		const bake = bakeProbes(nothing, { box, spacing: 1, samples: 32 });
		bake.finish();
		bake.finish();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]?.[0])).toContain('W1450');
	} finally {
		warn.mockRestore();
	}
});

test('the texture tells the scene whether its bounce is live and whether its probes see the sky', () => {
	const block = new Float32Array(C.LIGHT_PROBE_VALUE_COUNT);
	const core = {
		generation: 0,
		f32: () => block,
		check: (status: number) => status,
		glue: { lightProbeValues: () => 0, setLightProbeGrid: () => 0 },
		holdViews: () => {},
	} as unknown as CoreMemory;
	const textures = {
		fromVolumeData: () => ({ handle: 5 }),
		remakesWith: () => {},
	} as unknown as Textures;
	for (const [liveBounce, closed] of [
		[true, false],
		[false, false],
		[false, true],
	] as const) {
		const grid = bakeProbes(openGround(true), {
			box: { min: [1, 1, 1], max: [3, 3, 3] },
			samples: 16,
			liveBounce,
		}).finish();
		if (closed) grid.skyVisibility.fill(0);
		new SceneLightProbeGrid(core).set({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
		});
		expect(block[C.LIGHT_PROBE_VALUE_LIVE_BOUNCE]).toBe(liveBounce ? 1 : 0);
		expect(block[C.LIGHT_PROBE_VALUE_SEES_SKY]).toBe(closed ? 0 : 1);
	}
});

/** A sealed room 4 m wide around the origin, in a world that is empty outside its walls. */
const sealedRoom = {
	raycastBatchFaces(
		rays: Float32Array,
		_options: unknown,
		hits: RaycastBatchHits,
		backFacing: Uint8Array,
	) {
		for (let i = 0; i < rays.length / 6; i++) {
			let near = Number.POSITIVE_INFINITY;
			for (let k = 0; k < 3; k++) {
				const at = rays[i * 6 + k] as number;
				const toward = rays[i * 6 + 3 + k] as number;
				if (Math.abs(at) > 2) near = -1;
				else if (toward !== 0) near = Math.min(near, (2 * Math.sign(toward) - at) / toward);
			}
			hits.distances[i] = near;
			backFacing[i] = 0;
		}
	},
} as unknown as Scene;

test('no sky enters past the box of a sealed room, live or not, baked or read from a file', () => {
	const textures = {
		fromVolumeData: () => ({ handle: 5 }),
		remakesWith: () => {},
	} as unknown as Textures;
	for (const liveBounce of [true, false])
		for (const [max, last] of [
			[1, 1],
			// The count rounds up, so the last probes stand past the wall and see the sky.
			[1.6, 2],
		] as const) {
			const grid = bakeProbes(sealedRoom, {
				box: { min: [-1.5, -1.5, -1.5], max: [max, max, max] },
				spacing: last === 1 ? 1.25 : 1.2,
				samples: 16,
				liveBounce,
			}).finish();
			const end = (grid.origin[0] as number) + (grid.counts[0] - 1) * (grid.spacing[0] as number);
			expect(end > 2).toBe(last === 2);
			expect(grid.skyVisibility.some((share) => share > 0)).toBe(last === 2);
			const file = readBakedLight(writeBakedProbeGrid(grid));
			if (file.kind !== 'probe-grid') throw new Error('the text is not a probe grid');
			for (const held of [grid, file.grid]) expect(held.toTexture(textures).seesSky).toBe(false);
		}
});

test('a probe inside a wall takes no validity, and the fill gives it its neighbours light', () => {
	// Light from +x, so a surface's light changes with its normal, and every probe bakes a
	// different value: a fill that reads the wrong neighbours then shows.
	const sh = new Float32Array(27);
	sh.fill(1, 0, 3);
	sh.fill(1, 9, 12);
	// A slab over x from 1.5 to 2.5: the probes at x = 2 stand inside it, and their rays meet its
	// back faces. Every other probe stands in the room and its rays meet the slab's front.
	const scene = {
		raycastBatchFaces(
			rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			const normals = hits.normals as Float32Array;
			for (let s = 0; s < hits.distances.length; s++) {
				const x = rays[s * 6] as number;
				hits.distances[s] = 1;
				normals[s * 3] = x / 3;
				normals[s * 3 + 1] = 0;
				normals[s * 3 + 2] = 0;
				backFacing[s] = x > 1.5 && x < 2.5 ? 1 : 0;
			}
		},
	} as unknown as Scene;
	const grey = [0.5, 0.5, 0.5] as const;
	const grid = bakeProbes(scene, {
		box: { min: [0, 0, 0], max: [3, 0.01, 0.01] },
		spacing: 1,
		samples: 64,
		environment: environmentOf(sh),
		albedo: () => grey,
	}).finish();
	expect(grid.counts).toEqual([4, 2, 2]);
	const at = (x: number, y: number, z: number) => x + 4 * (y + 2 * z);
	const wall = at(2, 0, 0);
	const left = at(1, 0, 0);
	const right = at(3, 0, 0);
	// The probe in the wall takes no light of its own, and the probes in the room keep theirs.
	expect(grid.validity[wall]).toBe(0);
	expect(grid.validity[left]).toBe(1);
	expect(grid.validity[right]).toBe(1);
	// The fill hands the wall's probes the mean light of the probes beside them, so the filter
	// around them stays smooth.
	const out = new Float32Array(3);
	const light = (probe: number) => {
		l1Irradiance(grid.coefficients, probe * PROBE_FLOATS, 1, 0, 0, out);
		return out[0] as number;
	};
	expect(light(wall)).toBeCloseTo((light(left) + light(right)) / 2, 5);
	expect(grid.skyVisibility[wall]).toBeCloseTo(0, 5);
});

test('a grid fits the 3D texture size that the core allows, and the bake refuses one that does not', () => {
	setErrorFixes(ERROR_FIXES);
	const caps = readFileSync(
		new URL('../../../../crates/null3d-gpu/src/caps.rs', import.meta.url),
		'utf8',
	);
	expect(caps).toContain(`pub const TEXTURE_3D_SIZE: u32 = ${VOLUME_TEXELS};`);
	expect(gridTexels(MOST_PROBES).every((side) => side <= VOLUME_TEXELS)).toBe(true);
	const scene = {} as unknown as Scene;
	// A box whose depth fits one probe more than the most along z, then exactly the most.
	const z = MOST_PROBES[2] * 0.5;
	expect(() =>
		bakeProbes(scene, { box: { min: [0, 0, 0], max: [1, 1, z] }, spacing: 0.5 }),
	).toThrow('E1108');
	expect(() =>
		bakeProbes(scene, { box: { min: [0, 0, 0], max: [1, 1, z - 0.5] }, spacing: 0.5 }),
	).not.toThrow();
});

/** A material whose row holds one constant emissive term, for the probe bake to read. */
function fakeMaterial(
	emissive: readonly [number, number, number],
	options: {
		intensity?: number;
		emissiveMap?: object;
		mapState?: boolean;
		address?: number;
	} = {},
): Material {
	const heap = new Float32Array(128);
	const address = options.address ?? 16;
	const row = address >>> 2;
	heap[row + C.MATERIAL_PARAM_EMISSIVE] = emissive[0];
	heap[row + C.MATERIAL_PARAM_EMISSIVE + 1] = emissive[1];
	heap[row + C.MATERIAL_PARAM_EMISSIVE + 2] = emissive[2];
	heap[row + C.MATERIAL_PARAM_EMISSIVE_INTENSITY] = options.intensity ?? 1;
	const core = {
		glue: { materialRow: () => address },
		heap: () => heap,
	} as unknown as CoreMemory;
	const mapState =
		options.mapState === false
			? undefined
			: {
					options: {
						...(options.emissiveMap ? { emissiveMap: options.emissiveMap } : {}),
					},
				};
	return { id: 1, core, mapState, live: true } as unknown as Material;
}

/** A scene light as the bake reads it, positioned by a world matrix. */
function fakeLight(
	kind: number,
	values: Record<number, number> = {},
	options: {
		position?: [number, number, number];
		linear?: [number, number, number];
		flags?: number;
		destroyedFrame?: number;
		matrix?: ArrayLike<number>;
		layerMask?: number;
	} = {},
): Light {
	const numbers = new Float64Array(C.LIGHT_VALUE_SHADOW_ANGULAR_SIZE + 1);
	numbers[C.LIGHT_VALUE_INTENSITY] = 1;
	numbers[C.LIGHT_VALUE_DECAY] = 2;
	numbers[C.LIGHT_VALUE_ANGLE] = Math.PI / 3;
	numbers[C.LIGHT_VALUE_WIDTH] = 1;
	numbers[C.LIGHT_VALUE_HEIGHT] = 1;
	numbers[C.LIGHT_VALUE_RADIUS] = 0.025;
	for (const [which, value] of Object.entries(values)) numbers[Number(which)] = value;
	const matrix = new Float64Array(16);
	if (options.matrix) matrix.set(options.matrix);
	else {
		matrix[0] = 1;
		matrix[5] = 1;
		matrix[10] = 1;
		matrix[15] = 1;
	}
	const position = options.position;
	if (position) {
		matrix[12] = position[0];
		matrix[13] = position[1];
		matrix[14] = position[2];
	}
	return {
		destroyedFrame: options.destroyedFrame ?? -1,
		flags: options.flags ?? C.FLAG_VISIBLE,
		layerMask: options.layerMask ?? C.LAYERS_DEFAULT,
		lightKind: kind,
		numbers,
		linear: new Float64Array(options.linear ?? [1, 1, 1]),
		getWorldMatrix(out: Float64Array) {
			out.set(matrix);
		},
	} as unknown as Light;
}

/** A local light for the bake's irradiance maths. */
function lampOf(kind: number, overrides: Partial<ProbeLamp> = {}): ProbeLamp {
	return {
		kind,
		color: [1, 1, 1],
		position: [0, 0, 1],
		forward: [0, 0, -1],
		xAxis: [1, 0, 0],
		yAxis: [0, 1, 0],
		range: 10,
		decay: 2,
		angle: Math.PI / 3,
		penumbra: 0,
		width: 1,
		height: 1,
		radius: 0.025,
		...overrides,
	};
}

test('a point light fades by distance, its range window and the surface angle', () => {
	const lamp = lampOf(C.LIGHT_KIND_POINT, {
		position: [3, 0, 0],
		color: [2, 1, 0.5],
		range: 10,
	});
	const out = new Float32Array(3);
	expect(lampIrradiance(lamp, 0, 0, 0, 1, 0, 0, out)).toBe(true);
	const window = (1 - (3 / 10) ** 4) ** 2;
	const expected = [2, 1, 0.5].map((value) => (value * window) / 9);
	for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(expected[c] as number, 6);
	// A surface turned away from the light takes none of it.
	expect(lampIrradiance(lamp, 0, 0, 0, -1, 0, 0, out)).toBe(false);
	// A surface at the end of the range takes none, and one inside takes the range window.
	const edge = lampOf(C.LIGHT_KIND_POINT, {
		position: [0, 0, 10],
		range: 10,
	});
	expect(lampIrradiance(edge, 0, 0, 0, 0, 0, 1, out)).toBe(false);
	const near = lampOf(C.LIGHT_KIND_POINT, {
		position: [0, 0, 1],
		range: 10,
		decay: 0,
	});
	expect(lampIrradiance(near, 0, 0, 0, 0, 0, 1, out)).toBe(true);
	expect(out[0]).toBeCloseTo((1 - (1 / 10) ** 4) ** 2, 6);
});

test('a spot light trims its cone with a smooth penumbra', () => {
	const lamp = lampOf(C.LIGHT_KIND_SPOT, {
		position: [2, 0, 0],
		forward: [-1, 0, 0],
		angle: 0.5,
		penumbra: 0.5,
	});
	const out = new Float32Array(3);
	expect(lampIrradiance(lamp, 0, 0, 0, 1, 0, 0, out)).toBe(true);
	const axis = (1 - (2 / 10) ** 4) ** 2 / 4;
	expect(out[0]).toBeCloseTo(axis, 6);
	// Halfway through the penumbra the light is part way down the smooth step.
	const cosine = 2 / Math.sqrt(5);
	expect(lampIrradiance(lamp, 0, 1, 0, 1, 0, 0, out)).toBe(true);
	const cone = Math.cos(0.5);
	const edge = Math.cos(0.25);
	const k = (cosine - cone) / (edge - cone);
	const smooth = k * k * (3 - 2 * k);
	const distance = Math.hypot(2, 1);
	const falloff = (1 - (distance / 10) ** 4) ** 2 / (distance * distance);
	expect(out[0]).toBeCloseTo(cosine * falloff * smooth, 5);
	expect(lampIrradiance(lamp, 0, 2, 0, 1, 0, 0, out)).toBe(false);
	// With no penumbra, the cone stays whole up to its edge and stops there.
	const hard = { ...lamp, penumbra: 0 };
	expect(lampIrradiance(hard, 0, 1, 0, 1, 0, 0, out)).toBe(true);
	expect(out[0]).toBeCloseTo(cosine * falloff, 5);
	expect(lampIrradiance(hard, 0, 2, 0, 1, 0, 0, out)).toBe(false);
});

test('a rectangle light gives the shader’s diffuse form factor with its range window', () => {
	const width = 0.01;
	const lamp = lampOf(C.LIGHT_KIND_RECT, {
		position: [0, 0, 1],
		width,
		height: width,
		color: [1, 2, 3],
	});
	const out = new Float32Array(3);
	expect(lampIrradiance(lamp, 0, 0, 0, 0, 0, 1, out)).toBe(true);
	const window = (1 - (1 / 10) ** 4) ** 2;
	// A small light's irradiance is its radiance times its area over the squared distance.
	for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo((c + 1) * window * width * width, 6);
	// A surface behind the light's plane takes none of it.
	expect(lampIrradiance(lamp, 0, 0, 2, 0, 0, -1, out)).toBe(false);
	// Past the light's range it gives nothing.
	expect(lampIrradiance({ ...lamp, range: 0.5 }, 0, 0, 0, 0, 0, 1, out)).toBe(false);
});

test('a tube light shades as the rectangle through its axis', () => {
	const width = 0.02;
	const radius = 0.005;
	const lamp = lampOf(C.LIGHT_KIND_TUBE, {
		position: [0, 0, 1],
		forward: [1, 0, 0],
		width,
		radius,
	});
	const out = new Float32Array(3);
	expect(lampIrradiance(lamp, 0, 0, 0, 0, 0, 1, out)).toBe(true);
	const window = (1 - (1 / 10) ** 4) ** 2;
	expect(out[0]).toBeCloseTo(window * width * 2 * radius, 6);
});

test('material emissive reads constant linear radiance and skips maps and custom materials', () => {
	const out = new Float32Array(3);
	const material = fakeMaterial([0.25, 0.5, 0.75], { intensity: 2 });
	expect(materialEmissive(material, out)).toBe(true);
	expect(Array.from(out)).toEqual([0.5, 1, 1.5]);
	// A constant emissive color beside an emissive map cannot be resolved from the row alone.
	expect(materialEmissive(fakeMaterial([1, 1, 1], { emissiveMap: {} }), out)).toBe(false);
	expect(materialEmissive(fakeMaterial([1, 1, 1], { mapState: false }), out)).toBe(false);
	expect(materialEmissive(fakeMaterial([1, 1, 1], { address: 0 }), out)).toBe(false);
	expect(materialEmissive(undefined, out)).toBe(false);
	// Zero or negative emissive values add no light.
	out.fill(1);
	expect(materialEmissive(fakeMaterial([0, 0, 0]), out)).toBe(false);
	expect(Array.from(out)).toEqual([0, 0, 0]);
});

test('the bake reads point, spot and area lights from the scene’s light objects', () => {
	const point = fakeLight(
		C.LIGHT_KIND_POINT,
		{
			[C.LIGHT_VALUE_INTENSITY]: 3,
			[C.LIGHT_VALUE_RANGE]: 8,
			[C.LIGHT_VALUE_DECAY]: 1.5,
		},
		{ position: [1, 2, 3], linear: [0.5, 0.25, 0.125] },
	);
	const matrix = new Float64Array(16);
	matrix.set([0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 4, 5, 6, 1]);
	const spot = fakeLight(
		C.LIGHT_KIND_SPOT,
		{
			[C.LIGHT_VALUE_INTENSITY]: 2,
			[C.LIGHT_VALUE_RANGE]: 5,
			[C.LIGHT_VALUE_ANGLE]: 0.4,
			[C.LIGHT_VALUE_PENUMBRA]: 0.3,
		},
		{ matrix },
	);
	const read = new Float64Array(16);
	const pointLamp = probeLamp(point, read);
	expect(pointLamp?.kind).toBe(C.LIGHT_KIND_POINT);
	expect(pointLamp?.position).toEqual([1, 2, 3]);
	expect(pointLamp?.forward[0]).toBeCloseTo(0, 8);
	expect(pointLamp?.forward[1]).toBeCloseTo(0, 8);
	expect(pointLamp?.forward[2]).toBe(-1);
	expect(pointLamp?.color).toEqual([1.5, 0.75, 0.375]);
	expect(pointLamp?.range).toBe(8);
	expect(pointLamp?.decay).toBe(1.5);
	const spotLamp = probeLamp(spot, read);
	expect(spotLamp?.position).toEqual([4, 5, 6]);
	expect(spotLamp?.forward[0]).toBe(1);
	expect(spotLamp?.forward[1]).toBeCloseTo(0, 8);
	expect(spotLamp?.forward[2]).toBeCloseTo(0, 8);
	expect(spotLamp?.angle).toBe(0.4);
	expect(spotLamp?.penumbra).toBe(0.3);
	// Hidden, destroyed, dark and unsupported kinds are left out.
	expect(
		probeLamp(fakeLight(C.LIGHT_KIND_POINT, { [C.LIGHT_VALUE_RANGE]: 4 }, { flags: 0 }), read),
	).toBeUndefined();
	expect(
		probeLamp(
			fakeLight(C.LIGHT_KIND_POINT, { [C.LIGHT_VALUE_RANGE]: 4 }, { destroyedFrame: 2 }),
			read,
		),
	).toBeUndefined();
	expect(
		probeLamp(
			fakeLight(C.LIGHT_KIND_POINT, { [C.LIGHT_VALUE_RANGE]: 4 }, { linear: [0, 0, 0] }),
			read,
		),
	).toBeUndefined();
	expect(probeLamp(fakeLight(C.LIGHT_KIND_DIRECTIONAL), read)).toBeUndefined();
});

test('target material reads a mesh’s material and each part’s material of a batch', () => {
	const material = fakeMaterial([1, 1, 1]);
	const second = fakeMaterial([0, 1, 0]);
	const mesh = {
		lightingRole: LIGHTING_MESH,
		material,
	} as unknown as QueryTarget;
	expect(targetMaterial(mesh)).toBe(material);
	const single = {
		uses: { materials: [material] },
	} as unknown as QueryTarget;
	expect(targetMaterial(single)).toBe(material);
	const multi = {
		uses: { materials: [material, second] },
	} as unknown as QueryTarget;
	expect(targetMaterial(multi, 0)).toBe(material);
	expect(targetMaterial(multi, 1)).toBe(second);
	expect(targetMaterial(multi, 2)).toBeUndefined();
	expect(targetMaterial(multi, -1)).toBeUndefined();
	const same = {
		uses: { materials: [material, material] },
	} as unknown as QueryTarget;
	expect(targetMaterial(same, 0)).toBe(material);
	expect(targetMaterial(same, 1)).toBe(material);
	expect(targetMaterial(null)).toBeUndefined();
});

test('a live grid with fixed bounce packs the second block along the cheapest fitting axis', () => {
	setErrorFixes(ERROR_FIXES);
	expect(probeLayout([2, 2, 2], true)).toEqual({
		axis: 'z',
		width: 2,
		height: 2,
		depth: 28,
	});
	expect(probeLayout([4, 2, 35], true).axis).toBe('x');
	expect(probeLayout([2, 4, 35], true).axis).toBe('y');
	expect(() => probeLayout([128, 128, 35], true)).toThrow('E1108');
});

test('packing a live grid with fixed bounce places the second block without touching the first', () => {
	for (const counts of [
		[2, 2, 2],
		[4, 2, 35],
		[2, 4, 35],
	] as ProbeCounts[]) {
		const [nx, ny, nz] = counts;
		const stride = nz + 2;
		const layout = probeLayout(counts, true);
		const probes = nx * ny * nz;
		const coefficients = new Float32Array(probes * PROBE_FLOATS);
		const fixed = new Float32Array(probes * PROBE_FLOATS);
		for (let p = 0; p < probes; p++)
			for (let c = 0; c < PROBE_FLOATS; c++) {
				coefficients[p * PROBE_FLOATS + c] = p + c / 16;
				fixed[p * PROBE_FLOATS + c] = -1 - p - c / 16;
			}
		const validity = new Float32Array(probes).fill(1);
		const sky = new Float32Array(probes * 4).fill(0.5);
		const { width: w, height: h, depth: d } = layout;
		expect([w, h, d]).toEqual(gridTexels(counts, true));
		const texels = new Uint16Array(w * h * d * 4);
		packProbes(counts, coefficients, validity, sky, texels, toHalfFloat, true, fixed);
		const read = (x: number, y: number, z: number, c: number) =>
			texels[((z * h + y) * w + x) * 4 + c] as number;
		let checked = 0;
		for (const [i, j, k] of [
			[0, 0, 0],
			[1, 1, 2],
			[3, 1, 20],
			[nx - 1, ny - 1, nz - 1],
		] as const) {
			if (i >= nx || j >= ny || k >= nz) continue;
			const p = (k * ny + j) * nx + i;
			for (let s = 0; s < 3; s++) {
				for (let c = 0; c < 4; c++) {
					const fx = layout.axis === 'x' ? nx + 1 + i : i;
					const fy = layout.axis === 'y' ? ny + 1 + j : j;
					const mainZ = s * stride + 1 + k;
					const fixedZ = layout.axis === 'z' ? (4 + s) * stride + 1 + k : s * stride + 1 + k;
					expect(read(i, j, mainZ, c)).toBe(
						toHalfFloat(coefficients[p * PROBE_FLOATS + s * 4 + c] as number),
					);
					expect(read(fx, fy, fixedZ, c)).toBe(
						toHalfFloat(fixed[p * PROBE_FLOATS + s * 4 + c] as number),
					);
				}
			}
			expect(read(i, j, 3 * stride + 1 + k, 0)).toBe(toHalfFloat(0.5));
			expect(read(i, j, 3 * stride + 1 + k, 1)).toBe(toHalfFloat(0.5));
			checked++;
		}
		expect(checked).toBeGreaterThan(0);
		// The gap between the main and fixed blocks stays zero.
		if (layout.axis === 'x') expect(read(nx, 0, 1, 0)).toBe(0);
		if (layout.axis === 'y') expect(read(0, ny, 1, 0)).toBe(0);
	}
});

/**
 * A closed box room with the probe at [0, 0, -1], and an optional partition at z = 0 between the
 * probe side and the lamp side. An optional emissive window sits behind the partition at z = 0.5.
 */
function twoRoomScene(options: { partition: boolean; lamp?: Light; window?: Material }): Scene {
	const windowObject = options.window
		? ({ lightingRole: LIGHTING_MESH, material: options.window } as unknown as QueryTarget)
		: null;
	return {
		litLights: new Set(options.lamp ? [options.lamp] : []),
		raycastBatchFaces(
			rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			const count = rays.length / 6;
			for (let s = 0; s < count; s++) {
				const ox = rays[s * 6] as number;
				const oy = rays[s * 6 + 1] as number;
				const oz = rays[s * 6 + 2] as number;
				const dx = rays[s * 6 + 3] as number;
				const dy = rays[s * 6 + 4] as number;
				const dz = rays[s * 6 + 5] as number;
				let near = Number.POSITIVE_INFINITY;
				let nx = 0;
				let ny = 0;
				let nz = 0;
				let object: QueryTarget | null = null;
				const hit = (t: number, ax: number, ay: number, az: number, at: QueryTarget | null) => {
					if (!(t > 1e-6 && t < near)) return;
					near = t;
					nx = ax;
					ny = ay;
					nz = az;
					object = at;
				};
				if (dx > 0) {
					const t = (2 - ox) / dx;
					const y = oy + dy * t;
					const z = oz + dz * t;
					if (Math.abs(y) <= 2 && z >= -3 && z <= 2) hit(t, -1, 0, 0, null);
				}
				if (dx < 0) {
					const t = (-2 - ox) / dx;
					const y = oy + dy * t;
					const z = oz + dz * t;
					if (Math.abs(y) <= 2 && z >= -3 && z <= 2) hit(t, 1, 0, 0, null);
				}
				if (dy > 0) {
					const t = (2 - oy) / dy;
					const x = ox + dx * t;
					const z = oz + dz * t;
					if (Math.abs(x) <= 2 && z >= -3 && z <= 2) hit(t, 0, -1, 0, null);
				}
				if (dy < 0) {
					const t = (-2 - oy) / dy;
					const x = ox + dx * t;
					const z = oz + dz * t;
					if (Math.abs(x) <= 2 && z >= -3 && z <= 2) hit(t, 0, 1, 0, null);
				}
				if (dz > 0) {
					const t = (2 - oz) / dz;
					const x = ox + dx * t;
					const y = oy + dy * t;
					if (Math.abs(x) <= 2 && Math.abs(y) <= 2) hit(t, 0, 0, -1, null);
				}
				if (dz < 0) {
					const t = (-3 - oz) / dz;
					const x = ox + dx * t;
					const y = oy + dy * t;
					if (Math.abs(x) <= 2 && Math.abs(y) <= 2) hit(t, 0, 0, 1, null);
				}
				if (options.partition && Math.abs(dz) > 1e-9) {
					const t = -oz / dz;
					const x = ox + dx * t;
					const y = oy + dy * t;
					if (Math.abs(x) <= 2 && Math.abs(y) <= 2) hit(t, 0, 0, -1, null);
				}
				if (options.window && dz > 1e-9) {
					const t = (0.5 - oz) / dz;
					const x = ox + dx * t;
					const y = oy + dy * t;
					if (Math.abs(x) <= 1 && Math.abs(y) <= 1) hit(t, 0, 0, -1, windowObject);
				}
				hits.distances[s] = near;
				backFacing[s] = 0;
				if (hits.objects) hits.objects[s] = object;
				hits.points?.set([ox + dx * near, oy + dy * near, oz + dz * near], s * 3);
				hits.normals?.set([nx, ny, nz], s * 3);
			}
		},
	} as unknown as Scene;
}

/** A scene whose rays all hit a sphere of radius 1 around the probe, facing inward. */
function sphereScene(
	options: {
		material?: Material;
		materials?: readonly Material[];
		parts?: readonly number[];
		lamp?: Light;
		blockShadows?: boolean;
	} = {},
): Scene {
	const object = options.material
		? ({
				lightingRole: LIGHTING_MESH,
				material: options.material,
			} as unknown as QueryTarget)
		: options.materials
			? ({ uses: { materials: options.materials } } as unknown as QueryTarget)
			: null;
	return {
		litLights: new Set(options.lamp ? [options.lamp] : []),
		raycastBatchFaces(
			rays: Float32Array,
			_options: unknown,
			hits: RaycastBatchHits,
			backFacing: Uint8Array,
		) {
			const count = rays.length / 6;
			for (let s = 0; s < count; s++) {
				const ox = rays[s * 6] as number;
				const oy = rays[s * 6 + 1] as number;
				const oz = rays[s * 6 + 2] as number;
				const dx = rays[s * 6 + 3] as number;
				const dy = rays[s * 6 + 4] as number;
				const dz = rays[s * 6 + 5] as number;
				if (options.blockShadows && Math.hypot(ox, oy, oz) > 0.5) {
					hits.distances[s] = 0.5;
					backFacing[s] = 0;
					continue;
				}
				hits.distances[s] = 1;
				if (hits.objects) hits.objects[s] = object;
				if (hits.parts) hits.parts[s] = options.parts?.[s] ?? 0;
				hits.points?.set(
					[
						(rays[s * 6] as number) + dx,
						(rays[s * 6 + 1] as number) + dy,
						(rays[s * 6 + 2] as number) + dz,
					],
					s * 3,
				);
				hits.normals?.set([-dx, -dy, -dz], s * 3);
				backFacing[s] = 0;
			}
		},
	} as unknown as Scene;
}

test('the bake adds constant emissive radiance even when the scene gives no albedo', () => {
	const material = fakeMaterial([0.5, 0.25, 0.1], { intensity: 2 });
	const scene = sphereScene({ material });
	const plain = bakeProbes(scene, {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] },
		samples: 1024,
	}).finish();
	const emitted = [1, 0.5, 0.2];
	for (let c = 0; c < 3; c++)
		expect(plain.coefficients[c]).toBeCloseTo((emitted[c] as number) * 0.282095 * 4 * Math.PI, 4);
	const out = new Float32Array(3);
	l1Irradiance(plain.coefficients, 0, 0, 1, 0, out);
	for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo((emitted[c] as number) * Math.PI, 4);
	// A live grid keeps the emissive bounce separate from the white-sky bounce.
	const live = bakeProbes(scene, {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] },
		samples: 1024,
		liveBounce: true,
	}).finish();
	expect(live.fixedCoefficients).toBeDefined();
	expect(live.coefficients.every((value) => value === 0)).toBe(true);
	for (let c = 0; c < 3; c++)
		expect(live.fixedCoefficients![c]).toBeCloseTo(
			(emitted[c] as number) * 0.282095 * 4 * Math.PI,
			4,
		);
});

test('the bake reflects direct light from a local lamp into the grid', () => {
	const lamp = fakeLight(
		C.LIGHT_KIND_POINT,
		{
			[C.LIGHT_VALUE_INTENSITY]: 2,
			[C.LIGHT_VALUE_RANGE]: 10,
			[C.LIGHT_VALUE_DECAY]: 2,
		},
		{ linear: [1, 2, 3] },
	);
	const scene = sphereScene({ lamp });
	const albedo = [0.5, 0.25, 0.1] as const;
	const window = (1 - (1 / 10) ** 4) ** 2;
	const options = {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] } as const,
		samples: 1024,
		bounces: 1,
		albedo: () => albedo,
	};
	const plain = bakeProbes(scene, options).finish();
	const out = new Float32Array(3);
	l1Irradiance(plain.coefficients, 0, 0, 1, 0, out);
	for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(albedo[c]! * (c + 1) * 2 * window, 4);
	const live = bakeProbes(scene, { ...options, liveBounce: true }).finish();
	expect(live.fixedCoefficients).toBeDefined();
	l1Irradiance(live.fixedCoefficients!, 0, 0, 1, 0, out);
	for (let c = 0; c < 3; c++) expect(out[c]).toBeCloseTo(albedo[c]! * (c + 1) * 2 * window, 4);
});

test('the bake resolves emissive from the hit part of multi-material and same-material batches', () => {
	const wall = fakeMaterial([0, 0, 0]);
	const window = fakeMaterial([1, 0.5, 0.25]);
	const samples = 1024;
	const options = { box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] } as const, samples };
	const windowOnly = bakeProbes(sphereScene({ material: window }), options).finish();
	expect(windowOnly.coefficients[0]).toBeGreaterThan(0);
	// A multi-material batch: only front hits on its second part glow.
	const mixed = Array.from({ length: samples }, (_, s) => (s < samples / 4 ? 1 : 0));
	const multi = bakeProbes(
		sphereScene({ materials: [wall, window], parts: mixed }),
		options,
	).finish();
	expect(multi.coefficients[0]).toBeCloseTo((windowOnly.coefficients[0] as number) / 4, 4);
	// A batch whose two parts share one material counts both parts, not none.
	const split = Array.from({ length: samples }, (_, s) => s % 2);
	const same = bakeProbes(
		sphereScene({ materials: [window, window], parts: split }),
		options,
	).finish();
	expect(same.coefficients[0]).toBeCloseTo(windowOnly.coefficients[0] as number, 4);
});

test('the bake counts only local lights on the layers it reads', () => {
	const lamp = fakeLight(
		C.LIGHT_KIND_POINT,
		{
			[C.LIGHT_VALUE_INTENSITY]: 2,
			[C.LIGHT_VALUE_RANGE]: 10,
			[C.LIGHT_VALUE_DECAY]: 2,
		},
		{ position: [0, 0, 1], layerMask: 2 },
	);
	const options = {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] } as const,
		samples: 64,
		albedo: () => [0.5, 0.5, 0.5] as const,
	};
	const left = bakeProbes(sphereScene({ lamp }), { ...options, layers: 1 }).finish();
	expect(left.coefficients.every((value) => value === 0)).toBe(true);
	const right = bakeProbes(sphereScene({ lamp }), { ...options, layers: 2 }).finish();
	expect(right.coefficients[0]).toBeGreaterThan(0);
	const both = bakeProbes(sphereScene({ lamp }), { ...options, layers: 3 }).finish();
	expect(both.coefficients[0]).toBeCloseTo(right.coefficients[0] as number, 5);
});

test('an area light whose center lies behind the surface plane still casts its visibility ray', () => {
	// The panel stands upright through the plane, with its center half a meter behind it.
	const lamp = fakeLight(
		C.LIGHT_KIND_RECT,
		{
			[C.LIGHT_VALUE_INTENSITY]: 5,
			[C.LIGHT_VALUE_RANGE]: 10,
			[C.LIGHT_VALUE_DECAY]: 0,
			[C.LIGHT_VALUE_WIDTH]: 1,
			[C.LIGHT_VALUE_HEIGHT]: 2,
		},
		{
			position: [0, 0, -1.5],
			matrix: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, -1.5, 1],
		},
	);
	const planeScene = (blocked: boolean): Scene =>
		({
			litLights: new Set([lamp]),
			raycastBatchFaces(
				rays: Float32Array,
				_options: unknown,
				hits: RaycastBatchHits,
				backFacing: Uint8Array,
			) {
				const count = rays.length / 6;
				for (let s = 0; s < count; s++) {
					const ox = rays[s * 6] as number;
					const oy = rays[s * 6 + 1] as number;
					const oz = rays[s * 6 + 2] as number;
					const dx = rays[s * 6 + 3] as number;
					const dy = rays[s * 6 + 4] as number;
					const dz = rays[s * 6 + 5] as number;
					backFacing[s] = 0;
					if (oz === 0) {
						const near = dz < -1e-6 ? -1 / dz : -1;
						hits.distances[s] = near > 0 ? near : -1;
						if (near > 0) {
							if (hits.objects) hits.objects[s] = null;
							if (hits.parts) hits.parts[s] = 0;
							hits.points?.set([ox + dx * near, oy + dy * near, -1], s * 3);
							hits.normals?.set([0, 0, 1], s * 3);
						}
					} else {
						hits.distances[s] = blocked ? 0.1 : -1;
					}
				}
			},
		}) as unknown as Scene;
	const options = {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] } as const,
		samples: 64,
		albedo: () => [0.5, 0.5, 0.5] as const,
	};
	const clear = bakeProbes(planeScene(false), options).finish();
	expect(clear.coefficients[0]).toBeGreaterThan(0);
	const hidden = bakeProbes(planeScene(true), options).finish();
	expect(hidden.coefficients.every((value) => value === 0)).toBe(true);
});

test('a lamp behind an occluder sends no bounce light, with or without screen shadows', () => {
	const values = {
		[C.LIGHT_VALUE_INTENSITY]: 2,
		[C.LIGHT_VALUE_RANGE]: 10,
		[C.LIGHT_VALUE_DECAY]: 2,
	};
	const albedo = [0.5, 0.5, 0.5] as const;
	const options = {
		box: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] } as const,
		samples: 64,
		albedo: () => albedo,
	};
	for (const flags of [C.FLAG_VISIBLE, C.FLAG_VISIBLE | C.FLAG_CAST_SHADOWS]) {
		const lamp = fakeLight(C.LIGHT_KIND_POINT, values, { flags });
		const clear = bakeProbes(sphereScene({ lamp }), options).finish();
		expect(clear.coefficients[0]).toBeGreaterThan(0);
		const blocked = bakeProbes(sphereScene({ lamp, blockShadows: true }), options).finish();
		expect(blocked.coefficients.every((value) => value === 0)).toBe(true);
	}
});

test('a lamp or lit window in the next room sends no bounce through the partition', () => {
	const tubeMatrix = new Float64Array([0, 1, 0, 0, 0, 0, -1, 0, -1, 0, 0, 0, 0, 0, 1, 1]);
	const values = { [C.LIGHT_VALUE_RANGE]: 20, [C.LIGHT_VALUE_DECAY]: 0 };
	const lamps = [
		[
			'point',
			fakeLight(
				C.LIGHT_KIND_POINT,
				{ ...values, [C.LIGHT_VALUE_INTENSITY]: 2 },
				{
					position: [0, 0, 1],
				},
			),
		],
		[
			'spot',
			fakeLight(
				C.LIGHT_KIND_SPOT,
				{
					...values,
					[C.LIGHT_VALUE_INTENSITY]: 2,
					[C.LIGHT_VALUE_ANGLE]: Math.PI / 2,
					[C.LIGHT_VALUE_PENUMBRA]: 0,
				},
				{ position: [0, 0, 1] },
			),
		],
		[
			'rectangle',
			fakeLight(
				C.LIGHT_KIND_RECT,
				{
					...values,
					[C.LIGHT_VALUE_INTENSITY]: 5,
					[C.LIGHT_VALUE_WIDTH]: 1,
					[C.LIGHT_VALUE_HEIGHT]: 1,
				},
				{ position: [0, 0, 1] },
			),
		],
		[
			'tube',
			fakeLight(
				C.LIGHT_KIND_TUBE,
				{
					...values,
					[C.LIGHT_VALUE_INTENSITY]: 5,
					[C.LIGHT_VALUE_WIDTH]: 1,
					[C.LIGHT_VALUE_RADIUS]: 0.05,
				},
				{ matrix: tubeMatrix },
			),
		],
	] as const;
	const options = {
		box: { min: [0, 0, -1], max: [0.01, 0.01, -0.99] } as const,
		spacing: 0.01,
		samples: 256,
		albedo: () => [0.5, 0.5, 0.5] as const,
	};
	for (const [name, lamp] of lamps) {
		const open = bakeProbes(twoRoomScene({ partition: false, lamp }), options).finish();
		expect(
			open.coefficients.some((value) => value > 0),
			name,
		).toBe(true);
		const blocked = bakeProbes(twoRoomScene({ partition: true, lamp }), options).finish();
		expect(Math.max(...blocked.coefficients), name).toBe(0);
	}
	const window = fakeMaterial([1, 0.5, 0.2], { intensity: 2 });
	const windowOptions = {
		box: { min: [0, 0, -1], max: [0.01, 0.01, -0.99] } as const,
		spacing: 0.01,
		samples: 512,
	};
	const lit = bakeProbes(twoRoomScene({ partition: false, window }), windowOptions).finish();
	expect(lit.coefficients.some((value) => value > 0)).toBe(true);
	const hidden = bakeProbes(twoRoomScene({ partition: true, window }), windowOptions).finish();
	expect(Math.max(...hidden.coefficients)).toBe(0);
});

/** One probe's place in the middle of `sphereScene`, whose walls lie 1 m away. */
const MIDDLE = { min: [0, 0, 0], max: [0.01, 0.01, 0.01] } as const;
/** The first coefficient of a probe that sees one radiance on every side. */
const ALL_ROUND = 0.282095 * 4 * Math.PI;

test('the light of a glowing room bounces on, up to the count that the bake is given', () => {
	const material = fakeMaterial([1, 0.5, 0.25]);
	const albedo = [0.5, 0.4, 0.8] as const;
	for (const liveBounce of [false, true])
		for (const [bounces, met] of [
			[1, 1],
			[2, 2],
			[5, 5],
			[undefined, 8],
		] as const) {
			const grid = bakeProbes(sphereScene({ material }), {
				box: MIDDLE,
				// The walls lie a hundred spacings away, and a closed room's light still reaches them.
				spacing: 0.01,
				samples: 1024,
				liveBounce,
				bounces,
				albedo: () => albedo,
			}).finish();
			const block = liveBounce ? grid.fixedCoefficients! : grid.coefficients;
			// Inside a closed ball, each bounce sends on the share of the light that the wall's color keeps.
			for (const [c, glow] of [1, 0.5, 0.25].entries()) {
				const keeps = albedo[c] as number;
				const light = (glow * (1 - keeps ** met)) / (1 - keeps);
				expect((block[c] as number) / (light * ALL_ROUND)).toBeCloseTo(1, 3);
			}
			expect(grid.laterBounces).toBe(met > 1);
		}
});

test('a surface can give the sky another color than lamps and later bounces', () => {
	const lamp = fakeLight(C.LIGHT_KIND_POINT, {
		[C.LIGHT_VALUE_INTENSITY]: 1,
		[C.LIGHT_VALUE_RANGE]: 1000,
	});
	const sh = new Float32Array(27);
	sh[0] = 1 / 0.886227;
	const light = (options: {
		lamp?: Light;
		environment?: Environment;
		bounces: number;
		sky?: boolean;
	}) =>
		(bakeProbes(sphereScene({ lamp: options.lamp }), {
			box: MIDDLE,
			samples: 256,
			environment: options.environment,
			bounces: options.bounces,
			albedo: (_object, _instance, _normal, fromSky) => {
				if (!fromSky) return [0.5, 0.5, 0.5];
				return options.sky === false ? undefined : [2, 2, 2];
			},
		}).finish().coefficients[0] as number) /
		(ALL_ROUND / Math.PI);
	expect(light({ environment: environmentOf(sh), bounces: 1 })).toBeCloseTo(2, 2);
	expect(light({ lamp, bounces: 1 })).toBeCloseTo(0.5, 2);
	expect(light({ lamp, bounces: 2 })).toBeCloseTo(0.75, 2);
	// No color for the sky leaves the lamp its own.
	const environment = environmentOf(sh);
	expect(light({ lamp, environment, bounces: 1, sky: false })).toBeCloseTo(0.5, 2);
});

test('a wall never sends back more light than it takes in a later bounce', () => {
	const grid = bakeProbes(sphereScene({ material: fakeMaterial([1, 1, 1]) }), {
		box: MIDDLE,
		samples: 256,
		bounces: 4,
		albedo: () => [3, 1, 1],
	}).finish();
	expect((grid.coefficients[0] as number) / ALL_ROUND).toBeCloseTo(4, 3);
	expect(grid.coefficients[0]).toBeCloseTo(grid.coefficients[1] as number, 4);
});

test('the environment of a plain bake bounces once, since each hit takes the whole sky', () => {
	const sh = new Float32Array(27);
	sh[0] = 1;
	const bake = (bounces: number) =>
		bakeProbes(sphereScene(), {
			box: MIDDLE,
			samples: 64,
			environment: environmentOf(sh),
			bounces,
			albedo: () => [0.5, 0.5, 0.5],
		}).finish();
	const [once, more] = [bake(1), bake(8)];
	expect(once.coefficients[0]).toBeGreaterThan(0);
	expect(Array.from(more.coefficients)).toEqual(Array.from(once.coefficients));
	expect(more.laterBounces).toBe(false);
});

test('the bake counts its bounces in its progress, and ends at the whole count of probes', () => {
	const options = {
		box: { min: [1, 1, 1], max: [3, 3, 3] },
		spacing: 1,
		samples: 32,
		liveBounce: true,
		bounces: 4,
		albedo: () => [0.8, 0.8, 0.8] as const,
	} as const;
	const whole = bakeProbes(openGround(true), options).finish();
	const bake = bakeProbes(openGround(true), options);
	let last = 0;
	let calls = 0;
	while (!bake.step(5)) {
		expect(bake.done).toBeGreaterThanOrEqual(last);
		expect(bake.done).toBeLessThan(bake.total);
		last = bake.done;
		calls++;
	}
	// Four bounces of 27 probes, five at a time.
	expect(calls + 1).toBe(Math.ceil((4 * 27) / 5));
	expect(bake.done).toBe(bake.total);
	expect(Array.from(bake.grid.coefficients)).toEqual(Array.from(whole.coefficients));
	expect(bake.step()).toBe(true);
	expect(Array.from(bake.grid.coefficients)).toEqual(Array.from(whole.coefficients));
});

test('the bake reads its own light at a surface as the shader reads it at a pixel', () => {
	const counts: ProbeCounts = [3, 2, 4];
	const probes = 24;
	const values = Float32Array.from({ length: probes * PROBE_FLOATS }, (_, k) =>
		k % PROBE_FLOATS < 3 ? 1 + ((k * 7) % 5) : ((k * 3) % 7) * 0.1 - 0.3,
	);
	const validity = Float32Array.from({ length: probes }, (_, p) => Number(p % 5 !== 0));
	const placed = {
		origin: new Float32Array([-1, 0, 2]),
		spacing: new Float32Array([1, 2, 0.5]),
		counts,
		validity,
	};
	const sky = new Float32Array(probes * 4);
	const [mine, theirs] = [new Float32Array(3), new Float32Array(4)];
	const work = new Float32Array(PROBE_CHANNELS);
	type Place = readonly [number, number, number, number, number, number];
	const places: Place[] = [
		[-0.4, 0.9, 2.6, 0, 1, 0],
		[0.7, 1.3, 3.4, 0.6, 0, -0.8],
		[1, 0, 2, 1, 0, 0],
		[1, 2, 3.5, 1, 0, 0],
	];
	for (const liveBounce of [false, true])
		for (const at of places) {
			gridBounce({ ...placed, liveBounce }, values, false, ...at, mine);
			sampleGrid(
				...([values, validity, sky, counts, placed.origin, placed.spacing] as const),
				...at,
				...([work, theirs, liveBounce] as const),
			);
			for (let c = 0; c < 3; c++) expect(mine[c]).toBeCloseTo(theirs[c] as number, 4);
			expect(mine[0]).toBeGreaterThan(0);
		}
	// Past the box, the light holds for one spacing and is gone after two, where the sky takes over.
	const light = (x: number, fades: boolean) =>
		gridBounce({ ...placed, liveBounce: true }, values, fades, x, 1, 3, 0, 1, 0, mine)
			? (mine[0] as number)
			: 0;
	expect(light(2, true)).toBeCloseTo(light(1, true), 4);
	expect(light(2.5, true)).toBeCloseTo(light(1, true) / 2, 4);
	expect(light(3.1, true)).toBe(0);
	expect(light(3.1, false)).toBeCloseTo(light(1, true), 4);
});

test('a page gives the glow of what the bake cannot read, by its material', () => {
	const own = fakeMaterial([0, 0, 0], { mapState: false });
	const seen: unknown[] = [];
	const bake = (told: readonly [number, number, number] | undefined, material: Material) =>
		bakeProbes(sphereScene({ material }), {
			box: MIDDLE,
			samples: 64,
			emissive: (_, instance, hit) => {
				seen.push(hit, instance);
				return told;
			},
		}).finish().coefficients[0] as number;
	expect(bake([2, 1, 1], own) / ALL_ROUND).toBeCloseTo(2, 3);
	expect(seen.slice(0, 2)).toEqual([own, 0]);
	// Nothing told keeps what the bake reads itself, and zeros turn a glow off.
	const glowing = fakeMaterial([3, 1, 1]);
	expect(bake(undefined, own)).toBe(0);
	expect(bake(undefined, glowing) / ALL_ROUND).toBeCloseTo(3, 3);
	expect(bake([0, 0, 0], glowing)).toBe(0);
});

test('a lamp shines through its own fixture within the clearance that the bake is given', () => {
	const lamp = fakeLight(C.LIGHT_KIND_POINT, {
		[C.LIGHT_VALUE_INTENSITY]: 2,
		[C.LIGHT_VALUE_RANGE]: 10,
	});
	// The blocker stands half a meter from the wall, and as far from the lamp in the middle.
	const light = (lampClearance?: number) =>
		bakeProbes(sphereScene({ lamp, blockShadows: true }), {
			box: MIDDLE,
			samples: 64,
			lampClearance,
			albedo: () => [0.5, 0.5, 0.5],
		}).finish().coefficients[0] as number;
	expect(light()).toBe(0);
	expect(light(0.4)).toBe(0);
	expect(light(0.6)).toBeGreaterThan(0);
});

test('a bake refuses a count of bounces and a clearance that it cannot take', () => {
	setErrorFixes(ERROR_FIXES);
	for (const bounces of [0, 1.5, 17, Number.NaN])
		expect(() => bakeProbes(sphereScene(), { box: MIDDLE, bounces })).toThrow('E1108');
	for (const lampClearance of [-1, Number.NaN])
		expect(() => bakeProbes(sphereScene(), { box: MIDDLE, lampClearance })).toThrow('E1108');
});

test('the scene takes the factor of baked lamps and the mark of later bounces', () => {
	setErrorFixes(ERROR_FIXES);
	const block = new Float32Array(C.LIGHT_PROBE_VALUE_COUNT);
	const core = {
		generation: 0,
		f32: () => block,
		check: (status: number) => status,
		glue: { lightProbeValues: () => 0, setLightProbeGrid: () => 0 },
		holdViews: () => {},
	} as unknown as CoreMemory;
	const textures = {
		fromVolumeData: () => ({ handle: 5 }),
		remakesWith: () => {},
	} as unknown as Textures;
	const set = (liveBounce: boolean, bounces: number, lampIntensity?: number) => {
		const grid = bakeProbes(sphereScene({ material: fakeMaterial([1, 1, 1]) }), {
			box: MIDDLE,
			samples: 16,
			liveBounce,
			bounces,
			albedo: () => [0.5, 0.5, 0.5],
		}).finish();
		new SceneLightProbeGrid(core).set({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
			lampIntensity,
		});
		return [block[C.LIGHT_PROBE_VALUE_LAMP_INTENSITY], block[C.LIGHT_PROBE_VALUE_LATER_BOUNCES]];
	};
	expect(set(true, 2, 0.25)).toEqual([0.25, 1]);
	expect(set(true, 1, 0)).toEqual([0, 0]);
	expect(set(false, 2)).toEqual([1, 1]);
	// A plain grid holds its lamps among its other light, so no factor can dim them alone.
	expect(() => set(false, 2, 0.5)).toThrow('liveBounce');
	expect(() => set(true, 2, -1)).toThrow('E1108');
});

test('the light past the box of an outdoor bake ends as the shader ends it', () => {
	// The ground lies a hundred spacings under the probes, where the environment lights alone.
	const bake = (bounces: number) =>
		bakeProbes(openGround(true), {
			box: { min: [1, 1, 1], max: [1.01, 1.01, 1.01] },
			spacing: 0.01,
			samples: 64,
			liveBounce: true,
			bounces,
			albedo: () => [0.8, 0.8, 0.8],
		}).finish().coefficients;
	expect(Array.from(bake(8))).toEqual(Array.from(bake(1)));
});

/** `sphereScene`, whose rays from a place left of the middle start inside a wall. */
function halfWalled(material: Material): { scene: Scene; casts: () => number } {
	const ball = sphereScene({ material });
	let count = 0;
	const scene = {
		litLights: new Set(),
		raycastBatchFaces(...args: Parameters<Scene['raycastBatchFaces']>) {
			count++;
			ball.raycastBatchFaces(...args);
			const [rays, , , backs] = args;
			for (let s = 0; s < backs.length; s++) backs[s] = (rays[s * 6] as number) < 0 ? 1 : 0;
		},
	} as unknown as Scene;
	return { scene, casts: () => count };
}

test('a probe inside a wall takes every bounce of the open probes beside it, and casts no more rays', () => {
	for (const liveBounce of [true, false]) {
		const { scene, casts } = halfWalled(fakeMaterial([1, 1, 1]));
		const grid = bakeProbes(scene, {
			box: { min: [-1, 0, 0], max: [0, 1, 1] },
			spacing: 1,
			samples: 512,
			liveBounce,
			bounces: 3,
			albedo: () => [0.5, 0.5, 0.5],
		}).finish();
		const block = liveBounce ? grid.fixedCoefficients! : grid.coefficients;
		const even = Array.from(
			{ length: 8 },
			(_, p) => (block[p * PROBE_FLOATS] as number) / ALL_ROUND,
		);
		const open = even.filter((_, p) => p % 2 === 1);
		const walled = even.filter((_, p) => p % 2 === 0);
		expect(Math.min(...open)).toBeGreaterThan(1.2);
		expect(Math.min(...walled)).toBeGreaterThan(Math.min(...open) - 1e-3);
		expect(Math.max(...walled)).toBeLessThan(Math.max(...open) + 1e-3);
		// Eight probes cast the first bounce, a live bake looks for the sky from what the four open ones
		// hit, and those four cast each later bounce.
		expect(casts()).toBe(8 + (liveBounce ? 4 : 0) + 4 + 4);
	}
});

test('the bake ends once a bounce adds too little light to see', () => {
	const cast = (albedo: number) => {
		const { scene, casts } = halfWalled(fakeMaterial([1, 1, 1]));
		bakeProbes(scene, {
			box: { min: [0, 0, 0], max: [1, 1, 1] },
			spacing: 1,
			samples: 64,
			bounces: 16,
			albedo: () => [albedo, albedo, albedo],
		}).finish();
		return casts() / 8;
	};
	// Each bounce keeps this share of the light, so the third adds about a ten-thousandth of it.
	expect(cast(0.01)).toBe(3);
	expect(cast(0.9)).toBe(16);
});

test('a later bounce takes no light from the back of a surface', () => {
	const ball = sphereScene({ material: fakeMaterial([1, 1, 1]) });
	// The upper half of the ball shows its back, as the inside of a solid does.
	const scene = {
		litLights: new Set(),
		raycastBatchFaces(...args: Parameters<Scene['raycastBatchFaces']>) {
			ball.raycastBatchFaces(...args);
			const [rays, , , backs] = args;
			for (let s = 0; s < backs.length; s++) backs[s] = (rays[s * 6 + 4] as number) > 0 ? 1 : 0;
		},
	} as unknown as Scene;
	const bake = (bounces: number) =>
		bakeProbes(scene, {
			box: MIDDLE,
			samples: 1024,
			bounces,
			albedo: () => [0.5, 0.5, 0.5],
		}).finish().coefficients;
	const [once, twice] = [bake(1), bake(2)];
	const added = (at: number) => (twice[at] as number) - (once[at] as number);
	expect(added(0)).toBeGreaterThan(0.1);
	// All of the later light comes from the lower half too, so it leans down.
	expect(added(3) / added(0)).toBeLessThan(-0.4);
});

test('a lamp in a plain bake leaves the fit to corners that the environment lights', () => {
	const sh = new Float32Array(27);
	sh[0] = 1;
	const lamp = fakeLight(C.LIGHT_KIND_POINT, {
		[C.LIGHT_VALUE_INTENSITY]: 1,
		[C.LIGHT_VALUE_RANGE]: 10,
	});
	const marked = (environment: Environment | null, liveBounce = false) =>
		bakeProbes(sphereScene({ lamp }), {
			box: MIDDLE,
			samples: 16,
			environment,
			liveBounce,
			albedo: () => [0.5, 0.5, 0.5],
		}).finish().laterBounces;
	expect(marked(environmentOf(sh))).toBe(false);
	expect(marked(null)).toBe(true);
	expect(marked(environmentOf(sh), true)).toBe(true);
});
