// The image test harness. The manifest (tests/image/manifest.ts) lists the image tests, and this
// module turns each test into page loads, one per GPU tier and thread mode. It checks what each page
// publishes, and compares the page's image with the reference of the place that drew it.
//
// Playwright's runs in Chrome compare with the references of their environment. The device runner's
// runs in other browsers compare with the real-GPU references at a looser device tolerance, or with
// a device's own references where a test records that the device's GPU draws it differently. An
// image without a reference, or one that differs from its reference, becomes a candidate under
// test-results/images/, with its diff. Only the review step (tests/review-images.ts) turns a
// candidate into a reference. A run that asks for its drawings keeps every image that it drew
// under test-results/drawn/, whether the image matched its reference or not, so a reference can
// come from a shard that passed.
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
	namesAntialias,
	REFERENCE_ANTIALIAS_SWITCH,
	REFERENCE_PRESET_SWITCH,
	type RgbaImage,
	TIERS,
	type Tier,
} from '../../bench/lib/parity.ts';
import { ENVIRONMENTS, type Environment } from '../../packages/cli/src/browser.js';
import {
	ANY_MEAN_DIFFERENCE,
	type Comparison,
	compareImages,
	excesses,
	levels,
	percent,
	TOLERANCE,
	type Tolerance,
	withinTolerance,
} from '../../packages/cli/src/compare.js';
import { REPORTED_TIERS } from '../../packages/cli/src/page.js';
import { readPng, writePng } from '../../packages/cli/src/png.js';
import { readWordList } from '../../packages/cli/src/shader-words.js';
import {
	ENGINE_MODES,
	type EngineMode,
	type EngineModeName,
	modeProblems,
	type ReportedMode,
} from './engine-checks.ts';
import { lostDrawProblems } from './lost-draws.ts';
import { type ItemResult, slug } from './runs.ts';
import { REPO_ROOT } from './server.ts';
import { type TierDifference, tierDifferenceProblems } from './tier-differences.ts';

// Each environment keeps a full set of references, one folder each: Chromium on SwiftShader, the
// software GPU that CI draws with, and Chrome on the real GPU of a Mac that makes the references.
// The two differ at object edges.
// The tolerance against the references of the place that drew an image is the command-line
// tool's, so a project's image tests judge images as the engine's own do.
export {
	ENVIRONMENTS,
	type Environment,
	REPORTED_TIERS,
	readPng,
	TIERS,
	type Tier,
	TOLERANCE,
	type Tolerance,
	writePng,
};

/** The environment whose references other browsers and devices compare with. */
export const REAL_GPU: Environment = 'chrome-real-gpu';

/** The software environment: CI's Linux SwiftShader draws and judges its set. */
export const SWIFTSHADER: Environment = 'chromium-swiftshader';

/**
 * The tolerance of other browsers and devices against the real-GPU references, for GPUs that
 * rasterize edges a little differently. SwiftShader differs from a Mac's GPU in up to 0.35% of
 * S1's pixels, at box edges. Safari and Firefox on a Mac draw Chrome's images there. A test whose
 * scene covers little of its frame records a tighter tolerance, so a frame that lost it still fails.
 * The mean difference has no bound here yet: no device run has measured how far another GPU's
 * drawing sits from a Mac's on average, and a run on a Mac's GPU catches a shift of its references.
 */
export const DEVICE_TOLERANCE: Tolerance = {
	...TOLERANCE,
	maxDiffRatio: 0.005,
	maxMeanDifference: ANY_MEAN_DIFFERENCE,
};

/**
 * The GPU tiers of each device that lacks some, by the device's name in its runners' names. A device
 * draws only these tiers, so it keeps references only on them. The Galaxy S24+ has no WebGPU.
 */
const DEVICE_TIERS: Readonly<Record<string, readonly Tier[]>> = {
	'sm-s926b': ['webgl2'],
};

/**
 * Devices whose GPU draws as another device's does, so they compare with that device's references
 * and keep none of their own. The Galaxy S24 has the S24+'s Xclipse 940.
 */
const SHARED_REFERENCES: Readonly<Record<string, string>> = { 'sm-s921b': 'sm-s926b' };

/** The device whose references a device keeps or shares. */
const referenceDevice = (device: string) => SHARED_REFERENCES[device] ?? device;

/** True when a device draws on a tier: on each tier, unless the table of device tiers lists fewer. */
export const drawsTier = (device: string, tier: Tier) =>
	DEVICE_TIERS[referenceDevice(device)]?.includes(tier) ?? true;

/** The size of a sketch test's image, unless its entry gives another. */
export const SKETCH_SIZE = [320, 180] as const;

/**
 * How long a page may take to publish its image, unless its entry gives another time. CI's software
 * GPU compiles a custom shader's pipelines for WebGPU on its CPU: a page that takes 18.5 seconds on
 * a passing run can give no result within 30 on a slower runner.
 */
const TIMEOUT_SECONDS = 60;

/** The page that draws each sketch test. */
export const IMAGE_PAGE = '/tests/pages/image.html';

/** Settings that every kind of image test takes. */
interface ImageTestSettings {
	/** The test's name, which names its reference images: lowercase words joined by dashes. */
	name: string;
	/** The GPU tiers the test draws on; all three unless it lists fewer. */
	tiers?: readonly Tier[];
	/** Page switches besides the tier, the thread mode and the hold time, such as 'uploads=copy'. */
	switches?: readonly string[];
	/**
	 * Another test whose references this one must match: the same scene drawn another way, such as
	 * with another switch. The other test alone makes those references.
	 */
	reference?: string;
	/**
	 * Another test of the same scene whose reference is the same picture as this test's. The check
	 * that two tests of one scene draw differently passes over the pair: a copy of a test that
	 * draws its image and keeps its own references says so here. A test that must draw another
	 * test's image borrows them with `reference` instead.
	 */
	samePicture?: string;
	/** True when every tier must draw the image of the first tier listed, which alone has references. */
	sameOnEveryTier?: boolean;
	/** Values that fields of the page's result must have, besides the image. */
	expect?: Readonly<Record<string, unknown>>;
	/** How far the image may stray from the references of the place that drew it. */
	tolerance?: Partial<Tolerance>;
	/**
	 * How far an image drawn on SwiftShader may stray from SwiftShader's references, on top of
	 * `tolerance`, for a scene that the software GPU rounds differently on different machines.
	 */
	swiftShaderTolerance?: Partial<Tolerance>;
	/**
	 * The most pixels, by tier, in which a thread mode's picture may differ from the first mode's, and
	 * then by one level of a color alone. On every other tier the modes draw the same bytes. The
	 * test's comment says why its scene needs it and gives the measured spread.
	 */
	modeRounding?: Partial<Record<Tier, number>>;
	/** How far an image from another browser or device may stray from the real-GPU references. */
	deviceTolerance?: Partial<Tolerance>;
	/**
	 * How far an Apple GPU's drawing without multisampling may differ, on each tier and with each
	 * anti-aliasing mode that the frames drew with, between thread modes and from a reference. Such
	 * a GPU shades neighbouring small triangles of one draw in shared 2x2 groups and switches between
	 * a few ways to group them, so a scene of many small triangles lands on one of a few exact
	 * pictures. Each bound is the test's own measured worst case with a small margin (D-499); a tier
	 * and mode without one must match exactly.
	 */
	freeGrouping?: FreeGrouping;
	/**
	 * How far a device's own drawing may stray from the reference that the device keeps, on top of
	 * `tolerance`, for a rasterizer whose rounding differs between the machines of that device's
	 * class. The test's comment gives the measured spread and names the run that showed it.
	 */
	deviceReferenceTolerance?: Partial<Tolerance>;
	/**
	 * Browsers that cannot draw this test's picture, by the name the device record gives, such as
	 * `Firefox`. The test's own comment says why and names the run that showed it. A run on such a
	 * browser skips the picture and reports the skip, so one browser's rasteriser limit does not
	 * read as the engine's fault.
	 */
	without?: readonly string[];
	/** Devices whose GPU draws the test differently, which keep their own references, such as 'ipad'. */
	devices?: readonly string[];
	/**
	 * Other accepted drawings of this test in one place, beside its primary reference. A device
	 * whose rasterizer puts a sample on an exact tie can draw the scene two ways, and each way
	 * repeats byte for byte. Each drawing names its place, tier, reason and digest, and must differ
	 * from the primary only outside the image's end rows and columns, where the FXAA corner's fringe
	 * shows. At most one.
	 */
	otherDrawings?: readonly OtherDrawing[];
	/** How long a page may take to publish its image, in seconds; 60 unless the entry gives another. */
	timeoutSeconds?: number;
	/**
	 * The seconds that the runner waits for the page's first result, for a page that sets its own
	 * budget above the runner's silence cap.
	 */
	quietSeconds?: number;
	/**
	 * Page switches that only the runs on SwiftShader add, after the others: a lighter load for a
	 * scene that the software GPU draws too slowly in full on CI's machines. The SwiftShader references
	 * show the scene with these switches, and every other place draws it in full.
	 */
	swiftShaderSwitches?: readonly string[];
	/**
	 * True when CI's software GPU skips this test's pictures altogether, as the owner ruled for the
	 * heavy showcase demos: their scenes cost too much on a software GPU, while the smaller demos
	 * cover the engine's features. Every other environment, including the real GPU, still draws
	 * them, and only their real-GPU references remain.
	 */
	notOnSwiftShader?: true;
	/**
	 * The shader list, from the repository root, that a narrowed build of the page ships with. The
	 * run records the permutation words that the page asks for and fails on each one that the list
	 * lacks, since a build with that list draws without it.
	 */
	wordList?: string;
	/**
	 * An error that the page puts on the console on purpose, as a part of its text. Each run of the
	 * test fails when that error does not come, and any other error fails it as usual.
	 */
	reports?: string;
}

/**
 * Another accepted drawing of a test in one place, beside its primary reference. It is a complete
 * drawing, not a wider tolerance: the run still compares within the test's own tolerance.
 */
