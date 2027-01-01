// The water's waves and caustics live in two places: the surface shader, and the view from under
// the water, since each WGSL string compiles on its own. The surface also works the long waves out
// on the CPU, so a scene knows when the camera is under the water. These tests fail when one copy
// changes without the other.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PerspectiveCamera, SketchContext } from '@null3d/engine';
import { cameraOnBoat } from '../../../tests/pages/lib/camera-on-boat';
import { createUnderwater, type UnderwaterOptions } from './underwater';
import { CARRY_CYCLE, LONG_WAVES, type Water, waveHeight } from './water';

const read = (name: string) => readFileSync(join(import.meta.dirname, name), 'utf8');

/** The long waves, as the shaders write them. */
const WAVES = [
	'vec4f(1.0, 0.15, 2.3, 0.9)',
	'vec4f(0.8, -0.6, 3.7, 0.7)',
	'vec4f(0.6, 0.8, 5.9, 0.5)',
] as const;

/**
 * A WGSL function of plain arithmetic made runnable in JavaScript, so a test can check its sums:
 * `fract`, `abs`, `floor` and `vec4f` map to their JavaScript forms, and `cycle` stands for the
 * shader's carry cycle.
 */
function shaderFunction(
	source: string,
	name: string,
	cycle: number,
): (...args: number[]) => unknown {
	const start = source.indexOf(`fn ${name}(`);
	const end = source.indexOf('\n}', start);
	const text = source.slice(start, end + 2);
	const params =
		/\(([^)]*)\)/
			.exec(text)?.[1]
			?.split(',')
			.map((p) => p.split(':')[0]?.trim()) ?? [];
	const body = text
		.slice(text.indexOf('{') + 1, text.lastIndexOf('}'))
		.replace(/\blet\b/g, 'const')
		.replace(/\bvec4f\(/g, 'vec4f(');
	const make = new Function(
		'fract',
		'abs',
		'floor',
		'vec4f',
		'CARRY_CYCLE',
		`return function (${params.join(', ')}) {${body}};`,
	) as (...helpers: unknown[]) => (...args: number[]) => unknown;
	return make(
		(v: number) => v - Math.floor(v),
		Math.abs,
		Math.floor,
		(...parts: number[]) => parts,
		cycle,
	);
}

/** The body of the WGSL function `name` in `source`, from its signature to its closing brace. */
function wgslFunction(source: string, name: string): string {
	const start = source.indexOf(`fn ${name}(`);
	expect(start).toBeGreaterThanOrEqual(0);
	const end = source.indexOf('\n}', start);
	return source
		.slice(start, end)
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '' && !line.startsWith('//'))
		.join('\n');
}

