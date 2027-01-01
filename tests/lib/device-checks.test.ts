// The device checks of the tab memory test, the soak and recovery test, and the warm-up time test:
// their plans, how the runner tool judges each page, and the run's tables. Also the smoke plan's
// choice of pages from the checks plan.
import { describe, expect, it } from 'bun:test';
import type { SoakMinute, SoakReport } from '../../bench/pages/lib/device-soak.ts';
import { IMAGE_RUNS } from '../image/manifest.ts';
import { readGrowthSwitches, WASM_MOST_MIB } from '../pages/lib/tab-memory.ts';
import { parseArgs, planItems } from '../real-browsers.ts';
import { ENGINE_MODES } from './engine-checks.ts';
import {
	benchSummary,
	checksPlan,
	itemsNeeded,
	judge,
	NONE_MISSING,
	SHOWCASE_SCENES,
	SMALL_TABLET_LIMITS,
	SMOKE_IMAGE_TESTS,
	SUSTAINED_REST_SECONDS,
	showcasePlan,
	smallTabletPlan,
	smokePlan,
	soakPlan,
	soakSummary,
	tabMemoryPlan,
	tabMemorySummary,
	warmUpSketches,
	warmUpTimePlan,
	warmUpTimeSummary,
} from './plans.ts';
import type { ItemResult } from './runs.ts';
import { tabEndedResult } from './tab-end.ts';
import type { WarmUpTimeResult } from './warm-up-time.ts';

const switches = (query: string) => readGrowthSwitches(new URLSearchParams(query));

describe('the smoke plan', () => {
	const smoke = smokePlan();
	const ids = smoke.map(({ id }) => id);

	it("keeps pages of the checks plan that CI's Safari runs, in its order", () => {
		const checks = checksPlan({ shaders: 'sampled' }).map(({ id }) => id);
		expect(ids).toEqual(checks.filter((id) => ids.includes(id)));
		expect(ids.length).toBeLessThan(checks.length / 5);
	});

	it("runs each of its image tests on every tier the test draws on, in the test's first mode", () => {
		const images = smoke.flatMap(({ check }) => (check.kind === 'image' ? [check.run] : []));
		for (const test of SMOKE_IMAGE_TESTS) {
			const firstRuns = IMAGE_RUNS.filter((run) => run.test === test && run.sameAs === undefined);
			expect(firstRuns.length).toBeGreaterThan(0);
			expect(images.filter((run) => run.test === test)).toEqual(firstRuns);
		}
		expect(images.every(({ test }) => SMOKE_IMAGE_TESTS.has(test))).toBe(true);
	});

	it('restarts the engine once in each build and once in frames, and keeps the capability, shader and path pages', () => {
		const restarts = smoke.flatMap(({ check }) => (check.kind === 'restarts' ? [check] : []));
		expect(restarts.map(({ mode, start }) => [mode.name, start])).toEqual([
			[ENGINE_MODES[0]?.name, 'engine'],
			['single-threaded', 'engine'],
			[ENGINE_MODES[0]?.name, 'frame-destroyed'],
		]);
		for (const id of [
			'capabilities',
			'isolation',
			'shaders-sampled-1',
			'uploads',
			'mip-levels',
			'shader-library-webgpu',
			'shader-library-webgl2',
			'preset-change-webgl2',
			'warm-up-webgpu',
			'warm-up-webgl2',
			'stats-webgl2',
		])
			expect(ids).toContain(id);
		expect(ids).not.toContain('warm-up-webgl2-compile-wait');
		expect(ids).not.toContain('capabilities-reload');
	});

	it('is a plan that the runner takes by name', () => {
		expect(parseArgs(['--plan', 'smoke', '--lan', 'tb-android']).plan).toBe('smoke');
		expect(planItems(parseArgs(['--plan', 'smoke']))?.map(({ id }) => id)).toEqual(ids);
	});
});

