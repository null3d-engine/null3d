// Shared pieces of the section 8 phone frame-time harnesses: the Chrome phone steady page, its
// pinned conditions and measurement window, the frozen-export build gate, the dev server log gate
// and the ratio statistics. The web-against-web baseline (phone-steady.mjs) and the
// native-against-web harness (phone-paired.mjs) use the same page conditions and window so their
// figures compare.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { LATE_ERROR_MS } from '../../runner/lib/app-log.mjs';
import { sleep } from '../../runner/lib/util.mjs';
import { engineBuild, repo } from './page.mjs';

export const PAGE = '/bench/native-h2/creek-frame/web/reference-phone.html';
export const QUERY =
	'demo=creek&ui=off&preset=low&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off&narrow=off&render-scale=1&still-route&creek-probe';
export const WIDTH = 960;
export const HEIGHT = 540;
export const CAMERA_TOLERANCE = 1e-6;
// Total attempts per run: the first try and two retries.
export const MAX_ATTEMPTS = 3;
// The steady probe's pinned sketch start options on the native live app.
export const NATIVE_URL_OPTIONS = 'render-scale=1&still-route';
export const SERVER_LOG_EVENT =
	/page reload|hmr update|Failed to resolve|Pre-transform error|Internal server error|\[vite\].*\[console\.error\]|server restarted/i;

/** The build that produced the served pages, and whether the tree has uncommitted changes. */
export function sourceBuild({ serveDir, commitOption, coreOption }) {
	const servedWasm = resolve(serveDir, 'packages/engine/dist/wasm/single/null3d_bg-webgpu.wasm');
	if (!existsSync(servedWasm))
		throw new Error(`the served folder has no engine core at ${servedWasm}`);
	const servedCore = createHash('sha256').update(readFileSync(servedWasm)).digest('hex');
	const isCheckout = existsSync(resolve(serveDir, '.git'));
	if (commitOption || coreOption) {
		if (!commitOption || !coreOption)
			throw new Error('--commit and --core-sha256 must be given together');
		if (!/^[0-9a-f]{40}$/i.test(commitOption))
			throw new Error('--commit takes a 40-digit hex commit');
		if (!/^[0-9a-f]{64}$/i.test(coreOption))
			throw new Error('--core-sha256 takes a 64-digit hex hash');
		if (isCheckout)
			throw new Error(
				'--commit and --core-sha256 are for a frozen export; this served folder is a checkout',
			);
		const coreSha256 = coreOption.toLowerCase();
		if (servedCore !== coreSha256)
			throw new Error(`the served core ${servedCore} is not the --core-sha256 ${coreSha256}`);
		return {
			commit: commitOption.toLowerCase(),
			coreSha256,
			source: 'frozen-export',
			sourceDirty: false,
			serveDir: relative(repo, serveDir),
			servedCoreVerified: true,
		};
	}
	if (isCheckout) {
		const head = execFileSync('git', ['rev-parse', 'HEAD'], {
			cwd: serveDir,
			encoding: 'utf8',
		}).trim();
		const dirty =
			execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
				cwd: serveDir,
				encoding: 'utf8',
			}).trim().length > 0;
		if (dirty)
			throw new Error(
				'the served checkout has uncommitted changes; commit them, or serve a frozen export with --commit and --core-sha256',
			);
		if (servedCore !== engineBuild().coreSha256)
			throw new Error('the served core does not match the checkout core');
		return {
			commit: head,
			coreSha256: servedCore,
			source: 'checkout',
			sourceDirty: false,
			serveDir: relative(repo, serveDir),
			servedCoreVerified: true,
		};
	}
	throw new Error(
		'the served folder is not a checkout; pass --commit and --core-sha256 for the frozen export',
	);
}

/**
 * Reads one dev server log from the offset where the run starts. A reload, HMR update or server
 * error during a run is an event that fails the run.
 */
