// Runs the section 8 native-against-Chrome steady frame-time pass on a BrowserStack phone.
// Each pair runs the native live app's steady probe and the Chrome phone steady page in turn on
// the same phone model; odd pairs run native first and even pairs web first. Every run gets a fresh
// app process or fresh page load and its own BrowserStack session (App Automate for the native app,
// Automate Mobile for Chrome), one session at a time. The conditions are pinned to Low preset,
// 960 x 540 canvas at pixel ratio 1, WebGPU, indirect draws, the whole adapter, governor off and
// render scale 1, camera pinned at the route's opening pose, and the single build on the main
// thread with no job workers. A run fails when any condition or the native/web comparison differs.
//
//   node bench/native-h2/creek-frame/web/phone-paired.mjs \
//     --device "Google Pixel 9" --base https://bs-local.com:7431 --local-id creek-paired \
//     --app platforms/android/live/build/outputs/apk/debug/live-debug.apk \
//     --baseline bench/native-h2/creek-frame/results/frame-time-web-web-pixel9.json \
//     --out bench/native-h2/creek-frame/results/frame-time-native-web-pixel9.json
//
// Options:
//   --device <name>        the phone; default "Google Pixel 9"
//   --os-version <v>       the phone's Android version; default 17.0
//   --app <file|bs://url>  the live APK, or an already uploaded app URL
//   --base <url>           the HTTPS dev server address the Chrome run opens through the tunnel
//   --local-id <id>        the BrowserStack Local tunnel identifier, when one names it
//   --out <file>           where the JSON record goes; default
//                          bench/native-h2/creek-frame/results/frame-time-native-web-<device>.json
//   --baseline <file>      the phone's web-against-web record; sets the number of pairs from its
//                          sample standard deviation by the section 8 escalation rule
//   --seconds <n>          each measurement window in seconds; default 60
//   --pairs <n>            the number of pairs; default 7
//   --stop-after <n>       stop after this many new pairs, so that --resume can go on later
//   --wait <seconds>       how long to wait for a page settle or app steady probe; default 900
//   --start-wait <seconds> how long the app may take to log its first line; default 120
//   --server-log <file>    the dev server's log; a reload or import error fails the run
//   --serve-dir <dir>      the dev server's root; default the folder this script runs from
//   --log-dir <dir>        where redacted native device logs go, when one is given
//   --commit <sha>         the frozen export's commit; needs --core-sha256
//   --core-sha256 <hex>    the frozen export's core hash; needs --commit
//   --resume               continue a record that has fewer complete pairs than --pairs
//   --dry-run              check plans, devices, APK, export and baseline, and start no session

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	fetchBrowsers,
	fetchDevices,
	fetchPlan,
	HUB_URL,
	uploadApp,
} from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { parseOptions } from '../../runner/lib/cli.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { logText, parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import { buildStamp, formatBytes, sha256, shortHash, sleep } from '../../runner/lib/util.mjs';
import { repo } from './page.mjs';
import {
	CAMERA_TOLERANCE,
	chromeVersion,
	createServerLog,
	frameFigure,
	HEIGHT,
	isPose,
	MAX_ATTEMPTS,
	makePhonePage,
	NATIVE_URL_OPTIONS,
	phoneUnit,
	poseDelta,
	QUERY,
	ratioStatistics,
	refuseSketchErrors,
	setAside,
	settleStopped,
	sourceBuild,
	WIDTH,
	writeRecord,
} from './phone-web.mjs';

