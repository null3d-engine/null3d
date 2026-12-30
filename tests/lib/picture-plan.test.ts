import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IMAGE_RUNS, IMAGE_TESTS } from '../image/manifest.ts';
import {
	drawsIn,
	type ImageTest,
	lighterTests,
	referenceFileProblems,
	referenceOf,
	runIn,
	SWIFTSHADER,
	sceneFileOf,
	TIERS,
	type Tier,
	tiersOf,
} from './images.ts';
import { optionsOf, picturePlan, plannedRuns } from './picture-plan.ts';
import { REPO_ROOT } from './server.ts';

const WEBGPU_TIERS: readonly Tier[] = ['webgpu', 'compat'];
const drawnRuns = (tests: readonly ImageTest[]) =>
	plannedRuns(tests).filter((run) => drawsIn(run, SWIFTSHADER));
const DRAWN = drawnRuns(IMAGE_TESTS);
/** The manifest's tests that CI's software GPU may draw, without those the owner keeps off it. */
const ELIGIBLE = new Set(
	IMAGE_TESTS.filter((test) => !test.notOnSwiftShader).map(({ name }) => name),
);
const draws = (runs: typeof DRAWN, test: string, tier: Tier) =>
	runs.some((run) => run.test === test && run.tier === tier);
const byName = new Map(IMAGE_TESTS.map((test) => [test.name, test]));
const nameOf = (option: string) => option.split('=')[0] as string;

/** Every scene of a list of tests, with its tests. */
function scenes(tests: readonly ImageTest[]): Map<string, ImageTest[]> {
	const found = new Map<string, ImageTest[]>();
	for (const test of tests)
		found.set(sceneFileOf(test), [...(found.get(sceneFileOf(test)) ?? []), test]);
	return found;
}

/**
 * What the drawn pictures of a list of tests leave out on the WebGPU tiers: a scene, an option value
 * or an option's absence. Only `half=on` may be left out, because it changes nothing there.
 */
function gaps(tests: readonly ImageTest[]): string[] {
	const runs = drawnRuns(tests);
	const missing: string[] = [];
	for (const [scene, all] of scenes(tests.filter((test) => !test.notOnSwiftShader)))
		for (const tier of WEBGPU_TIERS) {
			const here = all.filter((test) => tiersOf(test).includes(tier));
			const drawn = here.filter((test) => draws(runs, test.name, tier));
			if (here.length > 0 && drawn.length === 0) missing.push(`${scene} on ${tier}`);
			const options = new Set(here.flatMap(optionsOf));
			for (const option of options)
				if (option !== 'half=on' && !drawn.some((test) => optionsOf(test).includes(option)))
					missing.push(`${scene} with ${option} on ${tier}`);
			const without = (test: ImageTest, name: string) =>
				!optionsOf(test).some((option) => nameOf(option) === name);
			for (const name of new Set([...options].map(nameOf)))
				if (here.some((test) => without(test, name)) && !drawn.some((test) => without(test, name)))
					missing.push(`${scene} without ${name} on ${tier}`);
		}
	return missing;
}

