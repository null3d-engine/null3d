// Measures what tinted shadows cost on this device: the grid of casters of
// tests/pages/sketches/colored-shadow-cost-sketch.ts, played with the panes without a tint and with
// red tint in turns. Both sides draw the same geometry and shadow depth maps, so the difference is
// the tint pass, its transient depth target and the receivers' tint samples. The page grades the
// sun's shadows with the preset that `?preset=` names, and reports the medians of each side's GPU
// time per frame, where the device has a GPU timer, and of its frame interval and CPU time.
import { createEngine } from '@null3d/engine';
import { featureCost } from './lib/feature-cost';
import { run } from './lib/result';

run('colored-shadow-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/colored-shadow-cost-sketch.ts', import.meta.url);
	const engine = await createEngine({ canvas, sketch });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const settled = () =>
		new Promise<void>((resolve) => {
			const off = engine.onSketchMessage((name) => {
				if (name !== 'settled') return;
				off();
				resolve();
			});
		});
	const { off, on } = await featureCost(
		engine,
		async (tinted) => {
			const built = settled();
			engine.postToSketch(tinted ? 'tint' : 'tint-off', null);
			await built;
		},
		undefined,
		{ alternate: true, rounds: 4, seconds: 3 },
	);
	await engine.destroy();
	return { tier: engine.capabilities.tier, off, on, failures };
});
