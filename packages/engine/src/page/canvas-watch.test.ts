import { afterEach, describe, expect, test } from 'bun:test';
import { presetLimit, type QualityPreset } from '../quality/presets';
import { controlViews, createControlBuffer, Slot } from '../shared/control';
import { type CanvasCaps, canvasPixels, watchCanvas } from './canvas-watch';

/** No limit on the canvas's pixels. */
const NONE = Number.POSITIVE_INFINITY;

describe('canvasPixels', () => {
	test('takes the device-pixel box where it agrees with the ratio', () => {
		expect(canvasPixels(960.5, 540.25, 2, 2, { width: 1921, height: 1080 }, 8192, NONE)).toEqual({
			width: 1921,
			height: 1080,
			ratio: 2,
		});
	});

	test('keeps the CSS size times the ratio where the box reports more device pixels', () => {
		// A test runner's ratio emulation on a high-density screen: the page says 1, the box twice.
		expect(canvasPixels(1920, 1080, 1, 1, { width: 3840, height: 2160 }, 8192, NONE)).toEqual({
			width: 1920,
			height: 1080,
			ratio: 1,
		});
	});

	test('keeps the CSS size times the ratio where the box reports fewer device pixels', () => {
		// Headless Chrome under an emulated ratio of 2 without a forced screen ratio: the box stays
		// at one device pixel per CSS pixel.
		expect(canvasPixels(1280, 720, 2, 4, { width: 1280, height: 720 }, 8192, NONE)).toEqual({
			width: 2560,
			height: 1440,
			ratio: 2,
		});
	});

	test('caps the ratio and ignores the box below the page ratio', () => {
		expect(canvasPixels(960, 540, 2, 1, { width: 1920, height: 1080 }, 8192, NONE)).toEqual({
			width: 960,
			height: 540,
			ratio: 1,
		});
	});

	test('fits the largest side within the most that the GPU path draws', () => {
		expect(canvasPixels(4000, 1000, 1, 1, undefined, 2000, NONE)).toEqual({
			width: 2000,
			height: 500,
			ratio: 0.5,
		});
	});

	test('draws at a lower ratio past the pixel limit, in the same shape', () => {
		const limit = 3840 * 2160;
		const size = canvasPixels(3840, 2160, 2, 2, { width: 7680, height: 4320 }, 16_384, limit);
		expect(size).toEqual({ width: 3840, height: 2160, ratio: 1 });
		// Sides that do not divide evenly round down, so the canvas never passes the limit.
		for (const [width, height] of [
			[3001, 1999],
			[5000, 333],
			[777, 2999],
		] as const) {
			const cut = canvasPixels(width, height, 2, 2, undefined, 16_384, 1_000_000);
			expect(cut.width * cut.height).toBeLessThanOrEqual(1_000_000);
			expect(cut.width * cut.height).toBeGreaterThan(990_000);
			expect(cut.width / cut.height).toBeCloseTo(width / height, 1);
		}
	});

	test('leaves a canvas at or below the pixel limit as it is', () => {
		const box = { width: 3840, height: 2160 };
		const size = canvasPixels(1920, 1080, 2, 2, box, 8192, 3840 * 2160);
		expect(size).toEqual({ ...box, ratio: 2 });
	});
});