describe("the pictures that CI's software GPU draws", () => {
	it('hold every test, in each thread mode that it lists', () => {
		const drawn = new Set(DRAWN.map((run) => `${run.test} ${run.mode?.name}`));
		expect(
			IMAGE_RUNS.filter((run) => ELIGIBLE.has(run.test))
				.map((run) => `${run.test} ${run.mode?.name}`)
				.filter((run) => !drawn.has(run)),
		).toEqual([]);
	});

	it('hold every WebGL2 run of the manifest', () => {
		const all = IMAGE_RUNS.filter((run) => run.tier === 'webgl2' && ELIGIBLE.has(run.test));
		expect(DRAWN.filter((run) => run.tier === 'webgl2')).toHaveLength(all.length);
	});

	it('leaves a test marked notOnSwiftShader out of CI and keeps its runs for the real GPU', () => {
		const kept: ImageTest = {
			name: 'fog-kept',
			sketch: 'sketches/fog.ts?kept',
			hold: 1,
			notOnSwiftShader: true,
		};
		const tests = [kept];
		const runs = plannedRuns(tests);
		expect(runs.length).toBe(tiersOf(kept).length);
		expect(runs.every((run) => run.notOnSwiftShader === true)).toBe(true);
		expect(drawnRuns(tests)).toEqual([]);
	});

	it('show each scene, each option value and each scene without the option on each WebGPU tier', () => {
		expect(gaps(IMAGE_TESTS)).toEqual([]);
	});

	it('show the paths that WebGPU has alone, though their tests borrow the pictures of others', () => {
		// The culling shader picks each level by one of three measures, and WebGL2 has its own code.
		for (const test of ['lod-switch-distance', 'lod-switch-coverage', 'shadows-batches'])
			for (const tier of WEBGPU_TIERS) expect(draws(DRAWN, test, tier), test).toBe(true);
	});

	it('show an option that is on by default turned off', () => {
		for (const test of ['car-paint-no-flakes', 'relief-heights-no-parallax'])
			for (const tier of WEBGPU_TIERS) expect(draws(DRAWN, test, tier), test).toBe(true);
		expect(draws(DRAWN, 'sharpen-8-bit', 'webgpu')).toBe(true);
	});

	it('hold the picture that makes the reference of each run, so CI can draw it again', () => {
		const made = new Set(
			DRAWN.map((run) => referenceOf(run, { environment: SWIFTSHADER }))
				.filter(({ fixed }) => fixed === undefined)
				.map(({ file }) => file),
		);
		expect(
			DRAWN.map((run) => referenceOf(run, { environment: SWIFTSHADER }).file).filter(
				(file) => !made.has(file),
			),
		).toEqual([]);
	});

	it('hold every reference that a behavior test compares its own page with', () => {
		const folder = join(REPO_ROOT, 'tests/image');
		const borrowed = readdirSync(folder)
			.filter((name) => name.endsWith('.spec.ts'))
			.flatMap((name) => [
				...readFileSync(join(folder, name), 'utf8').matchAll(
					/borrowedRun\(\s*manifestRun\(\s*'([^']+)'/g,
				),
			])
			.map((match) => match[1] as string);
		expect(borrowed.length).toBeGreaterThan(0);
		for (const test of borrowed)
			for (const tier of tiersOf(byName.get(test) as ImageTest))
				expect(draws(DRAWN, test, tier), `${test} on ${tier}`).toBe(true);
	});

	it('take the first mode and the one without threads on WebGPU, and one in compatibility mode', () => {
		const modes = (test: string, tier: Tier) =>
			DRAWN.filter((run) => run.test === test && run.tier === tier).map((run) => run.mode?.name);
		expect(modes('scene', 'webgpu')).toEqual(['pipelined', 'single-threaded']);
		expect(modes('scene', 'compat')).toEqual(['pipelined']);
		expect(modes('scene', 'webgl2')).toHaveLength(5);
		// WebGL2 cannot draw this one, so its first tier draws all of its modes.
		expect(modes('vertex-formats-compat', 'compat')).toEqual(['pipelined', 'single-threaded']);
	});

	it('leave half precision to WebGL2, since SwiftShader has no shader-f16', () => {
		const half = IMAGE_TESTS.filter((test) => test.switches?.includes('half=on'));
		expect(half.length).toBeGreaterThan(0);
		for (const { name } of half)
			expect(DRAWN.filter((run) => run.test === name).map((run) => run.tier)).toEqual(['webgl2']);
	});

	it('leave every run in the manifest for a real GPU, for devices and for the behavior tests', () => {
		expect(IMAGE_RUNS.every((run) => drawsIn(run, 'chrome-real-gpu'))).toBe(true);
		const all = IMAGE_TESTS.reduce(
			(sum, test) => sum + tiersOf(test).length * Math.max(test.modes?.length ?? 1, 1),
			0,
		);
		expect(IMAGE_RUNS).toHaveLength(all);
	});
});

