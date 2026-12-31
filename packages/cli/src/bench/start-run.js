// One cold start of a page under a profile: a new browser with an empty profile, so no cache, stored
// pipeline list or compiled code helps the start. The tool drives it through Chrome's debugging
// protocol, which reaches the page's workers too. Each worker, and each worker that one starts,
// waits at its start until the profile's limits apply to it. Then the page loads, and the tool reads
// the engine's readiness marks from the canvas until the start ends, with every request of the page
// and its workers.
import { DevTools, evaluate, freePort, sleep } from '../devtools.js';
import { LAST_MARKS, markAttribute, START_MARKS } from './marks.js';
import { applyProfile } from './profiles.js';
import { NETWORK_EVENTS, RequestLog, summarizeRequests, waitForNetworkQuiet } from './requests.js';
import { COUNT_SHADER_TEXT, READ_SHADER_TEXT, sumShaderText } from './shader-text.js';

/** @import { Browser } from 'playwright-core' */
/** @import { StartMark } from './marks.js' */
/** @import { StartProfile, WorkerLimits } from './profiles.js' */
/** @import { RequestRecord, RequestSummary } from './requests.js' */
/** @import { ShaderText } from './shader-text.js' */

/**
 * A pipeline list that the engine stored in the page's localStorage: the facts it depends on, and
 * how many pipelines of each kind it names.
 *
 * @typedef {object} PipelineList
 * @property {string} key The storage key, `null3d.pipelines:` and the sketch's address.
 * @property {string | null} conditions The facts that the list depends on, as the engine stores
 *   them: its version, GPU path, fixed shader bits, preset and canvas format.
 * @property {number} commands The commands that the list names.
 * @property {number} render The render pipelines that it names.
 * @property {number} compute The compute pipelines that it names.
 */

/**
 * A stored pipeline list as the page holds it, before the tool counts its pipelines.
 *
 * @typedef {object} StoredList
 * @property {string} key
 * @property {string | null} conditions
 * @property {{ commands: unknown[] } | null} list
 */

/**
 * What the page saw of the device, which the engine reads to choose its preset, its job workers and
 * its texture formats.
 *
 * @typedef {object} DeviceFacts
 * @property {boolean} coarsePointer True when `(pointer: coarse)` matches.
 * @property {[number, number]} screen The screen's size in CSS pixels.
 * @property {number} devicePixelRatio
 * @property {number} processors What `navigator.hardwareConcurrency` reports.
 * @property {number | null} memoryGB What `navigator.deviceMemory` reports.
 * @property {string[] | null} textureCompression The compressed texture families that the GPU's
 *   WebGPU adapter offers, such as `astc`, `bc` and `etc2`, which a profile cannot change. Null
 *   without WebGPU.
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
 * @property {number | null} listedPipelines The pipelines of the stored list that the canvas's count
 *   describes: the list whose count equals the canvas's, otherwise the largest list. Null without a
 *   list.
 * @property {boolean | null} pipelinesAgree True when the canvas's count equals a stored list's. The
 *   engine counts the same pipelines in both, so false is a fault in it. Null without both.
 * @property {ShaderText | null} shaderText The shader text that the page and its workers handed to
 *   the browser until the run ended, or null where none was read.
 * @property {boolean} mayReuseShaders True when an earlier run of the command under the same profile
 *   built the same shaders. On a Mac, the GPU driver keeps them in a cache outside the browser's
 *   profile, so such a run can build its pipelines faster than a first visit. False does not make a
 *   run cold, since an earlier command or another tool can have filled that cache.
 * @property {NavigationTimes | null} navigation
 * @property {DeviceFacts | null} device
 * @property {WorkerLimits} workers How the profile's limits reached the workers.
 * @property {RequestSummary} totals
 * @property {RequestRecord[]} requests
 * @property {number} wallMs The run's time on this computer's clock, from navigation to its end.
 */

/** How often the tool reads the canvas. Each read runs a little script on the page's thread. */
const POLL_MS = 250;

/**
 * The longest the tool waits for the page's network to settle after the last mark and the page's
 * own facts: no request running, and none started for the quiet time. A lazy request can start
 * after the last mark, such as the calibration's module during play, so the wait follows it to its
 * answer rather than reading the log mid-flight. A network that has not settled by this limit fails
 * the run, naming the request that stayed running.
 */
const SETTLE_MS = 30_000;

/** How long the network stays quiet, with nothing running and no new request, before the log is read. */
const SETTLE_QUIET_MS = 250;

/** The pipeline list's storage key in localStorage, before the sketch's address. */
export const PIPELINE_KEY = 'null3d.pipelines:';

/** The ops of the create commands of a pipeline list. */
export const PIPELINE_COMMANDS = /** @type {const} */ ({
	render: { op: 7 },
	compute: { op: 8 },
});

