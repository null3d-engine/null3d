import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { CURL_STEP, GROUND_HEIGHT, GUST_SLOT, PUSH_LIFE, PUSH_SLOTS, RING_SLOTS } from './analytic';
import { GROUND_PACK } from './wind';

/** The text between two markers of a file, trimmed. */
function marked(file: URL, name: string): string {
	const text = readFileSync(file, 'utf8');
	const start = text.indexOf(`// <${name}>`);
	const end = text.indexOf(`// </${name}>`);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return text.slice(start + `// <${name}>`.length, end).trim();
}

/** The grid's WebGL2 form. */
const fallbackFile = new URL('./grid.fallback.wgsl', import.meta.url);
/** The grid's compute form. */
const gridFile = new URL('./grid.wgsl', import.meta.url);
/** The engine's library module of the steady air, which the grid and every reader import. */
const airFile = new URL('../../../crates/null3d-shaders/wgsl/lib/air.wgsl', import.meta.url);
/** The file a reader copies the sampling function from. */
const fieldFile = new URL('../shaders/field.wgsl', import.meta.url);
/** The add-on's own page, whose card material is the first reader. */
const pageFile = new URL('../page/sketch.ts', import.meta.url);
/** The page that shows a person what to copy into their own shader. */
const docsFile = new URL('../../../docs/api/wind.md', import.meta.url);
/** The grass add-on's blades, which read the field in their vertex offset. */
const grassFile = new URL('../../grass/src/grass.wgsl', import.meta.url);
/** The water add-on's surface, whose waves and ripples read the field. */
const waterFile = new URL('../../water/src/water.wgsl', import.meta.url);
/** The engine's particle shader, which reads the field once for each particle. */
const particleFile = new URL('../../../crates/null3d-shaders/wgsl/particle.wgsl', import.meta.url);
/** The demos' plant material, which bends each plant in the field. */
const swayFile = new URL('../../../examples/lib/sway.ts', import.meta.url);
describe('the shaders of the grid', () => {
	test('no shader keeps its own form of the steady air', () => {
		// The steady air comes from the engine's library, so the air that a reader works out past
		// the box meets the air inside it.
		for (const file of [gridFile, fallbackFile, fieldFile, grassFile, waterFile, particleFile]) {
			const text = readFileSync(file, 'utf8');
			expect(text).toMatch(/#import null3d::air::\{[^}]*\bwind_steady\b/);
			expect(text).not.toContain('fn wind_steady(');
			expect(text).not.toContain('struct WindAir');
		}
	});

	test('the two grid forms hold one set of slots, a push or a gust each', () => {
		expect(marked(fallbackFile, 'wind-events')).toBe(marked(gridFile, 'wind-events'));
	});

	test('the two grid forms hold one solver', () => {
		// The solver's maths is shared, and each form gives it its own way of reading the state.
		expect(marked(fallbackFile, 'wind-solver')).toBe(marked(gridFile, 'wind-solver'));
	});

	test('the shaders’ constants are the TypeScript form’s', () => {
		const steady = readFileSync(airFile, 'utf8');
		const constant = (text: string, name: string): number => {
			const match = new RegExp(`const ${name}: (?:f32|i32) = ([0-9.]+);`).exec(text);
			expect(match).not.toBeNull();
			return Number(match?.[1]);
		};
		expect(constant(steady, 'WIND_GROUND_HEIGHT')).toBe(GROUND_HEIGHT);
		expect(constant(steady, 'WIND_CURL_STEP')).toBe(CURL_STEP);
		expect(constant(marked(gridFile, 'wind-events'), 'WIND_PUSH_LIFE')).toBe(PUSH_LIFE);
		// The pressure count is the preset's, so it arrives with the frame in the ground setting's
		// whole part rather than as a constant, and the ground's share rides in its fraction.
		const solver = marked(gridFile, 'wind-solver');
		expect(solver).toContain('state: WindState, pressure: i32');
		expect(solver).toContain('state.stage <= pressure');
		expect(constant(solver, 'WIND_GROUND_PACK')).toBe(GROUND_PACK);
		for (const form of [gridFile, fallbackFile]) {
			const text = readFileSync(form, 'utf8');
			expect(text).toContain('let pressure = i32(floor(packed));');
			expect(text).toContain('air.ground = (packed - f32(pressure)) * WIND_GROUND_PACK;');
		}
		// The add-on packs the same two values, so its divisor must match the shaders'.
		expect(readFileSync(new URL('./wind.ts', import.meta.url), 'utf8')).toContain(
			'values[3] = pressureSteps + air.ground / GROUND_PACK;',
		);
	});

	test('both forms write the wind the same way', () => {
		// The texture holds the wind across the ground and, in its fourth channel, the local speed,
		// which a leaf reads to flutter harder in a gust.
		const compute = readFileSync(gridFile, 'utf8');
		const fallback = readFileSync(fallbackFile, 'utf8');
		// The texture holds the air across the ground, the pressure and the stage, in that order.
		for (const form of [compute, fallback])
			expect(form).toContain('vec4f(next.v.x, next.v.y, next.pressure, f32(next.stage))');
		// The box arrives in the eighth value vector, and the settings in the three before the slots.
		expect(compute).toContain('block.u7');
		expect(fallback).toContain('uniforms.u7');
	});

	test('the ring’s four slots are the three pushes and the gust, and no more', () => {
		// The add-on packs one slot into four value numbers, from 12, and the box starts where the
		// last slot ends. A push slot added without the shaders would run into the box's numbers,
		// and a gust moved to another index would read as a push there.
		expect(PUSH_SLOTS).toBe(3);
		expect(GUST_SLOT).toBe(PUSH_SLOTS);
		expect(RING_SLOTS).toBe(PUSH_SLOTS + 1);
		expect(12 + RING_SLOTS * 4).toBe(28);
		const events = marked(gridFile, 'wind-events');
		// The analytic field takes one argument for each push, then the gust.
		expect([...events.matchAll(/slot(\d+): vec4f/g)].map((match) => Number(match[1]))).toEqual([
			0, 1, 2,
		]);
		expect(events).toContain(`array<vec4f, ${PUSH_SLOTS}>(slot0, slot1, slot2)`);
		expect(events).toContain(`i < ${PUSH_SLOTS}u`);
		expect(events).toContain('wind_gust(air, gust, p)');
		// Each form reads the slots as one value vector for each, then the box from the next.
		for (const [name, file, source] of [
			['compute', gridFile, 'block'],
			['WebGL2', fallbackFile, 'uniforms'],
		] as const) {
			const text = readFileSync(file, 'utf8');
			const slots = new RegExp(`array<vec4f, (\\d+)>\\(${source}\\.[^)]*\\)`).exec(text);
			expect(slots?.[1], name).toBe(String(RING_SLOTS));
			expect(text, name).toContain(`${source}.u${3 + RING_SLOTS}`);
		}
	});

	test('the box’s edge takes the steady field that a reader works out past it', () => {
		// A reader past the box works out the steady field, which has no pushes and no sent gust.
		// The edge takes the same field, so the air is continuous across the edge rather than
		// stepping where a push reached it, and the projection leaves the edge where it is.
		for (const file of [gridFile, fallbackFile]) {
			const solver = marked(file, 'wind-solver');
			const advect = solver.slice(
				solver.indexOf('fn wind_advect'),
				solver.indexOf('fn wind_pressure'),
			);
			expect(advect).toContain('wind_steady(air, place)');
			expect(advect).not.toContain('v = pullTo.xz');
			const project = solver.slice(
				solver.indexOf('fn wind_project'),
				solver.indexOf('fn wind_step'),
			);
			expect(project).toContain('return WindState(state.v, state.pressure, 0);');
		}
	});
});

describe('the sampling function', () => {
	test('each reader holds the add-on’s own sampling function', () => {
		// The function reads the material's own texture, which a library function cannot take, so a
		// reader holds a copy. The page's card material is the first reader, and this fails when
		// either copy is edited alone.
		const sample = marked(fieldFile, 'wind-sample');
		expect(marked(pageFile, 'wind-sample')).toBe(sample);
		// The docs page holds the copy that a person pastes, so it is kept equal too.
		expect(marked(docsFile, 'wind-sample')).toBe(sample);
		// The grass add-on reads this field for its blades, whose shader carries the same block.
		expect(marked(grassFile, 'wind-sample')).toBe(sample);
		// So does the water, for its surface.
		expect(marked(waterFile, 'wind-sample')).toBe(sample);
		// The engine's particle shader reads the same field, once for each particle.
		expect(marked(particleFile, 'wind-sample')).toBe(sample);
		// The demos' plants read it in the vertex offset of their one material.
		expect(marked(swayFile, 'wind-sample')).toBe(sample);
	});

	test('the copy reads the texture inside the box and the steady field outside it', () => {
		const canonical = marked(fieldFile, 'wind-sample');
		// A reader declares the texture and the sampler beside it.
		expect(readFileSync(fieldFile, 'utf8')).toContain('var wind: texture_2d_array<f32>;');
		expect(canonical).toContain('textureSampleLevel(wind, windSampler');
		// The grid's state gives the air back: the air across the ground, and its speed.
		// The grid holds no long gust, which blows the same everywhere, so the sample adds it.
		expect(canonical).toContain('let across = state.rg + wind_surge(air);');
		expect(canonical).toContain('return vec4f(across.x, 0.0, across.y, length(across));');
		// A place outside the box, or a device that keeps no grid, reads the analytic far field.
		expect(canonical).toContain('if (size > 0.0)');
		expect(canonical).toContain('wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z))');
	});
});
