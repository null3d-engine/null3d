// The card check: draws one showcase plant either as its mesh or as its far card, at one pose under
// one sun, crops the crown and publishes its mean color, its value and its shading spread. A card
// that strays from its mesh reads as another tree, so the picture test compares the two.
// ?mode=mesh or card, ?kind=, ?dist=, ?scale=, ?preset=, ?ratio=, the most device pixels to a CSS
// pixel, 1 when the query gives none, and the sketch's ?tilt=, ?shadows= and
// ?thinning=. ?sweep=<near>:<far>:<step> draws the plant at each distance of the range in one load,
// and publishes each frame's crown mass and value, for the check that leaf thinning adds no step.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'card' ? 'card' : 'mesh';
const kind = params.get('kind') ?? 'stone-pine';
const dist = params.get('dist') ?? '150';
const scale = params.get('scale') ?? '1';
/** A roughness for the card's light, as a query, so a species' own roughness can be tried. */
const roughness = params.get('roughness');
const WHITE = 0.0;
/** The luminance steps by which the final pass's dither moves a pixel of plain sky. */
const SKY_DITHER = 2;
/** The sketch's own queries, passed on as the page got them. */
const forwarded = ['tilt', 'shadows', 'thinning']
	.filter((name) => params.has(name))
	.map((name) => `&${name}=${params.get(name)}`)
	.join('');
const preset = (params.get('preset') ?? 'medium') as 'low' | 'medium' | 'high' | 'ultra';
/** The distances of a sweep, from its near end to its far end in steps, or none for one frame. */
const sweep = (() => {
	const [near, far, step] = (params.get('sweep') ?? '').split(':').map(Number);
	if (!(near && far && step && step > 0)) return [];
	const out: number[] = [];
	for (let d = near; d <= far + 1e-6; d += step) out.push(Math.round(d * 100) / 100);
	return out;
})();

/**
 * The crown's mass against the sky, which the frame's corner shows: each pixel's darkness against
 * the sky, summed in units of a fully dark pixel, past the dither's step of the sky's own pixels.
 * Mass times distance squared stays level for a plant that does not change as it moves away. Also
 * the pixels that differ from the sky, and their mean value.
 */
function mass(pixels: Uint8ClampedArray, width: number, height: number) {
	const lum = (at: number) =>
		0.2126 * (pixels[at] as number) +
		0.7152 * (pixels[at + 1] as number) +
		0.0722 * (pixels[at + 2] as number);
	const sky = lum(0);
	let dark = 0;
	let covered = 0;
	let value = 0;
	for (let at = 0; at < width * height * 4; at += 4) {
		const l = lum(at);
		if (sky - l > SKY_DITHER) dark += (sky - l) / 255;
		if (Math.abs(l - sky) <= 8) continue;
		covered++;
		value += l;
	}
	return {
		mass: Math.round(dark * 10) / 10,
		covered,
		value: Math.round((value / Math.max(1, covered)) * 10) / 10,
	};
}

/** The crown's color, value and shading spread over a crop of the frame, for its green pixels. */
function crown(pixels: Uint8ClampedArray, width: number, height: number) {
	const half = Math.min(width, height) / 2;
	const [x0, y0, x1, y1] = [half - 150, half - 150, half + 150, half + 150];
	let r = 0;
	let g = 0;
	let b = 0;
	let n = 0;
	let [xMin, yMin, xMax, yMax] = [Infinity, Infinity, -Infinity, -Infinity];
	const lums: number[] = [];
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++) {
			const at = (y * width + x) * 4;
			const [R, G, B] = [pixels[at] as number, pixels[at + 1] as number, pixels[at + 2] as number];
			// A crown's green pixel, and not the pale sky behind it.
			if (!(G > R + 6 && G > B + 6 && G > 20)) continue;
			r += R;
			g += G;
			b += B;
			n++;
			if (x < xMin) xMin = x;
			if (x > xMax) xMax = x;
			if (y < yMin) yMin = y;
			if (y > yMax) yMax = y;
			lums.push(0.2126 * R + 0.7152 * G + 0.0722 * B);
		}
	if (n === 0) return undefined;
	const mean = lums.reduce((s, v) => s + v, 0) / n;
	const spread = Math.sqrt(lums.reduce((s, v) => s + (v - mean) ** 2, 0) / n);
	return {
		pixels: n,
		box: [xMax - xMin + 1, yMax - yMin + 1],
		color: [r / n, g / n, b / n].map((v) => Math.round(v * 10) / 10),
		value: Math.round(mean * 10) / 10,
		spread: Math.round(spread * 10) / 10,
	};
}

run('card-pair', async (): Promise<Record<string, unknown>> => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	canvas.style.width = '1080px';
	canvas.style.height = '1080px';
	const engine = await createEngine({
		canvas,
		sketch: `/tests/pages/sketches/card-pair-sketch.ts?kind=${kind}&mode=${mode}&dist=${sweep[0] ?? dist}&scale=${scale}${roughness ? `&roughness=${roughness}` : ''}${forwarded}`,
		preset,
		// The limits of the crown's value, spread and mass were measured with MSAA. FXAA draws thin
		// leaves thinner than a card shows them.
		antialias: 'msaa',
		stats: false,
		maxPixelRatio: Number(params.get('ratio') ?? 1),
	});
	await engine.firstFrame;
	await engine.presetChecked;
	await new Promise((resolve) => setTimeout(resolve, 2500));
	if (sweep.length > 0) {
		// The sketch answers each distance once the view there has settled.
		let settled: ((triangles: number) => void) | undefined;
		engine.onSketchMessage((name, data) => {
			if (name === 'moved') settled?.((data as { triangles: number }).triangles);
		});
		const rows: Record<string, number>[] = [];
		for (const distance of sweep) {
			const moved = new Promise<number>((resolve) => {
				settled = resolve;
			});
			engine.postToSketch('dist', distance);
			const triangles = await moved;
			const frame = await engine.captureFrame();
			const pixels = frame.pixels as unknown as Uint8ClampedArray;
			rows.push({
				dist: distance,
				triangles,
				width: frame.width,
				...mass(pixels, frame.width, frame.height),
			});
		}
		await engine.destroy();
		return { mode, kind, scale, preset, rows };
	}
	const frame = await engine.captureFrame();
	const metrics = crown(frame.pixels as unknown as Uint8ClampedArray, frame.width, frame.height);
	await engine.destroy();
	if (!metrics) throw new Error(`${mode} drew no crown`);
	return { mode, kind, dist, scale, ...metrics, white: WHITE };
});
