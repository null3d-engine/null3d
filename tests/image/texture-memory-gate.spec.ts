// The memory gate on the 438-texture page, with a KTX2 file so the textures' transcoded data
// waits in engine WebAssembly memory until its upload. `mode=all` starts every load in the setup,
// so its figure is the whole scene's peak. `mode=first-frame` starts the later group's loads after
// the setup, and the gate holds them until the first view's full chains are up and their copies are
// freed. The page reports the engine's wasm size after residency; the wasm memory keeps the size
// that it grew to, so that is the peak.
import { expect, test } from '@playwright/test';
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

/** A size in MiB, to one decimal place, for the log's figures. */
const mib = (bytes: number | null): number => Math.round(((bytes ?? 0) / (1024 * 1024)) * 10) / 10;

/** Runs the KTX2 page at `query`, and gives what it reported. */
async function run(page: import('@playwright/test').Page, query: string): Promise<MemoryResult> {
	await page.goto(`texture-groups.html?${query}`);
	return pageResult<MemoryResult>(page, 240_000);
}

for (const gpu of ['webgpu', 'webgl2'] as const) {
	test(`the gate lowers the engine-memory peak of the later group, on ${gpu}`, async ({ page }) => {
		test.setTimeout(300_000);
		const base = `gpu=${gpu}&ktx2=1&memory=1&wave=0&upload=8388608`;
		// The whole-scene peak: every load starts in the setup and waits together.
		const whole = await run(page, `${base}&mode=all&copies=off`);
		expect(whole.error).toBeUndefined();
		expect(whole.wasmBytes).not.toBeNull();
		// The later group's loads start after the setup, and the gate holds them until the first
		// view's full chains are up.
		const gated = await run(page, `${base}&mode=first-frame&copies=off`);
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
		// With a progressive first view, the held copy stays until the full chain swaps in. The
		// gate waits for that full chain, so the later group's data follows the freed copy.
		const progressive = await run(page, `${base}&mode=first-frame&copies=off&progressive=1`);
		expect(progressive.error).toBeUndefined();
		// The ungated progressive run starts every load in the setup, so its first view's copies and
		// the later group's data wait together. A gate that read the first-map mask would let the
		// later group in while the copies are held, and the gated run would not be lower.
		const progressiveWhole = await run(page, `${base}&mode=all&copies=off&progressive=1`);
		expect(progressiveWhole.error).toBeUndefined();
		console.log(
			`engine memory on ${gpu}, progressive on, recovery copies off: whole scene ${mib(progressiveWhole.wasmBytes)} MiB, gated ${mib(progressive.wasmBytes)} MiB`,
		);
		expect(progressive.wasmBytes as number).toBeLessThan(progressiveWhole.wasmBytes as number);
		expect(progressive.atEnd).toMatchObject({ magenta: 0, empty: 0 });
		// With recovery copies kept, a group's data stays after its upload, so the gate cannot
		// lower the peak. The page reports the figure; the later group still completes.
		if (gpu === 'webgpu') {
			const kept = await run(page, `${base}&mode=first-frame&copies=on`);
			expect(kept.error).toBeUndefined();
			console.log(
				`engine memory on ${gpu}, recovery copies on: gated ${mib(kept.wasmBytes)} MiB, against ${mib(gated.wasmBytes)} MiB with copies off`,
			);
			expect(kept.wasmBytes as number).toBeGreaterThan(gated.wasmBytes as number);
			expect(kept.atEnd).toMatchObject({ magenta: 0, empty: 0 });
		}
	});
}
