// The layered clouds' towers, their stored light and their march, by the shaders' own functions, run on
// the CPU. The march steps as far as the shader says that no cloud stands, so those ways may never be
// too long, and the light must come back from the place in the store that it was drawn for.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWgsl, type Value } from '../../examples/lib/run-wgsl';
import { REPO_ROOT } from './server';

/** A shader's text without its directives, so it holds the functions of every variant. */
const wgsl = (file: string) =>
	readFileSync(join(REPO_ROOT, 'crates/null3d-shaders/wgsl', file), 'utf8').replace(/^#.*\n/gm, '');
const STORE = wgsl('lib/cloud_store.wgsl');
const WGSL = STORE + wgsl('sky_volume_layers.wgsl');
const BUBBLES = STORE + wgsl('cloud_bubbles.wgsl');

/** The way that the shader gives where a ray meets no cloud. */
const NEVER = 1e9;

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

const length = (v: Value) =>
	Array.isArray(v) ? Math.hypot(...(v as Numbers)) : Math.abs(v as number);
const HASHES = {
	exp: Math.exp,
	pcg3d,
	to_unit: (hash: number) => hash / 2 ** 32,
	length,
	smoothstep,
};

/** The distance from `p` to the bubbles of a tower of `kind`, at four moments of their beat. */
const bubblesAt = (() => {
	const run = runWgsl(BUBBLES, {}, HASHES);
	return (p: Numbers, kind: number) => run('bubbles_at', p, kind) as Numbers;
})();

test('the bubbles of a tower never say that they are farther off than they are', () => {
	const next = numbers();
	let [inside, outside] = [0, 0];
	for (let n = 0; n < 1200; n++) {
		const kind = n % 4;
		const p = [next() * 2.4 - 1.2, 0.15 - next() * 2.75, next() * 2.4 - 1.2];
		const way = [next() - 0.5, next() - 0.5, next() - 0.5];
		const far = (next() * 0.4) / Math.hypot(...way);
		const q = p.map((c, k) => c + way[k]! * far);
		const [a, b] = [bubblesAt(p, kind), bubblesAt(q, kind)];
		const apart = Math.hypot(...q.map((c, k) => c - p[k]!));
		for (const [k, here] of a.entries()) {
			if (here < 0) inside++;
			else outside++;
			// A place that a step of the length `here` reaches lies in no bubble. The rounded creases
			// and the shapes that stand in for far balls may be off by a few hundredths of a radius.
			if (here > apart) expect(b[k]!).toBeGreaterThan(-0.06);
		}
	}
	expect(inside).toBeGreaterThan(500);
	expect(outside).toBeGreaterThan(500);
});

test('a tower stands inside the space that its slices hold', () => {
	for (let kind = 0; kind < 4; kind++) {
		for (let k = 0; k < 60; k++) {
			const turn = (k / 60) * 2 * Math.PI;
			const [x, z] = [Math.cos(turn) * 1.2, Math.sin(turn) * 1.2];
			// The head and the upper half of the sides, which stand over the layer's body.
			expect(Math.min(...bubblesAt([x * 0.4, 0.15, z * 0.4], kind))).toBeGreaterThan(0);
			expect(Math.min(...bubblesAt([x, -0.6, z], kind))).toBeGreaterThan(0);
		}
	}
});

/** The shader's functions for one layer, whose towers stand on a clock of `age` lives. */
function layer(heights: Numbers, towers: number, anvil: number, age: number, stand: Stand = {}) {
	const values = {
		air: { ground: [0, 0, 0, GROUND] },
		layered: [1, 1, 0, 7],
		layered_motion: [0, 1, 1, 0.5],
		sun: [0, 1, 0, 1],
		moon: [0, -1, 0, 0],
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
		{ values, cloud_store: 0, clamped: 0, PI: Math.PI },
		{
			...HASHES,
			sinh: (v: Numbers) => v.map(Math.sinh),
			asinh: (v: Numbers) => v.map(Math.asinh),
			Tower: (...of: Value[]) => {
				const [hash, more, birth, center, radius, tall, life] = of;
				return { hash, more, birth, center, radius, tall, life };
			},
			...stand,
		},
	);
}
type Stand = Parameters<typeof runWgsl>[2];

test.each([
	['heaped clouds', [1, 1.5, 2.6, 0.45], 0.5, 0],
	['a tower in every cell', [1, 1.5, 2.6, 0.45], 1, 0],
	['storm towers with anvils', [0.8, 2, 9, 0.3], 0.7, 1],
] as const)('a step of the march enters no tower: %s', (_, heights, towers, anvil) => {
	const next = numbers();
	const [base, , top] = heights;
	let [steps, met] = [0, 0];
	// The bubbles read as a round column with a round head. The bubbles' own test holds the rest.
	const bubble_way = (p: Numbers) =>
		p[1]! > -0.9 ? Math.hypot(p[0]!, p[1]! + 0.9, p[2]!) - 0.9 : Math.hypot(p[0]!, p[2]!) - 0.9;
	for (let ray = 0; ray < 700; ray++) {
		const run = layer([...heights], towers, anvil, next() * 6, { bubble_way });
		const [turn, slope] = [next() * 2 * Math.PI, next() * 1.8 - 0.9];
		const flat = Math.sqrt(1 - slope * slope);
		const d = [flat * Math.cos(turn), slope, flat * Math.sin(turn)];
		const start = [next() * 60 - 30, next() * 60 - 30];
		const h = base + next() * (top - base);
		const at = (t: number) =>
			run('tower_way', 0, [start[0]! + d[0]! * t, start[1]! + d[2]! * t], h + slope * t) as number;
		const way = at(0);
		if (way <= 0) met++;
		if (way <= 0) continue;
		// The way out of the cell, as `step_way` counts it: up to the strip that the next tower leaves free.
		const out = Math.min(
			...[0, 2].map((k) => {
				const place = start[k / 2]! * 0.2 + [0.3, 0.8][k / 2]!;
				const inside = place - Math.floor(place);
				return ((d[k]! > 0 ? 1 - inside : inside) + 0.036) / Math.max(Math.abs(d[k]! * 0.2), 1e-9);
			}),
		);
		const step = Math.min(run('clear_way', 0, way) as number, out);
		steps++;
		for (let k = 1; k <= 24; k++) {
			const t = (step * k) / 24;
			if (h + slope * t > top || h + slope * t < base) break;
			if (at(t) < 0) throw new Error(`a tower ${t} km along a step of ${step} km`);
		}
	}
	expect(steps).toBeGreaterThan(200);
	expect(met).toBeGreaterThan(20);
});

test('each height finds the slice of the stored light that was drawn for it', () => {
	const run = layer([1, 1.5, 2.6, 0.45], 0.5, 0, 0);
	let before = 0;
	for (let slice = 1; slice < 32; slice++) {
		const height = run('slice_height', slice / 32) as number;
		expect(height).toBeGreaterThan(Math.max(before, 1));
		expect(height).toBeLessThan(2.6);
		expect(run('light_slice', height) as number).toBeCloseTo(slice / 32, 2);
		before = height;
	}
});

test('the stored light comes back from the texel that was drawn for its place', () => {
	const places: Numbers[] = [];
	const reads: Numbers[] = [];
	const run = layer([1, 1.5, 2.6, 0.45], 0.5, 0, 0, {
		stronger_light: () => [0, 1, 0],
		depth_toward: (p: Numbers) => {
			places.push(p);
			return 1;
		},
		textureSampleLevel: (_store: Value, _sampler: Value, uv: Numbers) => {
			reads.push([uv[0]! * 1024, uv[1]! * 992]);
			return [0, 0, 0, 0];
		},
	});
	for (const [x, y] of [
		[300.5, 900.5],
		[64.5, 700.5],
		[1000.5, 610.5],
		[511.5, 607.5],
	] as const) {
		places.length = 0;
		run('fs_light', [x, y]);
		const [across, up, deep] = places[0]!;
		const height = Math.hypot(across!, up!, deep!) - GROUND;
		reads.length = 0;
		run('stored_light', [across!, deep!], height);
		// The slice of the texel is one of the two that the read takes, at the texel's own place.
		const near = reads.filter((read) => Math.hypot(read[0]! - x, read[1]! - y) < 0.05);
		expect(near).toHaveLength(1);
	}
});

/** What the march reads at a distance along its ray. */
interface Field extends Record<string, number> {
	density: number;
	ramp: number;
	light: number;
	body: number;
	tower: number;
}

/** The least way to a body where the noise stands `excess` over the threshold, as the shader counts it. */
const toBody = (excess: number, texels: number) => Math.max((0.06 - excess) / (texels * 0.35), 0);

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
	return (steps = 32) => {
		const values = {
			air: { ground: [0, 0, 0, GROUND] },
			layered: [1, 1 + others.length, 0, 7],
			cloud_place: [0, 0, 0.5, 0],
			sun: [0, 1, 0],
			moon: [0, -1, 0],
			cloud_layers: [{ heights: [...heights, 0.5], shape }, ...others],
		};
		const [reads, shades]: [number[], number[]] = [[], []];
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
			FieldSample: (density: Value, ramp: Value, light: Value, body: Value, tower: Value) => ({
				density,
				ramp,
				light,
				body,
				tower,
			}),
			field_along: (_: Value, t: number) => {
				reads.push(t);
				return field(t);
			},
			// The light that a cloud sends on grows with the distance, so it tells where the march read it.
			cloud_light: (_ray: Value, _lights: Value, t: number) => {
				shades.push(t);
				return [1 + t, 1 + t, 1 + t];
			},
		});
		const drawn = run('march_layers', [Math.sqrt(1 - slope * slope), slope, 0], steps, 0.001, 0);
		return { drawn: [...(drawn as Numbers), globals.seen], reads, shades };
	};
}