export function createServerLog(serverLogPath) {
	if (!serverLogPath) return null;
	const info = statSync(serverLogPath);
	const state = {
		offset: info.size,
		ino: info.ino,
		skipFirst:
			info.size > 0 && readFileSync(serverLogPath).subarray(info.size - 1, info.size)[0] !== 0x0a,
		partial: '',
	};
	return {
		eventsCheck: SERVER_LOG_EVENT.source,
		read() {
			const current = statSync(serverLogPath);
			const events = [];
			let fromByte = state.offset;
			let toByte = current.size;
			let truncated = false;
			if (current.ino !== state.ino || current.size < state.offset) {
				events.push(
					`server log truncated or restarted (inode ${state.ino} size ${state.offset} to inode ${current.ino} size ${current.size})`,
				);
				truncated = true;
				fromByte = 0;
				toByte = current.size;
				state.ino = current.ino;
				state.skipFirst = false;
				state.partial = '';
			}
			if (toByte === fromByte) {
				state.offset = toByte;
				return { fromByte, toByte, truncated, events };
			}
			const text = readFileSync(serverLogPath).subarray(fromByte, toByte).toString('utf8');
			state.offset = toByte;
			let buffer = state.partial + text;
			state.partial = '';
			if (state.skipFirst) {
				const newline = buffer.indexOf('\n');
				if (newline === -1) {
					state.partial = buffer;
					return { fromByte, toByte, truncated, events };
				}
				buffer = buffer.slice(newline + 1);
				state.skipFirst = false;
			}
			const lines = buffer.split('\n');
			if (buffer.endsWith('\n')) lines.pop();
			else state.partial = lines.pop() ?? '';
			for (const line of lines) {
				if (SERVER_LOG_EVENT.test(line)) events.push(line.trim());
			}
			return { fromByte, toByte, truncated, events };
		},
		finish() {
			if (!state.partial) return { events: [] };
			const line = state.partial;
			state.partial = '';
			return { events: SERVER_LOG_EVENT.test(line) ? [line.trim()] : [] };
		},
	};
}

/** The median of a list of numbers. */
export function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/** Summary figures for a list of pair ratios, including the standard error of the median. */
export function ratioStatistics(ratios) {
	const sum = ratios.reduce((total, value) => total + value, 0);
	const mean = sum / ratios.length;
	const square = (value) => (value - mean) * (value - mean);
	const population = Math.sqrt(
		ratios.reduce((total, value) => total + square(value), 0) / ratios.length,
	);
	const sample = Math.sqrt(
		ratios.reduce((total, value) => total + square(value), 0) / Math.max(1, ratios.length - 1),
	);
	const medianOf = median(ratios);
	return {
		median: medianOf,
		mean,
		standardDeviation: population,
		standardDeviationPercentOfMean: (population / mean) * 100,
		sampleStandardDeviation: sample,
		sampleStandardDeviationPercentOfMean: (sample / mean) * 100,
		standardErrorOfMedian: ratios.length > 1 ? (1.2533 * sample) / Math.sqrt(ratios.length) : null,
		standardDeviationDefinition: 'population (divide by n)',
		sampleStandardDeviationDefinition: 'sample (divide by n - 1)',
		standardErrorDefinition: '1.2533 * sample SD / sqrt(n), the median standard error',
	};
}

/** The Chrome version named in a user agent string. */
export function chromeVersion(userAgent) {
	return /Chrome\/([0-9.]+)/.exec(String(userAgent ?? ''))?.[1] ?? null;
}

const ALLOW_TEXT =
	/wants to access other apps and services|access devices on your local network|local network/i;
const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';

/**
 * Checks the page facts of a phone steady run against the pinned conditions. Returns one line
 * for each condition that does not hold.
 */
