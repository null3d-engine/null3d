// Captures the wetness wall in light from the sky alone, then under a sun at the mirror angle. The
// test reads the mean color inside each panel and checks the darkening, the porosity, the kept
// texture, the waterline band, the gloss and the weather add-on's driven material.
import { createEngine, type Engine } from '@null3d/engine';
import { run } from './lib/result';

export const COLUMNS = [-3.2, -2.56, -1.92, -1.28, -0.64, 0, 0.64, 1.28, 1.92, 2.56, 3.2] as const;
export const CAMERA_Y = 1;
export const VIEW_HEIGHT = 4;
export const TEXTURE_Y = 1.95;
export const TEXTURE_DX = 0.125;
export const BELOW_Y = -0.5;
export const DAMP_Y = 0.5;
export const FAR_Y = 2.6;

/** The captures that follow a change: the engine holds one frame ahead, so the second is new. */
const CAPTURES = 2;

function specular(engine: Engine): Promise<void> {
	return new Promise((resolve) => {
		const off = engine.onSketchMessage((name) => {
			if (name !== 'specular') return;
			off();
			resolve();
		});
		engine.postToSketch('specular', null);
	});
}

function meanColor(
	frame: { width: number; height: number; pixels: Uint8Array },
	x: number,
	worldY: number,
): number[] {
	const viewWidth = (VIEW_HEIGHT * frame.width) / frame.height;
	const px = Math.round((x / viewWidth + 0.5) * frame.width);
	const py = Math.round((0.5 - (worldY - CAMERA_Y) / VIEW_HEIGHT) * frame.height);
	const reach = Math.max(3, Math.round((frame.height / VIEW_HEIGHT) * 0.03));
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
		out[`${k}-tex-left`] = meanColor(frame, x - TEXTURE_DX, TEXTURE_Y);
		out[`${k}-tex-right`] = meanColor(frame, x + TEXTURE_DX, TEXTURE_Y);
		out[`${k}-below`] = meanColor(frame, x, BELOW_Y);
		out[`${k}-damp`] = meanColor(frame, x, DAMP_Y);
		out[`${k}-far`] = meanColor(frame, x, FAR_Y);
	}
	return out;
}

run('wetness', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/wetness-sketch.ts', import.meta.url),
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
	const ambient = sample(await fresh());
	await specular(engine);
	const gloss = sample(await fresh());
	await engine.destroy();
	return { tier: engine.capabilities.tier, failures, ambient, gloss };
});
