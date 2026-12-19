// The pass list for one phone (.dev/native-port.md, "Phones for a release"). Each line has numbers
// that were set before any run, and a function that reads what the phone gave and says whether the
// line passes. A line with missing evidence fails. No function here reaches a phone, so a test can
// hand each one a broken run.

import { problemsOf, readingsOf } from '../../../tests/native/sound-rules.ts';
import { checkNativeHeld, ciMarkersFromLog, firstFailure } from '../creek-frame/web/ci-shared.mjs';
import { compare, judge } from '../creek-frame/web/compare.mjs';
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
	/** The shorter side of the long run's canvas, in pixels: a smaller one is no game picture. */
	canvasSide: 360,
	/**
	 * The largest share of a picture that may have one color, in steps of eight levels. A picture whose
	 * game area is black has more, also under a panel or a status bar.
	 */
	oneColorShare: 0.5,
	/**
	 * The most that a pixel may differ from its neighbor, against how much it differs from a far pixel.
	 * Pure noise has one, and a drawn picture far less.
	 */
	neighborShare: 0.5,
	/** The least share of the screen's pixels that must change between two pictures of the long run. */
	movingShare: 0.01,
	/** How far a color must move before its pixel counts as changed, of 255. */
	movingLevels: 4,
	/**
	 * The size of the held game pictures, in pixels, and the times in the scene that they show, in
	 * seconds. The first two show one time, so they must be equal, and the third must differ.
	 */
	scene: { width: 960, height: 540, holds: [1, 1, 3] },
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
	{ id: 'scene', name: 'Right game picture', run: 'scene' },
	{ id: 'touch', name: 'Touch', run: 'play' },
	{ id: 'rotation', name: 'Rotation', run: 'play' },
	{ id: 'pause', name: 'Pause and resume', run: 'play' },
	{ id: 'sound', name: 'Sound', run: 'sound' },
	{ id: 'long-run', name: 'Long run', run: 'long' },
	{ id: 'memory', name: 'Memory', run: 'long' },
	{ id: 'frame-rate', name: 'Frame rate', run: 'long' },
];

/**
 * The app runs that give the evidence, each in a session of its own. The long run comes twice,
 * because a cloud phone can be warm and one speed figure proves little.
 */
export const RUNS = ['picture', 'scene', 'play', 'sound', 'long', 'long-again'];

/** The kind of a run: both long runs are judged by the same lines. */
export const kindOf = (run) => (run === 'long-again' ? 'long' : run);

const PACKAGE = 'dev.null3d.nativehost.live';
/** The tags of the app, and those of its crashes. */
const APP_TAGS = /[\sVDIWEF/](null3d|Null3D\w*)\s*[(:]/;
const TAGS = /\s[VDIWEF][/ ]\s*(null3d|Null3D\w*|AndroidRuntime|DEBUG|libc)\b/;

/** The process that wrote a log line, in the form of Appium's log or of the phone's own log. */
const pidOf = (line) =>
	(/^\S+ \S+ [VDIWEF]\/[^(]*\(\s*(\d+)\)/.exec(line) ?? /^\S+ \S+\s+(\d+)\s+\d+\s/.exec(line))?.[1];

const CRASH = /FATAL EXCEPTION|Fatal signal/;
/** The system ends the app for a reason of its own. A stop that the runner or the service asks for is none. */
const KILLED = /Killing \d+:dev\.null3d\.nativehost\.live\S* \([^)]*\): (?!stop |remove task)/;
/** Whether a line of the system says that the app hung, crashed or was killed for its memory. */
const namesDeath = (line) =>
	KILLED.test(line) ||
	line.includes(`Process: ${PACKAGE}, PID: `) ||
	line.includes(`Process ${PACKAGE} (pid `) ||
	line.includes(`ANR in ${PACKAGE}`) ||
	line.includes(`>>> ${PACKAGE} <<<`) ||
	(line.includes('lowmemorykiller') && line.includes(PACKAGE) && /kill|reclaim/i.test(line));

/**
 * The first line of a log that says that the app crashed, hung or was killed, or undefined. A crash
 * counts when a process of the app wrote it, so another app's crash does not. The end of a session
 * stops the app in the normal way, and the line of that stop is no death.
 */
export function deathIn(log) {
	const lines = String(log).split('\n');
	const own = new Set(lines.filter((line) => APP_TAGS.test(line)).map(pidOf));
	return lines
		.find((line) => (CRASH.test(line) && own.has(pidOf(line))) || namesDeath(line))
		?.trim()
		.slice(0, 300);
}

/** Whether a log holds any line that the app wrote. */
export const hasAppLines = (log) =>
	String(log)
		.split('\n')
		.some((line) => APP_TAGS.test(line));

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
		.filter((line) => TAGS.test(line) || namesDeath(line))
		.join('\n');
}

