// Measures the display's refresh rate from the times of frame callbacks. The browser calls them once
// per refresh, so most intervals are the refresh period, jittering around it; the rarer longer ones
// come from a busy thread and skip whole refreshes. The meter first averages the intervals near the
// median. When the intervals follow each other, it then splits them into runs that each end within
// a small share of a period of a whole number of periods, and divides their time by the periods they
// span. A late callback's long interval and the shorter ones after it then join one run, so the
// jitter cancels out; a reading that dropped the long ones alone would read the display fast. An
// interval of another length, from a display that switched its rate or a thread that draws slower
// than its display, joins no run that ends on the period and drops out. It keeps intervals in whole
// microseconds, so the work it does once per sample set, too rarely for the browser to optimize,
// makes no number objects. Safari runs a worker's frame callbacks from a timer instead, whose rate
// matches no display's, and the meter says when that is so. A meter can also take chosen intervals
// alone, such as those that follow a callback that drew nothing, and only averages those.

/** Callback intervals a meter keeps unless it is given another count. */
const SAMPLES = 32;
/** Intervals within a fifth of the median count toward the first average; the rest are outliers. */
const NEAR_MEDIAN_DIVISOR = 5;
/**
 * A run of intervals ends on the period when its time lies within this share of a period, in
 * percent, of a whole number of periods. It is narrower than a late callback's jitter, so a late
 * interval joins the early ones after it, and than the gap between two display rates that a screen
 * switches between, so an interval of the other rate never ends a run.
 */
const ON_PERIOD_PERCENT = 15;
/** The most intervals a run joins before the meter drops them as off the period. */
const LONGEST_RUN = 4;
/** The longest interval the meter keeps, in microseconds: longer ones are pauses, not refreshes. */
const LONGEST_INTERVAL = 1_000_000;
/** Refresh rates that displays run at; a measurement this close to one reports that rate. */
const DISPLAY_RATES = [24, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240, 360];
const SNAP_SHARE = 0.03;
const MICROSECONDS_PER_SECOND = 1_000_000;
/** For each display rate, the shortest and the longest mean interval, in microseconds, that snap to it. */
const SNAP_SHORTEST = Int32Array.from(DISPLAY_RATES, (rate) =>
	Math.ceil(MICROSECONDS_PER_SECOND / (rate * (1 + SNAP_SHARE))),
);
const SNAP_LONGEST = Int32Array.from(DISPLAY_RATES, (rate) =>
	Math.floor(MICROSECONDS_PER_SECOND / (rate * (1 - SNAP_SHARE))),
);

/**
 * The display rate within a few percent of the rate that `count` intervals of `sum` microseconds in
 * all measure, or 0 when no display runs near that rate. The comparisons use whole numbers only.
 */
function displayRateNear(sum: number, count: number): number {
	// Index loops, as in `tick`: an iterator would allocate on every call.
	for (let k = 0; k < DISPLAY_RATES.length; k++) {
		const shortest = (SNAP_SHORTEST[k] as number) * count;
		const longest = (SNAP_LONGEST[k] as number) * count;
		if (sum >= shortest && sum <= longest) return DISPLAY_RATES[k] as number;
	}
	return 0;
}

/**
 * The display rate within a few percent of the rate that `count` intervals of `sum` microseconds in
 * all measure, or that rate rounded.
 */
export function snapMeanInterval(sum: number, count: number): number {
	return displayRateNear(sum, count) || Math.round((MICROSECONDS_PER_SECOND * count) / sum);
}

export class RefreshMeter {
	/** Intervals between callbacks, in whole microseconds. */
	private readonly intervals: Int32Array;
	private readonly sorted: Int32Array;
	/** The time, in microseconds, and the count of the periods that the last pass of runs found. */
	private readonly periods = new Int32Array(2);
	private count = 0;
	/**
	 * The last callback's timestamp, or -1 before the first. It lives in a typed array: some
	 * browsers make a new object for each fraction stored in a property.
	 */
	private readonly last = Float64Array.of(-1);
	private matched = true;

