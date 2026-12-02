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

/** The benchmark modes, in the order that one app launch runs them. */
export const MODE_KEYS = ['js', 'nativeHook', 'nativeObjects', 'nativePacked'];

/** The names that a mode may use for itself in its own `mode` or `variant` field. */
const MODE_NAMES = {
	js: 'js',
	'js-only': 'js',
	javascript: 'js',
	native: 'nativeHook',
	'native-calls': 'nativeHook',
	nativehook: 'nativeHook',
	nativeobjects: 'nativeObjects',
	nativepacked: 'nativePacked',
};

/** The mode that a result object names, from its label or its native flag. */
export function modeOf(raw) {
	if (!raw || typeof raw !== 'object') return undefined;
	const label = String(raw.mode ?? raw.variant ?? '').toLowerCase();
	if (MODE_NAMES[label]) return MODE_NAMES[label];
	if (raw.native === true) return 'nativeHook';
	if (raw.native === false) return 'js';
	return undefined;
}

/** A result object, or the mode objects that a wrapper object holds. */
export function expandRaw(raw) {
	if (!raw || typeof raw !== 'object') return [raw];
	const values = {
		js: raw.js,
		nativeHook: raw.nativeHook ?? raw.native_hook,
		nativeObjects: raw.nativeObjects,
		nativePacked: raw.nativePacked,
	};
	const held = MODE_KEYS.filter((mode) => values[mode] && typeof values[mode] === 'object');
	return held.length > 0 ? held.map((mode) => values[mode]) : [raw];
}

/** The last result for each mode among these objects. */
export function modeResults(raws) {
	const modes = {};
	for (const raw of raws) {
		for (const one of expandRaw(raw)) {
			const mode = modeOf(one);
			if (mode) modes[mode] = one;
		}
	}
	return modes;
}

/** The corpus result among these objects, from a wrapper's key or a corpus object itself. */
export function corpusOf(raws) {
	let corpus;
	for (const raw of raws) {
		if (!raw || typeof raw !== 'object') continue;
		if (raw.corpus && typeof raw.corpus === 'object') corpus = raw.corpus;
		else if (raw.callsPerPass && raw.object && raw.packed) corpus = raw;
	}
	return corpus;
}

/** The workload figures, the frames and the binding figures that the benchmark must report. */
const ACCEPTED_WORKLOAD = {
	commandCount: 1425,
	drawCallsPerFrame: 614,
	skippedDrawsPerFrame: 0,
};
const ACCEPTED_FRAMES = 300;
const ACCEPTED_NATIVE_CALLS_PER_FRAME = 1455;
const ACCEPTED_BINDING = {
	nativeObjects: { bytesPerFrame: 40898, fieldCount: 0 },
	nativePacked: { bytesPerFrame: 54876, fieldCount: 9647 },
};
const ACCEPTED_CORPUS = {
	callsPerPass: 256,
	fields: 15834,
	bytes: { object: 94218, packed: 136184 },
};

/** The workload counters of a result, and whether they match the accepted figures. */
export function workloadOf(raw) {
	const workload = Object.fromEntries(
		Object.keys(ACCEPTED_WORKLOAD).map((key) => [
			key,
			Number.isFinite(raw?.[key]) ? raw[key] : null,
		]),
	);
	const problems = Object.entries(ACCEPTED_WORKLOAD)
		.filter(([key, expected]) => workload[key] !== expected)
		.map(([key, expected]) => `${key} ${workload[key]} (expected ${expected})`);
	return { workload, accepted: problems.length === 0, problems };
}

/**
 * The sum of a mode's per-method call counts. The map ends with the `nativeCalls` and
 * `nativeSink` metadata keys, which are not method counts.
 */
export function methodCallSum(calls) {
	if (!calls || typeof calls !== 'object') return undefined;
	return Object.entries(calls)
		.filter(([key]) => key !== 'nativeCalls' && key !== 'nativeSink')
		.reduce((total, [, value]) => total + (Number.isFinite(value) ? value : 0), 0);
}

