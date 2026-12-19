// The pass list for one phone (.dev/native-port.md, "Phones for a release"). Each line has numbers
// that were set before any run, and a function that reads what the phone gave and says whether the
// line passes. A line with missing evidence fails. No function here reaches a phone, so a test can
// hand each one a broken run.

import { problemsOf, readingsOf } from '../../../tests/native/sound-rules.ts';
import { checkNativeHeld, ciMarkersFromLog, firstFailure } from '../creek-frame/web/ci-shared.mjs';
import { judge } from '../creek-frame/web/compare.mjs';
import { parseMarkerFromLog, parseMarkersFromLog } from '../runner/lib/marker.mjs';

const MIB = 1024;
const GIB = 1024 * MIB;

/** The numbers behind the lines. */
export const LIMITS = {
	/** The longest wait for the small sketch's first picture, in milliseconds. */
	firstPictureMs: 10_000,
	/** The seconds of the long run. */
	runSeconds: 600,
	/** How far memory may grow between the first and the last quarter of the long run, in KiB. */
	growthKb: 32 * MIB,
	/** The seconds at each end of the long run that measure the frame rate, not the memory. */
	measuredEdgeSeconds: 60,
	/** The least share of the memory readings that the log must hold. */
	memoryReadings: 0.9,
	/** The seconds between two memory readings. */
	memoryEverySeconds: 10,
	/** The least share of the target frame rate, at the start and at the end of the long run. */
	frameRateShare: 0.9,
	/** The largest share of the frames that may take longer than the slow-frame time. */
	slowShare: 0.25,
	/** The slow-frame time that the app counts, in milliseconds. */
	slowMs: 50,
};

/**
 * The most anonymous and swapped memory that a game in the foreground may hold, by the phone's total
 * memory, in KiB. These are Google Play's limits for games on Android 13 and later, and Play's page
 * gives the day from which they count: https://developer.android.com/games/optimize/vitals. A phone
 * between two rows takes the row that its total memory falls in, and a phone outside every row has no
 * limit.
 */
export const PLAY_MEMORY = [
	{ fromMib: 3200, toMib: 4800, limitKb: 2.25 * GIB },
	{ fromMib: 4800, toMib: 6800, limitKb: 2.75 * GIB },
	{ fromMib: 6800, toMib: 9216, limitKb: 3.5 * GIB },
	{ fromMib: 9216, toMib: 14336, limitKb: 4 * GIB },
	{ fromMib: 14336, toMib: 18432, limitKb: 5 * GIB },
];

/** Play's memory limit for a phone in KiB, or null when Play sets none for it. */
export function playMemoryLimitKb(phoneTotalKb) {
	const mib = phoneTotalKb / MIB;
	return PLAY_MEMORY.find(({ fromMib, toMib }) => mib >= fromMib && mib < toMib)?.limitKb ?? null;
}

/** The lines of the pass list, in the order of the table, with the app run that each one needs. */
export const LINES = [
	{ id: 'start', name: 'Starts', run: 'picture' },
	{ id: 'picture', name: 'Right picture', run: 'picture' },
	{ id: 'touch', name: 'Touch', run: 'play' },
	{ id: 'rotation', name: 'Rotation', run: 'play' },
	{ id: 'pause', name: 'Pause and resume', run: 'play' },
	{ id: 'sound', name: 'Sound', run: 'sound' },
	{ id: 'long-run', name: 'Long run', run: 'long' },
	{ id: 'memory', name: 'Memory', run: 'long' },
	{ id: 'frame-rate', name: 'Frame rate', run: 'long' },
];

/** The app runs that give the evidence. */
export const RUNS = ['picture', 'play', 'sound', 'long'];

const PACKAGE = 'dev.null3d.nativehost.live';
/** The tags of the app, of its crashes and of the system lines that name its death. */
const TAGS = /\s[VDIWEF][/ ]\s*(null3d|Null3D\w*|AndroidRuntime|DEBUG|libc)\b/;
const DEATHS = [
	'FATAL EXCEPTION',
	'Fatal signal',
	`ANR in ${PACKAGE}`,
	`Process ${PACKAGE} (pid`,
	`lowmemorykiller: Kill '${PACKAGE}'`,
	`lowmemorykiller: Reclaim '${PACKAGE}'`,
];
/** What the app and the engine write when the GPU or a part of the page fails. */
const FAULTS = [
	'NULL3D_CREEK_FAIL',
	'NULL3D_CREEK_BOOT_FAIL',
	'NULL3D_CREEK_STEADY_FAIL',
	'NULL3D_CREEK_INTERACTION_FAIL',
	'NULL3D_CREEK_SKETCH_ERROR',
	'took the GPU away',
	'the GPU rejected a command',
	'the GPU ran out of memory',
	"the GPU's driver could not build a pipeline",
];

/** The lines of a device log that the app or a crash of it wrote. */
export function appLines(log) {
	return String(log)
		.split('\n')
		.filter((line) => TAGS.test(line) || DEATHS.some((death) => line.includes(death)))
		.join('\n');
}

