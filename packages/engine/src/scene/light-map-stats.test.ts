import { expect, test } from 'bun:test';
import type * as stats from '../../baked-light/stats.js';
import {
	DIRECTION_UNIT,
	type DirectionPayload,
	directionDiff,
	directionLevelSize,
	directionStats,
	directionWeight,
	lightMapMemory,
	lightMapStats,
	type RadiancePayload,
	radianceDiff,
	radianceStats,
	radianceTexelBytes,
	sampleDirection,
	sampleRadiance,
} from '../../baked-light/stats.js';
import type {
	LightMapAxisStats,
	LightMapDirectionStats,
	LightMapMemory,
	LightMapPayloadStats,
	LightMapRadianceStats,
} from './baked-light';
import { halfToFloat, toHalfFloat } from './half-float';

/** An rgb8 payload of the given texels, three bytes each. */
function rgb8(width: number, height: number, texels: readonly number[][]): RadiancePayload {
	return { bytes: new Uint8Array(texels.flat()), width, height, encoding: 'rgb8' };
}

/** An rgba16float payload of the given linear texels, three channels each and alpha 1. */
function halves(width: number, height: number, texels: readonly number[][]): RadiancePayload {
	const values = new Uint16Array(texels.length * 4);
	texels.forEach((texel, at) => {
		values.set([...texel.map(toHalfFloat), toHalfFloat(1)], at * 4);
	});
	return { bytes: new Uint8Array(values.buffer), width, height, encoding: 'rgba16float' };
}

/** A direction payload of the given texels, three signed bytes each. */
function directions(width: number, height: number, texels: readonly number[][]): DirectionPayload {
	return { bytes: new Int8Array(texels.flat()), width, height };
}

