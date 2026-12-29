// The memory gate on the 438-texture page, with a KTX2 file so the textures' transcoded data
// waits in engine WebAssembly memory until its upload. `mode=all` starts every load in the setup,
// so its figure is the whole scene's peak. `mode=first-frame` starts the later group's loads after
// the setup, and the gate holds them until the first view's full chains are up and their copies are
// freed. The page reports the engine's wasm size after residency; the wasm memory keeps the size
// that it grew to, so that is the peak.
//
// `?load-frames=off` stops the upload-only frames that the engine otherwise publishes during a
// setup. The whole-scene control then holds every map until the first drawn frame, as its peak
// assumes. With those frames on, the setup drains its texels in steps and the control's peak falls
// below the gated run's, so the comparison would no longer measure the gate.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

interface MemoryResult {
	error?: string;
	times: { firstFrame: number; firstView: number; detail: number; detailFull: number; all: number };
	/** The engine's WebAssembly memory after residency, in bytes. */
	wasmBytes: number | null;
	atEnd: { firstView: number; detail: number; magenta: number; empty: number };
}

const GROUP_TOTAL = 438;
const GROUP_FIRST_VIEW = 60;
const GROUP_DETAIL = GROUP_TOTAL - GROUP_FIRST_VIEW;
/** The smaller scene that the software GPU draws in the slow progressive-upload checks. */
const PROGRESSIVE_TOTAL = SOFTWARE_GPU ? 48 : GROUP_TOTAL;
const PROGRESSIVE_FIRST = SOFTWARE_GPU ? 12 : GROUP_FIRST_VIEW;
/** How long one page may take. */
const PAGE_WAIT_MS = 60_000;
/** The pages that the progressive upload test opens: gated, progressive and whole scene. */
const PROGRESSIVE_PAGES = 3;

/**
 * The share of the whole-scene peak, in percent, that the gate has to save in the progressive
 * run.
 */
const GATE_SAVING_PERCENT = 5;
/** The per-frame upload budget of the runs that only need the setup's whole-scene peak. */
const UPLOAD_BYTES = 8388608;
/** The smallest per-frame upload budget that the quality setting takes. */
const SLOW_UPLOAD_BYTES = 65536;

/** A size in MiB, to one decimal place, for the log's figures. */
const mib = (bytes: number | null): number => Math.round(((bytes ?? 0) / (1024 * 1024)) * 10) / 10;

/** Runs the KTX2 page at `query`, and gives what it reported. */
async function run(
	page: import('@playwright/test').Page,
	query: string,
	total = GROUP_TOTAL,
	first = GROUP_FIRST_VIEW,
): Promise<MemoryResult> {
	await page.goto(`texture-groups.html?${query}&total=${total}&first=${first}`);
	return pageResult<MemoryResult>(page, PAGE_WAIT_MS);
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the gate lowers the engine-memory peak of the later group, on ${gpu}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_WAIT_MS);
		const base = `gpu=${gpu}&ktx2=1&memory=1&wave=0&load-frames=off`;
		// The whole-scene peak: every load starts in the setup and waits together.
		const whole = await run(page, `${base}&upload=${UPLOAD_BYTES}&mode=all&copies=off`);
		expect(whole.error).toBeUndefined();
		expect(whole.wasmBytes).not.toBeNull();
		// The later group's loads start after the setup, and the gate holds them until the first
		// view's full chains are up.
		const gated = await run(page, `${base}&upload=${UPLOAD_BYTES}&mode=first-frame&copies=off`);
		expect(gated.error).toBeUndefined();
		expect(gated.wasmBytes).not.toBeNull();
		console.log(
			`engine memory on ${gpu}, recovery copies off: whole scene ${mib(whole.wasmBytes)} MiB, gated ${mib(gated.wasmBytes)} MiB`,
		);
		// The later group is much larger than the first view, so the gate keeps the first view's
		// data out of the later peak.
		expect(gated.wasmBytes as number).toBeLessThan(whole.wasmBytes as number);
		// The gate does not move the first frame: both draw once the first view is up.
		expect(gated.times.firstFrame).toBeLessThan(whole.times.firstFrame + 500);
		expect(gated.atEnd).toMatchObject({
			firstView: GROUP_FIRST_VIEW,
			detail: GROUP_DETAIL,
			magenta: 0,
			empty: 0,
		});
	});

	test(`the gate holds the progressive uploads until the first view is up, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PROGRESSIVE_PAGES * PAGE_WAIT_MS);
		const base = `gpu=${gpu}&ktx2=1&memory=1&wave=0&load-frames=off`;
		const gated = await run(
			page,
			`${base}&upload=${UPLOAD_BYTES}&mode=first-frame&copies=off`,
			PROGRESSIVE_TOTAL,
			PROGRESSIVE_FIRST,
		);
		expect(gated.error).toBeUndefined();
		// With a progressive first view, the held copy stays until the full chain swaps in. The
		// gate waits for that full chain, so the later group's data follows the freed copy. The slow
		// upload budget keeps the first view's full chains in engine memory long enough that a gate
		// which let the later group in early would hold both groups' data at once.
		const progressive = await run(
			page,
			`${base}&upload=${SLOW_UPLOAD_BYTES}&mode=first-frame&copies=off&progressive=1`,
			PROGRESSIVE_TOTAL,
			PROGRESSIVE_FIRST,
		);
		expect(progressive.error).toBeUndefined();
		// The ungated progressive run starts every load in the setup, so its first view's copies and
		// the later group's data wait together. A gate that let the later group in while the earlier
		// group still uploaded would peak near this whole-scene figure, not a twentieth below it.
		const progressiveWhole = await run(
			page,
			`${base}&upload=${UPLOAD_BYTES}&mode=all&copies=off&progressive=1`,
			PROGRESSIVE_TOTAL,
			PROGRESSIVE_FIRST,
		);
		expect(progressiveWhole.error).toBeUndefined();
		console.log(
			`engine memory on ${gpu}, progressive on, recovery copies off: whole scene ${mib(progressiveWhole.wasmBytes)} MiB, gated ${mib(progressive.wasmBytes)} MiB`,
		);
		expect((progressive.wasmBytes as number) * 100).toBeLessThan(
			(progressiveWhole.wasmBytes as number) * (100 - GATE_SAVING_PERCENT),
		);
		expect(progressive.atEnd).toMatchObject({ magenta: 0, empty: 0 });
	});

	// With recovery copies kept, a group's data stays after its upload, so the gate cannot
	// lower the peak. The page reports the figure; the later group still completes.
	if (gpu === 'webgpu')
		test(`recovery copies keep the later group's data, on ${gpu}`, async ({ page }) => {
			test.setTimeout(2 * PAGE_WAIT_MS);
			const base = `gpu=${gpu}&ktx2=1&memory=1&wave=0&load-frames=off`;
			const gated = await run(page, `${base}&upload=${UPLOAD_BYTES}&mode=first-frame&copies=off`);
			expect(gated.error).toBeUndefined();
			const kept = await run(page, `${base}&upload=${UPLOAD_BYTES}&mode=first-frame&copies=on`);
			expect(kept.error).toBeUndefined();
			console.log(
				`engine memory on ${gpu}, recovery copies on: gated ${mib(kept.wasmBytes)} MiB, against ${mib(gated.wasmBytes)} MiB with copies off`,
			);
			expect(kept.wasmBytes as number).toBeGreaterThan(gated.wasmBytes as number);
			expect(kept.atEnd).toMatchObject({ magenta: 0, empty: 0 });
		});
}
