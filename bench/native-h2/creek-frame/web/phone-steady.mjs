// Runs the section 8 web-against-web steady frame-time check on a BrowserStack Automate phone.
// Each phone runs seven pairs of 60-second engine.measure(60, {slowMs: 50}) windows of the Creek
// demo, with a fresh page load before each run, on the whole adapter (no adapter narrowing), at
// Low preset, 960 x 540 CSS canvas, pixel ratio 1 and the indirect draw path. It records the same
// result fields as steady.mjs, checks the page conditions, and reports the median, mean, population
// and sample standard deviation of the seven run-to-run frame-time ratios.
//
// The page is web/reference-phone.html with narrow=off, so it keeps its phone sizing and pixel
// ratio of one without the adapter profile that the reference captures use. Run it against a
// frozen export of a committed tree, never against a worktree that another process edits.
//
// Session rotation: a new session starts at the first run and after every --session-runs accepted
// runs (default 7). A failed attempt ends its session, and its retry starts a new session. Each run
// has up to 3 total attempts (the first try and two retries) with a fresh page load and session.
//
//   node bench/native-h2/creek-frame/web/phone-steady.mjs \
//     --device "Samsung Galaxy S25" --base https://bs-local.com:7431 --local-id creek-steady \
//     --out bench/native-h2/creek-frame/results/frame-time-web-web-galaxys25.json
//
// Options:
//   --device <name>     the Automate phone; default "Google Pixel 9"
//   --os-version <v>    the phone's Android version; default 17.0
//   --base <url>        the HTTPS dev server address the phone opens through the tunnel
//   --local-id <id>     the BrowserStack Local tunnel identifier, when one names it
//   --out <file>        where the JSON record goes; default
//                       bench/native-h2/creek-frame/results/frame-time-web-web-<device>.json
//   --seconds <n>       each measurement window in seconds; default 60
//   --pairs <n>         the number of pairs; default 7
//   --wait <seconds>    how long to wait for a page load and its settled scene; default 900
//   --session-runs <n>  accepted runs per Automate session before a new one starts; default 7
//   --server-log <file> the dev server's log; a reload or import error fails the run and is saved
//   --serve-dir <dir>   the dev server's root; default the folder this script runs from
//   --commit <sha>      the frozen export's commit; needs --core-sha256; refused with a checkout
//   --core-sha256 <hex> the frozen export's core hash; needs --commit; matched to the served wasm
//   --resume            continue a record that has fewer complete pairs than --pairs; it must
//                       match this build, device, query and conditions
//   --dry-run           check the account, plan and device list, and start no session

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchBrowsers, HUB_URL } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { buildStamp, sleep } from '../../runner/lib/util.mjs';
import { engineBuild, option, repo } from './page.mjs';

const AUTOMATE_API = 'https://api.browserstack.com/automate';
const PAGE = '/bench/native-h2/creek-frame/web/reference-phone.html';
const QUERY =
	'demo=creek&ui=off&preset=low&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off&narrow=off';
const WIDTH = 960;
const HEIGHT = 540;

const optionValue = (name, fallback) => option(name, fallback);
const device = optionValue('--device', 'Google Pixel 9');
const osVersion = optionValue('--os-version', '17.0');
const base = optionValue('--base')?.replace(/\/+$/, '');
const localIdentifier = optionValue('--local-id');
const seconds = Number(optionValue('--seconds', '60'));
const pairs = Number(optionValue('--pairs', '7'));
const waitSeconds = Number(optionValue('--wait', '900'));
const sessionRunsLimit = Number(optionValue('--session-runs', '7'));
const serverLogOption = optionValue('--server-log');
const serverLogPath = serverLogOption ? resolve(serverLogOption) : null;
const commitOption = optionValue('--commit');
const coreOption = optionValue('--core-sha256');
const serveDir = resolve(optionValue('--serve-dir', repo));
const resume = process.argv.includes('--resume');
// Total attempts per run: the first try and two retries.
const MAX_ATTEMPTS = 3;
const deviceTag =
	device === 'Google Pixel 9' ? 'pixel9' : device.toLowerCase().replace(/[^a-z0-9]+/g, '');