describe('the water’s waves', () => {
	it('keeps the CPU’s long waves in step with the surface shader', () => {
		expect(LONG_WAVES).toHaveLength(WAVES.length);
		const waves = wgslFunction(read('water.wgsl'), 'waves');
		for (const wave of WAVES) expect(waves).toContain(wave);
	});

	it('finds the same waterline in the view from under the water', () => {
		const under = wgslFunction(read('underwater.wgsl'), 'surface_height');
		for (const wave of WAVES) expect(under).toContain(wave);
	});

	it('moves its surface a few centimeters about the water level', () => {
		const current: [number, number] = [0.35, 0];
		let lowest = Number.POSITIVE_INFINITY;
		let highest = Number.NEGATIVE_INFINITY;
		for (let k = 0; k < 2000; k++) {
			const h = waveHeight((k % 40) - 20, ((k * 7) % 9) - 4, k * 0.037, 0, current, 1);
			lowest = Math.min(lowest, h);
			highest = Math.max(highest, h);
		}
		const reach = 0.05 * (1 / 2.3 + 1 / 3.7 + 1 / 5.9);
		expect(lowest).toBeGreaterThanOrEqual(-reach);
		expect(highest).toBeLessThanOrEqual(reach);
		expect(highest - lowest).toBeGreaterThan(reach);
	});

	it('scales its height with the wave amplitude, and leaves the surface at its level without one', () => {
		const current: [number, number] = [0.3, 0];
		const level = 4;
		expect(waveHeight(1, 2, 3, level, current, 1, 0)).toBe(level);
		const half = waveHeight(1, 2, 3, level, current, 1, 0.5) - level;
		const full = waveHeight(1, 2, 3, level, current, 1, 1) - level;
		expect(half).toBeCloseTo(full * 0.5, 10);
	});

	it('scales its waves with the ripple, and leaves a still surface flat without them', () => {
		const current: [number, number] = [0, 0];
		expect(waveHeight(1, 2, 3, 5, current, 0)).toBe(5);
		const one = waveHeight(1, 2, 3, 5, current, 1) - 5;
		const two = waveHeight(1, 2, 3, 5, current, 2) - 5;
		expect(two).toBeCloseTo(one * 2, 10);
	});

	it('gives clear water none of the near foam’s relief, so its glints stay round', () => {
		const surface = wgslFunction(read('water.wgsl'), 'surface');
		// The lumps and the bubbles' walls tilt the surface by the share that the foam covers there.
		const near = surface.slice(surface.indexOf('foamTilt += held('));
		const relief = near.slice(0, near.indexOf(';'));
		for (const part of [
			'strands.yz',
			'near.lumpSlope',
			'near.wideSlope',
			'near.smallSlope',
			'near.fineSlope',
		])
			expect(relief).toContain(part);
		expect(relief).toMatch(/\) \* \(close \* covered\), [\d.]+\)$/);
	});

	it('reads the foam map’s other channels only where the map says that they hold white water', () => {
		// A gray picture carries the same value in each channel, so its green must not close the foam.
		const surface = wgslFunction(read('water.wgsl'), 'surface');
		const [before, after] = surface.split('if foam_solid() > 0.0 {');
		expect(before).not.toMatch(/marks\.[gb]/);
		// The default share needs a current, and a share that the page gives does not.
		expect(after).toContain('comes = mix(runs, 1.0, marks.g / max(marked, 1e-4));');
		expect(after).toMatch(/let runs = smoothstep\([^)]*current\.z \* share\);/);
		expect(read('water.ts')).toContain('foam?.solid === true,');
	});

	it('hands the mirror the slope that a pixel cannot resolve, so the image scatters by it', () => {
		// A wave that a pixel's footprint drops cannot bend the mirror from pixel to pixel, but its
		// tilt still spreads the light that the pixel sees, so the gather widens by that spread.
		const waves = wgslFunction(read('water.wgsl'), 'waves');
		expect(waves).toContain('var lost = 0.0');
		expect(waves).toContain('sqrt(lost)');
		const surface = wgslFunction(read('water.wgsl'), 'surface');
		expect(surface).toContain('let cone = (w.w + s.roughness * s.roughness) * MIRROR_CONE;');
		expect(surface).toContain(
			'slope * MIRROR_SLOPE,\ncone,\nrise,\nshore,\nabs(input.viewDirection.y),',
		);
	});

	it('holds a tap that a compact source lights far above the gather’s level, so it draws once', () => {
		// Each diagonal tap of a wide cone can land on the same compact bright source, which then
		// paints one copy per tap. The gather holds each tap to the middle of the four, raised to the
		// center, so the source keeps the pixel whose own tap finds it and draws no ghosts.
		const source = read('water.wgsl');
		const tap = wgslFunction(source, 'mirror_tap');
		expect(tap).toContain('MIRROR_TAP_REACH');
		expect(tap).toContain('let capped = level + above / (1.0 + over * over * over);');
		const gather = wgslFunction(source, 'mirror_at');
		expect(gather).toContain('let level = max(0.5 * (lower + upper), luminance(center));');
		for (const name of ['p', 'n', 'q', 'r'])
			expect(gather).toContain(`mirror_tap(${name}, l${name}, level)`);
		// The center still weighs twice, so a flat mirror stays flat.
		expect(gather).toContain('var sum = center * (2.0 * middle.z);');
		expect(gather).toContain('return vec4f(sum / max(kept, 1e-3), min(0.5 * kept, 1.0));');
	});

	it('holds each read of the mirror below the horizon, and on the lake short of a gentle shore', () => {
		const surface = read('water.wgsl');
		const gather = wgslFunction(surface, 'mirror_at');
		expect(gather.match(/textureSampleLevel\(/g)).toHaveLength(5);
		expect(gather).toContain(
			'let middle = in_view(hold_below(offset, shore), rise, place, distance);',
		);
		expect(
			gather.match(
				/= in_view\(fold_below\(middle\.xy [+-] [ab], shore\), rise, place, distance\)/g,
			),
		).toHaveLength(4);
		const sea = read('ocean.wgsl');
		expect(wgslFunction(sea, 'surface')).toContain('hold_below(');
		for (const name of [
			'below_eye',
			'to_horizon',
			'hold_below',
			'off_the_shore',
			'mirror_turn',
			'hides_water',
			'in_view',
		])
			expect(wgslFunction(sea, name)).toBe(wgslFunction(surface, name));
		for (const name of [
			'MIRROR_RISE',
			'MIRROR_LIFT',
			'MIRROR_LIFT_SPAN',
			'MIRROR_FALL',
			'MIRROR_FRONT',
			'MIRROR_LOOKS',
			'MIRROR_STEPS',
			'MIRROR_HALVES',
			'MIRROR_STEP',
			'MIRROR_RIM',
		]) {
			const value = new RegExp(`const ${name}: [fi]32 = [0-9.]+;`);
			expect(value.exec(sea)?.[0]).toBe(value.exec(surface)?.[0] ?? 'missing');
		}
	});

	it('shortens a lookup that nears the horizon without turning it, and leaves the others alone', () => {
		const surface = read('water.wgsl');
		const share = Number(/const MIRROR_RISE: f32 = ([0-9.]+);/.exec(surface)?.[1]);
		// The function's own arithmetic, with its two dot products and one scale written out.
		const held = wgslFunction(surface, 'hold_below');
		expect(held).toContain('let toward = dot(offset, rise) / reach;');
		expect(held).toContain('return offset * (MIRROR_RISE / max(toward, MIRROR_RISE));');
		const hold = (offset: readonly number[], rise: readonly number[]) => {
			const dot = (a: readonly number[], b: readonly number[]) =>
				(a[0] as number) * (b[0] as number) + (a[1] as number) * (b[1] as number);
			const scale = share / Math.max(dot(offset, rise) / dot(rise, rise), share);
			return offset.map((value) => value * scale);
		};
		const rise = [0, -0.02];
		expect(hold([0.01, 0.05], rise)).toEqual([0.01, 0.05]);
		expect(hold([0.01, -0.004], rise)).toEqual([0.01, -0.004]);
		const [x, y] = hold([0.03, -0.06], rise) as [number, number];
		expect(y).toBeCloseTo(-0.02 * share, 9);
		expect(x / y).toBeCloseTo(0.03 / -0.06, 9);
	});

	it('gives the long waves and the wind’s lift the surface’s height factor, and the fine ripples none', () => {
		const surface = read('water.wgsl');
		expect(wgslFunction(surface, 'waves')).toContain(
			'select(material.waveAmplitude, 1.0, k >= 3u)',
		);
		expect(wgslFunction(surface, 'vertexOffset')).toContain('material.waveAmplitude');
		// The view from under the water takes both waves' heights at the camera from the page, and holds
		// the wind's wave as the surface does.
		const under = wgslFunction(read('underwater.wgsl'), 'surface_height');
		expect(under).toContain('uniforms.waves.x * 0.05 / w.z');
		expect(under).toContain(
			'var h = uniforms.level + uniforms.waves.y * sin(dot(p, vec2f(0.7, 0.3)) * 0.5 + t * 2.0 + uniforms.waves.z)',
		);
	});

	it('lifts its vertices by the steady air that the page works out, at the page’s height for it', () => {
		const lifted = wgslFunction(read('water.wgsl'), 'vertexOffset');
		// The grid's air stays out, since the page cannot read it.
		expect(lifted).toContain(
			'let air = wind_steady(air_reading(), vec3f(place.x, WIND_FULL_HEIGHT, place.z));',
		);
		expect(lifted).not.toContain('air_here');
		expect(lifted).toContain('let along = dot(air.xz, vec2f(0.919, 0.394));');
		expect(lifted).toContain(
			'lift += material.waveAmplitude * 0.035 * length(air) * sin(dot(input.position.xz, vec2f(0.7, 0.3)) * 0.5 + frame.time * 2.0 + along);',
		);
		// The rest of the time that a gust was sent comes back from the slot that the page puts it in.
		expect(wgslFunction(read('water.wgsl'), 'air_reading')).toContain(
			'textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w)',
		);
	});

	it('draws the same caustics from under the water as on its surface', () => {
		expect(wgslFunction(read('underwater.wgsl'), 'caustics')).toBe(
			wgslFunction(read('water.wgsl'), 'caustics'),
		);
	});

	it('carries its patterns in the same two copies in both shaders and on the CPU', () => {
		const surface = read('water.wgsl');
		const under = read('underwater.wgsl');
		for (const name of ['carried', 'cycle_seed', 'caustic_net'])
			expect(wgslFunction(under, name)).toBe(wgslFunction(surface, name));
		const cycle = (source: string) =>
			Number(/const CARRY_CYCLE: f32 = ([0-9.]+);/.exec(source)?.[1]);
		expect(cycle(surface)).toBe(CARRY_CYCLE);
		expect(cycle(under)).toBe(CARRY_CYCLE);
		// Each wave reads both copies, with the seeds that start each one afresh, wherever the long
		// waves are worked out: the surface, the waterline under it, and the CPU's height.
		for (const body of [wgslFunction(surface, 'waves'), wgslFunction(under, 'surface_height')]) {
			expect(body).toContain('carried(t)');
			expect(body).toContain('cycle_seed(t, 0.0)');
			expect(body).toContain('cycle_seed(t, 0.5)');
		}
		expect(wgslFunction(surface, 'cycle_seed')).toContain('0.618034');
		expect(read('water.ts')).toContain('0.618034');
	});

	it('weighs its two copies to a whole, each nothing as it starts afresh, as the shaders sum them', () => {
		const surface = read('water.wgsl');
		const carried = shaderFunction(surface, 'carried', CARRY_CYCLE) as (t: number) => number[];
		const seed = shaderFunction(surface, 'cycle_seed', CARRY_CYCLE) as (
			t: number,
			w: number,
		) => number;
		for (let t = 0; t < 9; t += 0.137) {
			const [first, second, wa, wb] = carried(t) as [number, number, number, number];
			expect(wa + wb).toBeCloseTo(1, 12);
			expect(first).toBeGreaterThanOrEqual(0);
			expect(first).toBeLessThan(CARRY_CYCLE);
			expect(second).toBeGreaterThanOrEqual(0);
			expect(second).toBeLessThan(CARRY_CYCLE);
			// A copy's weight follows how far it is through its cycle: nothing at its start and end.
			expect(wa).toBeCloseTo(1 - Math.abs((2 * first) / CARRY_CYCLE - 1), 12);
		}
		// At a copy's restart its weight is nothing and its seed changes, so the jump never shows.
		for (const restart of [2, 4, 6]) {
			expect((carried(restart) as number[])[2]).toBeCloseTo(0, 12);
			expect(seed(restart - 1e-6, 0)).not.toBeCloseTo(seed(restart + 1e-6, 0), 3);
			expect(seed(restart - 1e-6, 0.5)).toBeCloseTo(seed(restart + 1e-6, 0.5), 12);
		}
		// The shaders sum the two copies by their weights, and the CPU's height is that same sum.
		for (const source of [surface, read('underwater.wgsl')])
			expect(source).toContain('copies.z * sin(first) + copies.w * sin(second)');
		// The surface's slope, which lights it, sums the same two copies, so its shading never
		// jumps where a copy starts afresh.
		expect(wgslFunction(surface, 'waves')).toContain(
			'copies.z * cos(first) + copies.w * cos(second)',
		);
		const current: [number, number] = [0.21, -0.28];
		const speed = Math.hypot(...current);
		for (const [x, z, t] of [
			[1.5, -2, 0.3],
			[-7, 4.2, 3.9],
			[12, 0.5, 61.7],
		] as const) {
			const [first, second, wa, wb] = carried(t) as [number, number, number, number];
			let height = 0;
			LONG_WAVES.forEach(([ownX, ownZ, k], index) => {
				const length = Math.hypot(ownX, ownZ);
				const ax = ownX / length;
				const az = ownZ / length;
				const cx = current[0] / speed;
				const cz = current[1] / speed;
				const dx = cx * ax - cz * az;
				const dz = cz * ax + cx * az;
				const base = k * (dx * x + dz * z);
				const run = k * speed * (dx * cx + dz * cz);
				const turn = 6.2831853 * (index + 1);
				const a = base - run * first + seed(t, 0) * turn;
				const b = base - run * second + seed(t, 0.5) * turn;
				height += ((0.05 / k) * (wa * Math.sin(a) + wb * Math.sin(b))) as number;
			});
			expect(waveHeight(x, z, t, 0, current, 1)).toBeCloseTo(height, 6);
		}
	});

	it('carries the waves with the current, and never stretches them where the current changes', () => {
		// Two points 1 cm apart whose currents differ by 1 mm/s. A wave slid by the current times the
		// clock drifts out of step between them by a little more every second: after an hour their
		// heights would differ by most of a wave. Each carried copy rides for one cycle at most, so
		// the step between them stays as small as the waves' own slope over 1 cm allows.
		const slow: [number, number] = [0.3, 0];
		const fast: [number, number] = [0.301, 0];
		const steepest = 0.05 * LONG_WAVES.length;
		for (const t of [10, 600, 3600]) {
			const step = Math.abs(waveHeight(2, 1, t, 0, slow, 1) - waveHeight(2.01, 1, t, 0, fast, 1));
			expect(step).toBeLessThan(steepest * 0.01 * 2);
		}
		// The water moves: a point's height changes as the current carries the waves past it.
		expect(waveHeight(2, 1, 0.9, 0, slow, 1)).not.toBeCloseTo(waveHeight(2, 1, 0.5, 0, slow, 1), 4);
	});

	it('starts each carried copy afresh without a jump in the surface', () => {
		const current: [number, number] = [0.21, -0.28];
		for (const restart of [2, 3, 4, 101])
			expect(waveHeight(1.5, -2, restart - 1e-6, 0, current, 1)).toBeCloseTo(
				waveHeight(1.5, -2, restart + 1e-6, 0, current, 1),
				5,
			);
	});

	it('keeps a lake’s waves moving without a current', () => {
		const still: [number, number] = [0, 0];
		expect(waveHeight(1, 2, 1, 0, still, 1)).not.toBeCloseTo(waveHeight(1, 2, 0, 0, still, 1), 3);
	});
});

