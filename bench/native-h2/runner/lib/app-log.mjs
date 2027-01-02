// Finds what went wrong in the Android app's log. Every tool that takes a result from a run of the
// app asks here first, so that all of them refuse the same faults.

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

/** The lines that the app writes itself when a run, its start or a check of it fails. */
const MARK = /\bNULL3D_\w*(?:FAIL|SKETCH_ERROR|WORKER_RETRY)\b/;
/**
 * A line at error level. The engine reports a failure of the GPU or of a thread there, and draws on
 * after most of them.
 */
const ERROR_LEVEL = /[\sVDIWEF/](?:null3d|Null3D\w*)\s*(?:\(\s*\d+\))?\s*:\s*\[error\]/;
/** An engine error's code, which names the failure also when a script logs it at another level. */
const ENGINE_CODE = /\bE1\d{3}\b/;
/** Warnings without a code, after which a picture lacks something or took a second try. */
const WARNINGS = [
	'took the GPU away',
	'asks for the permutation word',
	'needs a shader file that did not load',
	'did not load its script',
];
const namesFault = (line) =>
	MARK.test(line) ||
	(APP_TAGS.test(line) &&
		(ERROR_LEVEL.test(line) ||
			ENGINE_CODE.test(line) ||
			WARNINGS.some((text) => line.includes(text))));

/** A line as a message quotes it. */
const quoted = (line) => line?.trim().slice(0, 300);

/**
 * The first line of a log that says that the app crashed, hung or was killed, or undefined. A crash
 * counts when a process of the app wrote it, so another app's crash does not. The end of a session
 * stops the app in the normal way, and the line of that stop is no death.
 */
export function deathIn(log) {
	const lines = String(log).split('\n');
	const own = new Set(lines.filter((line) => APP_TAGS.test(line)).map(pidOf));
	return quoted(
		lines.find((line) => (CRASH.test(line) && own.has(pidOf(line))) || namesDeath(line)),
	);
}

/**
 * The first line of a log that shows a failure of the app, or undefined: its end, an error that it
 * or the engine wrote, or a warning that the picture is not whole. No GPU error is excused. A run
 * that makes a wrong GPU call on purpose catches that error itself and writes its own line for it.
 */
export const failureIn = (log) => deathIn(log) ?? quoted(String(log).split('\n').find(namesFault));

/**
 * The wait between the app's result and the last look at its log, in milliseconds. The GPU reports
 * an error only after it has worked on the frame, and a few frames can wait for it. The app draws
 * on after its result, so this time holds many frames, also on a slow phone or an emulator.
 */
export const LATE_ERROR_MS = 3000;

/** Whether a log holds any line that the app wrote. */
export const hasAppLines = (log) =>
	String(log)
		.split('\n')
		.some((line) => APP_TAGS.test(line));

/**
 * The lines that each process of the app wrote, one text for each process, in the order in which
 * they started. Each start of the app is a process of its own.
 */
export function processLogs(log) {
	const byPid = new Map();
	for (const line of String(log).split('\n')) {
		if (!TAGS.test(line)) continue;
		const pid = pidOf(line);
		if (!byPid.has(pid)) byPid.set(pid, []);
		byPid.get(pid).push(line);
	}
	return [...byPid.values()]
		.filter((lines) => lines.some((line) => APP_TAGS.test(line)))
		.map((lines) => lines.join('\n'));
}

/** The lines of a device log that the app or a crash of it wrote. */
export const appLines = (log) =>
	String(log)
		.split('\n')
		.filter((line) => TAGS.test(line) || namesDeath(line))
		.join('\n');