export function webConditionProblems(facts) {
	const problems = [];
	if (!facts.canvas) problems.push('the page has no canvas');
	else {
		if (facts.canvas.width !== WIDTH || facts.canvas.height !== HEIGHT)
			problems.push(
				`the canvas backing store is ${facts.canvas.width} by ${facts.canvas.height}, not ${WIDTH} by ${HEIGHT}`,
			);
		if (facts.canvas.cssWidth !== WIDTH || facts.canvas.cssHeight !== HEIGHT)
			problems.push(
				`the canvas CSS size is ${facts.canvas.cssWidth} by ${facts.canvas.cssHeight}, not ${WIDTH} by ${HEIGHT}`,
			);
		if (facts.canvas.rectWidth !== WIDTH || facts.canvas.rectHeight !== HEIGHT)
			problems.push(
				`the canvas display rectangle is ${facts.canvas.rectWidth} by ${facts.canvas.rectHeight}, not ${WIDTH} by ${HEIGHT}`,
			);
	}
	if (facts.devicePixelRatio !== 1)
		problems.push(`the page sees a pixel ratio of ${facts.devicePixelRatio}, not 1`);
	if (facts.capabilities?.tier !== 'webgpu')
		problems.push(`the page draws on ${String(facts.capabilities?.tier)}, not the WebGPU tier`);
	if (facts.capabilities?.directDraws !== false)
		problems.push(
			`the page did not use the indirect draw path: directDraws=${String(facts.capabilities?.directDraws)}`,
		);
	if (facts.adapterProfilePresent)
		problems.push('the page narrowed the adapter, and this run needs the whole adapter');
	if (facts.adapter?.error) problems.push(`the adapter check failed: ${facts.adapter.error}`);
	if (facts.adapter?.missing) problems.push('Chrome offered no WebGPU adapter');
	if (facts.pageVisibility?.hidden) problems.push('the page was hidden when the run started');
	if (facts.mode?.preset !== 'low')
		problems.push(`the engine runs the ${String(facts.mode?.preset)} preset, not low`);
	if (facts.mode?.hold !== null)
		problems.push(`the engine is in hold mode (${String(facts.mode?.hold)}), not live`);
	if (
		facts.mode?.build !== 'single' ||
		facts.mode?.sketchThread !== 'main' ||
		facts.mode?.renderThread !== 'main' ||
		facts.mode?.jobWorkers !== 0
	)
		problems.push(
			`the engine is not the single build on the main thread with no job workers: ${JSON.stringify(facts.mode)}`,
		);
	if (!isPose(facts.camera))
		problems.push('the camera pose probe is missing; the page did not enable creek-probe');
	return problems;
}

/** True for a finite three-number camera pose. */
export function isPose(pose) {
	return (
		Array.isArray(pose) &&
		pose.length === 3 &&
		pose.every((value) => typeof value === 'number' && Number.isFinite(value))
	);
}

/** The largest difference between two camera poses, or null when one is missing. */
export function poseDelta(before, after) {
	if (!isPose(before) || !isPose(after)) return null;
	return Math.max(
		Math.abs(before[0] - after[0]),
		Math.abs(before[1] - after[1]),
		Math.abs(before[2] - after[2]),
	);
}

/**
 * A draw-call or triangle figure from a measurement, which is a number or a summary object with
 * count, mean, median and percentiles. Non-numeric or missing figures give NaN.
 */
export function frameFigure(value) {
	if (typeof value === 'number') return value;
	if (value && typeof value === 'object') {
		for (const key of ['mean', 'median', 'max']) {
			if (typeof value[key] === 'number' && Number.isFinite(value[key])) return value[key];
		}
	}
	return Number.NaN;
}

/** Checks a measured steady result for the pinned camera, nonzero drawing and frames drawn. */
export function webResultProblems(result) {
	const problems = [];
	if (!(result.seconds > 0) || !(result.frames > 0))
		problems.push(`the window drew ${result.frames} frames in ${result.seconds} seconds`);
	const camera = result.camera;
	const delta = camera?.delta;
	if (
		!isPose(camera?.before) ||
		!isPose(camera?.after) ||
		typeof delta !== 'number' ||
		!(delta <= CAMERA_TOLERANCE)
	)
		problems.push(`the camera pose was not pinned: ${JSON.stringify(camera ?? null)}`);
	if (!(frameFigure(result.drawCalls) > 0) || !(frameFigure(result.triangles) > 0))
		problems.push(
			`the window reported drawCalls ${JSON.stringify(result.drawCalls)} and triangles ${JSON.stringify(result.triangles)}`,
		);
	return problems;
}

/**
 * Refuses a window when the sketch's own code threw, for the app and for Chrome alike. A frame whose
 * update failed does less work, so its time says nothing. Another try of the run may succeed.
 */
export function refuseSketchErrors(run, { updateErrors, sketchError = null }) {
	if (updateErrors === 0 && sketchError === null) return;
	throw new Error(
		`run ${run}: the sketch threw an error; its update failed in ${String(updateErrors)} frames of the window${sketchError ? `: ${sketchError}` : ''}`,
	);
}

/**
 * Refuses a Chrome window when the engine reported a failure, or lost the GPU since its start. The
 * engine draws on after most failures without the objects that failed, so the frame holds less work
 * than the app's. The app's side has the same rule, which reads the app's log.
 */
export function refuseEngineFailure(run, { gpuLosses, engineFailure = null }) {
	if (gpuLosses === 0 && engineFailure === null) return;
	throw new Error(
		`run ${run}: the engine reported a failure, or lost the GPU (${String(gpuLosses)} times)${engineFailure ? `: ${engineFailure}` : ''}`,
	);
}