test('the march crosses the clear air alone in one step, and draws the same clouds', () => {
	/** The clouds along the ray, in kilometres, each with soft ends. */
	const clouds = [
		[8, 10],
		[14, 14.6],
		[18, 21],
	] as const;
	const inside = (t: number) => clouds.some(([from, to]) => t > from && t < to);
	/** The field, whose clear air says how far off the next cloud stands, or no more than the noise can. */
	const field = (told: boolean) => (t: number) => {
		const ramps = clouds.map(([from, to]) => Math.min(t - from, to - t) / 0.2);
		const ramp = Math.min(1, Math.max(0, ...ramps));
		const next = Math.min(...clouds.map(([from]) => (from >= t ? from - t : NEVER)));
		const tower = inside(t) ? 0 : next;
		const near = { body: toBody(ramp > 0 ? 0.2 * ramp - 0.05 : -0.3, 3.2), tower: NEVER };
		return {
			density: ramp * 0.4,
			ramp,
			light: ramp * 0.4,
			...(told ? { body: NEVER, tower } : near),
		};
	};
	const slope = Math.sqrt(1 - 0.95 ** 2);
	const march = (told: boolean) => marcher(field(told), slope, [1, 2, 9], [0.4, 3.2, 0.2, 0])();
	const every = march(false);
	const skipping = march(true);
	expect(every.drawn[3]).toBeGreaterThan(0.5);
	// Each march halves its own last step to find a cloud's surface, so the two place it a few metres
	// apart, not at the same number.
	for (const [k, seen] of skipping.drawn.entries()) {
		expect(Math.abs(seen / every.drawn[k]! - 1)).toBeLessThan(0.002);
	}
	// Both march alike in the clouds, so the clear air alone tells what the long steps save.
	const outside = (reads: number[]) => reads.filter((t) => !inside(t)).length;
	expect(outside(skipping.reads)).toBeLessThan(0.6 * outside(every.reads));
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
		return {
			density: ramp * 0.1,
			ramp,
			light: ramp * 0.1,
			body: toBody(excess, texels),
			tower: NEVER,
		};
	};
	for (const steps of [96, 144]) {
		const { shades } = marcher(field, 0.05, [1, 3.5, 3.5], [0.1, texels, 0.7, 0])(steps);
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
			return { density: solid, ramp, light: solid, body: toBody(excess(t), 3.6), tower: NEVER };
		};
		const { drawn } = marcher(field, 0.05, [0, 3, 3], [OWN, 3.6, 0.2, 0])(64);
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
		return {
			density,
			ramp: inside ? 1 : 0,
			light: density,
			body: inside ? 0 : toBody(-0.25, 3.6),
			tower: NEVER,
		};
	};
	const { drawn, shades } = marcher(field, 0.05, [0, 3, 3], [OWN, 3.6, 0.2, 0])(64);
	const [light, , , alpha, seen] = drawn as [number, number, number, number, number];
	expect(alpha).toBeCloseTo(1 - Math.exp(-2 * 0.88), 1);
	// Each part of the light tells the distance of its read, so the mean must stand in the cloud.
	expect(light / alpha - 1).toBeGreaterThan(seen);
	expect(light / alpha - 1).toBeLessThan(seen + 0.1);
	// The small cloud behind reads its own shade, however little light it adds.
	expect(shades.filter((t) => t > 2.9)).toHaveLength(1);
	// A deep cloud is darker inside, so it reads its shade at several depths. Slabs wait until they
	// hold 0.3 of the pixel's light before they share one read, which leaves three reads in it.
	expect(shades.filter((t) => t < 2).length).toBeGreaterThan(2);
	expect(shades.every((t) => (t > 1 && t < 1.81) || (t > 3 && t < 3.09))).toBe(true);
});

