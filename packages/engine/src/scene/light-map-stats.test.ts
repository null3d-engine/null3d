import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { srgbLinearTable } from '@null3d/baked-light/payload';
import type * as stats from '@null3d/baked-light/stats';
import {
	bilinearTexels,
	bilinearTexelsAt,
	DIRECTION_UNIT,
	type DirectionPayload,
	directionDiff,
	directionLevelSize,
	directionSrgbBytes,
	directionStats,
	directionWeight,
	lightMapMemory,
	lightMapReport,
	lightMapStats,
	markZeroRadiance,
	NEAR_BLACK_RADIANCE,
	nearBlack,
	type RadiancePayload,
	radianceDiff,
	radianceStats,
	radianceTexelBytes,
	radianceZeros,
	sampleDirection,
	sampleDirectionAt,
	sampleRadiance,
	sampleRadianceAt,
	zeroRegions,
} from '@null3d/baked-light/stats';
import type {
	LightMapAxisStats,
	LightMapDirectionStats,
	LightMapMemory,
	LightMapPayloadStats,
	LightMapRadianceStats,
	LightMapReport,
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

/** The module's linear light of an sRGB byte. */
const decode = (byte: number) => srgbLinearTable()[byte] ?? Number.NaN;

/** A direction payload of the given texels, three signed bytes each. */
function directions(width: number, height: number, texels: readonly number[][]): DirectionPayload {
	return { bytes: new Int8Array(texels.flat()), width, height };
}

test('a tool imports the module by its package name', async () => {
	// The asset tool's package links the engine, as a project's does.
	const tool = new URL('../../../cli/', import.meta.url).pathname;
	const found = realpathSync(Bun.resolveSync('@null3d/engine/light-map-stats', tool));
	expect(found).toBe(realpathSync(new URL('../../baked-light/stats.js', import.meta.url).pathname));
	const published = await import(found);
	expect(published.lightMapStats).toBe(lightMapStats);
});

test('the shared modules import only each other, and the half floats nothing, so Node runs them as they stand', async () => {
	/** The modules that a shared module's code imports, without the type comments. */
	const imports = async (name: string) => {
		const text = await Bun.file(new URL(`../../../baked-light/${name}`, import.meta.url)).text();
		// The type annotations name the declaration files in comments, which load nothing.
		const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
		expect(code).not.toMatch(/\brequire\(|\bimport\s*\(/);
		return [...code.matchAll(/\bfrom\s+'([^']+)'/g)].map((found) => found[1]);
	};
	expect(await imports('half-float.js')).toEqual([]);
	expect(await imports('payload.js')).toEqual(['./half-float.js']);
	expect(await imports('stats.js')).toEqual(['./half-float.js', './payload.js', './payload.js']);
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
	const report: LightMapReport = {} as stats.LightMapReport;
	const reportBack: stats.LightMapReport = {} as LightMapReport;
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
		report,
		reportBack,
	]).toHaveLength(12);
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
		minRadiance: NEAR_BLACK_RADIANCE,
		nearBlack: 3,
		nearBlackShare: 0.75,
		dimmest: 3,
		dimmestShare: 0.75,
		nonFinite: 0,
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

test("the near-black line lies midway between the module's decodes of sRGB bytes 7 and 8, and the compare is strict", () => {
	expect(NEAR_BLACK_RADIANCE).toBe((decode(7) + decode(8)) / 2);
	expect(nearBlack(decode(7), 0, 0)).toBe(true);
	expect(nearBlack(decode(8), 0, 0)).toBe(false);
	// The half float nearest to each byte's decode lies on the byte's side of the line.
	expect(nearBlack(halfToFloat(toHalfFloat(decode(7))), 0, 0)).toBe(true);
	expect(nearBlack(halfToFloat(toHalfFloat(decode(8))), 0, 0)).toBe(false);
	// The filter's blend of the two bytes at half weight lands on the line from either side, so it
	// is not black.
	for (const pair of [
		[7, 8],
		[8, 7],
	]) {
		const blend = rgb8(
			2,
			1,
			pair.map((byte) => [byte, byte, byte]),
		);
		expect(sampleRadianceAt(new Float64Array(3), blend, 1, 0.5)[0]).toBe(NEAR_BLACK_RADIANCE);
	}
	// The largest channel decides: a texel with one channel on the line is not black, whatever its
	// luminance.
	expect(nearBlack(0, 0, NEAR_BLACK_RADIANCE)).toBe(false);
	expect(nearBlack(0.1, 0.1, 0.1, 0.1)).toBe(false);
	// At a line of 0 nothing is black, not even a zero texel.
	expect(nearBlack(0, 0, 0, 0)).toBe(false);
});

test('a radiance texel is near-black when its largest decoded channel times the scale is below the line', () => {
	// Bytes 7 and 8 at scale 1, a blue byte 9 whose luminance is below the line, and white.
	const page = (scale?: number) => ({
		...rgb8(2, 2, [
			[7, 7, 7],
			[8, 8, 8],
			[0, 0, 9],
			[255, 255, 255],
		]),
		...(scale !== undefined && { scale }),
	});
	expect(radianceStats(page())).toMatchObject({ nearBlack: 1, nearBlackShare: 0.25 });
	// At scale 4, byte 4 is above the line; at scale 0 every texel is black.
	expect(radianceStats({ ...rgb8(1, 1, [[4, 4, 4]]), scale: 4 }).nearBlack).toBe(0);
	expect(radianceStats(rgb8(1, 1, [[4, 4, 4]])).nearBlack).toBe(1);
	expect(radianceStats(page(0)).nearBlack).toBe(4);
	// The line is after the scale: byte 7 at a scale of 1.1 lies above it, and byte 8 at 0.9 below.
	expect(radianceStats({ ...rgb8(1, 1, [[7, 7, 7]]), scale: 1.1 }).nearBlack).toBe(0);
	expect(radianceStats({ ...rgb8(1, 1, [[8, 8, 8]]), scale: 0.9 }).nearBlack).toBe(1);
	// A line set to a texel's decoded value leaves that texel out.
	expect(radianceStats(rgb8(1, 1, [[8, 8, 8]]), decode(8)).nearBlack).toBe(0);
	expect(radianceStats(page(), 0).nearBlack).toBe(0);
	expect(radianceStats(page(), 2).nearBlack).toBe(4);
	// Half floats: the half values on each side of the line.
	const at = toHalfFloat(NEAR_BLACK_RADIANCE);
	const below = halfToFloat(halfToFloat(at) < NEAR_BLACK_RADIANCE ? at : at - 1);
	const above = halfToFloat(halfToFloat(at) < NEAR_BLACK_RADIANCE ? at + 1 : at);
	expect(below).toBeLessThan(NEAR_BLACK_RADIANCE);
	expect(above).toBeGreaterThanOrEqual(NEAR_BLACK_RADIANCE);
	const float = halves(2, 1, [
		[below, below, below],
		[0, above, 0],
	]);
	expect(radianceStats(float)).toMatchObject({ nearBlack: 1, minRadiance: NEAR_BLACK_RADIANCE });
	expect(radianceStats({ ...float, scale: 0.5 }).nearBlack).toBe(2);
	for (const line of [-1, Number.NaN, Number.POSITIVE_INFINITY])
		expect(() => radianceStats(float, line)).toThrow('the near-black line must be a finite number');
});

test('a half-float near-black count gives the verdict of each channel for every half word', () => {
	// Every half word on red, and two other orders of them on green and blue.
	const words = new Uint16Array(0x10000 * 4);
	for (let word = 0; word < 0x10000; word++)
		words.set([word, (word * 7919) & 0xffff, (word * 104729 + 13) & 0xffff, 0x3c00], word * 4);
	const page: RadiancePayload = {
		bytes: new Uint8Array(words.buffer),
		width: 256,
		height: 256,
		encoding: 'rgba16float',
	};
	for (const [scale, line] of [
		[1, NEAR_BLACK_RADIANCE],
		[1, 0],
		[0.5, 0],
		[0.5, NEAR_BLACK_RADIANCE],
		[4, 0.01],
		[0, NEAR_BLACK_RADIANCE],
	] as const) {
		let expected = 0;
		for (let texel = 0; texel < 0x10000; texel++) {
			const [r, g, b] = [0, 1, 2].map((c) => halfToFloat(words[texel * 4 + c] ?? 0) * scale);
			if (nearBlack(r ?? 0, g ?? 0, b ?? 0, line)) expected++;
		}
		expect(radianceStats({ ...page, scale }, line).nearBlack).toBe(expected);
	}
});

test('the zero figures alone match those of the stats, without the near-black count', () => {
	const page = rgb8(3, 3, [
		[200, 200, 200],
		[200, 200, 200],
		[200, 200, 200],
		[200, 200, 200],
		[0, 0, 0],
		[200, 200, 200],
		[200, 200, 200],
		[7, 7, 7],
		[0, 0, 0],
	]);
	const zeros = radianceZeros(page);
	expect(zeros).toEqual({ width: 3, height: 3, texels: 9, zero: 2, zeroShare: 2 / 9, enclosed: 1 });
	expect(radianceStats(page)).toEqual({
		...zeros,
		minRadiance: NEAR_BLACK_RADIANCE,
		nearBlack: 3,
		nearBlackShare: 3 / 9,
		dimmest: 3,
		dimmestShare: 3 / 9,
		nonFinite: 0,
	});
});

test('a load report counts the near-black texels of the files and of the padded level', () => {
	const file = {
		radiance: {
			...rgb8(3, 1, [
				[0, 0, 0],
				[7, 7, 7],
				[200, 200, 200],
			]),
			scale: 1,
		},
	};
	const padded = {
		radiance: {
			...rgb8(3, 1, [
				[7, 7, 7],
				[7, 7, 7],
				[200, 200, 200],
			]),
			scale: 1,
		},
	};
	const shape = { width: 3, height: 1, encoding: 'rgb8', direction: false, padding: 1 } as const;
	const report = lightMapReport(shape, file, padded);
	expect([report.file.radiance.nearBlack, report.loaded.radiance.nearBlack]).toEqual([2, 2]);
	expect(lightMapReport(shape, file, padded, 0).loaded.radiance.nearBlack).toBe(0);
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
	// A chart whose rim runs in diagonal steps seals the five texels inside it.
	const diamond = page('..#..', '.#.#.', '#...#', '.#.#.', '..#..');
	expect(lightMapStats(diamond).radiance).toMatchObject({ zero: 17, enclosed: 5 });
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
	// Charts that run along every edge enclose the gutter between them.
	const framed = page('#####', '#...#', '#.#.#', '#...#', '#####');
	expect(lightMapStats(framed).radiance).toMatchObject({ zero: 8, enclosed: 8 });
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

/** A radiance from rows of text, where '#' is a lit texel and any other character a zero one. */
function textPage(...rows: string[]): RadiancePayload {
	return rgb8(
		(rows[0] as string).length,
		rows.length,
		rows
			.join('')
			.split('')
			.map((cell) => (cell === '#' ? [7, 7, 7] : [0, 0, 0])),
	);
}

/**
 * The enclosed zero regions of a page by a flood fill from each zero texel, as sorted sets of
 * texel indices: the plain reading of the rule that the walk follows.
 */
function floodRegions(radiance: RadiancePayload): number[][] {
	const { width, height } = radiance;
	const zeros = new Uint8Array(width * height);
	markZeroRadiance(radiance, zeros);
	const seen = new Uint8Array(width * height);
	const regions: number[][] = [];
	for (let first = 0; first < zeros.length; first++) {
		if (zeros[first] !== 1 || seen[first]) continue;
		const texels: number[] = [];
		let edge = false;
		const stack = [first];
		seen[first] = 1;
		while (stack.length > 0) {
			const at = stack.pop() as number;
			texels.push(at);
			const x = at % width;
			const y = (at - x) / width;
			if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
			for (const [dx, dy] of [
				[1, 0],
				[-1, 0],
				[0, 1],
				[0, -1],
			] as const) {
				const nx = x + dx;
				const ny = y + dy;
				const next = ny * width + nx;
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				if (zeros[next] !== 1 || seen[next]) continue;
				seen[next] = 1;
				stack.push(next);
			}
		}
		if (!edge) regions.push(texels.sort((a, b) => a - b));
	}
	return regions;
}

test('the enclosed zero regions name each hole with its texels and span, and label its texels', () => {
	// Two holes in one chart, one of them an L, and a third in another chart; gutter around both.
	const found = zeroRegions(
		textPage(
			'..........',
			'.#####.##.',
			'.#..##.#.#',
			'.##.##.##.',
			'.#####....',
			'.#.###.##.',
			'.#####.#..',
		),
	);
	expect(found.enclosed).toBe(5);
	// The single texel closes at the row below it, before the L closes a row lower.
	expect(found.regions).toEqual([
		{ texels: 1, left: 8, top: 2, right: 8, bottom: 2 },
		{ texels: 3, left: 2, top: 2, right: 3, bottom: 3 },
		{ texels: 1, left: 2, top: 5, right: 2, bottom: 5 },
	]);
	const labelled = (place: number) =>
		[...found.labels.keys()].filter((texel) => found.labels[texel] === place);
	expect(labelled(0)).toEqual([28]);
	expect(labelled(1)).toEqual([22, 23, 33]);
	expect(labelled(2)).toEqual([52]);
	expect(found.labels.filter((place) => place >= 0)).toHaveLength(5);
	// Three arms that a later row joins make one region.
	const fork = zeroRegions(textPage('#######', '#.#.#.#', '#.#.#.#', '#.....#', '#######'));
	expect(fork.regions).toEqual([{ texels: 11, left: 1, top: 1, right: 5, bottom: 3 }]);
	expect(fork.labels.filter((place) => place === 0)).toHaveLength(11);
	// A page without a hole lists none and labels no texel.
	const none = zeroRegions(textPage('....', '.##.', '....'));
	expect(none.regions).toEqual([]);
	expect(none.labels.every((place) => place === -1)).toBe(true);
});

test('the enclosed zero regions match a flood fill on random pages, and their texels are the count of W1440', () => {
	let seed = 7;
	const random = () => {
		seed = (seed * 1103515245 + 12345) >>> 0;
		return seed / 4294967296;
	};
	for (let round = 0; round < 300; round++) {
		const width = 1 + Math.floor(random() * 40);
		const height = 1 + Math.floor(random() * 40);
		const lit = 0.3 + random() * 0.5;
		const texels = Array.from({ length: width * height }, () =>
			random() < lit ? [9, 9, 9] : [0, 0, 0],
		);
		const radiance = rgb8(width, height, texels);
		const found = zeroRegions(radiance);
		const expected = floodRegions(radiance);
		const listed = found.regions.map((_, place) =>
			[...found.labels.keys()].filter((texel) => found.labels[texel] === place),
		);
		const key = (regions: number[][]) => regions.map((region) => region.join(',')).sort();
		expect(key(listed)).toEqual(key(expected));
		for (const [place, region] of found.regions.entries()) {
			const members = listed[place] as number[];
			expect(region.texels).toBe(members.length);
			const xs = members.map((texel) => texel % width);
			const ys = members.map((texel) => Math.floor(texel / width));
			expect([region.left, region.top, region.right, region.bottom]).toEqual([
				Math.min(...xs),
				Math.min(...ys),
				Math.max(...xs),
				Math.max(...ys),
			]);
		}
		expect(found.enclosed).toBe(radianceStats(radiance).enclosed);
		expect(found.enclosed).toBe(expected.reduce((sum, region) => sum + region.length, 0));
	}
});

test('a 4096 x 4096 page of charts counts the hole in each chart, and none of its gutter', () => {
	// Charts of 200 texels a side every 256 texels, each with one zero texel at its middle.
	const side = 4096;
	const bytes = new Uint8Array(side * side * 3);
	for (let y = 0; y < side; y++) {
		if (y % 256 >= 200) continue;
		for (let x = 0; x < side; x += 256)
			bytes.fill(60, (y * side + x) * 3, (y * side + x + 200) * 3);
		if (y % 256 === 100)
			for (let x = 100; x < side; x += 256)
				bytes.fill(0, (y * side + x) * 3, (y * side + x + 1) * 3);
	}
	const figures = radianceStats({ bytes, width: side, height: side, encoding: 'rgb8' });
	expect(figures.enclosed).toBe(16 * 16);
	expect(figures.zero).toBe(16 * 16 * (256 * 256 - 200 * 200 + 1));
	const found = zeroRegions({ bytes, width: side, height: side, encoding: 'rgb8' });
	expect(found.regions).toHaveLength(16 * 16);
	expect(found.regions[0]).toEqual({ texels: 1, left: 100, top: 100, right: 100, bottom: 100 });
});

test('the zero mask marks the zero texels, and a mask of another size throws', () => {
	const radiance = rgb8(3, 1, [
		[0, 0, 0],
		[1, 0, 0],
		[0, 0, 0],
	]);
	const zeros = new Uint8Array(3);
	expect(markZeroRadiance(radiance, zeros)).toBe(2);
	expect([...zeros]).toEqual([1, 0, 1]);
	expect(() => markZeroRadiance(radiance, new Uint8Array(2))).toThrow(
		'the mask holds 2 bytes, and 3 x 1 texels need 3',
	);
});

test('a report gives the files’ figures, the loaded ones judged by the file’s light, and the memory', () => {
	const shape = { width: 2, height: 1, encoding: 'rgb8', direction: true, padding: 0 } as const;
	const file = {
		radiance: rgb8(2, 1, [
			[5, 5, 5],
			[0, 0, 0],
		]),
		direction: directions(2, 1, [
			[0, 127, 0],
			[0, 0, 0],
		]),
	};
	const kept = lightMapReport(shape, file);
	expect(kept.loaded).toBe(kept.file);
	expect(kept.memory).toEqual(lightMapMemory({ ...shape, measures: true }));
	// The padding lit the second texel, but the bake left it dark, so its zero direction is not a
	// fault.
	const padded = {
		...file,
		radiance: rgb8(2, 1, [
			[5, 5, 5],
			[5, 5, 5],
		]),
	};
	const report = lightMapReport(shape, file, padded);
	expect(report.file.radiance.zero).toBe(1);
	expect(report.loaded.radiance.zero).toBe(0);
	expect(report.loaded.direction).toMatchObject({ zero: 1, zeroUnderLit: 0 });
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

test('a direction texel lies under lit radiance when any part of a lit radiance texel overlaps it', () => {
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
	// A direction larger than the radiance lies under light wherever a lit texel lies under it.
	const small = rgb8(1, 1, [[5, 5, 5]]);
	const zeroDirections = (width: number, height: number) =>
		directions(
			width,
			height,
			Array.from({ length: width * height }, () => [0, 0, 0]),
		);
	expect(lightMapStats(small, zeroDirections(3, 3)).direction?.zeroUnderLit).toBe(9);
	const lit = (width: number, height: number) =>
		rgb8(
			width,
			height,
			Array.from({ length: width * height }, () => [5, 5, 5]),
		);
	expect(lightMapStats(lit(4, 4), zeroDirections(8, 8)).direction?.zeroUnderLit).toBe(64);
	expect(lightMapStats(lit(3, 3), zeroDirections(7, 7)).direction?.zeroUnderLit).toBe(49);
	// Finer across and coarser down: the one lit texel of a 2 x 4 radiance, in its last row, lies
	// under the two texels of a 4 x 1 direction that lie over it.
	const lastRow = rgb8(2, 4, [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
		[5, 5, 5],
		[0, 0, 0],
	]);
	expect(lightMapStats(lastRow, zeroDirections(4, 1)).direction?.zeroUnderLit).toBe(2);
	// A 5 x 1 radiance lit in its middle texel alone, under a 2 x 1 direction: each direction texel
	// covers half of that texel, so the zero one lies under light though the lit texel's center
	// falls in the other.
	const middle = rgb8(5, 1, [
		[0, 0, 0],
		[0, 0, 0],
		[5, 5, 5],
		[0, 0, 0],
		[0, 0, 0],
	]);
	const half = directions(2, 1, [
		[0, 0, 0],
		[0, 127, 0],
	]);
	expect(lightMapStats(middle, half).direction?.zeroUnderLit).toBe(1);
	expect(lightMapStats(middle, zeroDirections(2, 1)).direction?.zeroUnderLit).toBe(2);
	// A 3 x 3 direction over an 8 x 8 radiance: direction columns 0, 1 and 2 lie over radiance
	// columns 0-2, 2-5 and 5-7, and the rows likewise. Lit texels at (3, 4) and (7, 0) lie under
	// direction texels (1, 1) and (2, 0) alone.
	const cells = Array.from({ length: 64 }, () => [0, 0, 0]);
	cells[4 * 8 + 3] = [5, 5, 5];
	cells[7] = [5, 5, 5];
	const eight = rgb8(8, 8, cells);
	const set = (width: number, height: number, up: readonly number[] = []) =>
		directions(
			width,
			height,
			Array.from({ length: width * height }, (_, at) =>
				up.includes(at) ? [0, 127, 0] : [0, 0, 0],
			),
		);
	expect(lightMapStats(eight, set(3, 3)).direction?.zeroUnderLit).toBe(2);
	expect(lightMapStats(eight, set(3, 3, [4, 2])).direction?.zeroUnderLit).toBe(0);
	expect(lightMapStats(eight, set(3, 3, [0, 1, 3, 5, 6, 7, 8])).direction?.zeroUnderLit).toBe(2);
	// At the radiance's size each direction texel lies under its own radiance texel, and at half
	// size (3, 4) and (7, 0) fall in (1, 2) and (3, 0).
	expect(lightMapStats(eight, set(8, 8, [4 * 8 + 3, 7])).direction?.zeroUnderLit).toBe(0);
	expect(lightMapStats(eight, set(4, 4, [2 * 4 + 1, 3])).direction?.zeroUnderLit).toBe(0);
	expect(lightMapStats(eight, set(4, 4, [0])).direction?.zeroUnderLit).toBe(2);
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

test('the memory estimate counts both levels, every array of the load and the peak', () => {
	// A 4096 x 4096 rgb8 map with a 2048 x 2048 direction file and the default padding.
	const texels = 4096 * 4096;
	const level = 2048 * 2048;
	const shape = {
		width: 4096,
		height: 4096,
		encoding: 'rgb8',
		direction: true,
		directionWidth: 2048,
		directionHeight: 2048,
	} as const;
	// For each payload: its download, and the padding's mask, copy and list of unlit texels.
	const padded = (count: number, size: number) =>
		count * size + count + count * size + (count - 1) * 4;
	const host = padded(texels, 3) + padded(level, 3) + (texels + level) * 4;
	expect(lightMapMemory(shape)).toEqual({
		radianceLevelBytes: texels * 4,
		directionLevelBytes: level * 4,
		gpuBytes: (texels + level) * 4,
		engineBytes: (texels + level) * 4,
		hostBytes: host,
		peakBytes: (texels + level) * 4 + host,
	});
	// A load that measures adds a mask of zero texels for the file and for the load, the count of
	// enclosed holes for each, and a lit mask for each direction.
	const holes = Math.ceil(4096 / 2) * 67;
	expect(lightMapMemory({ ...shape, measures: true }).hostBytes).toBe(
		host + 2 * (texels + holes) + level * 2,
	);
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
	// A 1 x 1 map keeps its direction in a texture of its own, and its padding makes only masks,
	// since a single texel is lit or unlit as a whole.
	expect(
		lightMapMemory({ width: 1, height: 1, encoding: 'rgb8', direction: true, padding: 0 }),
	).toMatchObject({ gpuBytes: 8, hostBytes: 3 + 3 + 4 });
	expect(lightMapMemory({ width: 1, height: 1, encoding: 'rgb8', direction: true }).hostBytes).toBe(
		3 + 3 + 4 + 2,
	);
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

test('a sample at a place in texels reads a texel centre alone, at every side where the coordinate does not', () => {
	// At most sides, some texel centre turned into a coordinate and back lands a hair off the centre,
	// so the coordinate's filter weighs a neighbour. The place in texels reads the texel alone.
	let offCentre = 0;
	for (let side = 1; side <= 64; side++)
		for (let texel = 0; texel < side; texel++) {
			const [, , , , across] = bilinearTexels(side, 1, (texel + 0.5) / side, 0.5);
			const [left, right, , , exact] = bilinearTexelsAt(side, 1, texel + 0.5, 0.5);
			if (across !== 0) offCentre++;
			expect([left, exact]).toEqual([texel, 0]);
			expect(right).toBe(Math.min(texel + 1, side - 1));
		}
	expect(offCentre).toBeGreaterThan(0);
	// Texel 7 of 11, between a hole and a darker texel: the coordinate blends in a neighbour, and the
	// place in texels does not.
	const row = rgb8(11, 1, [
		...Array.from({ length: 6 }, () => [200, 200, 200]),
		[0, 0, 0],
		[8, 8, 8],
		[7, 7, 7],
		[200, 200, 200],
		[200, 200, 200],
	]);
	expect(bilinearTexels(11, 1, 7.5 / 11, 0.5)[4]).not.toBe(0);
	expect(sampleRadianceAt(new Float64Array(3), row, 7.5, 0.5)[0]).toBe(decode(8));
	// A place gives what its coordinate gives at a side where the coordinate comes back exactly.
	const map = {
		...rgb8(
			4,
			2,
			Array.from({ length: 8 }, (_, k) => [k * 30, 0, 255 - k * 30]),
		),
	};
	const steer = directions(2, 1, [
		[127, 0, 0],
		[0, 127, 0],
	]);
	for (const [x, y] of [
		[0.5, 0.5],
		[1.25, 1.75],
		[3, 1],
	] as const) {
		expect(sampleRadianceAt([0, 0, 0], map, x, y)).toEqual(
			sampleRadiance([0, 0, 0], map, x / 4, y / 2),
		);
		expect(sampleDirectionAt([0, 0, 0], steer, x / 2, y / 2, 'rgb8')).toEqual(
			sampleDirection([0, 0, 0], steer, x / 4, y / 2, 'rgb8'),
		);
	}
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

test('a direction sample with the map’s encoding reads what the engine’s texture holds', () => {
	const linear = (byte: number) => {
		const c = byte / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	// Each entry is the sRGB byte whose decoded value comes closest to its place from 0 to 1.
	const table = directionSrgbBytes();
	expect(table).toHaveLength(255);
	table.forEach((byte, entry) => {
		const error = Math.abs(linear(byte) - entry / 254);
		for (let other = 0; other < 256; other++)
			expect(Math.abs(linear(other) - entry / 254)).toBeGreaterThanOrEqual(error);
	});
	const out = [0, 0, 0];
	for (let byte = -128; byte < 128; byte++) {
		const texel = directions(1, 1, [[byte, 0, 0]]);
		expect(sampleDirection(out, texel, 0.5, 0.5, 'rgb8')[0]).toBe(
			linear(table[Math.max(0, byte + 127)] as number) * 2 - 1,
		);
		expect(sampleDirection(out, texel, 0.5, 0.5, 'rgba16float')[0]).toBe(
			halfToFloat(toHalfFloat(byte / 127 / 2 + 0.5)) * 2 - 1,
		);
		expect(sampleDirection(out, texel, 0.5, 0.5)[0]).toBe(byte / 127);
	}
	// A zero axis of an rgb8 map reads a little above zero, from the sRGB byte nearest the middle.
	const zero = directions(1, 1, [[0, 0, 0]]);
	expect(sampleDirection(out, zero, 0.5, 0.5, 'rgb8')[0]).toBeCloseTo(0.0058, 4);
	expect(sampleDirection(out, zero, 0.5, 0.5, 'rgba16float')).toEqual([0, 0, 0]);
	expect(() => sampleDirection(out, zero, 0.5, 0.5, 'rgb16' as 'rgb8')).toThrow();
	// Each call gives a copy of its own, so a caller's write reaches no later call and no sample.
	const written = directionSrgbBytes();
	expect(written).not.toBe(directionSrgbBytes());
	written.fill(0);
	expect(directionSrgbBytes()).toEqual(table);
	expect(sampleDirection(out, zero, 0.5, 0.5, 'rgb8')[0]).toBeCloseTo(0.0058, 4);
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
	// A zero texel, as either encoding's texture holds it, leans to the normal and gives no NaN.
	for (const encoding of ['rgb8', 'rgba16float'] as const) {
		const stored = sampleDirection([0, 0, 0], directions(1, 1, [[0, 0, 0]]), 0.5, 0.5, encoding);
		expect(Number.isFinite(directionWeight(out, stored, up, tilted))).toBe(true);
		expect(out[1] as number).toBeGreaterThan(0.99);
	}
	// The weight lies between 0 and 2 for a shading normal that a normal map turns.
	const sideways = [1, 0, 0];
	const against = [-1, 0, 0];
	expect(directionWeight(out, [1, 0, 0], up, sideways)).toBeCloseTo(2, 12);
	expect(directionWeight(out, [1, 0, 0], up, against)).toBeCloseTo(0, 12);
});

test('the radiance diff compares the texels that either file lights, by steps of the sRGB curve', () => {
	// The third texel is gutter in both maps, so it does not compare.
	const before = halves(3, 1, [
		[1, 1, 1],
		[1, 1, 1],
		[0, 0, 0],
	]);
	const after = halves(3, 1, [
		[1, 1, 1.25],
		[0.5, 0.5, 0.5],
		[0, 0, 0],
	]);
	const diff = radianceDiff({ file: before }, { file: after }, 0.5);
	expect(diff).toMatchObject({
		texels: 3,
		resampled: false,
		compared: 2,
		changed: 2,
		changedShare: 1,
		darker: 1,
		lighter: 1,
	});
	expect(diff.meanChange).toBeCloseTo((0.25 / 3 - 0.5) / 2, 12);
	expect(diff.comparedMeanChange).toBeCloseTo((0.25 / 3 - 0.5) / 2, 12);
	// 1.25 is about 26 steps above 1 on the curve, and 0.5 about 68 steps below it.
	expect(radianceDiff({ file: before }, { file: after }, 30)).toMatchObject({
		changed: 1,
		darker: 1,
		lighter: 0,
		meanChange: -0.5,
	});
	expect(radianceDiff({ file: before }, { file: after }, 30).comparedMeanChange).toBeCloseTo(
		(0.25 / 3 - 0.5) / 2,
		12,
	);
	expect(radianceDiff({ file: before }, { file: before }, 0)).toEqual({
		texels: 3,
		resampled: false,
		compared: 2,
		nonFinite: { before: 0, after: 0 },
		changed: 0,
		changedShare: 0,
		darker: 0,
		lighter: 0,
		meanChange: 0,
		comparedMeanChange: 0,
	});
	// No lit texel in either map: nothing compares.
	const dark = halves(1, 1, [[0, 0, 0]]);
	expect(radianceDiff({ file: dark }, { file: dark }, 0.5)).toMatchObject({
		compared: 0,
		changedShare: 0,
		comparedMeanChange: 0,
	});
});

test("the radiance diff reads each map's encoding and scale, so a scale alone darkens every lit texel", () => {
	const bytes = [
		[200, 150, 100],
		[6, 6, 6],
	];
	const full = rgb8(2, 1, bytes);
	const table = srgbLinearTable();
	const decoded = halves(
		2,
		1,
		bytes.map((texel) => texel.map((byte) => table[byte] as number)),
	);
	// The same light in the other encoding moves no channel by half a step.
	expect(radianceDiff({ file: full }, { file: decoded }, 0.5).changed).toBe(0);
	// The bytes at half the scale: each lit texel is darker, and the mean is below 0.
	const halved = radianceDiff({ file: full }, { file: { ...full, scale: 0.5 } }, 0.5);
	expect(halved).toMatchObject({ compared: 2, changed: 2, darker: 2, lighter: 0 });
	expect(halved.meanChange).toBeLessThan(0);
	expect(halved.comparedMeanChange).toBe(halved.meanChange);
	// One byte is one step: a texel one byte darker passes half a step, and not a step and a half.
	const lower = rgb8(2, 1, [
		[199, 150, 100],
		[6, 6, 6],
	]);
	expect(radianceDiff({ file: full }, { file: lower }, 0.5)).toMatchObject({
		changed: 1,
		darker: 1,
	});
	expect(radianceDiff({ file: full }, { file: lower }, 1.5).changed).toBe(0);
	// Near black a texel that goes from byte 6 to zero moves six steps, though its linear light
	// moves by less than 0.002.
	const black = rgb8(2, 1, [
		[200, 150, 100],
		[0, 0, 0],
	]);
	const gone = radianceDiff({ file: full }, { file: black }, 5.5);
	expect(gone).toMatchObject({ compared: 2, changed: 1, darker: 1 });
	expect(-gone.meanChange).toBeLessThan(0.002);
	// Byte 6 to zero is exactly six steps of the curve.
	expect(radianceDiff({ file: full }, { file: black }, 5.9).changed).toBe(1);
	expect(radianceDiff({ file: full }, { file: black }, 6.1).changed).toBe(0);
});

test("the radiance diff takes its steps on the curve at the larger of the two maps' scales", () => {
	// One byte of a map at scale 0.25 is one step, so a byte change counts as it does at scale 1.
	const dim = {
		...rgb8(2, 1, [
			[6, 6, 6],
			[200, 150, 100],
		]),
		scale: 0.25,
	};
	const dimmer = {
		...rgb8(2, 1, [
			[5, 6, 6],
			[200, 150, 100],
		]),
		scale: 0.25,
	};
	expect(radianceDiff({ file: dim }, { file: dimmer }, 0.5)).toMatchObject({
		compared: 2,
		changed: 1,
		darker: 1,
	});
	// A re-encode from rgb8 to half floats at scale 2 counts no channel: each moves by under half a
	// step of the curve at that scale.
	const bytes = [6, 20, 100, 250];
	const scale = 2;
	const encoded = {
		...rgb8(
			4,
			1,
			bytes.map((byte) => [byte, byte, byte]),
		),
		scale,
	};
	const light = bytes.map((byte) => [decode(byte), decode(byte), decode(byte)]);
	const float = { ...halves(4, 1, light), scale };
	expect(radianceDiff({ file: encoded }, { file: float }, 0.5).changed).toBe(0);
	expect(radianceDiff({ file: float }, { file: encoded }, 0.5).changed).toBe(0);
	// Two maps at scale 0 hold no light at all, so nothing changed, and no division by zero gives
	// a NaN figure.
	const black = { ...rgb8(1, 1, [[40, 40, 40]]), scale: 0 };
	expect(radianceDiff({ file: black }, { file: black }, 0.5)).toMatchObject({
		compared: 1,
		changed: 0,
		nonFinite: { before: 0, after: 0 },
		meanChange: 0,
		comparedMeanChange: 0,
	});
	// A scale-0 map against one at scale 1 is darker everywhere.
	expect(radianceDiff({ file: rgb8(1, 1, [[40, 40, 40]]) }, { file: black }, 0.5)).toMatchObject({
		changed: 1,
		darker: 1,
	});
});

test('the radiance diff counts a texel that is not finite for each map, and leaves it out of the means', () => {
	const lit = [1, 1, 1];
	const finite = halves(2, 1, [lit, lit]);
	// The first texel is not finite in the new map; the second one changed.
	const broken = halves(2, 1, [
		[Number.NaN, 1, 1],
		[2, 1, 1],
	]);
	const diff = radianceDiff(
		{
			file: halves(2, 1, [
				[1, 1, 1],
				[1, 1, 1],
			]),
		},
		{ file: broken },
		0.5,
	);
	expect(diff).toMatchObject({
		compared: 1,
		nonFinite: { before: 0, after: 1 },
		changed: 1,
	});
	expect(Number.isFinite(diff.meanChange)).toBe(true);
	expect(Number.isFinite(diff.comparedMeanChange)).toBe(true);
	// An infinity counts alike, and a texel that both maps break does not compare.
	for (const word of [0x7c00, 0xfc00]) {
		const after = { ...finite, bytes: finite.bytes.slice() };
		new DataView(after.bytes.buffer).setUint16(0, word, true);
		expect(radianceDiff({ file: finite }, { file: after }, 0.5).nonFinite).toEqual({
			before: 0,
			after: 1,
		});
	}
	const both = radianceDiff({ file: broken }, { file: broken }, 0.5);
	expect(both).toMatchObject({ compared: 1, changed: 0, nonFinite: { before: 1, after: 1 } });
	expect(both.comparedMeanChange).toBe(0);
	// A value in the curve's linear band moves its hand-computed steps: the half nearest 0.01 lies
	// 25.45 steps above zero, so a threshold either side decides it.
	const band = halves(1, 1, [[0.01, 0.01, 0.01]]);
	const zero = halves(1, 1, [[0, 0, 0]]);
	expect(radianceDiff({ file: band }, { file: zero }, 25.4).changed).toBe(1);
	expect(radianceDiff({ file: band }, { file: zero }, 25.5).changed).toBe(0);
});

test('the radiance diff calls a change of mean zero neither darker nor lighter', () => {
	const before = halves(1, 1, [[0.5, 0.5, 0.5]]);
	const after = halves(1, 1, [[0.75, 0.25, 0.5]]);
	expect(radianceDiff({ file: before }, { file: after }, 0.5)).toMatchObject({
		changed: 1,
		darker: 0,
		lighter: 0,
		meanChange: 0,
	});
});

test("the radiance diff reads a map of another size at the first map's texel centres, through its loaded level", () => {
	const lit = [0.5, 0.5, 0.5];
	const before = halves(2, 1, [lit, lit]);
	// The second map is twice as wide, and its last texel is gutter that the padding fills.
	const file = halves(4, 1, [lit, lit, lit, [0, 0, 0]]);
	const loaded = halves(4, 1, [lit, lit, lit, lit]);
	// The second texel's centre falls between the last two texels: the file's gutter darkens it.
	const raw = radianceDiff({ file: before }, { file }, 0.5);
	expect(raw).toMatchObject({ resampled: true, compared: 2, changed: 1, darker: 1 });
	expect(radianceDiff({ file: before }, { file, loaded }, 0.5)).toMatchObject({
		resampled: true,
		compared: 2,
		changed: 0,
	});
	// The loaded level must have its file's size, and the threshold must be a number of 0 or more.
	expect(() => radianceDiff({ file: before }, { file, loaded: before }, 0.5)).toThrow(
		'the loaded radiance is 2 x 1 texels, and its file 4 x 1',
	);
	for (const threshold of [-1, Number.NaN, Number.POSITIVE_INFINITY])
		expect(() => radianceDiff({ file: before }, { file: before }, threshold)).toThrow(
			`the radiance threshold is ${threshold}, and it takes a finite number of 0 or more`,
		);
});

test('the direction diff measures angles and counts texels that became or stopped being zero, under lit radiance', () => {
	// The fourth texel lies under no lit radiance in either map, so it does not compare.
	const radiance = rgb8(4, 1, [
		[9, 9, 9],
		[9, 9, 9],
		[9, 9, 9],
		[0, 0, 0],
	]);
	const before = directions(4, 1, [
		[127, 0, 0],
		[0, 127, 0],
		[0, 0, 0],
		[127, 0, 0],
	]);
	const after = directions(4, 1, [
		[0, 127, 0],
		[0, 0, 0],
		[0, 0, 127],
		[-127, 0, 0],
	]);
	const diff = directionDiff({ direction: before, radiance }, { direction: after, radiance }, 10);
	expect(diff).toMatchObject({
		texels: 4,
		resampled: false,
		compared: 3,
		changed: 3,
		becameZero: 1,
		stoppedZero: 1,
	});
	expect(diff.changedShare).toBe(1);
	expect(diff.maxAngle).toBeCloseTo(90, 9);
	// The largest turn is over every compared texel, not only those past the threshold.
	const slight = directions(4, 1, [
		[127, 6, 0],
		[0, 127, 3],
		[0, 0, 0],
		[127, 0, 0],
	]);
	const small = directionDiff({ direction: before, radiance }, { direction: slight, radiance }, 10);
	expect(small.changed).toBe(0);
	expect(small.maxAngle).toBeCloseTo((Math.atan2(6, 127) * 180) / Math.PI, 6);
	expect(
		directionDiff({ direction: before, radiance }, { direction: after, radiance }, 90),
	).toMatchObject({ changed: 2, becameZero: 1, stoppedZero: 1 });
	expect(
		directionDiff({ direction: before, radiance }, { direction: before, radiance }, 0),
	).toEqual({
		texels: 4,
		resampled: false,
		compared: 3,
		changed: 0,
		changedShare: 0,
		becameZero: 0,
		stoppedZero: 0,
		maxAngle: 0,
	});
	// A texel that the second map's radiance lights compares too.
	const lighter = rgb8(4, 1, [
		[9, 9, 9],
		[9, 9, 9],
		[9, 9, 9],
		[9, 9, 9],
	]);
	expect(
		directionDiff({ direction: before, radiance }, { direction: after, radiance: lighter }, 179),
	).toMatchObject({ compared: 4, changed: 3, becameZero: 1, stoppedZero: 1, maxAngle: 180 });
});

test("the direction diff reads a direction of another size at the first one's texel centres", () => {
	const radiance = rgb8(2, 1, [
		[9, 9, 9],
		[9, 9, 9],
	]);
	const before = directions(2, 1, [
		[127, 0, 0],
		[127, 0, 0],
	]);
	// At the second texel's centre the wider direction blends a direction turned by 90 degrees with one
	// along x, which turns the blend by 45 degrees.
	const after = directions(4, 1, [
		[127, 0, 0],
		[127, 0, 0],
		[127, 0, 0],
		[0, 127, 0],
	]);
	const diff = directionDiff(
		{ direction: before, radiance },
		{
			direction: after,
			radiance: rgb8(
				4,
				1,
				Array.from({ length: 4 }, () => [9, 9, 9]),
			),
		},
		30,
	);
	expect(diff).toMatchObject({ resampled: true, compared: 2, changed: 1 });
	expect(diff.maxAngle).toBeCloseTo(45, 9);
	expect(() =>
		directionDiff({ direction: before, radiance }, { direction: before, radiance }, -1),
	).toThrow('the direction threshold is -1, and it takes a finite number of 0 or more');
});