const AUTOMATE_API = 'https://api.browserstack.com/automate';
const DEFAULT_APK = resolve(repo, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const APK_ASSETS = [
	['assets/boot.js', 'boot.js'],
	['assets/sketch.js', 'sketch.js'],
	['assets/worker.js', 'worker.js'],
	['assets/native/libnull3d_native.so', 'native/libnull3d_native.so'],
];
const FAILURE_MARKERS = [
	'NULL3D_CREEK_FAIL',
	'NULL3D_CREEK_BOOT_FAIL',
	'NULL3D_CREEK_STEADY_FAIL',
	'NULL3D_CREEK_SKETCH_ERROR',
	'FATAL EXCEPTION',
	'Fatal signal',
];
/** The log tags of the app, with the tag that Android gives an uncaught exception. */
const APP_TAGS = /\b(?:null3d|Null3DCreek|AndroidRuntime)\s*(?:\(\s*\d+\))?:/;
/** The largest difference between a window's measured length and the length asked for. */
const WINDOW_TOLERANCE = 0.02;
/** The largest share of the native frames that may be drawn and not handed to the display. */
const PRESENT_TOLERANCE = 0.02;
/** The model name that each phone reports about itself. */
const DEVICE_MODELS = {
	'Google Pixel 9': /^Pixel 9$/,
	'Samsung Galaxy S25': /^SM-S931/,
};
const USAGE = `usage: node bench/native-h2/creek-frame/web/phone-paired.mjs [options]

Options:
  --device <name>        the phone; default "Google Pixel 9"
  --os-version <v>       the phone's Android version; default 17.0
  --app <file|bs://url>  the live APK, or an already uploaded app URL
  --base <url>           the HTTPS dev server address
  --local-id <id>        the BrowserStack Local tunnel identifier
  --out <file>           where the JSON record goes
  --baseline <file>      the phone's web-against-web record
  --seconds <n>          each measurement window in seconds; default 60
  --pairs <n>            the number of pairs; default 7
  --stop-after <n>       stop after this many new pairs
  --wait <seconds>       how long to wait for a settle or steady probe; default 900
  --start-wait <seconds> how long the app may take to log its first line; default 120
  --server-log <file>    the dev server's log
  --serve-dir <dir>      the dev server's root
  --log-dir <dir>        where redacted native device logs go
  --commit <sha>         the frozen export's commit
  --core-sha256 <hex>    the frozen export's core hash
  --resume               continue a record with fewer complete pairs
  --dry-run              check everything and start no session
  --help                 print this text`;

const parsed = parseOptions(process.argv.slice(2), {
	values: [
		'--device',
		'--os-version',
		'--app',
		'--base',
		'--local-id',
		'--out',
		'--baseline',
		'--seconds',
		'--pairs',
		'--stop-after',
		'--wait',
		'--start-wait',
		'--server-log',
		'--serve-dir',
		'--log-dir',
		'--commit',
		'--core-sha256',
	],
	flags: ['--resume', '--dry-run', '--help'],
});
if (parsed.options.help) {
	console.log(USAGE);
	process.exit(0);
}
if (parsed.rest.length > 0) throw new Error(`unknown argument ${parsed.rest[0]}\n${USAGE}`);
const options = parsed.options;
const device = options.device ?? 'Google Pixel 9';
const osVersion = options.osVersion ?? '17.0';
const base = options.base?.replace(/\/+$/, '');
const localIdentifier = options.localId;
const seconds = Number(options.seconds ?? '60');
const pairs = Number(options.pairs ?? '7');
const stopAfter = options.stopAfter === undefined ? null : Number(options.stopAfter);
const waitSeconds = Number(options.wait ?? '900');
const startWaitSeconds = Number(options.startWait ?? '120');
const serverLogPath = options.serverLog ? resolve(options.serverLog) : null;
const serveDir = resolve(options.serveDir ?? repo);
const logDir = options.logDir ? resolve(options.logDir) : null;
const appSource = options.app ?? DEFAULT_APK;
const commitOption = options.commit;
const coreOption = options.coreSha256;
const resume = parsed.options.resume === true;
const dryRun = parsed.options.dryRun === true;
const deviceTag =
	device === 'Google Pixel 9' ? 'pixel9' : device.toLowerCase().replace(/[^a-z0-9]+/g, '');
const out = resolve(
	options.out ??
		resolve(repo, `bench/native-h2/creek-frame/results/frame-time-native-web-${deviceTag}.json`),
);
const baselinePath = options.baseline ? resolve(options.baseline) : null;

if (!(seconds > 0) || !Number.isFinite(seconds))
	throw new Error('--seconds takes a positive number');
if (!Number.isInteger(pairs) || pairs <= 0)
	throw new Error('--pairs takes a positive whole number');
if (!(waitSeconds > 0) || !Number.isFinite(waitSeconds))
	throw new Error('--wait takes a positive number of seconds');
if (!(startWaitSeconds > 0) || !Number.isFinite(startWaitSeconds))
	throw new Error('--start-wait takes a positive number of seconds');
if (stopAfter !== null && (!Number.isInteger(stopAfter) || stopAfter <= 0))
	throw new Error('--stop-after takes a positive whole number');
if (!dryRun && !base)
	throw new Error(
		'--base names the HTTPS address of the dev server, such as https://bs-local.com:7431',
	);
if (serverLogPath && !existsSync(serverLogPath))
	throw new Error(`--server-log names no file at ${serverLogPath}`);
if (baselinePath && !existsSync(baselinePath))
	throw new Error(`--baseline names no file at ${baselinePath}`);

const build = sourceBuild({ serveDir, commitOption, coreOption });
const hashFile = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const harnessPath = fileURLToPath(import.meta.url);
const harnessSha256 = hashFile(harnessPath);
const sharedHelperPath = fileURLToPath(new URL('./phone-web.mjs', import.meta.url));
const sharedHelperSha256 = hashFile(sharedHelperPath);
const harness = {
	path: relative(repo, harnessPath),
	sha256: harnessSha256,
	helper: { path: relative(repo, sharedHelperPath), sha256: sharedHelperSha256 },
};

/** Hashes one entry of an APK archive. */
function apkEntrySha(apkPath, entry) {
	let bytes;
	try {
		bytes = execFileSync('unzip', ['-p', apkPath, entry], { maxBuffer: 64 << 20 });
	} catch (error) {
		throw new Error(`the APK has no readable ${entry}: ${error.message}`);
	}
	return sha256(bytes);
}

const apk = {
	path: null,
	fileName: null,
	sizeBytes: null,
	sha256: null,
	appUrl: null,
	assets: {},
};
if (/^bs:\/\//.test(appSource)) {
	apk.appUrl = appSource;
	apk.source = 'uploaded';
} else {
	const appPath = resolve(appSource);
	if (!existsSync(appPath) || !statSync(appPath).isFile())
		throw new Error(`no app file at ${appPath}`);
	const bytes = readFileSync(appPath);
	apk.path = relative(repo, appPath);
	apk.fileName = basename(appPath);
	apk.sizeBytes = bytes.length;
	apk.sha256 = sha256(bytes);
	apk.source = 'file';
	const assetsDir = resolve(serveDir, 'platforms/android/live/src/main/assets');
	for (const [entry, relativePath] of APK_ASSETS) {
		const expectedPath = resolve(assetsDir, relativePath);
		if (!existsSync(expectedPath))
			throw new Error(
				`the served export has no ${relative(repo, expectedPath)}; copy the staged live assets into the frozen export`,
			);
		const entrySha = apkEntrySha(appPath, entry);
		const expectedSha = sha256(readFileSync(expectedPath));
		if (entrySha !== expectedSha)
			throw new Error(
				`the APK's ${entry} (${entrySha}) does not match the frozen export's ${relative(repo, expectedPath)} (${expectedSha})`,
			);
		apk.assets[entry] = {
			sha256: entrySha,
			exportPath: relative(repo, expectedPath),
			matches: true,
		};
	}
	if (commitOption) {
		try {
			const committed = execFileSync(
				'git',
				['show', `${commitOption}:platforms/android/live/src/main/assets/boot.js`],
				{ cwd: repo, encoding: 'utf8' },
			);
			const committedSha = sha256(Buffer.from(committed, 'utf8'));
			if (committedSha !== apk.assets['assets/boot.js']?.sha256)
				throw new Error(
					`the APK's boot.js (${apk.assets['assets/boot.js']?.sha256}) differs from commit ${commitOption}'s (${committedSha})`,
				);
			apk.assets['assets/boot.js'].matchesCommit = true;
		} catch (error) {
			if (/differs from commit/.test(error.message)) throw error;
			throw new Error(
				`cannot check the APK boot.js against commit ${commitOption}: ${error.message}`,
			);
		}
	}
}

/** The pairs that a baseline holds. */
const BASELINE_PAIRS = 7;
/** The fewest pairs for each phone model, so a calm baseline cannot make the test weak. */
const LEAST_PAIRS = { 'Google Pixel 9': 59, 'Samsung Galaxy S25': 88 };
/** How many times the fewest pairs a baseline may ask for before the phone is left undecided. */
const MOST_TIMES_LEAST = 2;

/** Reads the phone's web-against-web baseline and the pair count its noise requires. */
function readBaseline(path) {
	const bytes = readFileSync(path);
	const record = JSON.parse(bytes.toString('utf8'));
	if (record.device !== device)
		throw new Error(`the baseline is for ${record.device}, not ${device}`);
	if (record.status !== 'complete')
		throw new Error(`the baseline at ${path} is ${String(record.status)}, not complete`);
	if (record.coreSha256 !== build.coreSha256)
		throw new Error(
			`the baseline core ${String(record.coreSha256)} is not this run's core ${build.coreSha256}`,
		);
	if (record.conditions?.query !== QUERY)
		throw new Error('the baseline query is not the pinned steady query');
	if (record.conditions?.seconds !== seconds)
		throw new Error(`the baseline ran ${record.conditions?.seconds} s windows, not ${seconds} s`);
	if (record.pairs?.length !== BASELINE_PAIRS)
		throw new Error(
			`the baseline holds ${record.pairs?.length ?? 0} complete pairs, not ${BASELINE_PAIRS}`,
		);
	const sampleSd = Number(record.sampleStandardDeviation);
	if (!Number.isFinite(sampleSd) || sampleSd < 0)
		throw new Error('the baseline holds no sample standard deviation');
	const formulaPairs = sampleSd <= 0.05 ? 7 : Math.max(7, Math.ceil(21 * (sampleSd / 0.1) ** 2));
	const leastPairs = LEAST_PAIRS[device] ?? BASELINE_PAIRS;
	const mostPairs = device in LEAST_PAIRS ? leastPairs * MOST_TIMES_LEAST : null;
	if (mostPairs !== null && formulaPairs > mostPairs)
		throw new Error(
			`not decided: the baseline's noise asks for ${formulaPairs} pairs on ${device}, more than ${mostPairs}, so no native pair runs`,
		);
	const requiredPairs = Math.max(leastPairs, formulaPairs);
	return {
		path: relative(repo, path),
		sha256: sha256(bytes),
		commit: record.commit,
		runCommit: build.commit,
		coreSha256: record.coreSha256,
		device: record.device,
		pairs: record.pairs.length,
		seconds: record.conditions.seconds,
		medianRatio: record.medianRatio ?? null,
		sampleStandardDeviation: sampleSd,
		sampleStandardDeviationPercentOfMean: record.sampleStandardDeviationPercentOfMean ?? null,
		formulaPairs,
		leastPairs,
		mostPairs,
		requiredPairs,
		rule: 'sample SD <= 5% needs 7 pairs; above it needs max(7, ceil(21 * (SD / 0.10)^2)) pairs; never fewer than the least count of the phone model; more than twice that count leaves the phone undecided',
	};
}

const baseline = baselinePath ? readBaseline(baselinePath) : null;
if (baseline && pairs !== baseline.requiredPairs)
	throw new Error(
		`the phone baseline's sample SD ${baseline.sampleStandardDeviation.toFixed(4)} sets ${baseline.requiredPairs} pairs, not ${pairs}`,
	);

const credentials = readCredentials();
const redact = makeRedactor(credentials);
const log = (line) => console.log(redact(line));
const serverLogState = createServerLog(serverLogPath);

/** An error response for an Automate REST call, with its text redacted. */
async function automatePlan() {
	let response;
	let text;
	try {
		response = await fetch(`${AUTOMATE_API}/plan.json`, {
			headers: authHeaders(credentials),
			signal: AbortSignal.timeout(60_000),
		});
		text = await response.text();
	} catch (error) {
		throw new Error(redact(`BrowserStack's API did not answer /plan.json: ${error.message}`));
	}
	if (response.status === 401)
		throw new Error('BrowserStack refused the credentials for /plan.json');
	if (!response.ok)
		throw new Error(
			redact(
				`BrowserStack's API answered /plan.json with ${response.status}: ${text.slice(0, 300)}`,
			),
		);
	return JSON.parse(text);
}

const [appPlan, appDevices, browsers, webPlan] = await Promise.all([
	fetchPlan(credentials, { redact }),
	fetchDevices(credentials, { redact }),
	fetchBrowsers(credentials, { redact }),
	automatePlan(),
]);
const appDevicesList = Array.isArray(appDevices) ? appDevices : (appDevices?.devices ?? []);
const appListed = appDevicesList.some(
	(entry) =>
		String(entry?.os).toLowerCase() === 'android' &&
		entry?.device === device &&
		String(entry?.os_version) === osVersion &&
		(entry?.realMobile === true || entry?.real_mobile === true),
);
const webListed = (browsers ?? []).some(
	(entry) =>
		String(entry?.os).toLowerCase() === 'android' &&
		entry?.device === device &&
		String(entry?.os_version) === osVersion &&
		entry?.real_mobile === true,
);
const appRunning = Number(appPlan.parallel_sessions_running);
const appAllowed = Number(appPlan.parallel_sessions_max_allowed);
const appFree =
	Number.isFinite(appRunning) && Number.isFinite(appAllowed) && appRunning < appAllowed;
const webRunning = Number(webPlan.parallel_sessions_running);
const webAllowed = Number(webPlan.parallel_sessions_max_allowed);
const webFree =
	Number.isFinite(webRunning) && Number.isFinite(webAllowed) && webRunning < webAllowed;

log(`device: ${device}, Android ${osVersion}; out: ${relative(repo, out)}`);
log(
	`app plan: ${appPlan.automate_plan}, ${appRunning} of ${appAllowed} parallel sessions in use (${appFree ? 'a session is free' : 'no session is free'})`,
);
log(
	`web plan: ${webPlan.automate_plan}, ${webRunning} of ${webAllowed} parallel sessions in use (${webFree ? 'a session is free' : 'no session is free'})`,
);
log(`App Automate device: ${appListed ? 'listed' : 'NOT listed'}`);
log(`Automate Mobile browser: ${webListed ? 'listed' : 'NOT listed'}`);
log(`engine: commit ${build.commit}, core sha256 ${build.coreSha256}, source ${build.source}`);
if (apk.sha256)
	log(
		`app: ${apk.fileName} (${formatBytes(apk.sizeBytes)}, sha256 ${apk.sha256}); native lib ${apk.assets['assets/native/libnull3d_native.so']?.sha256 ?? 'unknown'}`,
	);
else log(`app: ${apk.appUrl}`);
if (baseline)
	log(
		`baseline: ${baseline.path} (sha256 ${baseline.sha256}), sample SD ${baseline.sampleStandardDeviation.toFixed(4)}, needs ${baseline.requiredPairs} pairs; baseline commit ${baseline.commit}, this run's commit ${build.commit}`,
	);
if (!appListed) throw new Error(`App Automate lists no real ${device} on Android ${osVersion}`);
if (!webListed) throw new Error(`Automate lists no real ${device} on Android ${osVersion}`);
if (!/automate/i.test(String(appPlan.automate_plan ?? '')))
	throw new Error(`the app plan '${appPlan.automate_plan}' does not name App Automate`);
if (!/automate/i.test(String(webPlan.automate_plan ?? '')))
	throw new Error(`the browser plan '${webPlan.automate_plan}' does not name Automate`);
if (!appFree) throw new Error('no BrowserStack App Automate parallel session is free');
if (!webFree) throw new Error('no BrowserStack Automate Mobile parallel session is free');
if (dryRun) {
	log('dry run: no app was uploaded and no session was started');
	process.exit(0);
}

const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });

