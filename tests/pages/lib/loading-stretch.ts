// The loading stretch of a device page: the time from the first frame until the scene settles,
// measured in short windows, so a pause while the scene still loads, such as a long compile, shows
// in the figures.

/** A frame of a window whose interval broke the threshold. */
export interface LoadingFrame {
	/** The frame's time from the window's first frame, in ms. */
	readonly atMs: number;
	readonly intervalMs: number;
}

/** One window of the loading stretch. */
export interface LoadingWindow {
	/** When the window opened, in ms on the page's clock. */
	readonly fromMs: number;
	readonly frames: number;
	readonly seconds: number;
	/** The window's frame intervals' percentiles, as the engine's measure gives them. */
	readonly intervalMs: unknown;
	/** Each frame slower than the threshold. */
	readonly slow: readonly LoadingFrame[] | undefined;
}

/** The loading stretch, and how the scene's settling ended. */
export interface LoadingStretch {
	/** True once the scene settled; false when its settling failed or the wait ran out. */
	readonly settled: boolean;
	/** When the scene settled, in ms on the page's clock. */
	readonly settledMs: number | undefined;
	/** When the stretch began, in ms on the page's clock. */
	readonly fromMs: number;
	readonly windows: readonly LoadingWindow[];
}

/** The part of the engine's measure that the stretch reads. */
export interface MeasuredWindow {
	readonly frames: number;
	readonly seconds: number;
	readonly intervalMs: unknown;
	readonly slow?: readonly { readonly atMs: number; readonly intervalMs: number }[];
}

export interface LoadingOptions {
	/** The longest wait for the scene to settle, in ms. */
	readonly waitMs: number;
	/** Each window's length, in seconds. */
	readonly windowSeconds: number;
	/** The interval in ms past which a frame of a window is listed. */
	readonly slowMs: number;
	/** False to wait for the settling alone, with no window. */
	readonly measure: boolean;
	/** The page's clock in ms. */
	readonly now?: () => number;
}

/**
 * Waits for `settled` for at most the given time, measuring windows one after another meanwhile.
 * The windows stop as soon as the settling ends, whether it succeeded or failed.
 */
export async function measureLoading(
	settled: Promise<unknown>,
	measure: (seconds: number, options: { slowMs: number }) => Promise<MeasuredWindow>,
	options: LoadingOptions,
): Promise<LoadingStretch> {
	const now = options.now ?? (() => performance.now());
	let ended = false;
	let settledMs: number | undefined;
	const outcome = settled.then(
		() => {
			settledMs = now();
			ended = true;
			return true;
		},
		() => {
			ended = true;
			return false;
		},
	);
	const fromMs = now();
	const windows: LoadingWindow[] = [];
	while (options.measure && !ended && now() - fromMs < options.waitMs) {
		const openedMs = Math.round(now());
		const measured = await measure(options.windowSeconds, { slowMs: options.slowMs });
		windows.push({
			fromMs: openedMs,
			frames: measured.frames,
			seconds: measured.seconds,
			intervalMs: measured.intervalMs,
			slow: measured.slow?.map((frame) => ({
				atMs: Math.round(frame.atMs),
				intervalMs: Math.round(frame.intervalMs),
			})),
		});
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const ranOut = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), Math.max(0, options.waitMs - (now() - fromMs)));
	});
	try {
		return { settled: await Promise.race([outcome, ranOut]), settledMs, fromMs, windows };
	} finally {
		clearTimeout(timer);
	}
}
