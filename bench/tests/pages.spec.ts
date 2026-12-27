// The benchmark pages of both engines: each page's short benchmark run, and the hold frames of the
// three.js pages, which must show the scene. The image test manifest compares null3D's hold frames
// with their references, and the parity command compares them with three.js's.
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { defaultEnvironment } from '../../packages/cli/src/browser.js';
import { writePng } from '../../packages/cli/src/png.js';
import { lostDraws } from '../../tests/lib/browser-test.js';
import {
	AT_REST_MARGIN_PIXELS,
	type OcclusionTurnsResult,
	occlusionTurnsProblems,
} from '../../tests/pages/lib/occlusion';
import { BENCH_SCENES, isNull3dPage, type PageKind, pagePath, SCENE_CODE } from '../lib/parity';
import type { TraceSecond } from '../pages/lib/trace';
import { S5_BACKGROUND } from '../scenes/s5';
import { S7_COUNT } from '../scenes/s7';
import {
	BACKGROUND,
	createS4,
	PARITY_CANVAS,
	S2_NODES_PER_TREE,
	S4_FOG,
	s2Trees,
} from '../scenes/spec';
import { openPage, type PageReport, RESULT_TIMEOUT_MS, runPage } from './open-page';

// Each test opens a page of its own, so the tests run on any worker and in any shard.
test.describe.configure({ mode: 'parallel' });

const SCENES = BENCH_SCENES;
/** The pages each scene is tested on, with the renderer each one reports. */
const PAGES: { kind: PageKind; renderer: string }[] = [
	{ kind: 'threejs-webgl', renderer: 'webgl' },
	{ kind: 'threejs-webgpu', renderer: 'webgpu' },
	{ kind: 'null3d-webgpu', renderer: 'null3d' },
	{ kind: 'null3d-webgl2', renderer: 'null3d' },
	{ kind: 'null3d-compat', renderer: 'null3d' },
	{ kind: 'null3d-webgpu-low', renderer: 'null3d' },
	{ kind: 'null3d-webgl2-low', renderer: 'null3d' },
];

/** Where the three.js hold frames are saved, for people to review. */
const IMAGE_DIR = join(import.meta.dirname, '../../test-results/bench');
/** A channel this close to the background's still counts as background: sRGB encoding rounds. */
const BACKGROUND_TOLERANCE = 2;
/**
 * An image counts as blank unless more than this share of its pixels differs from the background.
 * S2's small trees cover less than 1% of its hold frame, so its bar is lower. S3's floor covers
 * most of its frame, so its bar is higher. S6's sky leaves no background, so a tenth of its bar
 * counts the pixels at sharp edges instead: the city's hold frames hold 2 to 5% of them, and a sky
 * alone almost none.
 */
const MIN_DRAWN_SHARE: Record<(typeof SCENES)[number], number> = {
	s1: 0.01,
	's1-static': 0.01,
	's1-cells': 0.002,
	s2: 0.005,
	s3: 0.1,
	s4: 0.5,
	s5: 0.3,
	s6: 0.1,
	s7: 0.01,
};
/**
 * Each scene's background color. S4's is its fog's color. S6's sky covers its background, so its
 * frame has none: the test then checks that the frame holds more than a sky.
 */
const BACKGROUNDS: Record<(typeof SCENES)[number], string | null> = {
	s1: BACKGROUND,
	's1-static': BACKGROUND,
	's1-cells': BACKGROUND,
	s2: BACKGROUND,
	s3: BACKGROUND,
	s4: S4_FOG.color,
	s5: S5_BACKGROUND,
	s6: null,
	s7: null,
};
/**
 * Pages whose renderer cannot draw their scene on the GPU that the tests draw with. WebGLRenderer's
 * shader for S3's 256 point lights needs more than the 1,024 uniform vectors that a Mac's GPU
 * gives a fragment shader, so the shader fails to build there, and the page must say so.
 * SwiftShader gives 4,096, and the shader builds, but only after minutes, so the tests leave the
 * page out on SwiftShader.
 */
