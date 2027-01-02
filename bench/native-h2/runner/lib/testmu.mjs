// The interface of TestMu AI, once LambdaTest, as the runner uses it: the account from the home
// files, whether the plan has a free phone, the phones that a script can open now, the app upload,
// the session options, the facts of an open phone, and the log and the verdict of a session that
// ended. Everything else on the phone goes through the shared Appium client. Every error text
// passes through the redactor.

import { inflateRawSync } from 'node:zlib';
import { refusePrivateData } from '../../../../tools/lib/private-data.ts';
import { authHeaders, makeRedactor, readAccount } from './credentials.mjs';
import { sleep as realSleep } from './util.mjs';

export const HUB_URL = 'https://mobile-hub.lambdatest.com/wd/hub';
export const API_BASE = 'https://mobile-api.lambdatest.com/mobile-automation/api/v1';
/** The interface of the web sessions, which a browser on a phone is one of. */
export const WEB_API_BASE = 'https://api.lambdatest.com/automation/api/v1';
export const UPLOAD_URL = 'https://manual-api.lambdatest.com/app/upload/realDevice';

/** The data centers, in the order in which a phone is looked for. */
export const REGIONS = ['ap', 'eu', 'us'];
/** What an app session needs on each system, besides the phone. */
const DRIVERS = {
	android: {
		automationName: 'UiAutomator2',
		// Later major versions drop the log call that the runner uses.
		appiumVersion: '2.12.1',
	},
	ios: { automationName: 'XCUITest' },
};
/** The browser of each system. */
const BROWSERS = { android: 'chrome', ios: 'safari' };
/** How long a session may stay silent, in seconds. */
const IDLE_SECONDS = 300;
/** How long a session may wait for a busy phone, in seconds: the least that the service takes. */
const QUEUE_SECONDS = 300;

const CALL_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;
const TRIES = 3;
/** The service stores the log of a session some time after its end, and may add to it: three minutes of tries. */
const LOG_TRIES = 36;
const LOG_WAIT_MS = 5000;
/** A session that just ended counts as running for a short time: one minute of tries. */
const ROOM_TRIES = 12;
const ROOM_WAIT_MS = 5000;

/** An error that the service's own interface answered with, with the HTTP status when it had one. */
export class TestMuError extends Error {
	constructor(message, status) {
		super(message);
		this.name = 'TestMuError';
		this.status = status;
	}
}

/** Reads the account from two home files that their owner alone may read. */
export const readTestMuCredentials = (home) =>
	readAccount('TestMu', { userFile: '.testmu-user', keyFile: '.testmu' }, home);

/** The makers that the service leaves out of its phone names. */
const UNNAMED_MAKERS = /^(Google|Samsung|Motorola) /;

/** A short name of a phone for a file, such as `pixel9`. */
export const phoneTag = (device) =>
	device
		.replace(UNNAMED_MAKERS, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '');

/** A data center that a command names, or undefined when it names none. */
export function regionOption(name) {
	if (name !== undefined && !REGIONS.includes(name))
		throw new Error(`--region takes one of ${REGIONS.join(', ')}`);
	return name;
}

/** The system of a phone. A phone that names none has Android. */
export const systemOf = (phone) => phone.platform ?? 'android';

/** The name and the system version by which the service knows a phone of the runner. */
export function testMuPhone(phone) {
	return {
		deviceName: phone.device.replace(UNNAMED_MAKERS, ''),
		platformVersion: phone.osVersion.replace(/\.0$/, ''),
	};
}

/**
 * The session options for a phone, with an app, or with the system's browser when there is no app.
 * Without a data center the service takes the nearest one. A tunnel name lets the phone reach this
 * computer. The app starts with the session when `launch` is given, which holds the driver's own
 * options for that start, such as the arguments of the app.
 */
