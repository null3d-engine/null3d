// The air between the towers of a cloud layer, by the shader's own functions, run on the CPU. The
// march reads nothing along a way that the shader calls clear, so no cloud may stand there: neither
// the body, nor a tower with its crowns and its anvil, in any cell and at any age.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWgsl, type Value } from '../../examples/lib/run-wgsl';
import { REPO_ROOT } from './server';

const TEXT = readFileSync(
	join(REPO_ROOT, 'crates/null3d-shaders/wgsl/sky_volume_layers.wgsl'),
	'utf8',
);
const WGSL = TEXT.replace(/^#.*\n/gm, '')
	// The towers without their own short way out, so that the tests hold the reach that both use.
	.replace('if off >= TOWER_REACH {', 'if false {');

/** The planet's radius in the shader's kilometres. */
const GROUND = 6360;

type Numbers = number[];
const smoothstep = (a: number, b: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};
/** The random numbers of `null3d::noise::pcg3d`. */
function pcg3d(v: Numbers): Numbers {
	const p = v.map((c) => (Math.imul(c, 1664525) + 1013904223) >>> 0) as [number, number, number];
	const mix = () => {
		p[0] = (p[0] + Math.imul(p[1], p[2])) >>> 0;
		p[1] = (p[1] + Math.imul(p[2], p[0])) >>> 0;
		p[2] = (p[2] + Math.imul(p[0], p[1])) >>> 0;
	};
	mix();
	for (const c of [0, 1, 2] as const) p[c] = (p[c] ^ (p[c] >>> 16)) >>> 0;
	mix();
	return p;
}

/** Evenly spread numbers from 0 to 1, the same in every run. */
function numbers() {
	let n = 0;
	return () => pcg3d([n++, 17, 5])[0]! / 2 ** 32;
}

/** The shader's functions for one layer, whose towers stand on a clock of `age` lives. */
function layer(heights: Numbers, towers: number, anvil: number, age: number) {
	const values = {
		air: { ground: [0, 0, 0, GROUND] },
		layered: [1, 1, 0, 7],
		layered_motion: [0, 1, 1, 0.5],
		cloud_layers: [
			{
				heights,
				shape: [12, 3.2, 0.2, towers],
				cells: [11, 4094, 0.3, 0.8],
				profile: [0.05, 0.2, 0.45, anvil],
				weather: [0, 0, 0, age],
			},
		],
	};
	return runWgsl(
		WGSL,
		{ values },
		{
			pcg3d,
			to_unit: (hash: number) => hash / 2 ** 32,
			smoothstep,
			mix: (a: number, b: number, t: number) => a + (b - a) * t,
			fract: (v: number) => v - Math.floor(v),
			length: (v: Numbers) => Math.hypot(...v),
			sign: (v: Numbers) => v.map(Math.sign),
			Tower: (...of: Value[]) => {
				const [hash, more, birth, center, radius, tall, life] = of;
				return { hash, more, birth, center, radius, tall, life };
			},
		},
	);
}

test.each([
	['heaped clouds', [1, 1.5, 2.6, 0.45], 0.5, 0, 0.3],
	['a tower in every cell', [1, 1.5, 2.6, 0.45], 1, 0, 0.3],
	['storm towers with anvils', [0.8, 2, 9, 0.3], 0.7, 1, 0.12],
	['a deck without towers', [1.5, 2, 2, 0.8], 0, 0, 0.4],
] as const)('no cloud stands in the clear ways between %s', (_, heights, towers, anvil, share) => {
	const next = numbers();
	const [base, body, top] = heights;
	let [clear, passed, met] = [0, 0, 0];
	for (let ray = 0; ray < 500; ray++) {
		const run = layer([...heights], towers, anvil, next() * 6);
		const [turn, slope] = [next() * 2 * Math.PI, next() * 1.8 - 0.9];
		const across = Math.sqrt(1 - slope * slope);
		const d = [across * Math.cos(turn), slope, across * Math.sin(turn)];
		const start = [next() * 60 - 30, next() * 60 - 30];
		const from = GROUND + next() * (top + 1);
		// The height at `t` kilometres along the ray, whose places count from the ground under its start.
		const height = (t: number) => Math.hypot(from + slope * t, across * t) - GROUND;
		const way = run('clear_way', 0, start, height(0), d, from, slope) as number;
		expect(way).toBeGreaterThanOrEqual(0);
		// Past the shell the march has ended.
		const reach = Math.min(way, 30);
		passed += 30;
		clear += reach;
		for (let k = 0; k < 60; k++) {
			const t = (reach * k) / 60;
			const h = height(t);
			if (h < base || h > top || reach === 0) continue;
			const at = [start[0]! + d[0]! * t, start[1]! + d[2]! * t];
			const tower = run('tower_at', 0, at, h) as Numbers;
			met++;
			if (h <= body + tower[0]!) throw new Error(`a cloud at ${t} of ${way} km, ${h} km up`);
		}
	}
	// The ways are long enough to be of use.
	expect(clear / passed).toBeGreaterThan(share);
	if (towers > 0) expect(met).toBeGreaterThan(1000);
});

test('the shader still takes the short way out of a tower that the tests go round', () => {
	expect(TEXT).toContain('if off >= TOWER_REACH {');
	expect(WGSL).not.toContain('if off >= TOWER_REACH {');
});

test('the march crosses the clear air alone in one step, and draws the same clouds', () => {
	/** The clouds along the ray, in kilometres, each with soft ends. */
	const clouds = [
		[8, 10],
		[14, 14.6],
		[18, 21],
	] as const;
	const field = (t: number) => {
		const ramps = clouds.map(([from, to]) => Math.min(t - from, to - t) / 0.2);
		const ramp = Math.min(1, Math.max(0, ...ramps));
		// Off the clouds, the noise tells only that a tower may stand close by.
		const excess = ramp > 0 ? 0.2 * ramp - 0.05 : -0.3;
		return { density: ramp * 0.4, up: 0.5, ramp, light: ramp * 0.4, excess };
	};
	// The runner knows no pointers: a struct passes by reference as it is.
	const text = WGSL.replaceAll('&sum', 'sum').replace(/^( +)\*distance = /gm, '$1seen = ');
	const march = (clearUntil: (t: number) => number) => {
		const values = {
			air: { ground: [0, 0, 0, GROUND] },
			layered: [1, 1, 0, 7],
			cloud_place: [0, 0, 0.5, 0],
			sun: [0, 1, 0],
			moon: [0, -1, 0],
			cloud_layers: [{ heights: [1, 2, 9, 0.5], shape: [0.4, 3.2, 0.2, 0.5] }],
		};
		const [reads, asked]: [number[], number[]] = [[], []];
		// No light stands near the ray, so the march ends at its usual opacity.
		const globals = { values, seen: 0, CLOUD_GLOW_NEAR: 2, SOLID_GLOW_ENDS: 0.001 };
		const run = runWgsl(text, globals, {
			exp: Math.exp,
			pow: Math.pow,
			smoothstep,
			mix: (from: number, to: number, share: number) => from + (to - from) * share,
			length: (v: Numbers) => Math.hypot(...v),
			dot: (v: Numbers, w: Numbers) => v.reduce((sum, c, i) => sum + c * w[i]!, 0),
			cloud_phase: () => 1,
			cloud_sky_light: () => [1, 1, 1],
			sky_view: () => [1, 1, 1],
			CloudRay: (d: Value, camera: Value, pixel: Value) => ({ d, camera, pixel }),
			CloudLights: () => ({}),
			CloudSum: (scattered: Value, weighted: Value, transmittance: Value) => ({
				scattered,
				weighted,
				transmittance,
			}),
			FieldSample: (density: Value, up: Value, ramp: Value, light: Value, excess: Value) => ({
				density,
				up,
				ramp,
				light,
				excess,
			}),
			field_along: (_: Value, t: number) => {
				reads.push(t);
				return field(t);
			},
			clear_until: (_: Value, t: number) => {
				asked.push(t);
				return clearUntil(t);
			},
			cloud_slab: (
				_ray: Value,
				_lights: Value,
				t0: number,
				t1: number,
				a: ReturnType<typeof field>,
				b: ReturnType<typeof field>,
				sum: { scattered: Numbers; weighted: number; transmittance: number },
			) => {
				const passed = Math.exp(-0.5 * (a.density + b.density) * Math.max(0, t1 - t0));
				const share = sum.transmittance * (1 - passed);
				sum.scattered = sum.scattered.map((light) => light + share * (1 + t0));
				sum.weighted += t0 * share;
				sum.transmittance *= passed;
			},
		});
		const drawn = run('march_layers', [0.95, Math.sqrt(1 - 0.95 ** 2), 0], 32, 0.001, 0);
		return { drawn: [...(drawn as Numbers), globals.seen], reads, asked };
	};

	const inside = (t: number) => clouds.some(([from, to]) => t > from && t < to);
	const every = march((t) => t);
	const skipping = march((t) =>
		inside(t) ? t : Math.min(...clouds.map(([from]) => (from >= t ? from : 1e9))),
	);
	expect(every.drawn[3]).toBeGreaterThan(0.5);
	// Each march halves its own last step to find a cloud's surface, so the two place it a few metres
	// apart, not at the same number.
	for (const [k, seen] of skipping.drawn.entries()) {
		expect(Math.abs(seen / every.drawn[k]! - 1)).toBeLessThan(0.002);
	}
	expect(skipping.reads.length).toBeLessThan(0.4 * every.reads.length);
	// A place in a cloud has no clear way, so the march asks from the clear air alone.
	for (const { asked } of [every, skipping]) {
		expect(asked.length).toBeGreaterThan(0);
		expect(asked.filter(inside)).toEqual([]);
	}
});