const CANNOT_DRAW: readonly string[] = ['s3 on threejs-webgl'];
const SWIFTSHADER = defaultEnvironment() === 'chromium-swiftshader';
/** The instance count of the short benchmark runs. */
const SHORT_RUN_COUNT = 1000;
/** S5's characters in the short benchmark runs: a crowd that SwiftShader skins in time. */
const S5_SHORT_RUN_COUNT = 20;
/**
 * The scenes whose canvas fills the window at the quality preset's pixel ratio, as a full-screen
 * app on a phone does, and whose pages record a trace of each second.
 */
const PHONE_SCENES: readonly (typeof SCENES)[number][] = ['s4', 's5', 's6'];
const isPhoneScene = (scene: (typeof SCENES)[number]) => PHONE_SCENES.includes(scene);
/**
 * The scenes that keep SwiftShader's processor busy, so that two runs of one side by side can
 * measure no whole second: the phone scenes, and S7, whose reflection fills the ground to the
 * horizon and whose null3D pages draw a few tenths of a frame a second there.
 */
const TURN_SCENES: readonly (typeof SCENES)[number][] = [...PHONE_SCENES, 's7'];
/**
 * Pages that SwiftShader draws too slowly for the tests: S4's three.js twins take minutes over their
 * first frames, with shadows in cascades over 5,000 objects. S6's twin on WebGPURenderer held no
 * frame of the whole city in 90 seconds. On CI's runners, S6's null3D pages took 30 to 45 seconds
 * to start and drew 0.14 to 0.23 frames a second at 1,000 objects, so two of five short runs gave no
 * result in 90 seconds. S6's twin on WebGLRenderer draws about one frame in 8 seconds there, and
 * the busy software GPU then held the next test's browser context past its time limit. The tests
 * run these pages on real GPUs only. S6's image tests still draw null3D's held frames on
 * SwiftShader, and its scene-code page still runs here.
 */
const TOO_SLOW_FOR_SWIFTSHADER: readonly string[] = [
	's4 on threejs-webgl',
	's4 on threejs-webgpu',
	's6 on threejs-webgl',
	's6 on threejs-webgpu',
	's6 on null3d-webgpu',
	's6 on null3d-webgl2',
	's6 on null3d-compat',
	's6 on null3d-webgpu-low',
	's6 on null3d-webgl2-low',
];
/**
 * A test whose page opens in a browser of its own, which is killed when the test ends. A closed
 * page of S4, S5 or S6 can leave SwiftShader busy for minutes, and the browser that drew it sets
 * up no new context until SwiftShader is done. Killing the browser ends that work, so the next test
 * starts at once.
 */
const testInOwnBrowser = test.extend({
	context: async ({ playwright, launchOptions, baseURL }, use) => {
		const server = await playwright.chromium.launchServer(launchOptions);
		try {
			const browser = await playwright.chromium.connect(server.wsEndpoint());
			lostDraws.watch(browser);
			await use(await browser.newContext({ baseURL }));
		} finally {
			await server.kill();
		}
	},
});
/** The test of a scene's pages: the phone scenes' pages each run in a browser of their own. */
const sceneTest = (scene: (typeof SCENES)[number]) =>
	isPhoneScene(scene) ? testInOwnBrowser : test;
/**
 * Declares a page's test, or a skipped one on SwiftShader when SwiftShader draws the page too
 * slowly. A skip declared this way sets up no browser, which a busy software GPU can hold past the
 * test's time limit.
 */
const testUnlessTooSlow = (scene: (typeof SCENES)[number], kind: PageKind) =>
	SWIFTSHADER && TOO_SLOW_FOR_SWIFTSHADER.includes(`${scene} on ${kind}`)
		? sceneTest(scene).skip
		: sceneTest(scene);
/**
 * The warm-up and measured seconds of a page's short benchmark run. null3D counts a frame only when
 * the sketch stepped it and the renderer drew it inside the measured time, and the renderer draws a
 * frame about one frame after the step. So the measured time must hold more than two frames at the
 * page's slowest rate. On SwiftShader, null3D draws S2 with shadows at about 2 frames a second, so
 * one second can count none. It draws S4 at a few frames a second, and S3's 256 lights at about
 * one, with each frame done more than two seconds after it starts. The first frames of S3's three.js
 * twin on WebGPU take seconds, so its run is longer on every GPU.
 */