/** Writes a record beside its old copy and then swaps them, so a stop part-way leaves a whole file. */
export function writeRecord(path, record) {
	mkdirSync(dirname(path), { recursive: true });
	const draft = `${path}.part`;
	writeFileSync(draft, `${JSON.stringify(record, null, '\t')}\n`);
	renameSync(draft, path);
}

/** Keeps the good runs of a pair that failed, which the pair's next try measures again. */
export function setAside(record, pair, runs, reason) {
	delete record.openPair;
	if (Object.values(runs).some(Boolean))
		record.setAsideRuns = [...(record.setAsideRuns ?? []), { pair, reason, ...runs }];
}

/** Settles what a stopped program left open: its unfinished runs are refused, its good runs set aside. */
export function settleStopped(record) {
	const stopped = 'the program was stopped before the run or its pair was complete';
	for (const detail of record.sessionDetails) {
		if (detail.acceptedRuns > 0 || detail.error) continue;
		detail.error = stopped;
		const { pair, run, slot, kind, attempt, id } = detail;
		record.failedAttempts.push({ pair, run, slot, kind, attempt, session: id, error: stopped });
	}
	if (record.openPair) setAside(record, record.openPair.pair, record.openPair.results, stopped);
}

/**
 * Names the phone of a session by the hashes of two values that the app and browser products both
 * give: the ID that Android makes at each start, and the Android ID. A value that the session
 * refuses is null, and a missing name never fails a run.
 */
export async function phoneUnit(client, session) {
	const short = (text) =>
		text ? createHash('sha256').update(String(text)).digest('hex').slice(0, 12) : null;
	const quiet = async (read) => {
		try {
			return short(await read());
		} catch {
			return null;
		}
	};
	return {
		boot: await quiet(async () =>
			Buffer.from(await client.pullFile(session, '/proc/sys/kernel/random/boot_id'), 'base64')
				.toString()
				.trim(),
		),
		android: await quiet(
			async () => (await client.execute(session, 'mobile: deviceInfo', [{}]))?.androidId,
		),
	};
}

/**
 * The WebDriver calls of the Chrome phone steady page, shared by the baseline and paired
 * harnesses. `execute` runs a page script with the account's secrets removed from errors.
 */
