// The canvas's size for the engine's threads. The page writes the canvas size in device pixels and
// in CSS pixels, and the pixel ratio, into the control block whenever they or the pixel ratio cap
// change; the thread that owns the canvas applies the size at frame start, and the sketch reads the
// CSS size and the ratio for pointer positions and its viewport. A hidden page that shows again
// counts as a resume, so the sketch's next step counts no time.
//
// The size of the drawing buffer never passes the largest that the GPU path draws into, nor the
// quality preset's limit on the canvas's pixels. A larger canvas draws at a lower pixel ratio, which
// the page writes as the ratio, so the sketch still maps pointer positions to the buffer. A
// development build says so at the first canvas that the preset's limit cuts.

import {
	limitWarning,
	presetLimit,
	type QualityPreset,
	type QualitySettings,
	type RaisedLimits,
} from '../quality/presets';
import { controlViews, Slot } from '../shared/control';
import { DEV } from '../shared/dev';

/**
 * The preset, and its settings that hold the drawing buffer: the pixel ratio, and the pixels in all.
 */
export interface CanvasCaps {
	readonly preset: QualityPreset;
	readonly settings: Readonly<Pick<QualitySettings, 'maxPixelRatio' | 'maxPixels'>>;
	/** The limits that the page raised. */
	readonly raised?: RaisedLimits;
}

export interface CanvasWatch {
	/** Starts or stops watching. Starting writes the canvas's current size. */
	listen(on: boolean): void;
	/**
	 * Holds the canvas to `caps` from now on. A new cap writes the size again while watching.
	 */
	setCaps(caps: CanvasCaps): void;
	/** The pixels that the canvas would hold without the limit on its pixels. */
	readonly askedPixels: number;
}

type DevicePixels = { width: number; height: number };

/**
 * The drawing buffer's size and pixel ratio for a canvas of `cssWidth` by `cssHeight` CSS pixels, at
 * the page's `pageRatio` capped at `cap`, within `maxSize` on each side and `maxPixels` pixels in
 * all. The browser's device-pixel box gives the exact size where the ratio is the page's own, which
 * avoids a rounding step. It must agree with the CSS size times the ratio, within that rounding: Chrome under a test runner's ratio
 * emulation reports the screen's own device pixels, twice the size on a high-density screen, while
 * the page's ratio says 1. Such a box would draw four times the pixels and pass the cap.
 */
export function canvasPixels(
	cssWidth: number,
	cssHeight: number,
	pageRatio: number,
	cap: number,
	devicePixels: DevicePixels | undefined,
	maxSize: number,
	maxPixels: number,
): { width: number; height: number; ratio: number } {
	const ratio = Math.min(pageRatio, cap);
	let width = Math.round(cssWidth * ratio);
	let height = Math.round(cssHeight * ratio);
	if (
		devicePixels &&
		ratio === pageRatio &&
		Math.abs(devicePixels.width - cssWidth * ratio) <= 1 &&
		Math.abs(devicePixels.height - cssHeight * ratio) <= 1
	) {
		width = devicePixels.width;
		height = devicePixels.height;
	}
	const area = width * height;
	const limited = area > maxPixels;
	const fit = Math.min(
		1,
		maxSize / Math.max(width, height),
		limited ? Math.sqrt(maxPixels / area) : 1,
	);
	// A side rounds down where the pixels have a limit, so the two sides never pass it together.
	const round = limited ? Math.floor : Math.round;
	return {
		width: Math.max(1, round(width * fit)),
		height: Math.max(1, round(height * fit)),
		ratio: ratio * fit,
	};
}

/**
 * Fixes the CSS width or height of a canvas where it follows the size of the drawing buffer, as it
 * does on a canvas that no CSS sizes. The engine sizes the buffer to the CSS size times the pixel
 * ratio, so such a canvas would grow by that ratio at each resize, until the GPU could not draw
 * into it. The test doubles the buffer for a moment, which keeps its shape: a side whose CSS size
 * changes follows the buffer, and keeps the size it had. Call it before the canvas has a context.
 */
function fixSelfSizedCanvas(canvas: HTMLCanvasElement): void {
	const style = getComputedStyle(canvas);
	const cssWidth = style.width;
	const cssHeight = style.height;
	const { width, height } = canvas;
	canvas.width = Math.max(1, width) * 2;
	canvas.height = Math.max(1, height) * 2;
	const followsWidth = style.width !== cssWidth;
	const followsHeight = style.height !== cssHeight;
	canvas.width = width;
	canvas.height = height;
	if (followsWidth) canvas.style.width = cssWidth;
	if (followsHeight) canvas.style.height = cssHeight;
}

/**
 * Watches the canvas's size and the page's visibility, and writes them into the control block.
 * `maxSize` is the largest width and height of a drawing buffer that the GPU path draws into. With
 * `fixSize`, it first fixes the CSS size of a canvas that no CSS sizes; only a canvas that no engine
 * has used needs it. `warn` takes a development build's one warning of a canvas that the pixel limit
 * cuts.
 */