/** Reads the phone's page through a script, with the account's secrets removed from errors. */
async function execute(session, script, args = []) {
	try {
		return await client.execute(session, script, args);
	} catch (error) {
		throw new Error(redact(error.message));
	}
}

const phonePage = makePhonePage({ client, execute, log });

const nativeCaps = (sessionName) => ({
	platformName: 'android',
	'appium:deviceName': device,
	'appium:platformVersion': osVersion,
	'appium:automationName': 'UiAutomator2',
	'appium:app': apk.appUrl,
	'appium:autoLaunch': true,
	'appium:newCommandTimeout': 300,
	'appium:optionalIntentArguments': `--ez steady_probe true --ei steady_seconds ${seconds} --es preset low`,
	'bstack:options': {
		userName: credentials.user,
		accessKey: credentials.key,
		projectName: 'null3D creek trial',
		buildName: `creek-${deviceTag}-paired-native`,
		sessionName,
		deviceLogs: true,
		networkLogs: false,
		video: false,
		debug: true,
		idleTimeout: 300,
	},
});

const webCaps = (sessionName) => ({
	browserName: 'chrome',
	acceptInsecureCerts: true,
	'bstack:options': {
		userName: credentials.user,
		accessKey: credentials.key,
		deviceName: device,
		osVersion,
		realMobile: 'true',
		acceptInsecureCerts: 'true',
		local: 'true',
		...(localIdentifier && { localIdentifier }),
		projectName: 'null3D creek trial',
		buildName: `creek-${deviceTag}-paired-web`,
		sessionName,
		idleTimeout: 300,
		video: 'false',
		consoleLogs: 'info',
	},
});

