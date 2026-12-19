// Measures what it costs a phone to blend two mip levels in the shader, with live Creek in the native
// app. One app holds both versions. Its boot script rewrites each shader with blended-reads.mjs when
// the start asks for an odd number of seconds, and leaves the shaders alone for an even number. Both
// measure the even number of seconds. One session starts the app again and again, in the order plain,
// blended, blended, plain, so that the warming of the phone falls on both versions alike.
//
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --pack <live.apk> --app <out.apk>
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --device <name> --os-version <v>
//       --out <file.json> [--pairs <n>] [--seconds <n>] [--logs <folder>] [--serial <adb serial>]
//
// With --serial it drives a connected device or an emulator through adb, and no cloud session. The
// output file grows with each session: a second run adds its pairs.

import { execFileSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HUB_URL, uploadApp } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { logText, parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import { sha256, sleep, writeJson } from '../../runner/lib/util.mjs';
import { REWRITE } from './blended-reads.mjs';
import { option } from './page.mjs';

const BOOT = 'assets/boot.js';
const ACTIVITY = 'dev.null3d.nativehost.live/.CreekActivity';
const DONE = 'NULL3D_CREEK_STEADY_PROBE_OK';
const FAILED = /CREEK_FAIL|BOOT_FAIL|STEADY_FAIL|FATAL EXCEPTION|Fatal signal/;
const RUN_LIMIT_MS = 300_000;

/**
 * The part of the boot script that rewrites the page's shaders. A module does not say which sampler
 * a draw binds, so the materials that the recorded Creek frame draws at anisotropy 2 are named here.
 */
const PRELUDE = `(() => {
	const config = globalThis.__null3dSteadyProbe;
	if (!config) return;
	const wanted = config.seconds % 2 === 1;
	config.seconds -= config.seconds % 2;
	${Object.entries(REWRITE)
		.map(([name, code]) => `const ${name} = ${code};`)
		.join('\n\t')}
	const anisotropyOf = (name) =>
		/^(detail|detailOrm|detailNormal)Sampler$|^(base_color|metal_rough|normal)_sampler$/.test(name) ? 2 : 1;
	const totals = { blended: wanted, shaders: 0, reads: 0 };
	globalThis.__blendTotals = totals;
	if (!wanted) return;
	const requestAdapter = navigator.gpu.requestAdapter;
	navigator.gpu.requestAdapter = async (...options) => {
		const adapter = await requestAdapter.apply(navigator.gpu, options);
		const requestDevice = adapter?.requestDevice;
		if (requestDevice)
			adapter.requestDevice = async (...needs) => {
				const device = await requestDevice.apply(adapter, needs);
				const createShaderModule = device.createShaderModule;
				device.createShaderModule = (descriptor) => {
					const { code, reads } = blendedReads(descriptor.code, anisotropyOf);
					if (reads > 0) totals.shaders++;
					totals.reads += reads;
					return createShaderModule.call(device, { ...descriptor, code });
				};
				return device;
			};
		return adapter;
	};
})();
`;

/** Writes a copy of the live app whose boot script can rewrite its shaders. */
function pack(from, to) {
	const sdk = process.env.ANDROID_HOME ?? resolve(homedir(), 'Library/Android/sdk');
	const tools = resolve(sdk, 'build-tools/36.0.0');
	const work = mkdtempSync(join(tmpdir(), 'blend-cost-'));
	try {
		const draft = join(work, 'draft.apk');
		copyFileSync(from, draft);
		const boot = execFileSync('unzip', ['-p', from, BOOT], { encoding: 'utf8' });
		const result = "'NULL3D_CREEK_STEADY ' +\n\t\t\t\t\t\tJSON.stringify({\n";
		if (boot.split(result).length !== 2)
			throw new Error('the boot script logs its result in another way');
		mkdirSync(join(work, 'assets'));
		writeFileSync(
			join(work, BOOT),
			PRELUDE + boot.replace(result, `${result}blend: globalThis.__blendTotals,`),
		);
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

/** Starts and reads the app through adb. */
function adbDriver(serial, app) {
	const adb = (...args) =>
		execFileSync('adb', ['-s', serial, ...args], {
			encoding: 'utf8',
			maxBuffer: 64 << 20,
			timeout: 120_000,
		});
	return {
		name: serial,
		async open() {
			adb('install', '-r', app);
		},
		async start(seconds) {
			adb('logcat', '-c');
			const extras = [
				'--ez',
				'steady_probe',
				'true',
				'--ei',
				'steady_seconds',
				`${seconds}`,
				'--es',
				'preset',
				'low',
			];
			adb('shell', 'am', 'start', '-S', '-n', ACTIVITY, ...extras);
		},
		read: async () => ({ whole: adb('logcat', '-d') }),
		async close() {
			adb('shell', 'am', 'force-stop', ACTIVITY.split('/')[0]);
		},
	};
}

/** Starts and reads the app in one App Automate session. */
function cloudDriver(device, osVersion, app) {
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
	const driver = {
		async open() {
			const bytes = readFileSync(app);
			const customId = `blend-cost-${sha256(bytes).slice(0, 12)}`;
			const { appUrl } = await uploadApp(credentials, 'blend-cost.apk', bytes, {
				customId,
				redact,
			});
			driver.name = await client.newSession({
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
					buildName: 'blend cost',
					sessionName: `blend cost ${device}`,
					deviceLogs: true,
					video: false,
					idleTimeout: 300,
				},
			});
		},
		async start(seconds) {
			await client.getLog(driver.name, 'logcat');
			const extras = [
				['z', 'steady_probe', 'true'],
				['i', 'steady_seconds', `${seconds}`],
				['s', 'preset', 'low'],
			];
			await client.execute(driver.name, 'mobile: startActivity', [
				{ intent: ACTIVITY, stop: true, extras },
			]);
		},
		read: async () => ({ more: logText(await client.getLog(driver.name, 'logcat')) }),
		async close() {
			if (driver.name) await client.deleteSession(driver.name);
		},
	};
	return driver;
}

/** What makes one window unfit to compare, as a list of lines. */
function problemsOf(result, blended, seconds) {
	const problems = [];
	const expect = (name, actual, wanted) => {
		if (actual !== wanted) problems.push(`${name} is ${String(actual)}, not ${String(wanted)}`);
	};
	expect('the canvas', `${result.view.canvasWidth}x${result.view.canvasHeight}`, '960x540');
	expect('the GPU path', result.capabilities.tier, 'webgpu');
	expect('direct draws', result.capabilities.directDraws, false);
	expect('the preset', result.mode.preset, 'low');
	expect('the start options', result.urlOptions, 'render-scale=1&still-route');
	expect('the camera movement', result.camera.delta, 0);
	expect('the page hidden', result.view.hidden, false);
	expect('the blend', result.blend?.blended, blended);
	expect('rewritten shaders', result.blend?.shaders > 0, blended);
	if (Math.abs(result.secondsExact - seconds) > seconds * 0.05)
		problems.push(`the window ran ${result.secondsExact} s, not ${seconds} s`);
	return problems;
}

async function runOnce(driver, blended, seconds, logFile) {
	await driver.start(seconds + (blended ? 1 : 0));
	const deadline = Date.now() + RUN_LIMIT_MS;
	let text = '';
	while (!text.includes(DONE)) {
		if (FAILED.test(text) || Date.now() > deadline) {
			if (logFile) writeFileSync(logFile, text);
			throw new Error(FAILED.test(text) ? 'the app reported a failure' : 'the app did not finish');
		}
		await sleep(2000);
		const { whole, more } = await driver.read();
		text = whole ?? `${text}${more}\n`;
	}
	if (logFile) writeFileSync(logFile, text);
	const result = parseMarkerFromLog(text, 'NULL3D_CREEK_STEADY');
	const problems = problemsOf(result, blended, seconds);
	if (problems.length > 0) throw new Error(`the window does not count: ${problems.join('; ')}`);
	const { frames, secondsExact, gpuMs, cpuMs, intervalMs, refreshHz, blend, userAgent, perSecond } =
		result;
	const frameMs = (secondsExact * 1000) / frames;
	console.log(
		`${blended ? 'blended' : 'plain  '} ${frameMs.toFixed(2)} ms a frame, GPU median ${gpuMs?.median?.toFixed(2)} ms, CPU median ${cpuMs.median.toFixed(2)} ms, ${refreshHz} Hz, ${blend.shaders} shaders with ${blend.reads} reads`,
	);
	return {
		blended,
		frameMs,
		frames,
		seconds: secondsExact,
		gpuMs,
		cpuMs,
		intervalMs,
		refreshHz,
		blend,
		userAgent,
		perSecond: perSecond.map((each) => each.presentedFps),
	};
}

const median = (values) => {
	const sorted = values.toSorted((a, b) => a - b);
	const half = sorted.length >> 1;
	return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** The ratio of blended to plain in each pair, its median and how many pairs are above 1. */
function ratios(pairs, figureOf) {
	const each = pairs.map(({ plain, blended }) => figureOf(blended) / figureOf(plain));
	return {
		median: median(each),
		least: Math.min(...each),
		most: Math.max(...each),
		above: each.filter((ratio) => ratio > 1).length,
		pairs: each.length,
		each,
	};
}

const app = resolve(option('--app'));
if (option('--pack')) pack(resolve(option('--pack')), app);
else {
	const out = resolve(option('--out'));
	const seconds = Number(option('--seconds', '20'));
	const logs = option('--logs');
	if (logs) mkdirSync(resolve(logs), { recursive: true });
	const appSha256 = sha256(readFileSync(app));
	const record = existsSync(out)
		? JSON.parse(readFileSync(out, 'utf8'))
		: { appSha256, seconds, sessions: [], pairs: [] };
	if (record.appSha256 !== appSha256 || record.seconds !== seconds)
		throw new Error('the output file holds pairs of another app or of another window length');
	const serial = option('--serial');
	const driver = serial
		? adbDriver(serial, app)
		: cloudDriver(option('--device'), option('--os-version'), app);
	try {
		await driver.open();
		console.log(`session ${driver.name}`);
		record.sessions.push(driver.name);
		for (let pair = 0; pair < Number(option('--pairs', '4')); pair++) {
			const runs = {};
			for (const blended of pair % 2 ? [true, false] : [false, true]) {
				const name = blended ? 'blended' : 'plain';
				const logFile = logs && resolve(logs, `${driver.name}-${pair + 1}-${name}.log`);
				runs[name] = await runOnce(driver, blended, seconds, logFile);
			}
			record.pairs.push({ session: driver.name, ...runs });
			record.frameTime = ratios(record.pairs, (run) => run.frameMs);
			record.gpuTime = ratios(record.pairs, (run) => run.gpuMs.median);
			writeJson(out, record);
		}
	} finally {
		await driver.close();
	}
	for (const name of ['frameTime', 'gpuTime']) {
		const { median: middle, least, most, above, pairs } = record[name];
		console.log(
			`${name}: blended over plain, median ${middle.toFixed(3)}, from ${least.toFixed(3)} to ${most.toFixed(3)}, above 1 in ${above} of ${pairs} pairs`,
		);
	}
}
