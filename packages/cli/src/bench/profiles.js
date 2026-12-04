// The named networks and device profiles that time a start, in one table for every tool that times
// one: `null3d bench start`, and the repository's `bench:startup` and `bench:staged-load`. The same
// name gives the same conditions in each, so their figures compare, and each tool applies a profile
// through `applyProfile`.
//
// A network gives the rates and the round trip that Chrome's debugging protocol applies to every
// request. A profile adds a CPU slowdown and, for a phone, the screen, touch input and processor
// count that the engine reads to choose its preset and its job workers. Chrome slows the page's
// thread alone, and the computer's GPU does the drawing.
import { limitWorkerNetwork, prepareWorkers } from '../devtools.js';

/** @import { DevTools } from '../devtools.js' */

/**
 * A network's conditions, as `Network.emulateNetworkConditions` takes them: the added round trip in
 * milliseconds, and the rates in bytes a second, -1 for no limit.
 *
 * @typedef {object} NetworkConditions
 * @property {false} offline
 * @property {number} latency
 * @property {number} downloadThroughput
 * @property {number} uploadThroughput
 */

/**
 * A named network.
 *
 * @typedef {object} Network
 * @property {string} label The network as a summary names it, such as `Slow 4G`.
 * @property {NetworkConditions} conditions
 */

/**
 * The phone that a profile makes the page see: its screen in CSS pixels, its device pixel ratio,
 * and the processors that `navigator.hardwareConcurrency` reports. Touch input comes with it, so
 * `(pointer: coarse)` matches.
 *
 * @typedef {object} Phone
 * @property {number} width
 * @property {number} height
 * @property {number} deviceScaleFactor
 * @property {number} processors
 */

/**
 * A named profile of a start.
 *
 * @typedef {object} StartProfile
 * @property {string} label The profile as a summary names it.
 * @property {NetworkName} network
 * @property {number} cpu How many times slower the CPU runs: 1 for its own speed.
 * @property {Phone | null} phone The phone that the page sees, or null for a desktop window.
 */

/**
 * Conditions of a link with a fixed round trip and fixed rates in megabits a second.
 *
 * @param {number} downMbit
 * @param {number} upMbit
 * @param {number} latency
 * @returns {NetworkConditions}
 */
const link = (downMbit, upMbit, latency) => ({
	offline: false,
	latency,
	downloadThroughput: (downMbit * 1_000_000) / 8,
	uploadThroughput: (upMbit * 1_000_000) / 8,
});

/**
 * The named networks. Slow 4G is a little slower than Chrome's profile of that name: a round trip
 * of 562.5 ms, 1.26 Mbit/s down and 0.61 Mbit/s up. The two mobile links add 100 ms to each round
 * trip, and upload at 5 Mbit/s.
 */
export const NETWORKS = /** @type {const} */ ({
	'slow-4g': {
		label: 'Slow 4G',
		conditions: {
			offline: false,
			latency: 562.5,
			downloadThroughput: ((1.4 * 1_000_000) / 8) * 0.9,
			uploadThroughput: ((675 * 1000) / 8) * 0.9,
		},
	},
	'mobile-20': { label: '20 Mbit/s mobile', conditions: link(20, 5, 100) },
	'mobile-10': { label: '10 Mbit/s mobile', conditions: link(10, 5, 100) },
	full: {
		label: 'full speed',
		conditions: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
	},
});

/** @typedef {keyof typeof NETWORKS} NetworkName */

/** The names of the networks, in the table's order. */
export const NETWORK_NAMES = /** @type {NetworkName[]} */ (Object.keys(NETWORKS));

/**
 * The phone of the phone profiles: a Pixel 8a's screen of 412 by 915 CSS pixels at 2.625 device
 * pixels each, with 8 processors.
 *
 * @type {Phone}
 */
export const PHONE = { width: 412, height: 915, deviceScaleFactor: 2.625, processors: 8 };

/** The window of the profiles without a phone, in CSS pixels, at one device pixel each. */
const DESKTOP_WINDOW = /** @type {const} */ ([1280, 720]);

