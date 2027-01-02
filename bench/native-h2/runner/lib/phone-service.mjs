// The service that rents the real phones, TestMu AI, as one object: whether it can give a phone now,
// where an app file lives once it is uploaded, how to open a phone with that app or with its
// browser, and how to close it and get its whole log. What happens on the phone goes through Appium.

import { basename } from 'node:path';
import { appLines } from './app-log.mjs';
import { AppiumError, appiumClient } from './appium.mjs';
import { authHeaders, makeRedactor } from './credentials.mjs';
import { logText } from './marker.mjs';
import {
	gpuOf,
	HUB_URL,
	hidingFetch,
	readTestMuCredentials,
	systemOf,
	testMuApi,
	testMuCapabilities,
} from './testmu.mjs';
import { sleep as realSleep, shortHash } from './util.mjs';

const HOME_KEY = 3;
/** The Android flag that brings a running screen to the front and keeps its state. */
const REORDER_TO_FRONT = '0x00020000';
/**
 * How often a session is asked for when the service cuts the request with no answer, as it does to
 * one that waits about a minute for a busy phone.
 */
export const OPEN_TRIES = 5;
const CLOSE_TRIES = 3;
const CLOSE_WAIT_MS = 3000;
/** The exit codes of a stopped command, by the signal that stopped it. */
const STOP_CODES = { SIGINT: 130, SIGTERM: 143 };
/** Whether an error says that the session ended already. */
export const isGone = (error) =>
	/invalid session id|no such session|session[- ](is )?(not[- ]found|already|terminated)/i.test(
		error.message,
	);

/**
 * The sessions that one client holds open. `close` tries again after a fault, and returns the
 * reason when the session may still be open, or undefined. `closeAll` is for a run that is stopped.
 * It asks for no more phones, and waits for one that is still opening, because the service would
 * open it all the same.
 */
export function openSessions(client, { sleep = realSleep, log = console.log } = {}) {
	const ids = new Set();
	const opening = new Set();
	let stopped = false;
	/** Asks for a session, and asks again while the service cuts the request with no answer. */
	const ask = async (capabilities) => {
		for (let attempt = 1; ; attempt++) {
			try {
				return await client.newSession(capabilities);
			} catch (error) {
				const cut = error instanceof AppiumError && error.code === 'no answer';
				if (!cut || stopped || attempt >= OPEN_TRIES) throw error;
				log(`the service cut the request for a phone, ${attempt} of ${OPEN_TRIES}; asking again`);
			}
		}
	};
	const close = async (id) => {
		let fault;
		for (let attempt = 1; attempt <= CLOSE_TRIES; attempt++) {
			if (attempt > 1) await sleep(CLOSE_WAIT_MS);
			try {
				await client.deleteSession(id);
				fault = undefined;
			} catch (error) {
				fault = isGone(error) ? undefined : error.message;
			}
			if (fault === undefined) {
				ids.delete(id);
				return undefined;
			}
		}
		return `the session ${id} may still be open: ${fault}`;
	};
	return {
		async open(capabilities) {
			const started = ask(capabilities).then((id) => {
				ids.add(id);
				return id;
			});
			opening.add(started);
			try {
				return await started;
			} finally {
				opening.delete(started);
			}
		},
		close,
		async closeAll() {
			stopped = true;
			await Promise.allSettled([...opening]);
			return (await Promise.all([...ids].map(close))).filter(Boolean);
		},
	};
}

/**
 * A reading with this many lines shows a phone that floods its log. The service keeps a fixed number
 * of the newest lines between two readings, so such a phone must be read again at once.
 */
const FLOOD_LINES = 2000;
const FLOOD_PAUSE_MS = 250;
/** The live log of each system. */
const LOGS = { android: 'logcat', ios: 'syslog' };

/** What the runner does on an open phone, through one Appium session. Only the log works on iOS too. */
export function appiumPhone(client, session, platform = 'android') {
	const run = (script, options) => client.execute(session, script, [options]);
	let flooded = false;
	return {
		/** What the phone says of itself: its maker, its model and its Android version. */
		facts: () => run('mobile: deviceInfo', {}),
		/** The screen as it is now, as the bytes of a PNG. */
		screenshot: async () => Buffer.from(await client.screenshot(session), 'base64'),
		/** Opens a screen of the app with start options, after it stops the app. */
		open: (component, extras) =>
			run('mobile: startActivity', { component, stop: true, wait: true, extras }),
		/** The lines that the device log gained since the last call, without those that the service lost. */
		async readLog() {
			const lines = await client.getLog(session, LOGS[platform]);
			const text = typeof lines === 'string' ? lines : logText(lines);
			flooded = text.split('\n').length > FLOOD_LINES;
			return text;
		},
		/** The wait before the next reading of the log: the wanted one, or a short one in a flood. */
		logPause: (ms) => (flooded ? Math.min(ms, FLOOD_PAUSE_MS) : ms),
		/** The bytes of the first of these files that the phone gives. */
		async pull(paths) {
			const refusals = [];
			for (const path of paths) {
				try {
					const bytes = Buffer.from(String(await client.pullFile(session, path)), 'base64');
					if (bytes.length > 0) return bytes;
					refusals.push(`${path}: empty`);
				} catch (error) {
					refusals.push(`${path}: ${error.message.slice(0, 200)}`);
				}
			}
			throw new Error(`the phone gave no file: ${refusals.join('; ')}`);
		},
		/** Drags a finger through the phone's own input system, from one pixel to another. */
		drag: (from, to) =>
			run('mobile: dragGesture', {
				startX: from[0],
				startY: from[1],
				endX: to[0],
				endY: to[1],
				speed: 600,
			}),
		home: () => run('mobile: pressKey', { keycode: HOME_KEY }),
		bringBack: (component) =>
			run('mobile: startActivity', { component, flags: REORDER_TO_FRONT, wait: true }),
	};
}