export interface OtherDrawing {
	/** The place that keeps it: an environment of Playwright's runs, or a device the test lists. */
	place: string;
	/** The tier it draws, which must be a tier whose references the test keeps. */
	tier: Tier;
	/** The file, from the folder of references: the primary's own folder. */
	file: string;
	/** The file's SHA-256, so the accepted picture cannot drift unrecorded. */
	sha256: string;
	/** Why the place draws this picture as well as the primary. */
	reason: string;
}

/** A sketch that the image page draws in the engine's hold mode. */
export interface SketchTest extends ImageTestSettings {
	/** The sketch module, from the repository root. A query after its path reaches the sketch. */
	sketch: string;
	/** The sketch time to hold at, in seconds. */
	hold: number;
	/** The image's size in pixels, [width, height]; 320 x 180 unless the entry gives another. */
	size?: readonly [number, number];
	/** The thread modes to draw in; pipelined unless the entry lists others. */
	modes?: readonly EngineModeName[];
}

/** A test page that draws and publishes an image itself. */
export interface PageTest extends ImageTestSettings {
	/** The page, from the repository root. */
	page: string;
	/** The size in pixels, [width, height], of the image that the page publishes. */
	size: readonly [number, number];
	/** The sketch time that the page holds at, for a page that starts the engine in hold mode. */
	hold?: number;
	/** The thread modes, for a page that starts the engine; none for a page that draws without it. */
	modes?: readonly EngineModeName[];
}

export type ImageTest = SketchTest | PageTest;

/** Every thread mode's name, for a test that draws in all of them. */
export const ALL_MODES: readonly EngineModeName[] = ENGINE_MODES.map(({ name }) => name);

/** One page load of an image test, with everything that judging its result needs. */
export interface ImageRun {
	/** A name for the run that is unique in the manifest: the test, the tier and the mode. */
	id: string;
	/** The test's name. */
	test: string;
	tier: Tier;
	/** The thread mode, for a page that starts the engine. */
	mode?: EngineMode;
	/** The page with its switches, from the server's root. */
	path: string;
	/** The scene that the test draws: its page or sketch module, without the query. */
	scene: string;
	timeoutSeconds: number;
	/**
	 * The seconds that the runner waits for the page's first result, when the runner's own cap is
	 * shorter: a heavy scene on a software renderer draws its first frame after the cap. The page's
	 * own limit still applies, and the command that runs it gives the same value.
	 */
	quietSeconds?: number;
	size: readonly [number, number];
	/** The sketch time the engine must hold at. */
	hold?: number;
	expect: Readonly<Record<string, unknown>>;
	/** Whose references the run compares with: the test and the tier that make them. */
	reference: { test: string; tier: Tier; devices: readonly string[] };
	/** The most pixels that may differ by one level from the first thread mode's picture. */
	modeRounding?: number;
	/** The other accepted drawings that the test records, from its own manifest entry. */
	otherDrawings?: readonly OtherDrawing[];
	/** The browsers that cannot draw this picture, as ImageTest.without names them. */
	without?: readonly string[];
	/** Another test of the same scene whose reference is the same picture as this run's. */
	samePicture?: string;
	/**
	 * The command that makes this run's reference, for a run that the image page does not draw, such
	 * as one that the command-line tool makes. `{ci}` becomes `CI=1 ` where the place draws on
	 * SwiftShader. Without it, the command is the image tests' own.
	 */
	make?: string;
	tolerance: Tolerance;
	/** The tolerance against SwiftShader's references, where it differs from `tolerance`. */
	swiftShaderTolerance?: Tolerance;
	deviceTolerance: Tolerance;
	/** The test's bounds of free pixel grouping on the run's tier, by anti-aliasing mode. */
	freeGrouping?: FreeGroupingModes;
	/** The tolerance against a device's own reference, where the test measures one. */
	deviceReferenceTolerance?: Tolerance;
	/** The run of the test's first mode on the same tier, whose pixels every other mode must match. */
	sameAs?: string;
	/** The switches that the run adds on SwiftShader alone, as `runIn` adds them. */
	swiftShaderSwitches?: readonly string[];
	/** True when CI's software GPU leaves the run out, as `plannedRuns` in picture-plan.ts decides. */
	notOnSwiftShader?: true;
	/** The shader list that must hold every word the page asks for, as ImageTest.wordList names it. */
	wordList?: string;
	/** The error that the page reports on purpose, as ImageTest.reports gives it. */
	reports?: string;
}

/** The tiers a test draws on. */
export const tiersOf = (test: ImageTest): readonly Tier[] => test.tiers ?? TIERS;

const sizeOf = (test: ImageTest) => test.size ?? SKETCH_SIZE;

/**
 * The scene that a test draws: a page test's page, or a sketch test's sketch module without the
 * query that picks its scene. Tests of one scene differ only by their switches.
 */
export const sceneFileOf = (test: ImageTest): string =>
	('sketch' in test ? test.sketch : test.page).split('?')[0] as string;

/** A test's thread modes: pipelined for a sketch unless it lists others, and none for a bare page. */
function modesOf(test: ImageTest): readonly (EngineMode | undefined)[] {
	const names = test.modes ?? ('sketch' in test ? ['pipelined'] : []);
	if (names.length === 0) return [undefined];
	return names.map((name) => ENGINE_MODES.find((mode) => mode.name === name) as EngineMode);
}

/**
 * The switch that makes every run's page publish the digests of what the engine handed the GPU, which
 * each thread mode must match byte for byte (`digestProblems`).
 */
export const DIGEST_SWITCH = 'digest=on';

/** A switch value with the characters that would end it escaped. Slashes stay, for easy reading. */
const switchValue = (value: string) => encodeURIComponent(value).replaceAll('%2F', '/');

/**
 * The page of one run, with its switches, at the references' preset and anti-aliasing mode unless
 * the test names its own. A sketch test's sketch comes last, as the longest switch.
 */
function pathOf(test: ImageTest, tier: Tier, mode: EngineMode | undefined): string {
	const [width, height] = sizeOf(test);
	const ownSwitches = test.switches ?? [];
	const switches = [
		`gpu=${tier}`,
		mode?.query,
		test.hold === undefined ? undefined : `hold=${test.hold}`,
		ownSwitches.some((entry) => entry.startsWith('preset=')) ? undefined : REFERENCE_PRESET_SWITCH,
		// The image page draws its sketches with the references' mode of its own accord, and it leaves
		// a page at Low its preset's mode, as this does.
		'sketch' in test || ownSwitches.includes('preset=low') || namesAntialias(ownSwitches.join('&'))
			? undefined
			: REFERENCE_ANTIALIAS_SWITCH,
		...ownSwitches,
		test.wordList === undefined ? undefined : 'permutations=record',
		DIGEST_SWITCH,
		...('sketch' in test
			? [`size=${width}x${height}`, `sketch=${switchValue(`/${test.sketch}`)}`]
			: []),
	].filter(Boolean);
	return `${'sketch' in test ? IMAGE_PAGE : `/${test.page}`}?${switches.join('&')}`;
}

/** The switch that skips GPU occlusion culling, whose pipelines take SwiftShader 5 seconds a page. */
export const CULLING_OFF = 'occlusion=off';

/** The switches that a page may get on SwiftShader with no word in its test's entry. */
const FLAT_SKY = 'cloudSteps=0';
const SHARED_SOFTWARE_SWITCHES: readonly string[] = [FLAT_SKY, CULLING_OFF];

/**
 * The switches that CI's software renderer draws a test's page with. The software GPU cannot afford
 * the sky's volumetric tier on every page that shows a sky, so a page that sets no step count of its
 * own draws the flat layer there. The tier's own tests set theirs, and keep the march on every path.
 */
function swiftShaderSwitchesOf(test: ImageTest): readonly string[] {
	const nothing = test.swiftShaderSwitches ?? [];
	const namesCloudSteps = [...(test.switches ?? []), ...nothing].some((entry) =>
		entry.startsWith('cloudSteps='),
	);
	return namesCloudSteps ? nothing : [...nothing, FLAT_SKY];
}

/**
 * The tests of these runs that draw a lighter scene on SwiftShader than elsewhere: those whose own
 * entry adds switches there, beyond the ones that every page gets.
 */
export const lighterTests = (runs: readonly ImageRun[]): Set<string> =>
	new Set(
		runs
			.filter((run) =>
				run.swiftShaderSwitches?.some((entry) => !SHARED_SOFTWARE_SWITCHES.includes(entry)),
			)
			.map((run) => run.test),
	);

/**
 * The problems of a run whose page asked for permutation words that its shader list lacks: one for
 * each such word, which names the list and the command that records it again. A page that recorded
 * no word fails, because a recording that collected nothing judged nothing.
 */
export function unlistedWordProblems(
	wordList: string,
	asked: readonly number[],
	listed: readonly number[],
): string[] {
	if (asked.length === 0)
		return [
			`the page recorded no permutation words, so the check against ${wordList} judged nothing. A held page records once its held frame has drawn.`,
		];
	const held = new Set(listed.map((word) => word >>> 0));
	return asked
		.filter((word) => !held.has(word >>> 0))
		.map(
			(word) =>
				`the page asks for the permutation word 0x${(word >>> 0).toString(16).padStart(8, '0')}, which ${wordList} lacks, so a build with that list draws without it. Record the list again, as .dev/examples.md says under "The examples' shader list".`,
		);
}

/**
 * What is wrong with the errors that a run's page reported: every error, apart from the one that the
 * run reports on purpose, and that one when it did not come.
 */
export function reportProblems(errors: readonly string[], reports: string | undefined): string[] {
	if (reports === undefined) return [...errors];
	const others = errors.filter((error) => !error.includes(reports));
	return others.length < errors.length
		? others
		: [...others, `the page did not report the error that its test expects: ${reports}`];
}

