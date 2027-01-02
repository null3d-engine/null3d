#!/usr/bin/env node
// Runs the H2 benchmark app on the device matrix in the device cloud: one session per device,
// one after the other, then reads the result from the device log, a live log, or the screen. It writes
// one record per device to results.json and never prints the account's credentials.
//
//   node bench/native-h2/runner/run.mjs --apps apps.json --dry-run
//   node bench/native-h2/runner/run.mjs --apps apps.json
//   node bench/native-h2/runner/run.mjs --app app.ipa --platform ios --only iphone17,ipadpro13

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { appiumClient } from './lib/appium.mjs';
import { PLATFORMS, platformOf, readApp, readApps, uploadApp } from './lib/apps.mjs';
import { listOption, parseOptions, positiveNumber } from './lib/cli.mjs';
import { APP_DEVICES, deviceLabel, launchOf, osText, pickDevices } from './lib/devices.mjs';
import {
	describeFrames,
	framesEnded,
	framesFromLog,
	judgeFrames,
	loadReference,
} from './lib/frame-result.mjs';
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
import { isGone, phoneService } from './lib/phone-service.mjs';
import { acceptResults, corpusOf, MODE_KEYS, modeRecord, modeResults } from './lib/result.mjs';
import {
	acceptScene,
	SCENE_MODE_KEYS,
	sceneOf,
	sceneRecord,
	scenesFromLog,
	scenesFromText,
} from './lib/scene-result.mjs';
import {
	buildStamp,
	readJson,
	safeName,
	sha256,
	sleep,
	writeBase64,
	writeJson,
	writeText,
} from './lib/util.mjs';

const USAGE = `usage: node bench/native-h2/runner/run.mjs [options]

The app comes from --app or from the app record. --app takes an lt:// URL, an app file that this
command uploads, or an app record's JSON file.

Options:
  --app <source>       an lt:// URL, an .ipa or .apk file, or an app record
  --apps <file>        the app record; by default ./apps.json
  --platform <name>    ios or android, for an lt:// URL or an app file
  --only <keys>        the device keys to run, comma separated; by default all four
  --build <name>       the build name on the dashboard; by default from the time
  --wait <seconds>     how long one device may take before its session ends; default 240
  --marker <text>      the prefix before the result JSON; default H2RESULT
  --out <file>         the results file; by default ./results.json
  --android-jit        launch the Android app with the jit boolean extra
  --intent-arguments <args>  the Appium optionalIntentArguments for Android
  --expect-runtime <label>   reject a mode whose runtime differs from this label
  --expect-v2          require the four v2 modes and the corpus
  --scene              run or check a scene result (H2SCENE) instead of the binding result
  --frame              run or check the recorded frame's app (CREEK_RESULT), and save its pictures
  --reference <file>   with --frame, the picture to judge with
  --limits <file>      with --frame, limits from creek-frame/web/limits.mjs for another GPU
  --allow-shader-changes <n>  with --frame, how many shaders the app may change; default 0
  --hub <url>          with --frame, a local Appium server in place of the device cloud
  --udid <serial>      the device of the local server
  --check-result <file>  check a saved result or log, and start nothing
  --save-logs          save each device log, redacted, under artifacts/
  --dry-run            check the credentials, the free phone and the devices, and start nothing
  --help               print this text

Device keys: ${APP_DEVICES.map((device) => device.key).join(', ')}`;

const DEFAULTS = {
	apps: join(import.meta.dirname, 'apps.json'),
	out: join(import.meta.dirname, 'results.json'),
	artifacts: join(import.meta.dirname, 'artifacts'),
	waitSeconds: 240,
	pollMs: 4_000,
	logPollMs: 15_000,
};

const UNSUPPORTED = new Set([
	'unknown command',
	'unknown method',
	'unsupported operation',
	'not implemented',
	'invalid argument',
	'no such command',
]);

/** The Appium error codes, and messages, that say that a command is not offered. */
const isUnsupported = (error) =>
	error?.name === 'AppiumError' &&
	(UNSUPPORTED.has(error.code) || /not (supported|implemented)|unsupported/i.test(error.message));