describe('the water’s wind', () => {
	/** The block between the field markers in a shader. */
	const block = (source: string, name: string) => {
		const from = `// <${name}>`;
		const to = `// </${name}>`;
		return source.slice(source.indexOf(from), source.indexOf(to));
	};

	it('reads the field with the wind add-on’s own sampling function', () => {
		// The water takes a plain texture and its box, so it imports no code from the wind add-on.
		// This test holds its copy of the sampling function equal to the add-on's own.
		const field = readFileSync(
			join(import.meta.dirname, '..', '..', 'wind', 'shaders', 'field.wgsl'),
			'utf8',
		);
		expect(block(read('water.wgsl'), 'wind-sample').length).toBeGreaterThan(0);
		expect(block(read('water.wgsl'), 'wind-sample')).toBe(block(field, 'wind-sample'));
	});

	it('reads the air only for a surface that names a field', () => {
		const shader = read('water.wgsl');
		expect(shader).toContain('wind_field() > 0.5');
		expect(shader).toContain('wind_sample(');
		// The box stands where the field says, and not about the camera that draws.
		expect(shader).toContain('material.windOrigin,');
	});
});

describe('the water’s wind ripple', () => {
	it('stays off unless a surface asks for it', () => {
		// The default is none, so a surface that names no ripple keeps the waves that it had.
		expect(read('water.ts')).toContain('const windRipple = rippleSlope(options.windRipple ?? 0)');
		expect(read('water.wgsl')).toContain('windRain: f32');
	});

	it('turns the surface’s slope with the air when a surface asks for it', () => {
		const surface = wgslFunction(read('water.wgsl'), 'surface');
		// The crests join the waves' slope, so the reflection and the shading follow them.
		expect(surface).toContain('wind_ripple() > 0.0');
		expect(surface).toContain('wind_field() > 0.5');
		expect(surface).toContain('slope += (heading * cos(along)');
	});
});

