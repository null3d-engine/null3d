import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COMPARISONS } from '../../examples/compare/comparisons.ts';
import { DEMOS, sketchPath } from '../../examples/demos.ts';
import { compareImages, levels, withinTolerance } from '../../packages/cli/src/compare.js';
import { RECORD_GPUS } from '../../packages/cli/src/shader-record.js';
import { missingVariantWarning } from '../../packages/engine/src/gpu/variants.ts';
import { IMAGE_RUNS, IMAGE_TESTS, manifestRun } from '../image/manifest.ts';
import { ENGINE_MODES, type EngineMode } from './engine-checks.ts';
import {
	BORROWED_MEAN_DIFFERENCE,
	borrowedRun,
	type CandidateFacts,
	ciRunOf,
	clearCandidate,
	clearCandidates,
	closeReferenceProblems,
	compareWithReference,
	DEVICE_TOLERANCE,
	digestProblems,
	environmentNamed,
	freeGroupingOf,
	type HarnessDirs,
	type ImageRun,
	type ImageTest,
	imageProblems,
	imageRuns,
	manifestProblems,
	type OtherDrawing,
	otherDrawingProblems,
	type Place,
	pageFactsOf,
	pictureCover,
	readPng,
	referenceFileProblems,
	referenceOf,
	reportProblems,
	runIn,
	runWordList,
	sharedReferenceProblems,
	TOLERANCE,
	unlistedWordProblems,
	withinFreeGrouping,
	writePng,
} from './images.ts';
import type { ItemResult } from './runs.ts';
import { REPO_ROOT } from './server.ts';

/** A few tests of every kind, on made-up pages whose files the checks below say exist. */
const TESTS: readonly ImageTest[] = [
	{
		name: 'boxes',
		sketch: 'sketches/boxes.ts?view=far',
		hold: 1.5,
		size: [4, 2],
		modes: ['pipelined', 'low latency'],
	},
	{
		name: 'boxes-copied',
		sketch: 'sketches/boxes.ts?view=far',
		hold: 1.5,
		size: [4, 2],
		tiers: ['webgl2'],
		switches: ['uploads=copy'],
		reference: 'boxes',
		tolerance: { maxDiffRatio: 0.5 },
		swiftShaderTolerance: { maxDiffRatio: 0.75 },
	},

	{
		name: 'grid',
		page: 'pages/grid.html',
		size: [4, 2],
		switches: ['preset=low'],
		sameOnEveryTier: true,
		devices: ['ipad'],
		expect: { visible: [1, 2] },
		swiftShaderSwitches: ['n=2', 'far=on'],
	},
];
const RUNS = imageRuns(TESTS);
const run = (id: string) => {
	const found = RUNS.find((candidate) => candidate.id === id);
	if (!found) throw new Error(`no run ${id}`);
	return found;
};

const REAL: Place = { environment: 'chrome-real-gpu' };
const SAFARI: Place = { runner: 'mac-safari', device: 'mac' };
const IPAD: Place = { runner: 'ipad-safari', device: 'ipad' };

/** A 4 x 2 image of one color, with the pixel at `odd` in another. */
function image(rgb: readonly number[], odd?: { at: number; rgb: readonly number[] }) {
	const data = new Uint8Array(4 * 2 * 4);
	for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
	if (odd) data.set([...odd.rgb, 255], odd.at * 4);
	return { width: 4, height: 2, data };
}

/** A page's result with an image and the facts a run checks. */
function resultOf(
	{ width, height, data }: ReturnType<typeof image>,
	extra: Record<string, unknown> = {},
): ItemResult {
	return { ok: true, width, height, pixels: Buffer.from(data).toString('base64'), ...extra };
}

/** The facts and the engine mode that a sketch run's page reports. */
const engineFacts = (
	tier: string,
	mode: EngineMode = ENGINE_MODES[0],
	hold: number | null = 1.5,
) => ({
	tier,
	mode: {
		build: mode.build,
		latency: mode.latency,
		sketchThread: mode.sketchThread,
		renderThread: mode.renderThread,
		hold,
	},
});

let dirs: HarnessDirs;
beforeEach(() => {
	const root = mkdtempSync(join(tmpdir(), 'null3d-images-'));
	dirs = {
		references: join(root, 'references'),
		candidates: join(root, 'candidates'),
		drawn: join(root, 'drawn'),
	};
});
afterEach(() => rmSync(join(dirs.references, '..'), { recursive: true, force: true }));

const facts = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as CandidateFacts;

/** A demo's source: its sketch, or every module in its folder for a demo of several files. */
const demoSources = (demo: (typeof DEMOS)[number]) => {
	const sketch = join(REPO_ROOT, 'examples', sketchPath(demo));
	if (!demo.code?.endsWith('/')) return readFileSync(sketch, 'utf8');
	const folder = dirname(sketch);
	return readdirSync(folder)
		.filter((file) => file.endsWith('.ts'))
		.map((file) => readFileSync(join(folder, file), 'utf8'))
		.join('\n');
};