describe('the references of a run that CI leaves out', () => {
	const tests: ImageTest[] = [
		{ name: 'fog-linear', sketch: 'sketches/fog.ts?fog=linear', hold: 1 },
		{ name: 'fog-thick', sketch: 'sketches/fog.ts?fog=linear&thick=2', hold: 1 },
		{ name: 'fog', sketch: 'sketches/fog.ts', hold: 1 },
	];
	const runs = plannedRuns(tests);
	const all = (test: string) => TIERS.map((tier) => `${tier}/${test}.png`);
	const real = tests.flatMap(({ name }) => all(name).map((file) => `chrome-real-gpu/${file}`));
	const software = [...all('fog-thick'), ...all('fog'), 'webgl2/fog-linear.png'].map(
		(file) => `chromium-swiftshader/${file}`,
	);

	it('are asked for in the real set alone', () => {
		expect(referenceFileProblems(runs, [...real, ...software])).toEqual([]);
		expect(referenceFileProblems(runs, [...real.slice(1), ...software])).toHaveLength(1);
	});

	it('fail in the software set, with the reason', () => {
		const file = 'chromium-swiftshader/webgpu/fog-linear.png';
		expect(referenceFileProblems(runs, [...real, ...software, file])).toEqual([
			`${file} is a picture that CI does not draw, as tests/lib/picture-plan.ts picks them. Delete it`,
		]);
	});

	it('leave the tier check its lighter scenes: those whose own entry adds a switch', () => {
		const lighter: ImageTest[] = [
			...tests,
			{ name: 'crowd', sketch: 'sketches/crowd.ts', hold: 1, swiftShaderSwitches: ['n=8'] },
		];
		expect([...lighterTests(plannedRuns(lighter))]).toEqual(['crowd']);
	});
});

describe('the plan of a new rendering feature', () => {
	const fog: ImageTest[] = [
		{ name: 'fog', sketch: 'sketches/fog.ts', hold: 1 },
		{ name: 'fog-linear', sketch: 'sketches/fog.ts?fog=linear&near=2', hold: 1 },
		{ name: 'fog-linear-plain', sketch: 'sketches/fog.ts?fog=linear', hold: 1 },
		{
			name: 'fog-again',
			sketch: 'sketches/fog.ts?fog=linear&later',
			hold: 1,
			reference: 'fog-linear-plain',
		},
	];
	const drawnOn = (tests: readonly ImageTest[], tier: Tier) => [...picturePlan(tests).drawn[tier]];

	it('draws a new scene on every tier with no other edit', () => {
		const tests = [...IMAGE_TESTS, { name: 'aurora-new', sketch: 'sketches/new.ts', hold: 1 }];
		const runs = drawnRuns(tests);
		for (const tier of TIERS) expect(draws(runs, 'aurora-new', tier), tier).toBe(true);
	});

	it('draws a new option of an old scene on every tier with no other edit', () => {
		const old = IMAGE_TESTS.find((test) => test.name === 'fog-volume-sun');
		if (!old || !('sketch' in old)) throw new Error('the manifest has no fog-volume-sun');
		const added = { ...old, name: 'fog-volume-new', sketch: `${old.sketch}&swirl=2` };
		const tests = [...IMAGE_TESTS, added];
		const runs = drawnRuns(tests);
		for (const tier of tiersOf(added)) expect(draws(runs, added.name, tier), tier).toBe(true);
		expect(gaps(tests)).toEqual([]);
	});

	it('takes the picture with the most new options first, then one without them', () => {
		expect(drawnOn(fog, 'webgl2')).toEqual(fog.map(({ name }) => name));
		// fog-linear shows what fog-linear-plain does. fog-again draws for its own option, and brings
		// fog-linear-plain, whose picture it must match.
		const picked = fog.slice(0, 3);
		expect(drawnOn(picked, 'webgpu')).toEqual(['fog-linear', 'fog']);
		expect(drawnOn(picked, 'compat')).toEqual(['fog-linear', 'fog']);
		expect(drawnOn(fog, 'compat')).toEqual(['fog-linear', 'fog-again', 'fog-linear-plain', 'fog']);
	});

	it('gives one plan for one manifest', () => {
		expect(picturePlan(IMAGE_TESTS)).toEqual(picturePlan([...IMAGE_TESTS]));
	});

	it('draws a borrowed picture on WebGPU where WebGL2 cannot, with the picture that it must match', () => {
		const tests: ImageTest[] = [
			...fog,
			{
				name: 'fog-indexed',
				sketch: 'sketches/fog.ts?fog=linear',
				hold: 1,
				tiers: ['webgpu', 'compat'],
				switches: ['instances=index'],
				reference: 'fog-linear-plain',
			},
			{
				name: 'fog-indexed-twice',
				sketch: 'sketches/fog.ts?fog=linear',
				hold: 1,
				tiers: ['webgpu', 'compat'],
				switches: ['instances=index'],
				reference: 'fog-linear-plain',
			},
		];
		expect(drawnOn(tests, 'webgpu').sort()).toEqual([
			'fog',
			'fog-again',
			'fog-indexed',
			'fog-indexed-twice',
			'fog-linear',
			'fog-linear-plain',
		]);
		// WebGPU draws both already, so compatibility mode draws one for its option.
		expect(drawnOn(tests, 'compat').sort()).toEqual([
			'fog',
			'fog-again',
			'fog-indexed',
			'fog-linear',
			'fog-linear-plain',
		]);
	});

	it('takes a value that turns an option off as a value of its own', () => {
		expect(optionsOf({ name: 'a', sketch: 's.ts?ao=off&bloom', hold: 0 })).toEqual([
			'ao=off',
			'bloom',
		]);
		const paint: ImageTest[] = [
			{ name: 'paint', sketch: 'sketches/paint.ts', hold: 1 },
			{ name: 'paint-plain', sketch: 'sketches/paint.ts?flakes=off', hold: 1 },
		];
		expect(drawnOn(paint, 'webgpu').sort()).toEqual(['paint', 'paint-plain']);
	});

	it("adds a test of the preset's own mode and keeps the pictures of the references' mode", () => {
		const glow: ImageTest[] = [
			{ name: 'glow', sketch: 'sketches/glow.ts', hold: 1 },
			{ name: 'glow-clear', sketch: 'sketches/glow.ts?clear', hold: 1, switches: ['alpha'] },
			{
				name: 'glow-clear-preset',
				sketch: 'sketches/glow.ts?clear',
				hold: 1,
				switches: ['alpha', 'antialias=preset'],
			},
		];
		expect(drawnOn(glow, 'webgpu').sort()).toEqual(['glow', 'glow-clear', 'glow-clear-preset']);
	});
});

