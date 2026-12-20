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
//       --device <name> --os-version <v> --form <name> [--preset low|high] --out <file.json>
//       [--logs <folder>]
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --app <out.apk> --serial <adb serial>
//       --form <name> [--preset low|high] --out <file.json> [--logs <folder>]
//   node bench/native-h2/creek-frame/web/blend-cost.mjs --read <phone log> --form <name>
//       [--preset low|high] --out <file.json>
//
// The form "repair" measures the engine's own repair of the blend. The engine's shaders then read two
// levels, and the second set holds each text from before the engine's edit. "repair-control" gives both
// sets that text. The other forms switch the engine's repair off.
//
// The last digit of the seconds that a start asks for names the form. The output file grows with each
// session. --read takes the windows from a log that a session left.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseMarkerFromLog } from '../../runner/lib/marker.mjs';
import { sha256, writeJson } from '../../runner/lib/util.mjs';
import { RAMP, REWRITE } from './blended-reads.mjs';
import {
	linesOf,
	median,
	ON_DEVICE,
	packApp,
	refusalIn,
	runApp,
	uploadLiveApp,
	WATCH_EDITS,
	withPhone,
} from './live-app.mjs';
import { option } from './page.mjs';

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
	{ name: 'repair', engine: true },
	{ name: 'repair-control', engine: true, plain: true },
];

