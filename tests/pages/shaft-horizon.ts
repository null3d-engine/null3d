// Reads back the held frame of a sea and its sky with the volumetric fog
// (sketches/shaft-horizon-sketch.ts), whose switches this page's address gives.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

/** The switches that the page passes on to the sketch. */
const SWITCHES = ['light', 'strength', 'exposure', 'background', 'look'];

run('shaft-horizon', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/shaft-horizon-sketch.ts', import.meta.url);
	const asked = new URLSearchParams(location.search);
	for (const name of SWITCHES) {
		const value = asked.get(name);
		if (value !== null) sketch.searchParams.set(name, value);
	}
	// The rows that the test reads beside the horizon allow for a multisampled depth.
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1, antialias: 'msaa' });
	const frame = await engine.captureFrame();
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		hdr: engine.capabilities.hdr,
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
	};
});