const trouble = (log, marks) =>
	String(log)
		.split('\n')
		.find((line) => marks.some((mark) => line.includes(mark)))
		?.trim()
		.slice(0, 300);

/** The first line of a log that shows a failure of the app itself, or undefined. */
export const failureIn = (log) => deathIn(log) ?? trouble(log, FAULTS) ?? firstFailure(log);

/**
 * The first line of a run's whole log that shows a crash or a fault, however late it came, or
 * undefined. The small sketch makes one wrong GPU call on purpose, which the GPU must reject.
 */
export function lateFailure(run, log) {
	const meant = run === 'picture' ? ['the GPU rejected a command'] : [];
	return (
		deathIn(log) ??
		trouble(
			log,
			FAULTS.filter((mark) => !meant.includes(mark)),
		)
	);
}

/** What each kind of run writes last when it reaches its end. */
const ENDS = {
	picture: (log) => Boolean(ciMarkersFromLog(log).controlOk),
	scene: (log) => log.split('NULL3D_CREEK_CAPTURE_PICTURE').length > LIMITS.scene.holds.length,
	play: (log) => /NULL3D_CREEK_INTERACTION_(OK|FAIL)/.test(log),
	sound: (log) => /NULL3D_SOUND_(END|FAIL)/.test(log),
	long: (log) => log.includes('NULL3D_CREEK_STEADY_PROBE_OK'),
};

/** Whether a log holds the end of its run. A log that a service cut short does not. */
export const reachesEnd = (run, log) =>
	ENDS[kindOf(run)](String(log)) && !/LOG FILE IS TRUNCATED/i.test(log);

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
	const failure = firstFailure(log) ?? deathIn(log);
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

/** Judges a picture against its reference, and shows that the limits refuse its broken copies. */
function pictureProblems({ picture, reference, limits }) {
	const result = judge(reference, picture, limits);
	const problems = result.passed ? [] : [result.text];
	for (const [name, copy] of Object.entries(brokenCopies(picture)))
		if (judge(reference, copy, limits).passed) problems.push(`the check accepts ${name}`);
	return { problems, text: result.text };
}

function judgePicture({ log, picture, reference, limits, invalidLog }, phone) {
	if (!picture) return missing('no picture came from the phone');
	const { problems, text } = pictureProblems({ picture, reference, limits });
	try {
		checkNativeHeld(ciMarkersFromLog(log).held, phone.tier);
	} catch (error) {
		problems.push(error.message);
	}
	const control = ciMarkersFromLog(invalidLog ?? '').control;
	if (!(control?.validationErrors > 0) || control.errorName !== 'GPUValidationError')
		problems.push('a wrong GPU call gave no GPU error');
	return verdict(
		problems,
		{ result: text, invalidCallErrors: control?.validationErrors ?? 0 },
		text,
	);
}

/**
 * Why something is no picture of a game, or undefined: one color covers most of it, or each pixel is
 * as far from its neighbor as from any other, which is noise. It finds no wrong color or shadow.
 */