const isGone = (error) =>
	error?.name === 'AppiumError' &&
	(['invalid session id', 'no such session', 'session not found', 'unknown session'].includes(
		error.code,
	) ||
		/session.*(ended|not found|not exist)/i.test(error.message));

async function endSession(sessionId) {
	if (!sessionId) return;
	try {
		await client.deleteSession(sessionId);
	} catch (error) {
		if (!isGone(error)) log(`ending the session failed: ${redact(error.message)}`);
	}
}

/**
 * The lines that the app itself logged. The app splits a long result over several lines, and a line
 * of another process between two pieces would break the result apart.
 */
function appLines(text) {
	return String(text)
		.split('\n')
		.filter((line) => APP_TAGS.test(line))
		.join('\n');
}

/** The problem of a window whose measured length is not the length asked for, if it has one. */
function windowProblem(kind, measuredSeconds) {
	if (Math.abs(measuredSeconds - seconds) <= seconds * WINDOW_TOLERANCE) return [];
	return [`the ${kind} window ran ${String(measuredSeconds)} s, not ${seconds} s`];
}

/** The problems of a phone whose own model or Android version is not the one asked for. */
function phoneProblems(kind, phone) {
	const problems = [];
	const expected = DEVICE_MODELS[device];
	if (expected && !expected.test(String(phone?.model)))
		problems.push(`the ${kind} phone says it is ${String(phone?.model)}, not a ${device}`);
	if (Number.parseInt(phone?.androidVersion, 10) !== Number.parseInt(osVersion, 10))
		problems.push(
			`the ${kind} phone runs Android ${String(phone?.androidVersion)}, not ${osVersion}`,
		);
	return problems;
}

/** The model and Android version in the native app's user agent, which the app reads from the phone. */
function nativePhone(userAgent) {
	const found = /\(Linux; Android ([^;]+); ([^)]+)\)/.exec(String(userAgent ?? ''));
	return found ? { androidVersion: found[1], model: found[2].trim() } : null;
}

/** The model and Android version that Chrome reports; its user agent string hides both. */
async function webPhone(session) {
	return JSON.parse(
		await execute(
			session,
			`return navigator.userAgentData
				? navigator.userAgentData
						.getHighEntropyValues(['model', 'platformVersion', 'uaFullVersion'])
						.then((values) => JSON.stringify({
							androidVersion: values.platformVersion,
							model: values.model,
							chromeFullVersion: values.uaFullVersion,
						}))
				: 'null';`,
		),
	);
}

function firstFailure(text) {
	const line = String(text)
		.split('\n')
		.find((each) => FAILURE_MARKERS.some((marker) => each.includes(marker)));
	return line?.trim();
}

/** The problems of one native steady probe result against the pinned conditions. */
function nativeConditionProblems({ steady, memory, profile, probeOk }) {
	const problems = [];
	if (!probeOk) problems.push('the app logged no NULL3D_CREEK_STEADY_PROBE_OK');
	if (!steady) {
		problems.push('the app logged no NULL3D_CREEK_STEADY result');
		return problems;
	}
	const measuredSeconds = Number(steady.secondsExact ?? steady.seconds);
	const frames = Number(steady.frames);
	if (!(measuredSeconds > 0) || !(frames > 0))
		problems.push(
			`the native window drew ${steady.frames} frames in ${String(steady.seconds)} seconds`,
		);
	const view = steady.view ?? {};
	const sizePairs = [
		['canvas width', view.canvasWidth, WIDTH],
		['canvas height', view.canvasHeight, HEIGHT],
		['CSS width', view.cssWidth, WIDTH],
		['CSS height', view.cssHeight, HEIGHT],
		['display width', view.rectWidth, WIDTH],
		['display height', view.rectHeight, HEIGHT],
		['pixel ratio', view.pixelRatio, 1],
	];
	for (const [name, actual, expected] of sizePairs) {
		if (actual !== expected)
			problems.push(`the native ${name} is ${String(actual)}, not ${expected}`);
	}
	if (view.hidden !== false) problems.push(`the native page reports hidden=${String(view.hidden)}`);
	if (view.hostVisible !== true)
		problems.push(`the native host view is not visible: hostVisible=${String(view.hostVisible)}`);
	const caps = steady.capabilities ?? {};
	if (caps.tier !== 'webgpu')
		problems.push(`the native app draws on ${String(caps.tier)}, not the WebGPU tier`);
	if (caps.directDraws !== false)
		problems.push(
			`the native app did not use the indirect draw path: directDraws=${String(caps.directDraws)}`,
		);
	if (caps.threaded !== false)
		problems.push(`the native app is not the single build: threaded=${String(caps.threaded)}`);
	const mode = steady.mode ?? {};
	if (mode.preset !== 'low') problems.push(`the native preset is ${String(mode.preset)}, not low`);
	if (mode.build !== 'single')
		problems.push(`the native build is ${String(mode.build)}, not single`);
	if (mode.sketchThread !== 'main' || mode.renderThread !== 'main')
		problems.push(
			`the native threads are ${String(mode.sketchThread)} and ${String(mode.renderThread)}, not main and main`,
		);
	if (mode.jobWorkers !== 0)
		problems.push(`the native job workers are ${String(mode.jobWorkers)}, not 0`);
	if (mode.hold !== null) problems.push(`the native engine is in hold mode (${String(mode.hold)})`);
	const urlParams = new URLSearchParams(String(steady.urlOptions ?? ''));
	if (urlParams.get('render-scale') !== '1' || !urlParams.has('still-route'))
		problems.push(
			`the native start options are '${String(steady.urlOptions)}', not render-scale=1 and still-route`,
		);
	const camera = steady.camera;
	if (
		!isPose(camera?.before) ||
		!isPose(camera?.after) ||
		typeof camera?.delta !== 'number' ||
		!(camera.delta <= CAMERA_TOLERANCE)
	)
		problems.push(`the native camera pose was not pinned: ${JSON.stringify(camera ?? null)}`);
	if (!(frameFigure(steady.drawCalls) > 0) || !(frameFigure(steady.triangles) > 0))
		problems.push(
			`the native window reported drawCalls ${JSON.stringify(steady.drawCalls)} and triangles ${JSON.stringify(steady.triangles)}`,
		);
	const visibility = steady.visibility;
	if (
		!visibility ||
		visibility.hiddenAtStart !== false ||
		visibility.changes !== 0 ||
		visibility.hiddenAtEnd !== false
	)
		problems.push(
			`the native page visibility was not steady: ${JSON.stringify(visibility ?? null)}`,
		);
	problems.push(...phoneProblems('native', nativePhone(steady.userAgent)));
	const presents = Number(profile?.native?.presentCalls);
	if (!(presents >= frames * (1 - PRESENT_TOLERANCE)))
		problems.push(
			`the native app drew ${frames} frames and handed ${String(profile?.native?.presentCalls)} to the display`,
		);
	if (!memory) problems.push('the app logged no NULL3D_CREEK_PROBE_MEMORY result');
	else if (Number(memory.steadySeconds) !== seconds)
		problems.push(`the memory probe ran ${String(memory.steadySeconds)} s, not ${seconds} s`);
	return problems;
}

