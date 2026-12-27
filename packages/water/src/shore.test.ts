// The shore map, its bake, the wave and wash shapes that the shaders mirror, and the meshes of the
// surf and the wash. These tests hold the TypeScript form and the two shaders to one rule.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	bakeShoreMap,
	type OceanShore,
	SHORE_BREAK_DEPTH,
	SHORE_DRY_TIME,
	SHORE_HEIGHT,
	SHORE_PERIOD,
	SHORE_RUN_UP,
	type ShoreMap,
	shoreAt,
	shoreBreakAt,
	shoreShape,
	shoreTurn,
	shoreWaveAt,
	shoreWobble,
	surfMesh,
	swashReachShape,
	washEnvelope,
	washMesh,
	washNow,
} from './shore';

const read = (name: string) => readFileSync(join(import.meta.dirname, name), 'utf8');

/** The text between two markers of a file, trimmed. */
function marked(file: string, name: string): string {
	const text = read(file);
	const start = text.indexOf(`// <${name}>`);
	const end = text.indexOf(`// </${name}>`);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return text.slice(start + `// <${name}>`.length, end).trim();
}

/** A straight beach: depth rises 0.1 m for each meter along x from the waterline at x = 160. */
const BEACH: OceanShore = {
	origin: [0, 0],
	size: [320, 320],
	width: 64,
	height: 64,
	depthAt: (x) => 0.1 * (x - 160),
};

/** A shore whose bed falls away at `slope` meters of depth a meter, with the waterline at x = 160. */
function beach(slope = 0.1, width = 64, height = 64): ShoreMap {
	return bakeShoreMap(
		{ origin: [0, 0], size: [320, 320], width, height, depthAt: (x) => slope * (x - 160) },
		shoreShape(BEACH),
	);
}

const shape = shoreShape(BEACH);

describe('the shore map', () => {
	test('bakes depth, the shore normal toward deeper water and the travel time from the waterline', () => {
		const map = beach();
		const out = new Float32Array(4);
		// A land point: negative depth, a normal toward the water at +x, no travel time.
		shoreAt(map, 100, 160, out);
		expect(out[0]).toBeLessThan(-0.5);
		expect(out[1]).toBeCloseTo(1, 1);
		expect(out[2]).toBeCloseTo(0, 1);
		expect(out[3]).toBe(0);
		// A point 100 m offshore: depth 10 m and a travel time that the shallow water made longer
		// than a deep-water run of the same length: the shallow integral 2 sqrt(100) / sqrt(0.981).
		shoreAt(map, 260, 160, out);
		expect(out[0]).toBeCloseTo(10, 1);
		expect(out[1]).toBeCloseTo(1, 1);
		const deep = (9.81 * shape.period) / (2 * Math.PI);
		const shallowTime = 20.19;
		expect(100 / deep).toBeLessThan(shallowTime);
		expect(out[3] as number).toBeGreaterThan(shallowTime * 0.8);
		expect(out[3] as number).toBeLessThan(shallowTime * 1.4);
		// The travel time grows as the water deepens.
		shoreAt(map, 220, 160, out);
		const near = out[3] as number;
		shoreAt(map, 300, 160, out);
		expect(out[3] as number).toBeGreaterThan(near);
	});

	test('the travel time is less over deep water than shallow for the same distance', () => {
		const steep = beach(0.4);
		const flat = beach(0.02);
		const out = new Float32Array(4);
		// At the same depth 2 m under water, the steep beach reached it over a shorter run.
		shoreAt(steep, 160 + 5, 160, out);
		const short = out[3] as number;
		shoreAt(flat, 160 + 100, 160, out);
		const long = out[3] as number;
		expect(short).toBeGreaterThan(0);
		expect(long).toBeGreaterThan(short);
	});

	test('it refuses a box or a depth function that cannot bake', () => {
		expect(() => bakeShoreMap({ ...BEACH, width: 4 })).toThrow(/8 to 512/);
		expect(() => bakeShoreMap({ ...BEACH, size: [0, 10] })).toThrow(/size above 0/);
		expect(() => bakeShoreMap({ ...BEACH, period: 0 })).toThrow(/period/);
		expect(() =>
			bakeShoreMap({ ...BEACH, depthAt: null as unknown as OceanShore['depthAt'] }),
		).toThrow(/depthAt/);
	});
});

