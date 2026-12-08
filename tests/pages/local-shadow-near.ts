// Shadow acne near a strong local light: the page draws a sphere with a double-sided material
// under one spot or point light very close to it (sketches/local-shadow-near-sketch.ts) and reads
// the frame back through the engine. No other geometry stands between the light and the sphere, so
// the lit surface must be smooth, and the shadow-only local view must show full light everywhere
// the sphere shows. Rings and speckles of self-shadow make pixels on that surface darker than they
// should be, which the page counts in the lit frame and in the shadow view. The page's switches
// name the light's kind, its distance from the sphere's surface, and its biases, so a test compares
// a case that must be clean with a case that shows the fault.
import { createEngine } from '@null3d/engine';
import { changedShare, type Frame } from './lib/frame-difference';
import { run } from './lib/result';

/** The switches that the page passes to its sketch. */
const params = new URLSearchParams(location.search);
const kind = params.get('kind') === 'spot' ? 'spot' : 'point';
/** The tile size that `?tile=` asks for, or 0 for the preset's. */
const tile = Number(params.get('tile') ?? 0);
const forward = {
	kind,
	placement: params.get('placement') ?? 'front',
	distance: params.get('distance') ?? '0.5',
	bias: params.get('bias') ?? '0.01',
	normalBias: params.get('normalBias') ?? '0.02',
	intensity: params.get('intensity') ?? '6',
	filter: params.get('filter') ?? '3',
	side: params.get('side') ?? 'double',
	caster: params.get('caster') ?? 'off',
};

/** The radius of the box around each pixel whose mean the lit-frame test reads. */
const WINDOW = 4;
/** The share of the brightest pixel's light that a pixel's neighbourhood must hold to be judged. */
const LIT_SHARE = 0.35;
/** A pixel this far below its neighbourhood's mean shows shadow where the surface is lit. */
const DARK_RATIO = 0.55;
/** A pixel this far below its neighbourhood's mean is in full shadow. */
const DEEP_RATIO = 0.2;
/** The least difference between two neighbouring pixels that an acne edge shows, in sRGB steps. */
const EDGE_STEP = 10;
/** The least shadow factor that the local shadow view shows on a surface that nothing shadows. */
const FULL_LIGHT = 0.98;
/** A shadow factor this low is full shadow. */
const DEEP_SHADOW = 0.5;

/** A frame's pixels' luminance, from the sRGB bytes. */
function luminance(frame: Frame): Float32Array {
	const luma = new Float32Array(frame.width * frame.height);
	for (let i = 0; i < luma.length; i++) {
		const at = i * 4;
		luma[i] =
			0.2126 * (frame.pixels[at] as number) +
			0.7152 * (frame.pixels[at + 1] as number) +
			0.0722 * (frame.pixels[at + 2] as number);
	}
	return luma;
}

/** The sum of `values` over each row, then over each column: the corners of any box's sum. */
function integral(values: Float32Array, width: number, height: number): Float64Array {
	const sums = new Float64Array((width + 1) * (height + 1));
	for (let y = 0; y < height; y++) {
		let row = 0;
		for (let x = 0; x < width; x++) {
			row += values[y * width + x] as number;
			sums[(y + 1) * (width + 1) + x + 1] = (sums[y * (width + 1) + x + 1] as number) + row;
		}
	}
	return sums;
}

/** An sRGB channel from 0 to 1 as a linear value. */
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * The share of the brightest part of the lit surface that the frame shows much darker than its
 * neighbourhood: the acne of a surface that no other geometry shadows.
 */