/**
 * The words of the shader list that a run names, from the repository root, whatever folder the
 * tests run in. Throws when the list is missing, since an empty list would fail every word, and a
 * reader that took a missing file for an empty list would hide the wrong path.
 */
export function runWordList(wordList: string): number[] {
	const file = join(REPO_ROOT, wordList);
	if (!existsSync(file)) throw new Error(`the shader list ${wordList} is not in the repository`);
	return readWordList(file);
}

/**
 * Every run of these tests: each test on each of its tiers, in each of its thread modes. Throws when
 * a test compares with the references of a test that the list lacks.
 */
export function imageRuns(tests: readonly ImageTest[]): ImageRun[] {
	const byName = new Map(tests.map((test) => [test.name, test]));
	return tests.flatMap((test) => {
		const owner = test.reference === undefined ? test : byName.get(test.reference);
		if (!owner)
			throw new Error(
				`${test.name} compares with the references of ${test.reference}, which the manifest lacks`,
			);
		return tiersOf(test).flatMap((tier) => {
			const modes = modesOf(test);
			const idOf = (mode: EngineMode | undefined) =>
				[test.name, tier, mode && slug(mode.name)].filter(Boolean).join('-');
			return modes.map((mode, index) => ({
				id: idOf(mode),
				test: test.name,
				tier,
				...(mode && { mode }),
				path: pathOf(test, tier, mode),
				scene: sceneFileOf(test),
				timeoutSeconds: test.timeoutSeconds ?? TIMEOUT_SECONDS,
				...(test.quietSeconds !== undefined && { quietSeconds: test.quietSeconds }),
				size: sizeOf(test),
				...(test.hold !== undefined && { hold: test.hold }),
				expect: test.expect ?? {},
				reference: {
					test: owner.name,
					tier: owner.sameOnEveryTier ? (tiersOf(owner)[0] as Tier) : tier,
					devices: owner.devices ?? [],
				},
				...(test.modeRounding?.[tier] && { modeRounding: test.modeRounding[tier] }),
				...(owner.otherDrawings && { otherDrawings: owner.otherDrawings }),
				tolerance: { ...TOLERANCE, ...test.tolerance },
				...(test.samePicture && { samePicture: test.samePicture }),
				...(test.swiftShaderTolerance && {
					swiftShaderTolerance: { ...TOLERANCE, ...test.tolerance, ...test.swiftShaderTolerance },
				}),
				deviceTolerance: { ...DEVICE_TOLERANCE, ...test.deviceTolerance },
				...(test.freeGrouping?.[tier] && { freeGrouping: test.freeGrouping[tier] }),
				...(test.deviceReferenceTolerance && {
					deviceReferenceTolerance: {
						...TOLERANCE,
						...test.tolerance,
						...test.deviceReferenceTolerance,
					},
				}),
				...(test.without && { without: test.without }),
				...(index > 0 && { sameAs: idOf(modes[0]) }),
				swiftShaderSwitches: swiftShaderSwitchesOf(test),
				...(test.notOnSwiftShader && { notOnSwiftShader: test.notOnSwiftShader }),
				...(test.wordList !== undefined && { wordList: test.wordList }),
				...(test.reports !== undefined && { reports: test.reports }),
			}));
		});
	});
}

/** Where the scenes of the engine's own feature tests live: the test pages and their sketches. */
const TEST_SCENES = 'tests/pages/';

/** The names of a run's switches, its sketch's own among them, in order, without their values. */
function switchNames({ path }: ImageRun): string {
	const { searchParams } = new URL(path, 'http://localhost');
	const sketch = searchParams.get('sketch') ?? '';
	const own = new URLSearchParams(sketch.split('?')[1] ?? '');
	return [...searchParams.keys(), ...[...own.keys()].map((name) => `sketch ${name}`)]
		.sort()
		.join(' ');
}

/**
 * The runs that show each feature scene's code on WebGL2 once, for a browser that CI cannot give
 * the time to draw every picture: one run for each scene of the test pages and each set of switches
 * that its tests name, whatever their values. Each is a test's first thread mode with a reference of
 * its own, since another mode, and a test that borrows a reference, must give the picture of a run
 * that is here or that Chrome draws. The demos and the benchmark scenes show features that the test
 * pages' scenes draw, at several times the cost, so they stay out. It reads the runs alone: a new
 * scene, or a new switch on one, adds its picture by itself.
 */
