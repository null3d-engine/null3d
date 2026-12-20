// TestMu AI, once LambdaTest, as the runner uses it: the account from the home files, the limit of
// the plan, the phones that a script can open now, the app upload, the session options, the facts
// of an open phone, and the log and the verdict of a session that ended. Everything else on the
// phone goes through the shared Appium client. Every error text passes through the redactor.

import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { refusePrivateData } from '../../../../tools/lib/private-data.ts';
import { authHeaders, makeRedactor } from './credentials.mjs';
import { sleep as realSleep } from './util.mjs';

export const HUB_URL = 'https://mobile-hub.lambdatest.com/wd/hub';
export const API_BASE = 'https://mobile-api.lambdatest.com/mobile-automation/api/v1';
export const UPLOAD_URL = 'https://manual-api.lambdatest.com/app/upload/realDevice';

/** The data centers, in the order in which a phone is looked for. */
export const REGIONS = ['ap', 'eu', 'us'];
/** The Appium that the service starts. Later major versions drop the log call that the runner uses. */
const APPIUM_VERSION = '2.12.1';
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

function readSecret(home, name, what) {
	const path = join(home, name);
	let mode;
	try {
		mode = statSync(path).mode;
	} catch {
		throw new Error(`no TestMu ${what}: put it in ~/${name} and run chmod 600 ~/${name}`);
	}
	if ((mode & 0o077) !== 0)
		throw new Error(`~/${name} can be read by other users: run chmod 600 ~/${name}`);
	const value = readFileSync(path, 'utf8').trim();
	if (!value) throw new Error(`~/${name} is empty: put the TestMu ${what} in it`);
	return value;
}

/** Reads the account from two home files that their owner alone may read. */
export function readTestMuCredentials(home = homedir()) {
	return {
		user: readSecret(home, '.testmu-user', 'username'),
		key: readSecret(home, '.testmu', 'access key'),
	};
}

/** The makers that the service leaves out of its phone names. */
const UNNAMED_MAKERS = /^(Google|Samsung|Motorola) /;

/** The name and the Android version by which the service knows a phone of the runner. */
export function testMuPhone(phone) {
	return {
		deviceName: phone.device.replace(UNNAMED_MAKERS, ''),
		platformVersion: phone.osVersion.replace(/\.0$/, ''),
	};
}

/**
 * The session options for a phone, with an app, or with Chrome when there is no app. Without a data
 * center the service takes the nearest one. A tunnel name lets the phone reach this computer.
 */
export function testMuCapabilities(phone, appUrl, names, region) {
	return {
		platformName: 'android',
		...(!appUrl && { browserName: 'chrome' }),
		'LT:Options': {
			w3c: true,
			isRealMobile: true,
			platformName: 'android',
			...testMuPhone(phone),
			...(region && { region: region.toUpperCase() }),
			appiumVersion: APPIUM_VERSION,
			automationName: 'UiAutomator2',
			// The screens that the runner opens are not the app's launcher screen.
			...(appUrl && { app: appUrl, autoLaunch: false }),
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

/** The GPU of an open phone with its driver, as the system names it, or null when it names none. */
export async function gpuOf(client, session) {
	const answer = await client
		.execute(session, 'lambda-adb', [{ command: 'shell', text: 'dumpsys SurfaceFlinger' }])
		.catch(() => '');
	const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
	const gles = /GLES: ([^\n]+)/.exec(text)?.[1];
	if (!gles) return null;
	const [vendor, renderer, ...driver] = gles.split(',').map((part) => part.trim());
	return { vendor, renderer, driver: driver.join(', ') };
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
	const read = async (what, path) => JSON.parse(String(await call(what, `${API_BASE}${path}`)));
	const sessionPath = (id) => `/sessions/${encodeURIComponent(id)}`;

	return {
		/** How many sessions the plan allows at a time, and how many run or wait now. */
		async limit() {
			const { data } = await read('the session limit', '/org/concurrency');
			const limit = { most: data?.max_concurrency, running: data?.running, queued: data?.queued };
			if (!Object.values(limit).every(Number.isInteger))
				throw new TestMuError('TestMu answered the session limit without figures');
			return limit;
		},
		/** Refuses when the plan has no free app session, after `tries` looks with a pause between them. */
		async check(tries = 1) {
			for (let attempt = 1; ; attempt++) {
				const { most, running, queued } = await this.limit();
				if (most === 0) throw new Error('the TestMu plan allows no app session on a real phone');
				if (running + queued < most) return;
				if (attempt >= tries) throw new Error('every session of the TestMu plan is in use');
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
			const lists = await Promise.all(
				REGIONS.map((region) => read('the phone list', `/list?region=${region}&os=android`)),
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
		/** What the service recorded about a session, such as its length in seconds. */
		async session(id) {
			return (await read('the session', sessionPath(id))).data;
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