describe('the manifest', () => {
	it('lists valid tests, whose pages and sketches exist', () => {
		expect(manifestProblems(IMAGE_TESTS)).toEqual([]);
	});

	it('runs every existing image test, the benchmark scenes included, on the tiers they had', () => {
		const tiers = (test: string) =>
			[...new Set(IMAGE_RUNS.filter((r) => r.test === test).map((r) => r.tier))].join();
		expect(tiers('clear')).toBe('webgpu,webgl2');
		expect(tiers('replay-instanced')).toBe('webgpu');
		for (const test of ['replay-textures', 'held', 'scene', 's1', 's1-static', 's2'])
			expect(tiers(test)).toBe('webgpu,compat,webgl2');
		expect(IMAGE_RUNS.filter((r) => r.test === 'held').map((r) => r.mode?.name)).toHaveLength(
			3 * ENGINE_MODES.length,
		);
		expect(manifestRun('s1', 'compat', 'low latency').path).toBe(
			'/bench/pages/null3d/s1.html?gpu=compat&latency=low&hold=2&preset=high&aa=msaa&digest=on',
		);
		expect(new Set(IMAGE_RUNS.map((r) => r.id)).size).toBe(IMAGE_RUNS.length);
	});

	it('leaves a page the anti-aliasing mode that its own code names', () => {
		// `?aa=` wins over the option that a page passes, so a switch that names another mode would
		// draw another picture than the page asks for.
		const other = IMAGE_RUNS.flatMap(({ id, path }) => {
			const url = new URL(path, 'http://localhost');
			const code = readFileSync(
				join(REPO_ROOT, url.pathname.slice(1).replace(/\.html$/, '.ts')),
				'utf8',
			);
			const own = /^\s*antialias: '(\w+)',$/m.exec(code)?.[1];
			const asked = url.searchParams.get('aa');
			return own && asked && own !== asked ? [`${id}: the page names ${own}, not ${asked}`] : [];
		});
		expect(other).toEqual([]);
		expect(manifestRun('still', 'compat', undefined).path).toContain('aa=none');
	});

	it('draws every demo in examples/, each feature demo a sketch of under 150 lines', () => {
		const examples = join(REPO_ROOT, 'examples');
		// Feature demos sit one folder down, and showcase scenes two, under examples/showcase/.
		const sketches = (folder: string): string[] =>
			readdirSync(join(examples, folder), { withFileTypes: true })
				.filter(
					(entry) => entry.isDirectory() && entry.name !== 'lib' && entry.name !== 'node_modules',
				)
				.flatMap((entry) => {
					const path = folder ? `${folder}/${entry.name}` : entry.name;
					if (existsSync(join(examples, path, 'sketch.ts'))) return [`${path}/sketch.ts`];
					return path === 'showcase' ? sketches(path) : [];
				});
		expect(DEMOS.map(sketchPath).sort()).toEqual(sketches('').sort());
		const tests = new Set(
			IMAGE_TESTS.map((test) => ('sketch' in test ? test.sketch.split('?')[0] : '')),
		);
		const pictured = DEMOS.filter((demo) => demo.group !== 'Showcase');
		expect(pictured.filter((demo) => !tests.has(`examples/${sketchPath(demo)}`))).toEqual([]);
		expect(
			DEMOS.filter(
				(demo) => demo.group === 'Showcase' && tests.has(`examples/${sketchPath(demo)}`),
			),
		).toEqual([]);
		const long = DEMOS.filter(
			(demo) =>
				demo.group !== 'Showcase' &&
				readFileSync(join(examples, sketchPath(demo)), 'utf8')
					.trimEnd()
					.split('\n').length >= 150,
		);
		expect(long.map((demo) => demo.name)).toEqual([]);
	});

	it('loads files only in the demos that say why', () => {
		// A demo of several files loads a file when any of its modules does.
		const loads = (demo: (typeof DEMOS)[number]) =>
			/\bsampleUrl\(|\bassets\.(?:load\w*|preload)\(/.test(demoSources(demo));
		expect(DEMOS.filter((demo) => loads(demo) !== (demo.assets !== undefined))).toEqual([]);
	});

	it('sets an exposure in each demo that uses timeOfDay', () => {
		// A dusk or night scene at the default exposure shows several times too dark. A demo takes
		// the time of day's exposure or sets its own, directly or through the stage's exposure scale.
		const skipped = DEMOS.filter((demo) => {
			const code = demoSources(demo);
			return /\btimeOfDay\(/.test(code) && !/\bexposure\w*/.test(code);
		});
		expect(skipped.map((demo) => demo.name)).toEqual([]);
	});

	it('loads files only in the comparisons that say why, in both engines alike', () => {
		const loads = (name: string, half: string) =>
			/\bsampleUrl\(|\bassets\.(?:load\w*|preload)\(/.test(
				readFileSync(join(REPO_ROOT, 'examples', 'compare', name, half), 'utf8'),
			);
		for (const comparison of COMPARISONS) {
			const scene = comparison.sameSceneAs ?? comparison.name;
			const null3d = loads(scene, 'sketch.ts');
			expect([comparison.name, null3d]).toEqual([comparison.name, comparison.assets !== undefined]);
			expect([comparison.name, loads(scene, 'three.ts')]).toEqual([comparison.name, null3d]);
		}
	});

	it('finds what is wrong with a list of tests', () => {
		const exists = (file: string) => file.startsWith('sketches/') || file.startsWith('pages/');
		expect(manifestProblems(TESTS, exists)).toEqual([]);
		const bad: ImageTest[] = [
			...TESTS,
			{ name: 'boxes', sketch: 'sketches/boxes.ts', hold: 1 },
			{ name: 'Spaced Name', sketch: 'gone/sketch.ts', hold: 601, tiers: [] },
			{ name: 'far', page: 'pages/far.html', size: [0, 2], reference: 'grid', devices: ['iPad'] },
			{ name: 'lent', sketch: 'sketches/boxes.ts', hold: 1, reference: 'boxes-copied' },
			{ name: 'lone', sketch: 'sketches/boxes.ts', hold: 1, size: [4, 2], reference: 'missing' },
			{ name: 'twin', sketch: 'sketches/boxes.ts?far', hold: 1, samePicture: 'grid' },
			{ name: 'self', sketch: 'sketches/grid.ts', hold: 1, samePicture: 'self' },
		];
		expect(manifestProblems(bad, exists)).toEqual([
			'two tests are named boxes',
			'Spaced Name: use lowercase words joined by dashes',
			'Spaced Name: list each tier once, and at least one',
			'Spaced Name: hold at 0 to 600 seconds, not 601',
			'Spaced Name: gone/sketch.ts does not exist',
			'far: the size must be whole pixels, not 0 x 2',
			"far: the device iPad is not a runner's device",
			"far: its size differs from grid's",
			'lent: boxes-copied borrows its references, so it cannot lend them',
			'lone: the reference missing must name another test',
			'twin: it shares a picture with grid, which draws another scene',
			'self: the samePicture self must name another test',
		]);
	});
});

describe('the runs of a test', () => {
	it('opens a sketch on the image page with its tier, mode, hold time, preset, switches and size', () => {
		expect(RUNS.map((r) => r.id)).toEqual([
			'boxes-webgpu-pipelined',
			'boxes-webgpu-low-latency',
			'boxes-compat-pipelined',
			'boxes-compat-low-latency',
			'boxes-webgl2-pipelined',
			'boxes-webgl2-low-latency',
			'boxes-copied-webgl2-pipelined',
			'grid-webgpu',
			'grid-compat',
			'grid-webgl2',
		]);
		// The sketch's own query stays in its switch, and the slashes stay readable.
		expect(run('boxes-webgl2-low-latency').path).toBe(
			'/tests/pages/image.html?gpu=webgl2&latency=low&hold=1.5&preset=high&digest=on&size=4x2&sketch=/sketches/boxes.ts%3Fview%3Dfar',
		);
		expect(run('boxes-copied-webgl2-pipelined').path).toBe(
			'/tests/pages/image.html?gpu=webgl2&hold=1.5&preset=high&uploads=copy&digest=on&size=4x2&sketch=/sketches/boxes.ts%3Fview%3Dfar',
		);
		// A test that names its own preset draws with it alone.
		expect(run('grid-compat').path).toBe('/pages/grid.html?gpu=compat&preset=low&digest=on');
		expect(run('grid-compat').mode).toBeUndefined();
	});

	it('records the words of a test that names a shader list, and of every demo', () => {
		const [listed] = imageRuns([
			{
				name: 'listed',
				sketch: 'sketches/boxes.ts',
				hold: 1,
				tiers: ['webgl2'],
				wordList: 'a.txt',
			},
		]);
		expect(listed?.path).toBe(
			'/tests/pages/image.html?gpu=webgl2&hold=1&preset=high&permutations=record&digest=on&size=320x180&sketch=/sketches/boxes.ts',
		);
		expect(listed?.wordList).toBe('a.txt');
		expect(run('grid-webgl2').path).not.toContain('permutations=record');
		const demos = DEMOS.filter((demo) => demo.group !== 'Showcase');
		const demoTests = new Set(demos.map((demo) => `demo-${demo.name}`));
		const demoRuns = IMAGE_RUNS.filter((r) => demoTests.has(r.test));
		expect(new Set(demoRuns.map((r) => r.test)).size).toBe(demos.length);
		for (const demoRun of demoRuns) {
			expect(demoRun.wordList).toBe('examples/shader-permutations.txt');
			expect(demoRun.path).toContain('&permutations=record&');
			// The list's recording covers every GPU path that a demo test draws on, so a word that
			// the test finds and the list lacks is a recording's fault, not a path that it skips.
			expect(RECORD_GPUS as readonly string[]).toContain(demoRun.tier);
		}
	});

	it('names each word that a page asks for and its list lacks', () => {
		expect(unlistedWordProblems('a.txt', [0x10, 0x03000010], [0x10])).toEqual([
			'the page asks for the permutation word 0x03000010, which a.txt lacks, so a build with that list draws without it. Record the list again, as .dev/examples.md says under "The examples\' shader list".',
		]);
		// The word with the top bit set reads as an unsigned number on both sides.
		expect(unlistedWordProblems('a.txt', [0x80000000 | 0], [0x80000000])).toEqual([]);
	});

	it('fails a page that recorded no words, because its shader check judged nothing', () => {
		expect(unlistedWordProblems('a.txt', [], [0x10, 0x03000010])).toEqual([
			'the page recorded no permutation words, so the check against a.txt judged nothing. A held page records once its held frame has drawn.',
		]);
	});

	it("reads a run's shader list from the repository root, from the folder that the tests run in", () => {
		const before = process.cwd();
		try {
			// The picture tests run in tests/, where the list's own path names no file.
			process.chdir(join(REPO_ROOT, 'tests'));
			const words = runWordList('examples/shader-permutations.txt');
			expect(words).toContain(0);
			expect(words).toContain(0x03000010);
			expect(() => runWordList('examples/no-such-list.txt')).toThrow('not in the repository');
		} finally {
			process.chdir(before);
		}
	});

	it("adds a test's SwiftShader switches, and the flat sky's step count, only where SwiftShader draws", () => {
		expect(runIn(run('grid-compat'), 'chromium-swiftshader').path).toBe(
			'/pages/grid.html?gpu=compat&preset=low&digest=on&n=2&far=on&cloudSteps=0',
		);
		expect(runIn(run('grid-compat'), 'chrome-real-gpu').path).toBe(
			'/pages/grid.html?gpu=compat&preset=low&digest=on',
		);
		// A test with no SwiftShader switches of its own draws the flat sky there.
		expect(runIn(run('boxes-webgpu-pipelined'), 'chromium-swiftshader').path).toContain(
			'&cloudSteps=0',
		);
	});

	it('gives a switch that the page has its SwiftShader value, in place, and the flat sky last', () => {
		const [low] = imageRuns([
			{
				name: 'scene',
				sketch: 'sketches/s.ts?x=1',
				hold: 1,
				swiftShaderSwitches: ['preset=low', 'far'],
			},
		]);
		const path = runIn(low as ImageRun, 'chromium-swiftshader').path;
		expect(path).toContain('&preset=low&');
		expect(path).not.toContain('preset=high');
		expect(path.endsWith('&far&cloudSteps=0')).toBe(true);
		expect(path).toContain('sketch=/sketches/s.ts%3Fx%3D1');
	});

	it("sets a sketch's own switch on SwiftShader alone, as sketch:casters=plain", () => {
		const [lights] = imageRuns([
			{
				name: 'casters',
				sketch: 'sketches/s.ts?light=lamps&soft',
				hold: 1,
				swiftShaderSwitches: ['preset=medium', 'sketch:casters=plain'],
			},
		]);
		const path = runIn(lights as ImageRun, 'chromium-swiftshader').path;
		expect(path).toContain('&preset=medium&');
		expect(path).toContain('sketch=/sketches/s.ts%3Flight%3Dlamps%26soft%3D%26casters%3Dplain');
		expect(runIn(lights as ImageRun, 'chrome-real-gpu').path).toContain(
			'sketch=/sketches/s.ts%3Flight%3Dlamps%26soft',
		);
	});

	it('reads a SwiftShader size switch as the size of the picture it draws', () => {
		const [sized] = imageRuns([
			{
				name: 'scene',
				sketch: 'sketches/s.ts',
				hold: 1,
				size: [640, 360],
				swiftShaderSwitches: ['size=320x180'],
			},
		]);
		expect(runIn(sized as ImageRun, 'chromium-swiftshader').size).toEqual([320, 180]);
		expect(runIn(sized as ImageRun, 'chrome-real-gpu').size).toEqual([640, 360]);
	});

	it('names the first mode, which every later mode on the tier must match', () => {
		expect(run('boxes-compat-pipelined').sameAs).toBeUndefined();
		expect(run('boxes-compat-low-latency').sameAs).toBe('boxes-compat-pipelined');
	});

	it('fills in the tolerances, and the references that each run compares with', () => {
		expect(run('boxes-webgpu-pipelined')).toMatchObject({
			tolerance: TOLERANCE,
			deviceTolerance: DEVICE_TOLERANCE,
			timeoutSeconds: 60,
			reference: { test: 'boxes', tier: 'webgpu', devices: [] },
		});
		expect(run('boxes-copied-webgl2-pipelined')).toMatchObject({
			tolerance: { threshold: TOLERANCE.threshold, maxDiffRatio: 0.5 },
			reference: { test: 'boxes', tier: 'webgl2' },
		});
		expect(run('grid-webgl2').reference).toEqual({
			test: 'grid',
			tier: 'webgpu',
			devices: ['ipad'],
		});
	});

	it('refuses a test that borrows the references of a test the list lacks', () => {
		expect(() => imageRuns([{ name: 'a', sketch: 's.ts', hold: 0, reference: 'b' }])).toThrow(
			'a compares with the references of b, which the manifest lacks',
		);
	});
});

describe('the pictures that stand for every scene in a slow browser', () => {
	const cover = pictureCover(IMAGE_RUNS);
	/** The scene, and the names of its switches and of its sketch's own, whatever their values. */
	const shown = ({ scene, path }: ImageRun) => {
		const query = path.split('?').slice(1).join('?');
		const sketch = new URLSearchParams(query).get('sketch') ?? '';
		const names = [...`${query}&${sketch.split('?')[1] ?? ''}`.matchAll(/(?:^|&)([\w-]+)=?/g)];
		return `${scene} ${[...new Set(names.map(([, name]) => name))].sort().join(' ')}`;
	};

	it('draws each scene of the test pages with each set of its switches, once, on WebGL2', () => {
		const drawn = new Set(cover.map(shown));
		const missing = IMAGE_RUNS.filter(
			(run) =>
				run.tier === 'webgl2' &&
				run.scene.startsWith('tests/pages/') &&
				run.sameAs === undefined &&
				run.reference.test === run.test &&
				!drawn.has(shown(run)),
		);
		expect(missing.map(({ id }) => id)).toEqual([]);
		expect(cover.length).toBeGreaterThan(100);
		expect(cover.length).toBeLessThan(
			IMAGE_RUNS.filter(({ tier }) => tier === 'webgl2').length / 2,
		);
	});

	it('draws only WebGL2 pictures with a reference of their own', () => {
		for (const run of cover)
			expect([run.id, run.tier, run.sameAs, run.reference.test]).toEqual([
				run.id,
				'webgl2',
				undefined,
				run.test,
			]);
	});

	it('takes in a new scene and a new switch by themselves, and a new value of a switch as drawn', () => {
		const sketch = 'tests/pages/sketches/new-scene.ts';
		const runs = imageRuns([
			{ name: 'plain', sketch, hold: 0 },
			{ name: 'low', sketch, hold: 0, switches: ['glow=low'] },
			{ name: 'high', sketch, hold: 0, switches: ['glow=high'] },
			{ name: 'borrows', sketch, hold: 0, switches: ['other=1'], reference: 'plain' },
		]);
		expect(pictureCover(runs).map(({ test }) => test)).toEqual(['plain', 'low']);
	});
});

describe('the reference of a run', () => {
	it("is the environment's own in Playwright's runs, and becomes the reference", () => {
		expect(referenceOf(run('boxes-compat-pipelined'), REAL)).toEqual({
			file: 'chrome-real-gpu/compat/boxes.png',
			others: [],
			tolerance: TOLERANCE,
		});
	});

	it("takes SwiftShader's own tolerance on SwiftShader alone", () => {
		const swiftShader: Place = { environment: 'chromium-swiftshader' };
		const copied = run('boxes-copied-webgl2-pipelined');
		const threshold = TOLERANCE.threshold;
		const maxMeanDifference = TOLERANCE.maxMeanDifference;
		expect(referenceOf(copied, REAL).tolerance).toEqual({
			threshold,
			maxDiffRatio: 0.5,
			maxMeanDifference: BORROWED_MEAN_DIFFERENCE,
		});
		expect(referenceOf(copied, swiftShader).tolerance).toEqual({
			threshold,
			maxDiffRatio: 0.75,
			maxMeanDifference: BORROWED_MEAN_DIFFERENCE,
		});
		expect(referenceOf(run('boxes-compat-pipelined'), swiftShader).tolerance).toEqual(TOLERANCE);
	});

	it("is the real GPU's for another browser, at the device tolerance, and cannot become it", () => {
		const reference = referenceOf(run('boxes-webgl2-pipelined'), SAFARI);
		expect(reference.file).toBe('chrome-real-gpu/webgl2/boxes.png');
		expect(reference.tolerance).toEqual(DEVICE_TOLERANCE);
		expect(reference.fixed).toContain("add 'mac' to the test's devices");
	});

	it("is a device's own where the test records the device, with no mean bound", () => {
		expect(referenceOf(run('grid-webgpu'), IPAD)).toEqual({
			file: 'ipad/webgpu/grid.png',
			others: [],
			tolerance: { ...TOLERANCE, maxMeanDifference: DEVICE_TOLERANCE.maxMeanDifference },
		});
	});

	it("takes the spread that a device's machines measured between them", () => {
		const [measured] = imageRuns([
			{
				...(TESTS[2] as ImageTest),
				deviceReferenceTolerance: { maxDiffRatio: 0.01, maxMeanDifference: 2 },
			},
		]);
		expect(referenceOf(measured as ImageRun, IPAD)).toEqual({
			file: 'ipad/webgpu/grid.png',
			others: [],
			tolerance: { ...TOLERANCE, maxDiffRatio: 0.01, maxMeanDifference: 2 },
		});
	});

	it('is the references of another device with the same GPU, for a device that shares them', () => {
		const [shared] = imageRuns([
			{ ...(TESTS[0] as ImageTest), tiers: ['webgl2'], devices: ['sm-s926b', 'sm-s921b'] },
		]);
		expect(
			referenceOf(shared as ImageRun, { runner: 'sm-s921b-chrome', device: 'sm-s921b' }),
		).toEqual({
			file: 'sm-s926b/webgl2/boxes.png',
			others: [],
			tolerance: { ...TOLERANCE, maxMeanDifference: DEVICE_TOLERANCE.maxMeanDifference },
		});
	});

	it('belongs to the test and the tier that make it', () => {
		expect(referenceOf(run('boxes-copied-webgl2-pipelined'), REAL).fixed).toBe(
			'boxes-copied must draw the image of boxes, which alone makes this reference',
		);
		const grid = referenceOf(run('grid-webgl2'), IPAD);
		expect(grid.file).toBe('ipad/webgpu/grid.png');
		expect(grid.fixed).toBe(
			'every tier must draw the image of webgpu, which alone makes this reference',
		);
	});
});

describe('the files in the folder of references', () => {
	/** Every reference that the made-up tests need: both environments' sets, and the iPad's own. */
	const NEEDED = [
		...['chromium-swiftshader', 'chrome-real-gpu'].flatMap((set) => [
			...['webgpu', 'webgl2', 'compat'].map((tier) => `${set}/${tier}/boxes.png`),
			`${set}/webgpu/grid.png`,
		]),
		'ipad/webgpu/grid.png',
	];
	const without = (file: string) => NEEDED.filter((other) => other !== file);

	it('pass when each reference that some place compares with exists, and nothing else', () => {
		expect(referenceFileProblems(RUNS, NEEDED)).toEqual([]);
	});

	it('name a missing real-GPU reference, and the run on a Mac that makes it', () => {
		expect(referenceFileProblems(RUNS, without('chrome-real-gpu/compat/boxes.png'))).toEqual([
			'chrome-real-gpu/compat/boxes.png is missing. Make it: bun run test:images -g "boxes on compat", then bun run images:review --accept boxes',
		]);
	});

	it('name a missing SwiftShader reference, and the run with CI=1 that makes it', () => {
		expect(referenceFileProblems(RUNS, without('chromium-swiftshader/webgl2/boxes.png'))).toEqual([
			'chromium-swiftshader/webgl2/boxes.png is missing. Make it: CI=1 bun run test:images -g "boxes on webgl2", then bun run images:review --accept boxes',
		]);
	});

	it("name a device's missing reference, made by the checks plan on that device", () => {
		expect(referenceFileProblems(RUNS, without('ipad/webgpu/grid.png'))).toEqual([
			'ipad/webgpu/grid.png is missing. Make it: run the checks plan on ipad (.dev/devices.md), then bun run images:review --accept grid',
		]);
	});

	it('give the command of a run that the image page does not draw, without and with CI', () => {
		const command =
			'{ci}bun run test:browser image/cli-script.spec.ts -g "cli on webgl2", then bun run images:review --accept cli';
		const cli = {
			...run('boxes-webgl2-pipelined'),
			id: 'cli-webgl2',
			test: 'cli',
			reference: { test: 'cli', tier: 'webgl2' as const, devices: [] },
			make: command,
		};
		expect(referenceFileProblems([cli], [])).toEqual([
			`chrome-real-gpu/webgl2/cli.png is missing. Make it: ${command.replace('{ci}', '')}`,
			`chromium-swiftshader/webgl2/cli.png is missing. Make it: ${command.replace('{ci}', 'CI=1 ')}`,
		]);
	});

	it('name every missing reference of a new test, both sets', () => {
		const problems = referenceFileProblems(
			RUNS,
			NEEDED.filter((file) => !file.endsWith('grid.png')),
		);
		expect(problems.map((problem) => problem.split(' ')[0])).toEqual([
			'chrome-real-gpu/webgpu/grid.png',
			'chromium-swiftshader/webgpu/grid.png',
			'ipad/webgpu/grid.png',
		]);
	});

	it("need a device's references only on the tiers that the device draws", () => {
		const phoneRuns = imageRuns([{ ...(TESTS[0] as ImageTest), devices: ['sm-s926b'] }]);
		const boxes = NEEDED.filter((file) => file.endsWith('/boxes.png'));
		expect(referenceFileProblems(phoneRuns, boxes)).toEqual([
			'sm-s926b/webgl2/boxes.png is missing. Make it: run the checks plan on sm-s926b (.dev/devices.md), then bun run images:review --accept boxes',
		]);
		expect(referenceFileProblems(phoneRuns, [...boxes, 'sm-s926b/webgl2/boxes.png'])).toEqual([]);
	});

	it("need no references of its own for a device that shares another device's", () => {
		const phoneRuns = imageRuns([
			{ ...(TESTS[0] as ImageTest), devices: ['sm-s926b', 'sm-s921b'] },
		]);
		const boxes = NEEDED.filter((file) => file.endsWith('/boxes.png'));
		expect(referenceFileProblems(phoneRuns, [...boxes, 'sm-s926b/webgl2/boxes.png'])).toEqual([]);
	});

	it('name files that no test compares with: a tier that draws the first tier image, a device the test does not list, a test the manifest lacks', () => {
		const unused = [
			'chrome-real-gpu/webgl2/grid.png',
			'mac/webgpu/boxes.png',
			'chrome-real-gpu/webgpu/boxes-copied.png',
			'chromium-swiftshader/webgpu/gone.png',
		];
		expect(referenceFileProblems(RUNS, [...NEEDED, ...unused])).toEqual(
			unused
				.toSorted()
				.map(
					(file) => `${file} is a reference of no test. Delete it, or add its test to the manifest`,
				),
		);
	});
});

describe('the other drawings that a test records', () => {
	/** A test of one scene that keeps the two pictures of the iPad, on WebGL2. */
	const tied = (otherDrawings: readonly OtherDrawing[]): readonly ImageTest[] => [
		{
			name: 'tied',
			sketch: 'sketches/tied.ts',
			hold: 0,
			size: [20, 20],
			tiers: ['webgl2'],
			devices: ['ipad'],
			otherDrawings,
		},
	];
	const primary = 'ipad/webgl2/tied.png';
	const second = 'ipad/webgl2/tied.2.png';
	const digest = 'a'.repeat(64);
	const drawing = (over: Partial<OtherDrawing> = {}): OtherDrawing => ({
		place: 'ipad',
		tier: 'webgl2',
		file: second,
		sha256: digest,
		reason: 'a tied sample row',
		...over,
	});

	/** A 20 x 20 image of one colour, with an optional square block of another. */
	const picture = (
		at?: readonly [number, number],
		size = 1,
		rgb: readonly number[] = [200, 10, 10],
	) => {
		const width = 20;
		const height = 20;
		const data = new Uint8Array(width * height * 4);
		for (let i = 0; i < data.length; i += 4) data.set([10, 20, 30, 255], i);
		if (at) {
			for (let y = at[1]; y < at[1] + size; y++)
				for (let x = at[0]; x < at[0] + size; x++) data.set([...rgb, 255], (y * width + x) * 4);
		}
		return { width, height, data };
	};
	const problemsOf = (
		drawings: readonly OtherDrawing[],
		pictures: Readonly<Record<string, ReturnType<typeof picture>>>,
		digests: Readonly<Record<string, string>> = { [second]: digest },
	) =>
		otherDrawingProblems(
			imageRuns(tied(drawings)),
			(file) => digests[file],
			(file) => pictures[file],
		);

	it('pass while a picture differs only outside the guarded end rows and columns', () => {
		expect(problemsOf([drawing()], { [primary]: picture(), [second]: picture([3, 3]) })).toEqual(
			[],
		);
	});

	it('name a picture that differs inside the guarded end rows and columns', () => {
		expect(
			problemsOf([drawing()], { [primary]: picture(), [second]: picture([14, 14], 2) }),
		).toEqual([
			'tied: ipad/webgl2/tied.2.png differs from ipad/webgl2/tied.png in 2.500% of the guarded end rows and columns, and at most 0.100% may: an extra drawing must not absorb a fringe',
		]);
	});

	it('name a picture that differs nowhere outside the guarded end rows and columns', () => {
		expect(problemsOf([drawing()], { [primary]: picture(), [second]: picture() })).toEqual([
			'tied: ipad/webgl2/tied.2.png differs from ipad/webgl2/tied.png nowhere outside the guarded end rows and columns',
		]);
	});

	it('name a digest that does not match, and skip a missing file that the reference check names', () => {
		expect(
			problemsOf(
				[drawing()],
				{ [primary]: picture(), [second]: picture([3, 3]) },
				{
					[second]: 'b'.repeat(64),
				},
			),
		).toEqual([
			`tied: ipad/webgl2/tied.2.png has SHA-256 ${'b'.repeat(64)}, not the recorded ${digest}`,
		]);
		expect(problemsOf([drawing()], { [primary]: picture() }, {})).toEqual([]);
	});

	it('name a second drawing, a place or tier the test does not keep, the primary file, and a reason or digest that is missing', () => {
		const two = [drawing(), drawing({ file: 'ipad/webgl2/tied.3.png' })];
		const outside = drawing({ place: 'mac' });
		const wrongTier = drawing({ tier: 'webgpu' });
		const sameFile = drawing({ file: primary });
		const noReason = drawing({ reason: ' ' });
		const noDigest = drawing({ sha256: 'short' });
		expect(
			problemsOf(two, { [primary]: picture(), [second]: picture([3, 3]) }).concat(
				problemsOf([outside], { [primary]: picture(), [second]: picture([3, 3]) }),
				problemsOf([wrongTier], { [primary]: picture(), [second]: picture([3, 3]) }),
				problemsOf([sameFile], { [primary]: picture(), [second]: picture([3, 3]) }),
				problemsOf([noReason], { [primary]: picture(), [second]: picture([3, 3]) }),
				problemsOf([noDigest], { [primary]: picture(), [second]: picture([3, 3]) }),
			),
		).toEqual([
			'tied: at most one other drawing may be recorded, not 2',
			'tied: the other drawing ipad/webgl2/tied.2.png names the place mac, where the test keeps no pictures of its own',
			"tied: the other drawing ipad/webgl2/tied.2.png is on webgpu, and the test's references are on webgl2",
			'tied: the other drawing ipad/webgl2/tied.png is the primary reference',
			'tied: the other drawing ipad/webgl2/tied.2.png needs a reason',
			'tied: the other drawing ipad/webgl2/tied.2.png needs its SHA-256',
		]);
	});

	it('need the second file, and keep the set closed when it is not recorded', () => {
		const runs = imageRuns(tied([drawing()]));
		const primaryFiles = [
			'chrome-real-gpu/webgl2/tied.png',
			'chromium-swiftshader/webgl2/tied.png',
			'ipad/webgl2/tied.png',
		];
		const files = [...primaryFiles, 'ipad/webgl2/tied.2.png'];
		expect(referenceFileProblems(runs, files)).toEqual([]);
		expect(referenceFileProblems(runs, primaryFiles)).toEqual([
			`ipad/webgl2/tied.2.png is missing. Make it: run the checks plan on ipad (.dev/devices.md), then copy tied's candidate to ipad/webgl2/tied.2.png`,
		]);
		expect(referenceFileProblems(runs, [...files, 'ipad/webgl2/tied.3.png'])).toEqual([
			'ipad/webgl2/tied.3.png is a reference of no test. Delete it, or add its test to the manifest',
		]);
	});

	describe("in a run of the device's browser", () => {
		const [run] = imageRuns(tied([drawing()]));
		const place: Place = { runner: 'ipad-safari', device: 'ipad' };
		const keep = () => {
			writePng(join(dirs.references, primary), picture());
			writePng(join(dirs.references, second), picture([3, 3]));
		};
		/** Judges a drawing on a run that asks for every picture, and gives what the run saved. */
		const judged = (drawn: ReturnType<typeof picture>) => {
			keep();
			const kept = process.env.NULL3D_TAKE_IMAGES;
			process.env.NULL3D_TAKE_IMAGES = '1';
			try {
				expect(compareWithReference(run as ImageRun, place, drawn, dirs)).toEqual([]);
			} finally {
				if (kept === undefined) delete process.env.NULL3D_TAKE_IMAGES;
				else process.env.NULL3D_TAKE_IMAGES = kept;
			}
			const saved = join(dirs.drawn as string, 'ipad-safari/webgl2/tied.json');
			return JSON.parse(readFileSync(saved, 'utf8')) as CandidateFacts;
		};

		it('are compared beside the primary reference, at its tolerance', () => {
			expect(referenceOf(run as ImageRun, place)).toEqual({
				file: primary,
				others: [second],
				tolerance: { ...TOLERANCE, maxMeanDifference: DEVICE_TOLERANCE.maxMeanDifference },
			});
		});

		it('pass the second picture, and record which one matched', () => {
			expect(judged(picture([3, 3]))).toMatchObject({
				status: 'drawn',
				reference: second,
				matched: second,
				share: 0,
				shares: [
					{ reference: primary, share: 1 / 400 },
					{ reference: second, share: 0 },
				],
			});
		});

		it('pass the primary picture too', () => {
			expect(judged(picture())).toMatchObject({ reference: primary, matched: primary, share: 0 });
		});

		it('fail a third picture, and name the closest one', () => {
			keep();
			const third = picture([3, 3], 4);
			const [problem] = compareWithReference(run as ImageRun, place, third, dirs);
			expect(problem).toContain(
				`of pixels differ from the closest accepted drawing ${second}, and at most 0.100% may`,
			);
			expect(problem).toContain(`${second} 3.750%`);
			expect(problem).toContain(`${primary} 4.000%`);
		});
	});
});

describe('the pictures that two tests of one scene keep', () => {
	/**
	 * Two tests of the lights scene on one tier, which differ by the lights they create: `?scene=`
	 * picks a shape of area light. The two are the pair that the guard exists for.
	 */
	const sceneTests: readonly ImageTest[] = [
		{
			name: 'lights-rect',
			sketch: 'sketches/lights.ts?scene=rect',
			hold: 0,
			size: [4, 2],
			tiers: ['webgl2'],
		},
		{
			name: 'lights-tube',
			sketch: 'sketches/lights.ts?scene=tube',
			hold: 0,
			size: [4, 2],
			tiers: ['webgl2'],
		},
	];
	const sceneRuns = imageRuns(sceneTests);
	/** The contents of every reference of the made-up tests, from `pictures` by test name. */
	const contentsOf =
		(pictures: Readonly<Record<string, string>>) =>
		(file: string): string | undefined =>
			pictures[file.split('/').at(-1)?.replace('.png', '') as string];

	it('pass while the area-light scenes draw their own pictures', () => {
		const pictures = { 'lights-rect': 'light', 'lights-tube': 'light elsewhere' };
		expect(sharedReferenceProblems(sceneRuns, contentsOf(pictures))).toEqual([]);
	});

	// The fault that the guard exists for: four area-light scenes shared one black picture, and the
	// one-tier-apart pairs of a single test are no fault at all.
	it('pass while one test draws one picture on two tiers', () => {
		const runs = imageRuns([{ ...(sceneTests[0] as ImageTest), tiers: ['webgpu', 'webgl2'] }]);
		expect(sharedReferenceProblems(runs, contentsOf({ 'lights-rect': 'black' }))).toEqual([]);
	});

	it('name the pair that keeps one picture, with the reference to name', () => {
		const pictures = { 'lights-rect': 'black', 'lights-tube': 'black' };
		expect(sharedReferenceProblems(sceneRuns, contentsOf(pictures))).toEqual([
			"chrome-real-gpu/webgl2/lights-tube.png is the same picture as chrome-real-gpu/webgl2/lights-rect.png: lights-tube and lights-rect draw one scene and must draw it differently. If lights-tube must draw lights-rect's image, name lights-rect in its 'reference'",
			"chromium-swiftshader/webgl2/lights-tube.png is the same picture as chromium-swiftshader/webgl2/lights-rect.png: lights-tube and lights-rect draw one scene and must draw it differently. If lights-tube must draw lights-rect's image, name lights-rect in its 'reference'",
		]);
	});

	it('leave a test that borrows the references of the test it copies', () => {
		const runs = imageRuns([
			sceneTests[0] as ImageTest,
			{ ...(sceneTests[1] as ImageTest), reference: 'lights-rect' },
		]);
		const pictures = { 'lights-rect': 'black', 'lights-tube': 'black' };
		expect(sharedReferenceProblems(runs, contentsOf(pictures))).toEqual([]);
	});

	it('leave two tests that record the picture of one third test', () => {
		const runs = imageRuns([
			{ ...(sceneTests[0] as ImageTest), samePicture: 'lights-dark' },
			{ ...(sceneTests[1] as ImageTest), samePicture: 'lights-dark' },
		]);
		const pictures = { 'lights-rect': 'black', 'lights-tube': 'black' };
		expect(sharedReferenceProblems(runs, contentsOf(pictures))).toEqual([]);
	});

	it('leave the pair that records one picture', () => {
		const runs = imageRuns([
			sceneTests[0] as ImageTest,
			{ ...(sceneTests[1] as ImageTest), samePicture: 'lights-rect' },
		]);
		const pictures = { 'lights-rect': 'black', 'lights-tube': 'black' };
		expect(sharedReferenceProblems(runs, contentsOf(pictures))).toEqual([]);
	});
});

describe('the pictures of one scene that would pass as each other', () => {
	const runs = imageRuns([
		{
			name: 'floor',
			sketch: 'sketches/ssr.ts?ssr',
			hold: 0,
			size: [4, 2],
			tiers: ['webgpu', 'webgl2'],
		},
		{
			name: 'quarter',
			sketch: 'sketches/ssr.ts?ssr&quarter',
			hold: 0,
			size: [4, 2],
			tiers: ['webgpu', 'webgl2'],
		},
	]);
	/** Every reference of the made-up tests, from `pictures` by test name. */
	const picturesOf =
		(pictures: Readonly<Record<string, ReturnType<typeof image>>>) => (file: string) =>
			pictures[file.split('/').at(-1)?.replace('.png', '') as string];
	// A grid setting that the engine ignored moved one pixel by a few levels: the fault the check
	// exists for.
	const close = {
		floor: image([40, 40, 40]),
		quarter: image([40, 40, 40], { at: 3, rgb: [44, 40, 40] }),
	};

	it('pass while the two pictures differ past the tolerance', () => {
		const pictures = { floor: image([40, 40, 40]), quarter: image([90, 40, 40]) };
		expect(closeReferenceProblems(runs, picturesOf(pictures), [])).toEqual([]);
	});

	it('name each place whose two pictures would pass as each other', () => {
		const problems = closeReferenceProblems(runs, picturesOf(close), []);
		expect(problems).toHaveLength(4);
		expect(problems[0]).toStartWith(
			'chrome-real-gpu/webgl2/floor.png and chrome-real-gpu/webgl2/quarter.png would pass as each other',
		);
	});

	it('leave a pair whose reason holds on its tiers, and name the tiers it leaves out', () => {
		const reason = 'the quarter grid changes one pixel of this scene';
		expect(
			closeReferenceProblems(runs, picturesOf(close), [{ tests: ['quarter', 'floor'], reason }]),
		).toEqual([]);
		const problems = closeReferenceProblems(runs, picturesOf(close), [
			{ tests: ['floor', 'quarter'], tiers: ['webgpu'], reason },
		]);
		expect(problems).toHaveLength(2);
		expect(problems.every((problem) => problem.includes('/webgl2/'))).toBe(true);
	});

	it('name a recorded pair whose pictures no longer pass as each other', () => {
		const pictures = { floor: image([40, 40, 40]), quarter: image([90, 40, 40]) };
		expect(
			closeReferenceProblems(runs, picturesOf(pictures), [
				{ tests: ['floor', 'quarter'], reason: 'once close' },
			]),
		).toEqual([
			'tests/image/close-pictures.ts records floor and quarter, whose pictures no longer pass as each other there. Remove the entry',
		]);
	});
});

describe('comparing an image with its reference', () => {
	const boxes = () => run('boxes-webgpu-pipelined');
	const base = (place: string, tier: string, test: string) =>
		join(dirs.candidates, place, tier, test);

	it('saves an image without a reference as a new candidate', () => {
		const problems = compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('there is no reference chrome-real-gpu/webgpu/boxes.png yet');
		const saved = base('chrome-real-gpu', 'webgpu', 'boxes');
		expect(facts(`${saved}.json`)).toEqual({
			test: 'boxes',
			tier: 'webgpu',
			mode: 'pipelined',
			drawnIn: 'chrome-real-gpu',
			status: 'new',
			reference: 'chrome-real-gpu/webgpu/boxes.png',
			tolerance: TOLERANCE,
			// CI's own drawing names its run, which a software-GPU reference needs.
			...(ciRunOf(process.env) && { ciRun: ciRunOf(process.env) }),
		});
		expect(readPng(`${saved}.png`)).toEqual(image([10, 20, 30]));
	});

	it('keeps the device facts that the page reported with a candidate', () => {
		const page = pageFactsOf({
			ok: true,
			tier: 'webgpu',
			hdr: true,
			multiDraw: false,
			mode: { build: 'threaded', pipelined: true },
			depth: 'reversed',
			clipControl: false,
			drewAsked: true,
			pixels: 'AAAA',
			sketch: { noise: 1 },
		});
		compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs, page);
		const saved = base('chrome-real-gpu', 'webgpu', 'boxes');
		expect(facts(`${saved}.json`)).toMatchObject({
			page: {
				tier: 'webgpu',
				hdr: true,
				multiDraw: false,
				mode: { build: 'threaded', pipelined: true },
				depth: 'reversed',
				clipControl: false,
				drewAsked: true,
			},
		});
		// The pixels and the sketch's messages stay out of the facts.
		const written = JSON.stringify(facts(`${saved}.json`));
		expect(written).not.toContain('pixels');
		expect(written).not.toContain('noise');
	});

	it('names the CI run that drew an image only inside GitHub Actions, not in a local CI=1 run', () => {
		expect(ciRunOf({ GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '40109903483' })).toBe('40109903483');
		expect(ciRunOf({ CI: '1' })).toBeUndefined();
		expect(ciRunOf({ CI: 'true', GITHUB_RUN_ID: '1' })).toBeUndefined();
		expect(ciRunOf({ GITHUB_ACTIONS: 'true' })).toBeUndefined();
	});

	it("passes a reference within the test's bound of free pixel grouping only on an Apple GPU without multisampling", () => {
		const square = (step: number) => {
			const data = new Uint8Array(4 * 10 * 10).fill(100);
			for (let k = 0; k < 5; k++) data[k * 4 * 7] = 100 + step;
			return { width: 10, height: 10, data };
		};
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), square(0));
		const grouped: ImageRun = { ...boxes(), freeGrouping: { none: { pixels: 5, levels: 40 } } };
		const drawn = (step: number, antialias: string, test: ImageRun = grouped) =>
			compareWithReference(test, REAL, square(step), dirs, { gpuVendor: 'apple', antialias });
		expect(drawn(40, 'none')).toEqual([]);
		expect(drawn(41, 'none')).not.toEqual([]);
		// Only the mode that the test measured, and only for a test that measured one.
		expect(drawn(40, 'fxaa')).not.toEqual([]);
		expect(drawn(40, 'msaa')).not.toEqual([]);
		expect(drawn(40, 'none', boxes())).not.toEqual([]);
	});

	it('passes an image within the tolerance, and saves nothing', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		expect(compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs)).toEqual([]);
		expect(existsSync(dirs.candidates)).toBe(false);
	});

	it("prints a passing picture's share only when the run asks for it", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		const quiet: string[] = [];
		const loud: string[] = [];
		const print = console.log;
		try {
			console.log = (...parts: unknown[]) => void quiet.push(parts.join(' '));
			delete process.env.NULL3D_IMAGE_SHARES;
			compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs);
			console.log = (...parts: unknown[]) => void loud.push(parts.join(' '));
			process.env.NULL3D_IMAGE_SHARES = '0.000% should read the same';
			const drawn = image([10, 20, 30], { at: 5, rgb: [10, 20, 31] });
			expect(compareWithReference(boxes(), REAL, drawn, dirs)).toEqual([]);
		} finally {
			console.log = print;
			delete process.env.NULL3D_IMAGE_SHARES;
		}
		expect(quiet.filter((line) => line.includes('of pixels differ'))).toEqual([]);
		expect(loud.join('\n')).toContain('of pixels differ from');
		expect(loud.join('\n')).toContain('the limit is');
	});

	it('fails a wrong reference with the new image, a diff and a copy of the reference', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		// One pixel of eight is another color: 12.5% of the image, far over the 0.1% allowed.
		const drawn = image([10, 20, 30], { at: 5, rgb: [250, 20, 30] });
		const [problem] = compareWithReference(boxes(), REAL, drawn, dirs);
		expect(problem).toContain(
			'12.500% of pixels differ from the reference chrome-real-gpu/webgpu/boxes.png, and at most 0.100% may',
		);
		const saved = base('chrome-real-gpu', 'webgpu', 'boxes');
		expect(readdirSync(join(saved, '..')).sort()).toEqual([
			'boxes-diff.png',
			'boxes-reference.png',
			'boxes.json',
			'boxes.png',
		]);
		expect(facts(`${saved}.json`)).toMatchObject({ status: 'changed', share: 0.125 });
		// The diff marks the differing pixel in red.
		const diff = readPng(`${saved}-diff.png`).data;
		expect([...diff.subarray(5 * 4, 5 * 4 + 3)]).toEqual([255, 0, 0]);
		expect(readPng(`${saved}-reference.png`)).toEqual(image([10, 20, 30]));
	});

	it('fails an even shift that no pixel shows past the threshold, and names the channel', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		// Every pixel's blue rises by 20 levels: under the threshold at each pixel, so no pixel counts.
		const [problem] = compareWithReference(boxes(), REAL, image([10, 20, 50]), dirs);
		expect(problem).toStartWith(
			`blue moves by 20.00 levels of 255 per pixel on average from the reference chrome-real-gpu/webgpu/boxes.png, and at most ${levels(TOLERANCE.maxMeanDifference)} may. The new image is `,
		);
		expect(facts(`${base('chrome-real-gpu', 'webgpu', 'boxes')}.json`)).toMatchObject({
			status: 'changed',
			share: 0,
			mean: { channel: 'blue', levels: 20 },
		});
	});

	it("leaves another browser's mean difference unbounded against the real-GPU references", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		expect(compareWithReference(boxes(), SAFARI, image([10, 20, 50]), dirs)).toEqual([]);
	});

	it('widens the mean difference for a software run off Linux, and keeps it on Linux', () => {
		const software: Place = { environment: 'chromium-swiftshader' };
		writePng(join(dirs.references, 'chromium-swiftshader/webgpu/boxes.png'), image([10, 20, 30]));
		// Two levels: past the default bound, within the local run's widened one.
		const problems = compareWithReference(boxes(), software, image([12, 20, 30]), dirs);
		if (process.platform === 'linux') expect(problems).toHaveLength(1);
		else expect(problems).toEqual([]);
	});

	it("fails an image of another size than the reference's", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), {
			width: 2,
			height: 2,
			data: new Uint8Array(16),
		});
		expect(compareWithReference(boxes(), REAL, image([1, 2, 3]), dirs)[0]).toContain(
			'the image is 4 x 2, and the reference chrome-real-gpu/webgpu/boxes.png is 2 x 2',
		);
	});

	/** Runs `save` with the request for drawings on, and puts the setting back afterwards. */
	const asking = (save: () => void) => {
		const kept = process.env.NULL3D_TAKE_IMAGES;
		process.env.NULL3D_TAKE_IMAGES = '1';
		try {
			save();
		} finally {
			if (kept === undefined) delete process.env.NULL3D_TAKE_IMAGES;
			else process.env.NULL3D_TAKE_IMAGES = kept;
		}
	};

	it('keeps no drawing of a passing image unless the run asks for it', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		expect(compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs)).toEqual([]);
		expect(existsSync(dirs.drawn as string)).toBe(false);
	});

	it('keeps the image that a passing run drew when the run asks for its drawings', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		asking(() => {
			expect(compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs)).toEqual([]);
		});
		const saved = join(dirs.drawn as string, 'chrome-real-gpu', 'webgpu', 'boxes');
		// A drawing holds the image and its facts, and no diff or reference copy.
		expect(readdirSync(join(saved, '..')).sort()).toEqual(['boxes.json', 'boxes.png']);
		expect(facts(`${saved}.json`)).toMatchObject({ status: 'drawn', share: 0 });
		expect(readPng(`${saved}.png`)).toEqual(image([10, 20, 30]));
	});

	it('keeps a drawing that differs from its reference, and one that cannot become a reference, with the reason', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		const drawn = image([10, 20, 30], { at: 5, rgb: [250, 20, 30] });
		asking(() => {
			compareWithReference(boxes(), REAL, drawn, dirs);
			// The copy borrows boxes's reference, so it makes no reference of its own.
			compareWithReference(borrowedRun(boxes(), 'boxes-copied'), REAL, drawn, dirs);
		});
		const saved = join(dirs.drawn as string, 'chrome-real-gpu', 'webgpu');
		expect(readdirSync(saved).sort()).toEqual([
			'boxes-copied.json',
			'boxes-copied.png',
			'boxes.json',
			'boxes.png',
		]);
		expect(facts(join(saved, 'boxes.json'))).toMatchObject({ status: 'drawn', share: 0.125 });
		expect(facts(join(saved, 'boxes-copied.json'))).toMatchObject({
			status: 'drawn',
			reference: 'chrome-real-gpu/webgpu/boxes.png',
			fixed: expect.stringContaining('must draw the image of boxes'),
		});
	});

	it('keeps the drawing of a tier that must draw another tier, with the reason', () => {
		// The grid test's later tiers draw the first tier's picture, so only the first owns a reference.
		asking(() => compareWithReference(run('grid-compat'), REAL, image([10, 20, 30]), dirs));
		const saved = join(dirs.drawn as string, 'chrome-real-gpu', 'compat', 'grid.json');
		expect(facts(saved)).toMatchObject({
			status: 'drawn',
			tier: 'compat',
			reference: 'chrome-real-gpu/webgpu/grid.png',
			fixed: expect.stringContaining('every tier must draw the image of webgpu'),
		});
	});

	it('keeps the candidate of the first mode that differs, until the test runs again', () => {
		compareWithReference(boxes(), REAL, image([10, 20, 30]), dirs);
		compareWithReference(run('boxes-webgpu-low-latency'), REAL, image([90, 20, 30]), dirs);
		const saved = base('chrome-real-gpu', 'webgpu', 'boxes');
		expect(facts(`${saved}.json`).mode).toBe('pipelined');
		clearCandidate(boxes(), REAL, dirs);
		expect(existsSync(`${saved}.json`)).toBe(false);
		expect(existsSync(`${saved}.png`)).toBe(false);
	});

	it("saves another browser's image under its runner, with why it cannot become the reference", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgl2/boxes.png'), image([10, 20, 30]));
		const drawn = image([10, 20, 30], { at: 0, rgb: [250, 20, 30] });
		expect(compareWithReference(run('boxes-webgl2-pipelined'), SAFARI, drawn, dirs)).toHaveLength(
			1,
		);
		const saved = facts(`${base('mac-safari', 'webgl2', 'boxes')}.json`);
		expect(saved).toMatchObject({ drawnIn: 'mac-safari', tolerance: DEVICE_TOLERANCE });
		expect(saved.fixed).toContain("add 'mac' to the test's devices");
		clearCandidates(SAFARI, dirs);
		expect(existsSync(join(dirs.candidates, 'mac-safari'))).toBe(false);
	});
});

