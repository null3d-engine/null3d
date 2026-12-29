// The soft edges of the sun's shadow, run on the CPU from the shader library's own text against shadow
// maps that the tests make. An edge that can only be the narrowest one takes four reads and no search,
// and it must come out the same as if the receiver had searched. Else a line would show wherever one
// way ends and the other begins, and it would crawl as the squares of the map of the highest casters
// move under the camera.
import { beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWgsl, type Value } from '../../../../examples/lib/run-wgsl';

const LIBRARY = join(
	import.meta.dirname,
	'../../../../crates/null3d-shaders/wgsl/lib/shadows.wgsl',
);

/** The library's text as WebGPU's build of the soft edges reads it. */
function builtText(): string {
	const kept: boolean[] = [];
	const lines: string[] = [];
	for (const line of readFileSync(LIBRARY, 'utf8').split('\n')) {
		const [word, name] = line.trim().split(' ');
		if (word === '#ifdef') kept.push(name === 'SUN_JOIN');
		else if (word === '#ifndef') kept.push(name !== 'SUN_JOIN');
		else if (word === '#endif') kept.pop();
		else if (word === '#else') kept.push(!kept.pop());
		else if (kept.every(Boolean)) lines.push(line);
	}
	return lines.join('\n');
}

/** Half the light's angular size, as its tangent: the sun's own. */
const SLOPE = Math.tan(0.0093 / 2);
/** Meters of depth that each cascade's box holds. */
const DEPTH = 200;
/** The texels along each side of a square whose highest caster the reach map holds. */
const BLOCK = 32;
/** The first texel and the layer of each cascade's part of the reach map. */
const PARTS = [
	[128, 0, 1],
	[0, 128, 1],
	[128, 128, 1],
	[128, 0, 2],
] as const;

type Pair = [number, number];
/** The height of the highest caster over a place, in meters over the ground at 0. */
type Casters = (x: number, y: number) => number;

/** What a test sets, and the reads of the last receiver. */
interface Scene {
	texels: number[];
	size: number;
	casters: Casters;
	taps: number;
	/** The cascades whose receivers read the reach map, a bit for each. */
	mask: number;
	hero: boolean;
	/** The squares of the reach map that never drew, by their column, their row and the cascade. */
	undrawn: (column: number, row: number, cascade: number) => boolean;
	place: { cascade: number; band: number; fade: number };
}

let scene: Scene;
let reads = { map: 0, reach: 0 };
let layers: (Float32Array | undefined)[] = [];
let blocks: Map<string, number> = new Map();

/** The height that a texel of a cascade's map holds. Its middle lies over the world's origin. */
function heightAt(cascade: number, x: number, y: number): number {
	const { size, texels, casters } = scene;
	const layer = layers[cascade] ?? new Float32Array(size * size).fill(Number.NaN);
	layers[cascade] = layer;
	const inside = (v: number) => Math.min(size - 1, Math.max(0, v));
	const [column, row] = [inside(x), inside(y)];
	const at = row * size + column;
	if (Number.isNaN(layer[at] as number)) {
		const texel = texels[cascade] as number;
		const place = (v: number) => (v + 0.5 - size / 2) * texel;
		layer[at] = Math.max(0, casters(place(column), place(row)));
	}
	return layer[at] as number;
}

/** The highest caster of a square of a cascade's map. */
function highest(cascade: number, column: number, row: number): number {
	const key = `${cascade} ${column} ${row}`;
	let found = blocks.get(key);
	if (found === undefined) {
		found = 0;
		for (let y = 0; y < BLOCK; y++)
			for (let x = 0; x < BLOCK; x++)
				found = Math.max(found, heightAt(cascade, column * BLOCK + x, row * BLOCK + y));
		blocks.set(key, found);
	}
	return found;
}

/** A depth of the reversed map for a height over the ground. */
const depthOf = (height: number) => 0.5 + height / DEPTH;

/** One read of the four texels around the corner at `uv`. */
function textureGather(_: number, map: string, __: Value, uv: Pair, layer: number): number[] {
	const side = map === 'shadow map' ? scene.size : 256;
	const [x, y] = uv.map((v) => Math.round(v * side)) as Pair;
	const around: Pair[] = [
		[x - 1, y],
		[x, y],
		[x, y - 1],
		[x - 1, y - 1],
	];
	if (map === 'shadow map') {
		reads.map++;
		return around.map(([a, b]) => depthOf(heightAt(layer, a, b)));
	}
	reads.reach++;
	const squares = scene.size / BLOCK;
	return around.map(([a, b]) => {
		const cascade = PARTS.findIndex(
			([left, top, of]) =>
				of === layer && a >= left && a < left + squares && b >= top && b < top + squares,
		);
		const [left, top] = PARTS[cascade] as readonly [number, number, number];
		return scene.undrawn(a - left, b - top, cascade)
			? 0
			: depthOf(highest(cascade, a - left, b - top));
	});
}

