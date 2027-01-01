// Draws the soft switch sketch with each sun size of the address's fragment in turn, such as
// #0,0.02, and publishes the settled frame of each. The first size reaches the sketch some time
// after its setup starts, so the sun arrives late, as it does behind a model that loads. The sizes
// stand in the fragment because the engine stores its start-up list of pipelines under the
// sketch's address: visits with different sizes then share one list, and the test sees what a
// visit does with the list of another. The page also reports the words of the stored list.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';
import { SUN_CHANNEL } from './sketches/soft-switch-sketch';

/** How long the sketch waits for its first sun, which lets the listed builds finish. */
const LATE_MS = 1500;
/** The time between two captures that must agree before a frame counts as settled. */
const SETTLE_MS = 700;
/** How often a frame may still change. */
const MOST_CAPTURES = 40;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

run('soft-switch', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	// A shader that cannot take the soft edges keeps hard ones and says so on the console.
	const warnings: string[] = [];
	const { warn } = console;
	console.warn = (...parts: unknown[]) => {
		warnings.push(parts.join(' '));
		warn(...parts);
	};
	const sizes = location.hash.slice(1).split(',').map(Number);
	const params = new URLSearchParams(location.search);
	const sketch = new URL('./sketches/soft-switch-sketch.ts', import.meta.url);
	const samples = params.get('samples');
	if (samples !== null) sketch.searchParams.set('samples', samples);
	const channel = new BroadcastChannel(SUN_CHANNEL);
	channel.onmessage = async ({ data }) => {
		if (data !== 'ready') return;
		await pause(LATE_MS);
		channel.postMessage(sizes[0]);
	};
	const engine = await createEngine({
		canvas,
		sketch,
		maxPixelRatio: 1,
		antialias: 'none',
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	/** The frame that two captures in a row agree on, once the shaders have loaded. */
	const settled = async (): Promise<string> => {
		await pause(SETTLE_MS * 2);
		let last = '';
		for (let k = 0; k < MOST_CAPTURES; k++) {
			await pause(SETTLE_MS);
			const next = toBase64((await engine.captureFrame()).pixels);
			if (next === last) return next;
			last = next;
		}
		throw new Error('the frame never settled');
	};
	const frames: string[] = [];
	for (const [k, size] of sizes.entries()) {
		if (k > 0) engine.postToSketch('sun', size);
		frames.push(await settled());
	}
	const key = Object.keys(localStorage).find((name) => name.startsWith('null3d.pipelines'));
	const stored =
		key &&
		(JSON.parse(localStorage.getItem(key) as string) as {
			list: { commands: unknown[]; lateCode?: number };
		});
	channel.close();
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		frames,
		list: stored ? stored.list : null,
		failures,
		warnings,
	};
});