/** What is wrong with one mode's result, as one line for each problem. */
export function modeProblems(mode, raw, expectedRuntime) {
	if (!raw) return [`the ${mode} result is missing`];
	const problems = [];
	const checked = workloadOf(raw);
	for (const problem of checked.problems) problems.push(`${mode}: ${problem}`);
	if (raw.frames !== ACCEPTED_FRAMES)
		problems.push(`${mode}: frames ${raw.frames} (expected ${ACCEPTED_FRAMES})`);
	if (expectedRuntime && raw.runtime !== expectedRuntime)
		problems.push(`${mode}: runtime ${raw.runtime} (expected ${expectedRuntime})`);

	const calls = raw.gpuCallsPerFrame;
	if (calls && typeof calls === 'object') {
		const methodSum = methodCallSum(calls);
		if (methodSum !== ACCEPTED_NATIVE_CALLS_PER_FRAME)
			problems.push(
				`${mode}: gpuCallsPerFrame sums to ${methodSum} (expected ${ACCEPTED_NATIVE_CALLS_PER_FRAME})`,
			);
		if (Number.isFinite(calls.nativeCalls) && calls.nativeCalls !== raw.nativeCallsPerFrame)
			problems.push(
				`${mode}: gpuCallsPerFrame.nativeCalls ${calls.nativeCalls} (expected ${raw.nativeCallsPerFrame})`,
			);
	}

	if (mode === 'js') {
		if (raw.native === true) problems.push('js: native true (expected false)');
		if (raw.nativeCallsPerFrame !== 0)
			problems.push(`js: nativeCallsPerFrame ${raw.nativeCallsPerFrame} (expected 0)`);
		if (raw.nativeCallSink !== 0)
			problems.push(`js: nativeCallSink ${raw.nativeCallSink} (expected 0)`);
		if (Number.isFinite(calls?.nativeSink) && calls.nativeSink !== 0)
			problems.push(`js: gpuCallsPerFrame.nativeSink ${calls.nativeSink} (expected 0)`);
	} else {
		if (raw.native === false) problems.push(`${mode}: native false (expected true)`);
		if (raw.nativeCallsPerFrame !== ACCEPTED_NATIVE_CALLS_PER_FRAME)
			problems.push(
				`${mode}: nativeCallsPerFrame ${raw.nativeCallsPerFrame} (expected ${ACCEPTED_NATIVE_CALLS_PER_FRAME})`,
			);
		if (!(raw.nativeCallSink > 0))
			problems.push(`${mode}: nativeCallSink ${raw.nativeCallSink} (expected a positive number)`);
	}

	if (mode === 'nativeObjects' || mode === 'nativePacked') {
		const accepted = ACCEPTED_BINDING[mode];
		if (raw.nativeHost !== 'external')
			problems.push(`${mode}: nativeHost ${raw.nativeHost ?? 'missing'} (expected external)`);
		if (raw.nativeBytesPerFrame !== accepted.bytesPerFrame)
			problems.push(
				`${mode}: nativeBytesPerFrame ${raw.nativeBytesPerFrame} (expected ${accepted.bytesPerFrame})`,
			);
		const expectedFields =
			mode === 'nativePacked' ? accepted.fieldCount : raw.nativeHost === 'external' ? 0 : 9647;
		if (raw.nativeFieldCount !== expectedFields)
			problems.push(
				`${mode}: nativeFieldCount ${raw.nativeFieldCount} (expected ${expectedFields})`,
			);
		if (Number.isFinite(calls?.nativeSink) && calls.nativeSink !== accepted.bytesPerFrame)
			problems.push(
				`${mode}: gpuCallsPerFrame.nativeSink ${calls.nativeSink} (expected ${accepted.bytesPerFrame})`,
			);
		const expectedSink = raw.nativeBytesPerFrame * raw.frames;
		if (
			Number.isFinite(raw.frames) &&
			Number.isFinite(raw.nativeBytesPerFrame) &&
			raw.nativeCallSink !== expectedSink
		)
			problems.push(
				`${mode}: nativeCallSink ${raw.nativeCallSink} (expected ${expectedSink} over ${raw.frames} frames)`,
			);
	}
	return problems;
}