const out = resolve(
	optionValue(
		'--out',
		resolve(repo, `bench/native-h2/creek-frame/results/frame-time-web-web-${deviceTag}.json`),
	),
);
const dryRun = process.argv.includes('--dry-run');

if (!(seconds > 0) || !Number.isFinite(seconds))
	throw new Error('--seconds takes a positive number');
if (!Number.isInteger(pairs) || pairs <= 0)
	throw new Error('--pairs takes a positive whole number');
if (!(waitSeconds > 0) || !Number.isFinite(waitSeconds))
	throw new Error('--wait takes a positive number of seconds');
if (!Number.isInteger(sessionRunsLimit) || sessionRunsLimit <= 0)
	throw new Error('--session-runs takes a positive whole number');
if (!dryRun && !base)
	throw new Error(
		'--base names the HTTPS address of the dev server, such as https://bs-local.com:7431',
	);
if (serverLogPath && !existsSync(serverLogPath))
	throw new Error(`--server-log names no file at ${serverLogPath}`);

/** The build that produced the served pages, and whether the tree has uncommitted changes. */
function sourceBuild() {
	const servedWasm = resolve(serveDir, 'packages/engine/dist/wasm/single/null3d_bg.wasm');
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
			serveDir,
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
			serveDir,
			servedCoreVerified: true,
		};
	}
	throw new Error(
		'the served folder is not a checkout; pass --commit and --core-sha256 for the frozen export',
	);
}

const build = sourceBuild();
const harnessPath = fileURLToPath(import.meta.url);
const harnessSha256 = createHash('sha256').update(readFileSync(harnessPath)).digest('hex');
const SERVER_LOG_EVENT =
	/page reload|hmr update|Failed to resolve|Pre-transform error|Internal server error|\[vite\].*\[console\.error\]|server restarted/i;

/** Starts reading the dev server log at its current end, at the next line boundary. */
function startServerLog() {
	if (!serverLogPath) return null;
	const info = statSync(serverLogPath);
	const skipFirst =
		info.size > 0 && readFileSync(serverLogPath).subarray(info.size - 1, info.size)[0] !== 0x0a;
	return { offset: info.size, ino: info.ino, skipFirst, partial: '' };
}

const serverLogState = startServerLog();

/**
 * Reads new bytes of the dev server log from the carried offset, keeping partial lines across reads
 * and treating truncation or a restart as an event.
 */
function readServerLog() {
	if (!serverLogState) return null;
	const info = statSync(serverLogPath);
	const events = [];
	let fromByte = serverLogState.offset;
	let toByte = info.size;
	let truncated = false;
	if (info.ino !== serverLogState.ino || info.size < serverLogState.offset) {
		events.push(
			`server log truncated or restarted (inode ${serverLogState.ino} size ${serverLogState.offset} to inode ${info.ino} size ${info.size})`,
		);
		truncated = true;
		fromByte = 0;
		toByte = info.size;
		serverLogState.ino = info.ino;
		serverLogState.skipFirst = false;
		serverLogState.partial = '';
	}
	if (toByte === fromByte) {
		serverLogState.offset = toByte;
		return { fromByte, toByte, truncated, events };
	}
	const text = readFileSync(serverLogPath).subarray(fromByte, toByte).toString('utf8');
	serverLogState.offset = toByte;
	let buffer = serverLogState.partial + text;
	serverLogState.partial = '';
	if (serverLogState.skipFirst) {
		const newline = buffer.indexOf('\n');
		if (newline === -1) {
			serverLogState.partial = buffer;
			return { fromByte, toByte, truncated, events };
		}
		buffer = buffer.slice(newline + 1);
		serverLogState.skipFirst = false;
	}
	const lines = buffer.split('\n');
	if (buffer.endsWith('\n')) lines.pop();
	else serverLogState.partial = lines.pop() ?? '';
	for (const line of lines) {
		if (SERVER_LOG_EVENT.test(line)) events.push(line.trim());
	}
	return { fromByte, toByte, truncated, events };
}

