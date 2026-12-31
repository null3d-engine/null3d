// Draws readers of the wind over the presets that `?presets=` names in turn, each of which makes the
// wind's grid again, and reads each preset's picture. Then the sketch shoves the air at the readers,
// and the page reads pictures until both readings have moved by more than `?still=`. `?readers=`
// picks the plants or the water.
//
// A reading holds two numbers. For the plants, they say where the leaning tip of the strip and the
// middle of the grass stand across the picture, in pixels. For the water, they say how strong its
// crests look in the left and the right half of the picture.
import { createEngine, type QualityPreset } from '@null3d/engine';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
const presets = (params.get('presets') ?? 'high,medium').split(',') as QualityPreset[];

interface Picture {
	readonly pixels: Uint8Array;
	readonly width: number;
	readonly height: number;
}

type Reading = [number, number];

/** The longest that the page waits for a push to move the readings, in ms. */
const PUSH_MS = 10_000;

/** The mean column of the lit pixels from column `from` up to `to`, or NaN for none. */
function middle({ pixels, width, height }: Picture, from: number, to: number): number {
	let sum = 0;
	let count = 0;
	for (let y = 0; y < height; y++)
		for (let x = from; x < to; x++) {
			if ((pixels[(y * width + x) * 4 + 1] as number) < 24) continue;
			sum += x;
			count++;
		}
	return sum / count;
}

/** The furthest column of the lit pixels from column `from` up to `to`, or NaN for none. */
function furthest({ pixels, width, height }: Picture, from: number, to: number): number {
	for (let x = to - 1; x >= from; x--)
		for (let y = 0; y < height; y++)
			if ((pixels[(y * width + x) * 4 + 1] as number) >= 24) return x;
	return Number.NaN;
}

/** Where the strip's leaning tip and the middle of the grass stand across the picture. */
function plants(picture: Picture): Reading {
	const half = Math.floor(picture.width / 2);
	return [furthest(picture, 0, half), middle(picture, half, picture.width)];
}

/** How far the brightness of each half of the water stands from its mean, in hundredths of it. */
function water({ pixels, width, height }: Picture): Reading {
	const half = Math.floor(width / 2);
	const contrast = (from: number) => {
		let [sum, squares] = [0, 0];
		for (let y = 0; y < height; y++)
			for (let x = from; x < from + half; x++) {
				const green = pixels[(y * width + x) * 4 + 1] as number;
				sum += green;
				squares += green * green;
			}
		const count = half * height;
		return (100 * Math.sqrt(Math.max(0, count * squares - sum * sum))) / sum;
	};
	return [contrast(0), contrast(half)];
}

run('wind-preset', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/wind-preset-sketch.ts', import.meta.url);
	sketch.search = `?readers=${params.get('readers') ?? 'plants'}`;
	const engine = await createEngine({
		canvas,
		sketch,
		preset: presets[0],
		maxPixelRatio: 1,
		antialias: 'none',
		gpuOcclusion: false,
	});
	await engine.sceneBuilt;
	const read = params.get('readers') === 'water' ? water : plants;
	/** Reads a picture, and another while a reader is not in it yet. */
	const reading = async (): Promise<Reading> => {
		for (;;) {
			const next = read(await engine.captureFrame());
			progress(`read ${next.map((value) => value.toFixed(1)).join(' and ')}`);
			if (next.every(Number.isFinite)) return next;
		}
	};
	let answered: (data: unknown) => void = () => {};
	engine.onSketchMessage((name, data) => {
		if (name === 'ready') answered(data);
	});
	const ask = (name: string, data: unknown) => {
		const answer = new Promise<unknown>((resolve) => {
			answered = resolve;
		});
		engine.postToSketch(name, data);
		return answer;
	};
	const readings = [await reading()];
	const changes: unknown[] = [];
	for (const preset of presets.slice(1)) {
		changes.push(await ask('set-preset', preset));
		readings.push(await reading());
	}
	// How much air a frame runs differs with the GPU's speed, so the pictures say when the push is in.
	// It reads frames until both readers have moved further than `pushed` from the first reading.
	const pushedBy = Number(params.get('pushed') ?? 2);
	const first = readings[0] as Reading;
	engine.postToSketch('push', {});
	const end = performance.now() + PUSH_MS;
	let pushed: Reading;
	do pushed = await reading();
	while (
		pushed.some((value, k) => Math.abs(value - (first[k] as number)) <= pushedBy) &&
		performance.now() < end
	);
	// The grid takes the push in over a second or more. Once both readers have moved, let it settle
	// and then average readings across a few seconds, which covers a full swing of the plants'
	// sway, so the flutter sets no figure on its own.
	const isWater = params.get('readers') === 'water';
	if (!pushed.some((value, k) => Math.abs(value - (first[k] as number)) <= pushedBy)) {
		if (!isWater) await new Promise((resolve) => setTimeout(resolve, 2500));
		const until = performance.now() + (isWater ? 1000 : 4000);
		let [sum0, sum1] = [0, 0];
		let count = 0;
		for (;;) {
			const next = await reading();
			sum0 += next[0];
			sum1 += next[1];
			count++;
			if (performance.now() >= until) break;
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		pushed = [sum0 / count, sum1 / count];
	}
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, readings, changes, pushed };
});