describe("the tab memory page's switches", () => {
	it('grow GPU memory on a GPU path, and WebAssembly memory up to its maximum', () => {
		expect(switches('kind=texture&gpu=webgl2&progress=/p')).toEqual({
			kind: 'texture',
			gpu: 'webgl2',
			stepMiB: 32,
			mostMiB: 8192,
			progress: '/p',
		});
		expect(switches('kind=wasm&gpu=webgpu&step=64')).toMatchObject({
			gpu: null,
			stepMiB: 64,
			mostMiB: WASM_MOST_MIB,
		});
	});

	it('say how to fix a wrong address', () => {
		expect(() => switches('gpu=webgpu')).toThrow('?kind=');
		expect(() => switches('kind=buffer')).toThrow('?gpu=webgpu or ?gpu=webgl2');
		expect(() => switches('kind=texture&gpu=webgpu&step=20')).toThrow('multiples of 16');
	});
});

describe('the tab memory plan', () => {
	const items = tabMemoryPlan();

	it('grows each kind once, WebGPU first, each page posting its progress beside its result', () => {
		expect(items.map((item) => item.id)).toEqual([
			'tab-memory-texture-webgpu-1',
			'tab-memory-buffer-webgpu-1',
			'tab-memory-texture-webgl2-1',
			'tab-memory-buffer-webgl2-1',
			'tab-memory-wasm-1',
		]);
		const first = items[0];
		expect(first?.path).toBe(
			'/tests/pages/tab-memory.html?kind=texture&gpu=webgpu&progress=/__null3d/runs/{run}/{runner}/{item}.progress',
		);
		expect(items.every((item) => item.endsTab === true && item.quietSeconds === 210)).toBe(true);
		expect(tabMemoryPlan({ runs: 2 }).at(-1)?.id).toBe('tab-memory-wasm-2');
	});

	it('runs on a tablet over the network only while someone can reopen its runner page', () => {
		const lan = ['--plan', 'tab-memory', '--lan', 'ipad-safari'];
		expect(() => planItems(parseArgs(lan))).toThrow('--attended');
		expect(planItems(parseArgs([...lan, '--attended']))).toHaveLength(5);
		expect(planItems(parseArgs(['--plan', 'tab-memory', '--android', 'chrome']))).toHaveLength(5);
		expect(
			planItems(parseArgs(['--plan', 'soak', '--lan', 'ipad-safari']))?.length,
		).toBeGreaterThan(0);
	});

	const [texture, , , , wasm] = items;
	const progress = { livedMiB: 1504, stepMiB: 32, steps: 47, kind: 'texture', gpu: 'webgpu' };
	const context = (stored: Record<string, ItemResult>) => ({
		resultOf: (id: string) => stored[id],
		imageDir: '',
	});

	it('passes every end that tells how far the growth got, the dead tab included', () => {
		if (!texture || !wasm) throw new Error('the plan has no items');
		const dead = tabEndedResult(progress, 'runner page') as ItemResult;
		expect(judge(texture.check, dead, NONE_MISSING)).toEqual([]);
		const refused = {
			ok: true,
			end: 'refused',
			livedMiB: 2048,
			reason: 'WebAssembly: out of memory',
		};
		expect(judge(wasm.check, refused, NONE_MISSING)).toEqual([]);
		// A page that gave no result in time counts as a stall at its last progress.
		const late = { ok: false, error: 'no result within 300 s' };
		const posted = { ...context({}), progress: progress as unknown as ItemResult };
		expect(judge(texture.check, late, NONE_MISSING, posted)).toEqual([]);
		expect(judge(texture.check, late, NONE_MISSING, context({}))).toEqual([
			'no result within 300 s, before it posted any progress',
		]);
	});

	it('skips the WebGPU growths where the browser has no WebGPU', () => {
		if (!texture) throw new Error('the plan has no items');
		const none = { ok: false, error: 'no WebGPU adapter' };
		expect(judge(texture.check, none, { webgpu: true, webgl2: false })).toBe('skip');
	});

	it('tabulates how far each growth got, and the lowest point where each kind failed', () => {
		const results: Record<string, ItemResult> = {
			[items[0]?.id ?? '']: tabEndedResult(progress, 'runner tool') as ItemResult,
			[items[1]?.id ?? '']: { ok: true, end: 'cap', livedMiB: 8192, stepMiB: 32, steps: 256 },
			[`${items[2]?.id}.progress`]: { ok: true, livedMiB: 960, stepMiB: 32, steps: 30 },
			[items[4]?.id ?? '']: {
				ok: true,
				end: 'refused',
				livedMiB: 2016,
				stepMiB: 32,
				steps: 63,
				reason: 'WebAssembly: Out of memory',
			},
		};
		const table = tabMemorySummary(items, (id) => results[id]);
		expect(table?.split('\n')).toEqual([
			'| Growth | GPU path | Round | Last MiB that lived | Steps | How it ended | Message |',
			'| --- | --- | --- | --- | --- | --- | --- |',
			'| texture | webgpu | 1 | 1504 | 47 | the browser closed the tab |  |',
			'| buffer | webgpu | 1 | 8192 | 256 | the page reached its cap |  |',
			'| texture | webgl2 | 1 | 960 | 30 | no result, and the runner page never came back |  |',
			'| buffer | webgl2 | 1 | - | - | no result | |',
			'| wasm | - | 1 | 2016 | 63 | the browser refused an allocation | WebAssembly: Out of memory |',
			'',
			'The lowest failure point of each growth, the step after the last that lived:',
			'- texture on webgpu: failed at 1536 MiB',
			'- texture on webgl2: failed at 992 MiB',
			'- wasm: failed at 2048 MiB',
		]);
	});
});

