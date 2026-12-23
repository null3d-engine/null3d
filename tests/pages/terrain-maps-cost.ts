// Measures what the terrain add-on's full material maps cost in a frame: the ground of
// tests/pages/sketches/terrain-maps-cost-sketch.ts, drawn with a color map for each layer and with
// full maps, in turns over the same seconds. After a warm-up it reports the medians of each side's
// GPU time per frame, where the device has a GPU timer, and of its frame interval and CPU time. Open
// it with ?gpu= for each path, ?preset= for each preset, and ?with=maps to leave out the patches, the
// wet ground and the far tile.
import { createEngine } from '@null3d/engine';
import { featureCost } from './lib/feature-cost';
import { run } from './lib/result';

run('terrain-maps-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/terrain-maps-cost-sketch.ts', import.meta.url);
	sketch.searchParams.set('with', new URLSearchParams(location.search).get('with') ?? 'full');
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
	// The sides swap turns every round, so a drift of the clocks favours neither.
	const { off, on } = await featureCost(
		engine,
		async (maps) => {
			const built = settled();
			engine.postToSketch(maps ? 'maps' : 'plain', null);
			await built;
		},
		undefined,
		{ alternate: true, rounds: 4 },
	);
	await engine.destroy();
	return {
		preset: engine.mode.preset,
		tier: engine.capabilities.tier,
		window: [innerWidth, innerHeight],
		devicePixelRatio,
		off,
		on,
		failures,
	};
});
