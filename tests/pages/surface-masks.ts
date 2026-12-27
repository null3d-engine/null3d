// Captures the four surface-mask rules beside their controls and negative faces, with the rules on,
// off and on again. The test reads the mean color inside each plane and checks each rule's
// direction, the negative faces, the occlusion that remains off, and the three GPU paths.
import { createEngine, type Engine } from '@null3d/engine';
import { run } from './lib/result';

export const COLUMNS = [-1.2, -0.4, 0.4, 1.2] as const;
export const ROWS = {
	masked: 0.84,
	control: 0.28,
	negative: -0.28,
	negativeControl: -0.84,
} as const;
export const VIEW_HEIGHT = 2.4;

/** The captures that follow a change: the engine holds one frame ahead, so the second is new. */
const CAPTURES = 2;

function setMasks(engine: Engine, on: boolean): Promise<void> {
	return new Promise((resolve) => {
		const off = engine.onSketchMessage((name) => {
			if (name !== 'masks') return;
			off();
			resolve();
		});
		engine.postToSketch('masks', on);
	});
}

function meanColor(
	frame: { width: number; height: number; pixels: Uint8Array },
	x: number,
	worldY: number,
): number[] {
	// The camera is rolled half a turn, so view x is -world x and view y is -world y.
	const viewWidth = (VIEW_HEIGHT * frame.width) / frame.height;
	const px = Math.round((0.5 - x / viewWidth) * frame.width);
	const py = Math.round((0.5 + worldY / VIEW_HEIGHT) * frame.height);
	const reach = Math.max(4, Math.round((frame.height / VIEW_HEIGHT) * 0.04));
	const sum = [0, 0, 0];
	let count = 0;
	for (let y = Math.max(0, py - reach); y <= Math.min(frame.height - 1, py + reach); y++)
		for (let col = Math.max(0, px - reach); col <= Math.min(frame.width - 1, px + reach); col++) {
			const at = (y * frame.width + col) * 4;
			for (let c = 0; c < 3; c++) sum[c] = (sum[c] ?? 0) + (frame.pixels[at + c] ?? 0);
			count++;
		}
	return sum.map((value) => Math.round((value / count) * 10) / 10);
}

function sample(frame: { width: number; height: number; pixels: Uint8Array }) {
	const out: Record<string, number[]> = {};
	for (let k = 0; k < COLUMNS.length; k++) {
		const x = COLUMNS[k] as number;
		out[`${k}`] = meanColor(frame, x, ROWS.masked);
		out[`${k}-control`] = meanColor(frame, x, ROWS.control);
		out[`${k}-negative`] = meanColor(frame, x, ROWS.negative);
		out[`${k}-negative-control`] = meanColor(frame, x, ROWS.negativeControl);
	}
	return out;
}

run('surface-masks', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/surface-masks-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const fresh = async () => {
		let frame = await engine.captureFrame();
		for (let capture = 1; capture < CAPTURES; capture++) frame = await engine.captureFrame();
		return frame;
	};
	const on = sample(await fresh());
	await setMasks(engine, false);
	const off = sample(await fresh());
	await setMasks(engine, true);
	const back = sample(await fresh());
	await engine.destroy();
	return { tier: engine.capabilities.tier, failures, on, off, back };
});