describe('the soak plan', () => {
	const items = soakPlan({ minutes: 20 });

	it('loses the GPU in every thread mode first, then soaks S4 on each path from the production build', () => {
		expect(items).toHaveLength(2 * ENGINE_MODES.length + 2);
		expect(items[0]?.path).toBe(
			'/tests/pages/scene.html?gpu=webgpu&preset=medium&aa=msaa&lose-gpu&tier=off',
		);
		const soaks = items.slice(-2);
		expect(soaks.map((item) => item.id)).toEqual(['soak-s4-webgpu', 'soak-s4-webgl2']);
		expect(soaks[0]?.path).toMatch(
			/^\/__null3d\/load\/warm\/.*\/bench\/pages\/null3d\/s4\.html\?.*soak=20/,
		);
		expect(soaks[0]?.timeoutSeconds).toBe(20 * 60 + 180);
	});

	it('soaks the scenes it names on each path, after the same GPU losses', () => {
		const named = soakPlan({ minutes: 20, scenes: ['s5', 's6'] });
		expect(named).toHaveLength(2 * ENGINE_MODES.length + 4);
		expect(named.slice(-4).map((item) => item.id)).toEqual([
			'soak-s5-webgpu',
			'soak-s5-webgl2',
			'soak-s6-webgpu',
			'soak-s6-webgl2',
		]);
		expect(named.at(-1)?.path).toMatch(/\/bench\/pages\/null3d\/s6\.html\?.*soak=20/);
		expect(planItems(parseArgs(['--plan', 'soak', '--scenes', 's5,s6']))?.at(-1)?.id).toBe(
			'soak-s6-webgl2',
		);
	});

	const minute = (n: number, presentedFps: number, gpuLosses = 0): SoakMinute => ({
		minute: n,
		presentedFps,
		completedFps: presentedFps,
		cpuMs: 1,
		gpuMs: null,
		gpuLosses,
		wasmBytes: 64 * 1024 * 1024,
		pipelines: 0,
	});
	const soak = (report: SoakReport) => ({ ok: true, soak: report });
	const check = items.at(-2)?.check;

	it('passes a soak in which the engine recovered from a GPU loss, and fails one where it stopped', () => {
		if (!check) throw new Error('the plan has no soak');
		const recovered = {
			minutes: 3,
			samples: [minute(1, 60), minute(2, 58, 1), minute(3, 60, 1)],
			failures: [],
		};
		expect(judge(check, soak(recovered), NONE_MISSING)).toEqual([]);
		const failed = {
			minutes: 3,
			samples: [minute(1, 60)],
			failures: ['E1302: the page lost its GPU'],
		};
		expect(judge(check, soak(failed), NONE_MISSING)).toEqual([
			'the engine failed: E1302: the page lost its GPU',
		]);
		const stopped = { minutes: 2, samples: [minute(1, 60), minute(2, 0)], failures: [] };
		expect(judge(check, soak(stopped), NONE_MISSING)).toEqual([
			'the engine drew no frames in minute 2',
		]);
	});

	it('tabulates the losses, the frame rates and the memory of each soak', () => {
		const results: Record<string, ItemResult> = {
			'soak-s4-webgpu': {
				...soak({
					minutes: 3,
					samples: [minute(1, 60), minute(2, 52, 1), minute(3, 59, 1)],
					failures: [],
				}),
				mode: {
					preset: 'low',
					presetCheck: {
						rounds: [
							{ preset: 'medium', presentedFps: 41.7, completedFps: 41.9 },
							{ preset: 'low', presentedFps: 60.3, completedFps: 60.3 },
						],
						reused: false,
					},
				},
			},
		};
		expect(
			soakSummary(items, (id) => results[id])
				?.split('\n')
				.slice(2),
		).toEqual([
			'| s4 | webgpu | low (check: medium 41.7 fps, low 60.3 fps) | 3 of 3 | 1 (minutes 2) | 59.0 | 52.0 (minute 2) | 0.0 MiB | none |',
			'| s4 | webgl2 | no result; the runner stopped before this page | | | | | | |',
		]);
	});
});