describe('watchCanvas', () => {
	const kept = {
		ResizeObserver: globalThis.ResizeObserver,
		document: globalThis.document,
	};
	afterEach(() => {
		Object.assign(globalThis, kept);
	});

	/** A page with a canvas of 2,000 x 1,000 CSS pixels. */
	const page = () => {
		Object.assign(globalThis, {
			ResizeObserver: class {
				observe() {}
				disconnect() {}
			},
			document: { hidden: false, addEventListener() {}, removeEventListener() {} },
		});
		const canvas = {
			getBoundingClientRect: () => ({ width: 2000, height: 1000 }),
		} as HTMLCanvasElement;
		return { canvas, control: createControlBuffer(false) };
	};

	/** The caps of a page on High that asks for `maxPixels`, at one device pixel per CSS pixel. */
	const caps = (maxPixels: number, preset: QualityPreset = 'high'): CanvasCaps => ({
		preset,
		settings: { maxPixelRatio: 1, maxPixels },
	});

	test('holds the canvas to the pixel limit from the start and after a change of it', () => {
		const { canvas, control } = page();
		const { slots } = controlViews(control);
		const size = () => [slots[Slot.CanvasWidth], slots[Slot.CanvasHeight]];
		const told: string[] = [];
		const watch = watchCanvas(canvas, control, caps(500_000), 8192, false, (text) =>
			told.push(text),
		);
		watch.listen(true);
		expect(size()).toEqual([1000, 500]);
		expect(watch.askedPixels).toBe(2_000_000);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain('asks for 2000 x 1000 pixels, past the limit of 500,000');
		expect(told[0]).toContain('draws 1000 x 500');
		expect(told[0]).toContain('maxPixels');
		watch.setCaps(caps(125_000));
		expect(size()).toEqual([500, 250]);
		watch.setCaps(caps(NONE, 'ultra'));
		expect(size()).toEqual([2000, 1000]);
		expect(watch.askedPixels).toBe(2_000_000);
		expect(told).toHaveLength(1);
		watch.listen(false);
	});

	test("names a heavier preset for the preset's own limit, and the page's value where that cuts", () => {
		/** The warning for a canvas of `width` CSS pixels a side, after a start on `from` and `to`. */
		const told = (width: number, from: CanvasCaps, to = from) => {
			const { control } = page();
			const canvas = {
				getBoundingClientRect: () => ({ width, height: width }),
			} as HTMLCanvasElement;
			const texts: string[] = [];
			const watch = watchCanvas(canvas, control, from, 65_536, false, (text) => texts.push(text));
			watch.listen(true);
			watch.setCaps(to);
			expect(texts).toHaveLength(1);
			return texts[0] as string;
		};
		const high = presetLimit('maxPixels', 'high');
		const own = "The page's own maxPixels sets it";
		const heavier = 'A heavier preset';
		expect(told(10_000, caps(high))).toContain(heavier);
		expect(told(10_000, caps(high))).not.toContain(own);
		expect(told(10_000, caps(high - 1))).toContain(own);
		expect(told(10_000, caps(high - 1))).not.toContain(heavier);
		expect(told(2000, caps(500_000, 'ultra'))).toContain(own);
		// The preset that a change brings counts, not the one of the start.
		const low = presetLimit('maxPixels', 'low');
		const side = Math.ceil(Math.sqrt(low)) + 100;
		expect(told(side, caps(high), caps(low, 'low'))).toContain(heavier);
		expect(told(side, caps(low, 'low'))).toContain(heavier);
		expect(told(side, caps(NONE, 'ultra'), caps(low, 'medium'))).toContain(own);
		// A limit that the page raised is no value of its own, and one below it is.
		const raised = { maxPixels: high + 1000 };
		expect(told(10_000, { ...caps(high + 1000), raised })).toContain(heavier);
		expect(told(10_000, { ...caps(high + 1000), raised })).toContain('raiseLimits option');
		expect(told(10_000, { ...caps(high + 999), raised })).toContain(own);
		expect(told(10_000, caps(NONE, 'ultra'), { ...caps(high), raised })).toContain(own);
	});

	test('says nothing of a canvas within the pixel limit, nor of one that the GPU path makes smaller', () => {
		const { control, canvas } = page();
		const told: string[] = [];
		const watch = watchCanvas(canvas, control, caps(2_000_000), 1500, false, (text) =>
			told.push(text),
		);
		watch.listen(true);
		const { slots } = controlViews(control);
		expect(slots[Slot.CanvasWidth]).toBe(1500);
		expect(told).toEqual([]);
	});
});
