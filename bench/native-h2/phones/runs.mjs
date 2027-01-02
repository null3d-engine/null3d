// The app runs that give the evidence for the pass list. Each one opens a screen of the app,
// reads the device log until the run ends, and returns what the phone gave. It judges nothing.
//
// The live log only tells the runner when to act. A phone can write more lines than the service
// keeps, and then a line of the app is lost. So a saved picture also ends a wait, and the whole log
// of the session, which comes after its end, replaces the live one before the run is judged.

import {
	CI_ACTIVITY,
	CI_PULL_PATHS,
	ciMarkersFromLog,
	pullPaths,
} from '../creek-frame/web/ci-shared.mjs';
import { deathIn, failureIn, processLogs } from '../runner/lib/app-log.mjs';
import { sleep as realSleep } from '../runner/lib/util.mjs';
import { kindOf, LIMITS } from './rules.mjs';

const PACKAGE = 'dev.null3d.nativehost.live';
const CREEK = `${PACKAGE}/.CreekActivity`;
const SOUND = `${PACKAGE}/.SoundActivity`;
/** The file that holds the app's held game picture. */
const SCENE_FILE = 'creek-live.png';
const on = (name) => ['z', name, 'true'];

/** The marks that end a run early, because nothing more can come. */
const FAILED = /NULL3D_CREEK_(BOOT_)?FAIL|NULL3D_CREEK_STEADY_FAIL/;
/** The longest wait for each run, in seconds. A slow phone may need minutes to load the scene. */
const WAIT_SECONDS = {
	picture: 180,
	scene: 420,
	play: 600,
	sound: 300,
	long: LIMITS.runSeconds + 600,
};
/**
 * When the long run takes its two pictures of the screen, in milliseconds after its first minute:
 * between the two parts whose memory is compared, so that a picture can move neither.
 */
const SCREENS_AT_MS = [130_000, 300_000];
/** How often the log is read, in milliseconds. */
const READ_EVERY_MS = 2000;
/** How often the phone is asked for a picture whose line in the log did not come, in milliseconds. */
const PULL_EVERY_MS = 10_000;
/** The last bytes of every whole PNG file. */
const PNG_END = Buffer.from('IEND\xaeB`\x82', 'latin1');
/** The wait between two drags, for a phone that missed the first. */
const DRAG_EVERY_MS = 8000;
/** Where the drag starts and ends, as parts of the screen that no control covers. */
const DRAG = { from: [0.18, 0.35], to: [0.36, 0.28] };

/**
 * Reads the log until `done` says that the run has ended, the app crashes or the wait is over.
 * `step` hears the log so far, so that it can act when the app asks for a finger or for Home.
 */
async function follow(phone, seconds, done, { sleep, now, step = async () => {} }) {
	const end = now() + seconds * 1000;
	let log = '';
	for (;;) {
		log += `${await phone.readLog()}\n`;
		if (done(log) || FAILED.test(log) || deathIn(log) || now() > end) return log;
		await step(log);
		await sleep(phone.logPause?.(READ_EVERY_MS) ?? READ_EVERY_MS);
	}
}

/**
 * Follows the log until the app has saved a picture, and returns the log with the picture, or with
 * null. The line in the log or the file itself says that the picture is there. The app deletes an
 * older file when it starts, and a file that it still writes has no end yet.
 */
async function followPicture(phone, seconds, paths, { saved, done = saved }, clock) {
	let bytes = null;
	let asked = clock.now();
	const step = async () => {
		if (bytes || clock.now() - asked < PULL_EVERY_MS) return;
		asked = clock.now();
		const file = await phone.pull(paths).catch(() => null);
		if (file?.subarray(-PNG_END.length).equals(PNG_END)) bytes = file;
	};
	// The app names the file after it has written it, so one more reading follows the copy.
	const log = await follow(phone, seconds, (text) => done(text) || bytes !== null, {
		...clock,
		step,
	});
	return { log, pictureBytes: saved(log) ? await phone.pull(paths) : bytes };
}

async function picture(phone, clock) {
	const failed = (text) => failureIn(text) !== undefined;
	await phone.open(CI_ACTIVITY, [on('capture')]);
	const first = await followPicture(
		phone,
		WAIT_SECONDS.picture,
		CI_PULL_PATHS,
		{
			saved: (text) => Boolean(ciMarkersFromLog(text).capture),
			done: (text) => {
				const marks = ciMarkersFromLog(text);
				return failed(text) || Boolean(marks.frameOk && marks.capture);
			},
		},
		clock,
	);
	await phone.open(CI_ACTIVITY, [on('capture'), on('invalid_call')]);
	const invalidLog = await follow(
		phone,
		WAIT_SECONDS.picture,
		(text) => {
			const marks = ciMarkersFromLog(text);
			return failed(text) || Boolean(marks.control && marks.controlOk);
		},
		clock,
	);
	return { ...first, invalidLog };
}

