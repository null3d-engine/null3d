// Which of the manifest's pictures CI's software GPU draws. A real GPU and every device draw the
// whole matrix: each test on each of its tiers, in each of its thread modes. SwiftShader takes
// seconds for each picture, so CI draws there what one tier cannot show for another (D-523):
//   - WebGL2 draws every test in every thread mode. It shares neither its frame builder, nor its
//     shader text, nor its backend with the other two.
//   - WebGPU and compatibility mode draw enough tests of each scene that every option value of the
//     scene shows in a picture, and that every option is also absent from one. A test that borrows
//     another's picture counts like any other, because it may be the one test of a path that WebGL2
//     lacks, such as a switch rule of the levels in the culling shader.
// The plan reads the manifest alone, so a new test, a new option and a new scene get their
// pictures with no other edit.
import type { Tier } from '../../bench/lib/parity.ts';
import {
	CULLING_OFF,
	type ImageRun,
	type ImageTest,
	imageRuns,
	sceneFileOf,
	tiersOf,
} from './images.ts';

/** The tier that draws every test, and the tiers that draw a share of each scene's tests. */
const FULL_TIER: Tier = 'webgl2';
const SHARED_TIERS: readonly Tier[] = ['webgpu', 'compat'];

/**
 * Switches that change nothing on SwiftShader's WebGPU, which has no `shader-f16`: such a test draws
 * its base test's shaders there again (D-09). WebGL2 takes them as `mediump`.
 */
const WITHOUT_EFFECT: readonly string[] = ['half=on'];

/**
 * The switch of the tests that draw the anti-aliasing mode of the preset itself (D-556). Such a test
 * repeats another test's scene and options in another mode, so it joins that test's picture and
 * never takes its place.
 */
const PRESET_MODE_SWITCH = 'antialias=preset';

const nameOf = (option: string) => option.split('=')[0] as string;

/** True for a test whose switches set the same switch as `entry`, to any value. */
const namesSwitch = (test: ImageTest, entry: string) =>
	test.switches?.some((own) => nameOf(own) === nameOf(entry)) ?? false;

/**
 * The option values that a test names, in its page's or sketch's query and in its switches. A value
 * such as `off` is a value like any other: where an option is on by default, its picture alone shows
 * the scene without it.
 */
export function optionsOf(test: ImageTest): string[] {
	const query = ('sketch' in test ? test.sketch : test.page).split('?')[1] ?? '';
	return [...query.split('&'), ...(test.switches ?? [])].filter((option) => option !== '');
}

/** True for a test that keeps its own references, and does not borrow another test's. */
const drawsOwnPicture = (test: ImageTest) => test.reference === undefined;

/** The tests of each scene, by the page or sketch module that draws them, in the manifest's order. */
function scenesOf(tests: readonly ImageTest[]): ImageTest[][] {
	const scenes = new Map<string, ImageTest[]>();
	for (const test of tests) {
		const scene = sceneFileOf(test);
		scenes.set(scene, [...(scenes.get(scene) ?? []), test]);
	}
	return [...scenes.values()];
}

/** The options that some test of these names and this one does not, each as `without <name>`. */
function absencesIn(tests: readonly ImageTest[]): (test: ImageTest) => string[] {
	const names = new Set(tests.flatMap(optionsOf).map(nameOf));
	return (test) => {
		const own = new Set(optionsOf(test).map(nameOf));
		return [...names].filter((name) => !own.has(name)).map((name) => `without ${name}`);
	};
}

/**
 * The tests of one scene that a shared tier draws. The tests that must draw there come first. Then
 * the test that shows the most new option values joins them until every value shows, and the test
 * that shows the most new absences until every absence does. The first of equals in the manifest
 * wins, so one manifest always gives one plan. The tests of the preset's own mode join last, for the
 * values that the others leave.
 */