export function makePhonePage({ client, execute, log }) {
	/** Taps Allow on the device's local network permission prompt, when one is up. */
	async function answerPrompt(session) {
		let previous;
		try {
			previous = await client.context(session);
		} catch {
			return false;
		}
		if (!previous) return false;
		try {
			if (previous !== 'NATIVE_APP') await client.setContext(session, 'NATIVE_APP');
			const source = await client.source(session);
			if (!ALLOW_TEXT.test(source)) return false;
			const found = await client.findElements(session, 'xpath', '//*[@text="Allow"]');
			for (const element of found) {
				const id =
					typeof element === 'string' ? element : (element?.ELEMENT ?? element?.[ELEMENT_KEY]);
				if (!id) continue;
				await client.clickElement(session, id);
				log('tapped Allow on the local network prompt');
				return true;
			}
			return false;
		} catch {
			return false;
		} finally {
			if (previous && previous !== 'NATIVE_APP') {
				try {
					await client.setContext(session, previous);
				} catch {}
			}
		}
	}

	/** Loads the phone page fresh, waits for the scene to settle and reads its conditions. */
	async function openPage(session, { run, base, waitSeconds }) {
		const url = `${base}${PAGE}?${QUERY}`;
		log(`run ${run}: opening ${url}`);
		await client.navigate(session, 'about:blank');
		await client.navigate(session, url);
		await answerPrompt(session);
		const deadline = Date.now() + waitSeconds * 1000;
		for (;;) {
			const probe = JSON.parse(
				await execute(
					session,
					`const engine = globalThis.__null3dEngine;
					if (engine && !globalThis.__steadyWatch) {
						const watch = { status: 'waiting' };
						globalThis.__steadyWatch = watch;
						engine.onSketchError((error) => {
							watch.sketchError ??= String(error?.stack ?? error).slice(0, 1000);
						});
						engine.onFailure((error) => {
							watch.failure ??= String(error?.stack ?? error).slice(0, 1000);
						});
						engine.settled.then(
							() => { watch.status = 'settled'; },
							(error) => { watch.status = 'error'; watch.error = String(error?.message ?? error); },
						);
						globalThis.__steadyAdapter = null;
						navigator.gpu?.requestAdapter().then(
							(adapter) => {
								const info = adapter?.info;
								globalThis.__steadyAdapter = info
									? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description }
									: { missing: true };
							},
							(error) => { globalThis.__steadyAdapter = { error: String(error?.message ?? error) }; },
						);
					}
					return JSON.stringify({
						engine: Boolean(engine),
						watch: globalThis.__steadyWatch ?? null,
						adapter: globalThis.__steadyAdapter ?? null,
					});`,
				),
			);
			if (probe.watch?.status === 'error')
				throw new Error(`run ${run}: the page did not settle: ${probe.watch.error}`);
			if (probe.watch?.status === 'settled' && probe.adapter) break;
			if (Date.now() >= deadline)
				throw new Error(
					`run ${run}: the page did not settle within ${waitSeconds} s: ${JSON.stringify(probe).slice(0, 300)}`,
				);
			await answerPrompt(session);
			await sleep(1000);
		}
		await sleep(600);
		const facts = JSON.parse(
			await execute(
				session,
				`const canvas = document.querySelector('canvas');
				const engine = globalThis.__null3dEngine;
				const rect = canvas?.getBoundingClientRect();
				const caps = engine?.capabilities;
				const probe = globalThis.__null3dCreekProbe;
				const pose =
					probe && typeof probe.cameraPosition === 'function' ? probe.cameraPosition() : null;
				return JSON.stringify({
					userAgent: navigator.userAgent,
					adapter: globalThis.__steadyAdapter,
					adapterProfilePresent: Boolean(globalThis.__adapterProfile),
					canvas: canvas
						? {
								width: canvas.width,
								height: canvas.height,
								cssWidth: canvas.clientWidth,
								cssHeight: canvas.clientHeight,
								rectWidth: Math.round(rect.width),
								rectHeight: Math.round(rect.height),
							}
						: null,
					devicePixelRatio: globalThis.devicePixelRatio,
					innerWidth: globalThis.innerWidth,
					innerHeight: globalThis.innerHeight,
					visualScale: globalThis.visualViewport?.scale ?? null,
					navigationType: performance.getEntriesByType('navigation')?.[0]?.type ?? null,
					pageVisibility: {
						state: document.visibilityState,
						hidden: document.hidden,
					},
					mode: engine?.mode ?? null,
					camera:
						Array.isArray(pose) && pose.length >= 3
							? [Number(pose[0]), Number(pose[1]), Number(pose[2])]
							: null,
					capabilities: caps
						? {
								tier: caps.tier,
								threaded: caps.threaded,
								directDraws: caps.directDraws,
								drawPath: caps.drawPath,
							}
						: null,
				});`,
			),
		);
		return { facts, problems: webConditionProblems(facts) };
	}

	/** Runs one fixed measurement window in the page and polls its result global until done. */
	async function measureOnce(session, { run, seconds }) {
		const started = await execute(
			session,
			`return (() => {
				if (globalThis.__steadyRun) return 'busy';
				const engine = globalThis.__null3dEngine;
				if (!engine) return 'no engine';
				globalThis.__steadyRun = { status: 'running', startedAt: Date.now() };
				(async () => {
					try {
						const probe = globalThis.__null3dCreekProbe;
						const cameraPose = () => {
							if (!probe || typeof probe.cameraPosition !== 'function') return null;
							const pose = probe.cameraPosition();
							if (!Array.isArray(pose) || pose.length < 3) return null;
							const values = [Number(pose[0]), Number(pose[1]), Number(pose[2])];
							return values.every((value) => Number.isFinite(value)) ? values : null;
						};
						const cameraDelta = (before, after) =>
							before && after
								? Math.max(
										Math.abs(before[0] - after[0]),
										Math.abs(before[1] - after[1]),
										Math.abs(before[2] - after[2]),
									)
								: null;
						const cameraBefore = cameraPose();
						const metrics = await engine.measure(${seconds}, { slowMs: 50 });
						const cameraAfter = cameraPose();
						// The GPU reports an error after it has worked on the frame, so the failures are read
						// after a wait. The count of lost GPUs comes only with a measurement, so a short one
						// follows, and none of its other figures is used.
						await new Promise((go) => setTimeout(go, ${LATE_ERROR_MS}));
						const { gpuLosses } = await engine.measure(0.1);
						globalThis.__steadyRun = {
							status: 'done',
							result: {
								seconds: metrics.seconds,
								frames: metrics.frames,
								presentedFrames: metrics.intervalMs?.count ?? null,
								presentedFps: metrics.presentedFps,
								updatedFps: metrics.updatedFps,
								cpuMs: metrics.cpuMs,
								intervalMs: metrics.intervalMs,
								gpuMs: metrics.gpuMs,
								gpuLatencyMs: metrics.gpuLatencyMs,
								drawCalls: metrics.drawCalls ?? null,
								triangles: metrics.triangles ?? null,
								uploadBytes: metrics.uploadBytes ?? null,
								refreshHz: metrics.refreshHz,
								slowMs: 50,
								slowFrames: metrics.slow ? metrics.slow.length : null,
								updateErrors: metrics.updateErrors,
								sketchError: globalThis.__steadyWatch?.sketchError ?? null,
								gpuLosses,
								engineFailure: globalThis.__steadyWatch?.failure ?? null,
								perSecond: metrics.perSecond,
								camera: {
									before: cameraBefore,
									after: cameraAfter,
									delta: cameraDelta(cameraBefore, cameraAfter),
								},
								load: {
									engineStartMs: metrics.load.engineStartMs,
									firstFrameMs: metrics.load.firstFrameMs,
									firstFrameDoneMs: metrics.load.firstFrameDoneMs,
									firstFramePipelines: metrics.load.firstFramePipelines,
								},
							},
						};
					} catch (error) {
						globalThis.__steadyRun = { status: 'error', error: String(error?.message ?? error) };
					}
				})();
				return 'started';
			})();`,
		);
		if (started !== 'started')
			throw new Error(`run ${run}: the measurement did not start: ${started}`);
		const graceMs = 60_000;
		const startedAt = Date.now();
		const deadline = startedAt + seconds * 1000 + graceMs;
		const polls = [];
		let hiddenSeen = false;
		for (;;) {
			await sleep(2000);
			const poll = JSON.parse(
				await execute(
					session,
					`return JSON.stringify({
						state: globalThis.__steadyRun ?? null,
						visibility: document.visibilityState,
						hidden: document.hidden,
						engine: Boolean(globalThis.__null3dEngine),
						now: Date.now(),
					});`,
				),
			);
			const state = poll.state;
			const observation = {
				atMs: Date.now() - startedAt,
				state: state?.status ?? 'missing',
				visibility: poll.visibility,
				hidden: poll.hidden,
			};
			polls.push(observation);
			if (poll.hidden) {
				if (!hiddenSeen) log(`run ${run}: the page reports hidden while measuring`);
				hiddenSeen = true;
			}
			if (!state) {
				const error = new Error(
					`run ${run}: the page lost its measurement state, likely a reload or crash`,
				);
				error.diagnostics = { poll, elapsedMs: Date.now() - startedAt, hiddenSeen, polls };
				throw error;
			}
			if (state.status === 'error')
				throw new Error(`run ${run}: the measurement failed: ${state.error}`);
			if (poll.hidden) {
				const error = new Error(
					`run ${run}: the page was hidden while measuring (visibility ${poll.visibility})`,
				);
				error.diagnostics = { poll, elapsedMs: Date.now() - startedAt, hiddenSeen, polls };
				throw error;
			}
			if (state.status === 'done') {
				const visibility = { hiddenSeen, pollCount: polls.length, polls };
				refuseSketchErrors(run, state.result);
				refuseEngineFailure(run, state.result);
				const problems = webResultProblems(state.result);
				if (problems.length > 0) {
					const error = new Error(`run ${run} is not comparable: ${problems.join('; ')}`);
					error.fatal = true;
					error.diagnostics = { visibility };
					throw error;
				}
				return { result: state.result, visibility };
			}
			if (Date.now() >= deadline) {
				const error = new Error(
					`run ${run}: the measurement did not finish within ${Math.round(seconds + graceMs / 1000)} s (visibility ${poll.visibility})`,
				);
				error.diagnostics = {
					poll,
					elapsedMs: Date.now() - startedAt,
					hiddenSeen,
					polls,
				};
				throw error;
			}
		}
	}

	return { answerPrompt, openPage, measureOnce };
}

/** The default output folder of the phone frame-time records. */
export const RESULTS_DIR = resolve(repo, 'bench/native-h2/creek-frame/results');
