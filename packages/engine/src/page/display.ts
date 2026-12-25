// Measures the display's refresh period for a worker that draws. The page's frame callbacks follow
// the display in every browser, but Safari runs a worker's from a timer, which can call the worker
// more often than the display shows frames. The page measures the period from its own callbacks and
// writes it into the control block, and the worker holds its frames to it. Each callback only reads
// its timestamp, so the page's thread stays free.
//
// A GPU that falls behind slows the page's callbacks too: Chrome holds them while the page's frames
// wait on the GPU, in whole steps of the display's period, so a 60 Hz display reads 30, 20 or 15,
// and a software GPU holds them to the scene's own few frames a second. Taken as the display's, such
// a rate would be the calibration's target, which any preset holds, since the preset's own frames
// set it, and the worker would hold every frame to it. A rate that a busy GPU forces lies below the
// display's, and the GPU is busy for the whole of its period. So the page takes a reading below
// `UNLISTED_DISPLAY_FLOOR_HZ`, or slower than the rate it holds, only while the GPU keeps up: when no
// frame finished on the GPU while the page measured, or when their mean GPU delay fits in
// `KEPT_UP_PERCENT` of the reading's period. Every such reading takes the test, the held rate's own
// included, so a slow rate that came in once while the GPU did no work, or while other work slowed
// the page, cannot stay once the GPU holds the callbacks at it: the page then goes back to the last
// rate it held at or above the floor, or to the floor. A reading must also match a rate on the
// refresh meter's list of display rates, or lie above the floor, as a display off the list does,
// such as 85 or 170 Hz. Any other reading leaves the period measured last.

import { RefreshMeter } from '../render/refresh';
import { Slot } from '../shared/control';
import { gpuDelaySumMs, RefreshRate, RingSums, Role, SUM_RECORDS } from '../shared/metrics';

const MICROSECONDS_PER_SECOND = 1_000_000;
const MS_PER_SECOND = 1000;

/**
 * The rate below which every reading must pass the GPU's test, and that a reading off the refresh
 * meter's list of display rates must pass to count as a display. The displays that the list lacks
 * all run faster, and a busy GPU holds a 60 Hz display's callbacks to this rate and below.
 */
export const UNLISTED_DISPLAY_FLOOR_HZ = 60;

/**
 * The share of a slow reading's period, in percent, that the GPU's mean delay over the frames that
 * finished while the page measured may take, for the reading to count as the display's. A GPU that
 * holds the callbacks back is busy for the whole period, so its delay takes all of it or more.
 */
export const KEPT_UP_PERCENT = 50;

/**
 * The rate whose period the page writes after a reading of `hz`, or 0 to leave the period as it is.
 * `listed` says that `hz` matches the refresh meter's list. `heldHz` is the rate written last, or 0,
 * and `fastHz` the last rate written at or above `UNLISTED_DISPLAY_FLOOR_HZ`, or 0. `frames` finished
 * on the GPU in `gpuDelayMs` of delay in all while the page measured.
 */
export function nextDisplayRate(
	hz: number,
	listed: boolean,
	heldHz: number,
	fastHz: number,
	frames: number,
	gpuDelayMs: number,
): number {
	const keptUp = frames === 0 || gpuDelayMs * hz * 100 <= frames * MS_PER_SECOND * KEPT_UP_PERCENT;
	const display = listed || hz > UNLISTED_DISPLAY_FLOOR_HZ;
	const slow = hz < UNLISTED_DISPLAY_FLOOR_HZ || hz < heldHz;
	if (display && (keptUp || !slow)) return hz;
	// The GPU holds the callbacks at a slow rate, so a slow rate that the page holds came in for
	// another reason and is no display's.
	if (!keptUp && hz < UNLISTED_DISPLAY_FLOOR_HZ && heldHz > 0 && heldHz < UNLISTED_DISPLAY_FLOOR_HZ)
		return Math.max(fastHz, UNLISTED_DISPLAY_FLOOR_HZ);
	return 0;
}

/**
 * Writes the display's refresh period each time the page measures a rate that a display runs at,
 * and counts each reading, until the returned function stops it. `metrics` holds the GPU's finished frames, whose delay,
 * less the time that the news of each finish takes, tells a slower display from a GPU that holds
 * the callbacks back.
 */
export function watchDisplay(slots: Int32Array, metrics: ArrayBufferLike): () => void {
	const meter = new RefreshMeter();
	const finished = new RingSums(metrics, Role.Completion);
	const report = new RefreshRate(metrics);
	let running = true;
	/** The rate of the period written last, or 0 before the first. */
	let heldHz = 0;
	/** The last rate written at or above the floor, or 0 before one. */
	let fastHz = 0;
	const tick = (timestamp: number) => {
		if (!running) return;
		const hz = meter.tick(timestamp);
		if (hz !== undefined) {
			finished.add();
			const { sums } = finished;
			const next = nextDisplayRate(
				hz,
				meter.onDisplayRate,
				heldHz,
				fastHz,
				sums[SUM_RECORDS] as number,
				gpuDelaySumMs(sums, report.reportMs, MS_PER_SECOND / hz),
			);
			if (next > 0) {
				heldHz = next;
				if (next >= UNLISTED_DISPLAY_FLOOR_HZ) fastHz = next;
				Atomics.store(slots, Slot.DisplayInterval, Math.round(MICROSECONDS_PER_SECOND / next));
			}
			Atomics.add(slots, Slot.DisplayReadings, 1);
			finished.clear();
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
	return () => {
		running = false;
	};
}