export function pictureCover(runs: readonly ImageRun[]): ImageRun[] {
	const seen = new Set<string>();
	return runs.filter((run) => {
		const own = run.sameAs === undefined && run.reference.test === run.test;
		if (run.tier !== 'webgl2' || !own || !run.scene.startsWith(TEST_SCENES)) return false;
		const key = `${run.scene} ${switchNames(run)}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * A run as an environment draws it: on SwiftShader, with its SwiftShader switches. A switch that the
 * page already has, such as the references' preset, takes its new value; the others go after the rest.
 * A switch that begins `sketch:` sets a parameter of the sketch's own address instead, so one scene
 * can draw a lighter load there. A switch that sets the picture's size also changes the run's size.
 */
export const runIn = (run: ImageRun, environment: Environment): ImageRun => {
	if (environment !== SWIFTSHADER || !run.swiftShaderSwitches) return run;
	const path = run.swiftShaderSwitches.reduce(withSwitch, run.path);
	const match = /[?&]size=(\d+)x(\d+)(?=&|$)/.exec(path);
	return {
		...run,
		path,
		...(match && { size: [Number(match[1]), Number(match[2])] as const }),
	};
};

/** Whether an environment draws a run: the software GPU leaves out what the picture plan does. */
export const drawsIn = (run: ImageRun, environment: Environment): boolean =>
	!(run.notOnSwiftShader && environment === SWIFTSHADER);

/** The start of a switch that sets a parameter of the sketch's own address, as `casters=plain`. */
const SKETCH_SWITCH = 'sketch:';

/** A page's address with a switch set: in place when the address has it, and else added at the end. */
function withSwitch(path: string, entry: string): string {
	if (entry.startsWith(SKETCH_SWITCH))
		return withSketchSwitch(path, entry.slice(SKETCH_SWITCH.length));
	const name = entry.split('=')[0] as string;
	const existing = new RegExp(`([?&])${name}(=[^&]*)?(?=&|$)`);
	return existing.test(path) ? path.replace(existing, `$1${entry}`) : `${path}&${entry}`;
}

/** A page's address with `entry` set in its sketch's own query, as a sketch's `?view=` switch. */
function withSketchSwitch(path: string, entry: string): string {
	const field = /([?&]sketch=)([^&]*)/.exec(path);
	if (!field) return path;
	const address = decodeURIComponent(field[2] as string);
	const queryAt = address.indexOf('?');
	const file = queryAt < 0 ? address : address.slice(0, queryAt);
	const query = new URLSearchParams(queryAt < 0 ? '' : address.slice(queryAt + 1));
	const equals = entry.indexOf('=');
	if (equals < 0) query.set(entry, '');
	else query.set(entry.slice(0, equals), entry.slice(equals + 1));
	const sketch = `${file}?${query.toString()}`;
	return path.replace(field[0], `${field[1]}${switchValue(sketch)}`);
}

/** Names that become folders and files: lowercase words joined by dashes. */
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * What is wrong with a list of image tests: names that are not unique or not plain, empty or
 * repeated tiers and modes, bad sizes and hold times, and references to tests that cannot supply
 * them. `exists` says whether a file exists, from the repository root.
 */
export function manifestProblems(
	tests: readonly ImageTest[],
	exists: (file: string) => boolean = (file) => existsSync(join(REPO_ROOT, file)),
): string[] {
	const problems: string[] = [];
	const byName = new Map<string, ImageTest>();
	for (const test of tests) {
		const { name } = test;
		if (byName.has(name)) problems.push(`two tests are named ${name}`);
		else byName.set(name, test);
		if (!NAME.test(name)) problems.push(`${name}: use lowercase words joined by dashes`);
		const tiers = tiersOf(test);
		if (tiers.length === 0 || new Set(tiers).size !== tiers.length)
			problems.push(`${name}: list each tier once, and at least one`);
		if (test.modes && new Set(test.modes).size !== test.modes.length)
			problems.push(`${name}: list each thread mode once`);
		if ('sketch' in test && test.modes?.length === 0)
			problems.push(`${name}: a sketch draws in at least one thread mode`);
		const [width, height] = sizeOf(test);
		if (!(Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0))
			problems.push(`${name}: the size must be whole pixels, not ${width} x ${height}`);
		if (test.hold !== undefined && !(test.hold >= 0 && test.hold <= 600))
			problems.push(`${name}: hold at 0 to 600 seconds, not ${test.hold}`);
		const file = ('sketch' in test ? test.sketch : test.page).split('?')[0] as string;
		if (!exists(file)) problems.push(`${name}: ${file} does not exist`);
		for (const device of test.devices ?? [])
			if (!NAME.test(device))
				problems.push(`${name}: the device ${device} is not a runner's device`);
	}
	for (const test of tests) {
		if (test.reference === undefined) continue;
		const owner = byName.get(test.reference);
		if (!owner || owner === test) {
			problems.push(`${test.name}: the reference ${test.reference} must name another test`);
			continue;
		}
		if (owner.reference !== undefined) {
			problems.push(`${test.name}: ${owner.name} borrows its references, so it cannot lend them`);
			continue;
		}
		if (sizeOf(owner).join('x') !== sizeOf(test).join('x'))
			problems.push(`${test.name}: its size differs from ${owner.name}'s`);
		const drawn = owner.sameOnEveryTier ? [] : tiersOf(test);
		for (const tier of drawn.filter((tier) => !tiersOf(owner).includes(tier)))
			problems.push(`${test.name}: ${owner.name} has no references on ${tier}`);
	}
	for (const test of tests) {
		if (test.samePicture === undefined) continue;
		const other = byName.get(test.samePicture);
		if (!other || other === test) {
			problems.push(`${test.name}: the samePicture ${test.samePicture} must name another test`);
			continue;
		}
		if (sceneFileOf(other) !== sceneFileOf(test))
			problems.push(
				`${test.name}: it shares a picture with ${other.name}, which draws another scene`,
			);
	}
	return problems;
}

/**
 * Where an image was drawn: in an environment of Playwright's runs, or by a runner of the device
 * runner, such as mac-safari on the device mac.
 */
export type Place = { environment: Environment } | { runner: string; device: string };

/** The folder name of the place that drew an image: its environment, or its runner. */
export const drawnIn = (place: Place) =>
	'environment' in place ? place.environment : place.runner;

/** The reference that a run's image compares with in a place. */
export interface Reference {
	/** The primary file, from the folder of references. */
	file: string;
	/** The other accepted drawings of this place, each a complete picture, beside the primary. */
	others: readonly string[];
	tolerance: Tolerance;
	/** Why an image from this place cannot become this reference; absent when it can. */
	fixed?: string;
}

/** The name that a place takes in the manifest: its environment, or its device. */
const placeName = (place: Place) => ('environment' in place ? place.environment : place.device);

/**
 * The other accepted drawings that a test records for a place, from the folder of the set that drew
 * them. A device that compares with the real-GPU set has none of its own.
 */
function othersOf(run: ImageRun, place: Place, own: boolean, set: string): readonly string[] {
	if (!own) return [];
	const name = placeName(place);
	const shared = 'environment' in place ? name : referenceDevice(name);
	const tier = run.reference.tier;
	return (run.otherDrawings ?? [])
		.filter(
			(drawing) =>
				(drawing.place === name || drawing.place === shared) &&
				drawing.tier === tier &&
				drawing.file.startsWith(`${set}/`),
		)
		.map((drawing) => drawing.file);
}

/**
 * The reference a run's image compares with where it was drawn. An environment compares with its
 * own references. A device compares with its own references where the test records it, and with
 * the real-GPU references at the device tolerance elsewhere. A place that records another accepted
 * drawing compares with that too.
 */
export function referenceOf(run: ImageRun, place: Place): Reference {
	const own = 'environment' in place || run.reference.devices.includes(place.device);
	const set =
		'environment' in place ? place.environment : own ? referenceDevice(place.device) : REAL_GPU;
	const file = `${set}/${run.reference.tier}/${run.reference.test}.png`;
	const others = othersOf(run, place, own, set);
	const ownTolerance =
		('environment' in place && place.environment === 'chromium-swiftshader'
			? run.swiftShaderTolerance
			: undefined) ?? run.tolerance;
	// The mean bound comes from a spread measured between two runs. Only the two environments and
	// a device that records its own spread have one (D-465).
	const borrowed = run.reference.test !== run.test || run.reference.tier !== run.tier;
	let tolerance: Tolerance;
	if (own && !('device' in place)) {
		tolerance = borrowed
			? {
					...ownTolerance,
					maxMeanDifference: Math.max(ownTolerance.maxMeanDifference, BORROWED_MEAN_DIFFERENCE),
				}
			: ownTolerance;
	} else if (own) {
		// A device's own reference takes the spread that the test measured between the machines of
		// that device's class. A test that measured none keeps the device's unbounded mean.
		tolerance = {
			...ownTolerance,
			...run.deviceReferenceTolerance,
			maxMeanDifference:
				run.deviceReferenceTolerance?.maxMeanDifference ?? run.deviceTolerance.maxMeanDifference,
		};
	} else {
		tolerance = run.deviceTolerance;
	}
	const reference = { file, others, tolerance };
	if (!own && 'device' in place)
		return {
			...reference,
			fixed: `other browsers and devices compare with the real-GPU references. If the GPU of ${place.device} draws ${run.test} another way, add '${place.device}' to the test's devices in tests/image/manifest.ts, and its next run saves this device's own reference`,
		};
	if (run.reference.test !== run.test)
		return {
			...reference,
			fixed: `${run.test} must draw the image of ${run.reference.test}, which alone makes this reference`,
		};
	if (run.reference.tier !== run.tier)
		return {
			...reference,
			fixed: `every tier must draw the image of ${run.reference.tier}, which alone makes this reference`,
		};
	return reference;
}

/**
 * The places whose references a run needs: each environment that draws it, and each device that
 * keeps its own references of the test and draws on the run's tier. Other browsers and
 * devices compare with the real-GPU set, which its environment needs already.
 */
function placesNeeding(run: ImageRun): Place[] {
	return [
		...ENVIRONMENTS.filter((environment) => drawsIn(run, environment)).map((environment) => ({
			environment,
		})),
		...run.reference.devices
			.filter((device) => drawsTier(device, run.tier))
			.map((device) => ({ runner: device, device })),
	];
}

/** The commands that make a missing reference, as the guide to image tests gives them. */
function makeCommand(run: ImageRun, place: Place): string {
	const { test, tier } = run.reference;
	const accept = `bun run images:review --accept ${test}`;
	if ('device' in place)
		return `run the checks plan on ${place.device} (.dev/devices.md), then ${accept}`;
	const ci = place.environment === REAL_GPU ? '' : 'CI=1 ';
	if (run.make) return run.make.replace('{ci}', ci);
	return `${ci}bun run test:images -g "${test} on ${tier}", then ${accept}`;
}

/**
 * The command that makes a missing other drawing. The review accepts a drawing as its place's
 * primary reference, never as another drawing, so the candidate is copied beside the primary.
 */
function makeOtherCommand(run: ImageRun, place: Place, file: string): string {
	const { test, tier } = run.reference;
	if ('device' in place)
		return `run the checks plan on ${place.device} (.dev/devices.md), then copy ${test}'s candidate to ${file}`;
	const ci = place.environment === REAL_GPU ? '' : 'CI=1 ';
	return `${ci}bun run test:images -g "${test} on ${tier}", then copy ${test}'s candidate to ${file}`;
}

/** Each reference that a run needs, with the place that drew it: its primary first, then its others. */
function* neededReferences(run: ImageRun): Generator<{ place: Place; file: string }> {
	for (const place of placesNeeding(run)) {
		const reference = referenceOf(run, place);
		for (const file of [reference.file, ...reference.others]) yield { place, file };
	}
}

/**
 * What is wrong with the references on disk, without a browser: the missing and the unused files
 * and the pictures that two tests of one scene share or that would pass as each other, and the
 * SwiftShader pictures that stray from the real GPU's, with the count of files that it read. The
 * unit check (`bun run check`) and the report of every fixed limit (`bun run limits`) both call it,
 * so the two can never disagree about the reference set.
 */
export function referenceProblemsOnDisk(
	runs: readonly ImageRun[],
	closes: readonly ClosePictures[],
	differences: readonly TierDifference[],
): {
	files: number;
	problems: string[];
} {
	const files = readdirSync(HARNESS_DIRS.references, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(HARNESS_DIRS.references, `${entry.parentPath}/${entry.name}`));
	const picture = recentPictures();
	return {
		files: files.length,
		problems: [
			...referenceFileProblems(runs, files),
			...otherDrawingProblems(runs),
			...sharedReferenceProblems(runs, referenceDigest),
			...closeReferenceProblems(runs, picture, closes),
			...tierDifferenceProblems(files, picture, lighterTests(runs), differences),
		],
	};
}

/**
 * What is wrong with the files in the folder of references, without a browser: each reference that
 * a run needs in some place and that `files` lacks, with the commands that make it, and each file
 * that no run needs. `files` are paths from the folder of references.
 */
export function referenceFileProblems(
	runs: readonly ImageRun[],
	files: readonly string[],
): string[] {
	const needed = new Map<string, string>();
	for (const run of runs)
		for (const place of placesNeeding(run)) {
			const reference = referenceOf(run, place);
			if (!needed.has(reference.file)) needed.set(reference.file, makeCommand(run, place));
			for (const file of reference.others)
				if (!needed.has(file)) needed.set(file, makeOtherCommand(run, place, file));
		}
	const present = new Set(files);
	const leftOut = new Set(
		runs
			.filter((run) => !drawsIn(run, SWIFTSHADER))
			.map((run) => referenceOf(run, { environment: SWIFTSHADER }).file),
	);
	const missing = [...needed]
		.filter(([file]) => !present.has(file))
		.map(([file, command]) => `${file} is missing. Make it: ${command}`);
	const unused = files
		.filter((file) => !needed.has(file))
		.map((file) =>
			leftOut.has(file)
				? `${file} is a picture that CI does not draw, as tests/lib/picture-plan.ts picks them. Delete it`
				: `${file} is a reference of no test. Delete it, or add its test to the manifest`,
		);
	return [...missing.sort(), ...unused.sort()];
}

/**
 * The image's last rows and columns that the FXAA corner's fringe shows in: eight rows and eight
 * columns, beyond the four texels that a tap may read outside the drawn corner (D-167) at the
 * upscale. An extra drawing may differ from its primary only outside this region, so a fringe
 * regression there cannot hide behind it.
 */
export const GUARDED_END_ROWS = 8;
export const GUARDED_END_COLUMNS = 8;

/** Whether a pixel of an image lies in the guarded end rows or columns. */
const inGuard = (x: number, y: number, width: number, height: number) =>
	y >= height - Math.min(GUARDED_END_ROWS, height) ||
	x >= width - Math.min(GUARDED_END_COLUMNS, width);

/** The rows at the image's end that the guard covers, as an image. */
function endRows(image: RgbaImage): RgbaImage {
	const rows = Math.min(GUARDED_END_ROWS, image.height);
	return {
		width: image.width,
		height: rows,
		data: image.data.subarray((image.height - rows) * image.width * 4),
	};
}

/** The columns at the image's end that the guard covers, as an image. */
function endColumns(image: RgbaImage): RgbaImage {
	const columns = Math.min(GUARDED_END_COLUMNS, image.width);
	const data = new Uint8Array(columns * image.height * 4);
	for (let y = 0; y < image.height; y++) {
		const from = (y * image.width + (image.width - columns)) * 4;
		data.set(image.data.subarray(from, from + columns * 4), y * columns * 4);
	}
	return { width: columns, height: image.height, data };
}

/** The share of pixels that differ past the threshold in the image's guarded end rows and columns. */
function guardShare(a: RgbaImage, b: RgbaImage, threshold: number): number {
	const rows = { a: endRows(a), b: endRows(b) };
	const columns = { a: endColumns(a), b: endColumns(b) };
	const rowPixels = rows.a.width * rows.a.height;
	const columnPixels = columns.a.width * columns.a.height;
	const rowCount = compareImages(rows.a, rows.b, threshold).share * rowPixels;
	const columnCount = compareImages(columns.a, columns.b, threshold).share * columnPixels;
	return (rowCount + columnCount) / (rowPixels + columnPixels);
}

/** How many pixels differ in any channel outside the image's guarded end rows and columns. */
function outsideDifferentPixels(a: RgbaImage, b: RgbaImage): number {
	let count = 0;
	for (let y = 0; y < a.height; y++)
		for (let x = 0; x < a.width; x++) {
			if (inGuard(x, y, a.width, a.height)) continue;
			const i = (y * a.width + x) * 4;
			if (
				a.data[i] !== b.data[i] ||
				a.data[i + 1] !== b.data[i + 1] ||
				a.data[i + 2] !== b.data[i + 2] ||
				a.data[i + 3] !== b.data[i + 3]
			)
				count++;
		}
	return count;
}

/**
 * What is wrong with the other drawings that a test records: more than one, a place or tier that
 * the test keeps no pictures for, a file outside the place's folder, an empty reason, a digest that
 * does not match, and a picture that differs from the primary in the guarded end rows and columns,
 * or that differs from it nowhere outside them. `digest` and `read` give a file's contents, or
 * undefined while it is missing, which `referenceFileProblems` reports.
 */
export function otherDrawingProblems(
	runs: readonly ImageRun[],
	digest: (file: string) => string | undefined = referenceDigest,
	read: (file: string) => RgbaImage | undefined = referenceImage,
): string[] {
	const owners = new Map<
		string,
		{
			tiers: Set<Tier>;
			devices: readonly string[];
			drawings: readonly OtherDrawing[];
			tolerance: Tolerance;
		}
	>();
	for (const run of runs) {
		if (!run.otherDrawings || run.otherDrawings.length === 0) continue;
		const entry = owners.get(run.reference.test) ?? {
			tiers: new Set<Tier>(),
			devices: run.reference.devices,
			drawings: run.otherDrawings,
			tolerance: run.tolerance,
		};
		entry.tiers.add(run.reference.tier);
		owners.set(run.reference.test, entry);
	}
	const problems: string[] = [];
	for (const [test, { tiers, devices, drawings, tolerance }] of owners) {
		if (drawings.length > 1)
			problems.push(`${test}: at most one other drawing may be recorded, not ${drawings.length}`);
		for (const drawing of drawings) {
			const environment = ENVIRONMENTS.find((name) => name === drawing.place);
			if (environment === undefined && !devices.includes(drawing.place)) {
				problems.push(
					`${test}: the other drawing ${drawing.file} names the place ${drawing.place}, where the test keeps no pictures of its own`,
				);
				continue;
			}
			if (!tiers.has(drawing.tier)) {
				problems.push(
					`${test}: the other drawing ${drawing.file} is on ${drawing.tier}, and the test's references are on ${[...tiers].join(', ')}`,
				);
				continue;
			}
			const set = environment ?? referenceDevice(drawing.place);
			const primary = `${set}/${drawing.tier}/${test}.png`;
			if (!drawing.file.startsWith(`${set}/${drawing.tier}/`) || !drawing.file.endsWith('.png')) {
				problems.push(
					`${test}: the other drawing ${drawing.file} must be a .png in the ${set}/${drawing.tier} folder`,
				);
				continue;
			}
			if (drawing.file === primary) {
				problems.push(`${test}: the other drawing ${drawing.file} is the primary reference`);
				continue;
			}
			if (drawing.reason.trim().length === 0) {
				problems.push(`${test}: the other drawing ${drawing.file} needs a reason`);
				continue;
			}
			if (!/^[0-9a-f]{64}$/.test(drawing.sha256)) {
				problems.push(`${test}: the other drawing ${drawing.file} needs its SHA-256`);
				continue;
			}
			const found = digest(drawing.file);
			if (found === undefined) continue;
			if (found !== drawing.sha256) {
				problems.push(
					`${test}: ${drawing.file} has SHA-256 ${found}, not the recorded ${drawing.sha256}`,
				);
				continue;
			}
			const picture = read(drawing.file);
			const reference = read(primary);
			if (!picture || !reference) continue;
			if (picture.width !== reference.width || picture.height !== reference.height) {
				problems.push(
					`${test}: ${drawing.file} is ${picture.width} x ${picture.height}, and ${primary} is ${reference.width} x ${reference.height}`,
				);
				continue;
			}
			const share = guardShare(reference, picture, tolerance.threshold);
			if (share > tolerance.maxDiffRatio) {
				problems.push(
					`${test}: ${drawing.file} differs from ${primary} in ${percent(share)} of the guarded end rows and columns, and at most ${percent(tolerance.maxDiffRatio)} may: an extra drawing must not absorb a fringe`,
				);
				continue;
			}
			if (outsideDifferentPixels(reference, picture) === 0) {
				problems.push(
					`${test}: ${drawing.file} differs from ${primary} nowhere outside the guarded end rows and columns`,
				);
			}
		}
	}
	return [...new Set(problems)].sort();
}

/**
 * What is wrong with the references of tests that draw one scene: no two of the scene's tests may
 * keep the same picture. Tests of a scene differ by the switches that turn its features on, so a
 * picture that two of them share is a picture of neither feature: four area-light scenes that share
 * one black image would all pass. A test whose picture must match
 * another's says so with `reference`, and then owns no reference of its own, which the check leaves
 * alone; so does a pair that records one picture with `samePicture`, and so do the tiers of one
 * test.
 *
 * `digest` gives the contents of a reference file, or undefined while it is missing, which
 * `referenceFileProblems` reports.
 */
export function sharedReferenceProblems(
	runs: readonly ImageRun[],
	digest: (file: string) => string | undefined,
): string[] {
	const scenes = new Map<string, ImageRun[]>();
	for (const run of runs) {
		// A run that borrows another test's references owns none, so it takes no part.
		if (run.reference.test !== run.test) continue;
		const found = scenes.get(run.scene);
		if (found) found.push(run);
		else scenes.set(run.scene, [run]);
	}
	const problems: string[] = [];
	for (const scene of [...scenes.keys()].sort()) {
		// A reference is compared with the other tests' references of the place that drew it: the
		// same folder of the same set holds the images one environment's GPU drew.
		const first = new Map<string, { run: ImageRun; file: string }>();
		for (const run of scenes.get(scene) as ImageRun[])
			for (const { file } of neededReferences(run)) {
				const contents = digest(file);
				if (contents === undefined) continue;
				const key = `${file.slice(0, file.lastIndexOf('/'))}\n${contents}`;
				const seen = first.get(key);
				if (seen === undefined) {
					first.set(key, { run, file });
					continue;
				}
				// One test's own tiers, and a pair whose note records one picture, are no fault.
				if (seen.run.test === run.test || recordsOnePicture(run, seen.run)) continue;
				problems.push(
					`${file} is the same picture as ${seen.file}: ${run.test} and ${seen.run.test} draw one scene and must draw it differently. If ${run.test} must draw ${seen.run.test}'s image, name ${seen.run.test} in its 'reference'`,
				);
			}
	}
	// The runs of one test on many tiers and modes report one pair once.
	return [...new Set(problems)].sort();
}

/**
 * Two tests of one scene whose references may pass as each other, with the measured reason: a
 * feature whose effect on its test's scene stays within the tests' tolerance. `tiers` limits the
 * entry to some GPU paths; without it, it holds on every path that draws both tests.
 */
export interface ClosePictures {
	tests: readonly [string, string];
	tiers?: readonly Tier[];
	reason: string;
}

/**
 * What is wrong with the references of tests that draw one scene, beyond pictures that are byte for
 * byte the same (`sharedReferenceProblems`): two of the scene's tests whose pictures from one place
 * would pass as each other under the looser of the two tests' tolerances. Such a pair cannot tell
 * whether the feature that tells the tests apart draws at all: a reflection grid setting that the
 * engine ignored drew a picture within a fraction of a level of its partner's on WebGPU. A pair
 * whose feature changes little in its scene says why in `closes`. An entry of `closes` for a pair
 * whose pictures no longer pass as each other on any of its tiers is a problem too, so the list
 * holds only what the references show.
 *
 * `picture` gives a reference's pixels, or undefined while the file is missing.
 */
export function closeReferenceProblems(
	runs: readonly ImageRun[],
	picture: (file: string) => RgbaImage | undefined,
	closes: readonly ClosePictures[],
): string[] {
	const pairKey = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);
	const entries = new Map(closes.map((close) => [pairKey(...close.tests), close]));
	const used = new Set<ClosePictures>();
	const scenes = new Map<string, ImageRun[]>();
	for (const run of runs) {
		if (run.reference.test !== run.test) continue;
		const found = scenes.get(run.scene);
		if (found) found.push(run);
		else scenes.set(run.scene, [run]);
	}
	const problems: string[] = [];
	for (const scene of [...scenes.keys()].sort()) {
		// The references of one folder, each once, with the run that keeps it.
		const folders = new Map<string, Map<string, ImageRun>>();
		for (const run of scenes.get(scene) as ImageRun[])
			for (const { file } of neededReferences(run)) {
				const folder = file.slice(0, file.lastIndexOf('/'));
				const kept = folders.get(folder) ?? new Map<string, ImageRun>();
				if (!kept.has(file)) kept.set(file, run);
				folders.set(folder, kept);
			}
		for (const kept of folders.values()) {
			const list = [...kept];
			for (let i = 0; i < list.length; i++)
				for (let j = i + 1; j < list.length; j++) {
					const [fileA, a] = list[i] as [string, ImageRun];
					const [fileB, b] = list[j] as [string, ImageRun];
					if (a.test === b.test || recordsOnePicture(a, b)) continue;
					const imageA = picture(fileA);
					const imageB = picture(fileB);
					if (!imageA || !imageB) continue;
					if (!passesAsEachOther(imageA, imageB, looserTolerance(a.tolerance, b.tolerance)))
						continue;
					const entry = entries.get(pairKey(a.test, b.test));
					if (entry && (entry.tiers === undefined || entry.tiers.includes(a.tier))) {
						used.add(entry);
						continue;
					}
					problems.push(
						`${fileA} and ${fileB} would pass as each other: ${a.test} and ${b.test} draw one scene, and a picture that passes for both cannot show that the feature which tells them apart draws. Make the feature show in the scene, or record the measured reason in tests/image/close-pictures.ts`,
					);
				}
		}
	}
	for (const close of closes)
		if (!used.has(close))
			problems.push(
				`tests/image/close-pictures.ts records ${close.tests[0]} and ${close.tests[1]}${close.tiers ? ` on ${close.tiers.join(', ')}` : ''}, whose pictures no longer pass as each other there. Remove the entry`,
			);
	return [...new Set(problems)].sort();
}