describe('the showcase plan', () => {
	const items = showcasePlan({ runs: 2 });
	const sustained = items.filter(({ id }) => id.startsWith('sustained-'));

	it('runs each showcase scene for 10 minutes on each path, resting before each run but the first', () => {
		expect(SHOWCASE_SCENES).toEqual(['s4', 's5', 's6']);
		expect(sustained.map(({ id }) => id)).toEqual([
			'sustained-s4-webgpu',
			'sustained-s4-webgl2',
			'sustained-s5-webgpu',
			'sustained-s5-webgl2',
			'sustained-s6-webgpu',
			'sustained-s6-webgl2',
		]);
		expect(items.slice(0, 6)).toEqual(sustained);
		expect(sustained[0]?.path).toMatch(
			/^\/__null3d\/load\/warm\/.*\/bench\/pages\/null3d\/s4\.html\?gpu=webgpu&seconds=300&antialias=preset$/,
		);
		// Every run judges the device's own preset, so each draws that preset's mode.
		for (const { path } of sustained) expect(path).toEndWith('&antialias=preset');
		expect(sustained[0]?.restSeconds).toBeUndefined();
		expect(sustained[0]?.timeoutSeconds).toBe(2 * 300 + 60);
		for (const item of sustained.slice(1)) {
			expect(item.restSeconds).toBe(SUSTAINED_REST_SECONDS);
			expect(item.timeoutSeconds).toBe(2 * 300 + 60 + SUSTAINED_REST_SECONDS);
		}
	});

	it('then times each scene against its three.js twins, the pages in turns', () => {
		const compared = items.slice(6);
		expect(compared).toHaveLength(2 * 3 * 4);
		expect(compared.slice(0, 4).map(({ id }) => id)).toEqual([
			'bench-s4-null3d-webgpu-1',
			'bench-s4-null3d-webgl2-1',
			'bench-s4-threejs-webgpu-1',
			'bench-s4-threejs-webgl-1',
		]);
		expect(compared.at(-1)?.id).toBe('bench-s6-threejs-webgl-2');
		expect(
			planItems(parseArgs(['--plan', 'showcase', '--scenes', 's5', '--seconds', '60']))?.map(
				({ id }) => id,
			),
		).toEqual([
			'sustained-s5-webgpu',
			'sustained-s5-webgl2',
			...[1, 2, 3, 4, 5].flatMap((run) =>
				['null3d-webgpu', 'null3d-webgl2', 'threejs-webgpu', 'threejs-webgl'].map(
					(page) => `bench-s5-${page}-${run}`,
				),
			),
		]);
	});

	const second = (fps: number) => ({
		presentedFps: fps,
		completedFps: fps,
		renderScale: 1,
		steps: 0,
	});
	const run = (fps: number[], refreshHz: number | null = 60) => ({
		ok: true,
		frames: 1000,
		cpuMs: { median: 4 },
		mode: { jobWorkers: 3 },
		stats: { refreshHz },
		trace: fps.map(second),
	});
	const check = sustained[0]?.check;

	it('passes a run that holds the target in 95% of its seconds, and fails one that does not', () => {
		if (!check) throw new Error('the plan has no sustained run');
		const held = [...Array(19).fill(60), 40];
		expect(judge(check, run(held), NONE_MISSING)).toEqual([]);
		expect(judge(check, run([...Array(18).fill(60), 40, 50]), NONE_MISSING)).toEqual([
			'18 of 20 seconds held 60 fps (90%), under 95%',
		]);
		// A 30 Hz display sets a target of 30 frames a second.
		expect(judge(check, run(Array(20).fill(30), 30), NONE_MISSING)).toEqual([]);
		expect(judge(check, run(held, null), NONE_MISSING)).toEqual([
			'the page knew no refresh rate to set the target',
		]);
		expect(judge(check, { ...run(held), trace: [] }, NONE_MISSING)).toEqual([
			'the run recorded no trace of its seconds',
		]);
	});

	it('is a timed plan whose sustained runs get a row of their own in the summary', () => {
		const results: Record<string, ItemResult> = {
			'sustained-s4-webgpu': {
				...run(Array(20).fill(60)),
				scene: 's4',
				renderer: 'null3d',
				n: 1,
				cpuMs: { median: 4, p95: 5, p99: 6 },
				intervalMs: { median: 16.7, p95: 17, p99: 18 },
				stats: {
					refreshHz: 60,
					cpuMsAllThreads: { median: 6 },
					uploadBytes: { median: 4800 },
					drawCalls: { median: 40 },
					threads: {},
				},
			},
		};
		const summary = benchSummary(items, (id) => results[id]) ?? '';
		expect(summary).toContain('| s4 | null3d-webgpu sustained | 20 | 60 | 20 (100%) |');
	});
});

