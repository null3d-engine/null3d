// Captures the four surface-mask rules beside their controls, with the rules on and then turned off.
// The test reads the mean color inside each plane and checks that each rule changes its surface in
// the direction it names, and that turning the rules off leaves the picture as the control's.
import { createEngine, type Engine } from '@null3d/engine';
import { run } from './lib/result';

export const COLUMNS = [-1.2, -0.4, 0.4, 1.2] as const;
export const ROWS = { masked: 0.55, control: -0.55 } as const;
export const VIEW_HEIGHT = 2;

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
	const half = frame.height / VIEW_HEIGHT;
	const viewWidth = (VIEW_HEIGHT * frame.width) / frame.height;
	const px = Math.round((x / viewWidth + 0.5) * frame.width);
	const py = Math.round((1 - (worldY + 1) / 2) * frame.height);
	const reach = Math.max(4, Math.round(half * 0.04));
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
		out[`${k}`] = meanColor(frame, COLUMNS[k] as number, ROWS.masked);
		out[`${k}-control`] = meanColor(frame, COLUMNS[k] as number, ROWS.control);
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
