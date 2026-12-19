// Measures what it costs a phone to blend two mip levels in the shader, with live Creek in the native
// app. One app holds each form of the blend. The last digit of the seconds that a start asks for names
// the form, and the boot script rewrites each shader with blended-reads.mjs. The digit 0 leaves the
// shaders alone. A session starts the app five times, and the unchanged shaders and one form take
// turns. Each run of the form is compared with the mean of the two plain runs around it, so that a
// phone that warms steadily does not count against the form. The plain run in the middle is compared
// with the plain runs around it in the same way, which gives the phone's own noise.
//
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --pack <live.apk> --app <out.apk>
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --upload
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --app-url <bs://...>
//       --device <name> --os-version <v> --form <name> --out <file.json> [--preset <name>]
//       [--seconds <n>] [--logs <folder>] [--uncapped]
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --serial <adb serial>
//       --form <name> --out <file.json> [--preset <name>] [--seconds <n>] [--logs <folder>]
//
// With --uncapped each frame starts when the one before it has left the GPU, and no frame is shown.
// The frame time is then the cost, because no display rounds it up. The output file grows with each
// session.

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
import { RAMP, REWRITE } from './blended-reads.mjs';
import { option } from './page.mjs';

const BOOT = 'assets/boot.js';
const ACTIVITY = 'dev.null3d.nativehost.live/.CreekActivity';
const DONE = 'NULL3D_CREEK_STEADY_PROBE_OK';
const SETTLED = 'globalThis.__creekReady = true;\n\t\tif (steadyConfig';
const HUD = "if (name === 'hud') {\n";
/** The size of the canvas that the app draws to when it got the settings of a measurement. */
const CANVAS = { width: 960, height: 540 };
const STARTED = /NULL3D_CREEK_INFO .*?"canvas":\{"width":(\d+),"height":(\d+)/;
const FAILED = /CREEK_FAIL|BOOT_FAIL|STEADY_FAIL|FATAL EXCEPTION|Fatal signal/;
/** The time that the runs of one session may take together. */
const SESSION_LIMIT_MS = 255_000;

/** This much is added to a form's digit for a run that does not wait for the display. */
const UNCAPPED = 5;

/** The forms of the blend, with the unchanged shaders first. */
const FORMS = [
	{ name: 'plain' },
	{ name: 'both', way: 'both', ramp: RAMP },
	{ name: 'window', way: 'window', ramp: RAMP },
	{ name: 'window-skip', way: 'window-skip', ramp: RAMP },
];

/**
 * The part of the boot script that rewrites the page's shaders. A module does not say which sampler
 * a draw binds, so the materials that the recorded Creek frame draws with anisotropy are named here.
 * They get the highest anisotropy of the preset.
 */
const PRELUDE = `(() => {
	const config = globalThis.__null3dSteadyProbe;
	if (!config) return;
	const digit = config.seconds % 10;
	const form = ${JSON.stringify(FORMS)}[digit % ${UNCAPPED}];
	const uncapped = digit >= ${UNCAPPED};
	config.seconds -= digit;
	${Object.entries(REWRITE)
		.map(([name, code]) => `const ${name} = ${code};`)
		.join('\n\t')}
	const limit = { low: 2, medium: 4, high: 8, ultra: 16 }[config.preset];
	const anisotropyOf = (name) =>
		/^(detail|detailOrm|detailNormal)Sampler$|^(base_color|metal_rough|normal)_sampler$/.test(name) ? limit : 1;
	const totals = { form: form.name, uncapped, shaders: 0, reads: 0 };
	globalThis.__blendTotals = totals;
	if (!form.way && !uncapped) return;
	let device;
	// The scene has settled: from here each frame starts when the one before it has left the GPU. The
	// frames go into a texture that nobody sees, because a display takes them at its own rate.
	globalThis.__blendSettled = (canvas, hooks) => {
		if (!uncapped) return;
		const context = canvas.getContext('webgpu');
		const { format, usage } = context.getConfiguration();
		const size = [canvas.width, canvas.height];
		const renderAttachment = 16;
		const hidden = device.createTexture({ size, format, usage: usage | renderAttachment });
		context.getCurrentTexture = () => hidden;
		hooks.requestFrame = (callback) => hooks.setTimeout(() => callback(hooks.now()), 0);
		hooks.cancelFrame = hooks.clearTimeout;
	};
	const requestAdapter = navigator.gpu.requestAdapter;
	navigator.gpu.requestAdapter = async (...options) => {
		const adapter = await requestAdapter.apply(navigator.gpu, options);
		const requestDevice = adapter?.requestDevice;
		if (requestDevice)
			adapter.requestDevice = async (...needs) => {
				device = await requestDevice.apply(adapter, needs);
				if (!form.way) return device;
				const createShaderModule = device.createShaderModule;
				device.createShaderModule = (descriptor) => {
					const { code, reads } = blendedReads(descriptor.code, anisotropyOf, form);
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
		if ([result, HUD, SETTLED].some((text) => boot.split(text).length !== 2))
			throw new Error('the boot script is not the one that this tool changes');
		mkdirSync(join(work, 'assets'));
		writeFileSync(
			join(work, BOOT),
			PRELUDE +
				boot
					.replace(result, `${result}blend: globalThis.__blendTotals,`)
					.replace(SETTLED, `globalThis.__blendSettled?.(canvas, hooks);\n\t\t${SETTLED}`)
					// The page sends its controls several times a second, which would fill the log.
					.replace(HUD, `${HUD}return;\n`),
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
		async start(seconds, preset) {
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
				preset,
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
function cloudDriver(device, osVersion, appUrl) {
	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
	const driver = {
		async open() {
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
		async start(seconds, preset) {
			await client.getLog(driver.name, 'logcat');
			const extras = [
				['z', 'steady_probe', 'true'],
				['i', 'steady_seconds', `${seconds}`],
				['s', 'preset', preset],
			];
			await client.execute(driver.name, 'mobile: startActivity', [
				{ component: ACTIVITY, stop: true, wait: true, extras },
			]);
		},
		read: async () => ({ more: logText(await client.getLog(driver.name, 'logcat')) }),
		async close() {
			if (driver.name) await client.deleteSession(driver.name);
		},
	};
	return driver;
}

const sizeOf = ({ width, height }) => `${width}x${height}`;

/** What makes one window unfit to compare, as a list of lines. */
function problemsOf(result, form, { seconds, preset, uncapped }) {
	const problems = [];
	const expect = (name, actual, wanted) => {
		if (actual !== wanted) problems.push(`${name} is ${String(actual)}, not ${String(wanted)}`);
	};
	expect('the canvas', `${result.view.canvasWidth}x${result.view.canvasHeight}`, sizeOf(CANVAS));
	expect('the GPU path', result.capabilities.tier, 'webgpu');
	expect('direct draws', result.capabilities.directDraws, false);
	expect('the preset', result.mode.preset, preset);
	expect('the start options', result.urlOptions, 'render-scale=1&still-route');
	expect('the camera movement', result.camera.delta, 0);
	expect('the page hidden', result.view.hidden, false);
	expect('the form', result.blend?.form, form.name);
	expect('a run that does not wait for the display', result.blend?.uncapped, uncapped);
	expect('rewritten shaders', result.blend?.shaders > 0, Boolean(form.way));
	// A slow last frame makes the window longer, and the frame time counts that.
	if (result.secondsExact < seconds * 0.98 || result.secondsExact > seconds * 1.25)
		problems.push(`the window ran ${result.secondsExact} s, not ${seconds} s`);
	return problems;
}

async function runOnce(driver, form, conditions, deadline, logFile) {
	const { seconds, preset, uncapped } = conditions;
	await driver.start(seconds + FORMS.indexOf(form) + (uncapped ? UNCAPPED : 0), preset);
	let text = '';
	const stopReason = () => {
		if (FAILED.test(text)) return 'the app reported a failure';
		const [, width, height] = text.match(STARTED) ?? [];
		if (width && sizeOf({ width, height }) !== sizeOf(CANVAS))
			return `the app drew at ${width}x${height}, so it did not get the settings of the measurement`;
		if (Date.now() > deadline) return 'the app did not finish';
	};
	while (!text.includes(DONE)) {
		const reason = stopReason();
		if (reason) {
			if (logFile) writeFileSync(logFile, text);
			throw new Error(reason);
		}
		await sleep(2000);
		const { whole, more } = await driver.read();
		text = whole ?? `${text}${more}\n`;
	}
	if (logFile) writeFileSync(logFile, text);
	const result = parseMarkerFromLog(text, 'NULL3D_CREEK_STEADY');
	const problems = problemsOf(result, form, conditions);
	if (problems.length > 0) throw new Error(`the window does not count: ${problems.join('; ')}`);
	const { frames, secondsExact, gpuMs, cpuMs, intervalMs, refreshHz, blend, userAgent, perSecond } =
		result;
	const frameMs = (secondsExact * 1000) / frames;
	console.log(
		`${form.name.padEnd(11)} ${frameMs.toFixed(2)} ms a frame, GPU median ${gpuMs?.median?.toFixed(2)} ms, CPU median ${cpuMs.median.toFixed(2)} ms, ${refreshHz} Hz, ${blend.shaders} shaders with ${blend.reads} reads`,
	);
	return {
		form: form.name,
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

/** What one session says: the form over the plain runs around it, and the same for the middle plain run. */
function ratiosOf(runs, figureOf) {
	const [first, form, middle, formAgain, last] = runs.map(figureOf);
	const over = (one, before, after) => (2 * one) / (before + after);
	return {
		form: (over(form, first, middle) + over(formAgain, middle, last)) / 2,
		plain: over(middle, first, last),
	};
}

const app = resolve(option('--app'));
if (option('--pack')) pack(resolve(option('--pack')), app);
else if (process.argv.includes('--upload')) {
	const credentials = readCredentials();
	const { appUrl } = await uploadApp(credentials, 'blend-cost.apk', readFileSync(app), {
		redact: makeRedactor(credentials),
	});
	console.log(appUrl);
} else {
	const out = resolve(option('--out'));
	const seconds = Number(option('--seconds', '10'));
	const logs = option('--logs');
	if (logs) mkdirSync(resolve(logs), { recursive: true });
	const appSha256 = sha256(readFileSync(app));
	const preset = option('--preset', 'low');
	const uncapped = process.argv.includes('--uncapped');
	const conditions = { appSha256, seconds, preset, uncapped };
	const record = existsSync(out)
		? JSON.parse(readFileSync(out, 'utf8'))
		: { conditions, sessions: [] };
	if (seconds % 10 !== 0) throw new Error('the window must be a multiple of 10 seconds');
	if (JSON.stringify(record.conditions) !== JSON.stringify(conditions))
		throw new Error('the output file holds sessions of another app or of other conditions');
	const [plain, ...others] = FORMS;
	const wanted = others.find(({ name }) => name === option('--form'));
	if (!wanted) throw new Error(`--form is one of ${others.map(({ name }) => name).join(', ')}`);
	const serial = option('--serial');
	const driver = serial
		? adbDriver(serial, app)
		: cloudDriver(option('--device'), option('--os-version'), option('--app-url'));
	try {
		await driver.open();
		console.log(`session ${driver.name}`);
		const deadline = Date.now() + SESSION_LIMIT_MS;
		const runs = [];
		for (const form of [plain, wanted, plain, wanted, plain]) {
			const logFile = logs && resolve(logs, `${driver.name}-${runs.length}-${form.name}.log`);
			runs.push(await runOnce(driver, form, conditions, deadline, logFile));
		}
		const session = {
			session: driver.name,
			form: wanted.name,
			frameTime: ratiosOf(runs, (run) => run.frameMs),
			gpuTime: ratiosOf(runs, (run) => run.gpuMs.median),
			runs,
		};
		record.sessions.push(session);
		writeJson(out, record);
	} finally {
		await driver.close();
	}
	for (const figure of ['frameTime', 'gpuTime'])
		for (const { name } of others) {
			const each = record.sessions.filter(({ form }) => form === name).map((one) => one[figure]);
			if (each.length === 0) continue;
			const list = (key) => each.map((ratio) => ratio[key].toFixed(3)).join(', ');
			console.log(
				`${figure}, ${name} over plain: median ${median(each.map(({ form }) => form)).toFixed(3)} of ${list('form')}; plain over plain: ${list('plain')}`,
			);
		}
}
