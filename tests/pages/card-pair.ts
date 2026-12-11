// The card check: draws one showcase plant either as its mesh or as its far card, at one pose under
// one sun, crops the crown and publishes its mean color, its value and its shading spread. A card
// that strays from its mesh reads as another tree, so the picture test compares the two.
// ?mode=mesh or card, ?kind=, ?dist=, ?scale=, and the sketch's ?tilt=, ?turn=, ?shadows=,
// ?lights= and ?views=. ?side= sets the square frame's side in pixels, ?preset= its quality preset, and
// ?pixels=on adds the plant's pixels to the result, cut to its outline, for a picture of the levels.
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
/** The sketch's own queries, passed through as the page got them. */
const forwarded = ['tilt', 'turn', 'shadows', 'lights', 'views', 'x', 'boost', 'leafmap', 'mesha2c', 'orbit', 'dolly', 'ambient', 'sun', 'orm', 'nmap', 'lod', 'tone', 'shadowdist', 'cut', 'taa', 'climb']
	.filter((name) => params.has(name))
	.map((name) => `&${name}=${params.get(name)}`)
	.join('');
const side = Number(params.get('side')) || 1080;
const preset = (params.get('preset') ?? 'medium') as 'low' | 'medium' | 'high' | 'ultra';

/**
 * The frame cut to the plant: the rows and columns whose pixels differ from the corner's
 * background, with a margin, as base64 of their RGBA bytes.
 */
function outline(pixels: Uint8ClampedArray, width: number, height: number) {
	const [R, G, B] = [pixels[0] as number, pixels[1] as number, pixels[2] as number];
	let [x0, y0, x1, y1] = [width, height, -1, -1];
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const at = (y * width + x) * 4;
			const off =
				Math.abs((pixels[at] as number) - R) +
				Math.abs((pixels[at + 1] as number) - G) +
				Math.abs((pixels[at + 2] as number) - B);
			if (off < 12) continue;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
		}
	if (x1 < 0) return undefined;
	const margin = 4;
	[x0, y0] = [Math.max(0, x0 - margin), Math.max(0, y0 - margin)];
	[x1, y1] = [Math.min(width - 1, x1 + margin), Math.min(height - 1, y1 + margin)];
	const [w, h] = [x1 - x0 + 1, y1 - y0 + 1];
	const cut = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++)
		cut.set(
			pixels.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x1 + 1) * 4),
			y * w * 4,
		);
	let text = '';
	for (let i = 0; i < cut.length; i += 0x8000)
		text += String.fromCharCode(...cut.subarray(i, i + 0x8000));
	return { width: w, height: h, at: [x0, y0], rgba: btoa(text) };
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

// EXPERIMENT: ?frames= captures that many frames in a row while the sketch moves the camera by its
// ?orbit= and ?dolly=, and reports how much the plant's pixels change from frame to frame.
const frames = Number(params.get('frames')) || 0;
const heard: number[] = [];

/**
 * Captures `count` frames in a row after the sketch starts to move, and measures the plant's change
 * between frames: the mean step of each pixel's luminance, over the pixels that differ from the sky
 * in any frame, from one frame to the next and in the second difference, which smooth motion leaves
 * small and a flicker does not. Also the plant's mass in each frame.
 */
async function moving(engine: Awaited<ReturnType<typeof createEngine>>, heard: number[], count: number) {
	engine.postToSketch('go', null);
	const deadline = performance.now() + 30_000;
	while (heard.length < 3) {
		if (performance.now() > deadline) throw new Error('the sketch never moved');
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	const lumas: Float32Array[] = [];
	const steps: number[] = [];
	let [width, height] = [0, 0];
	let sky = 0;
	for (let k = 0; k < count; k++) {
		const before = heard.at(-1) ?? 0;
		const { width: w, height: h, pixels } = await engine.captureFrame();
		steps.push((heard.at(-1) ?? 0) - before);
		[width, height] = [w, h];
		const luma = new Float32Array(w * h);
		for (let i = 0; i < w * h; i++)
			luma[i] =
				0.2126 * (pixels[i * 4] as number) +
				0.7152 * (pixels[i * 4 + 1] as number) +
				0.0722 * (pixels[i * 4 + 2] as number);
		sky = luma[0] as number;
		lumas.push(luma);
	}
	const mask = new Uint8Array(width * height);
	for (const luma of lumas) for (let i = 0; i < mask.length; i++) if (Math.abs((luma[i] as number) - sky) > 4) mask[i] = 1;
	let pixelsIn = 0;
	for (let i = 0; i < mask.length; i++) pixelsIn += mask[i] as number;
	const first: number[] = [];
	const second: number[] = [];
	const mass: number[] = [];
	for (let k = 0; k < lumas.length; k++) {
		const a = lumas[k] as Float32Array;
		let [d1, d2, m] = [0, 0, 0];
		for (let i = 0; i < mask.length; i++) {
			if (!mask[i]) continue;
			m += Math.max(0, sky - (a[i] as number)) / 255;
			if (k > 0) d1 += Math.abs((a[i] as number) - ((lumas[k - 1] as Float32Array)[i] as number));
			if (k > 1)
				d2 += Math.abs(
					(a[i] as number) - 2 * ((lumas[k - 1] as Float32Array)[i] as number) + ((lumas[k - 2] as Float32Array)[i] as number),
				);
		}
		mass.push(m);
		if (k > 0) first.push(d1 / pixelsIn);
		if (k > 1) second.push(d2 / pixelsIn);
	}
	const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
	return { pixels: pixelsIn, steps, first: mean(first), second: mean(second), mass: mean(mass), massLow: Math.min(...mass), massHigh: Math.max(...mass) };
}

run('card-pair', async (): Promise<Record<string, unknown>> => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	canvas.style.width = `${side}px`;
	canvas.style.height = `${side}px`;
	const engine = await createEngine({
		canvas,
		sketch: `/tests/pages/sketches/card-pair-sketch.ts?kind=${kind}&mode=${mode}&dist=${dist}&scale=${scale}${roughness ? `&roughness=${roughness}` : ''}${forwarded}`,
		preset,
		stats: false,
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => {
			if (name === 'frame') heard.push(data as number);
		},
	});
	await engine.firstFrame;
	await engine.presetChecked;
	await new Promise((resolve) => setTimeout(resolve, 2500));
	const motion = frames > 0 ? await moving(engine, heard, frames) : undefined;
	const frame = await engine.captureFrame();
	const pixels = frame.pixels as unknown as Uint8ClampedArray;
	const metrics = crown(pixels, frame.width, frame.height);
	const cut =
		params.get('pixels') === 'on' ? outline(pixels, frame.width, frame.height) : undefined;
	await engine.destroy();
	// An unlit plant has no green crown to measure, and its outline or its motion is the result.
	if (!metrics && !cut && !motion) throw new Error(`${mode} drew no crown`);
	return { mode, kind, dist, scale, ...metrics, white: WHITE, ...(cut && { cut }), ...(motion && { motion }) };
});