const globals: Record<string, Value> = {
	shadow_map: 'shadow map',
	light_tables: 'reach map',
	shadow_texels: 'sampler',
	environment_sampler: 'sampler',
	MAX_CASCADES: 4,
};
const part = (make: (...values: number[]) => Value) => make as never;
const run = runWgsl(builtText(), globals, {
	textureGather: textureGather as never,
	textureDimensions: (() => [256, 256]) as never,
	SunSoftSearch: part((gaps, hidden, open, found) => ({ gaps, hidden, open, found }) as Value),
	SunSoftEdge: part((radius, sure, narrow) => ({ radius, sure, narrow }) as Value),
	step: ((edge: Value, v: Value) => zip(edge, v, (a, b) => (b >= a ? 1 : 0))) as never,
	pow: part((a, b) => (a as number) ** (b as number)),
	round: ((v: number[]) => v.map(Math.round)) as never,
	mix: part(
		(a, b, share) => (a as number) * (1 - (share as number)) + (b as number) * (share as number),
	),
	smoothstep: part((from, to, v) => {
		const at = Math.min(
			1,
			Math.max(0, ((v as number) - (from as number)) / ((to as number) - (from as number))),
		);
		return at * at * (3 - 2 * at);
	}),
	// The parts of the library that place a receiver: flat ground under a light straight above it.
	sun_soft_place: (() => ({ ...scene.place })) as never,
	sun_soft_clip: ((cascade: number, receiver: { relative: number[] }) => {
		const half = (scene.size * (scene.texels[cascade] as number)) / 2;
		const [x = 0, y = 0, height = 0] = receiver.relative;
		return [x / half, -y / half, depthOf(height), 1];
	}) as never,
	sun_soft_plane: (() => ({ at: [0, 0], depth: -2, slope: [0, 0] })) as never,
	sun_soft_depth_per_meter: (() => 1 / DEPTH) as never,
	sun_soft_hero: (() => -1) as never,
});

/** A function of two values or two vectors, or one of each. */
function zip(a: Value, b: Value, make: (a: number, b: number) => number): Value {
	const of = (v: Value, k: number) => (Array.isArray(v) ? v[k] : v) as number;
	if (!Array.isArray(a) && !Array.isArray(b)) return make(a as number, b as number);
	return Array.from({ length: ((Array.isArray(a) ? a : b) as Value[]).length }, (_, k) =>
		make(of(a, k), of(b, k)),
	);
}

/** Sets the scene that the next receivers stand in. */
function stage(next: Partial<Scene>): void {
	scene = { ...scene, ...next };
	if (next.casters || next.texels || next.size) {
		layers = [];
		blocks = new Map();
	}
}

/** The share of the light at a place on the ground, from the shader's own functions. */
function lightAt(x: number, y: number): number {
	const { texels, size, taps, mask, hero } = scene;
	reads = { map: 0, reach: 0 };
	globals.shadows = {
		cascades: {
			texels,
			forward: [0, 0, -1, texels.length + mask / 16],
			kernel: [size, 1 / size, 5, 0],
			origin: [0, 0, 0, taps + SLOPE],
		},
		hero: { params: [0.001, 0, 0, hero ? 1 : 0] },
	};
	return run('sun_soft_light', { relative: [x, y, 0] }) as number;
}

/** Creek's two cascades: texels of 8 mm near the camera, and of 41 mm past it. */
const GARDEN = { texels: [0.0081, 0.0414], size: 1024 };
/** The island's far cascades, whose last one has texels of 25 cm. */
const ISLAND = { texels: [0.088, 0.245], size: 1024 };

/** Numbers from 0 to 1 that every run repeats. */
function repeatable(): () => number {
	let seed = 12345;
	return () => {
		seed = (seed * 48271) % 2147483647;
		return seed / 2147483647;
	};
}

/** Round leaves of `size` meters around the middle, from `low` to `high` meters over the ground. */
function leaves(count: number, spread: number, size: number, low: number, high: number): Casters {
	const next = repeatable();
	const all = Array.from({ length: count }, () => ({
		x: (next() - 0.5) * spread,
		y: (next() - 0.5) * spread,
		height: low + next() * (high - low),
	}));
	return (x, y) => {
		let found = 0;
		for (const leaf of all)
			if (Math.hypot(x - leaf.x, y - leaf.y) < size) found = Math.max(found, leaf.height);
		return found;
	};
}