describe('the warm-up time plan', () => {
	const items = warmUpTimePlan();

	it('loads each scene and demo on each path twice with fresh shaders, then twice as they ship', () => {
		expect(items).toHaveLength(2 * warmUpSketches().length * 4);
		expect(items.slice(0, 4).map((item) => item.id)).toEqual([
			'warm-up-s1-webgpu-fresh-1',
			'warm-up-s1-webgpu-fresh-2',
			'warm-up-s1-webgpu-plain-1',
			'warm-up-s1-webgpu-plain-2',
		]);
		expect(items[0]?.path).toBe(
			'/tests/pages/warm-up-time.html?gpu=webgpu&shaders=fresh&check=fresh&sketch=/bench/pages/null3d/s1-sketch.ts%3Fn%3D100000',
		);
		expect(items.some((item) => item.id === 'warm-up-demo-instances-webgl2-plain-2')).toBe(true);
	});

	const load = (fresh: boolean, warmUpMs: number, firstDrawMs: number): WarmUpTimeResult => ({
		tier: 'webgl2',
		mode: { preset: 'low' },
		backgroundCompile: false,
		freshShaders: fresh,
		// createEngine resolves after the calibration, which runs after the first frame.
		engineStartMs: 1800 + warmUpMs + firstDrawMs,
		firstFrameShownMs: 1000 + warmUpMs + firstDrawMs,
		warmUpMs,
		firstDrawMs,
		pipelines: 6,
		failures: [],
	});
	const result = (value: WarmUpTimeResult) => ({ ok: true, ...value }) as unknown as ItemResult;

	it('fails a load whose shaders were not what the plan asked for, or that built nothing', () => {
		const [fresh] = items;
		if (!fresh) throw new Error('the plan has no items');
		expect(judge(fresh.check, result(load(true, 0, 400)), NONE_MISSING)).toEqual([]);
		expect(judge(fresh.check, result(load(false, 0, 400)), NONE_MISSING)).toEqual([
			'the page loaded without fresh shaders',
		]);
		expect(judge(fresh.check, result({ ...load(true, 0, 1), pipelines: 0 }), NONE_MISSING)).toEqual(
			['the first frame built no pipelines'],
		);
	});

	it('tabulates the median fresh load and the last plain load of each scene', () => {
		const s4 = items.filter((item) => item.id.startsWith('warm-up-s4-webgl2'));
		const loads = [
			load(true, 0, 900),
			load(true, 0, 1100),
			load(false, 0, 700),
			load(false, 0, 40),
		];
		const results = new Map(s4.map((item, k) => [item.id, result(loads[k] as WarmUpTimeResult)]));
		const table = warmUpTimeSummary(s4, (id) => results.get(id))?.split('\n');
		expect(table?.at(-1)).toBe(
			'| s4 | webgl2 | low | no | 6 | 1000 | 2000 | 2800 | 40 | 1040 | 1840 |',
		);
	});
});

