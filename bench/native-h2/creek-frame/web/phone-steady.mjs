// Runs the section 8 web-against-web steady frame-time check on a BrowserStack Automate phone.
// Each phone runs seven pairs of 60-second engine.measure(60, {slowMs: 50}) windows of the Creek
// demo, with a fresh page load before each run, on the whole adapter (no adapter narrowing), at
// Low preset, 960 x 540 CSS canvas, pixel ratio 1 and the indirect draw path. The query pins the
// governor off with render-scale=1 and the camera route at its opening pose with still-route, and
// every window checks the camera pose at both ends. It records the same result fields as
// steady.mjs, checks the page conditions, and reports the median, mean, population and sample
// standard deviation of the seven run-to-run frame-time ratios.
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

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchBrowsers, HUB_URL } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { buildStamp, sleep } from '../../runner/lib/util.mjs';
import { option, repo } from './page.mjs';
import {
	chromeVersion,
	createServerLog,
	HEIGHT,
	MAX_ATTEMPTS,
	makePhonePage,
	QUERY,
	ratioStatistics,
	setAside,
	settleStopped,
	sourceBuild,
	WIDTH,
	writeRecord,
} from './phone-web.mjs';

const AUTOMATE_API = 'https://api.browserstack.com/automate';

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

const build = sourceBuild({ serveDir, commitOption, coreOption });
const hashFile = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const harnessPath = fileURLToPath(import.meta.url);
const harnessSha256 = hashFile(harnessPath);
const sharedHelperPath = fileURLToPath(new URL('./phone-web.mjs', import.meta.url));
const sharedHelperSha256 = hashFile(sharedHelperPath);
const harness = {
	path: relative(repo, harnessPath),
	sha256: harnessSha256,
	helper: { path: relative(repo, sharedHelperPath), sha256: sharedHelperSha256 },
};
const serverLogState = createServerLog(serverLogPath);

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

const phonePage = makePhonePage({ client, execute, log });