function shortRunSeconds(scene: (typeof SCENES)[number], kind: PageKind): number {
	if ((scene === 's3' || isPhoneScene(scene)) && SWIFTSHADER) return 8;
	if (scene === 's3' && kind === 'threejs-webgpu') return 5;
	return 2;
}
/** S4's to S6's canvas fills the window. A small window keeps their frames short on SwiftShader. */
const PHONE_VIEWPORT = { width: 480, height: 320 };
/** The object count that a scene's short runs ask for. */
const shortRunAsked = (scene: (typeof SCENES)[number]): number =>
	scene === 's5' ? S5_SHORT_RUN_COUNT : SHORT_RUN_COUNT;
/**
 * The object count that a scene's short runs report: S2 rounds the count up to whole trees, and S4
 * has one town, whose count is fixed.
 */
const shortRunCount = (scene: (typeof SCENES)[number]): number =>
	scene === 's2'
		? s2Trees(SHORT_RUN_COUNT) * S2_NODES_PER_TREE
		: scene === 's4'
			? createS4().count
			: scene === 's7'
				? S7_COUNT
				: shortRunAsked(scene);

/**
 * The most that a page may take to start on SwiftShader, by the page's name without its switches.
 * On CI's runners S1 started in 60.9 and 63.4 seconds, so the shared figure is 90: a page that
 * regresses from ten seconds to a minute and a half still fails it.
 *
 * A page earns an entry only from its own measured starts, and an entry is the last thing raised
 * when a page drifts, never the first. The shared figure is what catches a page that got slower, so
 * a page enters this map when its own measurements, not one slow run, show it needs the room.
 *
 * S3 is the one page that does. Its two pages started in 22.8, 25.2, 26.5, 43.0, 45.0 and 23.2
 * seconds across runs, then in 70.5 and 84.8 seconds on a run where the rest of the shard was slow.
 * The shared 90 would clear the slowest of those by six per cent, which is not the room that a run
 * twice as slow needs.
 */
const SWIFTSHADER_START_MS: Readonly<Record<string, number>> = {
	's3 on null3d-webgpu': 180_000,
	's3 on null3d-webgpu-low': 180_000,
};

/** The most that any other page may take to start on SwiftShader. */
const SWIFTSHADER_START_MS_DEFAULT = 90_000;

/**
 * The longest that a page may take to publish a short run's result: its start limit, the measured
 * window that the run asks for, and the page's load and report around them, and never less than a
 * page's ordinary wait. A retry's window grows with the page's own start, by up to four times it,
 * so a fixed wait can end while the page is still measuring the window that the run gave it. The
 * wait must contain the work the run asked for; `expectUsualSpeed` still fails a page that started
 * far slower than usual.
 */
const RESULT_MARGIN_MS = 30_000;
function resultWaitMs(page: string, measureSeconds: number): number {
	return Math.max(
		RESULT_TIMEOUT_MS,
		(SWIFTSHADER_START_MS[page] ?? SWIFTSHADER_START_MS_DEFAULT) +
			measureSeconds * 1000 +
			RESULT_MARGIN_MS,
	);
}

/** The fewest frames a second that a short run may finish on SwiftShader. */
const SWIFTSHADER_COMPLETED_FPS = 0.1;

/** The error that a page reports when its window ended before it counted a frame. */
const NO_FRAME_ERROR = 'no frame was measured';

/** A run's frames, start time and frame rates, as one line for the log; or its missing frame. */
function runFigures(result: BenchReport | undefined): string {
	if (!result) return NO_FRAME_ERROR;
	const start = result.stats?.load?.engineStartMs;
	const rate = (fps: number | null | undefined) => (fps == null ? 'no' : fps.toFixed(2));
	return [
		`${result.frames} frames counted`,
		`start ${start === undefined ? 'not reported' : `${(start / 1000).toFixed(1)} s`}`,
		`${rate(result.stats?.presentedFps)} frames a second presented`,
		`${rate(result.stats?.completedFps)} finished`,
	].join(', ');
}