/** The largest difference over some places between the light with the reach map and without it. */
function mostApart(reach: number, count = 60): { apart: number; skipped: number; edges: number } {
	const next = repeatable();
	let [apart, skipped, edges] = [0, 0, 0];
	for (let k = 0; k < count; k++) {
		const place: Pair = [(next() - 0.5) * reach, (next() - 0.5) * reach];
		stage({ mask: 0b11 });
		const short = lightAt(...place);
		if (reads.map <= 8) skipped++;
		stage({ mask: 0 });
		const whole = lightAt(...place);
		if (whole > 0.02 && whole < 0.98) edges++;
		apart = Math.max(apart, Math.abs(short - whole));
	}
	return { apart, skipped, edges };
}

beforeEach(() => {
	scene = {
		...GARDEN,
		casters: () => 0,
		taps: 24,
		mask: 0b11,
		hero: false,
		undrawn: () => false,
		place: { cascade: 1, band: 0, fade: 0 },
	};
	stage(GARDEN);
});

describe('a receiver whose edge can only be the narrowest', () => {
	it('takes four reads of the shadow map and one of the highest casters', () => {
		stage({ casters: leaves(40, 3, 0.1, 1, 12) });
		const light = lightAt(0.1, 0.2);
		expect(reads).toEqual({ map: 4, reach: 1 });
		stage({ mask: 0 });
		expect(lightAt(0.1, 0.2)).toBeCloseTo(light, 6);
		expect(reads.map).toBeGreaterThanOrEqual(28);
	});

	it('gets the light that its search would come to', () => {
		// Leaves up to 14 m: an edge passes its least width at 15 m in the far cascade.
		stage({ casters: leaves(60, 3, 0.09, 0.3, 14) });
		const far = mostApart(2.5);
		expect(far.edges).toBeGreaterThan(15);
		expect(far.skipped).toBe(60);
		expect(far.apart).toBeLessThan(1e-6);
		// Twigs as thin as a texel, which few places of a search meet.
		stage({ casters: leaves(150, 3, 0.03, 0.3, 14) });
		const thin = mostApart(2.5);
		expect(thin.edges).toBeGreaterThan(5);
		expect(thin.apart).toBeLessThan(1e-6);
	});

	it('asks the wider cascade for casters past the squares of a fine one', () => {
		// A high wall stands 30 cm away, past the squares of 26 cm that the receivers around the middle
		// read. Its edge reaches them, as it is 37 cm wide at 80 m.
		const wall =
			(height: number): Casters =>
			(x) =>
				x > 0.3 ? height : 0;
		stage({ place: { cascade: 0, band: 0, fade: 0 }, casters: wall(80) });
		const apart = mostApart(0.2);
		expect(apart.edges).toBeGreaterThan(5);
		expect(apart.apart).toBeLessThan(0.02);
		stage({ casters: wall(2), mask: 0b11 });
		lightAt(0, 0);
		expect(reads).toEqual({ map: 4, reach: 2 });
	});

	it('blends the texels as the filter of 3 texels does', () => {
		stage({ casters: leaves(60, 3, 0.09, 0.3, 2) });
		lightAt(0, 0);
		const { size } = scene;
		const plane = { at: [0, 0], depth: -2, slope: [0, 0] };
		for (let k = 0; k < 20; k++) {
			const [u, v] = [0.49 + k * 0.00113, 0.51 - k * 0.00071];
			const clip = [2 * u - 1, 1 - 2 * v, depthOf(0), 1];
			const light = run('sun_soft_narrow', 1, clip, plane) as number;
			const filtered = run('sun_filtered', [size, 1 / size, 3, 0], [u, v], 1, depthOf(0), plane);
			expect(light).toBeCloseTo(filtered as number, 6);
		}
	});

	it('blends into the next cascade over the band between the two', () => {
		stage({ casters: leaves(60, 3, 0.09, 0.3, 2), place: { cascade: 0, band: 0.4, fade: 0 } });
		const { apart, edges } = mostApart(2);
		expect(edges).toBeGreaterThan(15);
		expect(apart).toBeLessThan(1e-6);
		stage({ mask: 0b11 });
		const both = lightAt(0.31, 0.1);
		expect(reads.map).toBe(8);
		stage({ place: { cascade: 0, band: 0, fade: 0 } });
		const near = lightAt(0.31, 0.1);
		stage({ place: { cascade: 1, band: 0, fade: 0 } });
		expect(both).toBeCloseTo(near * 0.6 + lightAt(0.31, 0.1) * 0.4, 6);
	});

	it('does not search a cascade whose texels are wider than any edge', () => {
		stage({ ...ISLAND, casters: leaves(60, 20, 0.8, 1, 60), mask: 0 });
		for (let k = 0; k < 20; k++) {
			lightAt(k * 0.7 - 7, 0.3);
			expect(reads).toEqual({ map: 4, reach: 0 });
		}
	});
});

