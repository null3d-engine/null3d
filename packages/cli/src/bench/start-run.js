// One cold start of a page under a profile: a new browser with an empty profile, so no cache, stored
// pipeline list or compiled code helps the start. The tool drives it through Chrome's debugging
// protocol, which reaches the page's workers too. Each worker, and each worker that one starts,
// waits at its start until the profile's limits apply to it. Then the page loads, and the tool reads
// the engine's readiness marks from the canvas until the start ends, with every request of the page
// and its workers.
import {
	DevTools,
	evaluate,
	freePort,
	limitWorkerNetwork,
	prepareWorkers,
	sleep,
} from '../devtools.js';
import { LAST_MARKS, markAttribute, START_MARKS } from './marks.js';
import { DESKTOP_WINDOW, NETWORKS } from './profiles.js';
import { NETWORK_EVENTS, RequestLog, summarizeRequests } from './requests.js';

/** @import { Browser } from 'playwright-core' */
/** @import { StartMark } from './marks.js' */
/** @import { StartProfile } from './profiles.js' */
/** @import { RequestRecord, RequestSummary } from './requests.js' */

/**
 * A pipeline list that the engine stored in the page's localStorage: the facts it depends on, and
 * how many pipelines of each kind it names.
 *
 * @typedef {object} PipelineList
 * @property {string} key The storage key, `null3d.pipelines:` and the sketch's address.
 * @property {string | null} conditions The facts that the list depends on, as the engine stores
 *   them: its version, GPU path, fixed shader bits, preset and canvas format.
 * @property {number} words The list's length in numbers.
 * @property {number} render The render pipelines that it names.
 * @property {number} compute The compute pipelines that it names.
 */

/**
 * What the page saw of the device, which the engine reads to choose its preset and job workers.
 *
 * @typedef {object} DeviceFacts
 * @property {boolean} coarsePointer True when `(pointer: coarse)` matches.
 * @property {[number, number]} screen The screen's size in CSS pixels.
 * @property {number} devicePixelRatio
 * @property {number} processors What `navigator.hardwareConcurrency` reports.
 * @property {number | null} memoryGB What `navigator.deviceMemory` reports.
 */

/**
 * The page's own navigation times, in milliseconds from its navigation.
 *
 * @typedef {object} NavigationTimes
 * @property {number} responseEnd The page's HTML arrived.
 * @property {number} domContentLoaded
 * @property {number} load
 */

/**
 * One cold start, or as much of it as the page reached.
 *
 * @typedef {object} StartRun
 * @property {boolean} ok True when the engine drew its first frame.
 * @property {string} [error] Why the start failed.
 * @property {Partial<Record<StartMark, number>>} marks Each mark that the canvas holds, in
 *   milliseconds from the page's navigation, as the canvas gives it.
 * @property {StartMark[]} order The marks that the canvas holds, from the earliest.
 * @property {StartMark[]} missing The marks that the canvas did not hold when the run ended.
 * @property {Partial<Record<StartMark, number>>} performanceMarks The start's marks on the page's
 *   performance timeline, at full precision: the marks after the newest engine-start mark.
 * @property {number | null} pipelines The first frame's pipeline count from the canvas, or null.
 * @property {PipelineList[]} pipelineLists
 * @property {NavigationTimes | null} navigation
 * @property {DeviceFacts | null} device
 * @property {WorkerLimits} workers How the profile's limits reached the workers.
 * @property {RequestSummary} totals
 * @property {RequestRecord[]} requests
 * @property {number} wallMs The run's time on this computer's clock, from navigation to its end.
 */

/**
 * The workers that the run attached to, and how many of them took the profile's CPU slowdown and
 * its network limits. A profile without a slowdown or a limit sets none.
 *
 * @typedef {object} WorkerLimits
 * @property {number} attached
 * @property {number} cpuSlowed
 * @property {string} [cpuRefused] Why a worker refused the CPU slowdown, when one did.
 * @property {number} networkLimited
 * @property {string} [networkRefused] Why a worker refused the network limits, when one did.
 */