export function testMuCapabilities(phone, appUrl, names, { region, launch } = {}) {
	const platformName = systemOf(phone);
	return {
		platformName,
		...(!appUrl && { browserName: BROWSERS[platformName] }),
		'LT:Options': {
			w3c: true,
			isRealMobile: true,
			platformName,
			...testMuPhone(phone),
			...(region && { region: region.toUpperCase() }),
			...DRIVERS[platformName],
			...(appUrl && { app: appUrl, autoLaunch: launch !== undefined, ...launch }),
			build: names.build,
			name: names.session,
			...(names.tunnel && { tunnel: true, tunnelName: names.tunnel }),
			devicelog: true,
			video: true,
			queueTimeout: QUEUE_SECONDS,
			idleTimeout: IDLE_SECONDS,
			newCommandTimeout: IDLE_SECONDS,
		},
	};
}

/** The maker, the GPU and the driver. A maker's name can end with a comma and its legal form. */
const GLES_PARTS = /^(.+?(?:, (?:Ltd|Inc|LLC)\b\.?)?), (.+?), (OpenGL ES.*?)\s*$/;

/** The GPU of an open phone with its driver, as the system names it, or null when it names none. */
export async function gpuOf(client, session) {
	const answer = await client
		.execute(session, 'lambda-adb', [{ command: 'shell', text: 'dumpsys SurfaceFlinger' }])
		.catch(() => '');
	const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
	const gles = /GLES: ([^\n]+)/.exec(text)?.[1];
	if (!gles) return null;
	const [, vendor, renderer, driver] = GLES_PARTS.exec(gles) ?? [null, '', gles.trim(), ''];
	return { vendor, renderer, driver };
}

/** The bytes of every file in a zip archive, in the order of its list. */
function filesOf(zip) {
	const end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1');
	if (end < 0) throw new Error('the answer is not a zip archive');
	let entry = zip.readUInt32LE(end + 16);
	return Array.from({ length: zip.readUInt16LE(end + 10) }, () => {
		const packed = zip.readUInt16LE(entry + 10) !== 0;
		const size = zip.readUInt32LE(entry + 20);
		const file = zip.readUInt32LE(entry + 42);
		const start = file + 30 + zip.readUInt16LE(file + 26) + zip.readUInt16LE(file + 28);
		const bytes = zip.subarray(start, start + size);
		entry +=
			46 +
			zip.readUInt16LE(entry + 28) +
			zip.readUInt16LE(entry + 30) +
			zip.readUInt16LE(entry + 32);
		return packed ? inflateRawSync(bytes) : bytes;
	});
}

/**
 * A fetch that hides the account in the text of each refused answer, before a reader of that text
 * can cut it in the middle of a secret.
 */
export function hidingFetch(fetchFn, redact) {
	return async (url, request) => {
		const response = await fetchFn(url, request);
		if (response.ok) return response;
		return new Response(redact(await response.text()), { status: response.status });
	};
}