export function noPicture(picture) {
	if (!picture) return 'it is missing';
	const { width, height, rgb } = picture;
	const pixels = width * height;
	const apart = Math.floor(pixels / 2) + Math.floor(width / 3);
	const colors = new Uint32Array(1 << 15);
	let beside = 0;
	let far = 0;
	for (let pixel = 0; pixel < pixels; pixel++) {
		const at = pixel * 3;
		colors[((rgb[at] >> 3) << 10) | ((rgb[at + 1] >> 3) << 5) | (rgb[at + 2] >> 3)]++;
		const next = ((pixel + 1) % pixels) * 3;
		const other = ((pixel + apart) % pixels) * 3;
		for (let channel = 0; channel < 3; channel++) {
			beside += Math.abs(rgb[at + channel] - rgb[next + channel]);
			far += Math.abs(rgb[at + channel] - rgb[other + channel]);
		}
	}
	const share = colors.reduce((most, count) => Math.max(most, count), 0) / pixels;
	if (share > LIMITS.oneColorShare) return `one color covers ${round(share * 100)}% of it`;
	if (beside > far * LIMITS.neighborShare) return 'it is noise';
	return undefined;
}

/** The share of two equal-sized pictures' pixels whose color differs clearly. */
function movedShare(first, second) {
	const { worst } = compare(first, second);
	return worst.reduce((count, by) => count + (by > LIMITS.movingLevels ? 1 : 0), 0) / worst.length;
}

/** The first Android version on which Chrome can offer WebGPU. */
const BROWSER_WEBGPU_ANDROID = 12;

/**
 * What a game picture is compared with. The phone's own browser draws the best reference, under the
 * limits for one GPU. Where that browser lacks the GPU path of the app, the accepted phone's picture and its limits
 * take its place, and the text says so. `browser` is the record of the browser on this phone.
 *
 * @param {{ reference: any, limits: any, browser?: any }} given
 * @returns {{ reference?: any, limits?: any, text?: string, problem?: string }}
 */
export function sceneReference({ reference, limits, browser }, phone) {
	const other = (why) => ({ reference, limits, text: `${why}, so compared with another phone` });
	const android = Number.parseInt(phone.osVersion, 10);
	if (android < BROWSER_WEBGPU_ANDROID) return other(`Chrome has no WebGPU on Android ${android}`);
	if (!browser) return { problem: "nobody asked this phone's Chrome for its picture" };
	if (browser.device !== phone.device || Number.parseInt(browser.osVersion, 10) !== android)
		return { problem: `the browser picture is of ${browser.device}, Android ${browser.osVersion}` };
	if (browser.webgpu === false) return other(`this phone's Chrome offered ${browser.offered}`);
	const { held, picture } = browser;
	if (!picture || held?.time !== LIMITS.scene.holds[0] || held.tier !== phone.tier)
		return { problem: 'the browser picture is not the same frame on the same GPU path' };
	return { reference: picture, text: "compared with this phone's own Chrome" };
}

function judgeScene({ log, holds = [], ...given }, phone) {
	const { width, height, holds: times } = LIMITS.scene;
	const pictures = holds.map((hold) => hold.picture);
	if (!pictures[0]) return missing('no game picture came from the phone');
	const { problem, text: against, ...held } = sceneReference(given, phone);
	const { problems, text } = problem
		? { problems: [problem], text: '' }
		: pictureProblems({ picture: pictures[0], ...held });
	const failure = deathIn(log) ?? trouble(log, FAULTS);
	if (failure) problems.push(failure);
	for (const [i, time] of times.entries()) {
		const frame = parseMarkerFromLog(holds[i]?.log ?? '', 'NULL3D_CREEK_HOLD');
		const asked = frame?.hold === time && frame.time === time;
		if (!pictures[i] || !asked || frame.width !== width || frame.height !== height)
			problems.push(`held picture ${i + 1} is not the frame at ${time} s`);
		else if (frame.tier !== phone.tier)
			problems.push(`the frame drew on ${frame.tier}, and this phone's class uses ${phone.tier}`);
	}
	const [first, again, later] = pictures;
	for (const [i, picture] of pictures.entries()) {
		const why = noPicture(picture);
		if (why) problems.push(`held picture ${i + 1} is no game picture: ${why}`);
	}
	const drawn = held.limits ? undefined : given.browser?.later;
	const beside = drawn
		? 'the later picture has a reference too'
		: 'the later picture has no reference, so only a look judges it';
	if (later && drawn) {
		const same =
			drawn.device === phone.device &&
			drawn.held?.time === times[2] &&
			drawn.held.tier === phone.tier;
		const result = same ? judge(drawn.picture, later) : undefined;
		if (!same) problems.push("the browser's later picture is not the same frame on this phone");
		else if (!result.passed) problems.push(`the later picture: ${result.text}`);
	}
	if (again && !Buffer.from(first.rgb).equals(Buffer.from(again.rgb)))
		problems.push('the same time gave two different pictures');
	if (later && movedShare(first, later) < LIMITS.movingShare)
		problems.push('a later time gave the same picture, so the game stands still');
	return verdict(
		[...new Set(problems)],
		{ result: text, against, beside },
		`${text}; ${against}; ${beside}`,
	);
}