/** The named profiles. */
export const PROFILES = /** @type {const} */ ({
	'phone-20': {
		label: 'a phone at 20 Mbit/s with its page thread 4x slower',
		network: 'mobile-20',
		cpu: 4,
		phone: PHONE,
	},
	'phone-10': {
		label: 'a phone at 10 Mbit/s with its page thread 4x slower',
		network: 'mobile-10',
		cpu: 4,
		phone: PHONE,
	},
	'phone-slow-cpu': {
		label: 'a phone at 20 Mbit/s with its page thread 6x slower',
		network: 'mobile-20',
		cpu: 6,
		phone: PHONE,
	},
	'slow-4g': { label: 'a desktop on Slow 4G', network: 'slow-4g', cpu: 1, phone: null },
	desktop: { label: 'a desktop at full speed', network: 'full', cpu: 1, phone: null },
});

/** @typedef {keyof typeof PROFILES} ProfileName */

/** The names of the profiles, in the table's order. */
export const PROFILE_NAMES = /** @type {ProfileName[]} */ (Object.keys(PROFILES));

/**
 * How a profile reached a page's workers: the workers that the run attached to, and how many of
 * them took the profile's CPU slowdown and its network limits. A profile without a slowdown or a
 * limit sets none.
 *
 * @typedef {object} WorkerLimits
 * @property {number} attached
 * @property {number} cpuSlowed
 * @property {string} [cpuRefused] Why a worker refused the CPU slowdown, when one did.
 * @property {number} networkLimited
 * @property {string} [networkRefused] Why a worker refused the network limits, when one did.
 */

/** An error's message, or the thrown value as text. */
const messageOf = (/** @type {unknown} */ error) =>
	error instanceof Error ? error.message : String(error);

/**
 * Makes a page see a phone's screen, touch input and processors, or a desktop window.
 *
 * @param {DevTools} devtools
 * @param {string} page The page's session.
 * @param {Phone | null} phone
 */
async function emulateDevice(devtools, page, phone) {
	const [width, height] = phone ? [phone.width, phone.height] : DESKTOP_WINDOW;
	await devtools.send(
		'Emulation.setDeviceMetricsOverride',
		{
			width,
			height,
			deviceScaleFactor: phone?.deviceScaleFactor ?? 1,
			mobile: phone !== null,
			screenWidth: width,
			screenHeight: height,
		},
		page,
	);
	if (!phone) return;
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

/**
 * Applies a profile to a page's debugging session before the page loads: its phone or desktop
 * window, its CPU slowdown and its network. Chrome applies a page's network limits to none of a
 * worker's own requests by itself. So each worker that the page starts, and each worker that one
 * of them starts, waits at its start until it carries the network limits as a rule of its own.
 * Each worker is asked for the CPU slowdown too, which Chrome refuses in a worker today, so the
 * record shows where a browser takes it. `setupWorker` runs more setup in each worker before it
 * runs. With `networkOnly`, as for Chrome on a real phone, the page keeps its own screen and CPU.
 *
 * @param {DevTools} devtools
 * @param {string} page The page's session.
 * @param {StartProfile} profile
 * @param {object} [options]
 * @param {boolean} [options.networkOnly]
 * @param {(sessionId: string) => Promise<unknown>} [options.setupWorker]
 * @returns {Promise<{ workers: WorkerLimits, stop: () => void }>}
 */
export async function applyProfile(
	devtools,
	page,
	profile,
	{ networkOnly = false, setupWorker } = {},
) {
	const { conditions } = NETWORKS[profile.network];
	const limited = profile.network !== 'full';
	const cpu = networkOnly ? 1 : profile.cpu;
	if (!networkOnly) await emulateDevice(devtools, page, profile.phone);
	if (cpu !== 1) await devtools.send('Emulation.setCPUThrottlingRate', { rate: cpu }, page);
	await devtools.send('Network.enable', {}, page);
	if (limited) await devtools.send('Network.emulateNetworkConditions', conditions, page);
	/** @type {WorkerLimits} */
	const workers = { attached: 0, cpuSlowed: 0, networkLimited: 0 };
	if (!limited && cpu === 1 && !setupWorker) return { workers, stop: () => {} };
	const stop = await prepareWorkers(devtools, page, async (sessionId) => {
		workers.attached++;
		await setupWorker?.(sessionId);
		if (limited)
			await limitWorkerNetwork(devtools, sessionId, conditions).then(
				() => workers.networkLimited++,
				(error) => {
					workers.networkRefused ??= messageOf(error);
				},
			);
		if (cpu !== 1)
			await devtools.send('Emulation.setCPUThrottlingRate', { rate: cpu }, sessionId).then(
				() => workers.cpuSlowed++,
				(error) => {
					workers.cpuRefused ??= messageOf(error);
				},
			);
	});
	return { workers, stop };
}