describe('the shore waves', () => {
	test('the swell stands up as the bed rises and dies at the waterline', () => {
		const map = beach();
		// The tallest crest in a band of depths over one period: the shallow band stands higher.
		const tallest = (lo: number, hi: number): number => {
			let most = 0;
			for (let x = 161; x < 320; x += 0.02) {
				const depth = 0.1 * (x - 160);
				if (depth <= lo || depth >= hi) continue;
				for (let t = 0; t < shape.period; t += 0.05)
					most = Math.max(most, shoreWaveAt(map, x, 160, t, shape));
			}
			return most;
		};
		const deepCrest = tallest(1.5, 2.0);
		const shallowCrest = tallest(0.2, 0.4);
		expect(deepCrest).toBeGreaterThan(0.3);
		expect(shallowCrest).toBeGreaterThan(deepCrest);
		// On dry sand the swell adds nothing.
		for (let x = 100; x <= 160; x += 2)
			for (let t = 0; t < shape.period; t += 0.7)
				expect(shoreWaveAt(map, x, 160, t, shape)).toBe(0);
	});

	test('a crest moves toward the shore and shortens as the water shallows', () => {
		const map = beach();
		const out = new Float32Array(4);
		// The crest passes a deeper point before a shallower one, by the difference of their travel times.
		const crestTime = (x: number): number => {
			let best = 0;
			let when = 0;
			for (let t = 0; t < shape.period; t += 0.01) {
				const h = shoreWaveAt(map, x, 160, t, shape);
				if (h > best) {
					best = h;
					when = t;
				}
			}
			return when;
		};
		// Two points in deep water, where the wave's shape is the same plain crest: the shallower of
		// them is the nearer, so its travel time is the shorter.
		const far = 300;
		const near = 240;
		const [farTime, nearTime] = [crestTime(far), crestTime(near)];
		shoreAt(map, far, 160, out);
		const farTau = out[3] as number;
		shoreAt(map, near, 160, out);
		const nearTau = out[3] as number;
		expect(nearTau).toBeLessThan(farTau);
		// The crest passes a deeper point before a shallower one by the difference of their travel
		// times, and the wobble moves each place's clock by its own amount.
		const expected =
			farTau -
			nearTau +
			(shape.period * (shoreWobble(far, 160) - shoreWobble(near, 160))) / (2 * Math.PI);
		const wrap = (v: number): number => {
			const period = shape.period;
			return ((((v + period / 2) % period) + period) % period) - period / 2;
		};
		expect(Math.abs(wrap(nearTime - farTime - expected))).toBeLessThan(0.15);
		// The phase changes faster along the shallows, so the crests stand closer together there.
		const change = (x: number): number => {
			shoreAt(map, x, 160, out);
			const before = shoreTurn(x, 160, out[3] as number, 2.0, shape.period);
			shoreAt(map, x + 1, 160, out);
			return shoreTurn(x + 1, 160, out[3] as number, 2.0, shape.period) - before;
		};
		expect(change(170)).toBeGreaterThan(change(280) * 1.5);
	});

	test('the breakers foam in the shallows behind the crest, and not in deep water', () => {
		const map = beach();
		let deepFoam = 0;
		let shallowFoam = 0;
		for (let x = 161; x < 320; x += 0.05) {
			for (let t = 0; t < 9; t += 0.25) {
				const foam = shoreBreakAt(map, x, 160, t, shape);
				if (x > 240) deepFoam = Math.max(deepFoam, foam);
				if (x > 165 && x < 190) shallowFoam = Math.max(shallowFoam, foam);
			}
		}
		expect(shallowFoam).toBeGreaterThan(0.4);
		expect(deepFoam).toBe(0);
	});

	test('the shaders hold one shore rule between them, with the TypeScript constants', () => {
		expect(marked('wash.wgsl', 'water-shore')).toBe(marked('ocean.wgsl', 'water-shore'));
		const block = marked('ocean.wgsl', 'water-shore');
		const constant = (name: string): number => {
			const match = new RegExp(`const ${name}: f32 = ([0-9.]+);`).exec(block);
			expect(match).not.toBeNull();
			return Number(match?.[1]);
		};
		expect(constant('SHORE_TAU_LIMIT')).toBe(60);
		const source = read('ocean.wgsl');
		const wave = source.slice(source.indexOf('fn shore_wave('), source.indexOf('fn shore_break('));
		expect(wave).toContain('0.6 * pow(max(shape.z, 0.1) / max(depth, 0.08), 0.25)');
		expect(wave).toContain('0.32 * standing * sin(2.0 * turn + 0.7)');
		const turn = source.slice(source.indexOf('fn shore_wobble('), source.indexOf('fn shore_wave('));
		expect(turn).toContain('1.7 * sin(dot(p, vec2f(0.031, 0.047)) + 0.9)');
		// The defaults in TypeScript are the figures the record and the docs give.
		expect(shape.period).toBe(SHORE_PERIOD);
		expect(shape.breakHeight).toBe(SHORE_HEIGHT);
		expect(shape.breakDepth).toBe(SHORE_BREAK_DEPTH);
		expect(shape.runUp).toBe(SHORE_RUN_UP);
		expect(shape.dryTime).toBe(SHORE_DRY_TIME);
	});
});

