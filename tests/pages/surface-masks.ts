// Captures the four surface mask rules beside their controls and negative faces, with the rules on,
// off and on again. It publishes the frame with the rules on, and what is wrong with the mean
// colors inside the planes: each rule must move its surface the way that it names and leave its
// negative face alone, and rules that are off must leave the occlusion alone.
import { createEngine, type Engine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';
import { COLUMNS, ROWS, RULES, VIEW_HEIGHT } from './lib/surface-masks';

/** How far two colors that must agree may differ, in levels of 255. */
const TOLERANCE = 3;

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

/** The mean color of each rule's four planes, in the order of `RULES`. */
function sample(frame: { width: number; height: number; pixels: Uint8Array }) {
	return COLUMNS.map((x) => ({
		masked: meanColor(frame, x, ROWS.masked),
		control: meanColor(frame, x, ROWS.control),
		negative: meanColor(frame, x, ROWS.negative),
		negativeControl: meanColor(frame, x, ROWS.negativeControl),
	}));
}
type Sample = ReturnType<typeof sample>;

const luminance = ([r = 0, g = 0, b = 0]: readonly number[]) =>
	0.2126 * r + 0.7152 * g + 0.0722 * b;
const share = (rgb: readonly number[], over: number, under: number) =>
	(rgb[over] ?? 0) / (rgb[under] ?? 1);
const alike = (a: readonly number[], b: readonly number[]) =>
	a.every((value, c) => Math.abs(value - (b[c] ?? 0)) <= TOLERANCE);

/** What is wrong with the colors with the rules on, off and on again. */
function faultsOf(on: Sample, off: Sample, back: Sample): string[] {
	const faults: string[] = [];
	const check = (right: boolean, fault: string) => {
		if (!right) faults.push(fault);
	};
	for (const [k, rule] of RULES.entries()) {
		const { masked, control, negative, negativeControl } = on[k] as Sample[number];
		const moved = {
			moss: share(masked, 1, 0) > share(control, 1, 0) + 0.08,
			dirt: luminance(masked) < luminance(control) * 0.95,
			rust: share(masked, 0, 1) > share(control, 0, 1) + 0.12,
			wear: luminance(masked) > luminance(control) * 1.03,
		};
		check(moved[rule], `${rule} did not change its face: ${masked} beside ${control}`);
		check(alike(negative, negativeControl), `${rule} changed its negative face: ${negative}`);
		const plain = off[k] as Sample[number];
		check(alike(plain.masked, plain.control), `${rule} shows while the rules are off`);
		check(alike(plain.negative, plain.negativeControl), `${rule}'s negative shows while off`);
		check(alike((back[k] as Sample[number]).masked, masked), `${rule} did not come back`);
	}
	// With the rules off, the red channel of the dirt mask still shades an open plain surface.
	const dirt = off[RULES.indexOf('dirt')] as Sample[number];
	check(
		luminance(dirt.masked) < luminance(dirt.negativeControl) * 0.9,
		'the occlusion went with the rules',
	);
	return faults;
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
	const frame = await fresh();
	const on = sample(frame);
	await setMasks(engine, false);
	const off = sample(await fresh());
	await setMasks(engine, true);
	const back = sample(await fresh());
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		failures,
		faults: faultsOf(on, off, back),
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
	};
});