/** Checks any final partial log line at the end of a run. */
function finishServerLog() {
	if (!serverLogState?.partial) return { events: [] };
	const line = serverLogState.partial;
	serverLogState.partial = '';
	return { events: SERVER_LOG_EVENT.test(line) ? [line.trim()] : [] };
}

const credentials = readCredentials();
const redact = makeRedactor(credentials);
const log = (line) => console.log(redact(line));

/** An error response for an Automate REST call, with its text redacted. */
async function apiCall(path) {
	let response;
	let text;
	try {
		response = await fetch(`${AUTOMATE_API}${path}`, {
			headers: authHeaders(credentials),
			signal: AbortSignal.timeout(60_000),
		});
		text = await response.text();
	} catch (error) {
		throw new Error(redact(`BrowserStack's API did not answer ${path}: ${error.message}`));
	}
	if (response.status === 401) throw new Error(`BrowserStack refused the credentials for ${path}`);
	if (!response.ok)
		throw new Error(
			redact(`BrowserStack's API answered ${path} with ${response.status}: ${text.slice(0, 300)}`),
		);
	return JSON.parse(text);
}

const plan = await apiCall('/plan.json');
const browsers = await fetchBrowsers(credentials, { redact });
const listed = (browsers ?? []).some(
	(entry) =>
		String(entry?.os).toLowerCase() === 'android' &&
		entry?.device === device &&
		String(entry?.os_version) === osVersion &&
		entry?.real_mobile === true,
);
const running = Number(plan.parallel_sessions_running);
const allowed = Number(plan.parallel_sessions_max_allowed);
const sessionFree = Number.isFinite(running) && Number.isFinite(allowed) && running < allowed;
log(`device: ${device}; out: ${relative(repo, out)}`);
log(
	`plan: ${plan.automate_plan}, ${plan.parallel_sessions_running} of ${plan.parallel_sessions_max_allowed} parallel sessions in use (${sessionFree ? 'a session is free' : 'no session is free'})`,
);
log(`device: ${device}, Android ${osVersion}: ${listed ? 'listed for real mobile' : 'NOT listed'}`);
if (!listed) throw new Error(`Automate lists no real ${device} on Android ${osVersion}`);
if (!/automate/i.test(String(plan.automate_plan ?? '')))
	throw new Error(`the account's plan '${plan.automate_plan}' does not name Automate`);
if (!sessionFree) throw new Error('no BrowserStack parallel session is free');
if (dryRun) {
	log('dry run: no session was started');
	process.exit(0);
}

const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
const capabilities = {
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
		buildName: `creek-${deviceTag}-steady`,
		sessionName: `creek ${deviceTag} steady web-web ${buildStamp()}`,
		idleTimeout: 300,
		video: 'false',
		consoleLogs: 'info',
	},
};

/** Reads the phone's page through a script, with the account's secrets removed from errors. */
async function execute(session, script, args = []) {
	try {
		return await client.execute(session, script, args);
	} catch (error) {
		throw new Error(redact(error.message));
	}
}

const ALLOW_TEXT =
	/wants to access other apps and services|access devices on your local network|local network/i;
const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';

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

/** The Chrome version named in a user agent string. */
function chromeVersion(userAgent) {
	return /Chrome\/([0-9.]+)/.exec(String(userAgent ?? ''))?.[1] ?? null;
}

/** The median of a list of numbers. */
function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/** The population standard deviation of a list of numbers. */
function standardDeviation(values) {
	if (values.length === 0) return 0;
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	return Math.sqrt(
		values.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / values.length,
	);
}

/** Loads the phone page fresh, waits for the scene to settle and reads its conditions. */
async function openPage(session, run) {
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

	return { facts, problems };
}

