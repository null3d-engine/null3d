// Measures where the temporal resolve puts thin lines, and how steady it keeps their light. It lets
// a live engine draw sketches/taa-place-sketch.ts for two seconds, then captures frames, and finds
// each line's middle and light around the place where that frame has it. A busy machine skips
// frames between captures, so it captures until it holds enough pairs of frames that follow each
// other, and it counts each of the camera's sub-pixel offsets alike. The page's switches go to
// the sketch: ?move=, ?taa=0, ?scale=, ?phone and ?blur.
import { createEngine } from '@null3d/engine';
import { HEIGHT, LONG, lines, type Move, placeOf, WIDTH } from '../lib/smoothing-lines';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
const MOVE = (params.get('move') ?? 'still') as Move;
const WARM_UP_MS = 2000;
/**
 * The pairs of following frames to capture, and the most captures and time to spend on them. Eight
 * pairs cover every camera offset once. A software GPU draws a frame every several seconds, so the
 * page allows 120 s to gather them.
 */
const [PAIRS, MOST_CAPTURES, MOST_MS] = [8, 400, 120_000];
/** The frames after which the camera's sub-pixel offsets repeat. */
const OFFSETS = 8;
/** How far from a line's place its light counts, in pixels: past the smear of the resolve. */
const REACH = 5;

const LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** The light of the line across its thickness around `place`: its sum, middle and spread. */
function across(pixels: ArrayLike<number>, place: readonly [number, number], upright: boolean) {
	const [x, y] = place;
	const [first, along] = upright ? [Math.round(x), Math.round(y)] : [Math.round(y), Math.round(x)];
	const middle = upright ? x : y;
	let [sum, moment, square] = [0, 0, 0];
	for (let k = first - REACH; k < first + REACH; k++)
		for (let l = along - LONG / 6; l < along + LONG / 6; l++) {
			const light = LINEAR[pixels[4 * (upright ? l * WIDTH + k : k * WIDTH + l)]!]!;
			const off = k + 0.5 - middle;
			sum += light;
			moment += light * off;
			square += light * off * off;
		}
	return { sum, off: moment / sum, spread: Math.sqrt(square / sum - (moment / sum) ** 2) };
}

const mean = (values: readonly number[]) =>
	values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;

/** Values kept by the camera's offset in their frame, whose mean counts each offset alike. */
function byOffset() {
	const kept: number[][] = Array.from({ length: OFFSETS }, () => []);
	return {
		add: (frame: number, value: number) => kept[frame % OFFSETS]!.push(value),
		mean: () => mean(kept.filter((values) => values.length).map(mean)),
	};
}

run('taa-place', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	canvas.style.width = `${WIDTH}px`;
	canvas.style.height = `${HEIGHT}px`;
	const sketch = new URL('./sketches/taa-place-sketch.ts', import.meta.url);
	for (const [name, value] of params) sketch.searchParams.set(name, value);
	sketch.search += '&lang.ts';
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1, antialias: 'none' });
	await engine.firstFrame;
	await engine.presetChecked;
	await new Promise((resolve) => setTimeout(resolve, WARM_UP_MS));
	const found = { upright: byOffset(), lying: byOffset(), size: byOffset(), spread: byOffset() };
	const whole = byOffset();
	/** The changes of the lines' light between two frames that follow each other. */
	const changes: number[] = [];
	let [captures, pairs, counted, last] = [0, 0, 0, -1];
	let light = new Map<number, number>();
	const end = performance.now() + MOST_MS;
	while (pairs < PAIRS && captures < MOST_CAPTURES && performance.now() < end) {
		const { frame, pixels } = await engine.captureFrame();
		if (frame === last) continue;
		captures++;
		const follows = frame === last + 1;
		if (follows) pairs++;
		last = frame;
		const before = light;
		light = new Map();
		lines(MOVE, frame).forEach((line, index) => {
			const place = placeOf(line, MOVE, frame);
			if (!place) return;
			const { sum, off, spread } = across(pixels, place, line.upright);
			light.set(index, sum);
			whole.add(frame, sum);
			const old = before.get(index);
			if (follows && old !== undefined) changes.push(Math.abs(sum - old));
			if (!(sum > 0)) return;
			counted++;
			found[line.upright ? 'upright' : 'lying'].add(frame, off);
			found.size.add(frame, Math.abs(off));
			found.spread.add(frame, spread);
		});
	}
	const tier = engine.capabilities.tier;
	await engine.destroy();
	return {
		tier,
		pairs,
		lines: counted,
		/** The mean distance of the drawn lines from their places, in pixels right and down. */
		right: found.upright.mean(),
		down: found.lying.mean(),
		/** The mean size of that distance, line by line. */
		off: found.size.mean(),
		spread: found.spread.mean(),
		light: whole.mean(),
		/** The mean change of a line's light in one frame, as a share of a line's mean light. */
		change: mean(changes) / whole.mean(),
	};
});
