// Runs the destroy memory sketch and reads, at each of its checkpoints while the sketch waits, the
// engine's WebAssembly memory and the texture bytes that the thread that draws holds. Reports what
// each checkpoint found, and the failures that the engine heard.
//
// The preset is fixed, as the engine's other measurement pages fix it. An engine that chooses its
// own preset starts on a heavier one and runs the preset check, which lowers it a moment after the
// setup. Its memory climbs into the heavier preset's room, and the heap never gives a page back, so
// the engine settles at the larger of the two presets' sizes. How long that settling takes follows
// how fast the machine draws, so on a slow machine it can still be going when the first checkpoint
// comes, and the memory then reads larger at the last one. This page measures what loading and
// destroying models costs, so it takes the engine that does not reconfigure itself partway through.
// For the same reason the sketch keeps the whole render scale with the governor off.
//
// On WebGPU the thread that draws frees a texture, and takes its bytes off its count, only once the
// GPU has finished the frames that named it. A slow software GPU can still be on those frames when
// the measurement ends, so the count then holds the round's textures twice. So while the count
// stands above the last checkpoint's, the page measures again, until the frees land or a time
// limit passes. It waits only from the end of the test's warm-up, which `?warm=` gives, since the
// figures may still grow before it. The warm-up's last checkpoint is the figure that the test
// compares the later ones with, so there the page always measures until the figure has held still
// for a while: a reference that held a round's textures twice would hide a small leak under them. A leak never frees, so after a few waits that run out the page
// stops waiting, and the test fails on the figures it has.
import { createEngine } from '@null3d/engine';
import { progress, run } from './lib/result';

/** How long a checkpoint waits for the thread that draws to free what the round destroyed. */
const FREE_WAIT_MS = 2000;

/** The waits that may run out before the page stops waiting. */
const MISSED_WAITS = 3;

/** How long the figure must hold at the warm-up's last checkpoint, and the most that wait takes. */
const SETTLE_MS = 1000;
const SETTLE_LIMIT_MS = 3000;

interface Checkpoint {
	round: number;
	meshBytes: number;
	textureBytes: number;
	wasmBytes?: number | null;
	gpuTextureBytes?: number | null;
}

run('destroy-memory', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/destroy-memory-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		preset: 'low',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(`${error.code}: ${error.message}`));
	const checkpoints: Checkpoint[] = [];
	/** Each checkpoint that waited for frees: its round, the wait in ms and whether they landed. */
	const waits: { round: number; ms: number; freed: boolean }[] = [];
	let missed = 0;
	const warmRounds = Number(new URLSearchParams(location.search).get('warm') ?? 0);
	const done = await new Promise<{ hits?: number; error?: string }>((resolve) =>
		engine.onSketchMessage(async (name, data) => {
			if (name === 'done') resolve(data as { hits?: number; error?: string });
			if (name !== 'checkpoint') return;
			const checkpoint = data as Checkpoint;
			progress(`checkpoint after round ${checkpoint.round}`);
			let stats = await engine.measure(0.1);
			const last = checkpoints.at(-1)?.gpuTextureBytes;
			const above = () => {
				const bytes = stats.textures?.gpuBytes ?? null;
				return last != null && (bytes === null || bytes > last);
			};
			if (checkpoint.round === warmRounds) {
				const start = performance.now();
				let held = start;
				let bytes = stats.textures?.gpuBytes ?? null;
				while (
					performance.now() - held < SETTLE_MS &&
					performance.now() - start < SETTLE_LIMIT_MS
				) {
					stats = await engine.measure(0.1);
					const now = stats.textures?.gpuBytes ?? null;
					if (now !== bytes || now === null) held = performance.now();
					bytes = now;
				}
				const settled = performance.now() - held >= SETTLE_MS;
				waits.push({
					round: checkpoint.round,
					ms: Math.round(performance.now() - start),
					freed: settled,
				});
			} else if (checkpoint.round > warmRounds && above() && missed < MISSED_WAITS) {
				const start = performance.now();
				while (above() && performance.now() - start < FREE_WAIT_MS)
					stats = await engine.measure(0.1);
				const freed = !above();
				if (!freed) missed++;
				waits.push({ round: checkpoint.round, ms: Math.round(performance.now() - start), freed });
			}
			checkpoints.push({
				...checkpoint,
				wasmBytes: stats.memory.wasmBytes,
				gpuTextureBytes: stats.textures?.gpuBytes ?? null,
			});
			engine.postToSketch('go');
		}),
	);
	const mode = engine.mode;
	await engine.destroy();
	return { mode, done, checkpoints, waits, failures };
});
