// The cover check of alpha to coverage: draws a far cut-out square on the High preset, with MSAA,
// and publishes how much of the white sky it hides, summed over the pixels in two ways. `linear` is
// each pixel's share of the sky's light that the square takes, in linear light, where the HDR
// paths resolve MSAA's samples. `display` is the same share of the stored display value, where
// compatibility mode's 8-bit path resolves them after the tone mapping. A pixel that the square
// covers in part reads as its coverage in the space where its samples resolved. ?a2c=centered draws
// the square with the fade centered on the cutoff, ?a2c=three with three.js's fade from the cutoff
// up, and ?a2c=off cut at the cutoff with no fade, the cover that the centered fade must keep on
// average.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const asked = new URLSearchParams(location.search).get('a2c');
const a2c = asked === 'off' || asked === 'centered' || asked === 'three' ? asked : 'centered';

/** A stored sRGB byte in linear light, from 0 to 1. */
function linear(value: number): number {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

run('cutout-cover', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: `/tests/pages/sketches/cutout-cover-sketch.ts?a2c=${a2c}`,
		preset: 'high',
		antialias: 'msaa',
		stats: false,
		maxPixelRatio: 1,
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const { width, height, pixels } = await engine.captureFrame();
	const tier = engine.capabilities.tier;
	await engine.destroy();
	const mass = { linear: 0, display: 0 };
	for (let i = 0; i < width * height; i++) {
		const [r, g, b] = [
			pixels[i * 4] as number,
			pixels[i * 4 + 1] as number,
			pixels[i * 4 + 2] as number,
		];
		mass.linear += 1 - (0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b));
		mass.display += 1 - (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
	}
	return { tier, a2c, mass, pixels: width * height };
});