/**
 * Fails a run whose start or frame rate is far from the usual SwiftShader figures. `page` is the
 * page without its switches, which its start's ceiling follows, and `name` is the run as the log
 * and the failure name it.
 */
function expectUsualSpeed(page: string, name: string, result: BenchReport): void {
	const start = result.stats?.load?.engineStartMs;
	const fps = result.stats?.completedFps;
	if (start !== undefined)
		expect(start, `${name} took far longer than usual to start`).toBeLessThan(
			SWIFTSHADER_START_MS[page] ?? SWIFTSHADER_START_MS_DEFAULT,
		);
	if (fps != null)
		expect(fps, `${name} drew far fewer frames than usual`).toBeGreaterThan(
			SWIFTSHADER_COMPLETED_FPS,
		);
}

/** The whole frames that a short run's second try on SwiftShader measures. */
const SECOND_TRY_FRAMES = 5;

/** How many first windows the second try spans when the first counted no frame at all. */
const UNKNOWN_PACE_WINDOWS = 20;
/** How many times the page's own start time the unknown-pace window spans. */
const UNKNOWN_PACE_STARTS = 4;

/**
 * The measured seconds of a short run's second try on SwiftShader, after a first try of `seconds`
 * that counted no frame: time for a few whole frames at the pace at which the first try finished
 * its frames, from twice to eight times its window.
 *
 * A first try that finished no frame gives no pace to size by, and on the software renderer the
 * two implementations of one scene can differ by many times — three.js's twin of a large mirrored
 * plane draws several times slower than the engine's — so that case takes a generous ceiling, which
 * grows with how long the page itself took to start. A page that draws nothing at all still fails
 * on "no frame was measured" when its window ends, however long the window is.
 */
function secondTrySeconds(
	seconds: number,
	completedFps: number | null | undefined,
	engineStartMs: number | null | undefined = null,
): number {
	const most = seconds * 8;
	const fps = completedFps ?? 0;
	if (fps > 0) return Math.min(most, Math.max(seconds * 2, Math.ceil(SECOND_TRY_FRAMES / fps)));
	const fromStart = Math.ceil(((engineStartMs ?? 0) / 1000) * UNKNOWN_PACE_STARTS);
	return Math.max(seconds * UNKNOWN_PACE_WINDOWS, fromStart);
}

/**
 * Runs a page's short benchmark with the switches after its seconds. A slow runner can make
 * SwiftShader take seconds over each frame, so that no frame both starts and finishes inside the
 * measured time, and the run counts none. The page then runs once more, with the same warm-up and a
 * measured time long enough for a few whole frames at that pace (`secondTrySeconds`). A window that
 * still counts no frame measures once more at the unknown pace, because the rate it was sized from
 * came from frames that no counted frame followed. Such a run prints every try's figures as a
 * warning, and fails when any try was far slower than usual, so a longer window never hides a
 * slower page. Runs on real GPUs never repeat.
 */