let record = {
	tool: 'bench/native-h2/creek-frame/web/phone-steady.mjs',
	generatedAt: new Date().toISOString(),
	device,
	osVersion,
	...build,
	harness,
	serverLog: serverLogPath
		? { path: relative(repo, serverLogPath), eventsCheck: serverLogState.eventsCheck }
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
		governor: 'off',
		renderScale: 1,
		cameraTime: 'pinned',
		cameraPin: 'still-route',
		cameraProbe: 'creek-probe',
		freshPagePerRun: true,
		sessionRunsLimit,
		maxAttemptsPerRun: MAX_ATTEMPTS,
		note: 'Web against web: both builds are the same page. The two runs in each pair are back-to-back, with a fresh page load before each; the order swap has no second build to swap to. A failed attempt ends its session and its retry starts a new one. The query pins the governor off and the render scale at 1, and pins the camera route at its opening pose.',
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
	if (pairs < (prior.pairs?.length ?? 0))
		throw new Error(
			`the record at ${out} already holds ${prior.pairs.length} pairs, more than ${pairs}`,
		);
	if (prior.conditions?.width !== WIDTH || prior.conditions?.height !== HEIGHT)
		changed.push('canvas size');
	if (prior.conditions?.pixelRatio !== 1) changed.push('pixel ratio');
	if (prior.conditions?.preset !== 'low') changed.push('preset');
	if (prior.conditions?.drawPath !== 'indirect') changed.push('draw path');
	if (prior.conditions?.narrow !== 'off') changed.push('narrow');
	if (prior.conditions?.governor !== 'off') changed.push('governor');
	if (prior.conditions?.renderScale !== 1) changed.push('render scale');
	if (prior.conditions?.cameraTime !== 'pinned') changed.push('camera pin');
	if (prior.conditions?.sessionRunsLimit !== sessionRunsLimit) changed.push('session run limit');
	if (prior.conditions?.maxAttemptsPerRun !== MAX_ATTEMPTS) changed.push('attempt limit');
	if (prior.source !== build.source) changed.push(`source ${prior.source} vs ${build.source}`);
	if (prior.sourceDirty !== build.sourceDirty) changed.push('source dirty flag');
	if (prior.serveDir !== build.serveDir) changed.push('served folder');
	if (prior.servedCoreVerified !== true) changed.push('served core check');
	if (prior.harness?.sha256 !== harnessSha256) changed.push('harness script hash');
	if (prior.harness?.helper?.sha256 !== sharedHelperSha256) changed.push('helper script hash');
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
	if (prior.status === 'complete' && pairs <= prior.pairs.length) {
		log(`resume: the record at ${relative(repo, out)} already holds ${prior.pairs.length} pairs`);
		process.exit(0);
	}
	record = {
		...prior,
		tool: 'bench/native-h2/creek-frame/web/phone-steady.mjs',
		generatedAt: new Date().toISOString(),
		harness,
		conditions: { ...prior.conditions, pairs },
		status: 'running',
	};
	delete record.error;
	delete record.partialRun;
	record.sessions ??= [];
	record.sessionDetails ??= [];
	record.failedAttempts ??= [];
	settleStopped(record);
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
		const stats = ratioStatistics(ratios);
		done.medianRatio = stats.median;
		done.meanRatio = stats.mean;
		done.standardDeviation = stats.standardDeviation;
		done.standardDeviationPercentOfMean = stats.standardDeviationPercentOfMean;
		done.sampleStandardDeviation = stats.sampleStandardDeviation;
		done.sampleStandardDeviationPercentOfMean = stats.sampleStandardDeviationPercentOfMean;
		done.standardErrorOfMedian = stats.standardErrorOfMedian;
		done.standardDeviationDefinition = stats.standardDeviationDefinition;
		done.sampleStandardDeviationDefinition = stats.sampleStandardDeviationDefinition;
		done.standardErrorDefinition = stats.standardErrorDefinition;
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
			'standardErrorOfMedian',
			'standardDeviationDefinition',
			'sampleStandardDeviationDefinition',
			'standardErrorDefinition',
			'variabilityRule',
			'passesVariabilityRule',
		])
			delete done[key];
	}
	if (currentRun && record.status !== 'complete') done.partialRun = currentRun;
	writeRecord(out, done);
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
async function openSession({ pair, run, slot, attempt }) {
	await closeSession();
	session = await client.newSession(capabilities);
	record.sessions.push(session);
	record.sessionDetails.push({
		id: session,
		kind: 'web',
		pair,
		run,
		slot,
		attempt,
		startedAt: new Date().toISOString(),
		commit: build.commit,
		coreSha256: build.coreSha256,
		harnessSha256,
		acceptedRuns: 0,
	});
	sessionRuns = 0;
	persist();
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
					if (!session || sessionRuns >= sessionRunsLimit)
						await openSession({ pair, run, slot, attempt });
					const { facts, problems } = await phonePage.openPage(session, {
						run,
						base,
						waitSeconds,
					});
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
					const measured = await phonePage.measureOnce(session, { run, seconds });
					const result = measured.result;
					attemptLog = serverLogState?.read() ?? null;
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
					const logCheck = attemptLog ?? serverLogState?.read() ?? null;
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
					const detail = record.sessionDetails.find((item) => item.id === session);
					if (detail) detail.error = message;
					const ends = error.fatal || logFatal || attempt >= MAX_ATTEMPTS;
					if (ends) setAside(record, pair, { first: runs[0] }, message);
					persist();
					log(`run ${run} attempt ${attempt} failed: ${message}`);
					if (ends)
						throw new Error(
							`run ${run} failed after ${attempt} attempt(s) of ${MAX_ATTEMPTS}: ${message}${logFatal ? `; server log: ${logCheck.events[0] ?? 'truncated'}` : ''}`,
						);
					await closeSession();
					await sleep(2000);
				}
			}
			runs.push(entry);
			record.openPair = { pair, results: { first: runs[0] } };
			persist();
		}
		const ratio = runs[0].frameTimeMs / runs[1].frameTimeMs;
		record.pairs.push({ pair, order: 'first-second', ratio, runs });
		delete record.openPair;
		currentRun = null;
		persist();
		log(
			`pair ${pair}: ${runs[0].frameTimeMs.toFixed(3)} / ${runs[1].frameTimeMs.toFixed(3)} ms, ratio ${ratio.toFixed(4)}`,
		);
		if (pair < pairs) await sleep(1000);
	}
	const tail = serverLogState?.finish() ?? { events: [] };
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
