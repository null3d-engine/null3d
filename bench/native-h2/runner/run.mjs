#!/usr/bin/env node
// Runs the H2 benchmark app on the device matrix through BrowserStack App Automate: one session
// per device, then reads the result from the device log, a live log, or the screen. It writes
// one record per device to results.json and never prints the account's credentials.
//
//   node bench/native-h2/runner/run.mjs --apps apps.json --dry-run
//   node bench/native-h2/runner/run.mjs --apps apps.json
//   node bench/native-h2/runner/run.mjs --app app.ipa --platform ios --only iphone17,ipadpro13

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
	fetchAppiumLog,
	fetchDeviceLog,
	fetchDevices,
	fetchPlan,
	fetchSession,
	findSessionByBuild,
	HUB_URL,
	markSession,
	uploadApp,
} from './lib/api.mjs';
import { appiumClient } from './lib/appium.mjs';
import { platformOf, readApps, saveApp } from './lib/apps.mjs';
import { listOption, parseOptions, positiveNumber } from './lib/cli.mjs';
import { authHeaders, makeRedactor, readCredentials } from './lib/credentials.mjs';
import {
	APP_DEVICES,
	appCapabilities,
	appDeviceLabel,
	appDeviceProblems,
	pickDevices,
} from './lib/devices.mjs';
import {
	DEFAULT_MARKER,
	decodeEntities,
	errorFromLog,
	jsonObjects,
	logText,
	parseMarker,
	parseMarkerFromLog,
	parseMarkers,
	parseMarkersFromLog,
} from './lib/marker.mjs';
import { normalizeResult } from './lib/result.mjs';
import {
	buildStamp,
	formatBytes,
	readJson,
	safeName,
	sha256,
	shortHash,
	sleep,
	writeBase64,
	writeJson,
	writeText,
} from './lib/util.mjs';

const USAGE = `usage: node bench/native-h2/runner/run.mjs [options]

The app comes from --app or from the app record. --app takes a bs:// URL, an app file that this
command uploads, or an app record's JSON file.

Options:
  --app <source>       a bs:// URL, an .ipa or .apk file, or an app record
  --apps <file>        the app record; by default ./apps.json
  --platform <name>    ios or android, for a bs:// URL or an app file
  --only <keys>        the device keys to run, comma separated; by default all four
  --build <name>       the build name on the dashboard; by default from the time
  --wait <seconds>     how long one device may take before its session ends; default 240
  --parallel <n>       at most n sessions at once; default 1
  --marker <text>      the prefix before the result JSON; default H2RESULT
  --out <file>         the results file; by default ./results.json
  --custom-id <id>     a name for an app that this command uploads
  --android-jit        launch the Android app with the jit boolean extra
  --intent-arguments <args>  the Appium optionalIntentArguments for Android
  --expect-runtime <label>   reject a mode whose runtime differs from this label
  --save-logs          save each device log, redacted, under artifacts/
  --dry-run            check the credentials, the plan and the devices, and start nothing
  --help               print this text

Device keys: ${APP_DEVICES.map((device) => device.key).join(', ')}`;

const DEFAULTS = {
	apps: join(import.meta.dirname, 'apps.json'),
	out: join(import.meta.dirname, 'results.json'),
	artifacts: join(import.meta.dirname, 'artifacts'),
	waitSeconds: 240,
	pollMs: 4_000,
	logPollMs: 15_000,
	detailWaitMs: 60_000,
};

/** The log line that the runner treats as the session's own result. */
const GONE = new Set([
	'invalid session id',
	'no such session',
	'session not found',
	'unknown session',
]);
const UNSUPPORTED = new Set([
	'unknown command',
	'unknown method',
	'unsupported operation',
	'not implemented',
	'invalid argument',
	'no such command',
]);

/** The Appium error codes, and messages, that say that the session ended. */
const isGone = (error) =>
	error?.name === 'AppiumError' &&
	(GONE.has(error.code) || /session.*(ended|not found|not exist)/i.test(error.message));

/** The Appium error codes, and messages, that say that a command is not offered. */
const isUnsupported = (error) =>
	error?.name === 'AppiumError' &&
	(UNSUPPORTED.has(error.code) || /not (supported|implemented)|unsupported/i.test(error.message));