/** What a service says when an app does not install or start while the session opens. */
const APP_FAULT =
	/INSTALL_|\binstall|never started|cannot start the|app (?:launch|crash)|has crashed|could not be launched/i;
/** A failed install of the app that the service itself puts on the phone, which is no fault of ours. */
const SERVICE_APP = /install[^.\n]{0,40}io\.appium\./i;
/** What a service says when it has no free phone of the kind. */
const NO_PHONE =
	/currently unavailable|device (?:is )?(?:busy|offline|not (?:available|found))|QUEUE_TIMEOUT|could not find (?:a |any )?device/i;

/**
 * Why no session opened, from the service's answer: 'app' when the app did not install or start,
 * 'phone' when the service had no free phone, and 'unknown' for every other answer.
 */
export function closedBy(message) {
	if (APP_FAULT.test(message) && !SERVICE_APP.test(message)) return 'app';
	return NO_PHONE.test(message) ? 'phone' : 'unknown';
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
		trouble(log, ['NULL3D_CREEK_INTERACTION_FAIL']) ?? trouble(log, FAULTS) ?? deathIn(log);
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
	const death = deathIn(log);
	if (death) problems.push(death);
	const underruns = (readings.at(-1)?.underruns ?? 0) - (readings[0]?.underruns ?? 0);
	return verdict(
		problems,
		{ seconds: readings.length, underruns },
		`${readings.length} s, ${underruns} gaps after the first second`,
	);
}

/** What is wrong with the two pictures of the screen that the long run took, some minutes apart. */
function screenProblems(screens = []) {
	if (screens.length < 2) return ['the run gave no two pictures of the screen'];
	const broken = screens.map(noPicture).find(Boolean);
	if (broken) return [`a picture of the screen shows no game: ${broken}`];
	const [first, second] = screens;
	if (first.width !== second.width || first.height !== second.height)
		return ['the screen changed its size during the run'];
	const share = movedShare(first, second);
	return share >= LIMITS.movingShare
		? []
		: [
				`the screen stood still: ${round(share * 100, 2)}% of it changed, and ${LIMITS.movingShare * 100}% are needed`,
			];
}