function acne(frame: Frame) {
	const { width, height } = frame;
	const luma = luminance(frame);
	const sums = integral(luma, width, height);
	const stride = width + 1;
	let brightest = 0;
	for (const value of luma) brightest = Math.max(brightest, value);
	let pixels = 0;
	let dark = 0;
	let deep = 0;
	const judged = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		const y0 = Math.max(0, y - WINDOW);
		const y1 = Math.min(height, y + WINDOW + 1);
		for (let x = 0; x < width; x++) {
			const x0 = Math.max(0, x - WINDOW);
			const x1 = Math.min(width, x + WINDOW + 1);
			const count = (x1 - x0) * (y1 - y0);
			const sum =
				(sums[y1 * stride + x1] as number) -
				(sums[y0 * stride + x1] as number) -
				(sums[y1 * stride + x0] as number) +
				(sums[y0 * stride + x0] as number);
			const mean = sum / count;
			if (mean < brightest * LIT_SHARE) continue;
			judged[y * width + x] = 1;
			pixels++;
			const value = luma[y * width + x] as number;
			if (value < mean * DARK_RATIO) dark++;
			if (value < mean * DEEP_RATIO) deep++;
		}
	}
	// Acne blobs have edges that a smooth lit surface does not. Count the neighbouring pairs on
	// the judged surface whose luminance steps by more than the dither.
	let pairs = 0;
	let edges = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const at = y * width + x;
			if (judged[at] === 0) continue;
			for (const next of [x + 1 < width ? at + 1 : -1, y + 1 < height ? at + width : -1]) {
				if (next < 0 || judged[next] === 0) continue;
				pairs++;
				if (Math.abs((luma[at] as number) - (luma[next] as number)) > EDGE_STEP) edges++;
			}
		}
	return {
		litPixels: pixels,
		darkPixels: dark,
		deepPixels: deep,
		darkShare: pixels === 0 ? 0 : dark / pixels,
		deepShare: pixels === 0 ? 0 : deep / pixels,
		edgeShare: pairs === 0 ? 0 : edges / pairs,
		brightest,
	};
}

/**
 * The share of the sphere's pixels whose shadow factor the local shadow view shows below full
 * light, from the view's frame and the normals view's frame, which marks the sphere's pixels: a
 * normal is never black, and the background is. Nothing shadows the sphere but itself.
 */
function localShadow(view: Frame, normals: Frame) {
	const luma = luminance(view);
	const marks = luminance(normals);
	let pixels = 0;
	let dark = 0;
	let deep = 0;
	for (let i = 0; i < luma.length; i++) {
		if ((marks[i] as number) < 5) continue;
		pixels++;
		const factor = linear((luma[i] as number) / 255);
		if (factor < FULL_LIGHT) dark++;
		if (factor < DEEP_SHADOW) deep++;
	}
	return {
		pixels,
		darkPixels: dark,
		deepPixels: deep,
		darkShare: pixels === 0 ? 0 : dark / pixels,
		deepShare: pixels === 0 ? 0 : deep / pixels,
	};
}

run('local-shadow-near', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/local-shadow-near-sketch.ts', import.meta.url);
	for (const [name, value] of Object.entries(forward)) sketch.searchParams.set(name, value);
	let ready = false;
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		antialias: 'none',
		pointLightShadows: true,
		...(tile > 0 && { shadowTileSize: tile }),
		onSketchMessage(name) {
			if (name === 'ready') ready = true;
			if (name === 'settled') settled++;
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	await engine.texturesResident;
	const waitFor = async (test: () => boolean, limitMs: number, what: string) => {
		const until = performance.now() + limitMs;
		while (!test()) {
			if (performance.now() > until) throw new Error(`${what} did not happen in ${limitMs} ms`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	await waitFor(() => ready, 60_000, 'the sketch’s ready message');
	const steady = async (): Promise<Frame> => {
		const limit = performance.now() + 120_000;
		let before = await engine.captureFrame();
		for (let repeats = 0; repeats < 3; ) {
			if (performance.now() > limit) throw new Error('the frame did not settle in 120 s');
			const next = await engine.captureFrame();
			const same =
				next.width === before.width &&
				next.height === before.height &&
				changedShare(next, before) < 0.001;
			repeats = same ? repeats + 1 : 0;
			before = next;
		}
		return before;
	};
	const after = async (...messages: string[]): Promise<Frame> => {
		for (const message of messages) {
			const answered = settled + 1;
			engine.postToSketch(message);
			await waitFor(() => settled >= answered, 60_000, `the sketch’s answer to '${message}'`);
		}
		return steady();
	};
	const lit = await steady();
	const normals = await after('view:normals');
	const shadow = await after('view:shadows-local');
	return {
		tier: engine.capabilities.tier,
		width: lit.width,
		height: lit.height,
		kind,
		distance: Number(forward.distance),
		bias: Number(forward.bias),
		normalBias: Number(forward.normalBias),
		acne: acne(lit),
		localShadow: localShadow(shadow, normals),
		failures,
	};
});
