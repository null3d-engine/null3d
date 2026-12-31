// The map of the highest casters in the sun's shadow map, run on the CPU from its shader's own text. A
// square that held less than its highest caster would let a search skip that caster, so a drawn square
// must hold every texel, and a square that the camera has no use for must stay 0.
import { beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWgsl, type Value } from '../../../../examples/lib/run-wgsl';

const SHADER = join(import.meta.dirname, '../../../../crates/null3d-shaders/wgsl/sun_reach.wgsl');
/** The texels along each side of a square, and of the map. */
const BLOCK = 32;
const SIZE = 256;
/** The first texel of each cascade's part in its layer. */
const FIRST = [
	[128, 0],
	[0, 128],
	[128, 128],
	[128, 0],
] as const;
const EVERYWHERE = Array.from({ length: 6 }, () => [0, 0, 0, 1]);

type Casters = (x: number, y: number, cascade: number) => number;
let casters: Casters = () => 0;
/** How often each texel of the map was read, and the reads. */
let texels: Map<string, number> = new Map();
let reads = 0;

function textureGather(_: number, __: Value, ___: Value, uv: number[], layer: number): number[] {
	const [x, y] = uv.map((v) => Math.round(v * SIZE)) as [number, number];
	reads++;
	return [
		[x - 1, y],
		[x, y],
		[x, y - 1],
		[x - 1, y - 1],
	].map(([a, b]) => {
		const key = `${a} ${b}`;
		texels.set(key, (texels.get(key) ?? 0) + 1);
		return casters(a as number, b as number, layer);
	});
}

const globals: Record<string, Value> = { shadow_map: 'shadow map', shadow_texels: 'sampler' };
const run = runWgsl(readFileSync(SHADER, 'utf8'), globals, {
	textureGather: textureGather as never,
	textureDimensions: (() => ({ x: SIZE, y: SIZE })) as never,
});

/** What the shader draws for a square of a cascade's part. */
function draw(column: number, row: number, cascade = 0): number {
	const [left, top] = FIRST[cascade] as readonly [number, number];
	const place = [left + column + 0.5, top + row + 0.5, 0, 1];
	return (run('fs', { place, cascade }) as number[])[0] as number;
}

/** Lets the receivers of every cascade stand inside `planes`, near their casters by `span`. */
function stand(planes: number[][], span = 0): void {
	const all = [...planes, ...EVERYWHERE].slice(0, 6);
	globals.seen = { planes: [all, all, all, all], spans: [span, span, span, span] };
}

beforeEach(() => {
	casters = () => 0.25;
	texels = new Map();
	reads = 0;
	stand([]);
});

describe('the map of the highest casters', () => {
	it('reads every texel of its square and no other', () => {
		draw(3, 5);
		expect(texels.size).toBe(BLOCK * BLOCK);
		for (const key of texels.keys()) {
			const [x, y] = key.split(' ').map(Number) as [number, number];
			expect([Math.floor(x / BLOCK), Math.floor(y / BLOCK)]).toEqual([3, 5]);
		}
	});

	it('holds the highest texel of a square, wherever it stands', () => {
		for (const cascade of [0, 1, 2, 3])
			for (const [x, y] of [
				[0, 0],
				[31, 31],
				[31, 0],
				[13, 22],
			] as const) {
				casters = (a, b, layer) =>
					a === 2 * BLOCK + x && b === BLOCK + y && layer === cascade ? 0.75 : 0.25;
				const held = draw(2, 1, cascade);
				expect(held).toBeGreaterThanOrEqual(0.75);
				expect(held).toBeLessThan(0.753);
			}
	});

	it('tells a drawn square without a caster from one that never drew', () => {
		casters = () => 0;
		expect(draw(1, 1)).toBeGreaterThan(0);
	});

	it('takes four reads for a square that the camera does not show', () => {
		// The camera shows the columns from 4 on.
		stand([[1, 0, 0, -4]]);
		expect(draw(2, 1)).toBe(0);
		expect(reads).toBe(4);
		// They lie in the middles of the square's quarters.
		const corner = [2 * BLOCK, BLOCK];
		for (const x of [7, 8, 23, 24])
			for (const y of [7, 8, 23, 24])
				expect(texels.has(`${(corner[0] as number) + x} ${(corner[1] as number) + y}`)).toBe(true);
		expect(draw(4, 1)).toBeGreaterThan(0.25);
		// A square's place is its middle, in the columns and the rows of its own part.
		for (const [plane, drawn] of [
			[[1, 0, 0, -2.4], true],
			[[1, 0, 0, -2.6], false],
			[[0, 1, 0, -1.4], true],
			[[0, 1, 0, -1.6], false],
		] as const)
			for (const cascade of [0, 1, 2, 3]) {
				stand([[...plane]]);
				expect(draw(2, 1, cascade) > 0).toBe(drawn);
			}
	});

	it('draws a square only where the view comes near its casters', () => {
		// The view holds depths from 0.5 to 0.6.
		const view = [
			[0, 0, 1, -0.5],
			[0, 0, -1, 0.6],
		];
		for (const [depth, span, drawn] of [
			[0.3, 0.1, false],
			[0.45, 0.1, true],
			[0.55, 0.01, true],
			[0.65, 0.1, true],
			[0.8, 0.1, false],
		] as const) {
			casters = () => depth;
			stand(view, span);
			expect(draw(1, 1) > 0).toBe(drawn);
		}
		// Without a caster nothing tells where the ground lies, so the whole column counts.
		casters = () => 0;
		stand(view, 0.01);
		expect(draw(1, 1)).toBeGreaterThan(0);
	});

	it('follows a view that slants through the column', () => {
		// The view lies above one plane and below another that cross at a depth of 0.5 over column 4.
		stand(
			[
				[0.1, 0, 1, -0.95],
				[0.1, 0, -1, 0.05],
			],
			0.2,
		);
		casters = () => 0.5;
		// Left of the crossing each plane alone holds a part of the column, and the two hold none of it.
		expect(draw(2, 1)).toBe(0);
		expect(draw(5, 1)).toBeGreaterThan(0);
	});

	it('takes the depths of all four places', () => {
		// A tower on one quarter of the square reaches the view, and the ground around it does not.
		stand([[0, 0, 1, -0.5]], 0.01);
		for (const [x, y] of [
			[0, 0],
			[1, 0],
			[0, 1],
			[1, 1],
		] as const) {
			casters = (a, b) =>
				Math.floor((a % BLOCK) / 16) === x && Math.floor((b % BLOCK) / 16) === y ? 0.6 : 0.2;
			expect(draw(1, 1)).toBeGreaterThan(0.6);
		}
	});
});
