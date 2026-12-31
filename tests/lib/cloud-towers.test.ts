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

/** What the march reads at a distance along its ray. */
interface Field extends Record<string, number> {
	density: number;
	up: number;
	ramp: number;
	light: number;
	excess: number;
}

/**
 * Marches the ray of the slope `slope` through one layer, whose clouds `field` gives by the distance.
 * `shape` is the layer's own, and `heights` its floor, the top of its body and its top. `others` are
 * further layers of the sky, which `field` does not show.
 */
function marcher(
	field: (t: number) => Field,
	slope: number,
	heights: Numbers,
	shape: Numbers,
	others: { heights: Numbers; shape: Numbers }[] = [],
) {
	// The runner knows no pointers, so the march and its slabs share one global sum.
	const text = WGSL.replace(/,\s+sum: ptr<function, CloudSum>/g, '')
		.replaceAll('(*sum)', 'sum')
		.replace(/, &?sum\);/g, ');')
		.replace('var sum = CloudSum(', 'sum = CloudSum(')
		.replace(/^( +)\*distance = /gm, '$1seen = ');
	return (clearUntil: (t: number) => number, steps = 32) => {
		const values = {
			air: { ground: [0, 0, 0, GROUND] },
			layered: [1, 1 + others.length, 0, 7],
			cloud_place: [0, 0, 0.5, 0],
			sun: [0, 1, 0],
			moon: [0, -1, 0],
			cloud_layers: [{ heights: [...heights, 0.5], shape }, ...others],
		};
		const [reads, asked, shades]: [number[], number[], number[]] = [[], [], []];
		// No light stands near the ray, so the march ends at its usual opacity.
		const globals = { values, sum: 0, seen: 0, CLOUD_GLOW_NEAR: 2, SOLID_GLOW_ENDS: 0.001 };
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
			CloudSum: (...of: Value[]) => {
				const [scattered, weighted, transmittance, waiting, waiting_at] = of;
				return { scattered, weighted, transmittance, waiting, waiting_at };
			},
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
			// The light that a cloud sends on grows with the distance, so it tells where the march read it.
			cloud_light: (_ray: Value, _lights: Value, t: number) => {
				shades.push(t);
				return [1 + t, 1 + t, 1 + t];
			},
		});
		const drawn = run('march_layers', [Math.sqrt(1 - slope * slope), slope, 0], steps, 0.001, 0);
		return { drawn: [...(drawn as Numbers), globals.seen], reads, asked, shades };
	};
}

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
	const march = marcher(field, Math.sqrt(1 - 0.95 ** 2), [1, 2, 9], [0.4, 3.2, 0.2, 0.5]);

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
	// Both march alike in the clouds, so the clear air alone tells what the long steps save.
	const outside = (reads: number[]) => reads.filter((t) => !inside(t)).length;
	expect(outside(skipping.reads)).toBeLessThan(0.4 * outside(every.reads));
	// A place in a cloud has no clear way, so the march asks from the clear air alone.
	for (const { asked } of [every, skipping]) {
		expect(asked.length).toBeGreaterThan(0);
		expect(asked.filter(inside)).toEqual([]);
	}
});

test('the march passes over no small cloud far away', () => {
	// The noise of a layer with clouds 700 m wide, in texels over a kilometre.
	const texels = 8 / 0.7;
	// One thin cloud in each stretch of the ray, at another place in each. The noise falls off on both
	// sides of it as steeply as the march counts on, so the cloud is 130 m wide.
	const [first, stretch, count] = [20, 0.83, 24];
	const middle = (k: number) => first + stretch * (k + 0.2 + 0.6 * ((k * 0.618) % 1));
	const field = (t: number) => {
		const k = Math.min(count - 1, Math.max(0, Math.floor((t - first) / stretch)));
		const excess = Math.max(-0.25, 0.32 - 0.35 * texels * Math.abs(t - middle(k)));
		const ramp = smoothstep(0, 0.12, excess);
		return { density: ramp * 0.1, up: 0.5, ramp, light: ramp * 0.1, excess };
	};
	for (const steps of [96, 144]) {
		const { shades } = marcher(field, 0.05, [1, 3.5, 3.5], [0.1, texels, 0.7, 0])((t) => t, steps);
		const missed = Array.from({ length: count }, (_, k) => middle(k)).filter(
			(at) => !shades.some((t) => Math.abs(t - at) < 0.1),
		);
		expect(missed).toEqual([]);
	}
});

/** A layer's own density, and the density of a full body in the view, as the shader counts it. */
const OWN = 12;
const SOLID = OWN * 5;