/** How often the tool reads the canvas. Each read runs a little script on the page's thread. */
const POLL_MS = 250;

/** How long the tool waits after the start's last mark for requests still running to end. */
const SETTLE_MS = 2000;

/** The pipeline list's storage key in localStorage, before the sketch's address. */
const PIPELINE_KEY = 'null3d.pipelines:';

/** The ops of the commands of a pipeline list, and how many numbers each takes with its op. */
export const PIPELINE_COMMANDS = /** @type {const} */ ({
	render: { op: 7, words: 10 },
	compute: { op: 8, words: 3 },
});

/**
 * How many render and compute pipelines a stored list names. A list that holds anything else
 * counts up to that point.
 *
 * @param {readonly unknown[]} list
 * @returns {{ render: number, compute: number }}
 */
export function countPipelines(list) {
	const counts = { render: 0, compute: 0 };
	for (let at = 0; at < list.length; ) {
		const kind =
			list[at] === PIPELINE_COMMANDS.render.op
				? 'render'
				: list[at] === PIPELINE_COMMANDS.compute.op
					? 'compute'
					: undefined;
		if (!kind || at + PIPELINE_COMMANDS[kind].words > list.length) break;
		counts[kind]++;
		at += PIPELINE_COMMANDS[kind].words;
	}
	return counts;
}

/**
 * The script that reads the canvas's marks: each `data-null3d-` attribute of the engine's canvas,
 * by its name after that prefix, as text. Null while no canvas holds the engine's first mark.
 */
const READ_MARKS = `(() => {
	const canvas = document.querySelector('canvas[${markAttribute(START_MARKS[0])}]');
	if (!canvas) return null;
	const marks = {};
	for (const name of canvas.getAttributeNames())
		if (name.startsWith('data-null3d-')) marks[name.slice(12)] = canvas.getAttribute(name);
	return marks;
})()`;

/** The script that reads the page's clock, navigation times, device and pipeline lists. */
const READ_PAGE = `(() => {
	const navigation = performance.getEntriesByType('navigation')[0];
	const lists = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (!key || !key.startsWith('${PIPELINE_KEY}')) continue;
		try {
			const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
			lists.push({
				key,
				conditions: typeof stored?.conditions === 'string' ? stored.conditions : null,
				list: Array.isArray(stored?.list) ? stored.list : [],
			});
		} catch {
			lists.push({ key, conditions: null, list: [] });
		}
	}
	const entries = performance.getEntriesByType('mark').filter((mark) => mark.name.startsWith('null3d-'));
	const start = entries.findLastIndex((mark) => mark.name === 'null3d-${START_MARKS[0]}');
	const performanceMarks = {};
	for (const mark of entries.slice(Math.max(0, start))) performanceMarks[mark.name.slice(7)] = mark.startTime;
	return {
		timeOrigin: performance.timeOrigin,
		performanceMarks,
		navigation: navigation && {
			responseEnd: navigation.responseEnd,
			domContentLoaded: navigation.domContentLoadedEventEnd,
			load: navigation.loadEventEnd,
		},
		device: {
			coarsePointer: matchMedia('(pointer: coarse)').matches,
			screen: [screen.width, screen.height],
			devicePixelRatio,
			processors: navigator.hardwareConcurrency,
			memoryGB: navigator.deviceMemory ?? null,
		},
		lists,
	};
})()`;

/**
 * The marks of the canvas's text: each start mark's time, and the pipeline count.
 *
 * @param {Record<string, string>} attributes The canvas's `data-null3d-` attributes, by name after
 *   that prefix.
 */
export function readMarks(attributes) {
	/** @type {Partial<Record<StartMark, number>>} */
	const marks = {};
	for (const name of START_MARKS) {
		const text = attributes[name];
		const ms = text === undefined ? Number.NaN : Number(text);
		if (Number.isFinite(ms)) marks[name] = ms;
	}
	const count = attributes['pipelines-count'];
	const order = /** @type {StartMark[]} */ (Object.keys(marks)).sort(
		(a, b) =>
			/** @type {number} */ (marks[a]) - /** @type {number} */ (marks[b]) ||
			START_MARKS.indexOf(a) - START_MARKS.indexOf(b),
	);
	return {
		marks,
		order,
		missing: START_MARKS.filter((name) => marks[name] === undefined),
		pipelines: count !== undefined && /^\d+$/.test(count) ? Number(count) : null,
	};
}