describe('the picture of the spot cookies demo', () => {
	/** A patch of the floor that lies in the shadow of the middle plinth, in pixels. */
	const shadow = { left: 362, top: 320, width: 40, height: 20 };
	/** The floor's color beside that patch where the rose window's lamp and the other one light it. */
	const lit = [20, 12, 4];

	it('fails a drawing whose lamps cast no shadow on the dark floor', () => {
		for (const environment of ['chrome-real-gpu', 'chromium-swiftshader'] as const) {
			const drawn = manifestRun('demo-spot-cookies', 'webgpu', 'pipelined');
			const { tolerance } = referenceOf(drawn, { environment });
			// The picture of a Mac with an Apple GPU stands for both places: the test compares it with a copy
			// of itself.
			const reference = readPng(
				join(REPO_ROOT, 'tests/image/references/chrome-real-gpu/webgpu/demo-spot-cookies.png'),
			);
			const unshadowed = { ...reference, data: new Uint8Array(reference.data) };
			for (let y = shadow.top; y < shadow.top + shadow.height; y++)
				for (let x = shadow.left; x < shadow.left + shadow.width; x++)
					unshadowed.data.set(lit, (y * reference.width + x) * 4);
			const passes = (limits: typeof tolerance) =>
				withinTolerance(compareImages(reference, unshadowed, limits.threshold), limits);
			expect(passes(tolerance)).toBe(false);
			// The default limits pass it, so the demo needs its own.
			expect(passes(TOLERANCE)).toBe(true);
		}
	});
});

