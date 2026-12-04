// Starts the bright probe room five times: with the ball taking the probe's light, with the
// material's opt-out, with no probe, and twice more with no probe: with panes that keep the default
// flags, and with panes that skip the fog. It reports the mean color of the ball, of the chrome
// floor under it, of each glass pane, and of the fogged wall just above each pane.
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

/** What a frame of the room shows at the places that the test reads. */
interface Room {
	ball: number;
	floor: number;
	panes: [number, number];
	walls: [number, number];
}

/** Draws the room with the ball's probe option, and returns what its surfaces show. */
async function draw(probes: boolean, none = false, panes?: 'plain' | 'fogless'): Promise<Room> {
	const canvas = document.createElement('canvas');
	canvas.width = 320;
	canvas.height = 180;
	document.body.append(canvas);
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/probe-noreflect-sketch.ts', import.meta.url),
		sketchData: { probes, none, panes },
		maxPixelRatio: 1,
		preset: 'high',
	});
	await engine.firstFrame;
	// A probe captures in a frame soon after the sketch makes it.
	await new Promise((resolve) => setTimeout(resolve, 800));
	const frame = await engine.captureFrame();
	await engine.destroy();
	canvas.remove();
	const at = (x: number, y: number) => block(frame.pixels, frame.width, frame.height, x, y);
	// The panes stand a meter in front of the far wall, two meters to each side of the ball.
	return {
		ball: at(0.5, 0.5),
		floor: at(0.5, 0.9),
		panes: [at(0.268, 0.5), at(0.732, 0.5)],
		walls: [at(0.268, 0.33), at(0.732, 0.33)],
	};
}

run('probe-noreflect', async () => ({
	withProbe: await draw(true),
	without: await draw(false),
	disabled: await draw(true, true),
	plain: await draw(true, true, 'plain'),
	fogless: await draw(true, true, 'fogless'),
}));
