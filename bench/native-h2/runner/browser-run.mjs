#!/usr/bin/env node
// The fallback run: the same benchmark page in BrowserStack Automate's browsers, Safari on iOS
// and Chrome on Android. A browser has a JIT, so its figures are the upper bound that the native
// app's interpreted run is compared with. This is not the main path; the app run is.
//
//   node bench/native-h2/runner/browser-run.mjs --url https://example.test/h2/ --dry-run
//   node bench/native-h2/runner/browser-run.mjs --url https://example.test/h2/

import { join, relative } from 'node:path';
import { fetchBrowsers, fetchPlan, fetchSession, HUB_URL, markSession } from './lib/api.mjs';
import { appiumClient } from './lib/appium.mjs';
import { listOption, parseOptions, positiveNumber } from './lib/cli.mjs';
import { authHeaders, makeRedactor, readCredentials } from './lib/credentials.mjs';
import {
	BROWSER_DEVICES,
	browserCapabilities,
	browserDeviceLabel,
	browserDeviceProblems,
	pickDevices,
} from './lib/devices.mjs';
import {
	DEFAULT_MARKER,
	decodeEntities,
	firstJsonObject,
	logText,
	parseMarker,
} from './lib/marker.mjs';
import { normalizeResult } from './lib/result.mjs';
import {
	buildStamp,
	readJson,
	safeName,
	sleep,
	writeBase64,
	writeJson,
	writeText,
} from './lib/util.mjs';

const USAGE = `usage: node bench/native-h2/runner/browser-run.mjs --url <url> [options]

The page must show its result, or hold it in window.__h2result, window.H2RESULT or
window.__H2_RESULT__, as JSON. A page that writes the marker and JSON into its text also works.

Options:
  --url <url>          the benchmark page, required
  --only <keys>        the device keys to run, comma separated; by default both
  --build <name>       the build name on the dashboard; by default from the time
  --wait <seconds>     how long one device may take; default 240
  --parallel <n>       at most n sessions at once; default 1
  --marker <text>      the prefix before the result JSON; default H2RESULT
  --out <file>         the results file; by default ./browser-results.json
  --local <identifier> run through BrowserStack Local, with this identifier
  --dry-run            check the credentials and the browsers, and start nothing
  --help               print this text

Device keys: ${BROWSER_DEVICES.map((device) => device.key).join(', ')}`;

const DEFAULTS = {
	out: join(import.meta.dirname, 'browser-results.json'),
	artifacts: join(import.meta.dirname, 'artifacts'),
	waitSeconds: 240,
	pollMs: 3_000,
};

/** Reads the result object that the page holds, as text. */
const READ_RESULT = `
var value = window.__h2result ?? window.H2RESULT ?? window.__H2_RESULT__;
if (value === undefined || value === null) return '';
try { return typeof value === 'string' ? value : JSON.stringify(value); } catch (error) { return ''; }
`;

/** Reads the page's visible text. */
const READ_TEXT = 'return document.body ? document.body.innerText : "";';

/** Reads the page's markup, for a failed run's record. */
const READ_HTML = 'return document.documentElement ? document.documentElement.outerHTML : "";';

/** The command that passes a certificate warning in Safari. */
const ACCEPT_SSL = 'browserstack_executor: {"action": "acceptSsl"}';

const UNSUPPORTED = new Set([
	'unknown command',
	'unknown method',
	'unsupported operation',
	'not implemented',
	'invalid argument',
]);

const isUnsupported = (error) =>
	error?.name === 'AppiumError' &&
	(UNSUPPORTED.has(error.code) || /not (supported|implemented)|unsupported/i.test(error.message));

const isGone = (error) =>
	error?.name === 'AppiumError' &&
	/session.*(ended|not found|not exist)|invalid session id|no such session/i.test(error.message);

const osText = (device) => `${device.os === 'ios' ? 'iOS' : 'Android'} ${device.osVersion}`;

/** A result from the page's object or its text, or undefined when it has none. */
function resultFromText(text, marker) {
	if (typeof text !== 'string' || text === '') return undefined;
	const decoded = decodeEntities(text);
	const withMarker = parseMarker(decoded, marker);
	if (withMarker) return withMarker;
	const loose = firstJsonObject(decoded);
	if (loose) return loose;
	try {
		const value = JSON.parse(text);
		return value && typeof value === 'object' ? value : undefined;
	} catch {
		return undefined;
	}
}