/**
 * True when two runs record one picture: one names the other in `samePicture`, or both name the
 * same third test there.
 */
const recordsOnePicture = (a: ImageRun, b: ImageRun): boolean =>
	a.samePicture === b.test ||
	b.samePicture === a.test ||
	(a.samePicture !== undefined && a.samePicture === b.samePicture);

/** The looser of two tolerances, figure by figure. */
const looserTolerance = (a: Tolerance, b: Tolerance): Tolerance => ({
	threshold: Math.max(a.threshold, b.threshold),
	maxDiffRatio: Math.max(a.maxDiffRatio, b.maxDiffRatio),
	maxMeanDifference: Math.max(a.maxMeanDifference, b.maxMeanDifference),
});

/**
 * True when two images of one size pass as each other under `tolerance`. Most pairs of a scene
 * differ by far more than its mean bound, which a scan of the channels finds before the pixel
 * comparison, so the check of every pair stays quick.
 */
function passesAsEachOther(a: RgbaImage, b: RgbaImage, tolerance: Tolerance): boolean {
	if (a.width !== b.width || a.height !== b.height) return false;
	const limit = tolerance.maxMeanDifference * a.width * a.height;
	const sums = [0, 0, 0];
	for (let i = 0; i < a.data.length; i += 4)
		for (let channel = 0; channel < 3; channel++) {
			const sum =
				(sums[channel] as number) +
				Math.abs((a.data[i + channel] as number) - (b.data[i + channel] as number));
			if (sum > limit) return false;
			sums[channel] = sum;
		}
	return withinTolerance(compareImages(a, b, tolerance.threshold), tolerance);
}