/**
 * The text of an exception or console call that the protocol reports.
 *
 * @param {{ exceptionDetails?: { text?: string, exception?: { description?: string } }, args?: { value?: unknown, description?: string }[] }} params
 */
function loggedText(params) {
	if (params.exceptionDetails)
		return (
			params.exceptionDetails.exception?.description ?? params.exceptionDetails.text ?? 'an error'
		);
	return (params.args ?? []).map((arg) => String(arg.value ?? arg.description ?? '')).join(' ');
}

/**
 * Applies a profile to a page's session: its window or phone, its CPU slowdown and its network.
 *
 * @param {DevTools} devtools
 * @param {string} page
 * @param {StartProfile} profile
 */
async function applyProfile(devtools, page, { phone, cpu, network }) {
	const [width, height] = DESKTOP_WINDOW;
	await devtools.send(
		'Emulation.setDeviceMetricsOverride',
		phone
			? {
					width: phone.width,
					height: phone.height,
					deviceScaleFactor: phone.deviceScaleFactor,
					mobile: true,
					screenWidth: phone.width,
					screenHeight: phone.height,
				}
			: {
					width,
					height,
					deviceScaleFactor: 1,
					mobile: false,
					screenWidth: width,
					screenHeight: height,
				},
		page,
	);
	if (phone) {
		await devtools.send(
			'Emulation.setTouchEmulationEnabled',
			{ enabled: true, maxTouchPoints: 5 },
			page,
		);
		await devtools.send(
			'Emulation.setHardwareConcurrencyOverride',
			{ hardwareConcurrency: phone.processors },
			page,
		);
	}
	if (cpu !== 1) await devtools.send('Emulation.setCPUThrottlingRate', { rate: cpu }, page);
	if (network !== 'full')
		await devtools.send('Network.emulateNetworkConditions', NETWORKS[network].conditions, page);
}

/** An error's message, or the thrown value as text. */
const messageOf = (/** @type {unknown} */ error) =>
	error instanceof Error ? error.message : String(error);

/**
 * Times one cold start of `url` under `profile`, in a new browser that `launch` starts with the
 * debugging port it is given. The start ends when the canvas holds the first frame's and the
 * resident textures' marks, or when `timeoutMs` runs out. A page that throws before the engine's
 * first mark fails at once.
 *
 * @param {object} options
 * @param {(debuggingPort: number) => Promise<Browser>} options.launch
 * @param {string} options.url
 * @param {StartProfile} options.profile
 * @param {number} options.timeoutMs
 * @returns {Promise<{ run: StartRun, errors: string[], warnings: string[] }>}
 */
