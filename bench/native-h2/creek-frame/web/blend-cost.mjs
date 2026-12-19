// Measures what it costs a phone to blend two mip levels in the shader, with live Creek in the native
// app. The app makes each pipeline twice: with the engine's shaders, and with the shaders that
// blended-reads.mjs rewrites in one form. It then switches between the two sets while it runs, so both
// meet the same warm phone. The windows alternate and start and end with the engine's shaders. A window
// of the form is compared with the mean of the two windows around it.
//
// The display's limit stays in place, so the figure is the mean GPU time of a frame, at the clock that
// the phone chooses.
//
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --pack <live.apk> --app <out.apk>
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --upload
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --app-url <bs://...>
//       --device <name> --os-version <v> --form <name> --out <file.json> [--logs <folder>]
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --serial <adb serial>
//       --form <name> --out <file.json> [--logs <folder>]
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --read <phone log> --form <name> --out <file.json>
//
// The last digit of the seconds that a start asks for names the form. The output file grows with each
// session. --read takes the windows from a log that a session left.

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
import { basename, join, resolve } from 'node:path';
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
const WINDOW = 'NULL3D_BLEND_WINDOW ';
/** The line before the one GPU error that the app makes on purpose. */
const PLANNED = 'NULL3D_BLEND_PLANNED_ERROR';
const ERROR_LINE = '[error]';
/** The lines of the boot script that the packed app changes. */
const MEASURE = 'const result = await engine.measure(seconds, { slowMs: 50 });';
const HUD = "if (name === 'hud') {\n";
/** The size of the canvas that the app draws to when it got the settings of a measurement. */
const CANVAS = { width: 960, height: 540 };
const STARTED = /NULL3D_CREEK_INFO .*?"canvas":\{"width":(\d+),"height":(\d+)/;
const FAILED = /CREEK_FAIL|BOOT_FAIL|STEADY_FAIL|FATAL EXCEPTION|Fatal signal/;
/** The time that one start of the app may take. */
const RUN_LIMIT_MS = 240_000;
const WINDOWS = 15;
const WINDOW_SECONDS = 8;
/** The share by which the mean draw calls of a window may differ from those of the plain windows. */
const SAME_DRAWS = 0.01;
/** The pause after a switch, in which the frames in flight leave. */
const SWITCH_SECONDS = 0.5;
/** The seconds that the app's own probe waits for before it looks for the end of the windows. */
const PROBE_SECONDS = 120;

/** The forms of the blend. The first one is the control: its second set is a copy of the first. */
const FORMS = [
	{ name: 'plain' },
	{ name: 'both', way: 'both', ramp: RAMP },
	{ name: 'skip', way: 'skip', ramp: RAMP },
	{ name: 'mixed', way: 'mixed', ramp: RAMP },
];

/**
 * The part of the boot script that makes the second set of pipelines and switches to it. A module does
 * not say which sampler a draw binds, so the materials that the recorded Creek frame draws with
 * anisotropy are named here. The engine keeps its pipelines in numbered slots of the app's draw replay,
 * and a switch changes what the slots hold.
 */
const PRELUDE = `(() => {
	const config = globalThis.__null3dSteadyProbe;
	if (!config) return;
	const form = ${JSON.stringify(FORMS)}[config.seconds % 10];
	config.seconds -= config.seconds % 10;
	${Object.entries(REWRITE)
		.map(([name, code]) => `const ${name} = ${code};`)
		.join('\n\t')}
	const anisotropyOf = (name) =>
		/^(detail|detailOrm|detailNormal)Sampler$|^(base_color|metal_rough|normal)_sampler$/.test(name) ? 2 : 1;
	const control = ${JSON.stringify(FORMS[1])};
	const totals = { form: form.name, shaders: 0, reads: 0, pipelines: 0 };
	globalThis.__blendTotals = totals;
	const modules = new Map();
	// The second pipeline of each first one, and what each of the engine's numbered slots holds.
	const seconds = new Map();
	const building = [];
	const slots = new Map();
	let swapped = 0;
	// The engine's own code draws the sky's light maps on an encoder, without the numbered slots.
	let inSlots = new Set();
	let useSecond = false;
	let outside = 0;
	const watched = new WeakSet();
	const swapOutside = (encoder) => {
		if (!encoder || watched.has(encoder)) return encoder;
		watched.add(encoder);
		const beginRenderPass = encoder.beginRenderPass;
		encoder.beginRenderPass = (descriptor) => {
			const pass = beginRenderPass.call(encoder, descriptor);
			const setPipeline = pass.setPipeline;
			pass.setPipeline = (pipeline) => {
				const other = inSlots.has(pipeline) ? undefined : seconds.get(pipeline);
				if (other) outside++;
				return setPipeline.call(pass, (useSecond && other) || pipeline);
			};
			return pass;
		};
		return encoder;
	};
	const addSecond = (device, descriptor, pipeline) => {
		const module = modules.get(descriptor.fragment?.module);
		if (!module) return pipeline;
		const fragment = { ...descriptor.fragment, module };
		const built = device.createRenderPipelineAsync({ ...descriptor, fragment });
		building.push(built.then((second) => seconds.set(pipeline, second)));
		totals.pipelines++;
		return pipeline;
	};
	let gpu;
	const wrapDevice = (device) => {
		gpu = device;
		const createCommandEncoder = device.createCommandEncoder;
		device.createCommandEncoder = (descriptor) =>
			swapOutside(createCommandEncoder.call(device, descriptor));
		const { createShaderModule, createRenderPipeline, createRenderPipelineAsync } = device;
		const plainDevice = {
			createRenderPipelineAsync: (descriptor) => createRenderPipelineAsync.call(device, descriptor),
		};
		device.createShaderModule = (descriptor) => {
			const module = createShaderModule.call(device, descriptor);
			// The control gets a second copy of the same shader, so it switches pipelines as a form does.
			const changed = blendedReads(descriptor.code, anisotropyOf, form.way ? form : control);
			if (changed.reads > 0) {
				const code = form.way ? changed.code : descriptor.code;
				modules.set(module, createShaderModule.call(device, { ...descriptor, code }));
				totals.shaders++;
				totals.reads += changed.reads;
			}
			return module;
		};
		device.createRenderPipeline = (descriptor) =>
			addSecond(plainDevice, descriptor, createRenderPipeline.call(device, descriptor));
		device.createRenderPipelineAsync = async (descriptor) =>
			addSecond(plainDevice, descriptor, await createRenderPipelineAsync.call(device, descriptor));
		return device;
	};
	const replay = globalThis.__null3dHost.gpuReplay;
	const createReplay = replay.create;
	replay.create = (...needs) => {
		const session = createReplay.apply(replay, needs);
		const { setRenderPipeline, encoder } = session;
		session.encoder = () => swapOutside(encoder.call(session));
		session.setRenderPipeline = (id, pipeline, lines) => {
			slots.set(id, { session, setRenderPipeline, pipeline, lines });
			return setRenderPipeline.call(session, id, pipeline, lines);
		};
		return session;
	};
	/** Puts the first or the second pipelines into the slots that have both. */
	const useSet = (second) => {
		swapped = 0;
		useSecond = second;
		for (const [id, { session, setRenderPipeline, pipeline, lines }] of slots) {
			const other = pipeline && seconds.get(pipeline);
			if (!other) continue;
			setRenderPipeline.call(session, id, second ? other : pipeline, lines);
			swapped++;
		}
	};
	globalThis.__blendWindows = async (engine, hooks, log) => {
		await Promise.all(building);
		inSlots = new Set([...slots.values()].map(({ pipeline }) => pipeline));
		log('info', 'NULL3D_BLEND_SHADERS ' + JSON.stringify(totals));
		let result;
		for (let n = 0; n < ${WINDOWS}; n++) {
			const second = n % 2 === 1;
			useSet(second);
			await new Promise((resolve) => hooks.setTimeout(resolve, ${SWITCH_SECONDS * 1000}));
			outside = 0;
			result = await engine.measure(${WINDOW_SECONDS}, { slowMs: 50 });
			log('info', '${WINDOW}' + JSON.stringify({
				n,
				second,
				swapped,
				outside,
				frames: result.frames,
				seconds: result.seconds,
				gpu: result.gpuMs && { count: result.gpuMs.count, median: result.gpuMs.median, mean: result.gpuMs.mean },
				passes: Object.fromEntries((result.gpuPassMs ?? []).map((pass) => [pass.name, pass.ms.median])),
				skippedDraws: result.skippedDraws,
				drawCalls: { min: result.drawCalls.min, max: result.drawCalls.max, mean: result.drawCalls.mean },
			}));
		}
		// The engine logs a GPU error. A buffer that can be mapped for reading and for writing is not allowed,
		// so it shows that the log hears one.
		log('info', '${PLANNED}');
		gpu.createBuffer({ size: 16, usage: 1 | 2 });
		await new Promise((resolve) => hooks.setTimeout(resolve, 500));
		return result;
	};
	const requestAdapter = navigator.gpu.requestAdapter;
	navigator.gpu.requestAdapter = async (...options) => {
		const adapter = await requestAdapter.apply(navigator.gpu, options);
		const requestDevice = adapter?.requestDevice;
		if (requestDevice)
			adapter.requestDevice = async (...needs) => wrapDevice(await requestDevice.apply(adapter, needs));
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
		if ([MEASURE, HUD].some((text) => boot.split(text).length !== 2))
			throw new Error('the boot script is not the one that this tool changes');
		mkdirSync(join(work, 'assets'));
		writeFileSync(
			join(work, BOOT),
			PRELUDE +
				boot
					.replace(MEASURE, 'const result = await globalThis.__blendWindows(engine, hooks, log);')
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
		async start(seconds) {
			await client.getLog(driver.name, 'logcat');
			const extras = [
				['z', 'steady_probe', 'true'],
				['i', 'steady_seconds', `${seconds}`],
				['s', 'preset', 'low'],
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

/** Starts the app once and gives its log when the windows have ended. */
async function runOnce(driver, form, logFile) {
	await driver.start(PROBE_SECONDS + FORMS.indexOf(form));
	const deadline = Date.now() + RUN_LIMIT_MS;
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
		if (reason) throw new Error(reason);
		await sleep(2000);
		const { whole, more } = await driver.read();
		text = whole ?? `${text}${more}\n`;
		if (logFile) writeFileSync(logFile, text);
	}
	return text;
}

/** The objects that the log's lines of one kind hold. */
const linesOf = (text, marker) =>
	text
		.split('\n')
		.filter((line) => line.includes(marker))
		.map((line) => JSON.parse(line.slice(line.indexOf(marker) + marker.length)));

/** Each value over the mean of its two neighbours, for the places that `from` and `step` give. */
function overNeighbours(values, from, step, reach) {
	const out = [];
	for (let at = from; at + reach < values.length; at += step)
		out.push((2 * values[at]) / (values[at - reach] + values[at + reach]));
	return out;
}

/** What the windows of one log say about a form. */
function readWindows(text, form) {
	const result = parseMarkerFromLog(text, 'NULL3D_CREEK_STEADY');
	const [drawn] = linesOf(text, 'NULL3D_BLEND_SHADERS ');
	const windows = linesOf(text, WINDOW);
	const [before, after = ''] = text.split(PLANNED);
	const problems = [];
	const expect = (name, actual, wanted) => {
		if (actual !== wanted) problems.push(`${name} is ${String(actual)}, not ${String(wanted)}`);
	};
	expect('the canvas', `${result.view.canvasWidth}x${result.view.canvasHeight}`, sizeOf(CANVAS));
	expect('the GPU path', result.capabilities.tier, 'webgpu');
	expect('the preset', result.mode.preset, 'low');
	expect('the start options', result.urlOptions, 'render-scale=1&still-route');
	expect('the camera movement', result.camera.delta, 0);
	expect('the page hidden', result.view.hidden, false);
	expect('the form', drawn?.form, form.name);
	expect('the number of windows', windows.length, WINDOWS);
	expect('the planned error in the log', after.includes(ERROR_LINE), true);
	expect('an error before it', before.includes(ERROR_LINE), false);
	const plainDraws = windows.filter(({ second }) => !second).map(({ drawCalls }) => drawCalls);
	const fewest = Math.min(...plainDraws.map(({ min }) => min));
	const most = Math.max(...plainDraws.map(({ max }) => max));
	const usual = plainDraws.reduce((sum, { mean }) => sum + mean, 0) / plainDraws.length;
	for (const { n, second, swapped, outside, gpu, skippedDraws, drawCalls } of windows) {
		expect(`window ${n} with the second set`, second, n % 2 === 1);
		expect(`window ${n} with swapped pipelines`, swapped > 0, true);
		expect(`window ${n} with passes of the light maps`, outside > 0, true);
		expect(`window ${n} with GPU times`, gpu?.count > 0, true);
		expect(`draws that window ${n} skipped`, skippedDraws, 0);
		const whole =
			drawCalls.min >= fewest &&
			drawCalls.max <= most &&
			Math.abs(drawCalls.mean / usual - 1) <= SAME_DRAWS;
		expect(`window ${n} with the draw calls of the plain windows`, whole, true);
	}
	if (problems.length > 0) throw new Error(`the session does not count: ${problems.join('; ')}`);
	return { drawn, windows, userAgent: result.userAgent };
}

const median = (values) => {
	const sorted = values.toSorted((a, b) => a - b);
	const half = sorted.length >> 1;
	return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
const listed = (ratios) => ratios.map((ratio) => ratio.toFixed(3)).join(' ');

/** Adds one log's windows to the output file and prints every pass, so that nothing is picked. */
function record(text, form, session, out, appSha256) {
	const { drawn, windows, userAgent } = readWindows(text, form);
	const gpu = windows.map((window) => window.gpu.mean);
	const pairs = overNeighbours(gpu, 1, 2, 1);
	const plain = overNeighbours(gpu, 2, 2, 2);
	// Frames come in kinds that take turns, so their median jumps between the kinds and the mean does not.
	console.log(`mean GPU ms of each window: ${gpu.map((ms) => ms.toFixed(2)).join(' ')}`);
	console.log(`${form.name} over plain: median ${median(pairs).toFixed(3)} of ${listed(pairs)}`);
	console.log(`plain over plain: median ${median(plain).toFixed(3)} of ${listed(plain)}`);
	for (const name of Object.keys(windows[0].passes)) {
		const each = windows.map((window) => window.passes[name] ?? Number.NaN);
		const ratio = median(overNeighbours(each, 1, 2, 1));
		console.log(`  ${name.padEnd(24)} ${median(each).toFixed(3)} ms, ${ratio.toFixed(3)}`);
	}
	const { sessions } = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { sessions: [] };
	sessions.push({ session, form: form.name, appSha256, userAgent, drawn, pairs, plain, windows });
	writeJson(out, { sessions });
}

const app = option('--app') && resolve(option('--app'));
const formNamed = () => {
	const form = FORMS.find(({ name }) => name === option('--form'));
	if (!form) throw new Error(`--form is one of ${FORMS.map(({ name }) => name).join(', ')}`);
	return form;
};
if (option('--pack')) pack(resolve(option('--pack')), app);
else if (process.argv.includes('--upload')) {
	const credentials = readCredentials();
	const { appUrl } = await uploadApp(credentials, 'blend-cost.apk', readFileSync(app), {
		redact: makeRedactor(credentials),
	});
	console.log(appUrl);
} else if (option('--read')) {
	const from = resolve(option('--read'));
	record(readFileSync(from, 'utf8'), formNamed(), basename(from), resolve(option('--out')), null);
} else {
	const form = formNamed();
	const logs = option('--logs');
	if (logs) mkdirSync(resolve(logs), { recursive: true });
	const serial = option('--serial');
	const driver = serial
		? adbDriver(serial, app)
		: cloudDriver(option('--device'), option('--os-version'), option('--app-url'));
	// A caller's time limit must not leave the phone taken.
	process.once('SIGTERM', async () => {
		await driver.close().catch(() => {});
		process.exit(143);
	});
	try {
		await driver.open();
		console.log(`session ${driver.name}`);
		const text = await runOnce(
			driver,
			form,
			logs && resolve(logs, `${driver.name}-pairs-${form.name}.log`),
		);
		record(text, form, driver.name, resolve(option('--out')), sha256(readFileSync(app)));
	} finally {
		// The result is saved by now, so a phone that does not answer the close takes nothing away.
		await driver
			.close()
			.catch((error) => console.error(`the session did not close: ${error.message}`));
	}
}