test('a thin lump shows as much of itself as its depth gives', () => {
	// A small lump stands on the soft side of a cloud, and its own sides are far steeper.
	const [steep, soft] = [10, 1.2];
	const middle = 1.5;
	const density = (excess: number) => smoothstep(0.1, 0.35, smoothstep(0, 0.3, excess)) * SOLID;
	const errors: number[] = [];
	for (let wide = 0.04; wide < 0.1; wide += 0.0005) {
		const excess = (t: number) => {
			const off = Math.abs(t - middle);
			return Math.max(-0.25, steep * (wide / 2 - off), Math.min(0.04, 0.16 - soft * off));
		};
		const field = (t: number) => {
			const [ramp, solid] = [smoothstep(0, 0.3, excess(t)), density(excess(t))];
			return { density: solid, up: 0.5, ramp, light: solid, excess: excess(t) };
		};
		const { drawn } = marcher(field, 0.05, [0, 3, 3], [OWN, 3.6, 0.2, 0])((t) => t, 64);
		let depth = 0;
		for (let t = middle - 0.05; t < middle + 0.05; t += 0.0001)
			depth += density(excess(t)) * 0.0001;
		errors.push(drawn[3]! - (1 - Math.exp(-depth)));
	}
	expect(errors).toHaveLength(120);
	expect(Math.max(...errors.map(Math.abs))).toBeLessThan(0.05);
	// Neighbour pixels meet a lump at depths that differ a little, and a jump there draws a cut line.
	const jumps = errors.slice(1).map((error, k) => Math.abs(error - errors[k]!));
	expect(Math.max(...jumps)).toBeLessThan(0.025);
});

test('the thin slabs of a cloud share a read of the shade, and lose none of its light', () => {
	const field = (t: number) => {
		const inside = (t > 1 && t < 1.8) || (t > 3 && t < 3.08);
		const density = inside ? 2 : 0;
		return { density, up: 0.5, ramp: inside ? 1 : 0, light: density, excess: inside ? 0.3 : -0.25 };
	};
	const { drawn, shades } = marcher(field, 0.05, [0, 3, 3], [OWN, 3.6, 0.2, 0])((t) => t, 64);
	const [light, , , alpha, seen] = drawn as [number, number, number, number, number];
	expect(alpha).toBeCloseTo(1 - Math.exp(-2 * 0.88), 1);
	// Each part of the light tells the distance of its read, so the mean must stand in the cloud.
	expect(light / alpha - 1).toBeGreaterThan(seen);
	expect(light / alpha - 1).toBeLessThan(seen + 0.1);
	// The small cloud behind reads its own shade, however little light it adds.
	expect(shades.filter((t) => t > 2.9)).toHaveLength(1);
	// A deep cloud is darker inside, so it reads its shade at several depths.
	expect(shades.filter((t) => t < 2).length).toBeGreaterThan(4);
	expect(shades.every((t) => (t > 1 && t < 1.81) || (t > 3 && t < 3.09))).toBe(true);
});

test('a thin cloud at the end of the march still sends its light', () => {
	// The ray leaves the layer some 3.3 km away, inside a cloud too thin to fill a share of the light.
	const field = (t: number) => {
		const inside = t > 3;
		const density = inside ? 0.05 : 0;
		return { density, up: 0.5, ramp: inside ? 1 : 0, light: density, excess: inside ? 0.3 : -0.25 };
	};
	const { drawn } = marcher(field, 0.9, [0, 3, 3], [OWN, 3.6, 0.2, 0])((t) => t, 64);
	const [light, , , alpha] = drawn as [number, number, number, number];
	expect(alpha).toBeGreaterThan(0.01);
	expect(alpha).toBeLessThan(0.05);
	expect(light / alpha - 1).toBeGreaterThan(3);
	expect(light / alpha - 1).toBeLessThan(3.4);
});

test('a dense layer at another height does not shorten the steps through a thin one', () => {
	// A sheet of fog on the ground, whose body is a hundredth as dense as the clouds over it.
	const own = 0.5;
	const field = (t: number) => {
		const inside = t > 1 && t < 6;
		const density = inside ? own : 0;
		return { density, up: 0.5, ramp: inside ? 1 : 0, light: density, excess: inside ? 0.3 : -0.25 };
	};
	const sheet = { heights: [9, 9, 9, 0.5], shape: [48, 1, 0.1, 0] };
	const heap = { heights: [2, 3, 3, 0.5], shape: [48, 3.6, 0.2, 0] };
	const inside = (others: { heights: Numbers; shape: Numbers }[]) => {
		const march = marcher(field, 0.05, [0, 0.5, 0.5], [own / 5, 1.3, 0.1, 0], others);
		const { drawn, reads } = march((t) => t, 24);
		expect(drawn[3]).toBeCloseTo(1 - Math.exp(-own * 5), 1);
		return reads.filter((t) => t > 1 && t < 6).length;
	};
	const alone = inside([]);
	for (const others of [[sheet], [heap], [sheet, heap]])
		expect(inside(others)).toBeLessThan(1.5 * alone);
});

