// A compute pass that keeps its state between runs, and the reads of its texels, on every GPU path.
// The pass adds one to the state of the run before, so its value counts the runs: 100 runs read
// 100, 40 runs in one frame read the same as 40 frames of one run, and a stopped pass keeps the
// value it had. A reset and a lost device both start the state again from zero. Each read answers
// through a promise a frame or more after the call, and the page reports that delay.
import { type ConsoleMessage, expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

// Each test opens its own page, so the file runs in parallel and its tests can spread over shards.
test.describe.configure({ mode: 'parallel' });

/** True on CI's software renderer, which draws these pages several times slower than a GPU. */
const softwareGpu = () => test.info().project.name.startsWith('chromium-swiftshader');

/** One side of the cost case: the frame probe's medians and the format the pass got. */
interface CostFigures {
	frames: number;
	seconds: number;
	interval: number;
	cpu: number;
	gpu: number | null;
	format: string | null;
}

interface StateResult {
	ok: boolean;
	tier: string;
	mode: unknown;
	case: string;
	values: number[];
	frames: number;
	/** The left and right pixels of the stopped-pass picture, and whether the two captures match. */
	left?: [number, number, number, number];
	right?: [number, number, number, number];
	same?: boolean;
	/** The cost case's figures: the frame probe's medians with the pass on and off. */
	on?: CostFigures;
	off?: CostFigures;
	passBytes?: number;
	/** Milliseconds that the read call took to return, in the slow-frame case. */
	callMs?: number;
	/** The four numbers of each texel of a region read, top row first. */
	texels?: number[];
	/** The red channel at the top and the bottom of the frame that shows the pass's image. */
	top?: number;
	bottom?: number;
	error?: string;
}

/** The GPU paths that the page runs, and the switch that chooses each. */
const TIERS = [
	{ tier: 'webgpu', query: 'gpu=webgpu' },
	{ tier: 'webgpu-compat', query: 'gpu=compat' },
	{ tier: 'webgl2', query: 'gpu=webgl2' },
] as const;

/** Collects the faults that the engine and the GPU backend report, from the page and its workers. */
function watchGpuFaults(page: Page): string[] {
	const faults: string[] = [];
	const note = (message: ConsoleMessage) => {
		const loud = message.type() === 'error' || message.type() === 'warning';
		if (loud && /null3D|GPU|Invalid|E\d{4}/.test(message.text())) faults.push(message.text());
	};
	page.on('console', note);
	page.on('worker', (worker) => worker.on('console', note));
	return faults;
}

/** Asks the page for one case on one tier, and fails with the page's own error when it gives one. */
async function stateCase(
	page: Page,
	query: string,
	state: string,
	timeoutMs = 60_000,
): Promise<StateResult> {
	await page.goto(`compute-state.html?${query}&case=${state}`);
	const result = await pageResult<StateResult>(page, timeoutMs);
	expect(result.error).toBeUndefined();
	return result;
}

for (const { tier, query } of TIERS) {
	test(`a history pass reads 100 after 100 runs on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'steps');
		expect(result.ok).toBe(true);
		expect(result.tier).toBe(tier);
		expect(result.values[0]).toBe(100);
		expect(result.frames).toBeGreaterThanOrEqual(1);
		// The field names each texel in green and blue, so a wrong row, column or flip shows.
		expect(result.texels).toEqual([100, 1, 1, 1, 100, 2, 1, 1, 100, 1, 2, 1, 100, 2, 2, 1]);
		console.log(`read ${tier}: ${result.frames} frames for the region`);
	});

	test(`a read gives a region's rows from the image's top on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'rows');
		// The pass names its image row in red and its column in green, from 1, at a quarter of full
		// scale. The first read takes the image's top two rows and the second its bottom two, so a
		// copy from the wrong end of the texture or a turn of the rows shows in the other read.
		const named = (texels: number[]) =>
			Array.from({ length: 8 }, (_, k) => [
				Math.round((texels[k * 4] as number) / 0.25),
				Math.round((texels[k * 4 + 1] as number) / 0.25),
			]);
		expect(named(result.texels ?? [])).toEqual([
			[1, 1],
			[1, 2],
			[2, 1],
			[2, 2],
			[3, 1],
			[3, 2],
			[4, 1],
			[4, 2],
		]);
	});

	test(`a material shows the pass image upright on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'rows-shown');
		// The pass names its row in red, from 1, so its first row is the darkest. A material that
		// samples a pass's texture the way the docs say shows that row at the frame's top.
		expect(result.top ?? 255).toBeLessThan(result.bottom ?? 0);
		expect((result.bottom ?? 0) - (result.top ?? 0)).toBeGreaterThan(20);
	});

	test(`a history pass keeps its states in a scene of many textures on ${tier}`, async ({
		page,
	}) => {
		// The scene's textures and the pass's states share one table of GPU textures, so a clash of
		// their ids shows as a GPU error, a stopped page or a lost count.
		const faults = watchGpuFaults(page);
		const result = await stateCase(page, query, 'crowded');
		expect(result.tier).toBe(tier);
		expect(result.values[0]).toBe(41);
		expect(faults).toEqual([]);
	});

	for (const formats of [33, 40])
		test(`meshes of ${formats} vertex formats draw beside a light on ${tier}`, async ({ page }) => {
			// Each format takes buffers of its own, so a clash of their ids with the light clusters'
			// buffers shows as a GPU error or a stopped page.
			const faults = watchGpuFaults(page);
			const result = await stateCase(page, query, `formats-${formats}`);
			expect(result.values).toEqual([formats]);
			expect(faults).toEqual([]);
		});

	test(`a history pass of 40 runs reads what 40 frames of one run read on ${tier}`, async ({
		page,
	}) => {
		const row = await stateCase(page, query, 'forty-row');
		const passes = await stateCase(page, query, 'forty-passes');
		expect(row.values[0]).toBe(40);
		expect(passes.values[0]).toBe(40);
		expect(row.values[0]).toBe(passes.values[0]);
	});

	test(`a stopped history pass keeps its texture on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'stopped');
		expect(result.values[0]).toBe(3);
	});

	test(`a reset starts a history pass again from zero on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'reset');
		expect(result.values).toEqual([0, 1]);
	});

	test(`a lost device starts a history pass again from zero on ${tier}`, async ({ page }) => {
		// The engine rebuilds the device and every texture; the counter then starts from empty.
		const result = await stateCase(page, query, 'loss', 90_000);
		expect(result.values).toEqual([2, 1]);
	});

	test(`a slow frame delays a read and never blocks it on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'slow', 90_000);
		expect(result.values[0]).toBe(1);
		// The call returns at once; the 150 ms update delays the frame that answers it.
		expect(result.callMs ?? 1000).toBeLessThan(50);
		expect(result.frames).toBeGreaterThanOrEqual(1);
	});

	test(`a cadence skips its frames and changes on the next frame on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'cadence');
		// Four runs in eight frames at a cadence of two, then four more in four frames at one.
		expect(result.values[0]).toBe(4);
		expect(result.values[1]).toBe(8);
	});

	test(`a layered pass copies its map at each layer on ${tier}`, async ({ page }) => {
		// The map's texels name their layer and place, so a map bound at the wrong layer, or a copy
		// of the wrong row or column, shows in the read.
		const result = await stateCase(page, query, 'map');
		// The map's small values come back as they went in, so the upload keeps them.
		expect(result.values[0] as number).toBeCloseTo(0.002, 4);
		expect(result.values[1] as number).toBeCloseTo(0.002, 4);
		// Each texel keeps its row, column and layer, so a map turned on either axis shows.
		const expected = [
			// The same place in each layer, then its neighbour along the row.
			0.002, 0.0001, 1, 0, 0.002, 0.0001, 2, 0, 0.002, 0.0002, 2, 0,
		];
		const texels = result.texels ?? [];
		for (let k = 0; k < expected.length; k++)
			expect(texels[k] as number).toBeCloseTo(expected[k] as number, 4);
	});

	test(`an out-of-range read is refused on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'refuse');
		expect(result.values[0]).toBe(1);
	});

	test(`a stopped pass keeps its image and its alpha on ${tier}`, async ({ page }) => {
		const result = await stateCase(page, query, 'kept');
		// The left half shows the pass's white image, and the right half its zero coverage as light:
		// a pass texture that lost its alpha would show white there.
		expect(result.left?.[0] ?? 0).toBeGreaterThan(120);
		expect(result.right?.[0] ?? 255).toBeLessThan(40);
		expect(result.same).toBe(true);
	});

	test(`a cadence's skipped frame keeps the image a material samples on ${tier}`, async ({
		page,
	}) => {
		// The pass draws in one frame of two; the picture is taken while it drew, then after its turn
		// is pushed far away. The material must keep sampling the pass's texture, and its last image.
		const result = await stateCase(page, query, 'cadence-kept');
		expect(result.left?.[0] ?? 0).toBeGreaterThan(120);
		expect(result.right?.[0] ?? 255).toBeLessThan(40);
		expect(result.same).toBe(true);
	});

	test(`a stopped full-screen pass keeps its image and its alpha on ${tier}`, async ({ page }) => {
		// The M3-V5 fault, on a full-screen pass rather than a compute pass.
		const result = await stateCase(page, query, 'fs-kept');
		expect(result.left?.[0] ?? 0).toBeGreaterThan(120);
		expect(result.right?.[0] ?? 255).toBeLessThan(40);
		expect(result.same).toBe(true);
	});
}