describe('the GPU pages of the checks plan', () => {
	const items = checksPlan();
	it('measures a fresh calibration and fresh builds on every warm-up page', () => {
		const warmUps = items.filter(({ id }) => id.startsWith('warm-up-'));
		expect(warmUps.map(({ id }) => id)).toEqual([
			'warm-up-webgpu',
			'warm-up-webgl2',
			'warm-up-webgl2-compile-wait',
		]);
		for (const item of warmUps) {
			expect(item.path).toContain('check=fresh');
			expect(item.path).toContain('builds=fresh');
			// The settle windows before the play measurement can add up, so these pages keep margin.
			expect(item.timeoutSeconds).toBe(45);
		}
	});
	const checkOf = (id: string) => {
		const found = items.find((item) => item.id === id);
		if (!found) throw new Error(`the checks plan has no ${id}`);
		return found.check;
	};
	const notes: string[] = [];
	const context = {
		resultOf: () => undefined,
		imageDir: '',
		note: (text: string) => notes.push(text),
	};

	it('passes a shader input that the driver removed, with a note, and fails one never declared', () => {
		notes.length = 0;
		const removed = { shader: 'debug_view.webgl2_receive_shadows.main', stage: 'fragment' };
		const result = {
			ok: true,
			glslPrograms: 279,
			webgpu: true,
			failures: [],
			removed: [{ ...removed, name: '_group_0_binding_9_fs' }],
		};
		expect(judge(checkOf('shaders-1'), result, NONE_MISSING, context)).toEqual([]);
		expect(notes.join('\n')).toContain('_group_0_binding_9_fs');
		const undeclared = { ...removed, log: 'the source declares no texture uniform _x' };
		expect(
			judge(checkOf('shaders-1'), { ...result, failures: [undeclared] }, NONE_MISSING, context),
		).toEqual([`${removed.shader} fragment: ${undeclared.log}`]);
	});

	it("passes a program that linked again after Safari's Metal fault, with a note", () => {
		notes.length = 0;
		const shader = 'standard_maps.webgl2_alpha_mask.main';
		const error =
			"program_source:2420:18: error: no matching function for call to '_uroughness_level'";
		const log = `Internal error while linking shader. MSL compilation error:\nprogram_source:99:19: warning: unused variable 'p'\n${error}\n`;
		const result = {
			ok: true,
			glslPrograms: 279,
			webgpu: true,
			failures: [],
			relinked: [{ shader, stage: 'link', log }],
		};
		expect(judge(checkOf('shaders-1'), result, NONE_MISSING, context)).toEqual([]);
		expect(notes).toEqual([
			`1 program linked again after Safari's random Metal fault: ${shader} (${error})`,
		]);
	});

	it('passes a part whose every program needs an extension the device lacks, and fails an empty one', () => {
		notes.length = 0;
		const names = ['lit.webgl2_draw_index_coat_sheen.main', 'cloth.webgl2_draw_index.main'];
		const skipped = names.map((name) => `${name}: no WEBGL_multi_draw`);
		expect(
			judge(
				checkOf('shaders-coat-11'),
				{ ok: true, glslPrograms: 0, multiDraw: false, webgpu: true, skipped },
				NONE_MISSING,
				context,
			),
		).toEqual([]);
		expect(notes).toEqual([
			'the device has no WEBGL_multi_draw, so the page skipped all 2 programs of this part, which read the draw index',
		]);
		// A part that held nothing at all is still a fault, and so is one whose programs the device
		// could compile but the page did not.
		const empty = { ok: true, glslPrograms: 0, webgpu: true, skipped: [] };
		expect(
			judge(checkOf('shaders-coat-11'), { ...empty, multiDraw: false }, NONE_MISSING, context),
		).toEqual(['no GLSL program was compiled']);
		expect(
			judge(checkOf('shaders-coat-11'), { ...empty, multiDraw: true }, NONE_MISSING, context),
		).toEqual(['no GLSL program was compiled']);
		// A part that compiled its other programs is not the case above: it keeps no note, and the
		// count of what it compiled is still what the check reads.
		notes.length = 0;
		expect(
			judge(
				checkOf('shaders-coat-11'),
				{ ok: true, glslPrograms: 396, multiDraw: false, webgpu: true, skipped },
				NONE_MISSING,
				context,
			),
		).toEqual([]);
		expect(notes).toEqual([]);
	});

	it("fails the mip levels page only on the engine's way, and notes the ways that work", () => {
		notes.length = 0;
		const level = (wrong: number) => ({ level: 1, status: '0x8cd5', left: [], right: [], wrong });
		const way = (name: string, wrong: number) => ({
			way: name,
			format: 'srgb',
			layers: 4,
			layer: 2,
			levels: [level(wrong)],
			errors: [],
			ok: wrong === 0,
		});
		const result = {
			ok: true,
			ways: [way('engine', 0), way('engine-copy', 0), way('blit', 1024)],
			working: ['engine'],
			failing: ['blit'],
		};
		expect(judge(checkOf('mip-levels'), result, NONE_MISSING, context)).toEqual([]);
		expect(notes).toEqual(['mip levels and array copies on WebGL2: working engine; failing blit']);
		const black = { ...result, ways: [way('engine', 1024), way('engine-copy', 0)] };
		expect(judge(checkOf('mip-levels'), black, NONE_MISSING, context)).toEqual([
			'engine (srgb, layer 2 of 4): level 1: 1024 wrong texels,  | ',
		]);
		expect(
			judge(
				checkOf('mip-levels'),
				{ ok: false, error: 'no WebGL2 context' },
				{
					webgpu: false,
					webgl2: true,
				},
			),
		).toBe('skip');
	});
});

