// The limits of the quality presets that the page raises on purpose, with `raiseLimits` of
// `createEngine` or `engine.raiseLimits`. A development build says once for each page which ones, since
// a raised limit takes away what the preset promises.

import { checkRaisedLimits, type DeviceCaps, type RaisedLimits } from '../quality/presets';
import { DEV } from '../shared/dev';

/** True once this page's warning came. Every engine of the page shares it. */
let told = false;

/**
 * The checked limits of `call`, for a device with `textureCapMiB`. `warn` takes a development build's
 * one warning for the page.
 */
export function raisedLimits(
	call: string,
	limits: unknown,
	{ textureCapMiB }: DeviceCaps,
	warn: (message: string) => void = (message) => console.warn(message),
): RaisedLimits | undefined {
	const raised = checkRaisedLimits(call, limits);
	if (DEV && !told && raised) {
		const named = Object.entries(raised).filter(([, value]) => value !== undefined);
		if (named.length > 0) {
			told = true;
			const list = named.map(([name, value]) => `${name} to ${value.toLocaleString('en-US')}`);
			const capped = textureCapMiB !== undefined && (raised.textureMemoryMiB ?? 0) > textureCapMiB;
			warn(
				`null3D: ${call} raises fixed limits of the quality presets: ${list.join(', ')}. Each number holds on every preset whose own is lower, so those presets no longer promise their speed or their memory. Measure the scene with engine.measure() on the weakest device that it serves.${capped ? ` This device still takes at most ${textureCapMiB} MiB of textures.` : ''}`,
			);
		}
	}
	return raised;
}

/** Lets the next raise warn again, for a test that stands for another page. */
export function forgetRaisedLimits(): void {
	told = false;
}