/** The tail of a long text, which holds the newest lines. */
function tail(text, limit = 4_000_000) {
	return text.length > limit ? `[earlier lines left out]\n${text.slice(-limit)}` : text;
}

/** The system and version of a device, as the results file names it. */
const osText = (device) => `${device.platform === 'ios' ? 'iOS' : 'Android'} ${device.osVersion}`;

/** The commit of the checkout, which a result cites when the app's own result names none. */
function repoCommit() {
	try {
		return (
			execFileSync('git', ['rev-parse', 'HEAD'], {
				cwd: import.meta.dirname,
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'ignore'],
			}).trim() || null
		);
	} catch {
		return null;
	}
}

/** The runtime from the app's metadata line, with the JIT state when the line gives one. */
function runtimeFromMeta(meta) {
	if (!meta || typeof meta !== 'object' || typeof meta.engine !== 'string') return undefined;
	const jit = meta.jit === true ? 'JIT on' : meta.jit === false ? 'JIT off' : undefined;
	return jit ? `${meta.engine} (${jit})` : meta.engine;
}

/** The workload figures that the real benchmark must report. */
const ACCEPTED_WORKLOAD = {
	commandCount: 1425,
	drawCallsPerFrame: 614,
	skippedDrawsPerFrame: 0,
};

/** The native-call count that the native mode must report for this workload. */
const ACCEPTED_NATIVE_CALLS_PER_FRAME = 1455;

/** The measured frames that every mode of the benchmark runs. */
const ACCEPTED_FRAMES = 300;

/** The replay file that the apps must bundle, with its size and SHA-256, or null when absent. */
function bundleInfo() {
	try {
		const buffer = readFileSync(join(import.meta.dirname, '..', 'replay', 'replay-bench.js'));
		return {
			path: 'bench/native-h2/replay/replay-bench.js',
			bytes: buffer.length,
			sha256: sha256(buffer),
		};
	} catch {
		return null;
	}
}

/** The workload counters of a result, and whether they match the accepted figures. */
function workloadOf(raw) {
	const workload = Object.fromEntries(
		Object.keys(ACCEPTED_WORKLOAD).map((key) => [
			key,
			Number.isFinite(raw?.[key]) ? raw[key] : null,
		]),
	);
	const problems = Object.entries(ACCEPTED_WORKLOAD)
		.filter(([key, expected]) => workload[key] !== expected)
		.map(([key, expected]) => `${key} ${workload[key]} (expected ${expected})`);
	return { workload, accepted: problems.length === 0, problems };
}

/** The mode that a result object names, from its native flag or its label. */
function modeOf(raw) {
	if (!raw || typeof raw !== 'object') return undefined;
	if (raw.native === true) return 'native';
	if (raw.native === false) return 'js';
	const label = String(raw.mode ?? raw.variant ?? '').toLowerCase();
	if (label === 'native-calls' || label === 'native' || label === 'nativehook') return 'native';
	if (label === 'js-only' || label === 'js' || label === 'javascript') return 'js';
	return undefined;
}

/** A result object, or the two objects that a wrapper object holds. */
function expandRaw(raw) {
	if (raw && typeof raw === 'object' && (raw.js || raw.nativeHook || raw.native_hook)) {
		return [raw.js, raw.nativeHook ?? raw.native_hook].filter(Boolean);
	}
	return [raw];
}

/** The last result for each mode among these objects. */
function modeResults(raws) {
	const modes = { js: undefined, native: undefined };
	for (const raw of raws) {
		for (const one of expandRaw(raw)) {
			const mode = modeOf(one);
			if (mode) modes[mode] = one;
		}
	}
	return modes;
}

/** The modes that a screen holds, from its markers and its outermost JSON objects. */
function screenModes(text, marker) {
	return modeResults([...parseMarkers(text, marker), ...jsonObjects(text)]);
}

/** The modes that a log holds. */
function logModes(text, marker) {
	return modeResults(parseMarkersFromLog(text, marker));
}

/** Whether both benchmark modes were found. */
const hasBothModes = (modes) => Boolean(modes?.js && modes?.native);

