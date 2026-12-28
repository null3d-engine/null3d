import { type CDPSession, expect, type Page, test } from '@playwright/test';
import * as Slot from '../../packages/engine/src/shared/slot.ts';
import { ENGINE_MODES, THREADED_MODES } from '../lib/engine-checks.ts';
import { prefixEngineScripts, restoreEngineScripts } from '../lib/engine-scripts.ts';
import { gpuObjectsHeld, watchGpuObjects } from '../lib/gpu-ledger.ts';
import { retainerChains, takeHeapSnapshot } from '../lib/heap-retainers.ts';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import type { RestartResult } from '../lib/plans.ts';

/** How many times each test starts and stops the engine on one page. */
const CYCLES = 3;

/** The DevTools handles of each count, which the count releases once it has its number. */
const COUNT_GROUP = 'restart-count';

/**
 * How many objects the page can still reach whose prototype chain holds `prototype`. The list that
 * DevTools returns holds each object it found until the count releases it. Without that release, a
 * count made just before the engine let go kept the engine's memory and workers alive for good, and
 * every later count found them.
 */
async function reachable(cdp: CDPSession, prototype: string): Promise<number> {
	try {
		const { result } = await cdp.send('Runtime.evaluate', {
			expression: prototype,
			objectGroup: COUNT_GROUP,
		});
		const { objects } = await cdp.send('Runtime.queryObjects', {
			prototypeObjectId: result.objectId as string,
			objectGroup: COUNT_GROUP,
		});
		const count = await cdp.send('Runtime.callFunctionOn', {
			objectId: objects.objectId as string,
			functionDeclaration: 'function () { return this.length; }',
			returnByValue: true,
		});
		return count.result.value as number;
	} finally {
		await cdp.send('Runtime.releaseObjectGroup', { objectGroup: COUNT_GROUP });
	}
}

/**
 * How long a test collects garbage and counts again until the page has let go of an engine. A
 * worker that has just stopped can hold its objects until its last messages have arrived, so one
 * collection right after a stop can still find them, most often on a busy machine.
 */
const RELEASE_TIMEOUT_MS = 20_000;
/** The pause between two counts. */
const RELEASE_POLL_MS = 200;

/** The most chains of references that a failure names for each kind of object that the page kept. */
const CHAINS_SHOWN = 2;

/**
 * Collects garbage and counts the shared memories and the workers that the page reaches, again
 * and again until it reaches `memories` memories and `workers` workers, none by default, within the
 * bound. When the page still holds more, the failure names what keeps them alive, from a heap
 * snapshot.
 */
async function expectReleased(page: Page, memories: number, workers = 0): Promise<void> {
	const cdp = await page.context().newCDPSession(page);
	const expected = { memories, workers };
	const count = async () => {
		await cdp.send('HeapProfiler.collectGarbage');
		return {
			memories: await reachable(cdp, 'WebAssembly.Memory.prototype'),
			workers: await reachable(cdp, 'Worker.prototype'),
		};
	};
	const deadline = performance.now() + RELEASE_TIMEOUT_MS;
	let held = await count();
	while (held.memories !== memories || held.workers !== workers) {
		if (performance.now() > deadline) break;
		await new Promise((resolve) => setTimeout(resolve, RELEASE_POLL_MS));
		held = await count();
	}
	if (held.memories === memories && held.workers === workers) return;
	const heap = await takeHeapSnapshot(cdp);
	const chains = [
		...(held.memories > memories ? retainerChains(heap, 'Memory').slice(0, CHAINS_SHOWN) : []),
		...(held.workers > workers ? retainerChains(heap, 'Worker').slice(0, CHAINS_SHOWN) : []),
	];
	expect(held, `what keeps them alive:\n\n${chains.join('\n\n')}`).toEqual(expected);
}

// A page starts the engine again after it stops it, and after a collection it reaches one memory:
// the single-threaded build's core, which the page keeps for the next engine, or the threaded
// build's shared memory, which the page keeps for the next engine (D-98). So the threaded starts
// make only one shared memory between them. Each stop destroys every GPU object that the engine
// made, with its device or its WebGL2 context, on whichever thread drew: a browser frees what a
// stopped worker still holds only when it collects the worker's objects. The count of GPU objects
// is exact, so a few starts show an object that any start leaves behind.
for (const { gpu, mode } of modeCells({ everyPair: true, compat: false })) {
	test(`the engine starts again after it stops, reuses its memory, and lets go of its GPU objects, ${mode.name} on ${gpu}`, async ({
		page,
	}) => {
		await watchGpuObjects(page);
		await page.goto(`shared-memory.html?room=off&cycles=${CYCLES}&gpu=${gpu}&${mode.query}`);
		const result = await pageResult<RestartResult & { error?: string }>(page, 60_000);
		restoreEngineScripts(page);
		await expect.poll(() => gpuObjectsHeld(page)).toEqual({});
		expect(result.error).toBeUndefined();
		expect(result.kinds.engine?.error).toBeUndefined();
		expect(result.kinds.engine?.cycles).toBe(CYCLES);
		expect(result.kinds.engine?.memoriesMade).toBe(mode.build === 'single' ? 0 : 1);
		await expectReleased(page, 1);
	});
}

