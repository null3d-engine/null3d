// Puts the app's benchmark result into the shape that the runner's results file uses. The app's
// own object is kept as it came; this module only fills the fields that every result must have,
// and accepts a few common names for each so that an app's choice of key does not lose a figure.

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

const firstNumber = (object, keys) => {
	for (const key of keys) if (isNumber(object?.[key])) return object[key];
	return undefined;
};

const firstText = (object, keys) => {
	for (const key of keys) {
		const value = object?.[key];
		if (typeof value === 'string' && value !== '') return value;
	}
	return undefined;
};

/** A percentile key as p50, p95 or p99.9, or undefined when the key is not a percentile. */
function percentileName(key) {
	const name = String(key)
		.toLowerCase()
		.replace(/[\s_-]/g, '');
	if (name === 'median' || name === 'medianms') return 'p50';
	const match =
		/^(?:p|percentile)(\d+(?:\.\d+)?)(?:ms|milliseconds?)?$/.exec(name) ??
		/^(\d+(?:\.\d+)?)(?:st|nd|rd|th)?(?:percentile)?(?:ms|milliseconds?)?$/.exec(name);
	return match ? `p${match[1]}` : undefined;
}

/** The percentile figures from a nested object, a flat set of keys, or both. */
export function percentilesOf(raw) {
	const found = {};
	const sources = [raw?.percentiles, raw?.percentile, raw];
	for (const source of sources) {
		if (!source || typeof source !== 'object') continue;
		for (const [key, value] of Object.entries(source)) {
			const name = percentileName(key);
			if (name && isNumber(value) && found[name] === undefined) found[name] = value;
		}
	}
	return found;
}

/**
 * The fields that the runner reports: the runtime, the commit, the frame count, the percentiles
 * and the unit. A field that the app did not give is null, and the app's object stays in `raw`.
 */
export function normalizeResult(raw) {
	return {
		runtime:
			firstText(raw, ['runtime', 'engine', 'runtimeName', 'runtime_name', 'jsEngine']) ?? null,
		commit:
			firstText(raw, ['commit', 'gitCommit', 'git_commit', 'revision', 'sha', 'gitSha']) ?? null,
		frames:
			firstNumber(raw, [
				'frames',
				'frameCount',
				'frame_count',
				'framesRun',
				'frames_run',
				'frameTotal',
				'samples',
			]) ?? null,
		percentiles: percentilesOf(raw),
		unit: firstText(raw, ['unit', 'units']) ?? 'ms',
	};
}