/**
 * How many render and compute pipelines a stored list names. A list that holds anything else
 * counts up to that point.
 *
 * @param {{ commands?: readonly unknown[] } | null} list
 * @returns {{ render: number, compute: number }}
 */
export function countPipelines(list) {
	const counts = { render: 0, compute: 0 };
	const commands = Array.isArray(list?.commands) ? list.commands : [];
	for (const entry of commands) {
		const command = /** @type {{ op?: unknown }} */ (entry);
		const kind =
			command?.op === PIPELINE_COMMANDS.render.op
				? 'render'
				: command?.op === PIPELINE_COMMANDS.compute.op
					? 'compute'
					: undefined;
		if (!kind) break;
		counts[kind]++;
	}
	return counts;
}

/**
 * The stored pipeline lists in `storage`: each entry whose key starts with `prefix`. The page runs
 * this function's own text, so it names nothing outside itself.
 *
 * @param {Pick<Storage, 'length' | 'key' | 'getItem'>} storage
 * @param {string} prefix
 * @returns {StoredList[]}
 */
export function readStoredLists(storage, prefix) {
	const lists = [];
	for (let i = 0; i < storage.length; i++) {
		const key = storage.key(i);
		if (!key?.startsWith(prefix)) continue;
		try {
			const stored = JSON.parse(storage.getItem(key) ?? 'null');
			const list =
				typeof stored?.list === 'object' &&
				stored?.list !== null &&
				Array.isArray(stored.list.commands)
					? stored.list
					: null;
			lists.push({
				key,
				conditions: typeof stored?.conditions === 'string' ? stored.conditions : null,
				list,
			});
		} catch {
			lists.push({ key, conditions: null, list: null });
		}
	}
	return lists;
}

/**
 * The GPU path and preset of a stored list's conditions, as the engine writes them: the GPU path,
 * fixed shader bits, preset and canvas format. Null for conditions of another shape.
 *
 * @param {string | null} conditions
 * @returns {{ tier: string, preset: string } | null}
 */
export function listConditions(conditions) {
	try {
		const [tier, , preset] = JSON.parse(conditions ?? 'null') ?? [];
		return typeof tier === 'string' && typeof preset === 'string' ? { tier, preset } : null;
	} catch {
		return null;
	}
}

/**
 * The stored list's pipelines that a canvas's count describes, and whether the two agree. With
 * several lists, the list whose count equals the canvas's counts, otherwise the largest.
 *
 * @param {number | null} canvas
 * @param {readonly { render: number, compute: number }[]} lists
 * @returns {{ listedPipelines: number | null, pipelinesAgree: boolean | null }}
 */