/** The calls to the service's own interface, for one account. */
export function testMuApi(credentials, options = {}) {
	const { fetchFn = fetch, redact = makeRedactor(credentials), sleep = realSleep } = options;
	const headers = authHeaders(credentials);

	/** The bytes of one answer. A fault of the network or the server is tried again. */
	async function call(what, url, request = {}, timeoutMs = CALL_TIMEOUT_MS) {
		let failure;
		for (let attempt = 1; attempt <= TRIES; attempt++) {
			if (attempt > 1) await sleep(2000 * (attempt - 1));
			let response;
			let bytes;
			try {
				response = await fetchFn(url, {
					...request,
					headers: { ...request.headers, ...headers },
					signal: AbortSignal.timeout(timeoutMs),
				});
				bytes = Buffer.from(await response.arrayBuffer());
			} catch (error) {
				failure = new TestMuError(redact(`TestMu did not answer ${what}: ${error.message}`));
				continue;
			}
			if (response.ok) return bytes;
			if (response.status === 401)
				throw new TestMuError(
					'TestMu refused the credentials: check ~/.testmu-user and ~/.testmu',
					401,
				);
			if (response.status === 403 && bytes.includes('Cloudflare'))
				throw new TestMuError(
					`the web firewall in front of TestMu refused ${what}; only TestMu's support can allow it`,
					403,
				);
			failure = new TestMuError(
				redact(
					`TestMu answered ${what} with ${response.status}: ${redact(bytes.toString()).slice(0, 300)}`,
				),
				response.status,
			);
			if (response.status !== 429 && response.status < 500) break;
		}
		throw failure;
	}
	const read = async (what, path, base = API_BASE) =>
		JSON.parse(String(await call(what, `${base}${path}`)));
	const sessionPath = (id) => `/sessions/${encodeURIComponent(id)}`;

	/** How many app sessions on phones the plan allows at a time, and how many run or wait now. */
	async function appSessions() {
		const { data } = await read('the session limit', '/org/concurrency');
		const limit = { most: data?.max_concurrency, running: data?.running, queued: data?.queued };
		if (!Object.values(limit).every(Number.isInteger))
			throw new TestMuError('TestMu answered the session limit without figures');
		return limit;
	}
	/** How many browser sessions run on phones now. Those on desktops take no phone. */
	async function browsersOnPhones() {
		const path = '/sessions?status=running&limit=100';
		const { data } = await read('the list of browser sessions', path, WEB_API_BASE);
		return (data ?? []).filter(({ platform }) => /^(android|ios)/i.test(platform)).length;
	}

	return {
		/**
		 * Refuses when the plan has no free phone, after `tries` looks with a pause between them. App
		 * sessions and browser sessions share the plan's phones, and the service's own figure counts
		 * the app sessions alone.
		 */
		async check(tries = 1) {
			for (let attempt = 1; ; attempt++) {
				const [{ most, running, queued }, browsers] = await Promise.all([
					appSessions(),
					browsersOnPhones(),
				]);
				if (most === 0) throw new Error('the TestMu plan allows no app session on a real phone');
				if (running + queued + browsers < most) return;
				if (attempt >= tries)
					throw new Error(
						`every phone of the TestMu plan is in use: ${running + queued} app and ${browsers} browser sessions, and the plan allows ${most} together`,
					);
				await sleep(ROOM_WAIT_MS);
			}
		},
		/** Waits for a free session, because one that just ended still counts for a short time. */
		waitForRoom() {
			return this.check(ROOM_TRIES);
		},
		/**
		 * The data center that lists a phone now, or undefined. The list is not complete: it leaves out
		 * busy phones, and some phones that open all the same.
		 */
		async regionOf(phone) {
			const { deviceName, platformVersion } = testMuPhone(phone);
			const os = systemOf(phone);
			const lists = await Promise.all(
				REGIONS.map((region) => read('the phone list', `/list?region=${region}&os=${os}`)),
			);
			const at = lists.findIndex((list) =>
				list.some(
					(one) =>
						one.deviceName.toLowerCase() === deviceName.toLowerCase() &&
						String(one.platformVersion) === platformVersion,
				),
			);
			return REGIONS[at];
		},
		/**
		 * Uploads an app file and returns the address that a session takes. An app that holds private data
		 * of this computer is not sent.
		 */
		async upload(fileName, bytes, customId) {
			refusePrivateData(fileName, bytes);
			const form = new FormData();
			form.set('appFile', new Blob([bytes]), fileName);
			form.set('name', fileName);
			form.set('custom_id', customId);
			const request = { method: 'POST', body: form };
			const answer = JSON.parse(
				String(await call('the upload', UPLOAD_URL, request, UPLOAD_TIMEOUT_MS)),
			);
			if (typeof answer.app_url !== 'string')
				throw new TestMuError('TestMu answered the upload without an app address');
			return answer.app_url;
		},
		async mark(id, passed) {
			await call('the verdict', `${API_BASE}${sessionPath(id)}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ status_ind: passed ? 'passed' : 'failed' }),
			});
		},
		/**
		 * The whole device log of a session that ended, from every file of its archive, because the
		 * service cuts the plain text after its first megabyte. It is asked for again until `isWhole`
		 * accepts it and it no longer grows, because a last line can arrive late. When the time is over,
		 * this returns the last text that came, or an empty one.
		 */
		async deviceLog(id, isWhole = (text) => text.trim() !== '') {
			const url = `${API_BASE}${sessionPath(id)}/log/devicelogzip`;
			let text = '';
			for (let attempt = 1; attempt <= LOG_TRIES; attempt++) {
				try {
					const next = filesOf(await call('the device log', url)).join('\n');
					if (next === text && isWhole(text)) return text;
					text = next || text;
				} catch {}
				if (attempt < LOG_TRIES) await sleep(LOG_WAIT_MS);
			}
			return text;
		},
	};
}