export async function timeStart({ launch, url, profile, timeoutMs }) {
	const port = await freePort();
	const browser = await launch(port);
	/** @type {Set<string>} */
	const errors = new Set();
	/** @type {Set<string>} */
	const warnings = new Set();
	/** @type {WorkerLimits} */
	const workers = { attached: 0, cpuSlowed: 0, networkLimited: 0 };
	const { conditions } = NETWORKS[profile.network];
	const devtools = await DevTools.connect(port);
	try {
		// A project's preview can serve HTTPS with a local certificate, which the other commands
		// accept too.
		await devtools.send('Security.setIgnoreCertificateErrors', { ignore: true });
		const { targetId } = /** @type {{ targetId: string }} */ (
			await devtools.send('Target.createTarget', { url: 'about:blank' })
		);
		const { sessionId: page } = /** @type {{ sessionId: string }} */ (
			await devtools.send('Target.attachToTarget', { targetId, flatten: true })
		);
		const log = new RequestLog(page);
		for (const method of NETWORK_EVENTS)
			devtools.on(method, (params, session) =>
				log.read(
					method,
					/** @type {import('./requests.js').NetworkEvent} */ (params),
					session ?? '',
				),
			);
		/** @type {string | undefined} */
		let thrown;
		devtools.on('Runtime.exceptionThrown', (params, session) => {
			const text = loggedText(/** @type {never} */ (params));
			errors.add(text);
			if (session === page) thrown ??= text;
		});
		devtools.on('Runtime.consoleAPICalled', (params) => {
			const { type } = /** @type {{ type: string }} */ (params);
			if (type === 'error') errors.add(loggedText(/** @type {never} */ (params)));
			else if (type === 'warning') warnings.add(loggedText(/** @type {never} */ (params)));
		});
		await devtools.send('Runtime.enable', {}, page);
		await devtools.send('Network.enable', {}, page);
		await applyProfile(devtools, page, profile);
		await prepareWorkers(devtools, page, async (sessionId) => {
			workers.attached++;
			await devtools.send('Runtime.enable', {}, sessionId);
			await devtools.send('Network.enable', {}, sessionId);
			if (profile.network !== 'full')
				await limitWorkerNetwork(devtools, sessionId, conditions).then(
					() => workers.networkLimited++,
					(error) => {
						workers.networkRefused ??= messageOf(error);
					},
				);
			// Chrome refuses the slowdown in a worker today. The run asks each worker, so the record
			// shows where a browser takes it.
			if (profile.cpu !== 1)
				await devtools
					.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu }, sessionId)
					.then(
						() => workers.cpuSlowed++,
						(error) => {
							workers.cpuRefused ??= messageOf(error);
						},
					);
		});
		const started = Date.now();
		const deadline = started + timeoutMs;
		await devtools.send('Page.navigate', { url }, page);
		/** @type {Record<string, string> | null} */
		let attributes = null;
		/** @type {string | undefined} */
		let error;
		for (;;) {
			// A page that navigates has nothing to read for a moment.
			attributes = await evaluate(devtools, page, READ_MARKS).catch(() => attributes);
			if (attributes && LAST_MARKS.every((name) => attributes?.[name] !== undefined)) break;
			if (thrown !== undefined && !attributes) {
				error = `the page threw before the engine started: ${thrown}`;
				break;
			}
			if (Date.now() > deadline) {
				// A start that drew its first frame but kept textures waiting lists the mark as missing.
				if (!attributes) error = `the page did not start the engine within ${timeoutMs / 1000} s`;
				else if (attributes['first-frame'] === undefined)
					error = `the engine drew no first frame within ${timeoutMs / 1000} s`;
				break;
			}
			await sleep(POLL_MS);
		}
		const settle = Date.now() + SETTLE_MS;
		while (log.running > 0 && Date.now() < settle) await sleep(100);
		const wallMs = Date.now() - started;
		const facts = await evaluate(devtools, page, READ_PAGE).catch(() => null);
		const read = readMarks(attributes ?? {});
		const requests = log.records(
			/** @type {{ timeOrigin?: number } | null} */ (facts)?.timeOrigin ?? started,
		);
		const first = read.marks['first-frame'] ?? null;
		const pageFacts =
			/** @type {{ performanceMarks?: Partial<Record<StartMark, number>>, navigation?: NavigationTimes, device?: DeviceFacts, lists?: { key: string, conditions: string | null, list: unknown[] }[] } | null} */ (
				facts
			);
		/** @type {StartRun} */
		const run = {
			ok: error === undefined,
			...(error !== undefined && { error }),
			...read,
			performanceMarks: pageFacts?.performanceMarks ?? {},
			pipelineLists: (pageFacts?.lists ?? []).map(({ key, conditions, list }) => ({
				key,
				conditions,
				words: list.length,
				...countPipelines(list),
			})),
			navigation: pageFacts?.navigation ?? null,
			device: pageFacts?.device ?? null,
			workers,
			totals: summarizeRequests(requests, first),
			requests,
			wallMs,
		};
		return { run, errors: [...errors], warnings: [...warnings] };
	} finally {
		devtools.close();
		await browser.close();
	}
}