function judgeLongRun({ log, screens }) {
	const steady = parseMarkerFromLog(log, 'NULL3D_CREEK_STEADY');
	const memory = parseMarkerFromLog(log, 'NULL3D_CREEK_PROBE_MEMORY');
	const problems = screenProblems(screens);
	const failure = deathIn(log) ?? trouble(log, FAULTS);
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
		`${round(seconds)} s, no crash, no lost device, and a picture that moves`,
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
const slowShareOf = (part) => part.slowFrames / part.frames;

function judgeFrameRate({ log }, phone) {
	const first = parseMarkerFromLog(log, 'NULL3D_CREEK_RUN_START');
	const last = parseMarkerFromLog(log, 'NULL3D_CREEK_STEADY');
	if (!first || !last) return missing('the run did not measure its start and its end');
	const problems = [];
	const refresh = last.refreshHz ?? first.refreshHz;
	if (!(refresh > 0)) problems.push('the engine measured no refresh rate');
	// The class sets the target. A display that reports a slow refresh rate lowers nothing.
	const target = phone.targetFps;
	const least = target * LIMITS.frameRateShare;
	const preset = last.mode?.preset;
	if (!preset) problems.push('the engine named no preset');
	for (const [name, part] of [
		['first', first],
		['last', last],
	]) {
		if (!(rate(part) >= least))
			problems.push(
				`${round(rate(part))} frames a second in the ${name} minute, and ${round(least)} are needed`,
			);
		if (part.slowMs !== LIMITS.slowMs || !(slowShareOf(part) <= LIMITS.slowShare))
			problems.push(
				`${round(slowShareOf(part) * 100)}% of the frames of the ${name} minute took longer than ${LIMITS.slowMs} ms, and at most ${LIMITS.slowShare * 100}% may`,
			);
	}
	const canvas = last.view ? [last.view.canvasWidth, last.view.canvasHeight] : null;
	if (!canvas || !(Math.min(...canvas) >= LIMITS.canvasSide))
		problems.push(
			`the canvas is ${canvas?.join(' by ') ?? 'unknown'}, and its shorter side needs ${LIMITS.canvasSide} pixels`,
		);
	const figures = {
		preset: preset ?? null,
		target,
		refreshHz: refresh ?? null,
		first: round(rate(first)),
		last: round(rate(last)),
		slowShare: [round(slowShareOf(first), 3), round(slowShareOf(last), 3)],
		canvas,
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
	scene: judgeScene,
	touch: (evidence) => judgeInteraction('touch', evidence),
	rotation: (evidence) => judgeInteraction('rotation', evidence),
	pause: (evidence) => judgeInteraction('pause', evidence),
	sound: judgeSound,
	'long-run': judgeLongRun,
	memory: judgeMemory,
	'frame-rate': judgeFrameRate,
};

/**
 * Judges each line that one app run gives evidence for. `evidence` holds the run's device log. The
 * runs that draw a held frame add the picture, its reference and its limits, the small sketch adds
 * the log of the wrong GPU call, the game picture adds each hold's log and picture, and the long run
 * adds two pictures of the screen.
 */
export function judgeRun(run, evidence, phone) {
	const clean = { ...evidence, log: appLines(evidence.log ?? '') };
	return Object.fromEntries(
		LINES.filter((line) => line.run === kindOf(run)).map(({ id }) => [
			id,
			JUDGES[id](clean, phone),
		]),
	);
}

/** The GPU model in a name, so that a table's short name matches what a driver writes. */
const gpuModel = (name) =>
	/(mali|immortalis)-[gt]\d+|adreno\D*\d+|xclipse\s*\d+|[a-z]{2,4}(-\d+){2,}|ge\d{4}/i
		.exec(String(name))?.[0]
		.toLowerCase()
		.replace(/\(tm\)|\s/g, '');

/**
 * What shows that this is another phone than the one of the table, or nothing. `facts` is what the
 * phone says of itself, `model` is the model that earlier runs of the row had, and `gpu` is the name
 * that the engine read, which only the small sketch logs. Some services read the name of the GPU
 * from the phone's system too, and then it must fit in every run.
 */
export function wrongPhone(phone, facts, { model, gpu } = {}) {
	const problems = [];
	const makers = [facts?.manufacturer, facts?.brand].map((name) => String(name).toLowerCase());
	if (!makers.includes(phone.brand.toLowerCase()))
		problems.push(`the phone is from ${facts?.manufacturer}, and the table names ${phone.brand}`);
	const major = (version) => String(version).split('.')[0];
	if (major(facts?.platformVersion) !== major(phone.osVersion))
		problems.push(
			`the phone runs Android ${facts?.platformVersion}, and the table names ${phone.osVersion}`,
		);
	if (!facts?.model) problems.push('the phone named no model');
	else if (model && model !== facts.model)
		problems.push(`the phone is a ${facts.model}, and earlier runs had a ${model}`);
	const system = facts?.gpu?.renderer;
	if (!phone.modelOpen) {
		const known = phone.gpu.split(' or ').map(gpuModel);
		for (const name of [gpu, system])
			if (name !== undefined && !known.includes(gpuModel(name)))
				problems.push(`the GPU is ${name}, and the table names ${phone.gpu}`);
	}
	if (gpu && system && gpuModel(gpu) !== gpuModel(system))
		problems.push(`the engine runs on ${gpu}, and the phone's system names ${system}`);
	return problems;
}