async function runShortBenchmark(
	page: Page,
	scene: (typeof SCENES)[number],
	kind: PageKind,
	switches = `n=${shortRunAsked(scene)}`,
): Promise<BenchReport> {
	const pageKey = `${scene} on ${kind}`;
	const name = `${pageKey} (${switches})`;
	const path = (seconds: number, measure?: number) =>
		pagePath(scene, kind, `seconds=${seconds}&${measure ? `measure=${measure}&` : ''}${switches}`);
	const run = (seconds: number, measure?: number) => {
		if (!SWIFTSHADER) return runPage<BenchReport>(page, path(seconds, measure));
		const wait = resultWaitMs(pageKey, measure ?? seconds);
		test.setTimeout(wait + 60_000);
		return runPage<BenchReport>(page, path(seconds, measure), wait);
	};
	const seconds = shortRunSeconds(scene, kind);
	if (!SWIFTSHADER) return run(seconds);
	const firstWait = resultWaitMs(pageKey, seconds);
	test.setTimeout(firstWait + 60_000);
	const first = await runOrNoFrame(page, path(seconds), firstWait);
	console.log(`${name} on SwiftShader: ${runFigures(first)}`);
	if (first?.frames) return first;
	if (first) expectUsualSpeed(pageKey, `${name}'s first try`, first);
	const measure = secondTrySeconds(
		seconds,
		first?.stats?.completedFps,
		first?.stats?.load?.engineStartMs,
	);
	const second = await run(seconds, measure);
	if (second.frames > 0) {
		noteTries(name, seconds, first, [second], [measure]);
		expectUsualSpeed(pageKey, `${name}'s second try`, second);
		return second;
	}
	// The rate that sized the second window came from frames that no counted frame followed: the
	// frames the renderer finished and the frames the measurement paired were not the same. Measure
	// once more at the unknown pace, which grows with the page's own start.
	expectUsualSpeed(pageKey, `${name}'s second try`, second);
	const longest = secondTrySeconds(seconds, 0, second.stats?.load?.engineStartMs);
	const third = await run(seconds, longest);
	noteTries(name, seconds, first, [second, third], [measure, longest]);
	expectUsualSpeed(pageKey, `${name}'s third try`, third);
	return third;
}

/**
 * Opens a short run's page and returns its report, or undefined when its window counted no frame.
 * The three.js pages report that as an error, where the engine's pages report a run with no frames;
 * the first window then gives way to the retries either way.
 */
async function runOrNoFrame(
	page: Page,
	path: string,
	timeoutMs: number,
): Promise<BenchReport | undefined> {
	const { result, errors } = await openPage<BenchReport>(page, path, timeoutMs);
	expect(errors).toEqual([]);
	if (result.error === NO_FRAME_ERROR) return undefined;
	expect(result.error).toBeUndefined();
	expect(result.ok).toBe(true);
	return result;
}

/** Prints the tries of a short run that counted no frame on SwiftShader, and annotates the test. */
function noteTries(
	name: string,
	seconds: number,
	first: BenchReport | undefined,
	retries: readonly BenchReport[],
	windows: readonly number[],
): void {
	const labels = ['Second', 'Third'];
	const tries = [
		`First try: ${runFigures(first)}`,
		...retries.map(
			(run, i) => `${labels[i] as string} try (${windows[i] as number} s): ${runFigures(run)}`,
		),
	].join('. ');
	const message = `${name} counted no frame on SwiftShader in ${seconds} s. ${tries}.`;
	console.log(`::warning title=A retry on SwiftShader::${message}`);
	test.info().annotations.push({ type: 'retry on SwiftShader', description: message });
}

interface Report extends PageReport {
	scene: string;
	renderer: string;
	n: number;
}

interface HoldReport extends Report {
	width: number;
	height: number;
	pixels: string;
}

interface BenchReport extends Report {
	/** S4: the canvas that filled the window, and the trace of each second. */
	canvas?: { width: number; height: number; pixelRatio: number };
	trace?: TraceSecond[];
	frames: number;
	cpuMs: { median: number; p95: number; p99: number; mean: number };
	intervalMs: { median: number; p95: number; p99: number };
	userAgent: string;
	stats: {
		drawCalls: { median: number; p99: number };
		gpuPassMs: { name: string }[] | null;
		presentedFps?: number;
		completedFps?: number | null;
		load?: { engineStartMs: number };
	};
}

/** How many pixels of an RGBA8 image have the background color, within the tolerance. */
function countBackground(pixels: Uint8Array, background: string): number {
	const value = Number.parseInt(background.slice(1), 16);
	const rgb = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
	let count = 0;
	for (let i = 0; i < pixels.length; i += 4) {
		const near = (channel: number, c: number) =>
			Math.abs((pixels[i + c] ?? 0) - channel) <= BACKGROUND_TOLERANCE;
		if (rgb.every(near)) count++;
	}
	return count;
}

