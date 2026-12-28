// A heap near its memory limit: each first frame either draws or stops with the error that names
// full memory, whichever way the heap lies, and the core never traps. The draw path sets how much the
// first frame asks for, so each case runs on both paths. A live engine whose frames stopped draws
// again once the page frees memory.
import { expect, type Page, test } from '@playwright/test';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { pageResult } from '../lib/page-result';

/** How long the page that fills its memory may run before it must have stopped, in milliseconds. */
const FILL_TIME = 90_000;

/** The engine's lowest memory maximum, in MiB. */
const LOWEST_LIMIT = 256;

/** Draws one held frame and returns how it ended. */
async function holdOnce(page: Page, query: Record<string, string>, timeout = 120_000) {
	await page.goto(`/tests/pages/image.html?${new URLSearchParams(query)}`);
	await page.waitForFunction(
		() => (globalThis as { __null3dHold?: unknown }).__null3dHold !== undefined,
		undefined,
		{ timeout },
	);
	return page.evaluate(() => {
		const hold = (globalThis as { __null3dHold?: { ok: boolean; error?: string } }).__null3dHold;
		return { ok: hold?.ok ?? false, error: hold?.error ?? '' };
	});
}

// Small requests cannot report a refusal, so a full heap must meet them with its reserve. Each case
// draws no picture, so a software GPU runs it as fast as a real one.
for (const [name, extra] of [
	['the pages kept under the maximum', {}],
	['the block the heap holds, when growth is refused early', { 'memory-maximum': 'hidden' }],
] as const)
	testInOwnBrowser(
		`a heap filled by small requests stops with E1109, using ${name}`,
		async ({ page }) => {
			test.setTimeout(FILL_TIME);
			const printed: string[] = [];
			page.on('console', (message) => {
				if (message.text().startsWith('null3D core:')) printed.push(message.text());
			});
			const { ok, error } = await holdOnce(
				page,
				{
					sketch: '/tests/pages/sketches/memory-fill-sketch.ts',
					hold: '120',
					size: '64x64',
					memory: `${LOWEST_LIMIT}`,
					...extra,
				},
				FILL_TIME,
			);
			expect(ok).toBe(false);
			// The stop names the reserve's size: a larger request would have been refused first.
			expect(error).toContain('E1109');
			expect(error).toContain('could not get 8 MB');
			expect(printed).toEqual([]);
		},
	);

// Hold mode stops at a frame's first error, so a live engine shows the frames after a stop. A check
// after each free reads that the frame which stopped took the reserve back. The engine reports a
// stop once until the frames recover, so a stop heard after the second fill shows that a stop after
// a recovery reaches the page. The address fixes the preset, so no calibration changes it.
testInOwnBrowser(
	'a live engine draws again once the page frees memory, and reports each stop',
	async ({ page }) => {
		test.setTimeout(FILL_TIME);
		const sketch = encodeURIComponent('/tests/pages/sketches/memory-recovery-sketch.ts');
		await page.goto(`/tests/pages/memory-recovery.html?sketch=${sketch}&preset=high`);
		const result = await pageResult<{ error?: string; heard?: string[] }>(page, FILL_TIME);
		expect(result.error).toBeUndefined();
		// A stop can reach the page twice while the text of the error's fix loads, so repeats count once.
		const heard = (result.heard ?? []).filter((item, k, all) => item !== all[k - 1]);
		expect(heard).toEqual([
			'fill spent',
			'stop',
			'free spent',
			'check whole',
			'fill spent',
			'stop',
			'free spent',
			'check whole',
		]);
	},
);

// A frame that stops for memory before it records must publish no commands. Its parity still holds the
// list of two frames ago, and the frames since then removed the texture that a grown array copied
// from. The memory fills one, two and three frames after an array grows, so one of the stopped frames
// has that list in its slot.
for (const gpu of ['webgpu', 'webgl2'])
	testInOwnBrowser(
		`a frame stopped by full memory does not draw an older list again, on ${gpu}`,
		async ({ page, browserName }) => {
			test.skip(gpu === 'webgpu' && browserName !== 'chromium', 'the path needs WebGPU');
			test.setTimeout(FILL_TIME);
			const sketch = encodeURIComponent('/tests/pages/sketches/memory-grown-textures-sketch.ts');
			await page.goto(`/tests/pages/memory-recovery.html?gpu=${gpu}&sketch=${sketch}`);
			const result = await pageResult<{ error?: string; heard?: string[] }>(page, FILL_TIME);
			expect(result.error).toBeUndefined();
			const heard = result.heard ?? [];
			expect(heard.filter((item) => item.startsWith('error'))).toEqual([]);
			expect(heard).toContain('stop');
			expect(heard.filter((item) => item === 'fill spent').length).toBe(6);
		},
	);

/** The result of the page whose squares move while full memory stops the frames. */
interface StoppedResult {
	error?: string;
	heard?: string[];
	whileFull?: string;
	code?: string;
	docs?: string;
	answerMs?: number;
	tier?: string;
	quarters?: Record<'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight', number>;
}