/** What is wrong with one mode's result, as one line for each problem. */
function modeProblems(mode, raw, expectedRuntime) {
	if (!raw) return [`the ${mode} result is missing`];
	const problems = [];
	const checked = workloadOf(raw);
	for (const problem of checked.problems) problems.push(`${mode}: ${problem}`);
	if (raw.frames !== ACCEPTED_FRAMES)
		problems.push(`${mode}: frames ${raw.frames} (expected ${ACCEPTED_FRAMES})`);
	if (expectedRuntime && raw.runtime !== expectedRuntime)
		problems.push(`${mode}: runtime ${raw.runtime} (expected ${expectedRuntime})`);
	const calls = raw.gpuCallsPerFrame;
	if (calls && typeof calls === 'object') {
		const methodSum = Object.entries(calls)
			.filter(([key]) => key !== 'nativeCalls' && key !== 'nativeSink')
			.reduce((total, [, value]) => total + (Number.isFinite(value) ? value : 0), 0);
		if (methodSum !== ACCEPTED_NATIVE_CALLS_PER_FRAME)
			problems.push(
				`${mode}: gpuCallsPerFrame sums to ${methodSum} (expected ${ACCEPTED_NATIVE_CALLS_PER_FRAME})`,
			);
	}
	if (mode === 'js') {
		if (raw.native !== false) problems.push(`js: native ${raw.native} (expected false)`);
		if (raw.nativeCallsPerFrame !== 0)
			problems.push(`js: nativeCallsPerFrame ${raw.nativeCallsPerFrame} (expected 0)`);
		if (raw.nativeCallSink !== 0)
			problems.push(`js: nativeCallSink ${raw.nativeCallSink} (expected 0)`);
	} else {
		if (raw.native !== true) problems.push(`native: native ${raw.native} (expected true)`);
		if (raw.nativeCallsPerFrame !== ACCEPTED_NATIVE_CALLS_PER_FRAME)
			problems.push(
				`native: nativeCallsPerFrame ${raw.nativeCallsPerFrame} (expected ${ACCEPTED_NATIVE_CALLS_PER_FRAME})`,
			);
		if (!(raw.nativeCallSink > 0))
			problems.push(`native: nativeCallSink ${raw.nativeCallSink} (expected a positive number)`);
	}
	return problems;
}

/** One mode's record, with its own figures, workload and native counters. */
function modeRecord(raw) {
	const normalized = normalizeResult(raw);
	return {
		mode: raw.native === true ? 'nativeHook' : 'js',
		runtime: normalized.runtime,
		frames: normalized.frames,
		percentiles: normalized.percentiles,
		median: normalized.percentiles.p50 ?? null,
		p95: normalized.percentiles.p95 ?? null,
		mean: Number.isFinite(raw.meanMs) ? raw.meanMs : null,
		unit: normalized.unit,
		native: raw.native === true,
		nativeCallsPerFrame: Number.isFinite(raw.nativeCallsPerFrame) ? raw.nativeCallsPerFrame : null,
		nativeCallSink: Number.isFinite(raw.nativeCallSink) ? raw.nativeCallSink : null,
		workload: workloadOf(raw).workload,
		raw,
	};
}

/** The two-mode comparison for one device, with the binding cost per native call. */
function comparisonOf(record) {
	const js = record.modes?.js;
	const native = record.modes?.nativeHook;
	if (!js || !native) return undefined;
	const delta = (native.median ?? 0) - (js.median ?? 0);
	const calls = native.nativeCallsPerFrame;
	return {
		key: record.key,
		device: record.device,
		os: record.os,
		js: { runtime: js.runtime, medianMs: js.median, p95Ms: js.p95, meanMs: js.mean },
		nativeHook: {
			runtime: native.runtime,
			medianMs: native.median,
			p95Ms: native.p95,
			meanMs: native.mean,
			nativeCallsPerFrame: calls,
			nativeCallSink: native.nativeCallSink,
		},
		deltaMedianMs: Math.round(delta * 1000) / 1000,
		nanosPerNativeCall: calls > 0 ? Math.round(((delta * 1_000_000) / calls) * 10) / 10 : null,
	};
}