/** Waits for the page's result, and returns it with the source that had it. */
async function waitForResult(client, session, options) {
	const { marker, waitMs, pollMs, log } = options;
	const deadline = Date.now() + waitMs;
	let browserLog = true;
	let nextLog = 0;
	await sleep(2_000);
	while (Date.now() < deadline) {
		const direct = resultFromText(await client.execute(session, READ_RESULT), marker);
		if (direct) return { raw: direct, via: 'page object' };
		const visible = resultFromText(await client.execute(session, READ_TEXT), marker);
		if (visible) return { raw: visible, via: 'page text' };
		if (browserLog && Date.now() >= nextLog) {
			nextLog = Date.now() + 15_000;
			try {
				const lines = await client.getLog(session, 'browser');
				const fromLog = resultFromText(logText(lines), marker);
				if (fromLog) return { raw: fromLog, via: 'browser log' };
			} catch (error) {
				if (isUnsupported(error)) {
					browserLog = false;
					log('  the browser log is not available; the page and its text are read instead');
				}
			}
		}
		await sleep(pollMs);
	}
	return { timedOut: true };
}

/** Saves the page's screen and markup for a failed run. */
async function capturePage(client, session, prefix, redact, log) {
	const captured = {};
	try {
		const png = await client.screenshot(session);
		if (png) {
			writeBase64(`${prefix}-screenshot.png`, png);
			captured.screenshot = `${prefix}-screenshot.png`;
		}
	} catch (error) {
		log(`  the screenshot failed: ${error.message}`);
	}
	try {
		const html = String(await client.execute(session, READ_HTML));
		writeText(`${prefix}-page.html`, redact(html));
		captured.html = `${prefix}-page.html`;
	} catch (error) {
		log(`  the markup read failed: ${error.message}`);
	}
	return captured;
}

/** Runs one browser and returns its record. */
async function runBrowser(device, url, context) {
	const { credentials, redact, build, marker, waitMs, fetchFn, log } = context;
	const started = Date.now();
	const startedAt = new Date().toISOString();
	const names = { build, session: `${device.key} h2 replay` };
	const prefixBase = join(context.artifactsDir, safeName(build), device.key);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { fetchFn, redact });
	const base = {
		key: device.key,
		device: device.device,
		platform: device.os,
		os: osText(device),
		browser: device.browser,
		mode: 'browser',
		app: url,
		startedAt,
	};

	log(`\n${device.key}: opening a session on ${browserDeviceLabel(device)}`);
	let session;
	try {
		session = await client.newSession(
			browserCapabilities(device, names, credentials, {
				local: Boolean(context.localIdentifier),
				localIdentifier: context.localIdentifier,
			}),
		);
	} catch (error) {
		log(`${device.key}: the session did not open: ${error.message}`);
		return {
			...base,
			runtime: null,
			commit: null,
			frames: null,
			percentiles: {},
			unit: 'ms',
			source: null,
			session: null,
			sessionSeconds: Math.round((Date.now() - started) / 1000),
			status: 'failed',
			error: `the session did not open: ${error.message}`,
			artifacts: {},
			raw: null,
		};
	}
	log(`${device.key}: session ${session}`);

	let live;
	let captured = {};
	try {
		try {
			await client.navigate(session, url);
		} catch (error) {
			if (device.os !== 'ios') throw error;
		}
		if (device.os === 'ios') {
			await client.execute(session, ACCEPT_SSL).catch(() => undefined);
		}
		live = await waitForResult(client, session, {
			marker,
			waitMs,
			pollMs: DEFAULTS.pollMs,
			log,
		});
		if (!live.raw) captured = await capturePage(client, session, prefixBase, redact, log);
	} catch (error) {
		log(`${device.key}: the page run failed: ${error.message}`);
		live = { failed: true, error };
	} finally {
		try {
			await client.deleteSession(session);
		} catch (error) {
			if (!isGone(error)) log(`  ending the session failed: ${error.message}`);
		}
	}

	const details = await fetchSession(credentials, session, { fetchFn, redact }).catch(
		() => undefined,
	);
	const sessionLink = details?.browser_url ?? null;
	const artifacts = { ...captured };
	if (artifacts.screenshot)
		artifacts.screenshot = relative(import.meta.dirname, artifacts.screenshot);
	if (artifacts.html) artifacts.html = relative(import.meta.dirname, artifacts.html);

	if (live?.raw) {
		const normalized = normalizeResult(live.raw);
		if (details?.hashed_id)
			await markSession(
				credentials,
				details.hashed_id,
				true,
				`h2 replay result from the ${live.via}`,
				{
					fetchFn,
					redact,
				},
			).catch((error) => log(`${device.key}: marking the session failed: ${error.message}`));
		log(`${device.key}: result from the ${live.via}`);
		return {
			...base,
			runtime: normalized.runtime,
			commit: normalized.commit,
			frames: normalized.frames,
			percentiles: normalized.percentiles,
			unit: normalized.unit,
			source: live.via,
			session: sessionLink,
			sessionSeconds: Math.round((Date.now() - started) / 1000),
			status: 'ok',
			raw: live.raw,
		};
	}

	const reason = live?.failed
		? `the page run failed: ${live.error?.message ?? 'unknown error'}`
		: live?.timedOut
			? `no ${marker} result in ${Math.round(waitMs / 1000)} s`
			: `no ${marker} result`;
	if (details?.hashed_id)
		await markSession(credentials, details.hashed_id, false, reason, { fetchFn, redact }).catch(
			(error) => log(`${device.key}: marking the session failed: ${error.message}`),
		);
	log(`${device.key}: no result: ${reason}`);
	return {
		...base,
		runtime: null,
		commit: null,
		frames: null,
		percentiles: {},
		unit: 'ms',
		source: null,
		session: sessionLink,
		sessionSeconds: Math.round((Date.now() - started) / 1000),
		status: 'failed',
		error: reason,
		artifacts,
		raw: null,
	};
}