/** How many pictures `recentPictures` keeps: enough that few are read more than twice. */
const RECENT_PICTURES = 64;

/**
 * `referencePicture` with the last pictures kept, since the checks compare each picture of a scene
 * with every other. The whole set is too large to keep.
 */
function recentPictures(): (file: string) => RgbaImage | undefined {
	const recent = new Map<string, RgbaImage | undefined>();
	return (file) => {
		const picture = recent.has(file) ? recent.get(file) : referencePicture(file);
		recent.delete(file);
		recent.set(file, picture);
		const [oldest] = recent.keys();
		if (recent.size > RECENT_PICTURES && oldest !== undefined) recent.delete(oldest);
		return picture;
	};
}

/** A reference's pixels, or undefined while the file is missing. */
export function referencePicture(file: string): RgbaImage | undefined {
	const path = join(HARNESS_DIRS.references, file);
	return existsSync(path) ? readPng(path) : undefined;
}

/** A reference file's contents, as a digest, or undefined while the file is missing. */
export function referenceDigest(file: string): string | undefined {
	try {
		const bytes = readFileSync(join(HARNESS_DIRS.references, file));
		return createHash('sha256').update(bytes).digest('hex');
	} catch {
		return undefined;
	}
}

/** A reference file's image, or undefined while the file is missing or unreadable. */
export function referenceImage(file: string): RgbaImage | undefined {
	try {
		return readPng(join(HARNESS_DIRS.references, file));
	} catch {
		return undefined;
	}
}

/** The folders of references and of candidates, and of the drawings that a run was asked to keep. */
export interface HarnessDirs {
	references: string;
	candidates: string;
	/** Overrides the folder of the drawings that an asked run saves, which a test points elsewhere. */
	drawn?: string;
}

/** Where a run that was asked for its drawings keeps every image that its tests drew. */
export const DRAWN_IMAGES = join(REPO_ROOT, 'test-results/drawn');

export const HARNESS_DIRS: HarnessDirs = {
	references: join(REPO_ROOT, 'tests/image/references'),
	candidates: join(REPO_ROOT, 'test-results/images'),
	drawn: DRAWN_IMAGES,
};

/** Whether the run asks for every image that its tests draw, as CI's picture run does. */
export const takingDrawnImages = (env: Readonly<Record<string, string | undefined>>): boolean =>
	env.NULL3D_TAKE_IMAGES === '1';

/** How an image compares with one accepted picture of its test. */
export interface AcceptedFigures {
	reference: string;
	share: number;
	mean: Comparison['mean'];
}

/** What a candidate's JSON file records, beside its image. */
export interface CandidateFacts {
	test: string;
	tier: Tier;
	/** The thread mode that drew it, for a page that starts the engine. */
	mode?: string;
	/** The environment or the runner that drew it. */
	drawnIn: string;
	/**
	 * New: the image has no reference. Changed: it differs from its reference beyond the tolerance.
	 * Drawn: an asked run kept an image that matched its comparison, or failed it, without a diff.
	 */
	status: 'new' | 'changed' | 'drawn';
	/** The reference it was compared with, from the folder of references: the closest accepted picture. */
	reference: string;
	/** For a changed image, the share of its pixels that differ, from 0 to 1. */
	share?: number;
	/**
	 * For a compared image, the channel whose mean absolute difference per pixel is largest, and
	 * that difference in levels from 0 to 255.
	 */
	mean?: Comparison['mean'];
	/** The accepted picture that the image matched: the primary reference or another drawing. */
	matched?: string;
	/** The figures against each accepted picture, when the test records another drawing. */
	shares?: readonly AcceptedFigures[];
	tolerance: Tolerance;
	/** Why the image cannot become the reference, when it cannot. */
	fixed?: string;
	/**
	 * The CI run whose job drew the image, when GitHub Actions drew it. A software-GPU reference
	 * comes only from CI's own drawing, so the review accepts one only with this run, or from a run
	 * that it fetched itself.
	 */
	ciRun?: string;
	/**
	 * The device and depth facts that the page reported for the drawing, so two runs of one test
	 * can be told apart when their images differ. A software drawing's sea once changed between
	 * runs of one commit, and the artifact held nothing to compare the two runs by.
	 */
	page?: Record<string, unknown>;
}

/** The CI run that draws in this process, from GitHub Actions' own variables, or none elsewhere. */
export function ciRunOf(env: Readonly<Record<string, string | undefined>>): string | undefined {
	return env.GITHUB_ACTIONS === 'true' && env.GITHUB_RUN_ID ? env.GITHUB_RUN_ID : undefined;
}

/** The files of one candidate, which differ in their endings. */
export const CANDIDATE_FILES = {
	image: '.png',
	facts: '.json',
	diff: '-diff.png',
	reference: '-reference.png',
} as const;

/** The start of the file names of a run's candidate in a place: the folder and the test's name. */
const candidateBase = (run: ImageRun, place: Place, dirs: HarnessDirs) =>
	join(dirs.candidates, drawnIn(place), run.tier, run.test);

/** Removes the candidate that an earlier run of this test saved in this place on this tier. */
export function clearCandidate(run: ImageRun, place: Place, dirs = HARNESS_DIRS): void {
	const base = candidateBase(run, place, dirs);
	for (const ending of Object.values(CANDIDATE_FILES)) rmSync(`${base}${ending}`, { force: true });
}

/** Removes every candidate that a place saved, as before a runner's results are judged again. */
export function clearCandidates(place: Place, dirs = HARNESS_DIRS): void {
	rmSync(join(dirs.candidates, drawnIn(place)), { recursive: true, force: true });
}

/**
 * Saves the image that the renderer drew, with the facts that the review reads, under the folder
 * of drawings. A run asked for its drawings keeps one picture for each test and tier that it drew
 * in, whichever thread mode drew it first. A picture that cannot become a reference is kept too,
 * with the reason in its facts, so the artifact records every image that the shard drew and the
 * review refuses to accept one that belongs to another test.
 */
export function saveDrawnImage(
	run: ImageRun,
	place: Place,
	image: RgbaImage,
	share: number | undefined,
	dirs = HARNESS_DIRS,
	page?: Record<string, unknown>,
	compared?: {
		/** The accepted picture that the share is against, and that the image matched when it did. */
		file: string;
		mean: Comparison['mean'];
		matched?: string;
		shares?: readonly AcceptedFigures[];
	},
): void {
	const reference = referenceOf(run, place);
	const base = join(dirs.drawn ?? DRAWN_IMAGES, drawnIn(place), run.tier, run.test);
	if (existsSync(`${base}${CANDIDATE_FILES.facts}`)) return;
	const facts: CandidateFacts = {
		test: run.test,
		tier: run.tier,
		...(run.mode && { mode: run.mode.name }),
		drawnIn: drawnIn(place),
		status: 'drawn',
		reference: compared?.file ?? reference.file,
		...(share !== undefined && { share }),
		...(compared && { mean: compared.mean }),
		...(compared?.matched && { matched: compared.matched }),
		...(compared?.shares && compared.shares.length > 1 && { shares: compared.shares }),
		tolerance: reference.tolerance,
		...(reference.fixed && { fixed: reference.fixed }),
		...(ciRunOf(process.env) && { ciRun: ciRunOf(process.env) }),
		...(page && { page }),
	};
	writePng(`${base}${CANDIDATE_FILES.image}`, image);
	writeFileSync(`${base}${CANDIDATE_FILES.facts}`, `${JSON.stringify(facts, null, '\t')}\n`);
}