function saveNativeLog({ pair, run, attempt }, text) {
	if (!logDir) return null;
	const file = resolve(
		logDir,
		`native-pair${pair}-run${run}-attempt${attempt}-${buildStamp()}.log`,
	);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, redact(text));
	return relative(repo, file);
}

/** Opens one App Automate session, waits for the steady probe marker and reads its result. */
async function runNativeAttempt({ pair, run, slot, attempt }) {
	const sessionName = `creek ${deviceTag} paired native p${pair} r${run} a${attempt} ${buildStamp()}`;
	const sessionId = await client.newSession(nativeCaps(sessionName));
	record.sessions.push(sessionId);
	const detail = {
		id: sessionId,
		kind: 'native',
		product: 'app-automate',
		pair,
		run,
		slot,
		attempt,
		startedAt: new Date().toISOString(),
		commit: build.commit,
		coreSha256: build.coreSha256,
		apkSha256: apk.sha256 ?? null,
		harnessSha256,
		acceptedRuns: 0,
	};
	record.sessionDetails.push(detail);
	persist();
	log(`session native (pair ${pair} run ${run}): ${sessionId}`);
	let deviceText = '';
	try {
		let liveText = '';
		let lastLogError;
		let marks = { steady: undefined, memory: undefined, profile: undefined, probeOk: false };
		const deadline = Date.now() + waitSeconds * 1000;
		const startDeadline = Date.now() + startWaitSeconds * 1000;
		for (;;) {
			try {
				const raw = await client.getLog(sessionId, 'logcat');
				const chunk = typeof raw === 'string' ? raw : logText(raw);
				if (chunk) deviceText += `${chunk}\n`;
				const lines = appLines(chunk);
				if (lines) liveText += `${lines}\n`;
				lastLogError = undefined;
			} catch (error) {
				if (isGone(error)) throw error;
				const message = redact(error.message);
				if (message !== lastLogError) {
					lastLogError = message;
					log(`native log read retry: ${message}`);
				}
			}
			const failure = firstFailure(deviceText);
			if (failure) throw new Error(`the app reported a failure: ${failure}`);
			const steady = parseMarkerFromLog(liveText, 'NULL3D_CREEK_STEADY');
			const memory = parseMarkerFromLog(liveText, 'NULL3D_CREEK_PROBE_MEMORY');
			const probeOk = /NULL3D_CREEK_STEADY_PROBE_OK/.test(liveText);
			const profile = parseMarkerFromLog(liveText, 'NULL3D_CREEK_REPLAY_PROFILE');
			marks = { steady, memory, profile, probeOk };
			if (probeOk) break;
			if (liveText === '' && Date.now() >= startDeadline)
				throw new Error(`the app logged nothing within ${startWaitSeconds} s of its start`);
			if (Date.now() >= deadline)
				throw new Error(`the native steady probe did not finish within ${waitSeconds} s`);
			await sleep(2000);
		}
		if (marks.steady) refuseSketchErrors(run, marks.steady);
		const problems = nativeConditionProblems(marks);
		if (problems.length > 0) {
			const error = new Error(`run ${run} is not comparable: ${problems.join('; ')}`);
			error.fatal = true;
			error.diagnostics = {
				probeOk: marks.probeOk,
				steady: marks.steady ?? null,
				memory: marks.memory ?? null,
				replayProfile: marks.profile ?? null,
			};
			throw error;
		}
		const logPath = saveNativeLog({ pair, run, attempt }, deviceText);
		const steady = marks.steady;
		const measuredSeconds = Number(steady.secondsExact ?? steady.seconds);
		const frames = Number(steady.frames);
		const frameTimeMs = (measuredSeconds * 1000) / frames;
		detail.acceptedRuns = 1;
		detail.endedAt = new Date().toISOString();
		log(
			`run ${run} native: ${frames} frames in ${measuredSeconds.toFixed(3)} s, frame time ${frameTimeMs.toFixed(3)} ms, presented ${Number(steady.presentedFps).toFixed(2)} fps, ${marks.profile.native.presentCalls} handed to the display, camera ${JSON.stringify(steady.camera.before)}`,
		);
		return {
			run,
			slot,
			sessionId,
			attempt,
			commit: build.commit,
			coreSha256: build.coreSha256,
			apkSha256: apk.sha256 ?? null,
			harnessSha256,
			seconds: measuredSeconds,
			secondsLogged: steady.seconds,
			frames,
			frameTimeMs,
			frameTimeLoggedMs: steady.frameTimeMs ?? null,
			displayPresents: marks.profile.native.presentCalls,
			phone: nativePhone(steady.userAgent),
			presentedFrames: steady.presentedFrames ?? null,
			presentedFps: steady.presentedFps ?? null,
			updatedFps: steady.updatedFps ?? null,
			cpuMs: steady.cpuMs ?? null,
			intervalMs: steady.intervalMs ?? null,
			gpuMs: steady.gpuMs ?? null,
			gpuLatencyMs: steady.gpuLatencyMs ?? null,
			refreshHz: steady.refreshHz ?? null,
			slowMs: steady.slowMs ?? 50,
			slowFrames: steady.slowFrames ?? null,
			updateErrors: steady.updateErrors,
			drawCalls: steady.drawCalls ?? null,
			triangles: steady.triangles ?? null,
			uploadBytes: steady.uploadBytes ?? null,
			perSecond: steady.perSecond ?? null,
			phases: steady.phases ?? null,
			mainThread: steady.mainThread ?? null,
			view: steady.view ?? null,
			visibility: steady.visibility ?? null,
			camera: steady.camera ?? null,
			mode: steady.mode ?? null,
			capabilities: steady.capabilities ?? null,
			urlOptions: steady.urlOptions ?? null,
			userAgent: steady.userAgent ?? null,
			probeOk: marks.probeOk,
			probe: steady,
			memory: marks.memory,
			replayProfile: marks.profile,
			log: logPath,
		};
	} catch (error) {
		error.sessionId ??= sessionId;
		detail.error = redact(error.message);
		detail.log = saveNativeLog({ pair, run, attempt }, deviceText);
		throw error;
	} finally {
		detail.unit = await phoneUnit(client, sessionId);
		await endSession(sessionId);
	}
}