/** What is wrong with the descriptor corpus, as one line for each problem. */
export function corpusProblems(corpus) {
	if (!corpus || typeof corpus !== 'object') return ['the corpus result is missing'];
	const problems = [];
	if (corpus.callsPerPass !== ACCEPTED_CORPUS.callsPerPass)
		problems.push(
			`corpus: callsPerPass ${corpus.callsPerPass} (expected ${ACCEPTED_CORPUS.callsPerPass})`,
		);
	for (const [mode, expectedBytes] of Object.entries(ACCEPTED_CORPUS.bytes)) {
		const group = corpus[mode];
		if (!group || typeof group !== 'object') {
			problems.push(`corpus: the ${mode} pass is missing`);
			continue;
		}
		for (const pass of ['cold', 'warm']) {
			const one = group[pass];
			if (!one || typeof one !== 'object') {
				problems.push(`corpus ${mode}: the ${pass} pass is missing`);
				continue;
			}
			if (one.calls !== ACCEPTED_CORPUS.callsPerPass)
				problems.push(
					`corpus ${mode} ${pass}: calls ${one.calls} (expected ${ACCEPTED_CORPUS.callsPerPass})`,
				);
			if (one.fields !== ACCEPTED_CORPUS.fields)
				problems.push(
					`corpus ${mode} ${pass}: fields ${one.fields} (expected ${ACCEPTED_CORPUS.fields})`,
				);
			if (one.bytes !== expectedBytes)
				problems.push(`corpus ${mode} ${pass}: bytes ${one.bytes} (expected ${expectedBytes})`);
		}
	}
	return problems;
}

/**
 * The version of a result and what is wrong with it. A result that carries a v2 mode or the
 * corpus is a v2 result and must hold all four modes and the corpus. A v1 result holds the two
 * original modes. A run may also require v2, so that a missing v2 report is not read as v1.
 */
export function acceptResults({ modes, corpus, expectV2 = false, expectedRuntime } = {}) {
	const found = modes && typeof modes === 'object' ? modes : {};
	const version = expectV2 || found.nativeObjects || found.nativePacked || corpus ? 'v2' : 'v1';
	const problems = [];
	const required = version === 'v2' ? MODE_KEYS : ['js', 'nativeHook'];
	for (const mode of required) {
		if (!found[mode]) {
			problems.push(`the ${mode} result is missing`);
			continue;
		}
		for (const problem of modeProblems(mode, found[mode], expectedRuntime)) problems.push(problem);
	}
	if (version === 'v2') for (const problem of corpusProblems(corpus)) problems.push(problem);
	return { version, problems, accepted: problems.length === 0 };
}

/** One mode's record, with its own figures, workload and native counters. */
export function modeRecord(raw, mode = modeOf(raw) ?? 'js') {
	const normalized = normalizeResult(raw);
	const hooked = mode !== 'js';
	return {
		mode,
		runtime: normalized.runtime,
		frames: normalized.frames,
		percentiles: normalized.percentiles,
		median: normalized.percentiles.p50 ?? null,
		p95: normalized.percentiles.p95 ?? null,
		mean: Number.isFinite(raw.meanMs) ? raw.meanMs : null,
		unit: normalized.unit,
		native: raw.native === true || (raw.native !== false && hooked),
		nativeCallsPerFrame: Number.isFinite(raw.nativeCallsPerFrame) ? raw.nativeCallsPerFrame : null,
		nativeCallSink: Number.isFinite(raw.nativeCallSink) ? raw.nativeCallSink : null,
		nativeBytesPerFrame: Number.isFinite(raw.nativeBytesPerFrame) ? raw.nativeBytesPerFrame : null,
		nativeFieldCount: Number.isFinite(raw.nativeFieldCount) ? raw.nativeFieldCount : null,
		nativeHost: typeof raw.nativeHost === 'string' ? raw.nativeHost : null,
		workload: workloadOf(raw).workload,
		raw,
	};
}