/** Runs one fixed measurement window in the page and polls its result global until done. */
async function measureOnce(session, run) {
	const started = await execute(
		session,
		`return (() => {
			if (globalThis.__steadyRun) return 'busy';
			const engine = globalThis.__null3dEngine;
			if (!engine) return 'no engine';
			globalThis.__steadyRun = { status: 'running', startedAt: Date.now() };
			(async () => {
				try {
					const metrics = await engine.measure(${seconds}, { slowMs: 50 });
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
							refreshHz: metrics.refreshHz,
							slowMs: 50,
							slowFrames: metrics.slow ? metrics.slow.length : null,
							perSecond: metrics.perSecond,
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
		if (state.status === 'done')
			return { result: state.result, visibility: { hiddenSeen, pollCount: polls.length, polls } };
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

let record = {
	tool: 'bench/native-h2/creek-frame/web/phone-steady.mjs',
	generatedAt: new Date().toISOString(),
	device,
	osVersion,
	...build,
	harness: { path: relative(repo, harnessPath), sha256: harnessSha256 },
	serverLog: serverLogPath
		? { path: relative(repo, serverLogPath), eventsCheck: SERVER_LOG_EVENT.source }
		: null,
	conditions: {
		query: QUERY,
		seconds,
		pairs,
		slowMs: 50,
		width: WIDTH,
		height: HEIGHT,
		pixelRatio: 1,
		preset: 'low',
		drawPath: 'indirect',
		narrow: 'off',
		freshPagePerRun: true,
		sessionRunsLimit,
		maxAttemptsPerRun: MAX_ATTEMPTS,
		note: 'Web against web: both builds are the same page. The two runs in each pair are back-to-back, with a fresh page load before each; the order swap has no second build to swap to. A failed attempt ends its session and its retry starts a new one.',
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
	if (prior.conditions?.query !== QUERY) changed.push('query');
	if (prior.conditions?.seconds !== seconds)
		changed.push(`seconds ${prior.conditions?.seconds} vs ${seconds}`);
	if (prior.conditions?.pairs !== pairs)
		changed.push(`pairs ${prior.conditions?.pairs} vs ${pairs}`);
	if (prior.conditions?.width !== WIDTH || prior.conditions?.height !== HEIGHT)
		changed.push('canvas size');
	if (prior.conditions?.pixelRatio !== 1) changed.push('pixel ratio');
	if (prior.conditions?.preset !== 'low') changed.push('preset');
	if (prior.conditions?.drawPath !== 'indirect') changed.push('draw path');
	if (prior.conditions?.narrow !== 'off') changed.push('narrow');
	if (prior.conditions?.sessionRunsLimit !== sessionRunsLimit) changed.push('session run limit');
	if (prior.conditions?.maxAttemptsPerRun !== MAX_ATTEMPTS) changed.push('attempt limit');
	if (prior.source !== build.source) changed.push(`source ${prior.source} vs ${build.source}`);
	if (prior.sourceDirty !== build.sourceDirty) changed.push('source dirty flag');
	if (prior.serveDir !== build.serveDir) changed.push('served folder');
	if (prior.servedCoreVerified !== true) changed.push('served core check');
	if (prior.harness?.sha256 !== harnessSha256) changed.push('harness script hash');
	if ((prior.serverLog?.path ?? null) !== (serverLogPath ? relative(repo, serverLogPath) : null))
		changed.push('server log check');
	if (changed.length > 0)
		throw new Error(
			`the record at ${out} does not match this build or conditions: ${changed.join('; ')}`,
		);
	for (const pair of prior.pairs ?? []) {
		for (const run of pair.runs ?? []) {
			if (!run.session || !Number.isInteger(run.attempt) || !run.facts || !run.visibility)
				throw new Error(
					`the record at ${out} has an incomplete accepted run ${String(run.run)}; rerun cleanly without --resume`,
				);
			if (run.commit !== build.commit || run.coreSha256 !== build.coreSha256)
				throw new Error(
					`the record at ${out} has run ${String(run.run)} from another build; rerun cleanly without --resume`,
				);
		}
	}
	if (prior.status === 'complete') {
		log(`resume: the record at ${relative(repo, out)} already holds ${prior.pairs.length} pairs`);
		process.exit(0);
	}
	record = {
		...prior,
		tool: 'bench/native-h2/creek-frame/web/phone-steady.mjs',
		status: 'running',
	};
	delete record.error;
	delete record.partialRun;
	record.sessions ??= [];
	record.sessionDetails ??= [];
	record.failedAttempts ??= [];
	log(`resume: ${record.pairs.length} of ${pairs} pairs already complete`);
}
let session = null;
let sessionRuns = 0;
let currentRun = null;

/** Writes the record with the ratios computed from the pairs done so far. */
function persist() {
	const ratios = record.pairs.map((pair) => pair.ratio);
	const frameTimes = record.pairs.flatMap((pair) => pair.runs.map((run) => run.frameTimeMs));
	const done = {
		...record,
		pairsCompleted: record.pairs.length,
		runsCompleted: frameTimes.length,
		frameTimesMs: frameTimes,
		ratios,
	};
	if (ratios.length > 0) {
		done.medianRatio = median(ratios);
		done.meanRatio = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
		done.standardDeviation = standardDeviation(ratios);
		done.standardDeviationPercentOfMean = (done.standardDeviation / done.meanRatio) * 100;
		done.sampleStandardDeviation = Math.sqrt(
			ratios.reduce((sum, value) => sum + (value - done.meanRatio) ** 2, 0) /
				Math.max(1, ratios.length - 1),
		);
		done.sampleStandardDeviationPercentOfMean =
			(done.sampleStandardDeviation / done.meanRatio) * 100;
		done.standardDeviationDefinition = 'population (divide by n)';
		done.sampleStandardDeviationDefinition = 'sample (divide by n - 1)';
		done.variabilityRule = "the ratios' standard deviation must be at most 0.05 (5%)";
		done.passesVariabilityRule =
			done.standardDeviation <= 0.05 && done.sampleStandardDeviation <= 0.05;
	} else {
		for (const key of [
			'medianRatio',
			'meanRatio',
			'standardDeviation',
			'standardDeviationPercentOfMean',
			'sampleStandardDeviation',
			'sampleStandardDeviationPercentOfMean',
			'standardDeviationDefinition',
			'sampleStandardDeviationDefinition',
			'variabilityRule',
			'passesVariabilityRule',
		])
			delete done[key];
	}
	if (currentRun && record.status !== 'complete') done.partialRun = currentRun;
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, `${JSON.stringify(done, null, '\t')}\n`);
}

/** Ends the current Automate session, quietly ignoring one that has already gone. */
async function closeSession() {
	if (!session) return;
	const ending = session;
	session = null;
	sessionRuns = 0;
	try {
		await client.deleteSession(ending);
	} catch (error) {
		if (!/invalid session|no such session|session.*not found/i.test(error.message))
			log(`ending the session failed: ${redact(error.message)}`);
	}
}

/** Starts a fresh Automate session, ending the previous one first. */
async function openSession() {
	await closeSession();
	session = await client.newSession(capabilities);
	record.sessions.push(session);
	record.sessionDetails.push({
		id: session,
		startedAt: new Date().toISOString(),
		commit: build.commit,
		coreSha256: build.coreSha256,
		harnessSha256,
		acceptedRuns: 0,
	});
	sessionRuns = 0;
	log(`session: ${session}`);
}

try {
	for (let pair = record.pairs.length + 1; pair <= pairs; pair++) {
		const runs = [];
		for (let slot = 1; slot <= 2; slot++) {
			const run = (pair - 1) * 2 + slot;
			let entry = null;
			for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
				currentRun = { pair, run, slot, attempt };
				let attemptLog = null;
				try {
					if (!session || sessionRuns >= sessionRunsLimit) await openSession();
					const { facts, problems } = await openPage(session, run);
					currentRun = { pair, run, slot, attempt, facts };
					if (!record.browser) {
						record.browser = facts.userAgent;
						record.chromeVersion = chromeVersion(facts.userAgent);
						record.adapter = facts.adapter;
					}
					if (problems.length > 0) {
						const error = new Error(`run ${run} is not comparable: ${problems.join('; ')}`);
						error.fatal = true;
						throw error;
					}
					log(`run ${run}${attempt > 1 ? ` (attempt ${attempt})` : ''}: measuring ${seconds} s`);
					const measured = await measureOnce(session, run);
					const result = measured.result;
					if (!(result.seconds > 0) || !(result.frames > 0))
						throw new Error(`run ${run} drew ${result.frames} frames in ${result.seconds} seconds`);
					attemptLog = readServerLog();
					const serverLog = attemptLog;
					if (serverLog && (serverLog.events.length > 0 || serverLog.truncated)) {
						const error = new Error(
							`run ${run}: the dev server log had ${serverLog.events.length} reload or error event(s) during the run: ${serverLog.events[0] ?? 'the log was truncated'}`,
						);
						error.fatal = true;
						error.diagnostics = { serverLog, visibility: measured.visibility };
						throw error;
					}
					const frameTimeMs = (result.seconds * 1000) / result.frames;
					entry = {
						run,
						session,
						attempt,
						commit: build.commit,
						coreSha256: build.coreSha256,
						harnessSha256,
						...result,
						frameTimeMs,
						facts,
						visibility: measured.visibility,
						serverLog,
						...(attempt > 1 && { retried: true }),
					};
					sessionRuns++;
					const detail = record.sessionDetails.find((item) => item.id === session);
					if (detail) detail.acceptedRuns = (detail.acceptedRuns ?? 0) + 1;
					currentRun = entry;
					log(
						`run ${run}: ${result.frames} frames in ${result.seconds.toFixed(3)} s, frame time ${frameTimeMs.toFixed(3)} ms, presented ${Number(result.presentedFps).toFixed(2)} fps, slow ${String(result.slowFrames)}`,
					);
					break;
				} catch (error) {
					const message = redact(error.message);
					const logCheck = attemptLog ?? readServerLog();
					const logFatal = Boolean(logCheck && (logCheck.events.length > 0 || logCheck.truncated));
					const failed = {
						pair,
						run,
						slot,
						attempt,
						session,
						error: message,
						diagnostics: error.diagnostics ?? null,
						serverLog: logCheck,
					};
					record.failedAttempts = [...(record.failedAttempts ?? []), failed];
					persist();
					log(`run ${run} attempt ${attempt} failed: ${message}`);
					if (error.fatal || logFatal || attempt >= MAX_ATTEMPTS)
						throw new Error(
							`run ${run} failed after ${attempt} attempt(s) of ${MAX_ATTEMPTS}: ${message}${logFatal ? `; server log: ${logCheck.events[0] ?? 'truncated'}` : ''}`,
						);
					await closeSession();
					await sleep(2000);
				}
			}
			runs.push(entry);
		}
		const ratio = runs[0].frameTimeMs / runs[1].frameTimeMs;
		record.pairs.push({ pair, order: 'first-second', ratio, runs });
		currentRun = null;
		persist();
		log(
			`pair ${pair}: ${runs[0].frameTimeMs.toFixed(3)} / ${runs[1].frameTimeMs.toFixed(3)} ms, ratio ${ratio.toFixed(4)}`,
		);
		if (pair < pairs) await sleep(1000);
	}
	const tail = finishServerLog();
	if (tail.events.length > 0) {
		const error = new Error(
			`the dev server log had reload or error event(s) at the end: ${tail.events[0]}`,
		);
		error.fatal = true;
		throw error;
	}
	record.status = 'complete';
	persist();
	log(`complete: ${record.pairs.length} pairs on ${device}`);
} catch (error) {
	const failure = redact(error.message);
	record.status = 'failed';
	record.error = failure;
	persist();
	log(`FAILED: ${failure}`);
	process.exitCode = 1;
} finally {
	await closeSession();
}
