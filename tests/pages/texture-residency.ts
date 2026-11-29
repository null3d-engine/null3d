// Starts the texture residency scene and reports what the host sees: the capture made as the first
// frame arrives, the capture made once `engine.texturesResident` resolves, and the sketch's pending
// upload count from each frame until it reached zero. ?maps=0 runs the scene without a texture.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

/** The pixel channels of one sample, from a capture. */
interface Sample {
	readonly r: number;
	readonly g: number;
	readonly b: number;
}

/** The mean color of a small box around a place of the capture, which is a share of its size. */
function sample(pixels: Uint8Array, width: number, height: number, x: number, y: number): Sample {
	const [cx, cy] = [Math.floor(x * width), Math.floor(y * height)];
	let [r, g, b, count] = [0, 0, 0, 0];
	for (let row = cy - 1; row <= cy + 1; row++)
		for (let column = cx - 1; column <= cx + 1; column++) {
			const at = 4 * (row * width + column);
			r += pixels[at] as number;
			g += pixels[at + 1] as number;
			b += pixels[at + 2] as number;
			count++;
		}
	return { r: r / count, g: g / count, b: b / count };
}

/** True for the magenta base color that a quad draws while its map is not on the GPU. */
const magenta = ({ r, g, b }: Sample) => r > 200 && b > 200 && g < 60;

/** The centers of the three quads on the screen, left, middle and right. */
const CENTERS: readonly (readonly [number, number])[] = [
	[0.313, 0.5],
	[0.5, 0.5],
	[0.687, 0.5],
];

run('texture-residency', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const maps = params.get('maps') === '0' ? 0 : 3;
	const pending: { frame: number; pending: number }[] = [];
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/texture-residency-sketch.ts', import.meta.url),
		sketchData: { maps },
		maxPixelRatio: 1,
		preset: 'high',
		onSketchMessage(name, data) {
			if (name === 'pending') pending.push(data as { frame: number; pending: number });
		},
	});
	await engine.firstFrame;
	const firstFrameAt = performance.now();
	const before = await engine.captureFrame();
	await engine.texturesResident;
	const residentAt = performance.now();
	const after = await engine.captureFrame();
	const { mode } = engine;
	await engine.destroy();
	const capture = (frame: typeof before) =>
		CENTERS.map(([x, y]) => sample(frame.pixels, frame.width, frame.height, x, y));
	return {
		mode,
		maps,
		firstFrameMs: Math.round(firstFrameAt - performance.timeOrigin),
		residentMs: Math.round(residentAt - performance.timeOrigin),
		framesBetween: after.frame - before.frame,
		before: capture(before),
		after: capture(after),
		beforeMagenta: capture(before).map(magenta),
		afterMagenta: capture(after).map(magenta),
		pending,
		lastPending: pending.at(-1)?.pending ?? null,
	};
});