/** A record's identity, which both a collected result and a failure carry. */
function baseRecord(device, app, startedAt, started) {
	return {
		key: device.key,
		device: device.device,
		platform: device.platform,
		os: osText(device),
		app: app.appUrl,
		startedAt,
		sessionSeconds: Math.round((Date.now() - started) / 1000),
	};
}

/** A record for a device that gave no result. */
function failedRecord(device, app, startedAt, started, error, extra = {}) {
	return {
		...baseRecord(device, app, startedAt, started),
		runtime: null,
		commit: null,
		frames: null,
		percentiles: {},
		unit: 'ms',
		source: null,
		session: null,
		status: 'failed',
		error,
		artifacts: {},
		raw: null,
		...extra,
	};
}

/** Runs `worker` over `items`, at most `limit` at a time, and keeps the order of the items. */
async function runPool(items, limit, worker) {
	const results = new Array(items.length);
	let next = 0;
	const lane = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await worker(items[index], index);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => lane()));
	return results;
}

/** Resolves the app URLs for the platforms that the run needs. */
async function resolveApps(appSource, options, credentials, redact, log) {
	const { appsFile, dryRun } = options;
	const chosenPlatform = options.platform;

	if (appSource?.startsWith('bs://')) {
		if (chosenPlatform !== 'ios' && chosenPlatform !== 'android')
			throw new Error('--app bs://... needs --platform ios or android');
		return {
			[chosenPlatform]: {
				platform: chosenPlatform,
				appUrl: appSource,
				source: 'the command line',
			},
		};
	}

	const filePlatform = appSource ? platformOf(appSource) : undefined;
	if (appSource && filePlatform) {
		const platform = chosenPlatform ?? filePlatform;
		if (platform !== 'ios' && platform !== 'android')
			throw new Error(`cannot tell the platform of ${appSource}; pass --platform ios or android`);
		if (!existsSync(appSource)) throw new Error(`no app file at ${appSource}`);
		const buffer = readFileSync(appSource);
		const hash = sha256(buffer);
		const customId = options.customId ?? `h2-${platform}-${shortHash(hash)}`;
		log(`app: ${basename(appSource)} (${formatBytes(buffer.length)}, sha256 ${hash.slice(0, 12)})`);
		if (dryRun)
			return {
				[platform]: {
					platform,
					appUrl: '(would upload)',
					customId,
					fileName: basename(appSource),
					sizeBytes: buffer.length,
					sha256: hash,
				},
			};
		const uploaded = await uploadApp(credentials, basename(appSource), buffer, {
			customId,
			redact,
		});
		const record = {
			platform,
			appUrl: uploaded.appUrl,
			customId: uploaded.customId ?? customId,
			fileName: basename(appSource),
			sizeBytes: buffer.length,
			sha256: hash,
			uploadedAt: new Date().toISOString(),
		};
		saveApp(appsFile, platform, record);
		log(`uploaded: ${uploaded.appUrl}`);
		return { [platform]: record };
	}

	const recordFile = appSource ?? appsFile;
	const apps = readApps(recordFile);
	if (Object.keys(apps).length === 0)
		throw new Error(
			`no app record at ${recordFile}: upload an app with upload.mjs, or pass --app with a bs:// URL or an app file`,
		);
	return apps;
}

/** Waits for the result on the screen or in the live log, and returns where it found it. */
async function waitForResult(client, sessionId, device, options) {
	const { marker, waitMs, pollMs, logPollMs, log } = options;
	const deadline = Date.now() + waitMs;
	const logType = device.platform === 'android' ? 'logcat' : 'syslog';
	let liveLog = true;
	let nextLog = 0;
	let lastError;
	await sleep(2_000);
	while (Date.now() < deadline) {
		try {
			const source = await client.source(sessionId);
			const text = decodeEntities(source);
			const modes = screenModes(text, marker);
			if (hasBothModes(modes)) return { modes, via: 'screen', text };
		} catch (error) {
			if (isGone(error)) return { ended: true, error };
			lastError = error;
		}
		if (liveLog && Date.now() >= nextLog) {
			nextLog = Date.now() + logPollMs;
			try {
				const lines = logText(await client.getLog(sessionId, logType));
				const modes = logModes(lines, marker);
				if (hasBothModes(modes)) return { modes, via: 'live-log', text: lines };
				const h2Error = errorFromLog(lines);
				if (h2Error) return { failed: true, h2Error, text: lines };
			} catch (error) {
				if (isUnsupported(error)) {
					liveLog = false;
					log(
						`  the ${logType} log is not available live; the device log is read after the session`,
					);
				} else if (isGone(error)) {
					return { ended: true, error };
				}
			}
		}
		await sleep(pollMs);
	}
	return { timedOut: true, error: lastError };
}