	/** `samples` is how many intervals each measurement takes. */
	constructor(private readonly samples = SAMPLES) {
		this.intervals = new Int32Array(samples);
		this.sorted = new Int32Array(samples);
	}

	/**
	 * False when the last measurement matched no display's rate, as the callbacks of a timer do;
	 * true before the first measurement.
	 */
	get onDisplayRate(): boolean {
		return this.matched;
	}

	/**
	 * Adds a frame callback's timestamp; returns the refresh rate each time the samples fill up. It
	 * runs every frame, so it stores the interval itself: a fraction passed to a call that the
	 * browser does not inline becomes a number object.
	 */
	tick(timestamp: number): number | undefined {
		const last = this.last[0] as number;
		this.last[0] = timestamp;
		if (last < 0 || timestamp <= last) return undefined;
		this.intervals[this.count++ % this.samples] = Math.min(
			Math.round((timestamp - last) * 1000),
			LONGEST_INTERVAL,
		);
		return this.measure(true);
	}

	/**
	 * Adds an interval between two callbacks, in ms, that need not follow the last one added;
	 * returns the refresh rate each time the samples fill up.
	 */
	add(ms: number): number | undefined {
		this.intervals[this.count++ % this.samples] = Math.min(Math.round(ms * 1000), LONGEST_INTERVAL);
		return this.measure(false);
	}

	/**
	 * The refresh rate of the samples once they fill up, or undefined until then. `consecutive`
	 * says that each interval follows the one before it.
	 */
	private measure(consecutive: boolean): number | undefined {
		const { samples, sorted, periods } = this;
		if (this.count % samples !== 0) return undefined;
		sorted.set(this.intervals);
		sorted.sort();
		const median = sorted[samples >> 1] as number;
		let sum = 0;
		let near = 0;
		for (let k = 0; k < samples; k++) {
			const interval = sorted[k] as number;
			if (Math.abs(interval - median) * NEAR_MEDIAN_DIVISOR > median) continue;
			sum += interval;
			near++;
		}
		if (near === 0 || sum === 0) return undefined;
		if (consecutive) {
			// The first pass counts periods of the average; the second, of the first pass's period.
			this.countPeriods(sum, near);
			if ((periods[1] as number) > 0) this.countPeriods(periods[0] as number, periods[1] as number);
			if ((periods[1] as number) > 0) {
				sum = periods[0] as number;
				near = periods[1] as number;
			}
		}
		const display = displayRateNear(sum, near);
		this.matched = display !== 0;
		return display || Math.round((MICROSECONDS_PER_SECOND * near) / sum);
	}

	/**
	 * Splits the samples, in the order they came, into runs that each end on a whole number of
	 * periods of `periodSum / periodCount` microseconds. It stores the time of the runs that do in
	 * the first entry of `periods`, and the periods they span in the second.
	 */
	private countPeriods(periodSum: number, periodCount: number): void {
		const { intervals, periods } = this;
		let time = 0;
		let count = 0;
		let runTime = 0;
		let runPeriods = 0;
		let runLength = 0;
		// The run's time less its periods, scaled by the period's count to stay in whole numbers.
		let offset = 0;
		for (let k = 0; k < this.samples; k++) {
			const interval = intervals[k] as number;
			runTime += interval;
			runLength++;
			offset += interval * periodCount;
			while (offset * 2 > periodSum) {
				offset -= periodSum;
				runPeriods++;
			}
			if (runPeriods > 0 && Math.abs(offset) * 100 <= periodSum * ON_PERIOD_PERCENT) {
				time += runTime;
				count += runPeriods;
			} else if (runLength < LONGEST_RUN) continue;
			runTime = 0;
			runPeriods = 0;
			runLength = 0;
			offset = 0;
		}
		periods[0] = time;
		periods[1] = count;
	}
}