describe("judging a run's result", () => {
	const referenceOfBoxes = () =>
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));

	it('passes the image of the tier, mode and hold time that the run asked for', () => {
		referenceOfBoxes();
		const result = resultOf(image([10, 20, 30]), engineFacts('webgpu'));
		expect(imageProblems(run('boxes-webgpu-pipelined'), result, REAL, undefined, dirs)).toEqual([]);
	});

	it('fails a picture that lacks a draw, and saves no candidate of it', () => {
		const lostDraws = [missingVariantWarning('a material', 0x124, false)];
		const result = resultOf(image([10, 20, 30]), { ...engineFacts('webgpu'), lostDraws });
		const judged = () =>
			imageProblems(run('boxes-webgpu-pipelined'), result, REAL, undefined, dirs);
		expect(judged()).toEqual([expect.stringContaining('0x00000124')]);
		expect(existsSync(dirs.candidates)).toBe(false);
		result.lostDraws = undefined;
		judged();
		expect(existsSync(dirs.candidates)).toBe(true);
	});

	it('fails another tier, thread mode or hold time, GPU errors, and wrong values', () => {
		referenceOfBoxes();
		const lowLatency = ENGINE_MODES[1];
		const result = resultOf(image([10, 20, 30]), {
			...engineFacts('webgpu-compat', lowLatency, 2),
			errors: ['a view is invalid'],
		});
		expect(imageProblems(run('boxes-webgpu-pipelined'), result, REAL, undefined, dirs)).toEqual([
			'GPU error: a view is invalid',
			'drew on webgpu-compat, not webgpu',
			'ran low latency',
			'drew on sketch-worker, expected render-worker',
			'held at 2 seconds, not 1.5',
		]);
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/grid.png'), image([10, 20, 30]));
		const grid = resultOf(image([10, 20, 30]), { visible: [2, 1] });
		expect(imageProblems(run('grid-webgpu'), grid, REAL, undefined, dirs)).toEqual([
			'visible is [2,1], not [1,2]',
		]);
		const noMode = resultOf(image([10, 20, 30]), { tier: 'webgpu' });
		expect(imageProblems(run('boxes-webgpu-pipelined'), noMode, REAL, undefined, dirs)).toEqual([
			'the page reported no thread mode',
			'the engine did not hold at 1.5 seconds',
		]);
	});

	it('lets a few pixels differ by one level between modes, on the tier that a test names', () => {
		const lenient = imageRuns([{ ...(TESTS[0] as ImageTest), modeRounding: { compat: 1 } }]);
		const judged = (tier: 'webgpu' | 'compat', ...odd: readonly number[][]) => {
			const reported = tier === 'compat' ? 'webgpu-compat' : 'webgpu';
			const later = image([10, 20, 30]);
			for (const [n, rgb] of odd.entries()) later.data.set(rgb, n * 4);
			const second = lenient.find(({ id }) => id === `boxes-${tier}-low-latency`) as ImageRun;
			return imageProblems(
				second,
				resultOf(later, engineFacts(reported, ENGINE_MODES[1])),
				REAL,
				resultOf(image([10, 20, 30]), engineFacts(reported)),
				dirs,
			).filter((problem) => problem.includes('first thread mode')).length;
		};
		expect(judged('compat', [10, 21, 29])).toBe(0);
		expect(judged('compat', [10, 22, 30])).toBe(1);
		expect(judged('compat', [10, 21, 30], [10, 21, 30])).toBe(1);
		expect(judged('webgpu', [10, 21, 30])).toBe(1);
	});

	it("fails a WebGPU device without core features, and one with them in Chrome's compatibility mode", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/grid.png'), image([1, 2, 3]));
		const drawn = (core: boolean, tier: string) =>
			resultOf(image([1, 2, 3]), { visible: [1, 2], tier, core });
		expect(
			imageProblems(run('grid-webgpu'), drawn(false, 'webgpu'), REAL, undefined, dirs),
		).toEqual(['the device lacks core features']);
		const compat = drawn(true, 'webgpu-compat');
		expect(imageProblems(run('grid-compat'), compat, REAL, undefined, dirs)).toEqual([
			'the device has core features, so it drew outside compatibility mode',
		]);
		// Safari and Firefox give a core device for every request.
		expect(imageProblems(run('grid-compat'), compat, SAFARI, undefined, dirs)).toEqual([]);
	});

	it('fails a mode whose pixels differ at all from the first mode on the tier', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		const first = resultOf(image([10, 20, 30]), engineFacts('webgpu'));
		const later = resultOf(
			image([10, 20, 30], { at: 3, rgb: [10, 20, 31] }),
			engineFacts('webgpu', ENGINE_MODES[1]),
		);
		expect(imageProblems(run('boxes-webgpu-low-latency'), later, REAL, first, dirs)).toEqual([
			'1 pixels differ from the image of the first thread mode, which every mode must draw',
		]);
	});

	it("names the bound of an Apple GPU without multisampling when a mode's pixels pass it", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		const apple = { gpuVendor: 'apple', antialias: 'none' };
		const first = resultOf(image([10, 20, 30]), { ...engineFacts('webgpu'), ...apple });
		const later = resultOf(image([10, 20, 30], { at: 3, rgb: [10, 20, 31] }), {
			...engineFacts('webgpu', ENGINE_MODES[1]),
			...apple,
		});
		const grouped = (levels: number) => ({
			...run('boxes-webgpu-low-latency'),
			freeGrouping: { none: { pixels: 1, levels } },
		});
		expect(imageProblems(grouped(1), later, REAL, first, dirs)).toEqual([]);
		expect(imageProblems(grouped(0), later, REAL, first, dirs)).toEqual([
			'1 pixels differ from the image of the first thread mode, by up to 1 levels, and the test lets an Apple GPU drawing with none anti-aliasing differ at 1 pixels by up to 0 levels',
		]);
		// A test without a bound, and a mode that drew with other anti-aliasing, must match exactly.
		expect(imageProblems(run('boxes-webgpu-low-latency'), later, REAL, first, dirs)).toEqual([
			'1 pixels differ from the image of the first thread mode, which every mode must draw',
		]);
		const fxaa = { ...later, antialias: 'fxaa' };
		expect(imageProblems(grouped(1), fxaa, REAL, first, dirs)).toEqual([
			'1 pixels differ from the image of the first thread mode, which every mode must draw',
		]);
	});

	it("uses a test's bound only on an Apple GPU, for the anti-aliasing that the frames drew with", () => {
		const none = { pixels: 250, levels: 24 };
		const test = { freeGrouping: { none } };
		expect(freeGroupingOf(test, { gpuVendor: 'apple', antialias: 'none' })).toBe(none);
		expect(
			freeGroupingOf(test, {
				gpuVendor: 'angle (apple, angle metal renderer: apple m3 max)',
				antialias: 'none',
			}),
		).toBe(none);
		expect(freeGroupingOf(test, { gpuVendor: 'apple', antialias: 'fxaa' })).toBeUndefined();
		expect(freeGroupingOf(test, { gpuVendor: 'apple', antialias: 'msaa' })).toBeUndefined();
		expect(freeGroupingOf(test, { gpuVendor: 'nvidia', antialias: 'none' })).toBeUndefined();
		expect(freeGroupingOf({}, { gpuVendor: 'apple', antialias: 'none' })).toBeUndefined();
		expect(withinFreeGrouping({ count: 250, levels: 24 }, none)).toBe(true);
		expect(withinFreeGrouping({ count: 251, levels: 1 }, none)).toBe(false);
		expect(withinFreeGrouping({ count: 1, levels: 25 }, none)).toBe(false);
	});

	it('gives a bound only to the tiers and modes that a test measured', () => {
		const bounded = IMAGE_RUNS.filter((r) => r.freeGrouping !== undefined);
		expect(bounded.map((r) => `${r.id} ${JSON.stringify(r.freeGrouping)}`).sort()).toEqual([
			's5-single-sample-compat-low-latency {"none":{"pixels":250,"levels":24}}',
			's5-single-sample-compat-pipelined {"none":{"pixels":250,"levels":24}}',
			's5-single-sample-webgpu-low-latency {"none":{"pixels":250,"levels":24}}',
			's5-single-sample-webgpu-pipelined {"none":{"pixels":250,"levels":24}}',
		]);
	});

	it('fails a mode that handed the GPU other commands or bytes than the first mode', () => {
		const drawn = (capture: string) => ({
			ok: true,
			digests: ['frame 121: 00', 'load frames: none', capture],
		});
		expect(
			digestProblems(drawn('capture of frame 121: aa'), drawn('capture of frame 121: aa')),
		).toEqual([]);
		expect(
			digestProblems(drawn('capture of frame 121: aa'), drawn('capture of frame 121: ab')),
		).toEqual([
			'the engine handed the GPU other commands or bytes than in the first thread mode: capture of frame 121: ab, where the first mode had capture of frame 121: aa',
		]);
		expect(digestProblems(drawn('capture of frame 121: aa'), { ok: true })).toEqual([
			'a thread mode published no digests of what the engine handed the GPU',
		]);
		expect(digestProblems({ ok: true }, { ok: true })).toEqual([]);
	});

	it('fails an image of the wrong size or byte count', () => {
		const small = { ...resultOf(image([1, 2, 3])), width: 2 };
		expect(imageProblems(run('grid-webgpu'), small, REAL, undefined, dirs)).toEqual([
			'visible is undefined, not [1,2]',
			'the image is 2 x 2 pixels, not 4 x 2',
		]);
		const short = { ...resultOf(image([1, 2, 3]), { visible: [1, 2] }), pixels: 'AAAA' };
		expect(imageProblems(run('grid-webgpu'), short, REAL, undefined, dirs)).toEqual([
			'the image holds 3 bytes, not the 32 of 4 x 2 RGBA8 pixels',
		]);
	});

	it('refuses a software GPU in a real-GPU run, and takes one on SwiftShader', () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/grid.png'), image([1, 2, 3]));
		writePng(join(dirs.references, 'chromium-swiftshader/webgpu/grid.png'), image([1, 2, 3]));
		const adapter = 'google swiftshader SwiftShader Device (Subzero)';
		const result = resultOf(image([1, 2, 3]), { visible: [1, 2], adapter });
		expect(imageProblems(run('grid-webgpu'), result, REAL, undefined, dirs)).toEqual([
			`drew on a software GPU: ${adapter}`,
		]);
		const swiftshader: Place = { environment: 'chromium-swiftshader' };
		expect(imageProblems(run('grid-webgpu'), result, swiftshader, undefined, dirs)).toEqual([]);
	});

	it("compares a behavior test's live image with a manifest test's references, under its own name", () => {
		writePng(join(dirs.references, 'chrome-real-gpu/webgpu/boxes.png'), image([10, 20, 30]));
		const borrowed: ImageRun = borrowedRun(run('boxes-webgpu-low-latency'), 'retain');
		expect(borrowed.hold).toBeUndefined();
		expect(borrowed.sameAs).toBeUndefined();
		const live = resultOf(image([90, 20, 30]), engineFacts('webgpu', ENGINE_MODES[1], null));
		expect(imageProblems(borrowed, live, REAL, undefined, dirs)[0]).toContain(
			'100.000% of pixels differ from the reference chrome-real-gpu/webgpu/boxes.png',
		);
		const saved = facts(join(dirs.candidates, 'chrome-real-gpu/webgpu/retain.json'));
		expect(saved.fixed).toBe(
			'retain must draw the image of boxes, which alone makes this reference',
		);
	});
});

describe('environmentNamed', () => {
	it('takes the Playwright projects that name an environment, and refuses others', () => {
		expect(environmentNamed('chromium-swiftshader')).toBe('chromium-swiftshader');
		expect(() => environmentNamed('production build')).toThrow(
			'image tests run in the Playwright projects chromium-swiftshader and chrome-real-gpu, not production build',
		);
	});
});

describe('reportProblems', () => {
	it('names every error of a test that expects none', () => {
		expect(reportProblems(['E1206: a', 'E1101: b'], undefined)).toEqual(['E1206: a', 'E1101: b']);
	});

	it('lets the expected error pass and no other', () => {
		expect(reportProblems(['E1206: lacks colors', 'E1101: b'], 'lacks colors')).toEqual([
			'E1101: b',
		]);
	});

	it('fails when the expected error does not come', () => {
		expect(reportProblems([], 'lacks colors')).toEqual([
			'the page did not report the error that its test expects: lacks colors',
		]);
	});
});