export function comparePipelines(canvas, lists) {
	const counts = lists.map((list) => list.render + list.compute);
	if (counts.length === 0) return { listedPipelines: null, pipelinesAgree: null };
	const agree = canvas !== null && counts.includes(canvas);
	return {
		listedPipelines: agree ? canvas : Math.max(...counts),
		pipelinesAgree: canvas === null ? null : agree,
	};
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

/**
 * The script that reads the page's clock, navigation times, device and pipeline lists. It asks the
 * GPU for a WebGPU adapter only after the start, to read which texture families it offers.
 */
const READ_PAGE = `(async () => {
	const navigation = performance.getEntriesByType('navigation')[0];
	const lists = (${readStoredLists})(localStorage, ${JSON.stringify(PIPELINE_KEY)});
	const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
	const textureCompression = adapter
		? ['astc', 'bc', 'etc2'].filter((family) => adapter.features.has('texture-compression-' + family))
		: null;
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
			textureCompression,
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

/** How many browsers a run starts before it gives up on one that does not answer. */
const BROWSER_TRIES = 2;

/**
 * Starts a browser with `launch` on a free debugging port, and connects to it. A browser that does
 * not answer on its port, as when another program took the port first, closes, and a second one
 * starts on another port.
 *
 * @param {(debuggingPort: number) => Promise<Pick<Browser, 'close'>>} launch
 * @param {number} [connectMs] How long each browser has to answer; the client's own wait when
 *   left out.
 * @returns {Promise<{ browser: Pick<Browser, 'close'>, devtools: DevTools }>}
 */
export async function openBrowser(launch, connectMs) {
	for (let attempt = 1; ; attempt++) {
		const port = await freePort();
		const browser = await launch(port);
		try {
			return { browser, devtools: await DevTools.connect(port, connectMs) };
		} catch (error) {
			await browser.close();
			if (attempt >= BROWSER_TRIES) throw error;
		}
	}
}

/**
 * A run that never loaded its page.
 *
 * @param {string} error
 * @param {boolean} mayReuseShaders
 * @returns {StartRun}
 */
function unstartedRun(error, mayReuseShaders) {
	return {
		ok: false,
		error,
		...readMarks({}),
		performanceMarks: {},
		pipelineLists: [],
		...comparePipelines(null, []),
		shaderText: null,
		mayReuseShaders,
		navigation: null,
		device: null,
		workers: { attached: 0, cpuSlowed: 0, networkLimited: 0 },
		totals: summarizeRequests([], null),
		requests: [],
		wallMs: 0,
	};
}

/**
 * Times one cold start of `url` under `profile`, in a new browser that `launch` starts with the
 * debugging port it is given. The start ends when the canvas holds the first frame's and the
 * resident textures' marks, or when `timeoutMs` runs out. A page that throws before the engine's
 * first mark fails at once, and so does a run whose browser never answers.
 *
 * @param {object} options
 * @param {(debuggingPort: number) => Promise<Browser>} options.launch
 * @param {string} options.url
 * @param {StartProfile} options.profile
 * @param {number} options.timeoutMs
 * @param {boolean} options.mayReuseShaders True when an earlier run under the profile built the
 *   same shaders.
 * @returns {Promise<{ run: StartRun, errors: string[], warnings: string[] }>}
 */
export async function timeStart({ launch, url, profile, timeoutMs, mayReuseShaders }) {
	/** @type {Set<string>} */
	const errors = new Set();
	/** @type {Set<string>} */
	const warnings = new Set();
	/** @type {Awaited<ReturnType<typeof openBrowser>>} */
	let opened;
	try {
		opened = await openBrowser(launch);
	} catch (error) {
		return {
			run: unstartedRun(
				`the browser did not start: ${error instanceof Error ? error.message : String(error)}`,
				mayReuseShaders,
			),
			errors: [],
			warnings: [],
		};
	}
	const { browser, devtools } = opened;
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
		await devtools.send('Page.enable', {}, page);
		await devtools.send(
			'Page.addScriptToEvaluateOnNewDocument',
			{ source: COUNT_SHADER_TEXT },
			page,
		);
		/** @type {string[]} */
		const threads = [page];
		// Each worker reports its errors, its requests and its shader text.
		const { workers } = await applyProfile(devtools, page, profile, {
			setupWorker: async (sessionId) => {
				await devtools.send('Runtime.enable', {}, sessionId);
				await devtools.send('Network.enable', {}, sessionId);
				await devtools.send('Runtime.evaluate', { expression: COUNT_SHADER_TEXT }, sessionId);
				threads.push(sessionId);
			},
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
		// The page's own facts take a moment to read on a slow device, and a lazy request can start
		// during that read, such as the calibration's module during play. Read them first, then wait
		// until the network settles: nothing running and no request started for the quiet time. The
		// wait follows a late request to its answer, and its limit fails the run rather than reading
		// the request mid-flight.
		const facts = await evaluate(devtools, page, READ_PAGE, { awaitPromise: true }).catch(
			() => null,
		);
		const shaderText = sumShaderText(
			await Promise.all(
				// A worker that has ended has nothing to read.
				threads.map((session) => evaluate(devtools, session, READ_SHADER_TEXT).catch(() => null)),
			),
		);
		const settled = await waitForNetworkQuiet(log, {
			quietMs: SETTLE_QUIET_MS,
			maxMs: SETTLE_MS,
		});
		if (!settled) {
			const waiting = log.awaitingUrls;
			error ??=
				waiting.length > 0
					? `the page's network did not settle within ${SETTLE_MS / 1000} s: no answer yet from ${waiting.join(', ')}`
					: `the page's network did not settle within ${SETTLE_MS / 1000} s: ${log.count} requests started and the network never went quiet`;
		}
		const wallMs = Date.now() - started;
		const read = readMarks(attributes ?? {});
		const requests = log.records(
			/** @type {{ timeOrigin?: number } | null} */ (facts)?.timeOrigin ?? started,
		);
		const first = read.marks['first-frame'] ?? null;
		const pageFacts =
			/** @type {{ performanceMarks?: Partial<Record<StartMark, number>>, navigation?: NavigationTimes, device?: DeviceFacts, lists?: StoredList[] } | null} */ (
				facts
			);
		/** @type {PipelineList[]} */
		const pipelineLists = (pageFacts?.lists ?? []).map(({ key, conditions, list }) => ({
			key,
			conditions,
			commands: list?.commands.length ?? 0,
			...countPipelines(list),
		}));
		/** @type {StartRun} */
		const run = {
			ok: error === undefined,
			...(error !== undefined && { error }),
			...read,
			performanceMarks: pageFacts?.performanceMarks ?? {},
			pipelineLists,
			...comparePipelines(read.pipelines, pipelineLists),
			shaderText,
			mayReuseShaders,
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