/**
 * Compares a run's image with its reference in the place that drew it. An image without a
 * reference, or beyond the tolerance, is saved as a candidate with the facts of the comparison, and
 * with the reference and the diff when there is one. Returns what is wrong, or nothing.
 */
/**
 * True when the run asks each passing picture to print its differing share: `NULL3D_IMAGE_SHARES`
 * set to anything but an empty value. The output names the picture's own share and its limit, so a
 * row that claims the look did not move can carry the figure it was judged by.
 */
function reportingShares(env: NodeJS.ProcessEnv): boolean {
	return Boolean(env.NULL3D_IMAGE_SHARES);
}

export function compareWithReference(
	run: ImageRun,
	place: Place,
	image: RgbaImage,
	dirs = HARNESS_DIRS,
	page?: Record<string, unknown>,
): string[] {
	const reference = referenceOf(run, place);
	const referencePath = join(dirs.references, reference.file);
	const base = candidateBase(run, place, dirs);
	const keepDrawn = takingDrawnImages(process.env);
	const facts: CandidateFacts = {
		test: run.test,
		tier: run.tier,
		...(run.mode && { mode: run.mode.name }),
		drawnIn: drawnIn(place),
		status: 'new',
		reference: reference.file,
		tolerance: reference.tolerance,
		...(reference.fixed && { fixed: reference.fixed }),
		...(ciRunOf(process.env) && { ciRun: ciRunOf(process.env) }),
		...(page && { page }),
	};
	// The first mode that differs keeps its candidate: the later modes of a test on a tier draw the
	// same pixels, or fail for that on their own. The facts go last, so they mark a whole candidate.
	// A diff is drawn against the accepted picture that is closest, whose file goes beside it.
	const save = (extra: Partial<CandidateFacts>, diff?: RgbaImage, compared = reference.file) => {
		if (existsSync(`${base}${CANDIDATE_FILES.facts}`)) return;
		writePng(`${base}${CANDIDATE_FILES.image}`, image);
		if (diff) {
			writePng(`${base}${CANDIDATE_FILES.diff}`, diff);
			copyFileSync(join(dirs.references, compared), `${base}${CANDIDATE_FILES.reference}`);
		}
		writeFileSync(
			`${base}${CANDIDATE_FILES.facts}`,
			`${JSON.stringify({ ...facts, ...extra }, null, '\t')}\n`,
		);
	};
	const shown = relative(REPO_ROOT, `${base}${CANDIDATE_FILES.image}`);
	if (!existsSync(referencePath)) {
		save({});
		if (keepDrawn) saveDrawnImage(run, place, image, undefined, dirs, page);
		return [`there is no reference ${reference.file} yet. The new image is ${shown}`];
	}
	const tolerance = toleranceFor(place, reference.tolerance);
	const accepted: { file: string; image: RgbaImage }[] = [];
	const missing: string[] = [];
	for (const file of [reference.file, ...reference.others]) {
		const path = join(dirs.references, file);
		if (!existsSync(path)) {
			missing.push(`the other drawing ${file} that the test records is missing`);
			continue;
		}
		const expected = readPng(path);
		if (expected.width !== image.width || expected.height !== image.height) {
			if (file === reference.file) {
				save({ status: 'changed', share: 1 });
				if (keepDrawn) saveDrawnImage(run, place, image, 1, dirs, page);
				return [
					`the image is ${image.width} x ${image.height}, and the reference ${reference.file} is ${expected.width} x ${expected.height}. The new image is ${shown}`,
				];
			}
			missing.push(
				`the image is ${image.width} x ${image.height}, and the other drawing ${file} is ${expected.width} x ${expected.height}`,
			);
			continue;
		}
		accepted.push({ file, image: expected });
	}
	// An Apple GPU without multisampling may also draw an accepted picture within the test's bound
	// of free pixel grouping, as its thread modes may.
	const bound = page && freeGroupingOf(run, page);
	const compared = accepted.map(({ file, image: expected }) => ({
		file,
		...compareImages(expected, image, tolerance.threshold),
		grouped:
			bound !== undefined && withinFreeGrouping(pixelDifference(expected.data, image.data), bound),
	}));
	// Any accepted picture within the tolerance passes. The closest decides the candidate and its
	// diff, so the closest file is the one that the facts name: the one with the fewest figures past
	// their limits, then the smallest share.
	const over = (c: (typeof compared)[number]) => excesses(c, tolerance, '').length;
	const closest = compared.reduce((best, next) =>
		over(next) < over(best) || (over(next) === over(best) && next.share < best.share) ? next : best,
	);
	const matched = compared.find((c) => c.grouped || withinTolerance(c, tolerance));
	const shares = compared.map(({ file, share, mean }) => ({ reference: file, share, mean }));
	if (keepDrawn)
		saveDrawnImage(run, place, image, closest.share, dirs, page, {
			file: closest.file,
			mean: closest.mean,
			...(matched && { matched: matched.file }),
			shares,
		});
	// A run that asks for the shares prints a passing picture's own figures, so a change's picture
	// claim can carry numbers rather than a tick. The switch changes no file and no gate's output.
	if (matched && reportingShares(process.env))
		console.log(
			`${run.test} on ${run.tier}: ${percent(matched.share)} of pixels differ from ${matched.file}, and the limit is ${percent(tolerance.maxDiffRatio)}; ${matched.mean.channel} moves by ${levels(matched.mean.levels)} levels of 255 per pixel on average, and the limit is ${levels(tolerance.maxMeanDifference)}`,
		);
	if (matched) return missing;
	save(
		{
			status: 'changed',
			share: closest.share,
			mean: closest.mean,
			reference: closest.file,
			...(shares.length > 1 && { shares }),
		},
		closest.diff,
		closest.file,
	);
	const diff = relative(REPO_ROOT, `${base}${CANDIDATE_FILES.diff}`);
	const from =
		shares.length > 1
			? `from the closest accepted drawing ${closest.file}`
			: `from the reference ${closest.file}`;
	const others =
		shares.length > 1
			? ` (${shares.map(({ reference: file, share, mean }) => `${file} ${percent(share)}, ${mean.channel} ${levels(mean.levels)} levels`).join('; ')})`
			: '';
	const message = `${excesses(closest, tolerance, from).join('; ')}${others}. The new image is ${shown}, and the diff ${diff}${elsewhereHint(place)}`;
	return [...missing, message];
}

/** The name a platform takes in a message: `macOS`, `win32`, `linux`. */
const platformName = () => (process.platform === 'darwin' ? 'macOS' : process.platform);

/**
 * The software set is CI's Linux SwiftShader's drawing, and a run of it on another platform is a
 * smoke test: the same tests against the same committed set, with the tolerance widened to a per
 * cent. A renderer's own edge rule lays a softened edge, a cut-out mask's boundary or a shape a few
 * pixels wide a little differently, and the differences measured when the sets were drawn were 0.167,
 * 0.224, 0.354 and 0.540 per cent: a per cent covers them with room, and a change that really alters
 * a picture reads at several per cent and still fails. What this cannot do is tell a platform
 * difference from a small real change between those two figures, so a local run is a check that
 * nothing broke, and CI's own run at a tenth of a per cent is the judge.
 */
export const LOCAL_SOFTWARE_TOLERANCE = 0.01;

/**
 * The mean difference that a picture borrowing another picture's reference allows. A copy, such as
 * a custom material that keeps the standard look or a second form of the same light, draws the same
 * scene by another path, and a picture whose reference was drawn on another tier takes the tiers'
 * paths. The difference measured 1.1 to 2.1 levels on a Mac's GPU across the copies and the
 * tier-sharing pictures, so the bound takes 3; the share still catches a real change.
 */
export const BORROWED_MEAN_DIFFERENCE = 3;

/**
 * The mean difference that a local software run allows: as much as the widened share of pixels
 * could move if each moved across the whole color range, so the platform's edges alone never fail it.
 */
export const LOCAL_SOFTWARE_MEAN_DIFFERENCE = LOCAL_SOFTWARE_TOLERANCE * 255;

/** The tolerance a comparison uses: the test's own, widened on a local software run. */
function toleranceFor(place: Place, tolerance: Tolerance): Tolerance {
	if (!('environment' in place) || place.environment !== SWIFTSHADER) return tolerance;
	if (process.platform === 'linux') return tolerance;
	return {
		...tolerance,
		maxDiffRatio: Math.max(tolerance.maxDiffRatio, LOCAL_SOFTWARE_TOLERANCE),
		maxMeanDifference: Math.max(tolerance.maxMeanDifference, LOCAL_SOFTWARE_MEAN_DIFFERENCE),
	};
}

/**
 * What a local software run's failure means. It is against CI's Linux SwiftShader drawing, at the
 * widened tolerance, so a difference at this size is either the platform or a change too small for
 * the smoke test to separate: read the diff, and let CI judge the set.
 */
function elsewhereHint(place: Place): string {
	if (!('environment' in place) || place.environment !== SWIFTSHADER) return '';
	if (process.platform === 'linux') return '';
	return `. This run drew the software set on ${platformName()} against CI's Linux SwiftShader drawing, where the tolerance widens to ${percent(LOCAL_SOFTWARE_TOLERANCE)} of pixels and ${levels(LOCAL_SOFTWARE_MEAN_DIFFERENCE)} levels on average for that reason: read the diff, and let CI's run judge the set`;
}