/** The start options of the app: the held camera at its own size, and the engine's repair on or off. */
const OPTIONS = 'render-scale=1&still-route';
const optionsOf = (form) => (form.engine ? OPTIONS : `${OPTIONS}&level-blend=even`);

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
	const edits = (${WATCH_EDITS})(() => globalThis.__null3dHost.now());
	totals.edits = edits.found;
	// The second pipeline of each first one, and what each of the engine's numbered slots holds.
	const seconds = new Map();
	const building = [];
	const names = new Map();
	const drawnOutside = new Set();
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
				if (other) {
					outside++;
					drawnOutside.add(names.get(pipeline));
				}
				return setPipeline.call(pass, (useSecond && other) || pipeline);
			};
			return pass;
		};
		return encoder;
	};
	const addSecond = (device, descriptor, pipeline) => {
		const { vertex: first, fragment: last } = descriptor;
		const changedLast = modules.get(last?.module);
		// A vertex shader can read a height map, so the engine's own forms change it too.
		const changedFirst = form.engine && modules.get(first.module);
		if (!changedFirst && !changedLast) return pipeline;
		const vertex = { ...first, module: changedFirst || first.module };
		const fragment = last && { ...last, module: changedLast ?? last.module };
		const built = device.createRenderPipelineAsync({ ...descriptor, vertex, fragment });
		names.set(pipeline, descriptor.label ?? 'no name');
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
			const plain = edits.plainOf(descriptor.code);
			if (form.engine) {
				if (plain === undefined) return createShaderModule.call(device, descriptor);
				const before = { ...descriptor, code: plain };
				const own = createShaderModule.call(device, form.plain ? before : descriptor);
				modules.set(own, createShaderModule.call(device, before));
				totals.shaders++;
				return own;
			}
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
		drawnOutside.clear();
		let result;
		for (let n = 0; n < ${WINDOWS}; n++) {
			const second = n % 2 === 1;
			// The windows of the form are the odd ones. The engine's repair is the first set of its form.
			useSet(form.engine ? !second : second);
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
		// Where the first pipeline of each pair is: in a slot, drawn without one, or made and never drawn.
		const namesOf = (pipelines) => pipelines.map((pipeline) => names.get(pipeline)).sort();
		const others = namesOf([...seconds.keys()].filter((pipeline) => !inSlots.has(pipeline)));
		totals.inSlots = namesOf([...seconds.keys()].filter((pipeline) => inSlots.has(pipeline)));
		totals.drawnOutside = others.filter((name) => drawnOutside.has(name));
		totals.neverDrawn = others.filter((name) => !drawnOutside.has(name));
		log('info', 'NULL3D_BLEND_SHADERS ' + JSON.stringify(totals));
		// The engine logs a GPU error. A buffer that can be mapped for reading and for writing is not allowed,
		// so it shows that the log hears one.
		log('info', '${PLANNED}');
		gpu.createBuffer({ size: 16, usage: 1 | 2 });
		await new Promise((resolve) => hooks.setTimeout(resolve, 500));
		return result;
	};
	(${ON_DEVICE})(wrapDevice);
})();
`;

/** What the boot script runs in place of its own measurement. */
const CHANGES = [
	[MEASURE, 'const result = await globalThis.__blendWindows(engine, hooks, log);'],
	// The page sends its controls several times a second, which would fill the log.
	[HUD, `${HUD}return;\n`],
];

const sizeOf = ({ width, height }) => `${width}x${height}`;

/** Starts the app once and gives its log when the windows have ended. */
const runOnce = (phone, form, preset, logFile) =>
	runApp(
		phone,
		[
			['z', 'steady_probe', 'true'],
			['i', 'steady_seconds', `${PROBE_SECONDS + FORMS.indexOf(form)}`],
			['s', 'preset', preset],
			['s', 'url_options', optionsOf(form)],
		],
		{
			done: DONE,
			limitMs: RUN_LIMIT_MS,
			logFile,
			planned: PLANNED,
			refuse: (text) => {
				const [, width, height] = text.match(STARTED) ?? [];
				if (width && sizeOf({ width, height }) !== sizeOf(CANVAS))
					return `the app drew at ${width}x${height}, so it did not get the settings of the measurement`;
			},
		},
	);

/** Each value over the mean of its two neighbours, for the places that `from` and `step` give. */
function overNeighbours(values, from, step, reach) {
	const out = [];
	for (let at = from; at + reach < values.length; at += step)
		out.push((2 * values[at]) / (values[at - reach] + values[at + reach]));
	return out;
}

/** What the windows of one log say about a form. */
function readWindows(text, form, preset) {
	// The same rule as while the app runs, so a kept log of a refused session cannot count later.
	const failure = refusalIn(text, PLANNED);
	if (failure)
		throw new Error(`the session does not count: the app reported a failure: ${failure}`);
	const result = parseMarkerFromLog(text, 'NULL3D_CREEK_STEADY');
	const [drawn] = linesOf(text, 'NULL3D_BLEND_SHADERS ');
	const windows = linesOf(text, WINDOW);
	const [, after = ''] = text.split(PLANNED);
	const problems = [];
	const expect = (name, actual, wanted) => {
		if (actual !== wanted) problems.push(`${name} is ${String(actual)}, not ${String(wanted)}`);
	};
	expect('the canvas', `${result.view.canvasWidth}x${result.view.canvasHeight}`, sizeOf(CANVAS));
	expect('the GPU path', result.capabilities.tier, 'webgpu');
	expect('the preset', result.mode.preset, preset);
	// The start check's own answer, which no start option changes.
	expect('the measured level blend', result.capabilities.levelBlend, 'short');
	expect('edited shaders without their first text', drawn?.edits.unpaired, 0);
	expect('the engine edits shaders', drawn?.edits.changed > 0, form.engine === true);
	expect('the start options', result.urlOptions, optionsOf(form));
	expect('the camera movement', result.camera.delta, 0);
	expect('the page hidden', result.view.hidden, false);
	expect('the form', drawn?.form, form.name);
	expect('the number of windows', windows.length, WINDOWS);
	expect('the planned error in the log', after.includes(ERROR_LINE), true);
	const plainDraws = windows.filter(({ second }) => !second).map(({ drawCalls }) => drawCalls);
	const fewest = Math.min(...plainDraws.map(({ min }) => min));
	const most = Math.max(...plainDraws.map(({ max }) => max));
	const usual = plainDraws.reduce((sum, { mean }) => sum + mean, 0) / plainDraws.length;
	expect('swapped pipelines', windows[0]?.swapped > 0, true);
	for (const { n, second, swapped, outside, gpu, skippedDraws, drawCalls } of windows) {
		expect(`window ${n} with the second set`, second, n % 2 === 1);
		// Each window changes the same pipelines, or a cost would stand for some of the shaders alone.
		expect(`the pipelines that window ${n} swapped`, swapped, windows[0].swapped);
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

const listed = (ratios) => ratios.map((ratio) => ratio.toFixed(3)).join(' ');

/** Where the app has the pipelines of a session that have a second one. */
const PLACES = ['inSlots', 'drawnOutside', 'neverDrawn'];

/**
 * Refuses a session of the engine's repair whose pipelines are not in the same places as those of the
 * control of its preset. One that draws an edited pipeline without changing it would cost too little.
 */
function checkPlaces(drawn, form, preset, sessions) {
	if (!form.engine || form.plain) return;
	const control = sessions.findLast(
		(each) => each.form === 'repair-control' && each.preset === preset,
	);
	if (!control) throw new Error(`no control of the preset ${preset} has run yet`);
	for (const place of PLACES)
		if (drawn[place].join() !== control.drawn[place].join())
			throw new Error(
				`the session does not count: its pipelines "${place}" are ${drawn[place].join(', ')}, and those of the control are ${control.drawn[place].join(', ')}`,
			);
}

/** Adds one log's windows to the output file and prints every pass, so that nothing is picked. */
function record(text, form, preset, session, out, appSha256) {
	const { drawn, windows, userAgent } = readWindows(text, form, preset);
	const { sessions } = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { sessions: [] };
	checkPlaces(drawn, form, preset, sessions);
	const gpu = windows.map((window) => window.gpu.mean);
	const pairs = overNeighbours(gpu, 1, 2, 1);
	const plain = overNeighbours(gpu, 2, 2, 2);
	// Frames come in kinds that take turns, so their median jumps between the kinds and the mean does not.
	for (const place of PLACES)
		console.log(`${place}: ${drawn[place].length} pipelines: ${drawn[place].join(', ')}`);
	console.log(`mean GPU ms of each window: ${gpu.map((ms) => ms.toFixed(2)).join(' ')}`);
	console.log(`${form.name} over plain: median ${median(pairs).toFixed(3)} of ${listed(pairs)}`);
	console.log(`plain over plain: median ${median(plain).toFixed(3)} of ${listed(plain)}`);
	for (const name of Object.keys(windows[0].passes)) {
		const each = windows.map((window) => window.passes[name] ?? Number.NaN);
		const ratio = median(overNeighbours(each, 1, 2, 1));
		console.log(`  ${name.padEnd(24)} ${median(each).toFixed(3)} ms, ${ratio.toFixed(3)}`);
	}
	sessions.push({
		session,
		form: form.name,
		preset,
		appSha256,
		userAgent,
		drawn,
		pairs,
		plain,
		windows,
	});
	writeJson(out, { sessions });
}

const app = option('--app') && resolve(option('--app'));
const formNamed = () => {
	const form = FORMS.find(({ name }) => name === option('--form'));
	if (!form) throw new Error(`--form is one of ${FORMS.map(({ name }) => name).join(', ')}`);
	return form;
};
const preset = option('--preset', 'low');
const out = () => resolve(option('--out'));
if (option('--pack')) packApp(resolve(option('--pack')), app, PRELUDE, CHANGES);
else if (process.argv.includes('--upload')) await uploadLiveApp(app, 'blend-cost.apk');
else if (option('--read')) {
	const from = resolve(option('--read'));
	record(readFileSync(from, 'utf8'), formNamed(), preset, basename(from), out(), null);
} else {
	const form = formNamed();
	const logs = option('--logs');
	if (logs) mkdirSync(resolve(logs), { recursive: true });
	await withPhone(app, 'blend cost', async (phone) => {
		const logFile = logs && resolve(logs, `${phone.name}-pairs-${form.name}-${preset}.log`);
		const text = await runOnce(phone, form, preset, logFile);
		record(text, form, preset, phone.name, out(), sha256(readFileSync(app)));
	});
}