/** The tail of a long text, which holds the newest lines. */
function tail(text, limit = 4_000_000) {
	return text.length > limit ? `[earlier lines left out]\n${text.slice(-limit)}` : text;
}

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

/** The result markers that the v2 app writes beside the v1 marker. */
const V2_MARKER = 'H2V2RESULT';
const CORPUS_MARKER = 'H2CORPUS';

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

/** Every result that a text holds: the v1, v2 and corpus markers, and its bare JSON objects. */
function resultsFromText(text, marker) {
	const raws = [
		...parseMarkers(text, marker),
		...parseMarkers(text, V2_MARKER),
		...parseMarkers(text, CORPUS_MARKER),
		...jsonObjects(text),
	];
	return { raws, modes: modeResults(raws), corpus: corpusOf(raws) };
}

/** Every result that a log holds, from its lines as they came and as the app split them. */
function resultsFromLog(text, marker) {
	const raws = [
		...parseMarkersFromLog(text, marker),
		...parseMarkersFromLog(text, V2_MARKER),
		...parseMarkersFromLog(text, CORPUS_MARKER),
	];
	return { raws, modes: modeResults(raws), corpus: corpusOf(raws) };
}

/** Whether the two v1 modes, which every app launch reports, were found. */
const hasV1Modes = (modes) => Boolean(modes?.js && modes?.nativeHook);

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

/** Resolves the app URLs for the platforms that the run needs. */
async function resolveApps(appSource, { appsFile, dryRun, platform }, service) {
	if (appSource?.startsWith('lt://')) {
		if (!PLATFORMS.includes(platform))
			throw new Error('--app lt://... needs --platform ios or android');
		return { [platform]: { platform, appUrl: appSource, source: 'the command line' } };
	}
	if (appSource && (platform ?? platformOf(appSource))) {
		const given = readApp(appSource, platform);
		service.log(`app: ${given.text}`);
		const { app } = given;
		return {
			[app.platform]: dryRun
				? { ...app, appUrl: '(would upload)' }
				: await uploadApp(service, given, appsFile),
		};
	}

	const recordFile = appSource ?? appsFile;
	const apps = readApps(recordFile);
	if (Object.keys(apps).length === 0)
		throw new Error(
			`no app record at ${recordFile}: upload an app with upload.mjs, or pass --app with an lt:// URL or an app file`,
		);
	return apps;
}

