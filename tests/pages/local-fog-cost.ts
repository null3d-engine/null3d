// Measures what local fog volumes cost on this device: the scene of
// tests/pages/sketches/local-fog-cost-sketch.ts timed with the volumes off and on. ?slices= picks
// the fog slice count, ?count= how many boxes, ?noise= their noise amount and ?cover= their size.
// It runs only in a quiet window on a computer with a GPU of its own:
// NULL3D_LOCAL_FOG_COST=1 bun run test:browser -- local-fog-cost.spec.ts.
import { createEngine } from '@null3d/engine';
import { featureCost } from './lib/feature-cost';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

run('local-fog-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/local-fog-cost-sketch.ts', import.meta.url);
	sketch.search = location.search;
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const settled = () =>
		new Promise<void>((resolve) => {
			let stop: () => void = () => {};
			stop = engine.onSketchMessage((name) => {
				if (name !== 'settled') return;
				stop();
				resolve();
			});
		});
	const { off, on } = await featureCost(
		engine,
		async (drawn) => {
			if (!drawn) {
				engine.postToSketch('off', null);
				return;
			}
			const built = settled();
			engine.postToSketch('on', null);
			await built;
		},
		undefined,
		{ rounds: Number(params.get('rounds') ?? '3'), seconds: Number(params.get('seconds') ?? '2') },
	);
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		hdr: engine.capabilities.hdr,
		off,
		on,
		failures,
		window: [innerWidth, innerHeight],
		devicePixelRatio,
	};
});