/** The image in a page's result, or what is wrong with it. */
/** The result's drawn image as pixels, or what is wrong with it. */
export function imageOf(
	result: ItemResult,
	[width, height]: readonly [number, number],
): RgbaImage | string {
	if (result.width !== width || result.height !== height)
		return `the image is ${String(result.width)} x ${String(result.height)} pixels, not ${width} x ${height}`;
	if (typeof result.pixels !== 'string') return 'the result has no pixels';
	const data = new Uint8Array(Buffer.from(result.pixels, 'base64'));
	if (data.length !== width * height * 4)
		return `the image holds ${data.length} bytes, not the ${width * height * 4} of ${width} x ${height} RGBA8 pixels`;
	return { width, height, data };
}

/**
 * What is wrong with a thread mode's digests against the first mode's: each mode must hand the GPU
 * the same commands and the same bytes, frame by frame. Names the first entry that differs.
 */
export function digestProblems(first: ItemResult, result: ItemResult): string[] {
	const expected = first.digests;
	const actual = result.digests;
	if (expected === undefined && actual === undefined) return [];
	if (!Array.isArray(expected) || !Array.isArray(actual))
		return ['a thread mode published no digests of what the engine handed the GPU'];
	const length = Math.max(expected.length, actual.length);
	for (let k = 0; k < length; k++)
		if (expected[k] !== actual[k])
			return [
				`the engine handed the GPU other commands or bytes than in the first thread mode: ${String(actual[k] ?? 'nothing')}, where the first mode had ${String(expected[k] ?? 'nothing')}`,
			];
	return [];
}

/** How far two drawings of one frame may differ: at most some pixels, each by up to some levels of 255. */
export interface FreeGroupingBound {
	pixels: number;
	levels: number;
}

/** A test's bounds of free pixel grouping on one tier, by the anti-aliasing that the frames drew with. */
export type FreeGroupingModes = Partial<Record<'none' | 'fxaa', FreeGroupingBound>>;

/** A test's bounds of free pixel grouping, by tier. */
export type FreeGrouping = Partial<Record<Tier, FreeGroupingModes>>;

/**
 * The run's bound of free pixel grouping for a drawing: the test's bound on the run's tier for the
 * anti-aliasing that the frames drew with, on an Apple GPU, as the page's own facts report the
 * GPU's maker and the anti-aliasing. Undefined for every other drawing, which must match exactly.
 */
export function freeGroupingOf(
	run: Pick<ImageRun, 'freeGrouping'>,
	facts: Record<string, unknown>,
): FreeGroupingBound | undefined {
	const vendor = typeof facts.gpuVendor === 'string' ? facts.gpuVendor : '';
	const mode = facts.antialias;
	if (!vendor.includes('apple') || (mode !== 'none' && mode !== 'fxaa')) return undefined;
	return run.freeGrouping?.[mode];
}

/** How many pixels of two RGBA images of one size differ, and the largest step of any channel. */
export function pixelDifference(a: Uint8Array, b: Uint8Array): { count: number; levels: number } {
	let count = 0;
	let levels = 0;
	for (let i = 0; i < a.length; i += 4) {
		let step = 0;
		for (let c = 0; c < 4; c++)
			step = Math.max(step, Math.abs((a[i + c] as number) - (b[i + c] as number)));
		if (step > 0) {
			count++;
			levels = Math.max(levels, step);
		}
	}
	return { count, levels };
}

/** True when a difference stays within a bound of free pixel grouping. */
export function withinFreeGrouping(
	difference: { count: number; levels: number },
	bound: FreeGroupingBound,
): boolean {
	return difference.count <= bound.pixels && difference.levels <= bound.levels;
}

/** How many pixels of two images of one size differ at all. */
export function differentPixels(a: Uint8Array, b: Uint8Array): number {
	let count = 0;
	for (let i = 0; i < a.length; i += 4)
		if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3])
			count++;
	return count;
}

/**
 * The share of pixels of two RGBA images of one size whose red, green or blue differs by more than
 * `channel`, which allows for rounding between two draws of the same scene.
 */
export function differentShare(a: Uint8Array, b: Uint8Array, channel: number): number {
	let different = 0;
	for (let i = 0; i < a.length; i += 4)
		for (let c = 0; c < 3; c++)
			if (Math.abs((a[i + c] as number) - (b[i + c] as number)) > channel) {
				different++;
				break;
			}
	return different / (a.length / 4);
}

/** Whether a GPU adapter's description names a software GPU. */
const softwareAdapter = (adapter: string) => adapter.toLowerCase().includes('swiftshader');

/**
 * What is wrong with the result of a run whose page published its image: GPU errors, another tier
 * or thread mode than the switches asked for, another hold time, fields without their expected
 * values, and the image against its reference. `first` is the result of the test's first mode on
 * the same tier, whose pixels this mode must match byte for byte: a thread mode changes when the
 * engine draws a frame, never what it draws. Real-GPU runs refuse a software GPU, which would hide
 * real GPU faults.
 */
/**
 * The facts that the page reported about the device that drew an image: its GPU tier, its lighting
 * and precision choices, whether it draws many ranges in one call, its thread mode and its depth
 * mode. A candidate keeps them so that two runs whose images differ can be compared by what drew
 * them, not only by the pixels.
 */
const PAGE_FACTS = [
	'tier',
	'hdr',
	'multiDraw',
	'clusterPatches',
	'mode',
	'depth',
	'clipControl',
	'drewAsked',
	'antialias',
	'gpuVendor',
] as const;

/** The page's own facts about a drawing, without the pixels and the sketch's messages. */
export function pageFactsOf(result: ItemResult): Record<string, unknown> {
	const facts: Record<string, unknown> = {};
	for (const field of PAGE_FACTS) if (result[field] !== undefined) facts[field] = result[field];
	return facts;
}

/**
 * Checks a run's result: its page's errors, its tier, its thread mode and its image against the
 * reference. A picture that lacks a draw is no candidate for a reference, so nothing compares or
 * saves it. The result's device facts go with a candidate, so a drawing that differs from its
 * reference says what drew it.
 */
export function imageProblems(
	run: ImageRun,
	result: ItemResult,
	place: Place,
	first?: ItemResult,
	dirs = HARNESS_DIRS,
): string[] {
	const lost = (result.lostDraws ?? []) as string[];
	if (lost.length > 0) return lostDrawProblems(lost.map((text) => ({ page: run.id, text })));
	const problems = ((result.errors ?? []) as string[]).map((error) => `GPU error: ${error}`);
	const tier = REPORTED_TIERS[run.tier];
	if (typeof result.tier === 'string' && result.tier !== tier)
		problems.push(`drew on ${result.tier}, not ${tier}`);
	// A page that makes its own WebGPU device reports whether the device has core features. Chrome
	// offers compatibility mode, so there a device that did not ask for them has none. Safari and
	// Firefox have no compatibility mode, and give every device core features.
	if (result.core === false && run.tier === 'webgpu')
		problems.push('the device lacks core features');
	if (result.core === true && run.tier === 'compat' && 'environment' in place)
		problems.push('the device has core features, so it drew outside compatibility mode');
	if ('environment' in place && place.environment === REAL_GPU) {
		const adapter = typeof result.adapter === 'string' ? result.adapter : '';
		if (softwareAdapter(adapter)) problems.push(`drew on a software GPU: ${adapter}`);
	}
	const mode = result.mode as (ReportedMode & { hold?: number | null }) | undefined;
	if (run.mode)
		problems.push(...(mode ? modeProblems(mode, run.mode) : ['the page reported no thread mode']));
	if (run.hold !== undefined && mode?.hold !== run.hold)
		problems.push(
			typeof mode?.hold === 'number'
				? `held at ${mode.hold} seconds, not ${run.hold}`
				: `the engine did not hold at ${run.hold} seconds`,
		);
	for (const [field, value] of Object.entries(run.expect))
		if (!isDeepStrictEqual(result[field], value))
			problems.push(`${field} is ${JSON.stringify(result[field])}, not ${JSON.stringify(value)}`);
	if (first) problems.push(...digestProblems(first, result));
	const image = imageOf(result, run.size);
	if (typeof image === 'string') return [...problems, image];
	const firstImage = first && imageOf(first, run.size);
	if (firstImage && typeof firstImage !== 'string') {
		const difference = pixelDifference(firstImage.data, image.data);
		// Both modes must report the same bound, from the same GPU and anti-aliasing.
		const bound = freeGroupingOf(run, result);
		const free = bound !== undefined && bound === freeGroupingOf(run, first) ? bound : undefined;
		const rounded =
			difference.count <= (run.modeRounding ?? 0) &&
			differentShare(firstImage.data, image.data, 1) === 0;
		if (difference.count > 0 && !(free && withinFreeGrouping(difference, free)) && !rounded)
			problems.push(
				free
					? `${difference.count} pixels differ from the image of the first thread mode, by up to ${difference.levels} levels, and the test lets an Apple GPU drawing with ${String(result.antialias)} anti-aliasing differ at ${free.pixels} pixels by up to ${free.levels} levels`
					: `${difference.count} pixels differ from the image of the first thread mode, which every mode must draw`,
			);
	}
	return [...problems, ...compareWithReference(run, place, image, dirs, pageFactsOf(result))];
}

/**
 * A run of a behavior test that compares its live engine's image with the references of a
 * manifest run, such as a page that draws the scene again after the GPU is lost. Its candidate
 * carries the behavior test's own name, and cannot become the manifest test's reference.
 */
export function borrowedRun(run: ImageRun, test: string): ImageRun {
	const { sameAs: _first, hold: _hold, ...rest } = run;
	return { ...rest, test, id: `${test}-${run.id}` };
}

/** The environment that a Playwright project's name names. */
export function environmentNamed(project: string): Environment {
	const environment = ENVIRONMENTS.find((name) => name === project);
	if (!environment)
		throw new Error(
			`image tests run in the Playwright projects ${ENVIRONMENTS.join(' and ')}, not ${project}`,
		);
	return environment;
}