// An engine stopped with destroy({ release: true }) leaves no memory for the next engine, so after
// a collection the page reaches none.
for (const mode of THREADED_MODES) {
	test(`a stop that releases the memory leaves none, ${mode.name}`, async ({ page }) => {
		await page.goto(
			`shared-memory.html?room=off&cycles=${CYCLES}&release=on&gpu=webgl2&${mode.query}`,
		);
		const result = await pageResult<RestartResult & { error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.kinds.engine?.error).toBeUndefined();
		expect(result.kinds.engine?.memoriesMade).toBe(CYCLES);
		await expectReleased(page, 0);
	});
}

// A stopped engine whose canvas stays in the page leaves its drawing worker with the canvas, for the
// next engine. The page then reaches that worker, one for each kept canvas, and only the one memory
// that the page keeps for the next engine: a parked worker whose handlers still reached its engine
// kept that engine's shared memory for as long as the canvas stayed.
for (const mode of THREADED_MODES.filter(({ renderThread }) => renderThread !== 'main')) {
	test(`a stopped engine whose canvas stays lets go of its memory, ${mode.name}`, async ({
		page,
	}) => {
		await page.goto(
			`shared-memory.html?room=off&cycles=${CYCLES}&kinds=canvas-kept&gpu=webgl2&${mode.query}`,
		);
		const result = await pageResult<RestartResult & { error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.kinds['canvas-kept']?.error).toBeUndefined();
		expect(result.kinds['canvas-kept']?.cycles).toBe(CYCLES);
		await expectReleased(page, 1, CYCLES);
	});
}

/**
 * Makes each GPU texture fail as an iPad's does once its GPU memory runs out, in every thread, so
 * the thread that draws fails at its first frame, while the engine starts.
 */
const TEXTURES_FAIL = `if (typeof GPUDevice !== 'undefined') GPUDevice.prototype.createTexture = () => {
	throw new DOMException('GPUDevice.createTexture: Unable to create texture.', 'InvalidStateError');
};`;

// When the thread that draws fails at the first frame, the page hears that error through the
// engine's failure handler instead of waiting for frames that never come. The engine draws no more
// frames by then, and the page destroys it, so each thread answers the stop. After a collection the
// page reaches only the one memory that it keeps for the next engine: the single-threaded build's
// core or the threaded build's shared memory. It reaches none of the engine's workers.
for (const mode of ENGINE_MODES) {
	test(`a start whose drawing fails reports it, and leaves only the memory for the next engine, ${mode.name}`, async ({
		page,
	}) => {
		await prefixEngineScripts(page, TEXTURES_FAIL);
		await page.goto(`shared-memory.html?room=off&cycles=1&gpu=webgpu&${mode.query}`);
		const result = await pageResult<RestartResult & { error?: string }>(page, 60_000);
		restoreEngineScripts(page);
		const engine = result.kinds.engine;
		expect(engine?.error).toMatch(/^E140[45]: .*Unable to create texture/);
		await expectReleased(page, 1);
	});
}

/** What the page's trail notes once its second copy of a worker that did not load has loaded. */
const COPY_LOADED = /null3d-render: a second copy of the worker loaded/;
/** What the engine warns once it has started a second copy of a worker whose script did not load. */
const ENGINE_RETRIED =
	/null3D: the render worker did not load its script at \S*render-worker\S*, so the engine started a second copy/;

/**
 * The starts whose render worker a test can make fail. Pipelined with the sketch in its worker is
 * the mode that a page hangs in when nothing replaces a render worker that did not load. With the
 * sketch on the main thread, the setup can wait for frames of the render worker, as the preset
 * check after the first frame does.
 */
const RENDER_WORKER_STARTS = [
	{ name: 'pipelined', query: '' },
	{ name: 'sketch on the main thread', query: '&sketch-thread=main' },
] as const;