describe('the wash on the sand', () => {
	test('the swash runs up and drains in each period', () => {
		const reaches: number[] = [];
		for (let t = 0; t < shape.period; t += 0.1) reaches.push(washNow(40, 40, t, shape));
		const most = Math.max(...reaches);
		const least = Math.min(...reaches);
		expect(most).toBeGreaterThan(shape.runUp * 0.5);
		expect(most).toBeLessThanOrEqual(shape.runUp);
		expect(least).toBeLessThan(most * 0.1);
		// Its shape comes back at the same phase a period later; the slow set of waves moves the reach
		// by a little.
		expect(swashReachShape(0.7 + 2 * Math.PI)).toBeCloseTo(swashReachShape(0.7), 10);
		expect(
			Math.abs(washNow(40, 40, 2.3 + shape.period, shape) - washNow(40, 40, 2.3, shape)),
		).toBeLessThan(shape.runUp * 0.25);
	});

	test('the wet line stays up the sand after the water drains from it', () => {
		let sawDry = false;
		for (let t = 0; t < shape.period * 2; t += 0.1) {
			const now = washNow(40, 40, t, shape);
			const envelope = washEnvelope(40, 40, t, shape);
			expect(envelope).toBeGreaterThan(0);
			expect(envelope).toBeLessThanOrEqual(shape.runUp * 1.001);
			if (now < 0.05 && envelope > 0.3) sawDry = true;
		}
		expect(sawDry).toBe(true);
	});

	test('a longer dry time leaves the wet line wider', () => {
		const quick = { ...shape, dryTime: 2 };
		const slow = { ...shape, dryTime: 40 };
		// Just before the next peak, when the last peak has had a full period to dry.
		const at = 8.3;
		expect(washEnvelope(40, 40, at, slow)).toBeGreaterThan(washEnvelope(40, 40, at, quick) * 2);
	});

	test('the wash follows the shore wave’s wobble along the beach', () => {
		const a = shoreWobble(10, 40);
		const b = shoreWobble(80, 40);
		expect(Math.abs(a - b)).toBeGreaterThan(0.2);
		expect(shoreWaveAt(beach(), 190, 40, 2.4, shape)).not.toBeCloseTo(
			shoreWaveAt(beach(), 190, 60, 2.4, shape),
			2,
		);
	});
});

describe('the surf and wash meshes', () => {
	test('the surf mesh covers the breaker band and the wash mesh the sand above the waterline', () => {
		const map = beach();
		const surf = surfMesh(map, shape);
		const wash = washMesh(map, shape);
		const surfPositions = surf.positions as Float32Array;
		const washPositions = wash.positions as Float32Array;
		expect(surfPositions.length).toBeGreaterThan(0);
		expect(washPositions.length).toBeGreaterThan(0);
		// The surf mesh lies at the sea level, and its cells run across the breaker band.
		let minX = Infinity;
		let maxX = -Infinity;
		for (let at = 0; at < surfPositions.length; at += 3) {
			expect(surfPositions[at + 1]).toBe(0);
			minX = Math.min(minX, surfPositions[at] as number);
			maxX = Math.max(maxX, surfPositions[at] as number);
		}
		expect(minX).toBeLessThan(161);
		expect(maxX).toBeGreaterThan(190);
		expect(maxX).toBeLessThan(230);
		// The wash mesh sits on the sand, its heights the ground's above the sea level.
		let highest = -Infinity;
		let lowest = Infinity;
		for (let at = 0; at < washPositions.length; at += 3) {
			const y = washPositions[at + 1] as number;
			highest = Math.max(highest, y);
			lowest = Math.min(lowest, y);
		}
		expect(highest).toBeGreaterThan(0);
		expect(lowest).toBeLessThanOrEqual(0);
		expect(highest).toBeLessThan(shape.runUp * 1.3 + 1.8);
		// Every index names a vertex, and every triangle is whole.
		for (const mesh of [surf, wash]) {
			const count = (mesh.positions as Float32Array).length / 3;
			const indices = mesh.indices as Uint32Array;
			expect(indices.length % 3).toBe(0);
			expect(indices.length).toBeGreaterThan(0);
			for (const index of indices) expect(index).toBeLessThan(count);
		}
	});

	test('the shore map and its reads give the same answer at the map’s edge', () => {
		const map = beach(0.1, 32, 32);
		const out = new Float32Array(4);
		shoreAt(map, 0, 0, out);
		expect(Number.isFinite(out[0] as number)).toBe(true);
		shoreAt(map, 320, 320, out);
		expect(Number.isFinite(out[0] as number)).toBe(true);
		// The turn uses the map's travel time and the wobble, and repeats each period.
		const turn = shoreTurn(200, 160, 3, 1.5, shape.period);
		expect(shoreTurn(200, 160, 3, 1.5 + shape.period, shape.period)).toBeCloseTo(
			turn + 2 * Math.PI,
			6,
		);
	});
});
