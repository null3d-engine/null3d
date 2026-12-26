// Takes the GPU away in the middle of the instance churn, as the mesh churn page does with ?lose, and
// sends each step to the dev server as it happens, with a beat of the page's thread every two
// seconds. A page that stops answering, or a tab that ends, then still shows the step it reached.
// ?lose=off runs the same churn without a loss.
import { createEngine } from '@null3d/engine';
import { progress, run, toBase64 } from './lib/result';

/** The frame captured during the churn after which the page takes the GPU away. */
const LOSE_AFTER = 4;
const BEAT_MS = 2_000;
const params = new URLSearchParams(location.search);
const name = `trail-${params.get('gpu') ?? 'auto'}-${params.get('device') ?? 'device'}`;

/** Notes a step in the page's trail and on the server. */
function step(text: string): void {
	progress(text);
	void fetch(`/__null3d/report?name=${name}`, {
		method: 'POST',
		keepalive: true,
		body: JSON.stringify({ page: 'loss-trail', ms: Math.round(performance.now()), step: text }),
	}).catch(() => undefined);
}

run('loss-trail', async () => {
	step('the page module ran');
	let frames = 0;
	requestAnimationFrame(function count() {
		frames++;
		requestAnimationFrame(count);
	});
	const beat = setInterval(
		() => step(`beat, ${frames} page frames, ${document.visibilityState}`),
		BEAT_MS,
	);
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/instance-churn-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		preset: 'low',
		expectedObjects: 1_000,
	});
	step(`engine created on ${engine.capabilities.tier}, ${engine.mode.latency}`);
	const failures: string[] = [];
	engine.onFailure((error) => {
		failures.push(`${error.code}: ${error.message}`);
		step(`failure ${error.code}: ${error.message}`);
	});
	const heard: string[] = [];
	engine.onGpuChange((state) => {
		heard.push(state);
		step(`heard ${state}`);
	});
	const message = (wanted: string) =>
		new Promise<void>((resolve) => {
			const off = engine.onSketchMessage((said) => {
				if (said !== wanted) return;
				off();
				step(`the sketch says ${wanted}`);
				resolve();
			});
		});
	void engine.firstFrame.then(() => step('first frame drawn'));
	await message('still');
	const same = (a: Uint8Array, b: Uint8Array) => a.every((value, k) => value === b[k]);
	const { pixels: atRest, width, height } = await engine.captureFrame();
	const still = atRest.slice();
	/** Each frame that differs from the picture at rest, with the share of its pixels that do. */
	const others: {
		capture: number;
		frame: number;
		probe: unknown;
		share: number;
		darkShare: number;
		picture: string;
	}[] = [];
	step('captured the picture at rest');
	let over = false;
	const ended = message('over').then(() => {
		over = true;
	});
	engine.postToSketch('churn', null);
	let during = 0;
	let odd = 0;
	while (!over) {
		if (during++ === LOSE_AFTER && params.get('lose') !== 'off') {
			engine.simulateGpuLoss();
			step('loss sent');
		}
		const captured = await engine.captureFrame();
		const { pixels, frame } = captured;
		const { probe } = captured as unknown as { probe?: Record<string, unknown> };
		const whole = same(pixels, still);
		if (!whole) {
			odd++;
			let differ = 0;
			let dark = 0;
			for (let k = 0; k < pixels.length; k += 4) {
				const sum = (pixels[k] ?? 0) + (pixels[k + 1] ?? 0) + (pixels[k + 2] ?? 0);
				if (
					pixels[k] !== still[k] ||
					pixels[k + 1] !== still[k + 1] ||
					pixels[k + 2] !== still[k + 2]
				)
					differ++;
				if (sum === 0) dark++;
			}
			const texels = pixels.length / 4;
			others.push({
				capture: during,
				frame,
				probe,
				share: differ / texels,
				darkShare: dark / texels,
				picture: toBase64(pixels),
			});
			step(`${differ} of ${texels} pixels differ, ${dark} are black`);
		}
		step(
			`captured frame ${during}, ${whole ? 'same picture' : 'OTHER picture'}; engine frame ${frame}, ${JSON.stringify(probe)}`,
		);
	}
	await ended;
	await engine.destroy();
	step('engine destroyed');
	clearInterval(beat);
	return { during, odd, heard, failures, size: [width, height], still: toBase64(still), others };
});