/** The longest that a capture may take to say that every frame stops, in milliseconds. */
const ANSWER_MS = 10_000;
/** The wait for one stopped-frame page to draw its squares. */
const STOPPED_PAGE_MS = 60_000;

// The GPU never hears of a change made in a frame that stopped, and the frames after it do not name
// the change, so the next frame that draws uploads every row again. The squares move once, in the
// first frame that stops or in a later one, on both ends of the thread switch. A capture meanwhile
// has no frame to draw, and says so at once.
for (const [tier, gpu] of [
	['webgpu', 'webgpu'],
	['webgpu-compat', 'compat'],
	['webgl2', 'webgl2'],
] as const)
	for (const threads of ['on', 'off'])
		for (const move of ['first', 'later'])
			testInOwnBrowser(
				`what moves in a ${move} stopped frame draws in its new place, on ${tier}, threads ${threads}`,
				async ({ page, browserName }) => {
					test.skip(gpu !== 'webgl2' && browserName !== 'chromium', 'the path needs WebGPU');
					test.setTimeout(STOPPED_PAGE_MS);
					await page.goto(
						`/tests/pages/memory-stopped.html?gpu=${gpu}&threads=${threads}&move=${move}`,
					);
					const result = await pageResult<StoppedResult>(page, STOPPED_PAGE_MS);
					expect(result.error).toBeUndefined();
					expect(result.tier).toBe(tier);
					expect(result.heard?.join('\n')).toContain('E1109');
					// The capture fails with the frame's own error, which names the cause.
					expect(result.whileFull).toContain('E1109: the frame failed');
					expect(result.code).toBe('E1109');
					expect(result.docs).toContain('E1109');
					expect(result.answerMs).toBeLessThan(ANSWER_MS);
					// Each square covers a part of its quarter, and the quarter that they left is empty.
					expect(result.quarters?.topLeft).toBeLessThan(1);
					for (const quarter of ['topRight', 'bottomLeft', 'bottomRight'] as const)
						expect(result.quarters?.[quarter], quarter).toBeGreaterThan(10);
				},
			);

/** The result that the texture stall page publishes. */
interface TextureStallResult {
	ok?: boolean;
	error?: string;
	resident?: string;
	stallError?: string;
	filled?: boolean;
	pending?: number;
	total?: number;
	framesAtReject?: number;
	framesAtEnd?: number;
	/** How long after the stall the scene-built and settled signals ended. */
	after?: Record<'built' | 'settled', { ms: number; resolved: boolean }>;
}

/** How long after a failure the page's signals may end: a few frames on a loaded machine. */
const SIGNAL_MS = 5000;
/** The wait for one texture stall page. */
const STALL_PAGE_MS = 90_000;

// A texture that waits to upload while every frame fails for memory never reaches the GPU, so a
// page that waits for its textures would wait for ever. After the stall the engine keeps running,
// and a page that frees memory sees the uploads finish. The preset is fixed, so the sketch fills the
// heap while its textures still wait: a calibration before play would let them finish first.
testInOwnBrowser(
	'a texture upload stall rejects the textures-ready signal and the frames keep running',
	async ({ page }) => {
		test.setTimeout(STALL_PAGE_MS);
		const sketch = encodeURIComponent('/tests/pages/sketches/texture-stall-sketch.ts');
		await page.goto(`/tests/pages/texture-stall.html?sketch=${sketch}&preset=high`);
		const result = await pageResult<TextureStallResult>(page, STALL_PAGE_MS);
		expect(result.error).toBeUndefined();
		expect(result.filled).toBe(true);
		expect(result.resident).toBe('rejected');
		expect(result.stallError).toContain('E1109');
		expect(result.stallError).toContain('texture upload stalled');
		for (const signal of ['built', 'settled'] as const) {
			expect(result.after?.[signal].resolved, signal).toBe(false);
			expect(result.after?.[signal].ms, signal).toBeLessThan(SIGNAL_MS);
		}
		// The page freed the heap after the stall, and the frames it ran uploaded the textures.
		expect(result.total as number).toBeGreaterThan(0);
		expect(result.pending).toBe(0);
		expect(result.framesAtEnd as number).toBeGreaterThan(result.framesAtReject as number);
	},
);

testInOwnBrowser(
	'a heap that frees before the threshold does not stall the textures',
	async ({ page }) => {
		test.setTimeout(STALL_PAGE_MS);
		const sketch = encodeURIComponent('/tests/pages/sketches/texture-stall-sketch.ts');
		await page.goto(
			`/tests/pages/texture-stall.html?sketch=${sketch}&freeAfterMs=2000&preset=high`,
		);
		const result = await pageResult<TextureStallResult>(page, STALL_PAGE_MS);
		expect(result.error).toBeUndefined();
		expect(result.filled).toBe(true);
		expect(result.resident).toBe('reached');
		expect(result.stallError).toBe('');
	},
);

/** The mesh data to try, in MiB: from a first frame that fits the limit to one that does not. */
const MESH_MIB = [70, 110, 150, 180, 200, 220, 240, 260, 280, 300, 330];
/** The mesh sizes that one test loads, so each test stays inside its wait. */
const MESH_GROUPS = [MESH_MIB.slice(0, 4), MESH_MIB.slice(4, 8), MESH_MIB.slice(8)];
/** The wait for one mesh load near the memory limit. */
const MESH_PAGE_MS = 60_000;