describe('the water’s color along a low view', () => {
	it('mixes the depth with the view’s whole path by the material’s share', () => {
		const way =
			wgslFunction(read('water.wgsl'), 'surface')
				.split('\n')
				.find((line) => line.startsWith('let colored =')) ?? '';
		// Both the depth and the way belong to the place that the bent view shows.
		expect(way).toContain('mix(shown, shown / max(fall, 1e-3),');
		expect(way).toContain('view_path()');
	});
});

describe('the surface’s uniforms', () => {
	it('fit the 26 numbers that the material’s six textures leave', () => {
		const source = read('water.wgsl');
		const body = /struct Uniforms \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
		expect(body).not.toBe('');
		const textures = [...source.matchAll(/^var\s+\w+\s*:\s*texture_/gm)].length;
		expect(textures).toBe(6);
		const room = 32 - textures;
		let cursor = 0;
		let count = 0;
		for (const field of body.matchAll(/^\s*(\w+): (f32|i32|u32|vec2f|vec3f|vec4f),/gm)) {
			const type = field[2] as string;
			const floats = type === 'vec4f' ? 4 : type === 'vec3f' ? 3 : type === 'vec2f' ? 2 : 1;
			const align = floats === 1 ? 1 : floats === 2 ? 2 : 4;
			cursor = Math.ceil(cursor / align) * align + floats;
			count++;
		}
		expect(count).toBeGreaterThan(0);
		expect(cursor).toBeLessThanOrEqual(room);
	});
});

