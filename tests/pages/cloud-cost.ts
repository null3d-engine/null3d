// What the sky's volumetric clouds cost the GPU per frame, at 1280 x 720 on the preset that the
// page asks for (?preset=high): the clouds' grain scene (sketches/cloud-grain-sketch.ts) timed in
// four states, in turns over several rounds. `clear` draws the sky without clouds, `still` holds
// the camera still after its clouds have settled, `turning` sweeps the camera's heading, which
// keeps the march running in every frame, and `drifting` holds the camera still while the clouds
// drift at the default cloud speed. Each state reports the frame's GPU time and each pass's,
// as medians per frame, so the clouds' cost is a state's time less the clear sky's. `?cover=` passes
// through to the sketch, which then stands a wall over that share of the view, `?layered`, which
// draws the physical sky's layered clouds, and `?sea`, which draws them below a camera three
// kilometres up.
import { createEngine, type FrameMetrics } from '@null3d/engine';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
const ROUNDS = Number(params.get('rounds') ?? 5);
const SECONDS = Number(params.get('seconds') ?? 3);
/** The frames that let the clouds settle, past the frames that a still view's history averages. */
const SETTLE_MS = 3000;

type State = 'clear' | 'still' | 'turning' | 'drifting';
const STATES: readonly State[] = ['clear', 'still', 'turning', 'drifting'];

interface Taken {
	gpu: number[];
	passes: Map<string, number[]>;
}

const median = (values: readonly number[]) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

run('cloud-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/cloud-grain-sketch.ts', import.meta.url);
	const cover = params.get('cover');
	if (cover) sketch.searchParams.set('cover', cover);
	for (const name of ['layered', 'sea']) if (params.has(name)) sketch.searchParams.set(name, '');
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	await engine.firstFrame;
	await engine.presetChecked;
	const taken = new Map<State, Taken>(
		STATES.map((state) => [state, { gpu: [], passes: new Map() }]),
	);
	for (let round = 0; round < ROUNDS; round++) {
		// Alternate rounds take the states in the opposite order, so a drifting clock favors none.
		const order = round % 2 === 0 ? STATES : [...STATES].reverse();
		for (const state of order) {
			engine.postToSketch('clouds', state !== 'clear');
			engine.postToSketch('turn', state === 'turning');
			engine.postToSketch('drift', state === 'drifting');
			await wait(SETTLE_MS);
			const stats: FrameMetrics = await engine.measure(SECONDS);
			const into = taken.get(state) as Taken;
			if (stats.gpuMs) into.gpu.push(stats.gpuMs.median);
			for (const pass of stats.gpuPassMs ?? []) {
				const values = into.passes.get(pass.name) ?? [];
				values.push(pass.ms.median);
				into.passes.set(pass.name, values);
			}
			progress(`round ${round + 1}: ${state} ${stats.gpuMs?.median.toFixed(3) ?? 'untimed'} ms`);
		}
	}
	const result = {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		preset: engine.mode.preset,
		states: Object.fromEntries(
			STATES.map((state) => {
				const into = taken.get(state) as Taken;
				return [
					state,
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
