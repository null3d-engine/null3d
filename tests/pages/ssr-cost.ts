// What screen-space reflections' trace costs the GPU per frame at each of its scales, beside
// ambient occlusion and bounce light that hold the screen texture's grid at half the render size:
// the reflections' floor scene (sketches/ssr-sketch.ts with ?ssr&ao) at 1280 x 720 on the preset
// that the page asks for, timed with the reflections at half and at a quarter, in turns over
// several rounds. Each state reports the frame's GPU time and each pass's, as medians per frame.
import { createEngine, type FrameMetrics } from '@null3d/engine';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
const ROUNDS = Number(params.get('rounds') ?? 6);
const SECONDS = Number(params.get('seconds') ?? 3);
/** The frames after a change of scale, before the state's time is taken. */
const SETTLE_MS = 1500;

const SCALES = [0.5, 0.25] as const;

interface Taken {
	gpu: number[];
	passes: Map<string, number[]>;
}

const median = (values: readonly number[]) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

run('ssr-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/ssr-sketch.ts', import.meta.url);
	sketch.searchParams.set('ssr', '');
	sketch.searchParams.set('ao', '');
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	await engine.firstFrame;
	await engine.presetChecked;
	const taken = new Map<number, Taken>(
		SCALES.map((scale) => [scale, { gpu: [], passes: new Map() }]),
	);
	for (let round = 0; round < ROUNDS; round++) {
		// Alternate rounds take the scales in the opposite order, so a drifting clock favors neither.
		const order = round % 2 === 0 ? SCALES : [...SCALES].reverse();
		for (const scale of order) {
			engine.postToSketch('ssrScale', scale);
			await wait(SETTLE_MS);
			const stats: FrameMetrics = await engine.measure(SECONDS);
			const into = taken.get(scale) as Taken;
			if (stats.gpuMs) into.gpu.push(stats.gpuMs.median);
			for (const pass of stats.gpuPassMs ?? []) {
				const values = into.passes.get(pass.name) ?? [];
				values.push(pass.ms.median);
				into.passes.set(pass.name, values);
			}
			progress(`round ${round + 1}: ${scale} ${stats.gpuMs?.median.toFixed(3) ?? 'untimed'} ms`);
		}
	}
	const result = {
		tier: engine.capabilities.tier,
		preset: engine.mode.preset,
		scales: Object.fromEntries(
			SCALES.map((scale) => {
				const into = taken.get(scale) as Taken;
				return [
					String(scale),
					{
						gpuMs: median(into.gpu),
						rounds: into.gpu,
						passes: Object.fromEntries(
							[...into.passes].map(([name, values]) => [name, median(values)]),
						),
					},
				];
			}),
		),
	};
	await engine.destroy();
	return result;
});
