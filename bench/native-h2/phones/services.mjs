// The device services that the runner can use. A service answers four questions: whether it can give
// the phone now, where an app file lives once it is uploaded, how to open a phone with that app, and
// how to close it and get its whole log. Everything that happens on the phone goes through Appium,
// which every service here speaks, so a service needs only its own address, sign-in and capabilities.

import { basename } from 'node:path';
import {
	fetchDeviceLog,
	fetchDevices,
	fetchPlan,
	findSessionByBuild,
	HUB_URL,
	markSession,
	uploadApp,
} from '../runner/lib/api.mjs';
import { appLines } from '../runner/lib/app-log.mjs';
import { appiumClient } from '../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../runner/lib/credentials.mjs';
import { appCapabilities, appDeviceProblems } from '../runner/lib/devices.mjs';
import { logText } from '../runner/lib/marker.mjs';
import {
	gpuOf,
	hidingFetch,
	readTestMuCredentials,
	HUB_URL as TESTMU_HUB_URL,
	testMuApi,
	testMuCapabilities,
} from '../runner/lib/testmu.mjs';
import { sleep as realSleep, shortHash } from '../runner/lib/util.mjs';

const HOME_KEY = 3;
/** The Android flag that brings a running screen to the front and keeps its state. */
const REORDER_TO_FRONT = '0x00020000';
const CLOSE_TRIES = 3;
const CLOSE_WAIT_MS = 3000;
/** What a service answers about a session that ended already. */
const GONE =
	/invalid session id|no such session|session[- ](is )?(not[- ]found|already|terminated)/i;

/**
 * The sessions that one client holds open. `close` tries again after a fault, and returns the
 * reason when the session may still be open, or undefined. `closeAll` is for a run that is stopped.
 * It also waits for a phone that is still opening, because the service would open it all the same.
 */
export function openSessions(client, sleep = realSleep) {
	const ids = new Set();
	const opening = new Set();
	const close = async (id) => {
		let fault;
		for (let attempt = 1; attempt <= CLOSE_TRIES; attempt++) {
			if (attempt > 1) await sleep(CLOSE_WAIT_MS);
			try {
				await client.deleteSession(id);
				fault = undefined;
			} catch (error) {
				fault = GONE.test(error.message) ? undefined : error.message;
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
			const started = client.newSession(capabilities).then((id) => {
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
			await Promise.allSettled([...opening]);
			return (await Promise.all([...ids].map(close))).filter(Boolean);
		},
	};
}

/** What the runner does on an open phone, through one Appium session. */
export function appiumPhone(client, session) {
	const run = (script, options) => client.execute(session, script, [options]);
	return {
		/** What the phone says of itself: its maker, its model and its Android version. */
		facts: () => run('mobile: deviceInfo', {}),
		/** The screen as it is now, as the bytes of a PNG. */
		screenshot: async () => Buffer.from(await client.screenshot(session), 'base64'),
		/** Opens a screen of the app with start options, after it stops the app. */
		open: (component, extras) =>
			run('mobile: startActivity', { component, stop: true, wait: true, extras }),
		/** The lines that the device log gained since the last call. */
		async readLog() {
			const lines = await client.getLog(session, 'logcat');
			return typeof lines === 'string' ? lines : logText(lines);
		},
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

/** BrowserStack App Automate, with the account that the environment or the home folder names. */
export function browserStack() {
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const fetchFn = hidingFetch(fetch, redact);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { fetchFn, redact });
	const sessions = openSessions(client);
	const named = (phone) => ({
		key: phone.key,
		platform: 'android',
		device: phone.device,
		osVersion: phone.osVersion,
		automationName: 'UiAutomator2',
	});
	return {
		name: 'BrowserStack App Automate',
		redact,
		closeAll: sessions.closeAll,
		async check(phone) {
			const [plan, devices] = await Promise.all([
				fetchPlan(credentials, { redact }),
				fetchDevices(credentials, { redact }),
			]);
			const [problem] = appDeviceProblems([named(phone)], devices ?? []);
			if (problem) throw new Error(problem);
			if (plan.parallel_sessions_running >= plan.parallel_sessions_max_allowed)
				throw new Error('every session of the plan is in use');
		},
		async upload(app) {
			const { appUrl } = await uploadApp(credentials, basename(app.record.path), app.bytes, {
				customId: `phones-${shortHash(app.record.sha256)}`,
				redact,
			});
			return appUrl;
		},
		async open(app, phone, names) {
			const capabilities = {
				...appCapabilities(named(phone), app, names, credentials),
				// The screens that the runner opens are not the app's launcher screen.
				'appium:autoLaunch': false,
			};
			const id = await sessions.open(capabilities);
			return { id, names, ...appiumPhone(client, id) };
		},
		/**
		 * Ends a session and returns the whole device log, with the way to mark its verdict, and with
		 * the reason when the session may still be open.
		 */
		async close(session, phone) {
			const notClosed = await sessions.close(session.id);
			const details = await findSessionByBuild(credentials, {
				buildName: session.names.build,
				sessionName: session.names.session,
				device: phone.device,
				redact,
			}).catch(() => undefined);
			if (!details?.hashed_id) return { log: '', mark: async () => {}, notClosed };
			return {
				log: await fetchDeviceLog(credentials, details, { redact }).catch(() => ''),
				mark: (passed) =>
					markSession(credentials, details.hashed_id, passed, 'the pass list', { redact }).catch(
						() => {},
					),
				notClosed,
			};
		},
	};
}

/** TestMu AI's real phones, with the account that the home folder names. */
export function testMu({
	credentials = readTestMuCredentials(),
	fetchFn = fetch,
	sleep = realSleep,
} = {}) {
	const redact = makeRedactor(credentials);
	const api = testMuApi(credentials, { fetchFn, redact, sleep });
	const client = appiumClient(TESTMU_HUB_URL, authHeaders(credentials), {
		fetchFn: hidingFetch(fetchFn, redact),
		redact,
	});
	const sessions = openSessions(client, sleep);
	/** Why the service refused an app file, by the file's hash. It refuses the same file each time. */
	const refusals = new Map();
	return {
		name: 'TestMu AI',
		redact,
		closeAll: sessions.closeAll,
		/** Checks the plan alone, because the service's list leaves out phones that it can open. */
		check: () => api.check(),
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
		async open(app, phone, names) {
			await api.waitForRoom();
			// The list only helps to choose a data center, so a phone opens without it too.
			const region = await api.regionOf(phone).catch(() => undefined);
			const id = await sessions.open(testMuCapabilities(phone, app, names, region));
			const opened = appiumPhone(client, id);
			return {
				id,
				names,
				...opened,
				facts: async () => ({ ...(await opened.facts()), gpu: await gpuOf(client, id) }),
				// This service logs the whole phone, which is too much to search at each reading.
				readLog: async () => appLines(await opened.readLog()),
			};
		},
		/**
		 * Ends a session and returns the whole device log, with the way to mark its verdict, and with
		 * the reason when the session may still be open. The service may give a log before it is
		 * whole, so `isWhole` says when a text is enough.
		 */
		async close(session, _phone, isWhole) {
			const notClosed = await sessions.close(session.id);
			return {
				log: await api.deviceLog(session.id, isWhole),
				mark: (passed) => api.mark(session.id, passed).catch(() => {}),
				notClosed,
			};
		},
	};
}

/** The services by the name that the table of classes gives them. */
export const SERVICES = { browserstack: browserStack, testmu: testMu };