describe('GPU occlusion culling on SwiftShader', () => {
	const cullingOff = (test: string) =>
		IMAGE_RUNS.filter((run) => run.test === test && run.tier === 'webgpu').map((run) =>
			runIn(run, SWIFTSHADER).path.includes('occlusion=off'),
		);

	it("stays as a user's page has it in one drawn picture of each scene, on WebGPU", () => {
		for (const [scene, tests] of scenes(IMAGE_TESTS)) {
			const drawn = tests.filter((test) => draws(DRAWN, test.name, 'webgpu'));
			if (drawn.length === 0 || drawn.some((test) => test.switches?.includes('occlusion=off')))
				continue;
			const kept = drawn.filter((test) => cullingOff(test.name).includes(false));
			expect(kept.length, scene).toBeGreaterThan(0);
			expect(
				kept.some((test) => test.reference === undefined) ||
					drawn.every((test) => test.reference !== undefined),
				scene,
			).toBe(true);
		}
	});

	it('is off in the other pictures, but for those that name it or record the words of a page', () => {
		const free = IMAGE_TESTS.filter(
			(test) => cullingOff(test.name).includes(false) && draws(DRAWN, test.name, 'webgpu'),
		).filter(
			(test) =>
				test.wordList === undefined && !test.switches?.some((s) => s.startsWith('occlusion=')),
		);
		expect(new Set(free.map(sceneFileOf)).size).toBe(free.length);
		for (const test of IMAGE_TESTS.filter((t) => t.switches?.includes('occlusion=on')))
			expect(cullingOff(test.name)).not.toContain(true);
	});

	it('takes no switch on a real GPU, nor on the tiers whose presets leave it off', () => {
		const names = (path: string) => path.includes('occlusion=off');
		for (const run of IMAGE_RUNS) {
			const own = byName.get(run.test)?.switches?.includes('occlusion=off') ?? false;
			expect(names(runIn(run, 'chrome-real-gpu').path)).toBe(own);
			if (run.tier !== 'webgpu') expect(names(runIn(run, SWIFTSHADER).path)).toBe(own);
		}
	});
});