/**
 * The share of pixels whose color differs from the pixel to their right by more than a sky's
 * gradient ever does: the edges of what the frame shows.
 */
function edgeShare(pixels: Uint8Array, width: number, height: number): number {
	let edges = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x + 1 < width; x++) {
			const i = (y * width + x) * 4;
			let step = 0;
			for (let c = 0; c < 3; c++)
				step = Math.max(step, Math.abs((pixels[i + c] ?? 0) - (pixels[i + 4 + c] ?? 0)));
			if (step > 24) edges++;
		}
	return edges / (width * height);
}

/** The mean of the RGB channels in rows `fromRow` up to, but not including, `toRow`. */
function meanBrightness(pixels: Uint8Array, width: number, fromRow: number, toRow: number): number {
	let sum = 0;
	for (let i = fromRow * width * 4; i < toRow * width * 4; i += 4) {
		sum += (pixels[i] ?? 0) + (pixels[i + 1] ?? 0) + (pixels[i + 2] ?? 0);
	}
	return sum / ((toRow - fromRow) * width * 3);
}

/** Defines the tests of one scene on each page. */
function sceneTests(scene: (typeof SCENES)[number]): void {
	for (const { kind, renderer } of PAGES) {
		if (CANNOT_DRAW.includes(`${scene} on ${kind}`)) {
			test(`${scene} on ${kind} reports that its shader is past the GPU's limits`, async ({
				page,
			}) => {
				test.skip(SWIFTSHADER, 'SwiftShader builds the shader, but takes minutes');
				for (const switches of ['hold', `seconds=1&n=${SHORT_RUN_COUNT}`]) {
					const { result } = await openPage<Report>(page, pagePath(scene, kind, switches));
					expect(result.ok).toBe(false);
					expect(result.error).toContain('could not build a shader of this scene on this GPU');
				}
			});
			continue;
		}
		if (!isNull3dPage(kind))
			testUnlessTooSlow(scene, kind)(
				`${scene} on ${kind} renders a hold frame that is not blank`,
				async ({ page }) => {
					const result = await runPage<HoldReport>(page, pagePath(scene, kind, 'hold'));
					expect([result.scene, result.renderer]).toEqual([scene, renderer]);
					const { width, height } = PARITY_CANVAS;
					expect([result.width, result.height]).toEqual([width, height]);
					const pixels = Buffer.from(result.pixels, 'base64');
					expect(pixels.length).toBe(width * height * 4);

					writePng(join(IMAGE_DIR, `${scene}-${kind}.png`), { width, height, data: pixels });

					const total = width * height;
					const color = BACKGROUNDS[scene];
					if (color === null) {
						// A sky changes smoothly, so its frame holds few sharp edges; a city holds many.
						expect(edgeShare(pixels, width, height)).toBeGreaterThan(MIN_DRAWN_SHARE[scene] / 10);
					} else {
						const background = countBackground(pixels, color);
						// The background must read back as its own color: with wrong color handling, every
						// pixel would differ from it and the blank check below would pass on any image.
						expect(background).toBeGreaterThan(0);
						expect((total - background) / total).toBeGreaterThan(MIN_DRAWN_SHARE[scene]);
					}

					if (scene === 's1-static') {
						// Rows must arrive top first. The sun shines from above, so the lit tops of the boxes
						// below eye level make the lower half of this frame brighter than the upper half.
						// Upside-down rows would reverse that.
						const middle = height / 2;
						expect(meanBrightness(pixels, width, middle, height)).toBeGreaterThan(
							meanBrightness(pixels, width, 0, middle),
						);
					}
				},
			);

		testUnlessTooSlow(scene, kind)(
			`${scene} on ${kind} runs a short benchmark`,
			async ({ page }) => {
				if (isPhoneScene(scene)) await page.setViewportSize(PHONE_VIEWPORT);
				const result = await runShortBenchmark(page, scene, kind);
				expect([result.scene, result.renderer]).toEqual([scene, renderer]);
				expect(result.n).toBe(shortRunCount(scene));
				expect(result.frames).toBeGreaterThan(0);
				expect(result.cpuMs.median).toBeGreaterThan(0);
				expect(result.intervalMs.median).toBeGreaterThan(0);
				expect(result.userAgent).toContain('Chrome');
				if (isPhoneScene(scene)) {
					// The canvas fills the window below the status line, and each second has its row.
					expect(result.canvas?.width).toBe(PHONE_VIEWPORT.width);
					expect(result.canvas?.height).toBeLessThan(PHONE_VIEWPORT.height);
					expect(result.trace?.length).toBeGreaterThan(0);
					for (const second of result.trace ?? []) {
						expect(second.renderScale).toBeGreaterThan(0);
						expect(second.renderScale).toBeLessThanOrEqual(1);
						if (isNull3dPage(kind)) expect(second.completedFps).not.toBeNull();
						else expect(second.completedFps).toBeNull();
					}
				} else expect(result.trace).toBeUndefined();
			},
		);
	}
}