/** Saves the screen and its text, which an app may show the result on. */
async function captureScreen(client, sessionId, prefix, redact, log) {
	const captured = { sourceText: '' };
	try {
		const png = await client.screenshot(sessionId);
		if (png) {
			const path = `${prefix}-screenshot.png`;
			writeBase64(path, png);
			captured.screenshot = path;
		}
	} catch (error) {
		log(`  the screenshot failed: ${error.message}`);
	}
	try {
		const source = await client.source(sessionId);
		writeText(`${prefix}-screen.xml`, redact(source));
		captured.source = `${prefix}-screen.xml`;
		captured.sourceText = source;
	} catch (error) {
		log(`  the screen dump failed: ${error.message}`);
	}
	return captured;
}

/** Ends the session, and ignores an ending that the cloud already did. */
async function endSession(client, sessionId, log) {
	try {
		await client.deleteSession(sessionId);
	} catch (error) {
		if (!isGone(error)) log(`  ending the session failed: ${error.message}`);
	}
}

/** The session record on the REST API, found by the driver session ID or by its build and name. */
async function resolveDetails(credentials, sessionId, names, device, options) {
	const { fetchFn, redact, log, waitMs } = options;
	const deadline = Date.now() + waitMs;
	let last;
	let said = false;
	while (Date.now() < deadline) {
		try {
			const details = await fetchSession(credentials, sessionId, { fetchFn, redact });
			if (details?.hashed_id || details?.device_logs_url) return details;
		} catch (error) {
			last = error;
		}
		try {
			const details = await findSessionByBuild(credentials, {
				buildName: names.build,
				sessionName: names.session,
				device: device.device,
				fetchFn,
				redact,
			});
			if (details?.hashed_id) return details;
		} catch (error) {
			last = error;
		}
		if (!said) {
			said = true;
			log('  waiting for the session record');
		}
		await sleep(3_000);
	}
	log(`  no session record after ${Math.round(waitMs / 1000)} s${last ? `: ${last.message}` : ''}`);
	return undefined;
}

/** Reads both modes from the most authoritative source that has each, with the screen text. */
function pickModes(deviceLog, live, appiumLog, captured, marker) {
	const fromDeviceLog = logModes(deviceLog, marker);
	const fromLive = live?.modes ?? {};
	const fromAppium = logModes(appiumLog, marker);
	const screen = decodeEntities(captured?.sourceText ?? '');
	const fromScreen = screenModes(screen, marker);
	const modes = {
		js: fromDeviceLog.js ?? fromLive.js ?? fromAppium.js ?? fromScreen.js,
		native: fromDeviceLog.native ?? fromLive.native ?? fromAppium.native ?? fromScreen.native,
	};
	let via = 'none';
	if (fromDeviceLog.js && fromDeviceLog.native) via = 'device-log';
	else if (fromLive.js && fromLive.native) via = live.via ?? 'live-log';
	else if (fromAppium.js && fromAppium.native) via = 'appium-log';
	else if (fromScreen.js && fromScreen.native) via = 'screen';
	else if (hasBothModes(modes)) via = 'mixed';
	return { modes, via, screen };
}