describe('the page that the checks plan draws twice', () => {
	const items = checksPlan().filter(({ id }) => id.startsWith('warm-page-'));
	const checkOf = (id: string) => {
		const item = checksPlan().find(({ id: other }) => other === id);
		if (!item) throw new Error(`the checks plan has no ${id}`);
		return item.check;
	};
	const lost = {
		ok: false,
		error:
			'E1302: the render worker lost its GPU: the WebGL2 context was lost, in hold mode, which draws on one device only',
	};
	const drew = { ok: true };

	it('draws one page twice, and keeps the second draw beside the first', () => {
		expect(items.map(({ id }) => id)).toEqual(['warm-page-cold', 'warm-page-warm']);
		expect(items[0]?.path).toBe(items[1]?.path);
		expect(itemsNeeded(checkOf('warm-page-warm'))).toEqual(['warm-page-cold']);
		expect(itemsNeeded(checkOf('warm-page-cold'))).toEqual([]);
	});

	it('reads each pair of draws the same way, and says so before the run', () => {
		const reading = (cold: ItemResult, warm: ItemResult): string => {
			const notes: string[] = [];
			const problems = judge(checkOf('warm-page-warm'), warm, NONE_MISSING, {
				resultOf: (id) => (id === 'warm-page-cold' ? cold : undefined),
				imageDir: '',
				note: (text) => notes.push(text),
			});
			expect(warm.ok ? problems : problems.length).toEqual(warm.ok ? [] : 1);
			return notes[0] ?? '';
		};
		expect(reading(lost, lost)).toContain('both draws lost');
		expect(reading(lost, drew)).toContain('the cold draw lost');
		expect(reading(drew, lost)).toContain('does not belong to the first use');
		expect(reading(drew, drew)).toContain('lost none');
	});
});

