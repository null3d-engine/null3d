// Runs the live Android app on a BrowserStack App Automate phone in capture mode, waits for the
// held picture, copies the PNG out of the phone and records the hashes and the held-frame facts.
// With --invalid-call it runs the same capture and then the app's one invalid WebGPU call.
//
//   node bench/native-h2/creek-frame/web/pixel9-live-app.mjs \
//     --app platforms/android/live/build/outputs/apk/debug/live-debug.apk \
//     --reference bench/native-h2/creek-frame/results/reference-chrome-pixel9-live.png \
//     --out bench/native-h2/creek-frame/results/pixel9-live-app-low.png \
//     --run bench/native-h2/creek-frame/results/pixel9-live-app-run.json \
//     --log bench/native-h2/creek-frame/results/pixel9-live-app-log.txt
//   node bench/native-h2/creek-frame/web/pixel9-live-app.mjs --demo terrain \
//     --device "Samsung Galaxy S25" --reference <reference.png> --out <file.png>
//   node bench/native-h2/creek-frame/web/pixel9-live-app.mjs --invalid-call ...
//   node bench/native-h2/creek-frame/web/pixel9-live-app.mjs --dry-run
//
// App Automate's UiAutomator2 driver has no mobile: pullFile and keeps adb_shell disabled. The
// script copies the picture with Appium's legacy pull_file route from the app's shared external
// files folder, with the app's internal files folder as a fallback. It starts no session with
// --dry-run.

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import {
	fetchDeviceLog,
	fetchDevices,
	fetchPlan,
	fetchSession,
	findSessionByBuild,
	HUB_URL,
	markSession,
	uploadApp,
} from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { parseOptions } from '../../runner/lib/cli.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { appDeviceProblems } from '../../runner/lib/devices.mjs';
import { logText, parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import {
	buildStamp,
	formatBytes,
	sha256,
	shortHash,
	sleep,
	writeJson,
	writeText,
} from '../../runner/lib/util.mjs';
import { engineBuild, loadPng, repo } from './page.mjs';

const RESULTS = resolve(repo, 'bench/native-h2/creek-frame/results');
const DEFAULT_APK = resolve(repo, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const CAPTURE_FILE = 'creek-live.png';
const PULL_PATHS = [
	`/sdcard/Android/data/${PACKAGE}/files/${CAPTURE_FILE}`,
	`/storage/emulated/0/Android/data/${PACKAGE}/files/${CAPTURE_FILE}`,
	`@${PACKAGE}/files/${CAPTURE_FILE}`,
];
const FAILURE_MARKERS = [
	'NULL3D_CREEK_FAIL',
	'NULL3D_CREEK_BOOT_FAIL',
	'NULL3D_CREEK_CONTROL_FAIL',
	'FATAL EXCEPTION',
];
const LIMITS = {
	threshold: 0.1,
	whole: { share: 0.001, mean: 1 },
	tile: { size: 32, share: 0.01, mean: 1 },
	blankPictures: 'refused',
};
const APP_PHONES = [
	{
		key: 'pixel9',
		platform: 'android',
		device: 'Google Pixel 9',
		osVersion: '17.0',
		automationName: 'UiAutomator2',
	},
	{
		key: 'galaxys24',
		platform: 'android',
		device: 'Samsung Galaxy S24',
		osVersion: '16.0',
		automationName: 'UiAutomator2',
	},
	{
		key: 'galaxys25',
		platform: 'android',
		device: 'Samsung Galaxy S25',
		osVersion: '17.0',
		automationName: 'UiAutomator2',
	},
];

const USAGE = `usage: node bench/native-h2/creek-frame/web/pixel9-live-app.mjs [options]

Options:
  --app <file|bs://url>  the live APK or an already uploaded app URL
  --apk <file>           the local APK whose hash and size the record names for a bs:// URL
  --demo <name>          the demo sketch in the APK; default creek
  --device <name>        the Automate phone; default "Google Pixel 9"
  --out <file.png>       where the pulled picture goes
  --run <file.json>      where the normal picture run record goes
  --log <file.txt>       where the redacted device log goes
  --reference <file.png> the same phone's Chrome reference for a normal picture run
  --limits <file>        the written limits for a phone without a browser reference
  --emulator <file.png>  the emulator host-GPU picture for the no-reference rule
  --pixel9 <file.png>    the Pixel 9 picture for the no-reference rule
  --invalid-call         run the invalid-GPU-call control with the capture
  --accepted-run <file>  the accepted normal run for --invalid-call
  --os-version <v>       the phone's Android version; default 17.0
  --wait <seconds>       how long to wait for the capture and control; default 900
  --build <name>         the build name on the dashboard
  --dry-run              check the account, plan, devices, APK and engine, and start no session
  --help                 print this text`;

function fail(message) {
	throw new Error(message);
}

function sha256File(path) {
	return sha256(readFileSync(path));
}

function isGone(error) {
	return (
		error?.name === 'AppiumError' &&
		(['invalid session id', 'no such session', 'session not found', 'unknown session'].includes(
			error.code,
		) ||
			/session.*(ended|not found|not exist)/i.test(error.message))
	);
}

function firstFailure(text) {
	const line = String(text)
		.split('\n')
		.find((each) => FAILURE_MARKERS.some((marker) => each.includes(marker)));
	return line?.trim();
}

/** The RGBA bytes of an opaque RGB PNG, which is how the live capture hashes its pixels. */
function opaqueRgba(picture) {
	if (picture.width !== 960 || picture.height !== 540)
		fail(`the picture is ${picture.width} by ${picture.height}, not 960 by 540`);
	const rgba = Buffer.alloc(picture.width * picture.height * 4);
	for (let i = 0, j = 0; j < picture.rgb.length; i += 4, j += 3) {
		rgba[i] = picture.rgb[j];
		rgba[i + 1] = picture.rgb[j + 1];
		rgba[i + 2] = picture.rgb[j + 2];
		rgba[i + 3] = 255;
	}
	return rgba;
}

/** Reads the held-frame facts and checks the capture gates that the app also enforces. */
function checkHeld(held) {
	if (!held) fail('the app logged no NULL3D_CREEK_HOLD line');
	if (held.hold !== 1 || Math.abs(Number(held.time) - 1) > 1e-9)
		fail(
			`the held frame time is ${String(held.time)} for a requested hold of ${String(held.hold)}, not 1 s`,
		);
	if (held.width !== 960 || held.height !== 540)
		fail(`the held frame is ${held.width} by ${held.height}, not 960 by 540`);
	if (held.tier !== 'webgpu')
		fail(`the held frame drew on ${String(held.tier)}, not the WebGPU tier`);
	if (held.directDraws !== false)
		fail(
			`the held frame did not use the indirect draw path: directDraws=${String(held.directDraws)}`,
		);
	const canvas = held.canvas;
	if (
		canvas?.width !== 960 ||
		canvas.height !== 540 ||
		canvas.cssWidth !== 960 ||
		canvas.cssHeight !== 540 ||
		canvas.ratio !== 1
	)
		fail(`the held canvas is not 960 by 540 at pixel ratio 1: ${JSON.stringify(canvas)}`);
	const delta = held.presentDelta;
	const frames = delta?.frames;
	const presents = delta?.surfacePresents;
	const failures = delta?.surfacePresentFailures;
	if (!(Number(frames) >= 1) || !(Number(presents) >= 1) || failures !== 0)
		fail(
			`the held frame did not present once: ${JSON.stringify({ before: held.presentBefore, present: held.present, delta })}`,
		);
	return {
		hold: held.hold,
		time: held.time,
		frame: held.frame,
		width: held.width,
		height: held.height,
		tier: held.tier,
		directDraws: held.directDraws,
		canvas,
		presentBefore: held.presentBefore,
		present: held.present,
		presentDelta: held.presentDelta,
		mode: held.mode ?? null,
		capabilities: held.capabilities ?? null,
	};
}

/** Checks a reference capture's build and held-frame facts when a normal picture run names one. */
function readReference(path) {
	const picturePath = resolve(path);
	if (!existsSync(picturePath)) fail(`no reference picture at ${picturePath}`);
	const jsonPath = `${picturePath}.json`;
	if (!existsSync(jsonPath)) fail(`no reference record at ${jsonPath}`);
	const record = JSON.parse(readFileSync(jsonPath, 'utf8'));
	if (record.coreSha256 && record.coreSha256 !== build.coreSha256)
		fail(`the reference core ${record.coreSha256} is not this checkout's core ${build.coreSha256}`);
	if (record.hold !== 1) fail(`the reference hold is ${String(record.hold)}, not 1`);
	if (record.held?.tier !== 'webgpu')
		fail(`the reference did not draw on the WebGPU tier: ${String(record.held?.tier)}`);
	if (record.held?.directDraws !== false)
		fail(
			`the reference did not use the indirect draw path: directDraws=${String(record.held?.directDraws)}`,
		);
	if (record.classCheck?.passed !== true)
		fail('the reference did not pass the canvas versus read-back class check');
	if (record.variation?.passed !== true) fail('the two reference loads did not agree');
	if (record.demo && record.demo !== demo)
		fail(`the reference is for the ${record.demo} demo, not ${demo}`);
	if (record.device && record.device !== device.device)
		fail(`the reference is from ${record.device}, not ${device.device}`);
	return {
		picture: relative(repo, picturePath),
		pngSha256: sha256File(picturePath),
		json: relative(repo, jsonPath),
		commit: record.commit ?? null,
		coreSha256: record.coreSha256 ?? null,
		query: record.query ?? null,
		hold: record.hold,
		held: record.held ?? null,
		classCheck: record.classCheck,
		variation: record.variation,
	};
}

/** Reads a redacted device log and the capture/held/control markers from it. */
function markersFromLog(text) {
	const held = parseMarkerFromLog(text, 'NULL3D_CREEK_HOLD');
	const capture = parseMarkerFromLog(text, 'NULL3D_CREEK_CAPTURE_PICTURE');
	const control = parseMarkerFromLog(text, 'NULL3D_CREEK_CONTROL');
	const controlOk = /NULL3D_CREEK_CONTROL_OK control=invalid-gpu-call/.test(text);
	return { held, capture, control, controlOk };
}

/** Ends the session and ignores an ending that the cloud already did. */
async function endSession(client, sessionId, log) {
	if (!sessionId) return;
	try {
		await client.deleteSession(sessionId);
	} catch (error) {
		if (!isGone(error)) log(`ending the session failed: ${redact(error.message)}`);
	}
}

/** The session record on the REST API, found by the driver session ID or by its build and name. */
async function resolveDetails(credentials, sessionId, names, device, { redact, log }) {
	const deadline = Date.now() + 90_000;
	let last;
	while (Date.now() < deadline) {
		try {
			const details = await fetchSession(credentials, sessionId, { redact });
			if (details?.hashed_id || details?.device_logs_url) return details;
		} catch (error) {
			last = error;
		}
		try {
			const details = await findSessionByBuild(credentials, {
				buildName: names.build,
				sessionName: names.session,
				device: device.device,
				redact,
			});
			if (details?.hashed_id) return details;
		} catch (error) {
			last = error;
		}
		await sleep(3_000);
	}
	log(`no session record after 90 s${last ? `: ${redact(last.message)}` : ''}`);
	return undefined;
}

/** Copies the captured picture from the device, trying the shared and private paths. */
async function pullPicture(client, sessionId, log) {
	const attempts = [];
	for (const path of PULL_PATHS) {
		try {
			const data = await client.pullFile(sessionId, path);
			const bytes = Buffer.from(String(data ?? ''), 'base64');
			if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG')
				throw new Error('the answer is not a PNG');
			return { path, bytes };
		} catch (error) {
			attempts.push(`${path}: ${redact(error.message).slice(0, 240)}`);
			log(`no picture from ${path}: ${redact(error.message).slice(0, 240)}`);
		}
	}
	fail(`could not copy ${CAPTURE_FILE} from the device:\n  ${attempts.join('\n  ')}`);
}

const parsed = parseOptions(process.argv.slice(2), {
	values: [
		'--app',
		'--apk',
		'--demo',
		'--device',
		'--out',
		'--run',
		'--log',
		'--reference',
		'--limits',
		'--emulator',
		'--pixel9',
		'--accepted-run',
		'--os-version',
		'--wait',
		'--build',
	],
	flags: ['--invalid-call', '--dry-run', '--help'],
});
const options = parsed.options;
if (options.help) {
	console.log(USAGE);
	process.exit(0);
}
if (parsed.rest.length > 0) fail(`unknown argument ${parsed.rest[0]}\n${USAGE}`);

const invalidCall = options.invalidCall === true;
const dryRun = options.dryRun === true;
const waitSeconds = Number(options.wait ?? 900);
if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) fail('--wait takes seconds');
const demo = options.demo ?? 'creek';
if (!/^[a-z0-9-]+$/i.test(demo)) fail(`--demo takes a demo name, not '${demo}'`);
const deviceName = options.device ?? 'Google Pixel 9';
const device = APP_PHONES.find((entry) => entry.device === deviceName || entry.key === deviceName);
if (!device) {
	fail(
		`--device takes one of ${APP_PHONES.map((entry) => `"${entry.device}"`).join(' or ')}, not '${deviceName}'`,
	);
}
const osVersion = options.osVersion ?? device.osVersion;
const isDefault = device.key === 'pixel9' && demo === 'creek';
const prefix = `${device.key}-native-${demo}`;
const buildName = options.build ?? (isDefault ? 'creek-pixel9-live' : `${demo}-${device.key}-live`);
const normalDefaults = isDefault
	? {
			out: 'pixel9-live-app-low.png',
			run: 'pixel9-live-app-run.json',
			log: 'pixel9-live-app-log.txt',
		}
	: { out: `${prefix}.png`, run: `${prefix}-run.json`, log: `${prefix}-log.txt` };
const invalidDefaults = isDefault
	? {
			out: 'pixel9-live-invalid-call.png',
			run: 'pixel9-live-invalid-call.json',
			log: 'pixel9-live-invalid-call-log.txt',
		}
	: {
			out: `${prefix}-invalid-call.png`,
			run: `${prefix}-invalid-call.json`,
			log: `${prefix}-invalid-call-log.txt`,
		};
const defaults = invalidCall ? invalidDefaults : normalDefaults;
const outPath = resolve(options.out ?? resolve(RESULTS, defaults.out));
const runPath = resolve(options.run ?? resolve(RESULTS, defaults.run));
const logPath = resolve(options.log ?? resolve(RESULTS, defaults.log));
const appSource = options.app ?? DEFAULT_APK;
const acceptedRunPath = resolve(options.acceptedRun ?? resolve(RESULTS, normalDefaults.run));

const build = engineBuild();
let apkRecord;
if (/^bs:\/\//.test(appSource)) {
	apkRecord = { appUrl: appSource, source: 'uploaded' };
	if (options.apk) {
		const appPath = resolve(options.apk);
		if (!existsSync(appPath) || !statSync(appPath).isFile()) fail(`no app file at ${appPath}`);
		const bytes = readFileSync(appPath);
		apkRecord = {
			...apkRecord,
			path: relative(repo, appPath),
			fileName: basename(appPath),
			sizeBytes: bytes.length,
			sha256: sha256(bytes),
		};
	}
} else {
	if (options.apk) fail('--apk names the local file only with a bs:// --app URL');
	const appPath = resolve(appSource);
	if (!existsSync(appPath) || !statSync(appPath).isFile()) fail(`no app file at ${appPath}`);
	const bytes = readFileSync(appPath);
	apkRecord = {
		path: relative(repo, appPath),
		fileName: basename(appPath),
		sizeBytes: bytes.length,
		sha256: sha256(bytes),
		appUrl: null,
	};
}
if (invalidCall && !existsSync(acceptedRunPath))
	fail(`--invalid-call needs the accepted picture run at ${acceptedRunPath}`);
const acceptedRun = invalidCall ? JSON.parse(readFileSync(acceptedRunPath, 'utf8')) : null;
if (invalidCall) {
	if (!acceptedRun?.native?.pngSha256 || !acceptedRun?.native?.rgbaSha256)
		fail(`the accepted run at ${acceptedRunPath} names no picture hashes`);
	if (apkRecord.sha256 && acceptedRun.apk?.sha256 && apkRecord.sha256 !== acceptedRun.apk.sha256)
		fail('the invalid-call APK is not the accepted picture APK');
	if (acceptedRun.coreSha256 && acceptedRun.coreSha256 !== build.coreSha256)
		fail('the accepted picture run used a different engine core');
}
const reference = !invalidCall && options.reference ? readReference(options.reference) : null;

/** Reads the written limits and the two pictures of the rule for a phone with no reference. */
function readRule() {
	if (invalidCall || options.reference) return null;
	for (const [name, value] of [
		['--limits', options.limits],
		['--emulator', options.emulator],
		['--pixel9', options.pixel9],
	]) {
		if (!value) fail(`without --reference, ${name} is required for the no-browser-reference rule`);
	}
	const limitsPath = resolve(options.limits);
	if (!existsSync(limitsPath)) fail(`no limits file at ${limitsPath}`);
	const limits = JSON.parse(readFileSync(limitsPath, 'utf8'));
	if (!limits.whole || !Array.isArray(limits.tiles) || limits.tiles.length !== 510)
		fail(`the limits file ${limitsPath} does not hold a whole limit and 510 tiles`);
	const picture = (path, name) => {
		const picturePath = resolve(path);
		if (!existsSync(picturePath)) fail(`no ${name} picture at ${picturePath}`);
		return { picture: relative(repo, picturePath), pngSha256: sha256File(picturePath) };
	};
	return {
		kind: 'no-browser-reference',
		limits: {
			file: relative(repo, limitsPath),
			sha256: sha256File(limitsPath),
			whole: limits.whole,
			tile: { size: 32, share: 0.01, mean: 1 },
			raisedTiles: limits.tiles.filter((tile) => tile.share > 0.01 || tile.mean > 1).length,
			threshold: 0.1,
			blankPictures: 'refused',
		},
		emulator: picture(options.emulator, 'emulator'),
		pixel9: picture(options.pixel9, 'Pixel 9'),
	};
}
const rule = readRule();

const credentials = readCredentials();
const redact = makeRedactor(credentials);
const log = (line) => console.log(redact(line));

const [plan, listed] = await Promise.all([
	fetchPlan(credentials, { redact }),
	fetchDevices(credentials, { redact }),
]);
const problems = appDeviceProblems([device], listed);
if (problems.length > 0)
	fail(`App Automate has no usable ${device.device}:\n  ${problems.join('\n  ')}`);
const freeSessions =
	Number(plan.parallel_sessions_max_allowed) - Number(plan.parallel_sessions_running);
if (!(freeSessions >= 1))
	fail(
		`all ${plan.parallel_sessions_max_allowed} parallel sessions of the ${plan.automate_plan} plan are in use`,
	);
log(
	`plan: ${plan.automate_plan}, ${plan.parallel_sessions_max_allowed} parallel sessions, ${plan.parallel_sessions_running} running`,
);
log(`demo: ${demo}`);
log(`device: ${device.device}, Android ${osVersion}`);
if (apkRecord.sha256)
	log(
		`app: ${apkRecord.fileName} (${formatBytes(apkRecord.sizeBytes)}, sha256 ${apkRecord.sha256})`,
	);
else log(`app: ${appSource}`);
log(`engine: commit ${build.commit}, core sha256 ${build.coreSha256}`);
if (reference) log(`reference: ${reference.picture} (sha256 ${reference.pngSha256})`);
if (rule) {
	log(
		`rule: no browser reference; limits ${rule.limits.file} (sha256 ${rule.limits.sha256}); emulator ${rule.emulator.picture}; Pixel 9 ${rule.pixel9.picture}`,
	);
}
if (invalidCall) log(`accepted picture: ${acceptedRun.native.picture}`);
log(
	`intent arguments: --ez capture true${invalidCall ? ' --ez invalid_call true' : ''} (capture file ${CAPTURE_FILE})`,
);
if (dryRun) {
	log('dry run: no app was uploaded and no session was started');
	process.exit(0);
}

let appUrl = apkRecord.appUrl;
if (!appUrl) {
	const bytes = readFileSync(resolve(appSource));
	const uploaded = await uploadApp(credentials, apkRecord.fileName, bytes, {
		customId: `${
			isDefault ? 'creek-pixel9-live' : `${demo}-${device.key}-live`
		}-${shortHash(apkRecord.sha256)}`,
		redact,
	});
	appUrl = uploaded.appUrl;
	apkRecord = {
		...apkRecord,
		appUrl: uploaded.appUrl,
		customId: uploaded.customId ?? null,
		uploadedAt: new Date().toISOString(),
	};
	log(`uploaded: ${uploaded.appUrl}`);
}

const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
const sessionName = `${demo} ${device.key} live ${invalidCall ? 'invalid call' : 'picture'} ${buildStamp()}`;
const names = { build: buildName, session: sessionName };
const intentArguments = `--ez capture true${invalidCall ? ' --ez invalid_call true' : ''}`;
const capabilities = {
	platformName: 'android',
	'appium:deviceName': device.device,
	'appium:platformVersion': osVersion,
	'appium:automationName': device.automationName,
	'appium:app': appUrl,
	'appium:autoLaunch': true,
	'appium:newCommandTimeout': 300,
	'appium:optionalIntentArguments': intentArguments,
	'bstack:options': {
		userName: credentials.user,
		accessKey: credentials.key,
		projectName: isDefault ? 'null3D Creek trial' : `null3D ${demo} trial`,
		buildName,
		sessionName,
		deviceLogs: true,
		networkLogs: false,
		video: false,
		debug: true,
		idleTimeout: 300,
	},
};

let sessionId;
let liveText = '';
let outcome = null;
let captureError;
try {
	sessionId = await client.newSession(capabilities);
	log(`session: ${sessionId}`);
	const deadline = Date.now() + waitSeconds * 1000;
	let lastLogError;
	while (Date.now() < deadline) {
		try {
			const raw = await client.getLog(sessionId, 'logcat');
			const chunk = typeof raw === 'string' ? raw : logText(raw);
			if (chunk) liveText += `${chunk}\n`;
			const failure = firstFailure(liveText);
			if (failure) fail(`the app reported a failure: ${failure}`);
			const markers = markersFromLog(liveText);
			const ready =
				markers.capture !== undefined &&
				(!invalidCall || (markers.control !== undefined && markers.controlOk));
			if (ready) break;
		} catch (error) {
			if (isGone(error) || /the app reported a failure/.test(error.message)) throw error;
			if (error.message !== lastLogError) {
				lastLogError = error.message;
				log(`the live log: ${redact(error.message)}`);
			}
		}
		await sleep(2_000);
	}
	const markers = markersFromLog(liveText);
	const ready =
		markers.capture !== undefined &&
		(!invalidCall || (markers.control !== undefined && markers.controlOk));
	if (!ready) {
		const failure = firstFailure(liveText);
		fail(
			failure
				? `the app reported a failure: ${failure}`
				: `the capture did not finish within ${waitSeconds} s`,
		);
	}
	const { held, capture, control, controlOk } = markers;
	if (!capture) fail('no NULL3D_CREEK_CAPTURE_PICTURE marker found');
	await sleep(1_000);
	const picture = await pullPicture(client, sessionId, log);
	writeFileSync(outPath, picture.bytes);
	const pngSha256 = sha256(picture.bytes);
	const parsedPicture = loadPng(outPath);
	const rgbaSha256 = sha256(opaqueRgba(parsedPicture));
	if (capture.width !== 960 || capture.height !== 540)
		fail(`the capture marker names ${capture.width} by ${capture.height}, not 960 by 540`);
	if (capture.sha256 !== rgbaSha256)
		fail(`the RGBA hash ${rgbaSha256} differs from the app's ${capture.sha256}`);
	if (capture.pngSha256 !== pngSha256)
		fail(`the PNG hash ${pngSha256} differs from the app's ${capture.pngSha256}`);
	const checkedHeld = checkHeld(held);
	if (!invalidCall) {
		const record = {
			generatedAt: new Date().toISOString(),
			build: buildName,
			demo,
			commit: build.commit,
			coreSha256: build.coreSha256,
			apk: apkRecord,
			device: {
				key: device.key,
				device: device.device,
				os: `Android ${osVersion}`,
			},
			sessionId,
			session: null,
			intentArguments,
			method:
				'PixelCopy SurfaceView latest queued 960x540 canvas buffer; opaque RGBA hashed and encoded as RGB PNG from one buffer',
			native: {
				picture: relative(repo, outPath),
				pngSha256,
				rgbaSha256,
				colors: capture.colors ?? null,
				holdFrame: checkedHeld.frame,
				holdTime: checkedHeld.time,
				tier: checkedHeld.tier,
				directDraws: checkedHeld.directDraws,
				canvas: checkedHeld.canvas,
				presentBefore: checkedHeld.presentBefore,
				present: checkedHeld.present,
				presentDelta: checkedHeld.presentDelta,
				mode: checkedHeld.mode,
				capabilities: checkedHeld.capabilities,
				method: capture.method ?? null,
				devicePath: capture.path ?? null,
				pullPath: picture.path,
				log: relative(repo, logPath),
			},
			reference,
			...(rule ? { rule } : {}),
			test: {
				preset: 'low',
				holdSeconds: 1,
				width: 960,
				height: 540,
				pixelRatio: 1,
				drawPath: 'indirect',
				governor: false,
				nativeAddress: 'https://appassets.androidplatform.net/sketch.js',
				limits: rule ? { ...rule.limits, kind: rule.kind } : LIMITS,
			},
		};
		outcome = { kind: 'picture', record };
	} else {
		if (!control) fail('no NULL3D_CREEK_CONTROL marker found for the invalid GPU call');
		const validationErrors = Number.isInteger(control.validationErrors)
			? control.validationErrors
			: 0;
		const detected = control.detected === true && validationErrors > 0;
		const acceptedPngSha256 = acceptedRun.native.pngSha256;
		const acceptedRgbaSha256 = acceptedRun.native.rgbaSha256;
		const pictureUnchanged = pngSha256 === acceptedPngSha256 && rgbaSha256 === acceptedRgbaSha256;
		const right =
			control.control === 'invalid-gpu-call' &&
			validationErrors > 0 &&
			detected &&
			control.errorName === 'GPUValidationError' &&
			controlOk &&
			pictureUnchanged;
		const record = {
			generatedAt: new Date().toISOString(),
			demo,
			commit: build.commit,
			coreSha256: build.coreSha256,
			apk: apkRecord,
			device: {
				key: device.key,
				device: device.device,
				os: `Android ${osVersion}`,
			},
			...(acceptedRun.rule ? { rule: acceptedRun.rule } : {}),
			sessionId,
			session: null,
			intentArguments,
			command: `node bench/native-h2/creek-frame/web/pixel9-live-app.mjs ${process.argv.slice(2).join(' ')}`,
			pullCommand: `Appium legacy pull_file ${PULL_PATHS[0]}`,
			picture: acceptedRun.native.picture,
			capturedPicture: relative(repo, outPath),
			pictureSha256AtRun: pngSha256,
			passedPictureSha256: acceptedPngSha256,
			pictureRgbaSha256AtRun: rgbaSha256,
			passedPictureRgbaSha256: acceptedRgbaSha256,
			pictureUnchanged,
			log: relative(repo, logPath),
			control,
			controlOk,
			validationErrors,
			detected,
			right,
			held: {
				hold: checkedHeld.hold,
				time: checkedHeld.time,
				frame: checkedHeld.frame,
				tier: checkedHeld.tier,
				directDraws: checkedHeld.directDraws,
				canvas: checkedHeld.canvas,
				presentDelta: checkedHeld.presentDelta,
			},
		};
		outcome = { kind: 'invalid', record };
	}
} catch (error) {
	captureError = error;
} finally {
	await endSession(client, sessionId, log);
}

let details;
if (sessionId) {
	details = await resolveDetails(credentials, sessionId, names, device, { redact, log });
	if (details?.browser_url && outcome) outcome.record.session = redact(details.browser_url);
	try {
		if (details) {
			const deviceLog = await fetchDeviceLog(credentials, details, { redact });
			if (deviceLog) liveText = `${liveText}\n${deviceLog}`;
		}
	} catch (error) {
		log(`the device log: ${redact(error.message)}`);
	}
}
if (liveText) writeText(logPath, redact(liveText));
if (details?.hashed_id && outcome) {
	await markSession(
		credentials,
		details.hashed_id,
		outcome.record.right !== false,
		outcome.kind === 'invalid' ? 'invalid GPU call control' : 'live picture captured',
		{ redact },
	).catch((error) => log(`the session mark: ${redact(error.message)}`));
}
if (captureError) throw captureError;
if (!outcome) fail('the run produced no outcome');
if (outcome.kind === 'picture') {
	writeJson(runPath, outcome.record);
	log(
		`wrote ${outcome.record.native.picture} (PNG sha256 ${outcome.record.native.pngSha256}, RGBA sha256 ${outcome.record.native.rgbaSha256}) and ${relative(repo, runPath)}`,
	);
} else {
	writeJson(runPath, outcome.record);
	log(
		`invalid GPU call: validationErrors=${outcome.record.validationErrors}, detected=${outcome.record.detected}, controlOk=${outcome.record.controlOk}, pictureUnchanged=${outcome.record.pictureUnchanged}, right=${outcome.record.right}; wrote ${relative(repo, runPath)}`,
	);
	if (!outcome.record.right) process.exitCode = 1;
}