/** Runs one device and returns its record. */
async function runDevice(device, app, context) {
	const { credentials, redact, build, marker, waitMs, pollMs, logPollMs, fetchFn, log } = context;
	const started = Date.now();
	const startedAt = new Date().toISOString();
	const names = { build, session: `${device.key} h2 replay` };
	const prefixBase = join(context.artifactsDir, safeName(build), device.key);
	const client = appiumClient(HUB_URL, authHeaders(credentials), { fetchFn, redact });

	log(`\n${device.key}: opening a session on ${appDeviceLabel(device)}`);
	let sessionId;
	try {
		sessionId = await client.newSession(
			appCapabilities(device, app.appUrl, names, credentials, {
				intentArguments: context.intentArguments,
			}),
		);
	} catch (error) {
		log(`${device.key}: the session did not open: ${error.message}`);
		return failedRecord(
			device,
			app,
			startedAt,
			started,
			`the session did not open: ${error.message}`,
			{ commit: context.commit ?? null, bundle: context.bundle ?? null },
		);
	}
	log(`${device.key}: session ${sessionId}`);

	let live;
	let captured = {};
	try {
		live = await waitForResult(client, sessionId, device, {
			marker,
			waitMs,
			pollMs,
			logPollMs,
			log,
		});
		if (hasBothModes(live.modes))
			log(
				`${device.key}: both modes appeared on the ${live.via === 'screen' ? 'screen' : 'live log'} in ${Math.round((Date.now() - started) / 1000)} s`,
			);
		else if (live.ended) log(`${device.key}: the session ended: ${live.error.message}`);
		else if (live.failed) log(`${device.key}: the app reported an error: ${live.h2Error}`);
		else
			log(
				`${device.key}: the two modes did not both appear in ${Math.round(waitMs / 1000)} s; ending the session and reading its device log`,
			);
		if (!hasBothModes(live?.modes))
			captured = await captureScreen(client, sessionId, prefixBase, redact, log);
	} catch (error) {
		log(`${device.key}: the wait failed: ${error.message}`);
	} finally {
		await endSession(client, sessionId, log);
	}

	const details = await resolveDetails(credentials, sessionId, names, device, {
		fetchFn,
		redact,
		log,
		waitMs: DEFAULTS.detailWaitMs,
	});

	let deviceLog = '';
	if (details) {
		try {
			deviceLog = await fetchDeviceLog(credentials, details, { fetchFn, redact });
		} catch (error) {
			log(`${device.key}: the device log did not arrive: ${error.message}`);
		}
	}
	let appiumLog = '';
	if (!hasBothModes(logModes(deviceLog, marker)) && details) {
		try {
			appiumLog = await fetchAppiumLog(credentials, details, {
				fetchFn,
				redact,
				attempts: 3,
				gapMs: 2_000,
			});
		} catch {
			// An Appium log is a last source; its absence does not change the result.
		}
	}

	const picked = pickModes(deviceLog, live, appiumLog, captured, marker);
	const modes = picked.modes;
	const meta =
		parseMarkerFromLog(deviceLog, 'H2META') ??
		parseMarkerFromLog(appiumLog, 'H2META') ??
		parseMarker(decodeEntities(captured?.sourceText ?? ''), 'H2META');
	const sessionLink = details?.browser_url ?? null;
	const artifacts = { ...captured };
	if (artifacts.screenshot)
		artifacts.screenshot = relative(import.meta.dirname, artifacts.screenshot);
	if (artifacts.source) artifacts.source = relative(import.meta.dirname, artifacts.source);

	if (hasBothModes(modes)) {
		const js = modeRecord(modes.js);
		const native = modeRecord(modes.native);
		const problems = [
			...modeProblems('js', modes.js, context.expectedRuntime),
			...modeProblems('native', modes.native, context.expectedRuntime),
		];
		const accepted = problems.length === 0;
		if (context.saveLogs && deviceLog)
			writeText(`${prefixBase}-device.log`, tail(redact(deviceLog)));
		if (details?.hashed_id)
			await markSession(
				credentials,
				details.hashed_id,
				accepted,
				accepted
					? `both modes accepted from ${picked.via}`
					: `two-mode result rejected: ${problems.join('; ')}`,
				{ fetchFn, redact },
			).catch((error) => log(`${device.key}: marking the session failed: ${error.message}`));
		log(
			accepted
				? `${device.key}: both modes from the ${picked.via}: js p50 ${js.percentiles.p50} p95 ${js.percentiles.p95} ms, native p50 ${native.percentiles.p50} p95 ${native.percentiles.p95} ms, ${native.nativeCallsPerFrame} native calls per frame`
				: `${device.key}: rejected, ${problems.join('; ')}`,
		);
		return {
			...baseRecord(device, app, startedAt, started),
			runtime: native.runtime ?? runtimeFromMeta(meta) ?? device.runtimeFallback ?? null,
			commit: context.commit ?? null,
			frames: native.frames,
			percentiles: native.percentiles,
			unit: native.unit ?? 'ms',
			source: picked.via,
			session: sessionLink,
			status: accepted ? 'ok' : 'rejected',
			accepted,
			modes: { js, nativeHook: native },
			workload: native.workload,
			bundle: context.bundle ?? null,
			...(accepted ? {} : { error: `the two-mode result is not accepted: ${problems.join('; ')}` }),
			meta: meta ?? null,
			raw: modes.native,
		};
	}

	const missing = [];
	if (!modes.js) missing.push('js');
	if (!modes.native) missing.push('native');
	const appError =
		live?.h2Error ??
		errorFromLog(deviceLog) ??
		errorFromLog(appiumLog) ??
		errorFromLog(captured?.sourceText);
	const reason = appError
		? `the app reported: ${appError}`
		: live?.ended
			? 'the session ended before the app wrote both results'
			: missing.length > 0
				? `the ${missing.join(' and ')} result is missing`
				: live?.timedOut
					? `both ${marker} results did not appear in ${Math.round(waitMs / 1000)} s`
					: `both ${marker} results are missing`;
	if (deviceLog) writeText(`${prefixBase}-device.log`, tail(redact(deviceLog)));
	if (appiumLog) writeText(`${prefixBase}-appium.log`, tail(redact(appiumLog)));
	if (details?.hashed_id)
		await markSession(credentials, details.hashed_id, false, reason, { fetchFn, redact }).catch(
			(error) => log(`${device.key}: marking the session failed: ${error.message}`),
		);
	log(`${device.key}: no two-mode result: ${reason}`);
	return failedRecord(device, app, startedAt, started, reason, {
		session: sessionLink,
		artifacts,
		commit: context.commit ?? null,
		bundle: context.bundle ?? null,
		source: picked.via,
		modes: {
			js: modes.js ? modeRecord(modes.js) : null,
			nativeHook: modes.native ? modeRecord(modes.native) : null,
		},
		meta: meta ?? null,
	});
}

