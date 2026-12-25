// The app runs that give the evidence for the pass list. Each one opens a screen of the app,
// reads the device log until the run ends, and returns what the phone gave. It judges nothing.

import {
	CI_ACTIVITY,
	CI_PULL_PATHS,
	ciMarkersFromLog,
	pullPaths,
} from '../creek-frame/web/ci-shared.mjs';
import { deathIn, failureIn } from '../runner/lib/app-log.mjs';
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
		await sleep(READ_EVERY_MS);
	}
}

async function picture(phone, clock) {
	const capture = async (extras, done) => {
		await phone.open(CI_ACTIVITY, extras);
		return follow(
			phone,
			WAIT_SECONDS.picture,
			(text) => failureIn(text) !== undefined || done(ciMarkersFromLog(text)),
			clock,
		);
	};
	const log = await capture([on('capture')], (marks) => marks.frameOk && marks.capture);
	const bytes = ciMarkersFromLog(log).capture ? await phone.pull(CI_PULL_PATHS) : null;
	const invalidLog = await capture(
		[on('capture'), on('invalid_call')],
		(marks) => marks.control && marks.controlOk,
	);
	return { log, pictureBytes: bytes, invalidLog };
}

async function scene(phone, clock) {
	const saved = (text) => text.includes('NULL3D_CREEK_CAPTURE_PICTURE');
	const holds = [];
	for (const hold of LIMITS.scene.holds) {
		await phone.open(CREEK, [on('capture'), ['i', 'hold_seconds', String(hold)]]);
		const log = await follow(phone, WAIT_SECONDS.scene, saved, clock);
		holds.push({
			log,
			pictureBytes: saved(log) ? await phone.pull(pullPaths(SCENE_FILE)) : null,
		});
		if (!saved(log)) break;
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

/** Takes an open phone through one run and returns the evidence. */
export function takeRun(run, phone, { sleep = realSleep, now = Date.now } = {}) {
	return STEPS[kindOf(run)].act(phone, { sleep, now });
}
