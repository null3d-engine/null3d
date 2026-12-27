// Draws one negative-scale pair of tests/pages/sketches/negative-scale-sketch.ts on the GPU path
// that ?gpu= asks for and ?case= names, and returns the frame's pixels.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

const params = new URLSearchParams(location.search);
const testCase = params.get('case') ?? 'sheet';

run('negative-scale', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/negative-scale-sketch.ts', import.meta.url);
	sketch.searchParams.set('case', testCase);
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
	});
	await engine.firstFrame;
	await engine.presetChecked;
	for (let k = 0; k < 4; k++) await new Promise((resolve) => requestAnimationFrame(resolve));
	const { width, height, pixels } = await engine.captureFrame();
	const picture = document.createElement('canvas');
	picture.width = width;
	picture.height = height;
	picture
		.getContext('2d')
		?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
	const png = picture.toDataURL('image/png');
	const tier = engine.capabilities.tier;
	await engine.destroy();
	return { tier, case: testCase, width, height, pixels: toBase64(pixels), png };
});