describe('the small tablet plan', () => {
	const pages = smallTabletPlan().slice(1);
	const [first] = pages;
	const problemsOf = (page: Record<string, unknown>): string[] | 'skip' =>
		judge(first?.check as never, { ok: true, ...page } as unknown as ItemResult, NONE_MISSING);
	const { fps, gpuMiB } = SMALL_TABLET_LIMITS.creek;
	const plays = {
		presentedFps: fps,
		sceneSettled: true,
		gpuLosses: 0,
		gpuMemory: { textureBytes: (gpuMiB - 1) * 2 ** 20, bufferBytes: 2 ** 20 },
		failures: [],
	};

	it('opens each large showcase on both GPU paths, with the engine choosing the preset', () => {
		expect(pages.map(({ id }) => id)).toEqual([
			'small-tablet-creek-webgpu',
			'small-tablet-creek-webgl2',
			'small-tablet-island-webgpu',
			'small-tablet-island-webgl2',
			'small-tablet-skyway-webgpu',
			'small-tablet-skyway-webgl2',
		]);
		for (const { path } of pages) expect(path).not.toContain('preset=');
	});

	it('passes a showcase at the least rate and the whole memory limit', () => {
		expect(problemsOf(plays)).toEqual([]);
	});

	it('fails a slow showcase, a heavy one, one that lost the GPU and one that told no memory', () => {
		expect(problemsOf({ ...plays, presentedFps: fps - 1 })).toHaveLength(1);
		expect(problemsOf({ ...plays, presentedFps: undefined })).toHaveLength(1);
		const heavy = { textureBytes: gpuMiB * 2 ** 20, bufferBytes: 2 ** 20 };
		expect(problemsOf({ ...plays, gpuMemory: heavy })).toHaveLength(1);
		expect(problemsOf({ ...plays, gpuLosses: 1 })).toHaveLength(1);
		expect(problemsOf({ ...plays, gpuMemory: null })).toHaveLength(1);
		expect(problemsOf({ ...plays, failures: ['E1302: the GPU is gone'] })).toHaveLength(1);
		expect(problemsOf({ ...plays, sceneSettled: false })).toHaveLength(1);
		expect(problemsOf({ ...plays, sceneSettled: undefined })).toHaveLength(1);
	});
});