/** The shader's functions for a sky of one sheet, or of one body where `body` is true, with their helpers. */
function plane(body: boolean, read: (d: Numbers, pixel: number) => Numbers) {
	const values = {
		air: { ground: [0, 0, 0, GROUND] },
		layered: [1, 1, 0, 0],
		sun: [0, 0.02, 0.9998, 1],
		moon: [0, -1, 0, 0],
		cloud_layers: [{ heights: [9, body ? 10 : 9, 9, 0.4] }],
	};
	const dot = (a: Numbers, b: Numbers) => a.reduce((sum, v, k) => sum + v * b[k]!, 0);
	return runWgsl(
		WGSL,
		{ values, CLOUD_GLOW_NEAR: 0.985, SOLID_GLOW_ENDS: 1e-7, PI: Math.PI },
		{
			ceil: Math.ceil,
			log: Math.log,
			dot,
			smoothstep,
			normalize: (v: Numbers) => v.map((c) => c / Math.hypot(...v)),
			cloud_plane: (...of: Value[]) => read(of[3] as Numbers, of[4] as number),
			cloud_glow_left: (opacity: number, solid: number) =>
				Math.max(1 - opacity, 1e-7) ** (1 / solid),
			cloud_glow_kept: () => 1,
			cloud_glow: () => 1,
			cloud_slant: () => 1,
			cloud_phase: () => 1,
			light_at: () => [1, 1, 1],
		},
	);
}

/** A unit direction `degrees` above the horizon, toward the sun of [`plane`]. */
const upward = (degrees: number): Numbers => {
	const at = (degrees * Math.PI) / 180;
	return [0, Math.sin(at), Math.cos(at)];
};

test('a pixel near the horizon shows the mean of the streaks of a sheet that it covers', () => {
	const pixel = 0.002;
	// Streaks half a pixel tall, which one read would find or miss.
	const seen: Numbers[] = [];
	const streaks = (d: Numbers) => {
		seen.push(d);
		const row = Math.floor(Math.asin(d[1]!) / (pixel / 2) + 0.25);
		return [100, row % 2 === 0 ? 0.8 : 0, 0.5, 0];
	};
	const run = plane(false, streaks);
	for (let k = 0; k < 20; k++) {
		const [far, share, thick] = run(
			'plane_of',
			0,
			0,
			GROUND,
			upward(3 + k * 0.03),
			pixel,
			0,
		) as Numbers;
		expect(share).toBeCloseTo(0.4, 5);
		expect(far).toBeCloseTo(100, 5);
		expect(thick).toBeCloseTo(0.5, 5);
	}
	expect(seen.length).toBe(80);
	// The reads stay inside the pixel, and share its footprint between them.
	seen.length = 0;
	run('plane_of', 0, 0, GROUND, upward(3), pixel, 0);
	const heights = seen.map((d) => Math.asin(d[1]!) - (3 * Math.PI) / 180);
	expect(Math.max(...heights.map(Math.abs))).toBeLessThan(pixel / 2);
});

test('a sheet overhead and a body take one read through the middle of the pixel', () => {
	const seen: [Numbers, number][] = [];
	const read = (d: Numbers, pixel: number) => {
		seen.push([d, pixel]);
		return [10, 0.6, 0.3, 0];
	};
	for (const [body, degrees] of [
		[false, 40],
		[true, 3],
	] as const) {
		seen.length = 0;
		const one = plane(body, read)('plane_of', 0, 0, GROUND, upward(degrees), 0.002, 0) as Numbers;
		expect(one.slice(0, 3).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([10, 0.6, 0.3]);
		expect(seen.length).toBe(1);
		expect(seen[0]![0].map((v, k) => Math.abs(v - upward(degrees)[k]!) < 1e-9)).toEqual([
			true,
			true,
			true,
		]);
		expect(seen[0]![1]).toBeCloseTo(0.002, 9);
	}
	// A sheet that hides nothing has no distance to divide by.
	expect(plane(false, () => [0, 0, 0, 0])('plane_of', 0, 0, GROUND, upward(3), 0.002, 0)).toEqual([
		0, 0, 0, 0,
	]);
});

test('a plane that hides all of the light behind it glows with a finite light', () => {
	const run = plane(false, () => [100, 1, 1, 0]);
	const clouds = Object.assign([0.4, 0.3, 0.2, 1], { a: 1, rgb: [0.4, 0.3, 0.2] });
	const lit = run('with_glow', clouds, upward(1.2), 0.002) as Numbers;
	expect(lit.every(Number.isFinite)).toBe(true);
	expect(lit[0]).toBeCloseTo(0.4, 5);
});