/** Opens one Automate Mobile session and runs the Chrome phone steady page. */
async function runWebAttempt({ pair, run, slot, attempt }) {
	const sessionName = `creek ${deviceTag} paired web p${pair} r${run} a${attempt} ${buildStamp()}`;
	const sessionId = await client.newSession(webCaps(sessionName));
	record.sessions.push(sessionId);
	const detail = {
		id: sessionId,
		kind: 'web',
		product: 'automate-mobile',
		pair,
		run,
		slot,
		attempt,
		startedAt: new Date().toISOString(),
		commit: build.commit,
		coreSha256: build.coreSha256,
		harnessSha256,
		acceptedRuns: 0,
	};
	record.sessionDetails.push(detail);
	persist();
	log(`session web (pair ${pair} run ${run}): ${sessionId}`);
	try {
		const { facts, problems } = await phonePage.openPage(sessionId, {
			run,
			base,
			waitSeconds,
		});
		const phone = await webPhone(sessionId);
		problems.push(...phoneProblems('web', phone));
		if (!record.browser) {
			record.browser = facts.userAgent;
			record.chromeVersion = chromeVersion(facts.userAgent);
			record.adapter = facts.adapter;
		}
		if (problems.length > 0) {
			const error = new Error(`run ${run} is not comparable: ${problems.join('; ')}`);
			error.fatal = true;
			error.diagnostics = { facts, phone };
			throw error;
		}
		log(`run ${run} web${attempt > 1 ? ` (attempt ${attempt})` : ''}: measuring ${seconds} s`);
		const measured = await phonePage.measureOnce(sessionId, { run, seconds });
		const result = measured.result;
		const attemptLog = serverLogState?.read() ?? null;
		if (attemptLog && (attemptLog.events.length > 0 || attemptLog.truncated)) {
			const error = new Error(
				`run ${run}: the dev server log had ${attemptLog.events.length} reload or error event(s) during the run: ${attemptLog.events[0] ?? 'the log was truncated'}`,
			);
			error.fatal = true;
			error.diagnostics = { serverLog: attemptLog, visibility: measured.visibility };
			throw error;
		}
		const frameTimeMs = (result.seconds * 1000) / result.frames;
		detail.acceptedRuns = 1;
		detail.endedAt = new Date().toISOString();
		log(
			`run ${run} web: ${result.frames} frames in ${result.seconds.toFixed(3)} s, frame time ${frameTimeMs.toFixed(3)} ms, presented ${Number(result.presentedFps).toFixed(2)} fps, camera ${JSON.stringify(result.camera?.before)}`,
		);
		return {
			run,
			slot,
			sessionId,
			attempt,
			commit: build.commit,
			coreSha256: build.coreSha256,
			harnessSha256,
			...result,
			frameTimeMs,
			phone,
			facts,
			visibility: measured.visibility,
			serverLog: attemptLog,
			...(attempt > 1 && { retried: true }),
		};
	} catch (error) {
		error.sessionId ??= sessionId;
		detail.error = redact(error.message);
		throw error;
	} finally {
		detail.unit = await phoneUnit(client, sessionId);
		await endSession(sessionId);
	}
}

/** Checks that the native and Chrome runs drew the same pinned scene and conditions. */
function compareRuns(nativeRun, webRun) {
	const problems = [
		...windowProblem('native', nativeRun.seconds),
		...windowProblem('web', webRun.seconds),
	];
	const view = nativeRun.view ?? {};
	const canvas = webRun.facts?.canvas ?? {};
	const sizePairs = [
		['canvas width', view.canvasWidth, canvas.width],
		['canvas height', view.canvasHeight, canvas.height],
		['CSS width', view.cssWidth, canvas.cssWidth],
		['CSS height', view.cssHeight, canvas.cssHeight],
		['display width', view.rectWidth, canvas.rectWidth],
		['display height', view.rectHeight, canvas.rectHeight],
		['pixel ratio', view.pixelRatio, webRun.facts?.devicePixelRatio],
	];
	for (const [name, native, web] of sizePairs) {
		if (
			typeof native !== 'number' ||
			!Number.isFinite(native) ||
			typeof web !== 'number' ||
			!Number.isFinite(web)
		)
			problems.push(`${name}: native ${String(native)} web ${String(web)}`);
		else if (native !== web) problems.push(`${name}: native ${native} web ${web}`);
	}
	const nativeMode = nativeRun.mode ?? {};
	const webMode = webRun.facts?.mode ?? {};
	for (const key of ['build', 'sketchThread', 'renderThread', 'jobWorkers', 'hold', 'preset'])
		if (nativeMode[key] !== webMode[key])
			problems.push(`mode ${key}: native ${String(nativeMode[key])} web ${String(webMode[key])}`);
	const nativeCaps = nativeRun.capabilities ?? {};
	const webCaps = webRun.facts?.capabilities ?? {};
	for (const key of ['tier', 'threaded', 'directDraws'])
		if (nativeCaps[key] !== webCaps[key])
			problems.push(
				`capabilities ${key}: native ${String(nativeCaps[key])} web ${String(webCaps[key])}`,
			);
	const nativeDraws = frameFigure(nativeRun.drawCalls);
	const webDraws = frameFigure(webRun.drawCalls);
	if (!(nativeDraws > 0) || !(webDraws > 0))
		problems.push(
			`mean draw calls missing: native ${JSON.stringify(nativeRun.drawCalls)} web ${JSON.stringify(webRun.drawCalls)}`,
		);
	else if (Math.abs(nativeDraws - webDraws) / webDraws > 0.05)
		problems.push(
			`mean draw calls differ: native ${nativeDraws.toFixed(2)} web ${webDraws.toFixed(2)}`,
		);
	const nativePose = nativeRun.camera?.before;
	const webPose = webRun.facts?.camera ?? webRun.camera?.before;
	const poseDifference = poseDelta(nativePose, webPose);
	if (poseDifference === null)
		problems.push(
			`camera pose missing: native ${JSON.stringify(nativePose ?? null)} web ${JSON.stringify(webPose ?? null)}`,
		);
	else if (!(poseDifference <= 1e-3))
		problems.push(
			`camera pose differs by ${poseDifference}: native ${JSON.stringify(nativePose)} web ${JSON.stringify(webPose)}`,
		);
	const nativeParams = new URLSearchParams(String(nativeRun.urlOptions ?? ''));
	const webParams = new URLSearchParams(QUERY);
	for (const [label, params] of [
		['native start options', nativeParams],
		['web query', webParams],
	]) {
		if (params.get('render-scale') !== '1') problems.push(`${label} do not pin render-scale=1`);
		if (!params.has('still-route')) problems.push(`${label} do not pin still-route`);
	}
	const summary = {
		nativeDrawCallsMean: Number.isFinite(nativeDraws) ? nativeDraws : null,
		webDrawCallsMean: Number.isFinite(webDraws) ? webDraws : null,
		nativeTrianglesMean: frameFigure(nativeRun.triangles) || null,
		webTrianglesMean: frameFigure(webRun.triangles) || null,
		triangleCountNote:
			'both builds count each direct and indirect draw as one draw call; the web figure adds the triangles of the draws culled on the GPU, which it reads back on sampled frames, and the native figure holds the direct draws alone, so draw calls and camera pose carry the scene check',
	};
	return { problems, summary };
}