async function runPool(items, limit, worker) {
	const results = new Array(items.length);
	let next = 0;
	const lane = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await worker(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => lane()));
	return results;
}

function describeRecord(record) {
	const head = `${record.key.padEnd(16)} ${record.device} (${record.os}, ${record.browser})`;
	if (record.status !== 'ok') return `${head}  FAILED  ${record.error}`;
	const stats = ['p50', 'p95', 'p99']
		.filter((key) => typeof record.percentiles?.[key] === 'number')
		.map((key) => `${key} ${record.percentiles[key].toFixed(2)}`)
		.join('  ');
	const frames = record.frames === null ? 'frames unknown' : `${record.frames} frames`;
	return `${head}  ok  ${frames}  ${stats}${stats ? `  ${record.unit}` : ''}  via ${record.source}`;
}

async function main() {
	const { options, rest } = parseOptions(process.argv.slice(2), {
		values: ['--url', '--only', '--build', '--wait', '--parallel', '--marker', '--out', '--local'],
		flags: ['--dry-run', '--help'],
	});
	if (options.help) {
		console.log(USAGE);
		return 0;
	}
	const url = options.url ?? rest[0];
	if (!url) throw new Error(`name the benchmark page with --url\n${USAGE}`);
	if (!/^https?:\/\//.test(url))
		throw new Error(`--url needs an http or https address, not ${url}`);

	let redact = (text) => String(text);
	const credentials = readCredentials();
	redact = makeRedactor(credentials);
	const build = options.build ?? `h2-browser-${buildStamp()}`;
	const marker = options.marker ?? DEFAULT_MARKER;
	const waitMs = positiveNumber(options.wait, DEFAULTS.waitSeconds, '--wait') * 1_000;
	const askedParallel = positiveNumber(options.parallel, 1, '--parallel');
	const out = options.out ?? DEFAULTS.out;
	const log = (line) => console.log(redact(line));

	const selected = pickDevices(listOption(options.only), BROWSER_DEVICES);
	const [plan, listed] = await Promise.all([
		fetchPlan(credentials, { redact }),
		fetchBrowsers(credentials, { redact }),
	]);
	const problems = browserDeviceProblems(selected, listed);
	if (problems.length > 0)
		throw new Error(`the browser matrix does not fit Automate:\n  ${problems.join('\n  ')}`);
	const freeSessions = plan.parallel_sessions_max_allowed - plan.parallel_sessions_running;
	if (freeSessions < 1)
		throw new Error(
			`all ${plan.parallel_sessions_max_allowed} parallel sessions of the ${plan.automate_plan} plan are in use; end them on the dashboard, or wait`,
		);
	const parallel = Math.min(askedParallel, freeSessions);

	log(`build: ${build}`);
	log(`page: ${url}`);
	log(`devices: ${selected.length} sessions, up to ${parallel} at a time`);
	for (const device of selected) log(`  ${device.key}: ${browserDeviceLabel(device)}`);
	if (options.dryRun) {
		log('dry run: no session was started');
		return 0;
	}

	const context = {
		credentials,
		redact,
		build,
		marker,
		waitMs,
		fetchFn: fetch,
		artifactsDir: DEFAULTS.artifacts,
		localIdentifier: options.local,
		log,
	};
	const results = await runPool(selected, parallel, (device) => runBrowser(device, url, context));

	const stored = readJson(out);
	const byKey = new Map();
	for (const record of stored?.results ?? []) byKey.set(record.key, record);
	for (const record of results) byKey.set(record.key, record);
	const order = new Map(BROWSER_DEVICES.map((device, index) => [device.key, index]));
	const merged = [...byKey.values()].sort(
		(a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99),
	);
	writeJson(out, {
		generatedAt: new Date().toISOString(),
		build,
		mode: 'browser',
		marker,
		page: url,
		results: merged,
	});

	log('\nsummary');
	for (const record of results) log(`  ${describeRecord(record)}`);
	log(`wrote ${out}`);
	return results.every((record) => record.status === 'ok') ? 0 : 1;
}

main()
	.then((code) => {
		process.exitCode = code;
	})
	.catch((error) => {
		let message = error?.message ?? String(error);
		try {
			message = makeRedactor(readCredentials())(message);
		} catch {
			// A missing credential file is itself a reason that the run cannot start.
		}
		console.error(message);
		process.exitCode = 1;
	});