// S2 with the sun's shadows, as `bun run bench:run --switches shadows=2` runs it: each engine's page
// runs, and its hold frame is darker than without shadows, where nodes shade the nodes below them.
for (const kind of [
	'threejs-webgl',
	'threejs-webgpu',
	'null3d-webgpu',
	'null3d-compat',
	'null3d-webgl2',
] as const) {
	test(`s2 with shadows on ${kind} runs a short benchmark and shades its hold frame`, async ({
		page,
	}) => {
		const result = await runShortBenchmark(page, 's2', kind, `n=${SHORT_RUN_COUNT}&shadows=2`);
		expect(result.frames).toBeGreaterThan(0);
		const { width, height } = PARITY_CANVAS;
		const brightness = async (switches: string) => {
			const hold = await runPage<HoldReport>(page, pagePath('s2', kind, switches));
			return meanBrightness(Buffer.from(hold.pixels, 'base64'), width, 0, height);
		};
		expect(await brightness('hold&shadows=2')).toBeLessThan(await brightness('hold'));
	});
}

/**
 * The draw calls of S4's frames at Low with the governor off, as the gate's GPU comparison on the
 * iPad runs it. On WebGPU the GPU culls, so the draw calls do not depend on the view: the camera's
 * opaque pass and each shadow cascade draw S4's buckets, and the final pass draws one triangle.
 * S4's cars drive through Low's far cascade, which draws once one may have moved by a texel (D-528),
 * so the frames with the most draws hold both cascades. A mesh made in code plans its levels on its
 * own, and the levels of S4's one such mesh, its ball, add a draw for each level bucket in each of
 * the three scene passes. A new pass or draw in these frames costs every phone that runs S4, so a
 * change to this figure needs its reason in .dev/implementation-notes.md.
 */
const S4_LOW_DRAW_CALLS = 84;
/** The passes of S4's frames at Low: the culling, the cascades, the scene and the final pass. */
const S4_LOW_PASSES = ['compute', 'shadow cascade 0', 'shadow cascade 1', 'opaque', 'final'];

function s4LowPassesTest(): void {
	testInOwnBrowser(
		's4 on null3d-webgpu at Low draws both cascades at most and no other pass',
		async ({ page }) => {
			await page.setViewportSize(PHONE_VIEWPORT);
			const result = await runShortBenchmark(
				page,
				's4',
				'null3d-webgpu',
				'preset=low&governor=off',
			);
			expect(result.frames).toBeGreaterThan(0);
			const { drawCalls, gpuPassMs } = result.stats;
			expect(drawCalls.median).toBeLessThanOrEqual(S4_LOW_DRAW_CALLS);
			expect(drawCalls.p99).toBe(S4_LOW_DRAW_CALLS);
			// Where the device has timestamp queries, the GPU timer names each pass of the timed frames.
			if (gpuPassMs) {
				const passes = gpuPassMs
					.map((part) => part.name)
					.filter((name) => name !== 'copies' && name !== 'between passes');
				expect(S4_LOW_PASSES).toEqual(expect.arrayContaining(passes));
				expect(passes).toEqual(expect.arrayContaining(S4_LOW_PASSES));
			}
		},
	);
}

