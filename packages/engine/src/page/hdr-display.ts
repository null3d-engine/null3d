// Light brighter than white on an HDR screen: whether the canvas shows it, and how bright it goes.
// WebGPU's canvas holds such light in 16-bit floats with the browser's extended tone mapping, which
// maps white to the screen's white and shows the values above it. No browser gives a WebGL2 canvas
// the same, so that path draws the picture of every other screen.
import type { Tier } from '../render/renderer';

/**
 * The options of an HDR screen, as `createEngine({ hdrDisplay })` takes them.
 *
 * @category api/engine
 */
export interface HdrDisplayOptions {
	/**
	 * How bright the brightest light shows, as a multiple of the screen's white, from 1 to 16. The
	 * browser stops at what the screen shows. The default is 4.
	 */
	brightest?: number;
}

/** The brightest light without a value of the page's own, as a multiple of white. */
export const DEFAULT_BRIGHTEST = 4;
/** The most that a page may ask for: the brightest value that an HDR screen's own white leaves. */
const MOST_BRIGHTEST = 16;

/**
 * The brightest linear value that the canvas shows, where 1 is white, from the page's option and
 * the `?hdr-display=` switch. It is 1, which leaves the canvas as it is, without the option, on a
 * path or a browser whose canvas shows no brighter light, on the 8-bit path, and where the screen
 * is no HDR screen. The switch's `on` draws for an HDR screen on any screen, for a test.
 */
export function displayBrightest(
	option: boolean | HdrDisplayOptions | undefined,
	wanted: boolean | undefined,
	device: { tier: Tier; hdr: boolean; extended: boolean; screen: () => boolean },
): number {
	if (wanted === false || (wanted === undefined && !option)) return 1;
	if (device.tier !== 'webgpu' || !device.hdr || !device.extended) return 1;
	if (wanted !== true && !device.screen()) return 1;
	const asked = typeof option === 'object' ? option?.brightest : undefined;
	if (typeof asked !== 'number' || !Number.isFinite(asked)) return DEFAULT_BRIGHTEST;
	return Math.min(Math.max(asked, 1), MOST_BRIGHTEST);
}

/** True when the page shows on an HDR screen now. */
export function onHdrScreen(): boolean {
	return globalThis.matchMedia?.('(dynamic-range: high)').matches ?? false;
}