function sharedTierTests(scene: readonly ImageTest[], tier: Tier): ImageTest[] {
	const here = scene.filter(
		(test) =>
			tiersOf(test).includes(tier) &&
			!(
				tiersOf(test).includes(FULL_TIER) &&
				optionsOf(test).some((option) => WITHOUT_EFFECT.includes(option))
			),
	);
	const absences = absencesIn(here);
	// The first tier of a test that WebGL2 cannot draw is the one tier that surely draws it. The
	// first tier of a test that draws alike on every tier makes the reference of them all.
	const drawn = here.filter(
		(test) =>
			tiersOf(test)[0] === tier &&
			((test.sameOnEveryTier && drawsOwnPicture(test)) || !tiersOf(test).includes(FULL_TIER)),
	);
	const shown = new Set<string>();
	const show = (test: ImageTest) => {
		for (const entry of [...optionsOf(test), ...absences(test)]) shown.add(entry);
	};
	drawn.forEach(show);
	const others = here.filter((test) => !optionsOf(test).includes(PRESET_MODE_SWITCH));
	for (const candidates of [others, here])
		for (const entriesOf of [optionsOf, absences])
			while (true) {
				const added = (test: ImageTest) =>
					entriesOf(test).filter((entry) => !shown.has(entry)).length;
				const best = candidates.reduce<ImageTest | undefined>(
					(most, test) => (added(test) > (most ? added(most) : 0) ? test : most),
					undefined,
				);
				if (!best) break;
				drawn.push(best);
				show(best);
			}
	// A scene whose tests name no option has nothing to pick by, so its first test draws.
	return drawn.length > 0 ? drawn : here.slice(0, 1);
}

/** The tests that CI's software GPU draws, by tier, and those that keep GPU occlusion culling. */
export interface PicturePlan {
	drawn: Readonly<Record<Tier, ReadonlySet<string>>>;
	/** The tests whose WebGPU page keeps occlusion culling as its preset or its own switch sets it. */
	culled: ReadonlySet<string>;
}

/** Picks the pictures that CI's software GPU draws of these tests. */
export function picturePlan(tests: readonly ImageTest[]): PicturePlan {
	const byName = new Map(tests.map((test) => [test.name, test]));
	const scenes = scenesOf(tests);
	const drawn: Record<Tier, Set<string>> = {
		webgpu: new Set(),
		compat: new Set(),
		webgl2: new Set(
			tests.filter((test) => tiersOf(test).includes(FULL_TIER)).map(({ name }) => name),
		),
	};
	for (const tier of SHARED_TIERS)
		for (const test of scenes.flatMap((scene) => sharedTierTests(scene, tier))) {
			drawn[tier].add(test.name);
			// A borrowed picture needs its owner's, which only the owner can make.
			const owner = test.reference === undefined ? undefined : byName.get(test.reference);
			if (owner && !owner.sameOnEveryTier) drawn[tier].add(owner.name);
		}
	// Culling is what a desktop user gets, so one picture of each scene keeps it. So does a test that
	// names it, and a test that records the shader words which a user's page asks for.
	const culled = new Set(
		scenes.flatMap((scene) => {
			const here = scene.filter((test) => drawn.webgpu.has(test.name));
			const first = here.find(drawsOwnPicture) ?? here[0];
			return scene
				.filter(
					(test) => test === first || test.wordList !== undefined || namesSwitch(test, CULLING_OFF),
				)
				.map(({ name }) => name);
		}),
	);
	return { drawn, culled };
}

/**
 * True when CI's software GPU draws a run of a test that the plan draws on the run's tier. WebGPU
 * draws the test's first thread mode and the one without threads, whose frame builder lays out its
 * copies with no jobs. Compatibility mode draws the first. WebGL2 draws every mode, and so does the
 * first tier of a test that WebGL2 cannot draw.
 */
const drawsMode = (test: ImageTest, run: ImageRun) =>
	run.sameAs === undefined ||
	run.tier === FULL_TIER ||
	(run.tier === 'webgpu' && run.mode?.build === 'single') ||
	(!tiersOf(test).includes(FULL_TIER) && run.tier === tiersOf(test)[0]);

/**
 * Every run of these tests, as `imageRuns` lists them, each marked where CI's software GPU leaves it
 * out, and with the switch that draws it there without GPU occlusion culling.
 */
export function plannedRuns(tests: readonly ImageTest[]): ImageRun[] {
	const { drawn, culled } = picturePlan(tests);
	const byName = new Map(tests.map((test) => [test.name, test]));
	return imageRuns(tests).map((run) => {
		const test = byName.get(run.test) as ImageTest;
		const draws = drawn[run.tier].has(run.test) && drawsMode(test, run) && !test.notOnSwiftShader;
		const cullingOff = run.tier === 'webgpu' && !culled.has(run.test);
		return {
			...run,
			...(!draws && { notOnSwiftShader: true as const }),
			...(cullingOff && { swiftShaderSwitches: [...(run.swiftShaderSwitches ?? []), CULLING_OFF] }),
		};
	});
}