/**
 * S6's occlusion turns on WebGL2, T-36's page, in a short form: the culling hides part of the
 * nearest objects, both sides measure frames, and no stop hides what shows at rest. The device runner's
 * occlusion-s6 plan runs the long form on phones and tablets.
 */
function s6OcclusionTurnsTest(): void {
	testUnlessTooSlow('s6', 'null3d-webgl2')(
		's6 on null3d-webgl2 turns occlusion culling off and on, and hides nothing wrongly at rest or in motion',
		async ({ page }) => {
			await page.setViewportSize(PHONE_VIEWPORT);
			const result = await runPage<PageReport & OcclusionTurnsResult>(
				page,
				pagePath(
					's6',
					'null3d-webgl2',
					`n=${SHORT_RUN_COUNT}&preset=medium&governor=off&occlusion-turns&rounds=2&seconds=1&stops=4&flights=4`,
				),
			);
			expect(result.tier).toBe('webgl2');
			expect(occlusionTurnsProblems(result)).toEqual([]);
			expect(result.stops).toHaveLength(4);
			expect(result.flights).toHaveLength(4);
			// Each jump changes enough of the view that a frame late by one jump would show.
			for (const flight of result.flights ?? [])
				expect(flight.jump).toBeGreaterThan(flight.noise + AT_REST_MARGIN_PIXELS);
			expect(result.lateInMotion).toBe(0);
			expect(result.off.occludedEntries ?? 0).toBe(0);
		},
	);
}

for (const scene of SCENES) {
	if (TURN_SCENES.includes(scene))
		// Each busy scene's pages take turns in one worker, while other tests run beside them.
		test.describe(`${scene.toUpperCase()}'s pages take turns`, () => {
			test.describe.configure({ mode: 'default' });
			sceneTests(scene);
			if (scene === 's4') s4LowPassesTest();
			if (scene === 's6') s6OcclusionTurnsTest();
		});
	else sceneTests(scene);
}

for (const scene of SCENES) {
	test(`${scene}'s scene code runs alone and reports its time`, async ({ page }) => {
		const result = await runPage<BenchReport>(
			page,
			pagePath(scene, SCENE_CODE, `seconds=1&n=${shortRunAsked(scene)}`),
		);
		expect([result.scene, result.renderer]).toEqual([scene, SCENE_CODE]);
		expect(result.n).toBe(shortRunCount(scene));
		expect(result.frames).toBeGreaterThan(0);
		// S1 moves every instance; the other scenes' code is a camera path and a few turns, which can
		// take less time than the browser's clock resolves.
		if (scene === 's1') expect(result.cpuMs.median).toBeGreaterThan(0);
		else expect(result.cpuMs.median).toBeGreaterThanOrEqual(0);
	});
}

test('a scene-code page refuses a hold frame, because it draws nothing', async ({ page }) => {
	const { result } = await openPage<Report>(page, pagePath('s1', SCENE_CODE, 'hold'));
	expect(result.ok).toBe(false);
	expect(result.error).toContain('draws nothing');
});

// A WebGPU run must never measure WebGL by mistake. Each script below runs before the page's own
// code and takes WebGPU away in one of two ways.
const NO_WEBGPU = {
	'the browser has no WebGPU': {
		script: 'delete Navigator.prototype.gpu;',
		error: 'This browser has no WebGPU',
	},
	'WebGPU cannot start, so three.js would switch to WebGL 2': {
		script: 'GPU.prototype.requestAdapter = async () => null;',
		error: 'three.js could not start WebGPU and switched to WebGL 2',
	},
};

for (const [situation, { script, error }] of Object.entries(NO_WEBGPU)) {
	test(`a WebGPU page reports an error when ${situation}`, async ({ page }) => {
		await page.addInitScript({ content: script });
		const { result } = await openPage<Report>(page, 'threejs/s1.html?renderer=webgpu&hold&n=10');
		expect(result.ok).toBe(false);
		expect(result.error).toContain(error);
	});
}