export function watchCanvas(
	canvas: HTMLCanvasElement,
	control: ArrayBufferLike,
	caps: CanvasCaps,
	maxSize: number,
	fixSize = true,
	warn: (message: string) => void = (message) => console.warn(message),
): CanvasWatch {
	const { slots, slotFloats } = controlViews(control);
	if (fixSize) fixSelfSizedCanvas(canvas);
	let {
		preset,
		settings: { maxPixelRatio: cap, maxPixels: pixelCap },
		raised,
	} = caps;
	/** The sizes of the last write, which a new cap writes again. */
	let last: { cssWidth: number; cssHeight: number; devicePixels?: DevicePixels } | undefined;

	let asked = 0;
	let warned = false;
	const writeSize = (cssWidth: number, cssHeight: number, devicePixels?: DevicePixels) => {
		last = { cssWidth, cssHeight, devicePixels };
		const pageRatio = globalThis.devicePixelRatio ?? 1;
		const within = (limit: number) =>
			canvasPixels(cssWidth, cssHeight, pageRatio, cap, devicePixels, maxSize, limit);
		const pixels = within(pixelCap);
		const free = within(Number.POSITIVE_INFINITY);
		asked = free.width * free.height;
		if (DEV && !warned && asked > pixelCap) {
			warned = true;
			// A heavier preset changes nothing where the page itself asked for less.
			const more =
				pixelCap < presetLimit('maxPixels', preset, { raised })
					? "The page's own maxPixels sets it, so a larger value"
					: "A heavier preset or the page's raiseLimits option";
			warn(
				limitWarning(
					'maxPixels',
					`the canvas asks for ${free.width} x ${free.height} pixels, past the limit of ${pixelCap.toLocaleString('en-US')}, so it draws ${pixels.width} x ${pixels.height} and looks less sharp. ${more} draws more pixels, and a smaller canvas draws all of its own`,
				),
			);
		}
		slotFloats[Slot.CanvasCssWidth] = cssWidth;
		slotFloats[Slot.CanvasCssHeight] = cssHeight;
		slotFloats[Slot.PixelRatio] = pixels.ratio;
		Atomics.store(slots, Slot.CanvasWidth, pixels.width);
		Atomics.store(slots, Slot.CanvasHeight, pixels.height);
		Atomics.add(slots, Slot.ResizeSerial, 1);
	};
	const observer = new ResizeObserver((entries) => {
		for (const entry of entries) {
			const device = entry.devicePixelContentBoxSize?.[0];
			writeSize(
				entry.contentRect.width,
				entry.contentRect.height,
				device ? { width: device.inlineSize, height: device.blockSize } : undefined,
			);
		}
	});
	const writeCurrentSize = () => {
		const current = canvas.getBoundingClientRect();
		writeSize(current.width, current.height);
	};
	// Without the device-pixel box, a new pixel ratio with the same CSS size, as when the window
	// moves to another screen, reaches no resize observer. A query for the current ratio notices it.
	let ratioQuery: MediaQueryList | undefined;
	const onRatioChange = () => {
		watchRatio();
		writeCurrentSize();
	};
	const watchRatio = () => {
		ratioQuery?.removeEventListener('change', onRatioChange);
		ratioQuery = matchMedia(`(resolution: ${globalThis.devicePixelRatio ?? 1}dppx)`);
		ratioQuery.addEventListener('change', onRatioChange);
	};
	const onVisibility = () => {
		Atomics.store(slots, Slot.Hidden, document.hidden ? 1 : 0);
		if (!document.hidden) Atomics.add(slots, Slot.Resumes, 1);
	};

	let listening = false;
	return {
		get askedPixels() {
			return asked;
		},
		listen(on) {
			if (on === listening) return;
			listening = on;
			if (on) {
				writeCurrentSize();
				try {
					observer.observe(canvas, { box: 'device-pixel-content-box' });
				} catch {
					observer.observe(canvas);
					watchRatio();
				}
				Atomics.store(slots, Slot.Hidden, document.hidden ? 1 : 0);
				document.addEventListener('visibilitychange', onVisibility);
			} else {
				observer.disconnect();
				ratioQuery?.removeEventListener('change', onRatioChange);
				ratioQuery = undefined;
				document.removeEventListener('visibilitychange', onVisibility);
			}
		},
		setCaps(next) {
			const { maxPixelRatio, maxPixels } = next.settings;
			({ preset, raised } = next);
			if (maxPixelRatio === cap && maxPixels === pixelCap) return;
			cap = maxPixelRatio;
			pixelCap = maxPixels;
			if (listening && last) writeSize(last.cssWidth, last.cssHeight, last.devicePixels);
		},
	};
}