test('the module imports nothing, so Node runs it as the asset tool loads it', async () => {
	const text = await Bun.file(new URL('../../baked-light/stats.js', import.meta.url)).text();
	// The type annotations name the declaration file in comments, which load nothing.
	const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
	expect(code).not.toMatch(/\bimport\b/);
	expect(code).not.toMatch(/\brequire\(/);
});

test('the shared module’s figures fit the public report types both ways', () => {
	// A compile-time check: each type takes the other's values, so the two declarations agree.
	const radiance: LightMapRadianceStats = {} as stats.RadianceStats;
	const radianceBack: stats.RadianceStats = {} as LightMapRadianceStats;
	const axis: LightMapAxisStats = {} as stats.AxisStats;
	const axisBack: stats.AxisStats = {} as LightMapAxisStats;
	const direction: LightMapDirectionStats = {} as stats.DirectionStats;
	const directionBack: stats.DirectionStats = {} as LightMapDirectionStats;
	const payload: LightMapPayloadStats = {} as stats.LightMapStats;
	const payloadBack: stats.LightMapStats = {} as LightMapPayloadStats;
	const memory: LightMapMemory = {} as stats.LightMapMemory;
	const memoryBack: stats.LightMapMemory = {} as LightMapMemory;
	expect([
		radiance,
		radianceBack,
		axis,
		axisBack,
		direction,
		directionBack,
		payload,
		payloadBack,
		memory,
		memoryBack,
	]).toHaveLength(10);
});

test('a radiance texel is zero when its three channels are, in either encoding', () => {
	const bytes = rgb8(2, 2, [
		[0, 0, 0],
		[0, 0, 1],
		[0, 0, 0],
		[255, 255, 255],
	]);
	expect(lightMapStats(bytes).radiance).toEqual({
		width: 2,
		height: 2,
		texels: 4,
		zero: 2,
		zeroShare: 0.5,
		enclosed: 0,
	});
	// A negative zero counts as zero; the smallest positive half float does not, and alpha does not
	// count.
	const float = halves(2, 2, [
		[0, 0, 0],
		[-0, 0, -0],
		[0, 2 ** -24, 0],
		[1, 1, 1],
	]);
	expect(lightMapStats(float).radiance.zero).toBe(2);
	expect(lightMapStats(float).direction).toBeUndefined();
});

test('the direction figures count zero, downward and off-unit texels, and each axis', () => {
	const radiance = rgb8(2, 2, [
		[9, 9, 9],
		[9, 9, 9],
		[9, 9, 9],
		[0, 0, 0],
	]);
	const direction = directions(2, 2, [
		[0, 0, 0],
		[0, -127, 0],
		[0, 100, 0],
		[0, 0, 0],
	]);
	const { direction: figures } = lightMapStats(radiance, direction);
	expect(figures).toEqual({
		width: 2,
		height: 2,
		texels: 4,
		zero: 2,
		// The last texel lies under unlit radiance.
		zeroUnderLit: 1,
		down: 1,
		offUnit: 1,
		lengthMin: 100,
		lengthMax: 127,
		x: { min: 0, max: 0, mean: 0 },
		y: { min: -127, max: 100, mean: -13.5 },
		z: { min: 0, max: 0, mean: 0 },
	});
});

test('a zero texel is enclosed when its zero region touches no edge of the page', () => {
	/** A radiance from rows of text, where '#' is a lit texel and '.' a zero one. */
	const page = (...rows: string[]) =>
		rgb8(
			(rows[0] as string).length,
			rows.length,
			rows
				.join('')
				.split('')
				.map((cell) => (cell === '#' ? [7, 7, 7] : [0, 0, 0])),
		);
	// A hole of four texels inside a ring of lit ones, and gutter around the ring.
	const ring = page('......', '.####.', '.#..#.', '.#..#.', '.####.', '......');
	expect(lightMapStats(ring).radiance).toMatchObject({ zero: 24, enclosed: 4 });
	// A gap in the ring joins the hole to the gutter.
	const open = page('......', '.####.', '.#..#.', '.#....', '.####.', '......');
	expect(lightMapStats(open).radiance.enclosed).toBe(0);
	// Texels that touch the gutter only at a corner stay enclosed.
	const corner = page('##.', '#.#', '.##');
	expect(lightMapStats(corner).radiance).toMatchObject({ zero: 3, enclosed: 1 });
	// A long winding hole is filled without a deep stack.
	const side = 512;
	const rows = Array.from({ length: side }, (_, y) =>
		Array.from({ length: side }, (_, x) =>
			x === 0 ||
			y === 0 ||
			x === side - 1 ||
			y === side - 1 ||
			(y % 2 === 0 && x !== (y % 4 === 0 ? 1 : side - 2))
				? '#'
				: '.',
		).join(''),
	);
	const winding = lightMapStats(page(...rows)).radiance;
	expect(winding.enclosed).toBe(winding.zero);
	expect(winding.zero).toBeGreaterThan(side * 200);
	// Every texel at an edge is gutter.
	expect(
		lightMapStats(
			rgb8(2, 1, [
				[0, 0, 0],
				[0, 0, 0],
			]),
		).radiance.enclosed,
	).toBe(0);
});

test('another radiance can decide which direction texels lie under light', () => {
	const padded = rgb8(2, 1, [
		[5, 5, 5],
		[5, 5, 5],
	]);
	const file = rgb8(2, 1, [
		[5, 5, 5],
		[0, 0, 0],
	]);
	const direction = directions(2, 1, [
		[0, 127, 0],
		[0, 0, 0],
	]);
	expect(lightMapStats(padded, direction).direction?.zeroUnderLit).toBe(1);
	const judged = lightMapStats(padded, direction, file);
	expect(judged.direction?.zeroUnderLit).toBe(0);
	// The radiance figures stay those of the first payload.
	expect(judged.radiance.zero).toBe(0);
});

test('the radiance and direction figures alone match those of the whole map', () => {
	const radiance = rgb8(2, 1, [
		[5, 5, 5],
		[0, 0, 0],
	]);
	const direction = directions(2, 1, [
		[0, 0, 0],
		[0, 0, 0],
	]);
	const whole = lightMapStats(radiance, direction);
	expect(radianceStats(radiance)).toEqual(whole.radiance);
	expect(directionStats(direction, radiance)).toEqual(whole.direction as stats.DirectionStats);
	// Without a radiance, no direction texel lies under light.
	expect(directionStats(direction)).toMatchObject({ zero: 2, zeroUnderLit: 0 });
});

test('a direction of zero texels alone gives zero lengths and axes', () => {
	const figures = lightMapStats(rgb8(1, 1, [[0, 0, 0]]), directions(1, 1, [[0, 0, 0]])).direction;
	expect(figures).toMatchObject({
		zero: 1,
		zeroUnderLit: 0,
		lengthMin: 0,
		lengthMax: 0,
		x: { min: 0, max: 0, mean: 0 },
	});
});

test('a direction texel lies under lit radiance when a lit radiance texel’s center is inside it', () => {
	// A 4 x 2 radiance over a 2 x 1 direction: radiance columns 0 and 1 fall in direction texel 0.
	const radiance = rgb8(4, 2, [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[5, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	]);
	const direction = directions(2, 1, [
		[0, 0, 0],
		[0, 0, 0],
	]);
	expect(lightMapStats(radiance, direction).direction?.zeroUnderLit).toBe(1);
	// A direction larger than the radiance marks only the texels that hold a radiance center.
	const small = rgb8(1, 1, [[5, 5, 5]]);
	const large = directions(
		3,
		3,
		Array.from({ length: 9 }, () => [0, 0, 0]),
	);
	expect(lightMapStats(small, large).direction?.zeroUnderLit).toBe(1);
});

test('a payload whose bytes do not match its size throws a plain Error', () => {
	const short = { bytes: new Uint8Array(5), width: 2, height: 1, encoding: 'rgb8' } as const;
	const thrown = (call: () => unknown) => {
		try {
			call();
		} catch (error) {
			return error as Error;
		}
		throw new Error('the call did not throw');
	};
	const error = thrown(() => lightMapStats(short));
	expect(error.constructor).toBe(Error);
	expect(error.message).toBe(
		'the radiance payload holds 5 bytes, and 2 x 1 texels of 3 bytes need 6',
	);
	expect(thrown(() => lightMapStats({ ...short, width: 0 })).message).toContain(
		'is not two whole numbers of 1 or more',
	);
	expect(
		thrown(() =>
			lightMapStats(rgb8(1, 1, [[1, 1, 1]]), { bytes: new Int8Array(2), width: 1, height: 1 }),
		).message,
	).toContain('the direction payload holds 2 bytes');
	expect(thrown(() => radianceTexelBytes('rgb16' as 'rgb8')).constructor).toBe(Error);
});

test('the direction level is half the radiance’s sides, and at least 1', () => {
	expect(directionLevelSize(4096, 2048)).toEqual([2048, 1024]);
	expect(directionLevelSize(5, 1)).toEqual([2, 1]);
	expect(directionLevelSize(1, 1)).toEqual([1, 1]);
});

test('the memory estimate counts both levels, the copies and the peak', () => {
	// A 4096 x 4096 rgb8 map with a 2048 x 2048 direction file and the default padding.
	const texels = 4096 * 4096;
	const level = 2048 * 2048;
	const map = lightMapMemory({
		width: 4096,
		height: 4096,
		encoding: 'rgb8',
		direction: true,
		directionWidth: 2048,
		directionHeight: 2048,
	});
	expect(map).toEqual({
		radianceLevelBytes: texels * 4,
		directionLevelBytes: level * 4,
		gpuBytes: (texels + level) * 4,
		engineBytes: (texels + level) * 4,
		// The payloads and their padded copies, and the buffer of both levels.
		hostBytes: texels * 3 * 2 + level * 3 * 2 + (texels + level) * 4,
		peakBytes: (texels + level) * 4 * 2 + texels * 3 * 2 + level * 3 * 2,
	});
	// A direction file at the radiance's size takes a resampled copy at the level's size, and no
	// padding takes no padded copies.
	const full = lightMapMemory({
		width: 4,
		height: 4,
		encoding: 'rgba16float',
		direction: true,
		padding: 0,
	});
	expect(full).toMatchObject({ radianceLevelBytes: 128, directionLevelBytes: 32 });
	expect(full.hostBytes).toBe(16 * 8 + 16 * 3 + 4 * 3 + 128 + 32);
	// A plain map: an rgb8 or unscaled half-float payload uploads as it is; a scaled one makes a level.
	const plain = { width: 4, height: 4, direction: false, padding: 0 } as const;
	expect(lightMapMemory({ ...plain, encoding: 'rgb8' }).hostBytes).toBe(48);
	expect(lightMapMemory({ ...plain, encoding: 'rgba16float' }).hostBytes).toBe(128);
	expect(lightMapMemory({ ...plain, encoding: 'rgba16float', scale: 2 }).hostBytes).toBe(256);
	// A 1 x 1 map keeps its direction in a texture of its own.
	expect(
		lightMapMemory({ width: 1, height: 1, encoding: 'rgb8', direction: true, padding: 0 }),
	).toMatchObject({ gpuBytes: 8, hostBytes: 3 + 3 + 4 });
});

test('a radiance sample blends four texels in linear light, and clamps at the edges', () => {
	const map = rgb8(2, 1, [
		[255, 0, 0],
		[0, 0, 0],
	]);
	const out = [0, 0, 0];
	// Each texel's center reads it alone.
	expect(sampleRadiance(out, map, 0.25, 0.5)).toEqual([1, 0, 0]);
	// Halfway between the centers, the filter blends the linear values, not the sRGB bytes.
	expect(sampleRadiance(out, map, 0.5, 0.5)[0]).toBeCloseTo(0.5, 12);
	// Past the edge, the edge texel.
	expect(sampleRadiance(out, map, -3, 7)).toEqual([1, 0, 0]);
	// A middle sRGB byte decodes to its linear value, times the scale.
	const grey = { ...rgb8(1, 1, [[128, 128, 128]]), scale: 2 };
	expect(sampleRadiance(out, grey, 0.5, 0.5)[0]).toBeCloseTo(
		((128 / 255 + 0.055) / 1.055) ** 2.4 * 2,
		12,
	);
	const float = { ...halves(1, 1, [[0.5, 3, 65504]]), scale: 0.5 };
	expect(sampleRadiance(new Float64Array(3), float, 0.5, 0.5)).toEqual(
		new Float64Array([0.25, 1.5, 32752]),
	);
});

test('a half float decodes as the engine decodes it, for every bit pattern', () => {
	const bytes = new Uint8Array(8);
	const bits = new Uint16Array(bytes.buffer);
	const map: RadiancePayload = { bytes, width: 1, height: 1, encoding: 'rgba16float' };
	const out = [0, 0, 0];
	for (let value = 0; value < 0x10000; value++) {
		bits[0] = value;
		const sampled = sampleRadiance(out, map, 0.5, 0.5)[0] as number;
		const engine = halfToFloat(value);
		// The filter weighs the texel's neighbors by zero here, and zero times infinity is NaN.
		if (!Number.isFinite(engine)) expect(sampled).toBeNaN();
		else if (sampled !== engine)
			throw new Error(`the bits ${value} decode to ${sampled}, not ${engine}`);
	}
});

test('a direction sample blends the signed bytes and gives shares of a unit vector', () => {
	const map = directions(2, 1, [
		[127, 0, 0],
		[-127, 0, 0],
	]);
	const out = [9, 9, 9];
	expect(sampleDirection(out, map, 0.25, 0.5)).toEqual([1, 0, 0]);
	// Opposing directions blend to zero halfway, as the GPU's filter gives it.
	expect(sampleDirection(out, map, 0.5, 0.5)).toEqual([0, 0, 0]);
	expect(sampleDirection(out, directions(1, 1, [[0, DIRECTION_UNIT, 0]]), 0, 0)).toEqual([0, 1, 0]);
});

/** Expects three numbers to come within twelve decimals of `wanted`. */
function expectNear(values: ArrayLike<number>, wanted: readonly number[]): void {
	wanted.forEach((value, at) => {
		expect(values[at] as number).toBeCloseTo(value, 12);
	});
}

test('the direction weight keeps a unit direction’s value and guards short and low ones', () => {
	const up = [0, 1, 0];
	const out = [0, 0, 0];
	// Without a normal map the weight is 1 for any stored direction.
	for (const stored of [
		[0.6, 0.8, 0],
		[0, -1, 0],
		[0, 0, 0],
		[0.01, -0.02, 0],
	])
		expect(directionWeight(out, stored, up, up)).toBeCloseTo(1, 12);
	// A unit direction in the hemisphere keeps its value: the ratio of the two half-Lambert terms.
	const tilted = [Math.SQRT1_2, Math.SQRT1_2, 0];
	const direction = [0.6, 0.8, 0];
	expect(directionWeight(out, direction, up, tilted)).toBeCloseTo(
		(1 + 0.6 * Math.SQRT1_2 + 0.8 * Math.SQRT1_2) / (1 + 0.8),
		12,
	);
	expectNear(out, direction);
	// A direction below the surface mirrors into its hemisphere.
	directionWeight(out, [0.6, -0.8, 0], up, up);
	expectNear(out, [0.6, 0.8, 0]);
	// A zero direction becomes the normal.
	directionWeight(out, [0, 0, 0], up, tilted);
	expectNear(out, up);
	// A short vector against the normal mirrors first, so the lean never cancels it to zero.
	expect(directionWeight(out, [0, -0.125, 0], up, tilted)).toBeCloseTo((1 + Math.SQRT1_2) / 2, 12);
	expectNear(out, up);
	// The weight lies between 0 and 2 for a shading normal that a normal map turns.
	const sideways = [1, 0, 0];
	const against = [-1, 0, 0];
	expect(directionWeight(out, [1, 0, 0], up, sideways)).toBeCloseTo(2, 12);
	expect(directionWeight(out, [1, 0, 0], up, against)).toBeCloseTo(0, 12);
});

test('the radiance diff counts the texels past a threshold and their mean change', () => {
	const before = halves(2, 1, [
		[1, 1, 1],
		[1, 1, 1],
	]);
	const after = halves(2, 1, [
		[1, 1, 1.25],
		[0.5, 0.5, 0.5],
	]);
	expect(radianceDiff(before, after, 0.1)).toEqual({
		texels: 2,
		changed: 2,
		changedShare: 1,
		meanChange: (0.25 / 3 - 0.5) / 2,
	});
	expect(radianceDiff(before, after, 0.3)).toMatchObject({ changed: 1, meanChange: -0.5 });
	expect(radianceDiff(before, before, 0)).toEqual({
		texels: 2,
		changed: 0,
		changedShare: 0,
		meanChange: 0,
	});
	// Each map's own encoding and scale apply.
	const bytes = rgb8(2, 1, [
		[255, 255, 255],
		[255, 255, 255],
	]);
	expect(radianceDiff(bytes, before, 0).changed).toBe(0);
	expect(() => radianceDiff(before, halves(1, 1, [[1, 1, 1]]), 0)).toThrow(
		'the two radiance payloads are 2 x 1 and 1 x 1 texels, and a comparison needs one size',
	);
});

test('the direction diff measures angles and counts texels that became or stopped being zero', () => {
	const before = directions(3, 1, [
		[127, 0, 0],
		[0, 127, 0],
		[0, 0, 0],
	]);
	const after = directions(3, 1, [
		[0, 127, 0],
		[0, 127, 0],
		[0, 0, 127],
	]);
	const diff = directionDiff(before, after, 10);
	expect(diff).toMatchObject({ texels: 3, changed: 2, zeroChanged: 1 });
	expect(diff.changedShare).toBeCloseTo(2 / 3, 12);
	expect(diff.maxAngle).toBeCloseTo(90, 9);
	expect(directionDiff(before, after, 90)).toMatchObject({ changed: 1, zeroChanged: 1 });
	expect(directionDiff(before, before, 0)).toEqual({
		texels: 3,
		changed: 0,
		changedShare: 0,
		zeroChanged: 0,
		maxAngle: 0,
	});
});