describe('the water’s tint', () => {
	it('takes its color from the bed’s depth, and its transmission from the foam', () => {
		// The surface works its thickness and transmission out itself, so a material's own never
		// apply: a scene sets the tint with the attenuation, over the bed's own depth.
		const surface = wgslFunction(read('water.wgsl'), 'surface');
		const start = surface.indexOf('let depth = mix(');
		expect(start).toBeGreaterThanOrEqual(0);
		const depth = surface.slice(start, surface.indexOf(');', start));
		expect(depth).toContain('input.vertexColor.a');
		expect(depth).toContain('bed_from_shape()');
		expect(surface).toContain('s.transmissionColor = s.baseColor * exp(-material.absorption');
		expect(surface).toContain('s.transmission = 1.0 - 0.9 * foam;');
	});
});

describe('the bend of the view through the surface', () => {
	for (const file of ['water.wgsl', 'ocean.wgsl'])
		it(`levels off with depth and leaves the color its whole depth, in ${file}`, () => {
			const code = read(file);
			const surface = wgslFunction(code, 'surface');
			// The part of the way that bends the view takes its color in the engine, so the surface
			// takes out the light of the rest alone.
			expect(code).toMatch(/BEND_DEPTH \* \(1\.0 - exp\(-.*\/ BEND_DEPTH\)\)/);
			expect(surface).toMatch(/exp\(-material\.absorption \* max\(\w+ - s\.thickness, 0\.0\)\)/);
		});
});