const trouble = (log, marks) =>
	String(log)
		.split('\n')
		.find((line) => marks.some((mark) => line.includes(mark)))
		?.trim()
		.slice(0, 300);

const round = (value, digits = 1) => Number(Number(value).toFixed(digits));
const verdict = (problems, figures, text) => ({
	passed: problems.length === 0,
	text: problems.length === 0 ? text : problems.join('; '),
	figures,
});
const missing = (what) => verdict([what], {}, '');

function judgeStart({ log }, phone) {
	const markers = ciMarkersFromLog(log);
	const problems = [];
	const failure = firstFailure(log) ?? trouble(log, DEATHS);
	if (failure) problems.push(`the app failed: ${failure}`);
	if (!markers.device) problems.push('the app named no phone');
	else if (String(markers.device.release).split('.')[0] !== phone.osVersion.split('.')[0])
		problems.push(
			`the phone runs Android ${markers.device.release}, and the run names ${phone.osVersion}`,
		);
	const ms = markers.frameOk?.ms;
	if (!Number.isFinite(ms)) problems.push('no first picture');
	else if (ms > LIMITS.firstPictureMs)
		problems.push(`the first picture took ${ms} ms, and at most ${LIMITS.firstPictureMs} may pass`);
	return verdict(
		problems,
		{ firstPictureMs: ms ?? null, gpu: markers.gpu ?? null, reported: markers.device ?? null },
		`first picture after ${ms} ms`,
	);
}

/** Changed copies of a picture that the check must refuse on every phone. */
export function brokenCopies({ width, height, rgb }) {
	const made = (value) => ({ width, height, rgb: Buffer.from(rgb.map((_, i) => value(i))) });
	return {
		'a black picture': made(() => 0),
		'red and blue swapped': made((i) => rgb[i + 2 - 2 * (i % 3)]),
		'a shift of one pixel': made((i) => rgb[i < 3 ? i : i - 3]),
	};
}

function judgePicture({ log, picture, reference, limits, invalidLog }, phone) {
	if (!picture) return missing('no picture came from the phone');
	const problems = [];
	try {
		checkNativeHeld(ciMarkersFromLog(log).held, phone.tier);
	} catch (error) {
		problems.push(error.message);
	}
	const result = judge(reference, picture, limits);
	if (!result.passed) problems.push(result.text);
	for (const [name, copy] of Object.entries(brokenCopies(picture)))
		if (judge(reference, copy, limits).passed) problems.push(`the check accepts ${name}`);
	const control = ciMarkersFromLog(invalidLog ?? '').control;
	if (!(control?.validationErrors > 0) || control.errorName !== 'GPUValidationError')
		problems.push('a wrong GPU call gave no GPU error');
	return verdict(
		problems,
		{ result: result.text, invalidCallErrors: control?.validationErrors ?? 0 },
		result.text,
	);
}

/** The checks that the interaction run logs, by the line of the list that each one belongs to. */
const CHECKS = {
	touch: ['touch-drag', 'pinch', 'multitouch-split', 'panel-drag', 'finger'],
	rotation: ['rotation-landscape', 'rotation-portrait'],
	pause: ['home-resume', 'held-touch-pause', 'focus-loss'],
};

function judgeInteraction(line, { log }) {
	const done = new Set(
		[...String(log).matchAll(/NULL3D_CREEK_PROBE_CHECK (\S+)/g)].map(([, name]) => name),
	);
	const absent = CHECKS[line].filter((name) => !done.has(name));
	const problems = absent.length > 0 ? [`not passed: ${absent.join(', ')}`] : [];
	const failure =
		trouble(log, ['NULL3D_CREEK_INTERACTION_FAIL']) ?? trouble(log, [...FAULTS, ...DEATHS]);
	if (failure && (absent.length > 0 || !failure.includes('NULL3D_CREEK_INTERACTION_FAIL')))
		problems.push(failure);
	return verdict(
		problems,
		{ checks: CHECKS[line].filter((name) => done.has(name)) },
		CHECKS[line].join(', '),
	);
}

function judgeSound({ log }) {
	const readings = readingsOf(log);
	const { silence, rest } = problemsOf(readings, log);
	const problems = [...rest, ...silence];
	const death = trouble(log, DEATHS);
	if (death) problems.push(death);
	const underruns = (readings.at(-1)?.underruns ?? 0) - (readings[0]?.underruns ?? 0);
	return verdict(
		problems,
		{ seconds: readings.length, underruns },
		`${readings.length} s, ${underruns} gaps after the first second`,
	);
}