describe('a receiver whose edge can be wider', () => {
	/** How far from the shadow's middle line the light still changes under a wall of that height. */
	const widthUnder = (height: number): number => {
		stage({ casters: (x) => (x > 0 ? height : 0) });
		let [from, to] = [1, -1];
		for (let x = -0.6; x <= 0.6; x += 0.02) {
			const light = lightAt(x, 0);
			if (light < 0.98) from = Math.min(from, x);
			if (light > 0.02) to = Math.max(to, x);
		}
		return to - from;
	};

	it('stays sharp by the caster and softens with the distance to it', () => {
		const [near, middle, high] = [widthUnder(0.5), widthUnder(30), widthUnder(90)];
		expect(near).toBeLessThan(0.17);
		expect(middle).toBeGreaterThan(1.3 * near);
		expect(high).toBeGreaterThan(2 * middle);
	});

	it('meets the narrowest edge with no step', () => {
		// The edge's width passes its least one at 15 m in the far cascade. The search is sure of the
		// edge of a wall, and unsure of that of a lone leaf of a texel's size.
		const casters: ((height: number) => Casters)[] = [
			(height) => (x) => (x > 0 ? height : 0),
			(height) => (x, y) => (Math.hypot(x, y) < 0.03 ? height : 0),
		];
		// A small map, since each height makes a new one.
		stage({ size: 256 });
		for (const under of casters)
			for (const place of [-0.08, -0.06, -0.04]) {
				let last: number | undefined;
				for (let height = 14; height < 32; height += 0.1) {
					stage({ casters: under(height) });
					const light = lightAt(place, 0.03);
					if (last !== undefined) expect(Math.abs(light - last)).toBeLessThan(0.02);
					last = light;
				}
			}
	});

	it('is as sure of a caster beside it as a search of single places', () => {
		stage({ casters: () => 2 });
		lightAt(0, 0);
		const [clip, plane, slack] = [
			[0, 0, depthOf(0), 1],
			{ at: [0, 0], depth: -2, slope: [0, 0] },
			0.07,
		];
		const near = run('sun_soft_near', 1, clip, plane, slack) as { found: number };
		const places = run('sun_soft_search', 1, clip, plane, slack, slack, slack, 4, 0.5);
		expect(near.found).toBeGreaterThan(0.7 * (places as { found: number }).found);
		expect(near.found).toBeLessThan(1.3 * (places as { found: number }).found);
	});
});

describe('what keeps the whole search', () => {
	it('is the most taps, whose edges all draw with the disc', () => {
		stage({ taps: 32, casters: leaves(40, 3, 0.1, 1, 12) });
		let least = 1e9;
		for (let k = 0; k < 20; k++) {
			lightAt(k * 0.13 - 1.3, 0.2);
			least = Math.min(least, reads.map);
		}
		expect(least).toBeGreaterThan(12);
		stage({ ...ISLAND, casters: leaves(60, 20, 0.8, 1, 60) });
		lightAt(0.7, 0.3);
		expect(reads.map).toBeGreaterThan(24);
	});

	it('is a hero, whose own tile needs the width of the edge', () => {
		stage({ hero: true, casters: leaves(40, 3, 0.1, 1, 12) });
		lightAt(0.1, 0.2);
		expect(reads.map).toBeGreaterThan(8);
	});
});

describe('the map of the highest casters', () => {
	it('is read in the cascades that the core draws it for, and in no other', () => {
		// The parts of the other cascades can be older than their casters.
		stage({ casters: leaves(40, 3, 0.1, 1, 12) });
		for (const cascade of [0, 1]) {
			stage({ place: { cascade, band: 0, fade: 0 }, mask: 0b11 & ~(1 << cascade) });
			for (let k = 0; k < 10; k++) {
				lightAt(k * 0.13 - 0.6, 0.2);
				expect(reads.reach).toBe(0);
			}
		}
	});

	it('counts for nothing before each square around the receiver has drawn', () => {
		stage({ casters: leaves(40, 3, 0.1, 1, 12), mask: 0 });
		const whole = lightAt(0.1, 0.2);
		const reachless = reads.map;
		stage({ mask: 0b11 });
		const middle = GARDEN.size / BLOCK / 2;
		const parts: Scene['undrawn'][] = [
			() => true,
			(column, row) => column === middle && row === middle,
			(column, row) => column === middle - 1 && row === middle - 1,
		];
		for (const undrawn of parts) {
			stage({ undrawn });
			expect(lightAt(0.1, 0.2)).toBe(whole);
			expect(reads.map).toBe(reachless);
		}
		// A receiver near the camera also asks the next cascade for high casters.
		stage({ casters: leaves(40, 3, 0.1, 0.3, 2) });
		stage({ place: { cascade: 0, band: 0, fade: 0 }, undrawn: (_, __, cascade) => cascade === 1 });
		lightAt(0.1, 0.2);
		expect(reads.map).toBeGreaterThan(4);
	});
});
