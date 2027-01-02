// Starts a live engine with a menu that an overlay draws over a bright scene with every effect on,
// and reads its pixels through the engine after each change: of the render scale, the scene, the
// views, the menu itself, the canvas's size, its pixel ratio and the GPU device. Each step adds what
// it found wrong to the list that the page reports. With ?still, the page follows the still-camera
// accumulation instead: the view comes to rest, one square of the menu moves, by itself and then
// under a group, and the page reports how many frames the view then drew before it rested again.
import { createEngine, type Engine } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots, watchEngine } from './lib/engine-watch';
import {
	type Box,
	CHECKER,
	COLORS,
	HALVES,
	KINDS,
	MOVER,
	patchBox,
	STACKS,
	srgbOf,
} from './lib/overlay';
import { progress, run } from './lib/result';

/** How long a change may take to reach the canvas, with the builds of its shaders. */
const SHOW_LIMIT_MS = 60_000;
/** How far a channel of an exact color may lie from it, of 255. */
const EXACT = 1;
/** The brightest level that dithered black reaches, of 255. */
const DITHER = 2;
/** The lowest render scale that the quality settings take. */
const LOWEST_SCALE = 0.25;
/** Frames the thread that draws takes in a row without drawing, after which the view rests. */
const RESTING_FRAMES = 20;

interface Frame {
	width: number;
	height: number;
	pixels: Uint8Array;
}

const pixelAt = ({ width, pixels }: Frame, x: number, y: number) =>
	[0, 1, 2].map((c) => pixels[4 * (y * width + x) + c] ?? -1);

const near = (a: readonly number[], b: readonly number[]) =>
	a.every((value, c) => Math.abs(value - (b[c] ?? 0)) <= EXACT);

/** What is wrong with the pixel in the middle of `box`, at `ratio` canvas pixels to a CSS pixel. */
function wrongAt(
	frame: Frame,
	[x, y, width, height]: Box,
	expected: readonly number[],
	what: string,
	ratio = 1,
): string[] {
	const got = pixelAt(
		frame,
		Math.floor((x + width / 2) * ratio),
		Math.floor((y + height / 2) * ratio),
	);
	return near(got, expected) ? [] : [`${what} shows ${got.join(', ')}, not ${expected.join(', ')}`];
}

/** What is wrong with the patches, the half-white squares and the stacks of the menu. */
function wrongColors(frame: Frame, colors: readonly string[], ratio = 1): string[] {
	return [
		...KINDS.flatMap((kind, row) =>
			COLORS.flatMap((color, k) => {
				const shown = kind === 'shader' ? (colors[k] as string) : color;
				return wrongAt(frame, patchBox(row, k), srgbOf(shown), `${shown} of the ${kind}`, ratio);
			}),
		),
		...HALVES.flatMap(({ box, under, shows }) =>
			wrongAt(frame, box, shows, `half white over ${under}`, ratio),
		),
		...STACKS.flatMap(({ name, box, top }) => wrongAt(frame, box, srgbOf(top), name, ratio)),
	];
}

/** The pixels of the checkerboard that do not show their own texel. */
function wrongSquares(frame: Frame): string[] {
	const [left, top, width, height] = CHECKER;
	let wrong = 0;
	// The texture's first row lies at the bottom of the quad.
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const value = (x + (height - 1 - y)) % 2 ? 255 : 0;
			if (!near(pixelAt(frame, left + x, top + y), [value, value, value])) wrong++;
		}
	return wrong === 0 ? [] : [`${wrong} of ${width * height} squares of the checkerboard are wrong`];
}

/**
 * The channels of the whole image that differ between two frames. The engine dithers the black scene
 * around the menu, so a channel that is nearly black in both counts as equal.
 */
function different(a: Frame, b: Frame): string[] {
	const found: string[] = [];
	for (let at = 0; at < a.pixels.length; at++) {
		const [was, now] = [a.pixels[at] as number, b.pixels[at] ?? -1];
		if (was === now || Math.max(was, now) <= DITHER) continue;
		const pixel = Math.floor(at / 4);
		found.push(`${pixel % a.width}, ${Math.floor(pixel / a.width)}: ${was} and ${now}`);
	}
	return found;
}

/** Captures frames until `wrong` finds nothing, and returns the last one with what is left. */
async function until(
	engine: Engine,
	wrong: (frame: Frame) => string[],
): Promise<{ frame: Frame; left: string[] }> {
	const start = performance.now();
	for (;;) {
		const frame = await engine.captureFrame();
		const left = wrong(frame);
		if (left.length === 0 || performance.now() - start > SHOW_LIMIT_MS) return { frame, left };
	}
}

/** Waits until `count` frames after this moment have drawn. */
async function frames(engine: Engine, count = 3): Promise<Frame> {
	let frame = await engine.captureFrame();
	for (let k = 1; k < count; k++) frame = await engine.captureFrame();
	return frame;
}