// A network that drops a request can keep a worker's script from loading now and then, so the
// engine starts one more copy before it gives up: a first copy that does not load costs the start
// nothing when the next one does. The page's trail notes the failed first copy, the engine's
// warning that it recovered, and that the page's own second copy of the worker loads too.
for (const gpu of ['webgpu', 'webgl2'] as const) {
	for (const start of RENDER_WORKER_STARTS) {
		test(`a start whose render worker does not load once starts it again, ${start.name} on ${gpu}`, async ({
			page,
		}) => {
			let renderLoads = 0;
			await page
				.context()
				.route(/\/render-worker\.ts/, (route) =>
					++renderLoads === 1 ? route.abort('connectionreset') : route.continue(),
				);
			await page.goto(`shared-memory.html?room=off&cycles=1&gpu=${gpu}${start.query}`);
			const result = await pageResult<RestartResult>(page, 30_000);
			const engine = result.kinds.engine;
			expect(engine?.error).toBeUndefined();
			expect(engine?.cycles).toBe(1);
			const trail = () =>
				page.evaluate(() =>
					(globalThis as { __null3dProgress?: string[] }).__null3dProgress?.join('\n'),
				);
			await expect.poll(trail).toMatch(ENGINE_RETRIED);
			await expect.poll(trail).toMatch(COPY_LOADED);
			// The engine started and stopped on the same canvas, so it kept the one memory for the next.
			await expectReleased(page, 1);
		});

		// A network that keeps a worker's script from loading ends the start with the reason, naming
		// the worker and its script, instead of waiting for frames that never come. The page reaches
		// none of the engine's memory.
		test(`a start whose render worker never loads rejects, ${start.name} on ${gpu}`, async ({
			page,
		}) => {
			await page.context().route(/\/render-worker\.ts/, (route) => route.abort('connectionreset'));
			await page.goto(`shared-memory.html?room=off&cycles=1&gpu=${gpu}${start.query}`);
			const result = await pageResult<RestartResult>(page, 30_000);
			const engine = result.kinds.engine;
			expect(engine?.error).toMatch(
				/^E1405: the render worker did not start: its script at \S*render-worker\S*, or a file that it imports, did not load, and a second copy failed too\./,
			);
			expect(engine?.trail?.join('\n')).toContain(
				'null3d-render: failed: its script or a file it imports did not load',
			);
			await expectReleased(page, 0);
		});
	}
}

/** How long the page goes on after its capture before it stops the engine. */
const STOP_AFTER_MS = 500;
/** The longest that the render worker holds a frame while it waits for the page to stop. */
const HOLD_MS = 10_000;
/** How long it holds the frame after the stop began, so the page's stop runs its steps meanwhile. */
const SETTLE_MS = 200;
/** What the render worker logs when the stop began while it held a frame. */
const HELD = 'null3D test: the engine stopped while the render worker held a frame';

/**
 * Makes the render worker hold the first frame that it takes after it answers a capture, after it
 * found the frame's draw list and before it replays it, until the page stops the engine. It then
 * fails the frame when the page destroyed its engine meanwhile, which frees the frame's list. The
 * page notes each call that destroys an engine in a shared flag, which it sends with each worker's
 * start message.
 */
const HOLD_FRAME_UNTIL_STOP = `if (typeof WorkerGlobalScope === 'undefined' && !self.__null3dHoldFrame) {
	self.__null3dHoldFrame = true;
	const destroyed = new Int32Array(new SharedArrayBuffer(4));
	const post = Worker.prototype.postMessage;
	Worker.prototype.postMessage = function (message, ...rest) {
		return post.call(this, message?.type === 'init' ? { ...message, destroyed } : message, ...rest);
	};
	WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
		construct(target, args) {
			const made = Reflect.construct(target, args);
			if (!made.exports.destroyEngine) return made;
			const exports = {
				...made.exports,
				destroyEngine(...destroyArgs) {
					Atomics.store(destroyed, 0, 1);
					return made.exports.destroyEngine(...destroyArgs);
				},
			};
			return new Proxy(made, {
				get: (instance, key) => (key === 'exports' ? exports : Reflect.get(instance, key)),
			});
		},
	});
}
if (self.name === 'null3d-render' && !self.__null3dHoldFrame) {
	self.__null3dHoldFrame = true;
	let control;
	let destroyed;
	let armed = false;
	self.addEventListener('message', (event) => {
		if (event.data?.type === 'init') ({ control, destroyed } = event.data);
	});
	const post = self.postMessage.bind(self);
	self.postMessage = (message, options) => {
		if (message?.type === 'captured') armed = true;
		return post(message, options);
	};
	const store = Atomics.store;
	Atomics.store = (array, index, value) => {
		if (armed && array.buffer === control && array.byteOffset === 0 && index === ${Slot.FramesTaken}) {
			armed = false;
			const slots = new Int32Array(control);
			const until = performance.now() + ${HOLD_MS};
			while (Atomics.load(slots, ${Slot.Running}) !== 0 && performance.now() < until);
			if (Atomics.load(slots, ${Slot.Running}) === 0) console.log('${HELD}');
			const settled = performance.now() + ${SETTLE_MS};
			while (performance.now() < settled);
			if (Atomics.load(destroyed, 0) !== 0)
				throw new Error('the core freed the draw list while the render worker held its frame');
		}
		return store(array, index, value);
	};
}`;