/** TestMu AI's real phones, with the account that the home folder names. */
export function phoneService({
	credentials = readTestMuCredentials(),
	fetchFn = fetch,
	sleep = realSleep,
} = {}) {
	const redact = makeRedactor(credentials);
	const api = testMuApi(credentials, { fetchFn, redact, sleep });
	const client = appiumClient(HUB_URL, authHeaders(credentials), {
		fetchFn: hidingFetch(fetchFn, redact),
		redact,
	});
	const log = (line) => console.log(redact(String(line)));
	const sessions = openSessions(client, { sleep, log });
	const mark = (id, passed) => api.mark(id, passed).catch(() => {});
	/** Why the service refused an app file, by the file's hash. It refuses the same file each time. */
	const refusals = new Map();
	return {
		name: 'TestMu AI',
		redact,
		/** Prints a line without the account. */
		log,
		/** The Appium client of the service, for commands that an open phone does not offer. */
		client,
		/** Gives an ended session its verdict. A verdict that does not arrive changes no result. */
		mark,
		/** Ends one session without its log, and returns the reason when it may still be open. */
		end: sessions.close,
		closeAll: sessions.closeAll,
		/**
		 * Closes every phone when this command is stopped, because an open session blocks the next
		 * one. `after` runs once they are closed.
		 */
		closeOnStop(after = () => {}) {
			for (const [signal, code] of Object.entries(STOP_CODES))
				process.once(signal, async () => {
					log('closing the phone; stop again to leave it open');
					for (const fault of await sessions.closeAll()) log(`WARNING  ${fault}`);
					after();
					process.exit(code);
				});
		},
		/**
		 * Refuses when the plan has no free phone. Returns the data center that lists the phone now, or
		 * undefined, which refuses nothing: the service's list leaves out phones that it can open.
		 */
		async check(phone) {
			const [region] = await Promise.all([api.regionOf(phone), api.check()]);
			return region;
		},
		/** Refuses when the service does not take the account, or when the plan has no free phone. */
		checkAccount: () => api.check(),
		/** Uploads an app file. A file that the service refuses is sent one time only. */
		async upload(app) {
			const { path, sha256 } = app.record;
			const refusal = refusals.get(sha256);
			if (refusal) throw refusal;
			try {
				return await api.upload(basename(path), app.bytes, `phones-${shortHash(sha256)}`);
			} catch (error) {
				if (error.status === 403) refusals.set(sha256, error);
				throw error;
			}
		},
		/**
		 * Opens a phone with an uploaded app, or with its browser when `app` is undefined. The phone
		 * may name its data center as `region`. `launch` starts the app at once, as
		 * `testMuCapabilities` says.
		 */
		async open(app, phone, names, { launch } = {}) {
			await api.waitForRoom();
			// The list only helps to choose a data center, so a phone opens without it too.
			const region = phone.region ?? (await api.regionOf(phone).catch(() => undefined));
			const system = systemOf(phone);
			const id = await sessions.open(testMuCapabilities(phone, app, names, { region, launch }));
			const opened = appiumPhone(client, id, system);
			return {
				id,
				names,
				...opened,
				facts: async () => ({ ...(await opened.facts()), gpu: await gpuOf(client, id) }),
				// An Android log holds the whole phone, which is too much to search at each reading.
				...(system === 'android' && { readLog: async () => appLines(await opened.readLog()) }),
			};
		},
		/**
		 * Ends a session and returns the whole device log, with the way to mark its verdict, and with
		 * the reason when the session may still be open. The service may give a log before it is
		 * whole, so `isWhole` says when a text is enough.
		 */
		async close(session, isWhole) {
			const notClosed = await sessions.close(session.id);
			return {
				log: await api.deviceLog(session.id, isWhole),
				mark: (passed) => mark(session.id, passed),
				notClosed,
			};
		},
	};
}