/** Waits until the view rests, and returns the frames from the first that it drew to the last. */
function rest(slots: Int32Array): Promise<number> {
	const start = performance.now();
	// The number of the newest frame on the canvas. Frames that the view skips have numbers too.
	let shown = Atomics.load(slots, Slot.FramePresented);
	let first: number | undefined;
	let drewAt = Atomics.load(slots, Slot.FramesTaken);
	return new Promise((resolve, reject) => {
		const check = () => {
			const taken = Atomics.load(slots, Slot.FramesTaken);
			const now = Atomics.load(slots, Slot.FramePresented);
			if (now !== shown) {
				first ??= now;
				shown = now;
				drewAt = taken;
			} else if (taken - drewAt >= RESTING_FRAMES) {
				resolve(first === undefined ? 0 : shown - first + 1);
				return;
			}
			if (performance.now() - start > SHOW_LIMIT_MS) reject(new Error('the view did not rest'));
			else requestAnimationFrame(check);
		};
		requestAnimationFrame(check);
	});
}

run('overlay', async () => {
	const params = new URLSearchParams(location.search);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const bright = new URL('./sketches/overlay-sketch.ts', import.meta.url);
	// A view with bloom, sharpening or automatic exposure never rests.
	const plain = new URL('./sketches/overlay-sketch.ts?plain-look', import.meta.url);
	const stopWatch = watchEngine();
	const engine = await createEngine({
		canvas,
		sketch: params.has('still') ? plain : bright,
		maxPixelRatio: 1,
		// The textures' texels come back after the lost device.
		keepTextureCopies: true,
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const wrong: string[] = [];
	const step = (name: string, found: readonly string[]) => {
		progress(`${name}: ${found.length} wrong`);
		wrong.push(...found.map((text) => `${name}: ${text}`));
	};
	const all = (frame: Frame) => [...wrongColors(frame, COLORS), ...wrongSquares(frame)];
	const reported = { tier: engine.capabilities.tier, mode: engine.mode };

	engine.postToSketch('scale', 1);
	const first = await until(engine, all);
	step('over the bright scene', first.left);

	if (params.has('still')) {
		const slots = engineSlots();
		if (!slots) throw new Error('the engine handed no control block to a worker');
		const toRest = await rest(slots);
		engine.postToSketch('move', true);
		const afterMove = await rest(slots);
		step(
			'moved at rest',
			wrongAt(await engine.captureFrame(), MOVER.to, srgbOf(MOVER.color), 'the square'),
		);
		engine.postToSketch('move', false);
		await rest(slots);
		engine.postToSketch('slide', null);
		const afterSlide = await rest(slots);
		step(
			'moved with its group at rest',
			wrongAt(await engine.captureFrame(), MOVER.to, srgbOf(MOVER.color), 'the square'),
		);
		engine.postToSketch('box', null);
		const afterScene = await rest(slots);
		await engine.destroy();
		stopWatch();
		return { ...reported, wrong, toRest, afterMove, afterSlide, afterScene };
	}

	engine.postToSketch('views', null);
	await frames(engine);
	step('over two views', all(await frames(engine)));

	engine.postToSketch('plain', null);
	const whole = await frames(engine);
	step('over a black scene', all(whole));
	for (const scale of [0.5, LOWEST_SCALE]) {
		engine.postToSketch('scale', scale);
		const scaled = await frames(engine, 5);
		const other = different(whole, scaled);
		step(`at a render scale of ${scale}`, [
			...all(scaled),
			...(other.length > 0
				? [
						`${other.length} channels differ from a scale of 1, as at ${other.slice(0, 4).join('; ')}`,
					]
				: []),
		]);
	}

	engine.postToSketch('move', true);
	step(
		'moved',
		(await until(engine, (frame) => wrongAt(frame, MOVER.to, srgbOf(MOVER.color), 'the square')))
			.left,
	);
	engine.postToSketch('paint', null);
	const painted = [...COLORS].reverse();
	step('painted again', (await until(engine, (frame) => wrongColors(frame, painted))).left);

	engine.simulateGpuLoss();
	const again = (frame: Frame) => [...wrongColors(frame, painted), ...wrongSquares(frame)];
	step('on a new device', (await until(engine, again)).left);

	canvas.style.width = '401px';
	canvas.style.height = '223px';
	const resized = await until(engine, (frame) => [
		...(frame.width === 401 && frame.height === 223 ? [] : [`${frame.width} x ${frame.height}`]),
		...again(frame),
	]);
	step('after a resize', resized.left);
	engine.postToSketch('ratio', 0.5);
	const halved = await until(engine, (frame) => [
		...(frame.width < 401 ? [] : ['the canvas keeps its pixels']),
		...wrongColors(frame, painted, 0.5),
	]);
	step('at another pixel ratio', halved.left);

	engine.postToSketch('show', false);
	const isGone = (frame: Frame) => {
		const [x, y] = patchBox(0, 0);
		const got = pixelAt(frame, Math.floor((x + 6) / 2), Math.floor((y + 6) / 2));
		return near(got, [0, 0, 0]) ? [] : [`a patch still shows ${got.join(', ')}`];
	};
	step('hidden', (await until(engine, isGone)).left);
	engine.postToSketch('show', true);
	step('shown again', (await until(engine, (frame) => wrongColors(frame, painted, 0.5))).left);
	engine.postToSketch('end', null);
	step('removed', (await until(engine, isGone)).left);

	await engine.destroy();
	stopWatch();
	return { ...reported, wrong };
});
