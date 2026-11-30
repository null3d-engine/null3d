// Starts the bright probe room twice, once with the ball taking the probe's light and once with the
// material's opt-out, and reports the mean color of the ball and of the chrome floor under it.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

/** The mean color of a square block around a place of a capture, which is a share of its size. */
function block(pixels: Uint8Array, width: number, height: number, x: number, y: number): number {
	const [cx, cy] = [Math.floor(x * width), Math.floor(y * height)];
	let [sum, count] = [0, 0];
	for (let row = cy - 3; row <= cy + 3; row++)
		for (let column = cx - 3; column <= cx + 3; column++) {
			const at = 4 * (row * width + column);
			sum += ((pixels[at] as number) + (pixels[at + 1] as number) + (pixels[at + 2] as number)) / 3;
			count++;
		}
	return sum / count;
}

/** Draws the room with the ball's probe option, and returns what the ball and the floor show. */
async function draw(probes: boolean, none = false): Promise<{ ball: number; floor: number }> {
	const canvas = document.createElement('canvas');
	canvas.width = 320;
	canvas.height = 180;
	document.body.append(canvas);
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/probe-noreflect-sketch.ts', import.meta.url),
		sketchData: { probes, none },
		maxPixelRatio: 1,
		preset: 'high',
	});
	await engine.firstFrame;
	// A probe captures in a frame soon after the sketch makes it.
	await new Promise((resolve) => setTimeout(resolve, 800));
	const frame = await engine.captureFrame();
	await engine.destroy();
	canvas.remove();
	return {
		ball: block(frame.pixels, frame.width, frame.height, 0.5, 0.5),
		floor: block(frame.pixels, frame.width, frame.height, 0.5, 0.9),
	};
}

run('probe-noreflect', async () => ({
	withProbe: await draw(true),
	without: await draw(false),
	disabled: await draw(true, true),
}));
