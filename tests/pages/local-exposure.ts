// Turns local exposure on and off over a still picture, and compares the canvas each time.
//
// By default the scene has automatic exposure and bloom. The black panel shows bloom's glow alone,
// since a gain leaves black black. So the panel changes only if bloom or the automatic exposure's
// meter reads the picture that local exposure corrected. The page publishes the mean change of each
// part, in levels of a channel.
//
// With ?wall, the wall has one even color and a long gray sign that keeps its display color. A value
// of ?wall= sets the wall's light in stops. The page publishes the wall's level beside the bright
// opening and far from it, with local exposure off and on, and the most that a pixel of the sign
// changed. It then resizes the canvas and back while local exposure is on, does the same while it
// is off, and takes the GPU away while it is on. It publishes how much each of these changed the
// picture. ?shadows= and ?highlights= set the shares.
import { createEngine } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots, watchEngine } from './lib/engine-watch';
import { progress, run } from './lib/result';

type Part = readonly [x: number, y: number, width: number, height: number];

/** The parts of the canvas inside the black panel and inside the dark wall: corner and size. */
const PANEL: Part = [372, 84, 56, 92];
const WALL: Part = [20, 60, 80, 80];
/** The parts of the wall right beside the opening and far from it, and the inside of the sign. */
const NEAR: Part = [157, 100, 6, 60];
const FAR: Part = [16, 100, 24, 60];
const SIGN: Part = [40, 45, 400, 8];
/** The engine frames that a picture gets to settle. */
const SETTLE_FRAMES = 2;
/** How long the picture may take to come back to full quality after a lost GPU. */
const RECOVERY_MS = 60_000;
/** The canvas's width while it is resized, in CSS pixels. */
const OTHER_WIDTH = '300px';

const params = new URLSearchParams(location.search);

/** The mean difference of two pictures of one size, in levels of a channel. */
function meanChange(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	let sum = 0;
	for (let at = 0; at < a.length; at++) sum += Math.abs((a[at] ?? 0) - (b[at] ?? 0));
	return sum / a.length;
}

/** The mean level of a picture's colors. */
function meanLevel(a: Uint8ClampedArray): number {
	let sum = 0;
	for (let at = 0; at < a.length; at++) if (at % 4 !== 3) sum += a[at] ?? 0;
	return sum / (a.length * 0.75);
}

/** The most that a value differs between two pictures of one size. */
function mostChange(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
	return a.reduce((most, value, at) => Math.max(most, Math.abs(value - (b[at] ?? 0))), 0);
}

run('local-exposure', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/local-exposure-sketch.ts', import.meta.url);
	const wall = params.has('wall');
	sketch.search = wall ? `?flat=${params.get('wall')}&sign` : '?auto&bloom';
	for (const name of ['shadows', 'highlights'])
		if (params.has(name)) sketch.searchParams.set(name, params.get(name) ?? '');
	let settled = () => {};
	const stopWatch = watchEngine();
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		onSketchMessage: (name) => {
			if (name === 'settled') settled();
		},
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const slots = engineSlots();
	const context = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d', {
		willReadFrequently: true,
	});
	if (!context) throw new Error('the browser has no 2D canvas');
	// Wait for the engine to present its next frames, not the page's animation frames: a busy
	// software GPU can pass page frames before the engine draws the picture with the new setting.
	const settle = async () => {
		if (!slots) {
			for (let k = 0; k < SETTLE_FRAMES; k++) await engine.captureFrame();
			return;
		}
		const first = Atomics.load(slots, Slot.FramePresented);
		await new Promise<void>((resolve) => {
			const check = () => {
				if (Atomics.load(slots, Slot.FramePresented) - first >= SETTLE_FRAMES) resolve();
				else requestAnimationFrame(check);
			};
			requestAnimationFrame(check);
		});
	};
	/** The canvas's picture after some more frames, as a read of any part of it. */
	const picture = async () => {
		await settle();
		context.drawImage(canvas, 0, 0);
		const whole = context.getImageData(0, 0, canvas.width, canvas.height);
		return (part?: Part) => {
			if (!part) return whole.data;
			context.putImageData(whole, 0, 0);
			return context.getImageData(...part).data;
		};
	};
	const turnOn = async () => {
		const draws = new Promise<void>((resolve) => {
			settled = resolve;
		});
		engine.postToSketch('local');
		await draws;
	};
	const turnOff = async () => {
		const draws = new Promise<void>((resolve) => {
			settled = resolve;
		});
		engine.postToSketch('local-off');
		await draws;
	};
	const facts = { mode: engine.mode, tier: engine.capabilities.tier };
	progress('local-exposure: first frame');
	const before = await picture();
	progress('local-exposure: turning on');
	await turnOn();
	progress('local-exposure: on');
	const corrected = await picture();
	if (wall) {
		const levels = (read: typeof before) => ({
			near: meanLevel(read(NEAR)),
			far: meanLevel(read(FAR)),
		});
		const { width } = canvas.style;
		const resize = async () => {
			canvas.style.width = OTHER_WIDTH;
			await settle();
			canvas.style.width = width;
			await settle();
		};
		progress('local-exposure: resize');
		await resize();
		const resized = await picture();
		progress('local-exposure: off');
		await turnOff();
		await resize();
		progress('local-exposure: on again');
		await turnOn();
		const resizedOff = await picture();
		progress('local-exposure: losing gpu');
		const back = new Promise<void>((resolve, reject) => {
			let stopGpu = () => {};
			const stopHeard = engine.onStop(() => {
				stopGpu();
				reject(new Error('the engine stopped before the GPU came back'));
			});
			stopGpu = engine.onGpuChange((state) => {
				if (state !== 'ready') return;
				stopGpu();
				stopHeard();
				resolve();
			});
		});
		engine.simulateGpuLoss();
		await back;
		progress('local-exposure: gpu back');
		// The new device draws at the lowest quality for a while, and then as before.
		const deadline = performance.now() + RECOVERY_MS;
		let restored = Number.POSITIVE_INFINITY;
		while (restored > 0 && performance.now() < deadline)
			restored = meanChange(corrected(), (await picture())());
		stopWatch();
		return {
			...facts,
			resized: meanChange(corrected(), resized()),
			resizedOff: meanChange(corrected(), resizedOff()),
			restored,
			before: levels(before),
			corrected: levels(corrected),
			sign: mostChange(before(SIGN), corrected(SIGN)),
			signLevel: meanLevel(corrected(SIGN)),
		};
	}
	await turnOff();
	const after = await picture();
	const panel = before(PANEL);
	const black = new Uint8ClampedArray(panel.length).map((_, at) => (at % 4 === 3 ? 255 : 0));
	stopWatch();
	return {
		...facts,
		glow: meanChange(panel, black),
		panel: meanChange(panel, corrected(PANEL)),
		wall: meanChange(before(WALL), corrected(WALL)),
		off: meanChange(before(), after()),
	};
});
