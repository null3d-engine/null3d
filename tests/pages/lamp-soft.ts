// Draws the soft lamp sketch at each angular size in the address's fragment in turn, such as
// #0,0.2,0, and publishes each settled frame. The first size reaches the sketch after a pause, so
// the sketch's first frame waits for the soft-edge code when it needs it.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';
import { LAMP_SOFT_CHANNEL } from './sketches/lamp-soft-sketch';

/** How long the sketch waits for its first angle, which lets the listed builds finish. */
const LATE_MS = 1500;
/** The time between two captures that must agree before a frame counts as settled. */
const SETTLE_MS = 700;
/** How often a frame may still change. */
const MOST_CAPTURES = 40;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

run('lamp-soft', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const warnings: string[] = [];
	const { warn } = console;
	console.warn = (...parts: unknown[]) => {
		warnings.push(parts.join(' '));
		warn(...parts);
	};
	const lamp = new URLSearchParams(location.search).get('lamp') === 'point' ? 'point' : 'spot';
	const sizes = location.hash.slice(1).split(',').map(Number);
	const channel = new BroadcastChannel(LAMP_SOFT_CHANNEL);
	channel.onmessage = async ({ data }) => {
		if (data !== 'ready') return;
		await pause(LATE_MS);
		channel.postMessage(sizes[0]);
	};
	const engine = await createEngine({
		canvas,
		sketch: new URL(`./sketches/lamp-soft-sketch.ts?lamp=${lamp}`, import.meta.url),
		maxPixelRatio: 1,
		antialias: 'none',
		shadowTileSize: 1024,
		shadowTiles: 8,
		pointLightShadows: true,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	const settled = async (): Promise<{ width: number; height: number; pixels: string }> => {
		await pause(SETTLE_MS * 2);
		let last = '';
		for (let k = 0; k < MOST_CAPTURES; k++) {
			await pause(SETTLE_MS);
			const frame = await engine.captureFrame();
			const next = toBase64(frame.pixels);
			if (next === last) return { width: frame.width, height: frame.height, pixels: next };
			last = next;
		}
		throw new Error('the frame never settled');
	};
	const frames: { width: number; height: number; pixels: string }[] = [];
	for (const [k, size] of sizes.entries()) {
		if (k > 0) engine.postToSketch('angle', size);
		frames.push(await settled());
	}
	channel.close();
	await engine.destroy();
	return { tier: engine.capabilities.tier, frames, failures, warnings };
});