async function scene(phone, clock) {
	const saved = (text) => text.includes('NULL3D_CREEK_CAPTURE_PICTURE');
	const holds = [];
	for (const hold of LIMITS.scene.holds) {
		await phone.open(CREEK, [on('capture'), ['i', 'hold_seconds', String(hold)]]);
		holds.push(
			await followPicture(phone, WAIT_SECONDS.scene, pullPaths(SCENE_FILE), { saved }, clock),
		);
		if (!holds.at(-1).pictureBytes) break;
	}
	return {
		log: holds.map(({ log }) => log).join('\n'),
		pictureBytes: holds[0].pictureBytes,
		holds,
	};
}

async function play(phone, clock) {
	await phone.open(CREEK, [on('interaction_probe'), on('finger_probe')]);
	let dragged = Number.NEGATIVE_INFINITY;
	let left = false;
	let back = false;
	const step = async (log) => {
		const moved = log.includes('NULL3D_CREEK_PROBE_CHECK finger');
		if (log.includes('PROBE_STAGE finger-ready') && !moved) {
			if (clock.now() - dragged < DRAG_EVERY_MS) return;
			const size = /NULL3D_CREEK_FRAME_OK width=(\d+) height=(\d+)/.exec(log);
			if (!size) return;
			const at = ([x, y]) => [Math.round(x * Number(size[1])), Math.round(y * Number(size[2]))];
			dragged = clock.now();
			await phone.drag(at(DRAG.from), at(DRAG.to));
		} else if (log.includes('PROBE_STAGE home-ready') && !left) {
			left = true;
			await phone.home();
		} else if (log.includes('PROBE_STAGE home-paused') && !back) {
			back = true;
			await phone.bringBack(CREEK);
		}
	};
	const log = await follow(
		phone,
		WAIT_SECONDS.play,
		(text) => /NULL3D_CREEK_INTERACTION_(OK|FAIL)/.test(text),
		{ ...clock, step },
	);
	return { log };
}

async function sound(phone, clock) {
	await phone.open(SOUND, []);
	return {
		log: await follow(
			phone,
			WAIT_SECONDS.sound,
			(text) => /NULL3D_SOUND_(END|FAIL)/.test(text),
			clock,
		),
	};
}

async function long(phone, clock) {
	await phone.open(CREEK, [
		on('steady_probe'),
		['i', 'steady_seconds', String(LIMITS.runSeconds)],
		['s', 'preset', 'auto'],
	]);
	const screens = [];
	let started;
	const step = async (log) => {
		if (!log.includes('NULL3D_CREEK_RUN_START')) return;
		started ??= clock.now();
		if (clock.now() - started >= SCREENS_AT_MS[screens.length])
			screens.push(await phone.screenshot());
	};
	const log = await follow(
		phone,
		WAIT_SECONDS.long,
		(text) => text.includes('NULL3D_CREEK_STEADY_PROBE_OK'),
		{ ...clock, step },
	);
	return { log, screenBytes: screens };
}

/** Each run, with the app file that holds its scene. */
const STEPS = {
	picture: { app: 'picture', act: picture },
	scene: { app: 'creek', act: scene },
	play: { app: 'creek', act: play },
	sound: { app: 'sound', act: sound },
	long: { app: 'creek', act: long },
};

/** The app file that a run needs: `picture`, `creek` or `sound`. */
export const appOf = (run) => STEPS[kindOf(run)].app;

/**
 * The evidence of a run with the app's lines from the whole log, one process for each start of the
 * app. A log that does not hold every start leaves the evidence as it was.
 */
export function withWholeLog(given, whole) {
	const starts = given.holds?.length ?? (given.invalidLog === undefined ? 1 : 2);
	const logs = processLogs(whole).slice(-starts);
	if (logs.length < starts) return given;
	if (given.holds)
		return {
			...given,
			log: logs.join('\n'),
			holds: given.holds.map((hold, i) => ({ ...hold, log: logs[i] })),
		};
	return { ...given, log: logs[0], ...(starts > 1 && { invalidLog: logs[1] }) };
}

/** The lines of a run on which the runner acts. */
const ASKS = {
	play: ['PROBE_STAGE finger-ready', 'PROBE_STAGE home-ready', 'PROBE_STAGE home-paused'],
	long: ['NULL3D_CREEK_RUN_START'],
};
/** A line on which the runner had to act and that the live log lost, or undefined. */
export const lostAsk = (run, live, whole) =>
	ASKS[kindOf(run)]?.find((ask) => whole.includes(ask) && !live.includes(ask));

/** Takes an open phone through one run and returns the evidence. */
export function takeRun(run, phone, { sleep = realSleep, now = Date.now } = {}) {
	return STEPS[kindOf(run)].act(phone, { sleep, now });
}
