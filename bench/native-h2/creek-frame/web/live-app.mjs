// What the tools that measure the live Creek app on a phone share: a copy of the app with a changed
// boot script, and a phone that starts the app and gives its log, through adb or the device cloud.

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HUB_URL, uploadApp } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { logText } from '../../runner/lib/marker.mjs';
import { sha256, sleep } from '../../runner/lib/util.mjs';
import { option } from './page.mjs';

const BOOT = 'assets/boot.js';
const SCENE = 'assets/null3d-scene.json';
const ACTIVITY = 'dev.null3d.nativehost.live/.CreekActivity';
const FAILED = /CREEK_FAIL|BOOT_FAIL|STEADY_FAIL|FATAL EXCEPTION|Fatal signal/;

/**
 * Writes a copy of the live app `from` to `to`. Its boot script runs `prelude` first, and each pair of
 * `changes` replaces one text of the script.
 */
export function packApp(from, to, prelude, changes) {
	const sdk = process.env.ANDROID_HOME ?? resolve(homedir(), 'Library/Android/sdk');
	const tools = resolve(sdk, 'build-tools/36.0.0');
	const work = mkdtempSync(join(tmpdir(), 'live-app-'));
	try {
		const draft = join(work, 'draft.apk');
		copyFileSync(from, draft);
		// An app without the record of its scene can hold an old scene, so it is refused.
		const scene = execFileSync('unzip', ['-p', from, SCENE], { encoding: 'utf8' });
		console.log(`scene ${scene.replace(/\s+/g, ' ').slice(0, 400)}`);
		let boot = execFileSync('unzip', ['-p', from, BOOT], { encoding: 'utf8' });
		for (const [text, replacement] of changes) {
			if (boot.split(text).length !== 2)
				throw new Error('the boot script is not the one that this tool changes');
			boot = boot.replace(text, () => replacement);
		}
		mkdirSync(join(work, 'assets'));
		writeFileSync(join(work, BOOT), prelude + boot);
		execFileSync('zip', ['-q', '-0', draft, BOOT], { cwd: work });
		execFileSync(resolve(tools, 'zipalign'), ['-f', '-P', '16', '4', draft, to]);
		const key = [
			'--ks',
			resolve(homedir(), '.android/debug.keystore'),
			'--ks-pass',
			'pass:android',
		];
		execFileSync(resolve(tools, 'apksigner'), ['sign', ...key, to]);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	console.log(`wrote ${to}, sha256 ${sha256(readFileSync(to))}`);
}

/** Sends the app file to the device cloud and prints its address there. */
export async function uploadLiveApp(app, name) {
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const { appUrl } = await uploadApp(credentials, name, readFileSync(app), { redact });
	console.log(appUrl);
}

/** Starts and reads the app through adb. */
function adbPhone(serial, app) {
	const adb = (...args) =>
		execFileSync('adb', ['-s', serial, ...args], {
			encoding: 'utf8',
			maxBuffer: 64 << 20,
			timeout: 120_000,
		});
	const flag = { z: '--ez', i: '--ei', s: '--es' };
	return {
		name: serial,
		async open() {
			adb('install', '-r', app);
		},
		async start(extras) {
			adb('logcat', '-c');
			const given = extras.flatMap(([type, name, value]) => [flag[type], name, value]);
			// The phone's shell reads the line again, so a value with an "&" needs quotes of its own.
			const quoted = given.map((word) => `'${word}'`);
			adb('shell', 'am', 'start', '-S', '-n', ACTIVITY, ...quoted);
		},
		read: async () => ({ whole: adb('logcat', '-d') }),
		async close() {
			adb('shell', 'am', 'force-stop', ACTIVITY.split('/')[0]);
		},
	};
}

/** Starts and reads the app in one App Automate session. */
function cloudPhone(device, osVersion, appUrl, buildName) {
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
	const phone = {
		async open() {
			phone.name = await client.newSession({
				platformName: 'android',
				'appium:deviceName': device,
				'appium:platformVersion': osVersion,
				'appium:automationName': 'UiAutomator2',
				'appium:app': appUrl,
				'appium:autoLaunch': false,
				'appium:newCommandTimeout': 300,
				'bstack:options': {
					userName: credentials.user,
					accessKey: credentials.key,
					projectName: 'frame trial',
					buildName,
					sessionName: `${buildName} ${device}`,
					deviceLogs: true,
					video: false,
					idleTimeout: 300,
				},
			});
		},
		async start(extras) {
			await client.getLog(phone.name, 'logcat');
			await client.execute(phone.name, 'mobile: startActivity', [
				{ component: ACTIVITY, stop: true, wait: true, extras },
			]);
		},
		read: async () => ({ more: logText(await client.getLog(phone.name, 'logcat')) }),
		async close() {
			if (phone.name) await client.deleteSession(phone.name);
		},
	};
	return phone;
}

/** The phone that the command names, by --serial or by --device, --os-version and --app-url. */
function namedPhone(app, buildName) {
	const serial = option('--serial');
	return serial
		? adbPhone(serial, app)
		: cloudPhone(option('--device'), option('--os-version'), option('--app-url'), buildName);
}

/** Opens the phone that the command names, gives it to `use`, and closes it whatever happens. */
export async function withPhone(app, buildName, use) {
	const phone = namedPhone(app, buildName);
	// A caller's time limit must not leave the phone taken.
	process.once('SIGTERM', async () => {
		await phone.close().catch(() => {});
		process.exit(143);
	});
	try {
		await phone.open();
		console.log(`session ${phone.name}`);
		await use(phone);
	} finally {
		// The results are saved by now, so a phone that does not answer the close takes nothing away.
		await phone
			.close()
			.catch((error) => console.error(`the session did not close: ${error.message}`));
	}
}

/**
 * Starts the app with `extras` and gives its log once that holds `done`. `refuse` may answer why a log so
 * far cannot count.
 */
export async function runApp(phone, extras, { done, limitMs, logFile, refuse, pollMs = 2000 }) {
	await phone.start(extras);
	const deadline = Date.now() + limitMs;
	let text = '';
	while (!text.includes(done)) {
		const reason = FAILED.test(text)
			? 'the app reported a failure'
			: (refuse?.(text) ?? (Date.now() > deadline ? 'the app did not finish' : undefined));
		if (reason) throw new Error(reason);
		await sleep(pollMs);
		const { whole, more } = await phone.read();
		text = whole ?? `${text}${more}\n`;
		if (logFile) writeFileSync(logFile, text);
	}
	return text;
}

/**
 * Runs in the app, before the engine: catches the text that each shader had before the engine's repair of
 * the mip level blend edited it. The editor starts with one search in the text, and the GPU gets the edited
 * text in the same call. `plainOf` takes the text of each new shader and gives the text from before
 * the edit, or undefined where no edit changed it. `unpaired` counts edited texts with none.
 */
function watchEdits(now) {
	const search = '\\bvar (\\w+): (texture_\\w+)<f32>';
	const matchAll = String.prototype.matchAll;
	const found = { texts: 0, changed: 0, unpaired: 0, ms: 0 };
	let before;
	let from = 0;
	String.prototype.matchAll = function (pattern) {
		if (pattern.source === search) {
			before = String(this);
			from = now();
		}
		return matchAll.call(this, pattern);
	};
	const plainOf = (code) => {
		const plain = before;
		before = undefined;
		if (plain !== undefined) {
			found.texts++;
			found.ms += now() - from;
		}
		const edited = code.includes('null3d_between_levels_');
		if (edited && plain === undefined) found.unpaired++;
		if (!edited || plain === undefined) return undefined;
		found.changed++;
		return plain;
	};
	return { found, plainOf };
}

/** Runs in the app, before the engine: gives `use` each GPU device that the engine asks for. */
function onDevice(use) {
	const requestAdapter = navigator.gpu.requestAdapter;
	navigator.gpu.requestAdapter = async (...options) => {
		const adapter = await requestAdapter.apply(navigator.gpu, options);
		const requestDevice = adapter?.requestDevice;
		if (requestDevice)
			adapter.requestDevice = async (...needs) => {
				const device = await requestDevice.apply(adapter, needs);
				use(device);
				return device;
			};
		return adapter;
	};
}

/** The sources of `watchEdits` and `onDevice`, for a boot script. */
export const WATCH_EDITS = watchEdits.toString();
export const ON_DEVICE = onDevice.toString();

/** The objects that the log's lines of one kind hold. */
export const linesOf = (text, marker) =>
	text
		.split('\n')
		.filter((line) => line.includes(marker))
		.map((line) => JSON.parse(line.slice(line.indexOf(marker) + marker.length)));

export const median = (values) => {
	const sorted = values.toSorted((a, b) => a - b);
	const half = sorted.length >> 1;
	return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