test('a thin cloud at the end of the march still sends its light', () => {
	// The ray leaves the layer some 3.3 km away, inside a cloud too thin to fill a share of the light.
	const field = (t: number) => {
		const inside = t > 3;
		const density = inside ? 0.05 : 0;
		return {
			density,
			ramp: inside ? 1 : 0,
			light: density,
			body: inside ? 0 : toBody(-0.25, 3.6),
			tower: NEVER,
		};
	};
	const { drawn } = marcher(field, 0.9, [0, 3, 3], [OWN, 3.6, 0.2, 0])(64);
	const [light, , , alpha] = drawn as [number, number, number, number];
	expect(alpha).toBeGreaterThan(0.01);
	expect(alpha).toBeLessThan(0.05);
	expect(light / alpha - 1).toBeGreaterThan(3);
	expect(light / alpha - 1).toBeLessThan(3.4);
});

test('a cloud that ends the march hides all of the light behind it', () => {
	// The march stops with a little light left, which a bright cloud far behind must not add to.
	const drawnOf = (density: number) => {
		const field = (t: number) => {
			const inside = t > 1 && t < 3;
			return {
				density: inside ? density : 0,
				ramp: inside ? 1 : 0,
				light: inside ? density : 0,
				body: inside ? 0 : toBody(-0.25, 3.6),
				tower: NEVER,
			};
		};
		return marcher(field, 0.9, [0, 3, 3], [OWN, 3.6, 0.2, 0])(64).drawn as Numbers;
	};
	expect(drawnOf(10)[3]).toBe(1);
	expect(drawnOf(0.05)[3]).toBeLessThan(0.5);
});

test('a dense layer at another height does not shorten the steps through a thin one', () => {
	// A sheet of fog on the ground, whose body is a hundredth as dense as the clouds over it.
	const own = 0.5;
	const field = (t: number) => {
		const inside = t > 1 && t < 6;
		const density = inside ? own : 0;
		return {
			density,
			ramp: inside ? 1 : 0,
			light: density,
			body: inside ? 0 : toBody(-0.25, 3.6),
			tower: NEVER,
		};
	};
	const sheet = { heights: [9, 9, 9, 0.5], shape: [48, 1, 0.1, 0] };
	const heap = { heights: [2, 3, 3, 0.5], shape: [48, 3.6, 0.2, 0] };
	const inside = (others: { heights: Numbers; shape: Numbers }[]) => {
		const march = marcher(field, 0.05, [0, 0.5, 0.5], [own / 5, 1.3, 0.1, 0], others);
		const { drawn, reads } = march(24);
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