let record = {
	tool: 'bench/native-h2/creek-frame/web/phone-paired.mjs',
	generatedAt: new Date().toISOString(),
	device,
	osVersion,
	...build,
	harness,
	apk,
	serverLog: serverLogPath
		? { path: relative(repo, serverLogPath), eventsCheck: serverLogState.eventsCheck }
		: null,
	baseline,
	conditions: {
		webQuery: QUERY,
		nativeUrlOptions: NATIVE_URL_OPTIONS,
		seconds,
		pairs,
		slowMs: 50,
		windowTolerance: WINDOW_TOLERANCE,
		presentTolerance: PRESENT_TOLERANCE,
		width: WIDTH,
		height: HEIGHT,
		pixelRatio: 1,
		preset: 'low',
		drawPath: 'indirect',
		wholeAdapter: true,
		governor: 'off',
		renderScale: 1,
		cameraTime: 'pinned',
		cameraPin: 'still-route',
		freshPagePerRun: true,
		freshAppPerRun: true,
		orderSwap: 'odd pairs native first, even pairs web first',
		maxAttemptsPerRun: MAX_ATTEMPTS,
		note: 'Native against Chrome on the same phone model. Each run gets a fresh app process or page load and its own session; one session runs at a time. Frame time is measured seconds times 1000 divided by frames drawn; the pair ratio is native over web.',
	},
	sessions: [],
	sessionDetails: [],
	pairs: [],
	failedAttempts: [],
	status: 'running',
};

if (resume && existsSync(out)) {
	const prior = JSON.parse(readFileSync(out, 'utf8'));
	const changed = [];
	if (prior.device !== device) changed.push(`device ${prior.device} vs ${device}`);
	if (prior.osVersion !== osVersion) changed.push(`osVersion ${prior.osVersion} vs ${osVersion}`);
	if (prior.commit !== build.commit) changed.push(`commit ${prior.commit} vs ${build.commit}`);
	if (prior.coreSha256 !== build.coreSha256)
		changed.push(`coreSha256 ${prior.coreSha256} vs ${build.coreSha256}`);
	if (prior.conditions?.webQuery !== QUERY) changed.push('web query');
	if (prior.conditions?.nativeUrlOptions !== NATIVE_URL_OPTIONS) changed.push('native url options');
	if (prior.conditions?.seconds !== seconds)
		changed.push(`seconds ${prior.conditions?.seconds} vs ${seconds}`);
	if (prior.conditions?.width !== WIDTH || prior.conditions?.height !== HEIGHT)
		changed.push('canvas size');
	if (prior.conditions?.pixelRatio !== 1) changed.push('pixel ratio');
	if (prior.conditions?.preset !== 'low') changed.push('preset');
	if (prior.conditions?.drawPath !== 'indirect') changed.push('draw path');
	if (prior.conditions?.governor !== 'off') changed.push('governor');
	if (prior.conditions?.renderScale !== 1) changed.push('render scale');
	if (prior.conditions?.cameraTime !== 'pinned') changed.push('camera pin');
	if (prior.conditions?.maxAttemptsPerRun !== MAX_ATTEMPTS) changed.push('attempt limit');
	if (prior.source !== build.source) changed.push(`source ${prior.source} vs ${build.source}`);
	if (prior.sourceDirty !== build.sourceDirty) changed.push('source dirty flag');
	if (prior.serveDir !== build.serveDir) changed.push('served folder');
	if (prior.servedCoreVerified !== true) changed.push('served core check');
	if (prior.harness?.sha256 !== harnessSha256) changed.push('harness script hash');
	if (prior.harness?.helper?.sha256 !== sharedHelperSha256) changed.push('helper script hash');
	if ((prior.apk?.sha256 ?? null) !== (apk.sha256 ?? null)) changed.push('APK hash');
	if ((prior.serverLog?.path ?? null) !== (serverLogPath ? relative(repo, serverLogPath) : null))
		changed.push('server log check');
	if ((prior.baseline?.sha256 ?? null) !== (baseline?.sha256 ?? null)) changed.push('baseline');
	if (pairs < (prior.pairs?.length ?? 0))
		throw new Error(
			`the record at ${out} already holds ${prior.pairs.length} pairs, more than ${pairs}`,
		);
	if (changed.length > 0)
		throw new Error(
			`the record at ${out} does not match this build or conditions: ${changed.join('; ')}`,
		);
	for (const pair of prior.pairs ?? []) {
		for (const [kind, run] of [
			['native', pair.native],
			['web', pair.web],
		]) {
			if (!run || !run.sessionId || !Number.isInteger(run.attempt) || (!run.view && !run.facts))
				throw new Error(
					`the record at ${out} has an incomplete accepted ${kind} run in pair ${String(pair.pair)}; rerun cleanly without --resume`,
				);
			if (run.commit !== build.commit || run.coreSha256 !== build.coreSha256)
				throw new Error(
					`the record at ${out} has ${kind} run ${String(run.run)} from another build; rerun cleanly without --resume`,
				);
		}
	}
	if (prior.status === 'complete' && pairs <= prior.pairs.length) {
		log(`resume: the record at ${relative(repo, out)} already holds ${prior.pairs.length} pairs`);
		process.exit(0);
	}
	record = {
		...prior,
		tool: 'bench/native-h2/creek-frame/web/phone-paired.mjs',
		generatedAt: new Date().toISOString(),
		harness,
		baseline: baseline ?? prior.baseline ?? null,
		status: 'running',
	};
	record.apk = { ...prior.apk, ...apk, appUrl: prior.apk?.appUrl ?? null };
	record.conditions = { ...prior.conditions, pairs };
	delete record.error;
	delete record.partialRun;
	record.sessions ??= [];
	record.sessionDetails ??= [];
	record.failedAttempts ??= [];
	settleStopped(record);
	log(`resume: ${record.pairs.length} of ${pairs} pairs already complete`);
}

record.apk = { ...record.apk, ...apk, appUrl: record.apk?.appUrl ?? null };