/** A line that describes one device's record. */
function describeRecord(record) {
	const head = `${record.key.padEnd(10)} ${record.device} (${record.os})`;
	if (record.status !== 'ok') return `${head}  ${record.status.toUpperCase()}  ${record.error}`;
	const figures = (mode) =>
		mode?.percentiles && typeof mode.percentiles.p50 === 'number'
			? `p50 ${mode.percentiles.p50} p95 ${mode.percentiles.p95} ${mode.unit ?? 'ms'}`
			: 'missing';
	const js = record.modes?.js;
	const native = record.modes?.nativeHook;
	return `${head}  ok  js ${figures(js)}  native ${figures(native)}  ${native?.nativeCallsPerFrame ?? '?'} native calls/frame  via ${record.source}`;
}

async function main() {
	const { options, rest } = parseOptions(process.argv.slice(2), {
		values: [
			'--app',
			'--apps',
			'--platform',
			'--only',
			'--build',
			'--wait',
			'--parallel',
			'--marker',
			'--out',
			'--custom-id',
			'--expect-runtime',
		],
		rawValues: ['--intent-arguments'],
		flags: ['--dry-run', '--save-logs', '--help', '--android-jit'],
	});
	if (options.help) {
		console.log(USAGE);
		return 0;
	}

	let redact = (text) => String(text);
	const credentials = readCredentials();
	redact = makeRedactor(credentials);

	const build = options.build ?? `h2-native-${buildStamp()}`;
	const marker = options.marker ?? DEFAULT_MARKER;
	const waitMs = positiveNumber(options.wait, DEFAULTS.waitSeconds, '--wait') * 1_000;
	const askedParallel = positiveNumber(options.parallel, 1, '--parallel');
	const appsFile = options.apps ?? DEFAULTS.apps;
	const out = options.out ?? DEFAULTS.out;
	const appSource = options.app ?? rest[0];
	const dryRun = Boolean(options.dryRun);
	const log = (line) => console.log(redact(line));

	const commit = repoCommit();
	const bundle = bundleInfo();
	log(`build: ${build}${commit ? ` (commit ${commit.slice(0, 12)})` : ''}`);
	log(
		bundle
			? `bundle: ${bundle.bytes} bytes, ${bundle.sha256}`
			: 'bundle: not found at bench/native-h2/replay/replay-bench.js',
	);
	const apps = await resolveApps(
		appSource,
		{ appsFile, platform: options.platform, customId: options.customId, dryRun },
		credentials,
		redact,
		log,
	);

	const selected = pickDevices(listOption(options.only), APP_DEVICES);
	const missing = selected.filter((device) => !apps[device.platform]);
	if (missing.length > 0)
		throw new Error(
			`no uploaded app for ${missing.map((device) => `${device.key} (${device.platform})`).join(', ')}; upload one, or pick other devices with --only`,
		);
	const intentArguments =
		options.intentArguments || (options.androidJit ? '--ez jit true' : undefined);
	const expectedRuntime = options.expectRuntime || undefined;
	if (intentArguments && selected.some((device) => device.platform !== 'android'))
		throw new Error(
			'--android-jit and --intent-arguments apply to Android only; use --only galaxys24,pixel9',
		);

	const [plan, listed] = await Promise.all([
		fetchPlan(credentials, { redact }),
		fetchDevices(credentials, { redact }),
	]);
	const problems = appDeviceProblems(selected, listed);
	if (problems.length > 0)
		throw new Error(`the device matrix does not fit App Automate:\n  ${problems.join('\n  ')}`);
	const freeSessions = plan.parallel_sessions_max_allowed - plan.parallel_sessions_running;
	if (freeSessions < 1)
		throw new Error(
			`all ${plan.parallel_sessions_max_allowed} parallel sessions of the ${plan.automate_plan} plan are in use; end them on the dashboard, or wait`,
		);
	const parallel = Math.min(askedParallel, freeSessions);

	log(
		`plan: ${plan.automate_plan}, ${plan.parallel_sessions_max_allowed} parallel sessions, ${plan.parallel_sessions_running} running`,
	);
	log(`devices: ${selected.length} sessions, up to ${parallel} at a time`);
	for (const device of selected) {
		const app = apps[device.platform];
		log(`  ${device.key}: ${appDeviceLabel(device)}  app ${app.appUrl}`);
	}
	if (intentArguments) log(`android intent arguments: ${intentArguments}`);
	if (expectedRuntime) log(`expected runtime: ${expectedRuntime}`);
	if (dryRun) {
		log('dry run: no session was started');
		return 0;
	}

	const context = {
		credentials,
		redact,
		build,
		commit,
		bundle,
		marker,
		intentArguments,
		expectedRuntime,
		waitMs,
		pollMs: DEFAULTS.pollMs,
		logPollMs: DEFAULTS.logPollMs,
		fetchFn: fetch,
		artifactsDir: DEFAULTS.artifacts,
		saveLogs: Boolean(options.saveLogs),
		log,
	};
	const results = await runPool(selected, parallel, (device) =>
		runDevice(device, apps[device.platform], context),
	);

	const stored = readJson(out);
	const byKey = new Map();
	for (const record of stored?.results ?? []) byKey.set(record.key, record);
	for (const record of results) byKey.set(record.key, record);
	const order = new Map(APP_DEVICES.map((device, index) => [device.key, index]));
	const merged = [...byKey.values()].sort(
		(a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99),
	);
	const appRecords = Object.fromEntries(
		Object.entries(apps).map(([platform, app]) => [
			platform,
			{
				appUrl: app.appUrl,
				customId: app.customId ?? null,
				fileName: app.fileName ?? null,
				sha256: app.sha256 ?? null,
				sizeBytes: app.sizeBytes ?? null,
			},
		]),
	);
	writeJson(out, {
		generatedAt: new Date().toISOString(),
		build,
		commit,
		bundle,
		marker,
		...(intentArguments && { intentArguments }),
		...(expectedRuntime && { expectedRuntime }),
		apps: appRecords,
		comparison: merged.map(comparisonOf).filter(Boolean),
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