describe('the view from under the water', () => {
	/** An underwater view over still water at a level, with a camera at a height turned about +y. */
	function viewAt(
		start: number,
		turn = 0,
		options: UnderwaterOptions = {},
		given?: PerspectiveCamera,
	) {
		let height = start;
		let removed = 0;
		const asked: number[] = [];
		const waves = [0, 0, 0];
		let covered = 1;
		/** What carries the camera, whose world getters then give these. */
		let boat: object | null = null;
		const world = { place: [0, 0, 0], turn: [0, 0, 0, 1] };
		const effects: { uniforms: Record<string, unknown> }[] = [];
		const set: Record<string, unknown> = {};
		const water = {
			level: 1,
			waveAmplitude: 1,
			sampleAt(place: ArrayLike<number>, out: Float64Array) {
				asked.push(place[0] as number, place[1] as number);
				out[0] = 1;
				out[1] = 0;
				out[2] = 0;
				out.set(waves, 3);
				out[6] = covered;
			},
		} as unknown as Water;
		const camera = {
			fov: 50,
			near: 0.1,
			lensShift: [0, 0],
			getParent: () => boat,
			getPosition(out: { [index: number]: number }) {
				out[0] = 3;
				out[1] = height;
				out[2] = -2;
			},
			getRotation(out: { [index: number]: number }) {
				out[0] = 0;
				out[1] = Math.sin(turn / 2);
				out[2] = 0;
				out[3] = Math.cos(turn / 2);
			},
			getWorldPosition: (out: number[]) => Object.assign(out, world.place),
			getWorldQuaternion: (out: number[]) => Object.assign(out, world.turn),
		} as unknown as PerspectiveCamera;
		const post = {
			addEffect: (options: { uniforms: Record<string, unknown> }) => {
				effects.push(options);
				return options;
			},
			removeEffect() {
				removed++;
			},
			setEffectUniform(_effect: unknown, name: string, value: unknown) {
				set[name] = Array.isArray(value) ? [...value] : value;
			},
		};
		const time = { now: 0, dt: 0, frame: 0, held: false, drawn: true };
		const view = createUnderwater(
			{ post, time } as unknown as SketchContext,
			given ?? camera,
			water,
			options,
		);
		return {
			view,
			time,
			asked,
			waves,
			effects,
			set,
			camera: camera as unknown as { fov: number; lensShift: number[] },
			moveTo(next: number) {
				height = next;
			},
			cover(next: boolean) {
				covered = next ? 1 : 0;
			},
			/** Puts the camera on a boat, at a place and a turn in the world. */
			carry(place: number[], turn: number[]) {
				boat = {};
				Object.assign(world, { place, turn });
			},
			removed: () => removed,
		};
	}

	it('swallows each color as the options say, mirrors the bed, and leaves the bed its own caustics', () => {
		const plain = viewAt(0.5);
		plain.view.update([1, 1, 1], [0.4, 0.4, 0.4]);
		expect(plain.effects[0]?.uniforms).toMatchObject({
			red: 0.07,
			green: 0.07,
			blue: 0.07,
			mirror: 0,
		});
		expect(plain.effects[0]?.uniforms.caustics).not.toEqual([0, 0, 0]);
		const deep = viewAt(0.5, 0, { absorption: [2, 0.8, 0.7], mirror: 1, bedCaustics: 0 });
		deep.view.update([1, 1, 1], [0.4, 0.4, 0.4]);
		expect(deep.effects[0]?.uniforms).toMatchObject({ mirror: 1 });
		const swallowed = deep.effects[0]?.uniforms as Record<'red' | 'green' | 'blue', number>;
		expect(swallowed.red).toBeCloseTo(0.07 * 2, 9);
		expect(swallowed.green).toBeCloseTo(0.07 * 0.8, 9);
		expect(swallowed.blue).toBeCloseTo(0.07 * 0.7, 9);
		expect(deep.effects[0]?.uniforms.caustics).toEqual([0, 0, 0]);
	});

	it('refuses a mirror, an absorption and caustics that it cannot draw, as it is made', () => {
		const refuse = (options: UnderwaterOptions) => expect(() => viewAt(0.5, 0, options));
		for (const mirror of [-0.1, 1.1, Number.NaN]) refuse({ mirror }).toThrow('mirror');
		for (const bedCaustics of [-1, Number.NaN, Number.POSITIVE_INFINITY])
			refuse({ bedCaustics }).toThrow('bedCaustics');
		for (const absorption of [
			[1, 1],
			[1, 1, -1],
			[Number.NaN, 1, 1],
		])
			refuse({ absorption: absorption as unknown as [number, number, number] }).toThrow(
				'absorption',
			);
	});

	it('hands the waves at the camera to its effect in every frame', () => {
		const { view, waves, effects, set } = viewAt(0.5);
		waves.splice(0, 3, 0.2, 0.01, 1);
		view.update([1, 1, 1], [1, 1, 1]);
		expect(effects[0]?.uniforms.waves).toEqual([0.2, 0.01, 1]);
		waves.splice(0, 3, 0.3, 0.02, 2);
		view.update([1, 1, 1], [1, 1, 1]);
		expect(set.waves).toEqual([0.3, 0.02, 2]);
	});

	it('knows the depth of the deepest trough of its long waves', () => {
		const depth = Number(/const WAVE_DEPTH: f32 = ([0-9.]+);/.exec(read('underwater.wgsl'))?.[1]);
		const deepest = LONG_WAVES.reduce((sum, [, , number]) => sum + 0.05 / number, 0);
		expect(depth).toBeCloseTo(deepest, 3);
	});

	it('adds its effect only near or under the surface, where it asks for the surface’s height', () => {
		const high = viewAt(8);
		high.view.update([1, 1, 1], [1, 1, 1]);
		expect(high.asked).toEqual([3, -2]);
		expect(high.effects).toHaveLength(0);
		const under = viewAt(0.5);
		under.view.update([1, 1, 1], [1, 1, 1]);
		expect(under.effects).toHaveLength(1);
	});

	it('adds its effect within the near gap and keeps it until the far one', () => {
		// The surface stands at 1 m; the effect comes within 0.6 m of it and goes past 1 m.
		const view = viewAt(1.5);
		const frame = () => view.view.update([1, 1, 1], [1, 1, 1]);
		frame();
		expect(view.effects).toHaveLength(1);
		// 0.8 m up, between the two gaps: the effect stays, as the camera has not gone past 1 m.
		view.moveTo(1.8);
		frame();
		expect(view.removed()).toBe(0);
		view.moveTo(2.2);
		frame();
		expect(view.removed()).toBe(1);
		// Coming down to 0.8 m again does not add it back: it comes within 0.6 m alone.
		view.moveTo(1.8);
		frame();
		expect(view.effects).toHaveLength(1);
	});

	it('stays off for a low camera that no water covers, and goes when the camera leaves the water', () => {
		const beside = viewAt(-2);
		beside.cover(false);
		beside.view.update([1, 1, 1], [1, 1, 1]);
		expect(beside.effects).toHaveLength(0);
		beside.cover(true);
		beside.view.update([1, 1, 1], [1, 1, 1]);
		expect(beside.effects).toHaveLength(1);
		beside.cover(false);
		beside.view.update([1, 1, 1], [1, 1, 1]);
		expect(beside.removed()).toBe(1);
	});

	it('takes the world place and turn of a camera that a parent carries', () => {
		// On its boat the camera stands at 8 m and looks down minus z. The boat takes it under water.
		const { view, asked, effects, set, carry, removed } = viewAt(8);
		const half = Math.SQRT1_2;
		carry([40, 0.5, 60], [0, half, 0, half]);
		for (let frame = 0; frame < 2; frame++) view.update([1, 1, 1], [1, 1, 1]);
		expect(asked).toEqual([40, 60, 40, 60]);
		expect(effects).toHaveLength(1);
		expect(Array.from(set.eye as number[])).toEqual([40, 0.5, 60]);
		const back = set.back as number[];
		for (const [k, want] of [1, 0, 0].entries()) expect(back[k]).toBeCloseTo(want, 6);
		// The boat rises, and the view from under the water goes with it.
		carry([40, 9, 60], [0, half, 0, half]);
		view.update([1, 1, 1], [1, 1, 1]);
		expect(removed()).toBe(1);
	});

	it('takes this frame’s place on a boat in the late update, and the frame before’s in the update', () => {
		const { camera, sail, frame } = cameraOnBoat();
		for (const late of [true, false]) {
			const view = viewAt(0, 0, {}, camera);
			const update = () => view.view.update([1, 1, 1], [1, 1, 1]);
			const eyes: number[][] = [];
			for (const x of [10, 20, 30]) {
				const move = () => sail(x, -4, 0);
				frame(
					late
						? { onUpdate: move, onLateUpdate: update }
						: {
								onUpdate: () => {
									move();
									update();
								},
							},
				);
				eyes.push(view.asked.slice(-2));
			}
			// The camera stands 1 m along x and 3 m along z from the middle of its boat.
			if (late)
				expect(eyes).toEqual([
					[11, 3],
					[21, 3],
					[31, 3],
				]);
			// The camera was at 31 when the second run began.
			else
				expect(eyes).toEqual([
					[31, 3],
					[11, 3],
					[21, 3],
				]);
		}
	});

	it('turns the camera’s axes with it in every frame, and its lens when it zooms', () => {
		// A quarter turn about +y takes the camera's right to -z and its back to +x.
		const { view, set, effects, camera } = viewAt(0.5, Math.PI / 2);
		for (let frame = 0; frame < 3; frame++) view.update([1, 1, 1], [1, 1, 1]);
		const close = (got: unknown, want: number[]) => {
			for (let k = 0; k < want.length; k++)
				expect((got as number[])[k] as number).toBeCloseTo(want[k] as number, 6);
		};
		close(set.right, [0, 0, -1]);
		close(set.up, [0, 1, 0]);
		close(set.back, [1, 0, 0]);
		// The lens goes with the effect, and again only when the field of view changes.
		const lensOf = (fov: number) => Math.tan((fov * Math.PI) / 360);
		expect(effects[0]?.uniforms.lens as number).toBeCloseTo(lensOf(50), 9);
		expect(set.lens).toBeUndefined();
		camera.fov = 30;
		view.update([1, 1, 1], [1, 1, 1]);
		expect(set.lens as number).toBeCloseTo(lensOf(30), 9);
		// The lens shift goes with the effect as twice its fractions, and again only when it changes.
		expect(effects[0]?.uniforms.shift).toEqual([0, 0]);
		expect(set.shift).toBeUndefined();
		camera.lensShift = [0.25, -0.1];
		view.update([1, 1, 1], [1, 1, 1]);
		expect(set.shift).toEqual([0.5, -0.2]);
		// The axes it turns are made once, not in each frame.
		expect(read('underwater.ts')).not.toMatch(/transformQuat\([a-z]+, \[/);
	});
});

describe('the lowest quality tier’s surface', () => {
	const full = read('water.wgsl');
	const light = read('water-lowest.wgsl');

	it('declares the same uniforms and textures, so one material option serves both', () => {
		const fields = (source: string) =>
			[
				...(/struct Uniforms \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '').matchAll(/^\s*(\w+):/gm),
			].map((match) => match[1]);
		const textures = (source: string) =>
			[...source.matchAll(/^var\s+(\w+)\s*:\s*(texture_[\w<>]+);/gm)].map(
				(match) => `${match[1]}:${match[2]}`,
			);
		expect(fields(light)).toEqual(fields(full));
		expect(textures(light)).toEqual(textures(full));
		expect(textures(light).length).toBe(6);
	});

	it('leaves out the loops that read the scene, the white water, the state grid and the rain', () => {
		for (const name of [
			'in_view',
			'hides_water',
			'bend_beside',
			'fitted_bend',
			'foam_near',
			'white_froth',
			'foam_lace',
			'rain_rings',
			'state_sample',
			'mirror_tap',
		])
			expect(light.includes(`fn ${name}(`), name).toBe(false);
		// The waves keep their loop, which reads no texture; the surface itself has none.
		expect(wgslFunction(light, 'surface')).not.toContain('for (');
		expect(wgslFunction(light, 'waves')).not.toContain('textureSample');
		expect(light).not.toContain('loop {');
	});

	it('is shorter than the full surface', () => {
		expect(light.length).toBeLessThan(full.length);
	});
});
