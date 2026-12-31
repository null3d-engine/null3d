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
/** The steps of a depth of 16 bits. */
const STEPS = 65535;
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
/** The direction of the light. */
const UP = [0, 0, 1];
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
	/**
	 * How far the camera sees the receiver, in meters. Each cascade ends 10 m after the last, and blends
	 * into the next over 2 m. The shadows fade out over the last tenth of the way.
	 */
	away: number;
	/** The place under the middle of each cascade's map. */
	centers: Pair[];
	/** The rise of the ground along x, in meters for each meter. The ground lies in the map itself. */
	rise: number;
	/** The bias toward the light and the normal bias in meters. */
	biases: Pair;
	/** Whether the map stores depths of 16 bits. */
	rounded: boolean;
}

let scene: Scene;
let reads = { map: 0, reach: 0 };
let layers: (Float64Array | undefined)[] = [];
let blocks: Map<string, number> = new Map();

/** The height that a texel of a cascade's map holds: that of the ground, or of a caster over it. */
function heightAt(cascade: number, x: number, y: number): number {
	const { size, texels, casters, centers, rise, rounded } = scene;
	const layer = layers[cascade] ?? new Float64Array(size * size).fill(Number.NaN);
	layers[cascade] = layer;
	const inside = (v: number) => Math.min(size - 1, Math.max(0, v));
	const [column, row] = [inside(x), inside(y)];
	const at = row * size + column;
	if (Number.isNaN(layer[at] as number)) {
		const texel = texels[cascade] as number;
		const [left, top] = centers[cascade] ?? [0, 0];
		const x = (column + 0.5 - size / 2) * texel + left;
		const height = Math.max(rise * x, casters(x, (row + 0.5 - size / 2) * texel + top));
		layer[at] = rounded ? Math.round((height / DEPTH) * STEPS) * (DEPTH / STEPS) : height;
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
	SunSoftPlace: part((cascade, band, fade) => ({ cascade, band, fade }) as Value),
	ReceiverPlane: part((at, depth, slope) => ({ at, depth, slope }) as Value),
	length: ((v: number[]) => Math.hypot(...v)) as never,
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
	const drawn: (keyof Scene)[] = ['casters', 'texels', 'size', 'centers', 'rise', 'rounded'];
	if (drawn.some((name) => name in next)) {
		layers = [];
		blocks = new Map();
	}
}

/** A receiver on the ground, under a light straight above, with the uniforms that it reads. */
function receiverAt(x: number, y: number): { [name: string]: Value } {
	const { texels, size, taps, mask, hero, away, centers, rise, biases, rounded } = scene;
	reads = { map: 0, reach: 0 };
	const ends = texels.map((_, k) => 10 * (k + 1));
	globals.shadows = {
		cascades: {
			view_proj: texels.map((texel, k) => {
				const half = (size * texel) / 2;
				const [left, top] = centers[k] ?? [0, 0];
				return [
					[1 / half, 0, 0, 0],
					[0, -1 / half, 0, 0],
					[0, 0, 1 / DEPTH, 0],
					[-left / half, top / half, depthOf(0), 1],
				];
			}),
			texels,
			ends,
			bands: ends.map((end, k) => (k + 1 < ends.length ? end - 2 : end)),
			forward: [0, 0, -1, texels.length + mask / 16],
			biases: [...biases, 0, 1],
			kernel: [size, 1 / size, 5, rounded ? 1 / STEPS : 0],
			origin: [0, 0, -away - rise * x, taps + SLOPE],
		},
		hero: { params: [0.001, 0, 0, hero ? 1 : 0] },
	};
	const slope = Math.hypot(rise, 1);
	const normal = [-rise / slope, 0, 1 / slope];
	return { relative: [x, y, rise * x], mesh_normal: normal, face_normal: normal, to_light: UP };
}

/** The share of the light at a place on the ground, from the shader's own functions. */
function lightAt(x: number, y: number): number {
	return run('sun_soft_light', receiverAt(x, y)) as number;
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
			if ((x - leaf.x) ** 2 + (y - leaf.y) ** 2 < size * size) found = Math.max(found, leaf.height);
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
		away: 12,
		centers: [],
		rise: 0,
		biases: [0, 0],
		rounded: false,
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

	it.each([16, 24])('gets the light that a search with %d taps would come to', (taps) => {
		// Leaves up to 14 m: an edge passes its least width at 15 m in the far cascade.
		stage({ taps, casters: leaves(60, 3, 0.09, 0.3, 14) });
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
		stage({ away: 5, casters: wall(80) });
		const apart = mostApart(0.2);
		expect(apart.edges).toBeGreaterThan(5);
		expect(apart.apart).toBeLessThan(0.02);
		stage({ casters: wall(2), mask: 0b11 });
		lightAt(0, 0);
		expect(reads).toEqual({ map: 4, reach: 2 });
	});

	it('blends the texels as the filter of 3 texels does', () => {
		// The lowest leaves stand 5 cm over the ground, clear of the gap of a low caster.
		stage({ casters: leaves(60, 3, 0.09, 0.05, 2) });
		receiverAt(0, 0);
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

	it('gives a low caster away from the receiver a tenth of the weight', () => {
		// A receiver on a corner of the texels, with a curb over half of the 16 around it.
		const beside = (height: number) => {
			stage({ casters: (x) => (x > 0 ? height : 0) });
			return lightAt(0, 0);
		};
		expect(beside(0.03)).toBeCloseTo(0.5, 6);
		// At 1.5 cm, the curb is low in all its texels but the two that touch the receiver, which hold
		// 9 of the 32 parts of the weight.
		expect(beside(0.015)).toBeCloseTo(0.5 / (1 - 0.9 * (0.5 - 9 / 32)), 6);
	});

	it('blends into the next cascade over the band between the two', () => {
		stage({ casters: leaves(60, 3, 0.09, 0.3, 2), away: 8.8 });
		const { apart, edges } = mostApart(2);
		expect(edges).toBeGreaterThan(15);
		expect(apart).toBeLessThan(1e-6);
		stage({ mask: 0b11 });
		const both = lightAt(0.31, 0.1);
		expect(reads.map).toBe(8);
		stage({ away: 5 });
		const near = lightAt(0.31, 0.1);
		stage({ away: 12 });
		expect(both).toBeCloseTo(near * 0.6 + lightAt(0.31, 0.1) * 0.4, 6);
	});

	it('asks it too where the squares fall short of the search by the texels that a read blends', () => {
		// The widest search covers 52 cm, and the squares hold 49 cm for sure.
		stage({ texels: [0.035, 0.1], away: 5, casters: leaves(40, 3, 0.1, 0.3, 2) });
		lightAt(0.1, 0.2);
		expect(reads).toEqual({ map: 4, reach: 2 });
		// Texels of 2 cm hold 28 cm. The edge of the high wall reaches past that, up to 46 cm.
		stage({ texels: [0.02, 0.1], casters: (x) => (x > 0.33 ? 99 : 0) });
		const { apart, edges } = mostApart(0.12);
		expect(edges).toBeGreaterThan(20);
		expect(apart).toBeLessThan(0.02);
	});

	it('trusts the wider cascade for the places that it holds alone', () => {
		stage({
			away: 5,
			casters: (x) => (x > 0.3 ? 80 : 0),
			centers: [
				[0, 0],
				[-60, 0],
			],
		});
		const { apart, edges } = mostApart(0.2);
		expect(edges).toBeGreaterThan(5);
		expect(apart).toBeLessThan(1e-6);
	});

	it('fades out at the end of the shadow distance', () => {
		stage({ away: 19, casters: leaves(60, 3, 0.09, 0.3, 14) });
		const { apart, skipped } = mostApart(2.5);
		expect(skipped).toBe(60);
		expect(apart).toBeLessThan(1e-6);
		stage({ casters: () => 5, mask: 0b11 });
		expect(lightAt(0, 0)).toBeCloseTo(0.5, 6);
		expect(reads.map).toBe(4);
	});

	it('does not search a cascade whose texels are wider than any edge', () => {
		stage({ ...ISLAND, casters: leaves(60, 20, 0.8, 1, 60), mask: 0 });
		for (let k = 0; k < 20; k++) {
			lightAt(k * 0.7 - 7, 0.3);
			expect(reads).toEqual({ map: 4, reach: 0 });
		}
		// The widest edge covers three texels of this one, which a disc draws.
		stage({ texels: [0.088, 0.155] });
		lightAt(0.7, 0.3);
		expect(reads.map).toBeGreaterThan(8);
	});

	it('meets such a cascade with no line', () => {
		// A receiver just before the change searches, and one just past it does not.
		stage({ ...ISLAND, casters: (x) => (x > 0 ? 95 : 0), mask: 0 });
		for (let k = 0; k < 12; k++) {
			stage({ away: 9.9999 });
			const before = lightAt(k * 0.08 - 0.45, 0.1);
			expect(reads.map).toBeGreaterThan(8);
			stage({ away: 10.0001 });
			expect(Math.abs(lightAt(k * 0.08 - 0.45, 0.1) - before)).toBeLessThan(1e-3);
		}
	});
});

describe('a flat sheet that lies in the map itself, as a material that casts both faces does', () => {
	// The texels of the default setting's cascades: near the camera, then at High with 200 m.
	const texels = [0.008, 0.041, 0.066];
	const angles = [3, 11, 45];
	const all = texels.flatMap((texel) => angles.map((angle) => [texel, angle] as const));

	it.each(all)(
		'stays lit at texels of %d m under a light %d degrees off its normal',
		(texel, angle) => {
			stage({
				texels: [texel, 0.3],
				away: 5,
				// No caster stands over the sheet.
				casters: () => -DEPTH,
				rise: Math.tan((angle * Math.PI) / 180),
				// The defaults of a light's shadow.
				biases: [0.01, 0.02],
				rounded: true,
			});
			const next = repeatable();
			let [searched, plain] = [0, 0];
			for (let k = 0; k < 40; k++) {
				const place: Pair = [(next() - 0.5) * 20 * texel, (next() - 0.5) * 20 * texel];
				stage({ mask: 0 });
				searched += lightAt(...place) / 40;
				stage({ mask: 0b11 });
				plain += lightAt(...place) / 40;
				expect(reads.map).toBe(4);
			}
			expect(plain).toBeGreaterThan(0.9);
			expect(searched).toBeCloseTo(plain, 6);
		},
	);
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
			(height) => (x, y) => (x * x + y * y < 0.0009 ? height : 0),
		];
		// A small map, since each height makes a new one.
		stage({ size: 256 });
		for (const under of casters) {
			let last: number[] | undefined;
			for (let height = 14; height < 32; height += 0.1) {
				stage({ casters: under(height) });
				const lights = [-0.08, -0.06, -0.04].map((place) => lightAt(place, 0.03));
				for (const [k, light] of lights.entries())
					expect(Math.abs(light - (last?.[k] ?? light))).toBeLessThan(0.02);
				last = lights;
			}
		}
	});

	it('fades in where few places of the search meet a caster', () => {
		stage({ casters: (x) => (x > 0 ? 60 : 0) });
		const receiver = receiverAt(-0.05, 0);
		const clip = run('sun_soft_clip', 1, receiver);
		const light = (sure: number) =>
			run('sun_soft_disc', 1, clip, receiver, { radius: 0.28, sure, narrow: 1 }, true) as number;
		expect(light(1)).toBeLessThan(0.7);
		expect(light(0.5)).toBeCloseTo(0.5 + 0.5 * light(1), 6);
		expect(light(0)).toBe(1);
	});

	it('takes the narrowest edge of the cascade that draws it', () => {
		// An edge of 1.8 texels of the far cascade is too wide for the taps in the near one.
		stage({ away: 5, casters: (x) => (x > 0 ? 16 : 0) });
		const receiver = receiverAt(-0.02, 0);
		const clip = run('sun_soft_clip', 0, receiver);
		const radius = 1.8 * (GARDEN.texels[1] as number);
		const light = (narrow: number) =>
			run('sun_soft_blend', { cascade: 0, band: 0, fade: 0 }, clip, receiver, {
				radius,
				sure: 1,
				narrow,
			});
		expect(light(0)).toBe(light(1));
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
			stage({ away: cascade === 0 ? 5 : 12, mask: 0b11 & ~(1 << cascade) });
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
		stage({ away: 5, undrawn: (_, __, cascade) => cascade === 1 });
		lightAt(0.1, 0.2);
		expect(reads.map).toBeGreaterThan(4);
	});
});
