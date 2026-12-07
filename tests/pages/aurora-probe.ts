// Starts the Aurora demo live, on the GPU path and the draw path that the URL's switches ask for,
// and publishes the sky's color while the scene loads and once it has settled, with the GPU
// failures that the page heard. A device whose sky layer stops drawing, or whose driver refuses its
// pipeline, shows a dark sky and no green; the page records both the color and the refusals.
import { DEMOS } from '../../examples/demos';
import { startDemo } from '../../examples/lib/run';
import { progress, run } from './lib/result';

/** The share of the frame's top rows that the sky band covers. */
const BAND = 0.12;
/** The frames that draw before the early capture. */
const EARLY_FRAMES = 4;
/** The frames that draw after the scene settles, before the late capture. */
const LATE_FRAMES = 4;
/** The length of each window that counts the frames, and its longest doubling. */
const WINDOW_SECONDS = 0.5;
const LONGEST_WINDOW_SECONDS = 10;
/** The longest wait for the scene to settle, after which the page reports it as not settled. */
const SETTLE_LIMIT_MS = 90_000;

interface SkyBand {
	/** The mean of each channel, from 0 to 255, over the top rows. */
	r: number;
	g: number;
	b: number;
	width: number;
	height: number;
}

/** The mean color of the top rows of a captured frame. */
function band(frame: { width: number; height: number; pixels: Uint8Array }): SkyBand {
	const rows = Math.max(1, Math.round(frame.height * BAND));
	const sum = [0, 0, 0];
	for (let at = 0; at < rows * frame.width * 4; at += 4)
		for (let channel = 0; channel < 3; channel++)
			sum[channel] = (sum[channel] as number) + (frame.pixels[at + channel] as number);
	const count = rows * frame.width;
	return {
		r: (sum[0] as number) / count,
		g: (sum[1] as number) / count,
		b: (sum[2] as number) / count,
		width: frame.width,
		height: frame.height,
	};
}

/** Draws `count` frames, waiting longer between measures when a frame is slow. */
async function drawFrames(
	engine: { measure(seconds: number): Promise<{ frames: number }> },
	count: number,
) {
	let frames = 0;
	let window = WINDOW_SECONDS;
	while (frames < count) {
		const slice = await engine.measure(window);
		frames += slice.frames;
		if (slice.frames === 0) window = Math.min(window * 2, LONGEST_WINDOW_SECONDS);
	}
}

run('aurora-probe', async () => {
	const params = new URLSearchParams(location.search);
	const demo = DEMOS.find((candidate) => candidate.name === 'aurora');
	if (!demo) throw new Error('examples/demos.ts lists no aurora demo');
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');

	// The engine reports a refused pipeline through console.error when the page hears no error.
	const errors: string[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => {
		errors.push(args.map((arg) => String(arg)).join(' '));
		original(...args);
	};
	try {
		const engine = await startDemo({
			canvas,
			demo: { ...demo, sketch: new URL(demo.sketch) },
			stats: false,
		});
		const failures: { code?: string; message: string }[] = [];
		engine.onFailure((error) => failures.push({ code: error.code, message: error.message }));
		await engine.firstFrame;
		progress('first frame');
		await drawFrames(engine, EARLY_FRAMES);
		const early = band(await engine.captureFrame());
		progress(`early sky ${early.g.toFixed(1)} green`);
		let settled = true;
		await Promise.race([
			engine.settled.catch(() => {
				settled = false;
			}),
			new Promise((resolve) => setTimeout(resolve, SETTLE_LIMIT_MS)),
		]);
		progress(settled ? 'settled' : 'not settled');
		await drawFrames(engine, LATE_FRAMES);
		const late = band(await engine.captureFrame());
		const { tier } = engine.capabilities;
		const { preset } = engine.mode;
		const webgpu = engine.report.webgpu;
		await engine.destroy();
		return {
			tier,
			preset,
			direct: params.get('direct') ?? 'auto',
			directDraws: webgpu.directDraws,
			drawPath: webgpu.drawPath,
			transientAttachments: webgpu.transientAttachments,
			settled,
			early,
			late,
			failures,
			errors,
		};
	} finally {
		console.error = original;
	}
});