let appUrl = record.apk?.appUrl;
if (!appUrl) {
	if (!apk.path) throw new Error('the APK is not a local file and no uploaded URL is recorded');
	const bytes = readFileSync(resolve(repo, apk.path));
	const uploaded = await uploadApp(credentials, apk.fileName, bytes, {
		customId: `creek-live-${shortHash(apk.sha256)}`,
		redact,
	});
	appUrl = uploaded.appUrl;
	record.apk = {
		...record.apk,
		appUrl,
		customId: uploaded.customId ?? null,
		uploadedAt: new Date().toISOString(),
	};
	log(`uploaded: ${appUrl}`);
}
apk.appUrl = appUrl;

let currentRun = null;

/** Writes the record with the ratios and verdict from the pairs done so far. */
function persist() {
	const ratios = record.pairs.map((pair) => pair.ratio);
	const frameTimes = record.pairs.flatMap((pair) => [
		pair.native.frameTimeMs,
		pair.web.frameTimeMs,
	]);
	const done = {
		...record,
		pairsCompleted: record.pairs.length,
		runsCompleted: frameTimes.length,
		frameTimesMs: frameTimes,
		ratios,
	};
	if (ratios.length > 0) {
		const stats = ratioStatistics(ratios);
		done.medianRatio = stats.median;
		done.meanRatio = stats.mean;
		done.standardDeviation = stats.standardDeviation;
		done.standardDeviationPercentOfMean = stats.standardDeviationPercentOfMean;
		done.sampleStandardDeviation = stats.sampleStandardDeviation;
		done.sampleStandardDeviationPercentOfMean = stats.sampleStandardDeviationPercentOfMean;
		done.standardErrorOfMedian = stats.standardErrorOfMedian;
		done.standardDeviationDefinition = stats.standardDeviationDefinition;
		done.sampleStandardDeviationDefinition = stats.sampleStandardDeviationDefinition;
		done.standardErrorDefinition = stats.standardErrorDefinition;
		done.ratioRule = 'the native median pair ratio must be at most 1.05';
		if (record.status === 'complete' && baseline) {
			done.passesRatioRule = stats.median <= 1.05;
			done.verdict = stats.median <= 1.05 ? 'pass' : 'fail';
		} else {
			delete done.passesRatioRule;
			delete done.verdict;
		}
	} else {
		for (const key of [
			'medianRatio',
			'meanRatio',
			'standardDeviation',
			'standardDeviationPercentOfMean',
			'sampleStandardDeviation',
			'sampleStandardDeviationPercentOfMean',
			'standardErrorOfMedian',
			'standardDeviationDefinition',
			'sampleStandardDeviationDefinition',
			'standardErrorDefinition',
			'ratioRule',
			'passesRatioRule',
			'verdict',
		])
			delete done[key];
	}
	if (currentRun && record.status !== 'complete') done.partialRun = currentRun;
	writeRecord(out, done);
}

try {
	const lastPair = stopAfter === null ? pairs : Math.min(pairs, record.pairs.length + stopAfter);
	for (let pair = record.pairs.length + 1; pair <= lastPair; pair++) {
		const orderKinds = pair % 2 === 1 ? ['native', 'web'] : ['web', 'native'];
		const order = orderKinds[0] === 'native' ? 'native-first' : 'web-first';
		const results = {};
		for (let slotIndex = 0; slotIndex < orderKinds.length; slotIndex++) {
			const kind = orderKinds[slotIndex];
			const slot = slotIndex + 1;
			const run = (pair - 1) * 2 + slot;
			let entry = null;
			for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
				currentRun = { pair, run, slot, kind, attempt };
				try {
					entry =
						kind === 'native'
							? await runNativeAttempt({ pair, run, slot, attempt })
							: await runWebAttempt({ pair, run, slot, attempt });
					break;
				} catch (error) {
					const message = redact(error.message);
					const ends = error.fatal || attempt >= MAX_ATTEMPTS;
					const logCheck = serverLogState?.read() ?? null;
					const logFatal = Boolean(logCheck && (logCheck.events.length > 0 || logCheck.truncated));
					record.failedAttempts = [
						...(record.failedAttempts ?? []),
						{
							pair,
							run,
							slot,
							kind,
							attempt,
							session: error.sessionId ?? null,
							error: message,
							diagnostics: error.diagnostics ?? null,
							serverLog: logCheck,
						},
					];
					if (ends || logFatal) setAside(record, pair, results, message);
					persist();
					log(`run ${run} ${kind} attempt ${attempt} failed: ${message}`);
					if (ends || logFatal)
						throw new Error(
							`run ${run} ${kind} failed after ${attempt} attempt(s) of ${MAX_ATTEMPTS}: ${message}${logFatal ? `; server log: ${logCheck.events[0] ?? 'truncated'}` : ''}`,
						);
					await sleep(2000);
				}
			}
			results[kind] = entry;
			record.openPair = { pair, results };
			persist();
		}
		const { problems, summary } = compareRuns(results.native, results.web);
		if (problems.length > 0) {
			const message = `pair ${pair} is not comparable: ${problems.join('; ')}`;
			record.failedAttempts = [
				...(record.failedAttempts ?? []),
				{ pair, stage: 'compare', error: message },
			];
			setAside(record, pair, results, message);
			const error = new Error(message);
			error.fatal = true;
			throw error;
		}
		const ratio = results.native.frameTimeMs / results.web.frameTimeMs;
		record.pairs.push({
			pair,
			order,
			ratio,
			native: results.native,
			web: results.web,
			comparison: summary,
		});
		delete record.openPair;
		currentRun = null;
		persist();
		log(
			`pair ${pair} ${order}: native ${results.native.frameTimeMs.toFixed(3)} ms, web ${results.web.frameTimeMs.toFixed(3)} ms, ratio ${ratio.toFixed(4)}`,
		);
		if (pair < lastPair) await sleep(1000);
	}
	const tail = serverLogState?.finish() ?? { events: [] };
	if (tail.events.length > 0) {
		const error = new Error(
			`the dev server log had reload or error event(s) at the end: ${tail.events[0]}`,
		);
		error.fatal = true;
		throw error;
	}
	const finished = record.pairs.length >= pairs;
	record.status = finished ? 'complete' : 'paused';
	persist();
	const { median } = ratioStatistics(record.pairs.map((pair) => pair.ratio));
	log(
		finished
			? `complete: ${record.pairs.length} pairs on ${device}; median native/web ratio ${median.toFixed(4)}, verdict ${baseline ? (median <= 1.05 ? 'pass' : 'fail') : 'none without a baseline'}`
			: `paused: ${record.pairs.length} of ${pairs} pairs on ${device}; continue with --resume`,
	);
} catch (error) {
	const failure = redact(error.message);
	record.status = 'failed';
	record.error = failure;
	persist();
	log(`FAILED: ${failure}`);
	process.exitCode = 1;
}
