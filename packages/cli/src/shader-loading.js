// The live loading state that the engine writes on a page's canvas while a tool records its shader
// words or checks them (`data-null3d-loading`): the residency groups that the scene named and the
// ones whose textures are on the GPU, the groups whose loads run, and how many pipelines the engine
// built. The record and verify commands wait for that state to settle, so a group that streams in
// after the first frame is resident and its pipelines are built before the tool reads or stops the
// page. A group that a page names and never makes resident fails the run with E1231, so no list is
// written from a page that was still loading.

/** The canvas attribute that holds the engine's live loading state. */
export const LOADING_ATTRIBUTE = 'data-null3d-loading';

/** The engine's error code for a residency group that a page names and never makes resident. */
export const MISSED_GROUP = 'E1231';

/** The residency group of every load that names none, which the first frame waits for. */
const FIRST_VIEW_GROUP = 'first-view';

/** How often the wait reads the page's state, in ms. */
export const POLL_MS = 100;

/**
 * The live loading state that a page writes, as `shader-loading.js` reads it.
 *
 * @typedef {object} LoadingState
 * @property {boolean} loading True while a named group is not resident, a load runs, or a pipeline builds.
 * @property {string[]} groups Every residency group that the scene named, in the order it named them.
 * @property {string[]} resident The groups whose textures all hold their texels on the GPU.
 * @property {string[]} running The groups whose loads run, or that wait on the loader's code.
 * @property {number} builds The pipelines that the engine started to build since it started.
 * @property {boolean} building True while a pipeline builds.
 */

/**
 * The part of the page's window that holds the loading attribute, typed here because the command
 * line runs without the browser's types.
 *
 * @typedef {object} LoadingView
 * @property {{ querySelector(selector: string): { getAttribute(name: string): string | null } | null } | undefined} [document]
 */

/**
 * Reads the live loading state from the page's canvas, or null when the page writes none: a build
 * that ignores the tool's switch, or an engine that writes no state.
 *
 * @param {import('playwright-core').Page} page
 * @returns {Promise<LoadingState | null>}
 */
export async function readLoading(page) {
	const text = await page.evaluate((name) => {
		const view = /** @type {LoadingView} */ (/** @type {unknown} */ (globalThis));
		const document = view.document;
		const canvas =
			typeof document?.querySelector === 'function' ? document.querySelector('canvas') : null;
		return canvas?.getAttribute(name) ?? null;
	}, LOADING_ATTRIBUTE);
	if (typeof text !== 'string') return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/**
 * The groups that a page named and did not make resident.
 *
 * @param {LoadingState} state
 */
export function missedGroups(state) {
	const resident = new Set(state.resident);
	return state.groups.filter((group) => !resident.has(group));
}

/**
 * The line that names why a page did not settle in time: the groups that stayed not resident, the
 * loads that still ran, or the pipelines that still built. It carries E1231 so a reader can find
 * the error that the engine reserves for this case.
 *
 * @param {LoadingState} state
 * @param {number} ms The time limit that passed, in ms.
 */
export function missedError(state, ms) {
	const seconds = Math.round(ms / 1000);
	const groups = missedGroups(state);
	if (groups.length > 0)
		return `${MISSED_GROUP}: the residency group${groups.length === 1 ? '' : 's'} ${groups.map((group) => `"${group}"`).join(', ')} did not become resident within ${seconds} s. A load of a group names it, so its textures upload when the page draws. A page whose group never arrives, or that never draws after naming it, cannot be recorded or checked in full.`;
	if (state.running.length > 0)
		return `${MISSED_GROUP}: a load of the residency group ${state.running.map((group) => `"${group}"`).join(', ')} still ran after ${seconds} s.`;
	return `${MISSED_GROUP}: pipelines still built after ${seconds} s, so the page's scene kept changing.`;
}

/**
 * Waits until every group that the page named is resident, no load runs, and the pipeline build
 * count has not changed for `settleMs`. Throws E1231 when the time limit passes first, naming the
 * group or the work that kept the page loading. A page that writes no state returns
 * `{ available: false }` at once, so a project that serves an engine without it still records.
 *
 * @param {import('playwright-core').Page} page
 * @param {{ maxMs: number, settleMs: number }} options
 * @returns {Promise<{ available: boolean, state?: LoadingState, waitedMs?: number }>}
 */
export async function waitForLoads(page, { maxMs, settleMs }) {
	const start = Date.now();
	let builds = /** @type {number | undefined} */ (undefined);
	let quietSince = start;
	for (;;) {
		const state = await readLoading(page);
		const now = Date.now();
		if (state === null) return { available: false };
		if (state.builds !== builds) {
			builds = state.builds;
			quietSince = now;
		}
		if (!state.building && !state.loading && now - quietSince >= settleMs)
			return { available: true, state, waitedMs: now - start };
		if (now - start >= maxMs) throw new Error(missedError(state, maxMs));
		await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	}
}

/**
 * The groups of a held page that its single frame could not make resident, the first view aside:
 * the held frame draws the first view's objects, so it asks for their pipelines, while a later
 * group's objects join the scene after it. Hold mode draws one frame, so a group whose textures the
 * held frame did not upload keeps its words out of the recording. Naming them lets a person record
 * the page live instead.
 *
 * @param {LoadingState | null} state
 */
export function heldMissedGroups(state) {
	if (state === null) return [];
	return missedGroups(state).filter((group) => group !== FIRST_VIEW_GROUP);
}

/**
 * The page's path without the switches that the recorder sets, so a command that the tool prints
 * loads the page live rather than in hold mode on the GPU path and preset that the run chose.
 *
 * @param {string} path The page's path, as the run names it.
 */
export function recordingPath(path) {
	const url = new URL(path, 'http://localhost');
	for (const name of ['hold', 'gpu', 'preset']) url.searchParams.delete(name);
	return `${url.pathname}${url.search}`;
}

/**
 * The warning that a held recording prints when its page names groups that its held frame did not
 * make resident, or an empty list when it names none. Its command names the page without the
 * switches that made the page hold, so copying the command records the page live.
 *
 * @param {string} path The page's path, as the run names it.
 * @param {LoadingState | null} state
 * @returns {string[]}
 */
export function heldWarning(path, state) {
	const groups = heldMissedGroups(state);
	if (groups.length === 0) return [];
	return [
		`${recordingPath(path)}: a held page draws one frame, so the residency group${groups.length === 1 ? '' : 's'} ${groups.map((group) => `"${group}"`).join(', ')} did not become resident and the page's words may be incomplete. Record it live with --live ${recordingPath(path)} to cover the words of every group.`,
	];
}