// The layers of a pass and the cascades of the sun's shadow map take ids of the same table. A pass
// takes at most 128 layers on the compute paths; WebGL2 draws at most 32.
// The frame-cost tests time their frames, so they run one after another in one worker, and no
// other test of the group draws while one measures. The file's other tests stay parallel.
test.describe('frame cost', () => {
	test.describe.configure({ mode: 'serial' });
	for (const { tier, query } of TIERS) {
		test(`a 40-step history pass measures on ${tier}`, async ({ page }) => {
			const result = await stateCase(page, query, 'cost', 150_000);
			const on = result.on as CostFigures;
			const off = result.off as CostFigures;
			expect(on.frames).toBeGreaterThan(0);
			expect(off.frames).toBeGreaterThan(0);
			expect(on.interval).toBeGreaterThan(0);
			// The frame stays within the weakest tier's 33.3 ms floor with the pass on. The software
			// renderer draws these pages several times slower, so its interval measures the runner and
			// the budget is checked on a GPU of its own.
			if (!softwareGpu()) {
				expect(on.interval).toBeLessThanOrEqual(33.4);
				if (on.gpu !== null) expect(on.gpu).toBeLessThanOrEqual(33.4);
			}
			// The compute paths hold four rgba16float copies of one state's texels; WebGL2 holds three
			// in the scene color's format.
			const copies = tier === 'webgl2' ? 3 : 4;
			const texel = tier === 'webgl2' && on.format !== 'rgba16float' ? 4 : 8;
			expect(result.passBytes).toBe(256 * 256 * copies * texel);
			const side = (figures: CostFigures) =>
				`${figures.interval.toFixed(2)} ms frame, ${figures.cpu.toFixed(2)} ms CPU, ` +
				`${figures.gpu === null ? 'no GPU timer' : `${figures.gpu.toFixed(2)} ms GPU`}, ` +
				`${figures.frames} frames`;
			console.log(
				`cost ${tier} (${on.format}, ${result.passBytes} bytes): on ${side(on)}; off ${side(off)}`,
			);
		});
	}
});

for (const { tier, query } of TIERS.slice(0, 2)) {
	for (const [layers, maps] of [
		[63, 0],
		[64, 0],
		[65, 0],
		[128, 0],
		[128, 3],
	]) {
		test(`a history pass of ${layers} layers and ${maps} maps keeps its states under a shadowed sun on ${tier}`, async ({
			page,
		}) => {
			const faults = watchGpuFaults(page);
			const result = await stateCase(page, query, `tall-${layers}-${maps}`);
			expect(result.values).toEqual([41, 41]);
			expect(faults).toEqual([]);
		});
	}
}

for (const { tier, query } of TIERS) {
	test(`a pass of three layers reads back each layer as it wrote it on ${tier}`, async ({
		page,
	}) => {
		const result = await stateCase(page, query, 'layers');
		expect(result.values).toEqual([1, 2, 3]);
	});
}