/** Waits for the result on the screen or in the live log, and returns where it found it. */
async function waitForResult(client, sessionId, device, options) {
	const { marker, waitMs, pollMs, logPollMs, expectV2, scene, log } = options;
	const deadline = Date.now() + waitMs;
	const logType = device.platform === 'android' ? 'logcat' : 'syslog';
	const readText = (text) => (scene ? scenesFromText(text) : resultsFromText(text, marker));
	const readLog = (text) => (scene ? scenesFromLog(text) : resultsFromLog(text, marker));
	const complete = (result) =>
		scene
			? Boolean(result.scene)
			: hasV1Modes(result.modes) &&
				(!expectV2 ||
					Boolean(result.modes.nativeObjects && result.modes.nativePacked && result.corpus));
	let liveLog = true;
	let nextLog = 0;
	let lastError;
	await sleep(2_000);
	while (Date.now() < deadline) {
		try {
			const source = await client.source(sessionId);
			const text = decodeEntities(source);
			const result = readText(text);
			if (complete(result)) return { ...result, via: 'screen', text };
		} catch (error) {
			if (isGone(error)) return { ended: true, error };
			lastError = error;
		}
		if (liveLog && Date.now() >= nextLog) {
			nextLog = Date.now() + logPollMs;
			try {
				const lines = logText(await client.getLog(sessionId, logType));
				const result = readLog(lines);
				if (complete(result)) return { ...result, via: 'live-log', text: lines };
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

/**
 * Waits until the recorded frame's app has run all its records. Each read of the live log may give
 * only the lines since the last one, so the lines add up here.
 */
async function waitForFrames(client, sessionId, { waitMs, pollMs, log }) {
	const deadline = Date.now() + waitMs;
	let text = '';
	while (Date.now() < deadline) {
		try {
			text += `${logText(await client.getLog(sessionId, 'logcat'))}\n`;
			if (framesEnded(framesFromLog(text))) return text;
		} catch (error) {
			log(`  the live log: ${error.message}`);
			if (isGone(error)) return text;
		}
		await sleep(pollMs);
	}
	log(`  the app did not finish in ${Math.round(waitMs / 1000)} s`);
	return text;
}

/** Copies the app's pictures out of the device. Gives the file of each record that arrived. */
async function pullPictures(client, sessionId, pictures, prefix, log) {
	const files = {};
	for (const { record, path } of pictures) {
		const file = `${prefix}-${safeName(record)}.png`;
		// A cloud phone gives the shared folder as /sdcard/Android/data/<package>; the app's own
		// folder is the fallback for a local Appium server.
		const shared = path.replace(/^\/storage\/emulated\/0\//, '/sdcard/');
		for (const from of [...new Set([path, shared, `@dev.null3d.creekframe/files/${record}.png`])]) {
			try {
				writeBase64(file, await client.pullFile(sessionId, from));
				files[record] = file;
				break;
			} catch (error) {
				log(`  no picture from ${from}: ${error.message.slice(0, 300)}`);
			}
		}
		if (files[record]) continue;
		// Where the driver allows mobile: shell, read the app's own copy as base64 and check that the
		// answer is a PNG.
		const name = basename(path);
		const attempts = [
			['run-as', ['dev.null3d.creekframe', 'base64', `files/${name}`]],
			['base64', [path]],
		];
		for (const [command, args] of attempts) {
			try {
				const text = await client.shell(sessionId, command, args);
				const data = String(text).replace(/\s+/g, '');
				const bytes = Buffer.from(data, 'base64');
				if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG')
					throw new Error('the shell answer is not a PNG');
				writeBase64(file, data);
				files[record] = file;
				log(`  copied picture ${record} through the device shell (${command})`);
				break;
			} catch (error) {
				log(`  no picture from shell ${command}: ${error.message.slice(0, 300)}`);
			}
		}
	}
	return files;
}

/** Runs the recorded frame's app in an open session, ends the session and returns the record. */
async function runFrames(client, sessionId, device, app, context, prefix, start) {
	const { redact, log, close } = context;
	let live = '';
	let captured = {};
	let files = {};
	let ended;
	try {
		live = await waitForFrames(client, sessionId, context);
		captured = await captureScreen(client, sessionId, prefix, redact, log);
		files = await pullPictures(client, sessionId, framesFromLog(live).pictures, prefix, log);
	} finally {
		ended = await close(sessionId, (text) => framesEnded(framesFromLog(text)));
	}
	const { log: deviceLog, mark } = ended;
	const fromDevice = framesFromLog(deviceLog);
	const whole = framesEnded(fromDevice);
	const result = whole ? fromDevice : framesFromLog(live);
	writeText(`${prefix}-device.log`, tail(redact(whole ? deviceLog : live)));
	const judged = judgeFrames(result, { files, ...context.frameRules });
	const { accepted } = judged;
	const summary = [describeFrames(judged), ...judged.problems].join('\n');
	await mark(accepted);
	log(`${device.key}: ${accepted ? 'accepted' : 'REJECTED'}\n${summary}`);
	return {
		...baseRecord(device, app, start.at, start.ms),
		resultVersion: 'frame',
		commit: context.commit ?? null,
		source: whole ? 'device-log' : 'live-log',
		session: sessionId,
		status: accepted ? 'ok' : 'rejected',
		accepted,
		...(accepted ? {} : { error: judged.problems.join('; ') }),
		adapter: result.adapter ?? null,
		judged: judged.records,
		frames: result.frames,
		artifacts: {
			pictures: Object.values(files).map((file) => relative(import.meta.dirname, file)),
			...(captured.screenshot && {
				screenshot: relative(import.meta.dirname, captured.screenshot),
			}),
		},
	};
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

/** Reads every mode, and the corpus, from the most authoritative source that has each. */
function pickModes(deviceLog, live, captured, marker) {
	const fromDeviceLog = resultsFromLog(deviceLog, marker);
	const fromLive = live ?? {};
	const screen = decodeEntities(captured?.sourceText ?? '');
	const fromScreen = resultsFromText(screen, marker);
	const sources = [fromDeviceLog, fromLive, fromScreen];
	const modes = {};
	for (const mode of MODE_KEYS)
		modes[mode] = sources.map((source) => source.modes?.[mode]).find(Boolean);
	const corpus = sources.map((source) => source.corpus).find(Boolean);
	let via = 'none';
	if (hasV1Modes(fromDeviceLog.modes)) via = 'device-log';
	else if (hasV1Modes(fromLive.modes)) via = fromLive.via ?? 'live-log';
	else if (hasV1Modes(fromScreen.modes)) via = 'screen';
	else if (hasV1Modes(modes)) via = 'mixed';
	return { modes, corpus, via, screen };
}

/** Reads a scene result from the most authoritative source that has one, with the screen text. */
function pickScene(deviceLog, live, captured) {
	const screen = decodeEntities(captured?.sourceText ?? '');
	const candidates = [
		['device-log', scenesFromLog(deviceLog).scene],
		[live?.via ?? 'live-log', live?.scene],
		['screen', scenesFromText(screen).scene],
	];
	const found = candidates.find(([, scene]) => scene);
	return { scene: found?.[1], via: found?.[0] ?? 'none', screen };
}

/** Runs one device and returns its record. */
async function runDevice(device, app, context) {
	const { service, redact, build, marker, waitMs, pollMs, logPollMs, log } = context;
	const started = Date.now();
	const startedAt = new Date().toISOString();
	const names = { build, session: `${device.key} h2 replay` };
	const prefixBase = join(context.artifactsDir, safeName(build), device.key);
	const { client } = service;

	log(`\n${device.key}: opening a session on ${deviceLabel(device)}`);
	let sessionId;
	try {
		sessionId = (
			await service.open(app.appUrl, device, names, { launch: launchOf(device, context) })
		).id;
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
	if (context.frame)
		return runFrames(client, sessionId, device, app, context, prefixBase, {
			at: startedAt,
			ms: started,
		});

	const completeIn = (text) =>
		context.scene
			? Boolean(scenesFromLog(text).scene)
			: hasV1Modes(resultsFromLog(text, marker).modes);
	let live;
	let captured = {};
	let ended;
	try {
		live = await waitForResult(client, sessionId, device, {
			marker,
			waitMs,
			pollMs,
			logPollMs,
			expectV2: context.expectV2,
			scene: context.scene,
			log,
		});
		const liveComplete = context.scene ? Boolean(live.scene) : hasV1Modes(live.modes);
		if (liveComplete)
			log(
				`${device.key}: the required results appeared on the ${live.via === 'screen' ? 'screen' : 'live log'} in ${Math.round((Date.now() - started) / 1000)} s`,
			);
		else if (live.ended) log(`${device.key}: the session ended: ${live.error.message}`);
		else if (live.failed) log(`${device.key}: the app reported an error: ${live.h2Error}`);
		else
			log(
				`${device.key}: the required results did not appear in ${Math.round(waitMs / 1000)} s; ending the session and reading its device log`,
			);
		if (!liveComplete) captured = await captureScreen(client, sessionId, prefixBase, redact, log);
	} catch (error) {
		log(`${device.key}: the wait failed: ${error.message}`);
	} finally {
		const gaveResult = Boolean(live?.scene) || hasV1Modes(live?.modes);
		// An iPhone's device log does not carry the lines of the app, so no result makes it whole.
		const expectsResult = gaveResult && device.platform !== 'ios';
		ended = await context.close(sessionId, expectsResult ? completeIn : undefined);
	}
	const { log: deviceLog, mark } = ended;

	const picked = pickModes(deviceLog, live, captured, marker);
	const modes = picked.modes;
	const meta =
		parseMarkerFromLog(deviceLog, 'H2META') ??
		parseMarker(decodeEntities(captured?.sourceText ?? ''), 'H2META');
	const artifacts = { ...captured };
	if (artifacts.screenshot)
		artifacts.screenshot = relative(import.meta.dirname, artifacts.screenshot);
	if (artifacts.source) artifacts.source = relative(import.meta.dirname, artifacts.source);

	if (context.scene) {
		const pickedScene = pickScene(deviceLog, live, captured);
		if (!pickedScene.scene) {
			const appError =
				live?.h2Error ?? errorFromLog(deviceLog) ?? errorFromLog(captured?.sourceText);
			const reason = appError
				? `the app reported: ${appError}`
				: live?.ended
					? 'the session ended before the app wrote the scene result'
					: live?.timedOut
						? `the H2SCENE result did not appear in ${Math.round(waitMs / 1000)} s`
						: 'the H2SCENE result is missing';
			if (deviceLog) writeText(`${prefixBase}-device.log`, tail(redact(deviceLog)));
			await mark(false);
			log(`${device.key}: no scene result: ${reason}`);
			return failedRecord(device, app, startedAt, started, reason, {
				session: sessionId,
				artifacts,
				commit: context.commit ?? null,
				bundle: context.bundle ?? null,
				source: pickedScene.via,
				resultVersion: 'scene',
				meta: meta ?? null,
			});
		}

		const checked = acceptScene({
			scene: pickedScene.scene,
			expectedRuntime: context.expectedRuntime,
		});
		const accepted = checked.accepted;
		const sceneRec = sceneRecord(pickedScene.scene);
		if (context.saveLogs && deviceLog)
			writeText(`${prefixBase}-device.log`, tail(redact(deviceLog)));
		await mark(accepted);
		const figureText = SCENE_MODE_KEYS.filter((mode) => sceneRec.modes[mode])
			.map(
				(mode) =>
					`${mode} busy ${sceneRec.modes[mode].busy?.median} update ${sceneRec.modes[mode].update?.median} ms`,
			)
			.join(', ');
		log(
			accepted
				? `${device.key}: scene result from the ${pickedScene.via}: ${figureText}`
				: `${device.key}: rejected, ${checked.problems.join('; ')}`,
		);
		return {
			...baseRecord(device, app, startedAt, started),
			resultVersion: 'scene',
			runtime: sceneRec.runtime ?? runtimeFromMeta(meta) ?? device.runtimeFallback ?? null,
			commit: context.commit ?? null,
			label: sceneRec.label,
			measuredAt: sceneRec.measuredAt,
			source: pickedScene.via,
			session: sessionId,
			status: accepted ? 'ok' : 'rejected',
			accepted,
			modes: sceneRec.modes,
			sweep: sceneRec.sweep,
			perObjectSlope: sceneRec.perObjectSlope,
			commandCost: sceneRec.commandCost,
			bundle: context.bundle ?? null,
			...(accepted
				? {}
				: { error: `the scene result is not accepted: ${checked.problems.join('; ')}` }),
			meta: meta ?? null,
			raw: pickedScene.scene,
		};
	}

	if (hasV1Modes(modes)) {
		const js = modeRecord(modes.js, 'js');
		const native = modeRecord(modes.nativeHook, 'nativeHook');
		const checked = acceptResults({
			modes,
			corpus: picked.corpus,
			expectV2: context.expectV2,
			expectedRuntime: context.expectedRuntime,
		});
		const accepted = checked.accepted;
		const problems = checked.problems;
		const modeRecords = {};
		for (const mode of MODE_KEYS) {
			if (modes[mode]) modeRecords[mode] = modeRecord(modes[mode], mode);
		}
		if (context.saveLogs && deviceLog)
			writeText(`${prefixBase}-device.log`, tail(redact(deviceLog)));
		await mark(accepted);
		log(
			accepted
				? `${device.key}: ${checked.version} result from the ${picked.via}: js p50 ${js.percentiles.p50} p95 ${js.percentiles.p95} ms, native p50 ${native.percentiles.p50} p95 ${native.percentiles.p95} ms, ${native.nativeCallsPerFrame} native calls per frame`
				: `${device.key}: rejected, ${problems.join('; ')}`,
		);
		return {
			...baseRecord(device, app, startedAt, started),
			resultVersion: checked.version,
			runtime: native.runtime ?? runtimeFromMeta(meta) ?? device.runtimeFallback ?? null,
			commit: context.commit ?? null,
			frames: native.frames,
			percentiles: native.percentiles,
			unit: native.unit ?? 'ms',
			source: picked.via,
			session: sessionId,
			status: accepted ? 'ok' : 'rejected',
			accepted,
			modes: modeRecords,
			workload: native.workload,
			corpus: picked.corpus ?? null,
			bundle: context.bundle ?? null,
			...(accepted
				? {}
				: { error: `the ${checked.version} result is not accepted: ${problems.join('; ')}` }),
			meta: meta ?? null,
			raw: modes.nativeHook,
		};
	}

	const missing = [];
	if (!modes.js) missing.push('js');
	if (!modes.nativeHook) missing.push('nativeHook');
	const appError = live?.h2Error ?? errorFromLog(deviceLog) ?? errorFromLog(captured?.sourceText);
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
	await mark(false);
	log(`${device.key}: no two-mode result: ${reason}`);
	return failedRecord(device, app, startedAt, started, reason, {
		session: sessionId,
		artifacts,
		commit: context.commit ?? null,
		bundle: context.bundle ?? null,
		source: picked.via,
		modes: {
			js: modes.js ? modeRecord(modes.js, 'js') : null,
			nativeHook: modes.nativeHook ? modeRecord(modes.nativeHook, 'nativeHook') : null,
			...(modes.nativeObjects && {
				nativeObjects: modeRecord(modes.nativeObjects, 'nativeObjects'),
			}),
			...(modes.nativePacked && { nativePacked: modeRecord(modes.nativePacked, 'nativePacked') }),
		},
		corpus: picked.corpus ?? null,
		meta: meta ?? null,
	});
}

/** A line that describes one device's record. */
function describeRecord(record) {
	if (record.resultVersion === 'frame')
		return `${record.key}  ${record.status}  ${record.error ?? 'errors, counts and picture are right'}`;
	const head = `${record.key.padEnd(10)} ${record.device} (${record.os})`;
	if (record.status !== 'ok') return `${head}  ${record.status.toUpperCase()}  ${record.error}`;
	if (record.resultVersion === 'scene') {
		const modes = record.modes ?? {};
		const figures = SCENE_MODE_KEYS.filter((mode) => modes[mode])
			.map(
				(mode) =>
					`${mode} busy ${modes[mode].busy?.median} update ${modes[mode].update?.median} ms`,
			)
			.join('  ');
		return `${head}  ok  scene ${figures}  via ${record.source}`;
	}
	const figures = (mode) =>
		mode?.percentiles && typeof mode.percentiles.p50 === 'number'
			? `p50 ${mode.percentiles.p50} p95 ${mode.percentiles.p95} ${mode.unit ?? 'ms'}`
			: 'missing';
	const js = record.modes?.js;
	const native = record.modes?.nativeHook;
	return `${head}  ok  js ${figures(js)}  native ${figures(native)}  ${native?.nativeCallsPerFrame ?? '?'} native calls/frame  via ${record.source}`;
}

/**
 * Reads a saved scene result and applies the scene rules: every mode, the busy and update figures,
 * and the motion checks. Returns whether the result is accepted, and prints why.
 */
function checkSceneResult(path, { expectedRuntime }) {
	const text = readFileSync(path, 'utf8');
	let scene;
	let source;
	try {
		const value = JSON.parse(text);
		const raws = Array.isArray(value) ? value : [value];
		scene = sceneOf(raws);
		source = 'a JSON document';
	} catch {
		const decoded = decodeEntities(text);
		scene = scenesFromText(decoded).scene ?? scenesFromLog(decoded).scene;
		source = 'a text';
	}
	const checked = acceptScene({ scene, expectedRuntime });
	const found = SCENE_MODE_KEYS.filter((mode) => scene?.modes?.[mode]);
	console.log(`${path}: scene result from ${source}`);
	console.log(`  modes: ${found.length > 0 ? found.join(', ') : 'none'}`);
	for (const mode of found) {
		const one = scene.modes[mode];
		console.log(
			`  ${mode}: busy ${one.busy?.median} p95 ${one.busy?.p95} update ${one.phases?.update?.median} p95 ${one.phases?.update?.p95} motion ${one.motionChanged} frameToFrame ${one.frameToFrameChanged}`,
		);
	}
	for (const problem of checked.problems) console.log(`  rejected: ${problem}`);
	console.log(checked.accepted ? 'accepted' : `rejected, ${checked.problems.length} problem(s)`);
	return checked.accepted;
}

/**
 * Reads a saved result document, a log or a screen dump and applies the same acceptance rules
 * that a live session uses. Returns whether the result is accepted, and prints why.
 */
function checkSavedResult(path, { marker, expectV2, expectedRuntime, scene, frame }) {
	if (frame) {
		const result = framesFromLog(readFileSync(path, 'utf8'));
		const files = {};
		for (const { record } of result.pictures) {
			const file = join(dirname(path), `${record}.png`);
			if (existsSync(file)) files[record] = file;
		}
		const judged = judgeFrames(result, { files, ...frame });
		console.log(describeFrames(judged));
		for (const problem of judged.problems) console.log(`  rejected: ${problem}`);
		console.log(judged.accepted ? 'accepted' : 'REJECTED');
		return judged.accepted;
	}
	if (scene) return checkSceneResult(path, { expectedRuntime });
	const text = readFileSync(path, 'utf8');
	let read;
	let source;
	try {
		const value = JSON.parse(text);
		const raws = Array.isArray(value) ? value : [value];
		read = { raws, modes: modeResults(raws), corpus: corpusOf(raws) };
		source = 'a JSON document';
	} catch {
		const decoded = decodeEntities(text);
		const fromText = resultsFromText(decoded, marker);
		const fromLog = resultsFromLog(decoded, marker);
		const raws = [...fromText.raws, ...fromLog.raws];
		read = { raws, modes: modeResults(raws), corpus: corpusOf(raws) };
		source = 'a text';
	}
	const checked = acceptResults({
		modes: read.modes,
		corpus: read.corpus,
		expectV2,
		expectedRuntime,
	});
	const found = MODE_KEYS.filter((mode) => read.modes[mode]);
	console.log(`${path}: ${checked.version} result from ${source}`);
	console.log(`  modes: ${found.length > 0 ? found.join(', ') : 'none'}`);
	console.log(`  corpus: ${read.corpus ? 'present' : 'missing'}`);
	for (const problem of checked.problems) console.log(`  rejected: ${problem}`);
	console.log(checked.accepted ? 'accepted' : `rejected, ${checked.problems.length} problem(s)`);
	return checked.accepted;
}

/**
 * Runs the recorded frame's app through a local Appium server. It takes the same steps as a cloud
 * session, apart from the cloud's own records, so an emulator can prove them.
 */
async function runLocalFrames(options, frameRules) {
	const log = console.log;
	const waitMs = positiveNumber(options.wait, DEFAULTS.waitSeconds, '--wait') * 1_000;
	const client = appiumClient(options.hub, {}, {});
	const start = { at: new Date().toISOString(), ms: Date.now() };
	const app = resolve(options.app);
	const sessionId = await client.newSession({
		platformName: 'android',
		'appium:automationName': 'UiAutomator2',
		'appium:udid': options.udid,
		'appium:app': app,
		'appium:autoLaunch': true,
		'appium:enforceAppInstall': true,
		'appium:newCommandTimeout': 300,
		// Start from an empty log so that a line from an earlier run cannot end the wait.
		'appium:clearDeviceLogsOnStart': true,
	});
	const close = async (id) => {
		await client.deleteSession(id).catch((error) => {
			if (!isGone(error)) log(`  ending the session failed: ${error.message}`);
		});
		return { log: '', mark: async () => {} };
	};
	const context = {
		close,
		redact: String,
		frameRules,
		waitMs,
		pollMs: DEFAULTS.pollMs,
		commit: repoCommit(),
		log,
	};
	const device = { key: 'local', device: options.udid, platform: 'android', osVersion: 'local' };
	const prefix = join(DEFAULTS.artifacts, 'local', options.udid);
	const record = await runFrames(
		client,
		sessionId,
		device,
		{ appUrl: app },
		context,
		prefix,
		start,
	);
	if (options.out) writeJson(options.out, record);
	return record.accepted ? 0 : 1;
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
			'--marker',
			'--out',
			'--expect-runtime',
			'--check-result',
			'--reference',
			'--limits',
			'--allow-shader-changes',
			'--hub',
			'--udid',
		],
		rawValues: ['--intent-arguments'],
		flags: [
			'--dry-run',
			'--save-logs',
			'--help',
			'--android-jit',
			'--expect-v2',
			'--scene',
			'--frame',
		],
	});
	if (options.help) {
		console.log(USAGE);
		return 0;
	}
	if (options.hub && options.dryRun)
		throw new Error('--dry-run cannot start a local Appium session; leave out --hub');
	const frameRules = options.frame && {
		reference: options.reference && loadReference(options.reference, options.limits),
		shaderChanges: Number(options.allowShaderChanges ?? 0),
	};
	if (options.checkResult) {
		const accepted = checkSavedResult(options.checkResult, {
			marker: options.marker ?? DEFAULT_MARKER,
			expectV2: Boolean(options.expectV2),
			expectedRuntime: options.expectRuntime || undefined,
			scene: Boolean(options.scene),
			frame: frameRules,
		});
		return accepted ? 0 : 1;
	}
	if (options.frame && (options.scene || options.expectV2))
		throw new Error('--frame reads another app than --scene and --expect-v2; pass one');
	if (options.scene && options.expectV2)
		throw new Error('--scene and --expect-v2 select different results; pass one');

	if (options.hub) {
		if (!options.frame || !options.app || !options.udid)
			throw new Error('--hub needs --frame, --app and --udid');
		return runLocalFrames(options, frameRules);
	}

	const service = phoneService();
	const { log, redact } = service;
	const scene = Boolean(options.scene);
	const frame = Boolean(options.frame);
	if (frame && frameRules.shaderChanges > 0)
		throw new Error('--allow-shader-changes is for local emulators; phone runs allow no changes');
	if (
		frame &&
		pickDevices(listOption(options.only), APP_DEVICES).some((d) => d.platform !== 'android')
	)
		throw new Error('the recorded frame has an Android app only; use --only galaxys24,pixel9');
	const build = options.build ?? `h2-native-${buildStamp()}`;
	const marker = options.marker ?? DEFAULT_MARKER;
	const waitMs = positiveNumber(options.wait, DEFAULTS.waitSeconds, '--wait') * 1_000;
	const appsFile = options.apps ?? DEFAULTS.apps;
	const out = options.out ?? DEFAULTS.out;
	const appSource = options.app ?? rest[0];
	const dryRun = Boolean(options.dryRun);

	const commit = repoCommit();
	const bundle = frame ? undefined : bundleInfo();
	log(`build: ${build}${commit ? ` (commit ${commit.slice(0, 12)})` : ''}`);
	if (!frame)
		log(
			bundle
				? `bundle: ${bundle.bytes} bytes, ${bundle.sha256}`
				: 'bundle: not found at bench/native-h2/replay/replay-bench.js',
		);
	const apps = await resolveApps(
		appSource,
		{ appsFile, platform: options.platform, dryRun },
		service,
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

	await service.checkAccount();
	log(`devices: ${selected.length} sessions, one after the other`);
	for (const device of selected) {
		const app = apps[device.platform];
		log(`  ${device.key}: ${deviceLabel(device)}  app ${app.appUrl}`);
	}
	if (intentArguments) log(`android intent arguments: ${intentArguments}`);
	if (expectedRuntime) log(`expected runtime: ${expectedRuntime}`);
	if (scene) log('expected result: the scene result');
	else if (options.expectV2) log('expected result: the four v2 modes and the corpus');
	if (dryRun) {
		log('dry run: no session was started');
		return 0;
	}

	const context = {
		service,
		close: async (id, isWhole) => {
			const ended = await service.close({ id }, isWhole);
			if (ended.notClosed) log(`WARNING  ${ended.notClosed}`);
			return ended;
		},
		redact,
		build,
		commit,
		bundle,
		marker,
		intentArguments,
		expectedRuntime,
		expectV2: Boolean(options.expectV2),
		scene,
		frame,
		frameRules,
		waitMs,
		pollMs: DEFAULTS.pollMs,
		logPollMs: DEFAULTS.logPollMs,
		artifactsDir: DEFAULTS.artifacts,
		saveLogs: Boolean(options.saveLogs),
		log,
	};
	service.closeOnStop();
	const results = [];
	for (const device of selected)
		results.push(await runDevice(device, apps[device.platform], context));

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
		...(options.expectV2 && { expectV2: true }),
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
		console.error(error?.message ?? String(error));
		process.exitCode = 1;
	});