function judgeLongRun({ log }) {
	const steady = parseMarkerFromLog(log, 'NULL3D_CREEK_STEADY');
	const memory = parseMarkerFromLog(log, 'NULL3D_CREEK_PROBE_MEMORY');
	const problems = [];
	const failure = trouble(log, [...DEATHS, ...FAULTS]);
	if (failure) problems.push(failure);
	if (!log.includes('NULL3D_CREEK_STEADY_PROBE_OK') || !steady || !memory)
		problems.push('the run did not reach its end');
	const seconds = (memory?.elapsedMs ?? 0) / 1000;
	if (seconds < LIMITS.runSeconds)
		problems.push(`the run lasted ${round(seconds)} s, and ${LIMITS.runSeconds} are needed`);
	if (steady && steady.gpuLosses !== 0)
		problems.push(`the GPU device was lost ${steady.gpuLosses} times`);
	if (steady && steady.updateErrors !== 0)
		problems.push(`the update failed in ${steady.updateErrors} frames`);
	if (steady && (steady.visibility?.changes !== 0 || steady.visibility?.hiddenAtEnd !== false))
		problems.push('the app did not stay in front');
	return verdict(
		problems,
		{ seconds: round(seconds), gpuLosses: steady?.gpuLosses ?? null },
		`${round(seconds)} s, no crash and no lost device`,
	);
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
};

function judgeMemory({ log }) {
	const all = parseMarkersFromLog(log, 'NULL3D_CREEK_MEMORY');
	const readings = all.filter((one) => one.anonymousAndSwapKb >= 0);
	const { runSeconds, measuredEdgeSeconds, memoryEverySeconds } = LIMITS;
	const wanted = (runSeconds / memoryEverySeconds + 1) * LIMITS.memoryReadings;
	if (readings.length < wanted)
		return missing(`the log holds ${readings.length} memory readings, and ${wanted} are needed`);
	const middle = readings.filter(
		({ second }) => second >= measuredEdgeSeconds && second <= runSeconds - measuredEdgeSeconds,
	);
	const quarter = Math.floor(middle.length / 4);
	const held = middle.map((one) => one.anonymousAndSwapKb);
	const growthKb = median(held.slice(-quarter)) - median(held.slice(0, quarter));
	const mostKb = Math.max(...readings.map((one) => one.anonymousAndSwapKb));
	const phoneTotalKb = readings[0].phoneTotalKb;
	const limitKb = playMemoryLimitKb(phoneTotalKb);
	const problems = [];
	const mib = (kb) => `${Math.round(kb / MIB)} MiB`;
	if (growthKb > LIMITS.growthKb)
		problems.push(`memory grew by ${mib(growthKb)}, and at most ${mib(LIMITS.growthKb)} may`);
	if (limitKb !== null && mostKb > limitKb)
		problems.push(`the game held ${mib(mostKb)}, and Play allows ${mib(limitKb)} on this phone`);
	return verdict(
		problems,
		{ growthKb, mostKb, phoneTotalKb, playLimitKb: limitKb },
		`${mib(mostKb)} at most, of ${limitKb === null ? 'no Play limit' : mib(limitKb)}; growth ${mib(growthKb)}`,
	);
}

const rate = (part) => part.frames / part.secondsExact;

function judgeFrameRate({ log }, phone) {
	const first = parseMarkerFromLog(log, 'NULL3D_CREEK_RUN_START');
	const last = parseMarkerFromLog(log, 'NULL3D_CREEK_STEADY');
	if (!first || !last) return missing('the run did not measure its start and its end');
	const problems = [];
	const refresh = last.refreshHz ?? first.refreshHz;
	if (!(refresh > 0)) problems.push('the engine measured no refresh rate');
	const target = Math.min(phone.targetFps, refresh > 0 ? refresh : phone.targetFps);
	const least = target * LIMITS.frameRateShare;
	const preset = last.mode?.preset;
	if (!preset) problems.push('the engine named no preset');
	for (const [name, part] of [
		['first', first],
		['last', last],
	])
		if (!(rate(part) >= least))
			problems.push(
				`${round(rate(part))} frames a second in the ${name} minute, and ${round(least)} are needed`,
			);
	const slow = last.slowFrames / last.frames;
	if (last.slowMs !== LIMITS.slowMs || !(slow <= LIMITS.slowShare))
		problems.push(
			`${round(slow * 100)}% of the frames took longer than ${LIMITS.slowMs} ms, and at most ${LIMITS.slowShare * 100}% may`,
		);
	const figures = {
		preset: preset ?? null,
		target: round(target),
		first: round(rate(first)),
		last: round(rate(last)),
		slowShare: round(slow, 3),
		canvas: last.view ? [last.view.canvasWidth, last.view.canvasHeight] : null,
	};
	return verdict(
		problems,
		figures,
		`${figures.first} then ${figures.last} frames a second of ${figures.target}, at ${preset}`,
	);
}

const JUDGES = {
	start: judgeStart,
	picture: judgePicture,
	touch: (evidence) => judgeInteraction('touch', evidence),
	rotation: (evidence) => judgeInteraction('rotation', evidence),
	pause: (evidence) => judgeInteraction('pause', evidence),
	sound: judgeSound,
	'long-run': judgeLongRun,
	memory: judgeMemory,
	'frame-rate': judgeFrameRate,
};

/**
 * Judges each line that one app run gives evidence for. `evidence` holds the run's device log, and
 * for the picture run also the picture, its reference, its limits and the log of the wrong GPU call.
 */
export function judgeRun(run, evidence, phone) {
	const clean = { ...evidence, log: appLines(evidence.log ?? '') };
	return Object.fromEntries(
		LINES.filter((line) => line.run === run).map(({ id }) => [id, JUDGES[id](clean, phone)]),
	);
}