// With the sketch on the main thread, the page's core lives in the memory that the render worker
// reads each frame's draw list from. When the engine stops while the render worker is inside a
// frame, the page must keep the core until the render worker has stopped, or the frame's replay
// reads a draw list that the core has freed.
for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`a stop during a frame of the render worker keeps the frame's draw list, sketch on the main thread on ${gpu}`, async ({
		page,
	}) => {
		const logs: string[] = [];
		page.on('worker', (worker) => worker.on('console', (message) => logs.push(message.text())));
		await prefixEngineScripts(page, HOLD_FRAME_UNTIL_STOP);
		await page.goto(
			`scene.html?gpu=${gpu}&seconds=0.25&stop-after=${STOP_AFTER_MS}&sketch-thread=main`,
		);
		const result = await pageResult<{ error?: string; failures: string[] }>(page, 60_000);
		restoreEngineScripts(page);
		expect(logs).toContain(HELD);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
	});
}

/** The job workers that the page's trail notes as started, and as stopped. */
const JOB_STARTED = /null3d-job-\d+: started/g;
const JOB_STOPPED = /null3d-job-\d+: stopped/g;

// A page that leaves while its engine runs, as a page in a frame does when the frame goes away,
// still ends the job workers' blocking waits: the browser then stops the workers wherever they are,
// and Safari never frees the shared memory of a thread that it stops inside such a wait. So on
// pagehide every job worker leaves its loop and says so, before anything stops the engine. The
// engine starts job workers as the work grows, so the page runs a scene with parallel work.
for (const mode of THREADED_MODES) {
	test(`a page that leaves without stopping the engine ends the job workers' waits, ${mode.name}`, async ({
		page,
	}) => {
		await page.goto(`engine-frame.html?gpu=webgl2&sketch=busy&${mode.query}`);
		await expect
			.poll(() => page.evaluate('window.__engineFrame?.engineFrame'), { timeout: 30_000 })
			.toBe('running');
		const trail = async () =>
			String(await page.evaluate("window.__null3dProgress?.join('\\n') ?? ''"));
		const count = async (pattern: RegExp) => (await trail()).match(pattern)?.length ?? 0;
		await expect.poll(() => count(JOB_STARTED), { timeout: 30_000 }).toBeGreaterThan(0);
		expect(await count(JOB_STOPPED)).toBe(0);
		await page.evaluate("dispatchEvent(new PageTransitionEvent('pagehide'))");
		// A job worker that the work asked for just before the page left starts after it, and
		// leaves the job loop at once.
		await expect.poll(async () => (await count(JOB_STOPPED)) - (await count(JOB_STARTED))).toBe(0);
	});
}

/** What the engine warns once it has started a second copy of a sketch worker that did not load. */
const SKETCH_RETRIED =
	/null3D: the sketch worker did not load its script at \S*sketch-worker\S*, so the engine started a second copy/;

// The sketch worker carries the sketch, so a page whose first copy of it does not load has nothing
// to draw with: the engine starts one more copy, and the page's result must still arrive. A page
// that hangs here is the shape of failure that the pipelined pages showed in Firefox.
for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`a start whose sketch worker does not load once starts it again, pipelined on ${gpu}`, async ({
		page,
	}) => {
		let sketchLoads = 0;
		await page
			.context()
			.route(/\/sketch-worker\.ts/, (route) =>
				++sketchLoads === 1 ? route.abort('connectionreset') : route.continue(),
			);
		await page.goto(`shared-memory.html?room=off&cycles=1&gpu=${gpu}`);
		const result = await pageResult<RestartResult>(page, 30_000);
		const engine = result.kinds.engine;
		expect(engine?.error).toBeUndefined();
		expect(engine?.cycles).toBe(1);
		const trail = () =>
			page.evaluate(() =>
				(globalThis as { __null3dProgress?: string[] }).__null3dProgress?.join('\n'),
			);
		await expect.poll(trail).toMatch(SKETCH_RETRIED);
		await expectReleased(page, 1);
	});
}
