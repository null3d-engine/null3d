// Whether a measurement of a running engine holds what a test page reads from it, or the page must
// measure again. It imports none of the engine's page code, so a unit test can load it.
import { SAMPLED_EVERY } from '../../../packages/engine/src/shared/metrics';

/** What a measurement says about its frames and their GPU times. */
interface MeasuredFrames {
	frames: number;
	gpuMs: { count: number } | null;
}

/**
 * True when `stats` holds a frame and does not miss the time of its only timed frame, on a device
 * whose GPU times frames when `timer` is true. A GPU time comes a few frames after its frame, so a
 * window with one timed frame can end before that time. With two timed frames or more, no time is a
 * fault of the timer, and the window shows it.
 */
export function windowIsWhole({ frames, gpuMs }: MeasuredFrames, timer: boolean): boolean {
	const oneTimed = frames >= SAMPLED_EVERY && frames < 2 * SAMPLED_EVERY;
	const late = timer && oneTimed && (gpuMs?.count ?? 0) === 0;
	return frames > 0 && !late;
}