/** The memory maximum in MiB that the island scene must draw under, on the direct path's peak. */
const ISLAND_LIMIT = 320;
/**
 * The sketch time in seconds that the island test runs to: just past the end of the island's camera
 * route, so every frame of the route draws under the limit. Objects and meshes join the scene
 * along the route, and queries along it build more mesh trees.
 */
const ISLAND_ROUTE_SECONDS = 246;

for (const direct of ['on', 'off'])
	for (const [at, meshMib] of MESH_GROUPS.entries())
		testInOwnBrowser(
			`a first frame near the memory limit never traps, direct draws ${direct}, meshes ${meshMib[0]} to ${meshMib.at(-1)} MiB`,
			async ({ page, browserName }) => {
				test.skip(browserName !== 'chromium', 'the draw path switch is for WebGPU');
				test.setTimeout(meshMib.length * MESH_PAGE_MS);
				const ends: string[] = [];
				for (const mib of meshMib) {
					const { ok, error } = await holdOnce(
						page,
						{
							sketch: `/tests/pages/sketches/memory-meshes-sketch.ts?mib=${mib}`,
							hold: '1',
							size: '64x64',
							preset: 'high',
							gpu: 'webgpu',
							direct,
							memory: `${LOWEST_LIMIT}`,
						},
						MESH_PAGE_MS,
					);
					expect(ok || error.includes('E1109'), `${mib} MiB of meshes: ${error}`).toBe(true);
					ends.push(ok ? 'drew' : 'stopped');
				}
				// The first group passes the limit from below and the last from above, so the runs test
				// a heap near its end.
				if (at === 0) expect(ends[0]).toBe('drew');
				if (at === MESH_GROUPS.length - 1) expect(ends.at(-1)).toBe('stopped');
			},
		);

/** The share of the memory maximum that the engine keeps for small requests, in MiB. */
const RESERVE_MIB = 8;

/** The least room that the island scene must leave below that reserve, in MiB. */
const LEAST_ROOM_MIB = 16;

/** The room below the reserve that the scene aims for, in MiB. */
const ROOM_GOAL_MIB = 25;
/** The wait for the island's held route. */
const ISLAND_PAGE_MS = 300_000;

// The island scene is a showcase demo, and by the owner's ruling of 29 December 2026 showcase demos
// stay out of CI: this test runs on a real GPU only. No cheaper non-showcase scene covers this
// whole-route peak; CI covers the same scene-query tree and culling-list budgets with the Rust
// query_memory and cpu_culled_memory tests and the synthetic cases above.
// Both direct-draw paths of core WebGPU, which this 320 MiB budget is set from. WebGL2 is not
// here: its 16-bit mesh pages copy a mesh's vertices and need more than 384 MiB for this scene.
for (const [name, path] of [
	['WebGPU with direct draws', { gpu: 'webgpu', direct: 'on' }],
	['WebGPU without direct draws', { gpu: 'webgpu', direct: 'off' }],
] as const)
	testInOwnBrowser(
		`the island scene draws its whole camera route under a third of the default memory limit, ${name}`,
		async ({ page, browserName }, info) => {
			test.skip(
				browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
				"showcase demo, real-GPU only by the owner's ruling of 29 December 2026",
			);
			test.setTimeout(ISLAND_PAGE_MS);
			// The page keeps each memory that the engine makes, so the test can read how far it grew. A
			// memory never shrinks, so its size is the most that the engine held.
			await page.addInitScript(() => {
				const made: WebAssembly.Memory[] = [];
				(globalThis as { __testMemories?: WebAssembly.Memory[] }).__testMemories = made;
				WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
					construct(BrowserMemory, [descriptor]: [WebAssembly.MemoryDescriptor]) {
						const memory = new BrowserMemory(descriptor);
						made.push(memory);
						return memory;
					},
				});
			});
			const { ok, error } = await holdOnce(
				page,
				{
					sketch: '/examples/showcase/island/sketch.ts',
					hold: `${ISLAND_ROUTE_SECONDS}`,
					size: '640x360',
					preset: 'high',
					memory: `${ISLAND_LIMIT}`,
					...path,
				},
				ISLAND_PAGE_MS,
			);
			const bytes = await page.evaluate(() => {
				const made = (globalThis as { __testMemories?: WebAssembly.Memory[] }).__testMemories ?? [];
				return Math.max(0, ...made.map((memory) => memory.buffer.byteLength));
			});
			const peak = bytes / 2 ** 20;
			const room = ISLAND_LIMIT - RESERVE_MIB - peak;
			console.log(
				`${name}: the island's memory peaks at ${peak.toFixed(1)} MiB, ${room.toFixed(1)} MiB below the reserve (goal ${ROOM_GOAL_MIB})`,
			);
			expect(ok, error).toBe(true);
			expect(peak, 'the test found the memory of the engine').toBeGreaterThan(0);
			expect(room, 'the room in MiB below the reserve').toBeGreaterThanOrEqual(LEAST_ROOM_MIB);
		},
	);
