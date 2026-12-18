// Runs the live Android app's small CI sketch capture on a BrowserStack App Automate phone, waits
// for the held picture, copies the PNG out of the phone and records the hashes and held-frame
// facts. With --invalid-call it runs the same capture and then the app's one invalid WebGPU call.
//
//   node bench/native-h2/creek-frame/web/ci-live-app.mjs \
//     --app platforms/android/live/build/outputs/apk/debug/live-debug.apk \
//     --device "Google Pixel 9" --os-version 17.0 \
//     --out bench/native-h2/creek-frame/results/pixel9-ci.png \
//     --run bench/native-h2/creek-frame/results/pixel9-ci-run.json \
//     --log bench/native-h2/creek-frame/results/pixel9-ci-log.txt
//   node bench/native-h2/creek-frame/web/ci-live-app.mjs --dry-run

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import {
	fetchDeviceLog,
	fetchDevices,
	fetchPlan,
	fetchSession,
	findSessionByBuild,
	HUB_URL,
	markSession,
	uploadApp,
} from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { parseOptions } from '../../runner/lib/cli.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { logText } from '../../runner/lib/marker.mjs';
import {
	buildStamp,
	formatBytes,
	sha256,
	shortHash,
	sleep,
	writeJson,
	writeText,
} from '../../runner/lib/util.mjs';
import {
	CI_ACTIVITY,
	CI_CAPTURE_FILE,
	CI_HEIGHT,
	CI_HOLD,
	CI_PACKAGE,
	CI_PRESET,
	CI_WIDTH,
	checkNativeHeld,
	ciMarkersFromLog,
	firstFailure,
	verifyCaptureFile,
} from './ci-shared.mjs';
import { engineBuild, repo } from './page.mjs';

const RESULTS = resolve(repo, 'bench/native-h2/creek-frame/results');
const DEFAULT_APK = resolve(repo, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PULL_PATHS = [
	`/sdcard/Android/data/${CI_PACKAGE}/files/${CI_CAPTURE_FILE}`,
	`/storage/emulated/0/Android/data/${CI_PACKAGE}/files/${CI_CAPTURE_FILE}`,
	`@${CI_PACKAGE}/files/${CI_CAPTURE_FILE}`,
];

const USAGE = `usage: node bench/native-h2/creek-frame/web/ci-live-app.mjs [options]

Options:
  --app <file|bs://url>  the live APK or an already uploaded app URL
  --device <name>        the App Automate phone; default "Google Pixel 9"
  --os-version <v>       the phone's Android version; default 17.0
  --out <file.png>       where the pulled picture goes
  --run <file.json>      where the run record goes
  --log <file.txt>       where the redacted device log goes
  --reference <file.png> the same-GPU Chrome reference for a normal picture run
  --omit <draw>          sketch start data that leaves one draw out
  --invalid-call         run the invalid-GPU-call control with the capture
  --accepted-run <file>  the accepted normal run for --invalid-call
  --wait <seconds>       how long to wait for the capture and control; default 900
  --build <name>         the build name on the dashboard; default creek-ci-live
  --dry-run              check the account, plan, device, APK and engine, and start no session
  --help                 print this text`;

const parsed = parseOptions(process.argv.slice(2), {
	values: [
		'--app',
		'--device',
		'--os-version',
		'--out',
		'--run',
		'--log',
		'--reference',
		'--accepted-run',
		'--omit',
		'--wait',
		'--build',
	],
	flags: ['--invalid-call', '--dry-run', '--help'],
});
const options = parsed.options;
if (options.help) {
	console.log(USAGE);
	process.exit(0);
}
if (parsed.rest.length > 0) throw new Error(`unknown argument ${parsed.rest[0]}\n${USAGE}`);
const invalidCall = options.invalidCall === true;
const dryRun = options.dryRun === true;
const deviceName = options.device ?? 'Google Pixel 9';
const osVersion = options.osVersion ?? '17.0';
const omit = options.omit ?? null;
const waitSeconds = Number(options.wait ?? 900);
const buildName = options.build ?? 'creek-ci-live';
if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) throw new Error('--wait takes seconds');
const deviceTag = deviceName.toLowerCase().replace(/[^a-z0-9]+/g, '');
const suffix = invalidCall ? 'invalid-call' : 'ci';
const outPath = resolve(options.out ?? resolve(RESULTS, `${deviceTag}-${suffix}.png`));
const runPath = resolve(options.run ?? resolve(RESULTS, `${deviceTag}-${suffix}-run.json`));
const logPath = resolve(options.log ?? resolve(RESULTS, `${deviceTag}-${suffix}-log.txt`));
const appSource = options.app ?? DEFAULT_APK;
const acceptedRunPath = resolve(
	options.acceptedRun ?? resolve(RESULTS, `${deviceTag}-ci-run.json`),
);

const build = engineBuild();
let apkRecord;
if (/^bs:\/\//.test(appSource)) {
	apkRecord = { appUrl: appSource, source: 'uploaded' };
} else {
	const appPath = resolve(appSource);
	if (!existsSync(appPath) || !statSync(appPath).isFile())
		throw new Error(`no app file at ${appPath}`);
	const bytes = readFileSync(appPath);
	apkRecord = {
		path: relative(repo, appPath),
		fileName: basename(appPath),
		sizeBytes: bytes.length,
		sha256: sha256(bytes),
		appUrl: null,
	};
}

if (invalidCall && !existsSync(acceptedRunPath))
	throw new Error(`--invalid-call needs the accepted picture run at ${acceptedRunPath}`);
const acceptedRun = invalidCall ? JSON.parse(readFileSync(acceptedRunPath, 'utf8')) : null;
if (invalidCall) {
	if (!acceptedRun?.native?.pngSha256 || !acceptedRun?.native?.rgbaSha256)
		throw new Error(`the accepted run at ${acceptedRunPath} names no picture hashes`);
	if (apkRecord.sha256 && acceptedRun.apk?.sha256 && apkRecord.sha256 !== acceptedRun.apk.sha256)
		throw new Error('the invalid-call APK is not the accepted picture APK');
	if (acceptedRun.coreSha256 && acceptedRun.coreSha256 !== build.coreSha256)
		throw new Error('the accepted picture run used a different engine core');
}

function readReference(path) {
	const picturePath = resolve(path);
	if (!existsSync(picturePath)) throw new Error(`no reference picture at ${picturePath}`);
	const jsonPath = `${picturePath}.json`;
	if (!existsSync(jsonPath)) throw new Error(`no reference record at ${jsonPath}`);
	const record = JSON.parse(readFileSync(jsonPath, 'utf8'));
	if (record.coreSha256 && record.coreSha256 !== build.coreSha256)
		throw new Error(
			`the reference core ${record.coreSha256} is not this checkout's core ${build.coreSha256}`,
		);
	if (record.hold !== CI_HOLD)
		throw new Error(`the reference hold is ${String(record.hold)}, not ${CI_HOLD}`);
	if (record.held?.tier !== 'webgpu')
		throw new Error(`the reference did not draw on the WebGPU tier: ${String(record.held?.tier)}`);
	if (record.held?.directDraws !== false)
		throw new Error(
			`the reference did not use the indirect draw path: directDraws=${String(record.held?.directDraws)}`,
		);
	if (record.held?.width !== CI_WIDTH || record.held?.height !== CI_HEIGHT)
		throw new Error(
			`the reference held frame is ${record.held?.width} by ${record.held?.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	if (record.variation?.passed !== true) throw new Error('the two reference loads did not agree');
	if (record.classCheck?.passed !== true)
		throw new Error('the reference did not pass its canvas class check');
	return {
		picture: relative(repo, picturePath),
		pngSha256: sha256(readFileSync(picturePath)),
		json: relative(repo, jsonPath),
		commit: record.commit ?? null,
		coreSha256: record.coreSha256 ?? null,
		query: record.query ?? null,
		hold: record.hold,
		held: record.held ?? null,
	};
}
const reference = !invalidCall && options.reference ? readReference(options.reference) : null;

const credentials = readCredentials();
const redact = makeRedactor(credentials);
const log = (line) => console.log(redact(String(line)));

const [plan, devices] = await Promise.all([
	fetchPlan(credentials, { redact }),
	fetchDevices(credentials, { redact }),
]);
const listed = (devices ?? []).find(
	(entry) =>
		entry?.os === 'android' &&
		entry.device === deviceName &&
		String(entry.os_version) === osVersion,
);
if (!listed) {
	const same = [
		...new Set(
			(devices ?? [])
				.filter((entry) => entry?.os === 'android' && entry.device === deviceName)
				.map((entry) => entry.os_version),
		),
	];
	throw new Error(
		`App Automate has no ${deviceName} on Android ${osVersion}${same.length ? `; it has ${same.join(', ')}` : ''}`,
	);
}
const freeSessions =
	Number(plan.parallel_sessions_max_allowed) - Number(plan.parallel_sessions_running);
if (!(freeSessions >= 1))
	throw new Error(
		`all ${plan.parallel_sessions_max_allowed} parallel sessions of the ${plan.automate_plan} plan are in use`,
	);
log(
	`plan: ${plan.automate_plan}, ${plan.parallel_sessions_max_allowed} parallel sessions, ${plan.parallel_sessions_running} running`,
);
log(`device: ${deviceName}, Android ${osVersion} (tier ${listed.device_tier ?? 'unknown'})`);
if (apkRecord.sha256)
	log(
		`app: ${apkRecord.fileName} (${formatBytes(apkRecord.sizeBytes)}, sha256 ${apkRecord.sha256})`,
	);
else log(`app: ${appSource}`);
log(`engine: commit ${build.commit}, core sha256 ${build.coreSha256}`);
if (reference) log(`reference: ${reference.picture} (sha256 ${reference.pngSha256})`);
if (invalidCall) log(`accepted picture: ${acceptedRun.native.picture}`);
const intentArguments = `--ez capture true${invalidCall ? ' --ez invalid_call true' : ''}${omit ? ` --es omit ${omit}` : ''}`;
log(`intent arguments: ${intentArguments} (capture file ${CI_CAPTURE_FILE})`);
if (dryRun) {
	log('dry run: no app was uploaded and no session was started');
	process.exit(0);
}

let appUrl = apkRecord.appUrl;
if (!appUrl) {
	const bytes = readFileSync(resolve(appSource));
	const uploaded = await uploadApp(credentials, apkRecord.fileName, bytes, {
		customId: `creek-ci-${shortHash(apkRecord.sha256)}`,
		redact,
	});
	appUrl = uploaded.appUrl;
	apkRecord = {
		...apkRecord,
		appUrl: uploaded.appUrl,
		customId: uploaded.customId ?? null,
		uploadedAt: new Date().toISOString(),
	};
	log(`uploaded: ${uploaded.appUrl}`);
}

const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
const sessionName = `${invalidCall ? 'creek ci invalid call' : 'creek ci picture'} ${deviceTag} ${buildStamp()}`;
const names = { build: buildName, session: sessionName };
const capabilities = {
	platformName: 'android',
	'appium:deviceName': deviceName,
	'appium:platformVersion': osVersion,
	'appium:automationName': 'UiAutomator2',
	'appium:app': appUrl,
	'appium:autoLaunch': true,
	'appium:newCommandTimeout': 300,
	'appium:optionalIntentArguments': intentArguments,
	'bstack:options': {
		userName: credentials.user,
		accessKey: credentials.key,
		projectName: 'null3D CI sketch trial',
		buildName,
		sessionName,
		deviceLogs: true,
		networkLogs: false,
		video: false,
		debug: true,
		idleTimeout: 300,
	},
};

function isGone(error) {
	return (
		error?.name === 'AppiumError' &&
		(['invalid session id', 'no such session', 'session not found', 'unknown session'].includes(
			error.code,
		) ||
			/session.*(ended|not found|not exist)/i.test(error.message))
	);
}

async function pullPicture(sessionId) {
	const attempts = [];
	for (const path of PULL_PATHS) {
		try {
			const data = await client.pullFile(sessionId, path);
			const bytes = Buffer.from(String(data ?? ''), 'base64');
			if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG')
				throw new Error('the answer is not a PNG');
			return { path, bytes };
		} catch (error) {
			attempts.push(`${path}: ${redact(error.message).slice(0, 240)}`);
			log(`no picture from ${path}: ${redact(error.message).slice(0, 240)}`);
		}
	}
	throw new Error(`could not copy ${CI_CAPTURE_FILE} from the device:\n  ${attempts.join('\n  ')}`);
}

async function endSession(sessionId) {
	if (!sessionId) return;
	try {
		await client.deleteSession(sessionId);
	} catch (error) {
		if (!isGone(error)) log(`ending the session failed: ${redact(error.message)}`);
	}
}

async function resolveDetails(sessionId) {
	const deadline = Date.now() + 90_000;
	while (Date.now() < deadline) {
		try {
			const details = await fetchSession(credentials, sessionId, { redact });
			if (details?.hashed_id || details?.device_logs_url) return details;
		} catch {}
		try {
			const details = await findSessionByBuild(credentials, {
				buildName,
				sessionName,
				device: deviceName,
				redact,
			});
			if (details?.hashed_id) return details;
		} catch {}
		await sleep(3_000);
	}
	return undefined;
}

let sessionId;
let liveText = '';
let outcome = null;
let captureError;
try {
	sessionId = await client.newSession(capabilities);
	log(`session: ${sessionId}`);
	const deadline = Date.now() + waitSeconds * 1000;
	let lastLogError;
	while (Date.now() < deadline) {
		try {
			const raw = await client.getLog(sessionId, 'logcat');
			const chunk = typeof raw === 'string' ? raw : logText(raw);
			if (chunk) liveText += `${chunk}\n`;
			const failure = firstFailure(liveText);
			if (failure) throw new Error(`the app reported a failure: ${failure}`);
			const markers = ciMarkersFromLog(liveText);
			const ready =
				markers.firstFrame !== null &&
				markers.frameOk !== null &&
				markers.capture !== undefined &&
				(!invalidCall || (markers.control !== undefined && markers.controlOk));
			if (ready) break;
		} catch (error) {
			if (isGone(error) || /the app reported a failure/.test(error.message)) throw error;
			if (error.message !== lastLogError) {
				lastLogError = error.message;
				log(`the live log: ${redact(error.message)}`);
			}
		}
		await sleep(2_000);
	}
	const markers = ciMarkersFromLog(liveText);
	const ready =
		markers.firstFrame !== null &&
		markers.frameOk !== null &&
		markers.capture !== undefined &&
		(!invalidCall || (markers.control !== undefined && markers.controlOk));
	if (!ready) {
		const failure = firstFailure(liveText);
		throw new Error(
			failure
				? `the app reported a failure: ${failure}`
				: `the capture did not finish within ${waitSeconds} s`,
		);
	}
	const { firstFrame, frameOk, held, capture, control, controlOk } = markers;
	if (!capture) throw new Error('no NULL3D_CI_CAPTURE_PICTURE marker found');
	if (!firstFrame || firstFrame.width !== CI_WIDTH || firstFrame.height !== CI_HEIGHT)
		throw new Error(
			`the first frame line names no ${CI_WIDTH}x${CI_HEIGHT} canvas: ${firstFrame?.line ?? 'missing'}`,
		);
	if (firstFrame.tier !== 'webgpu' && firstFrame.tier !== 'webgpu-compat')
		throw new Error(`the sketch drew on ${firstFrame.tier}, expected WebGPU`);
	if (!frameOk || !Number.isFinite(frameOk.ms))
		throw new Error(`the frame line names no draw time: ${frameOk?.line ?? 'missing'}`);
	await sleep(1_000);
	const pulled = await pullPicture(sessionId);
	mkdirSync(resolve(outPath, '..'), { recursive: true });
	writeFileSync(outPath, pulled.bytes);
	const picture = verifyCaptureFile(outPath, capture);
	const checkedHeld = checkNativeHeld(held);
	const deviceRecord = {
		key: deviceTag,
		device: deviceName,
		os: `Android ${osVersion}`,
		tier: listed.device_tier ?? null,
	};
	if (!invalidCall) {
		const record = {
			generatedAt: new Date().toISOString(),
			kind: 'ci-app-capture',
			build: buildName,
			commit: build.commit,
			coreSha256: build.coreSha256,
			apk: apkRecord,
			device: deviceRecord,
			sessionId,
			session: null,
			intentArguments,
			method:
				'PixelCopy SurfaceView latest queued 320x180 canvas buffer; opaque RGBA hashed and encoded as RGB PNG from one buffer',
			native: {
				picture: relative(repo, outPath),
				pngSha256: picture.pngSha256,
				rgbaSha256: picture.rgbaSha256,
				colors: picture.colors,
				holdFrame: checkedHeld.frame,
				holdTime: checkedHeld.time,
				tier: checkedHeld.tier,
				directDraws: checkedHeld.directDraws,
				canvas: checkedHeld.canvas,
				presentBefore: checkedHeld.presentBefore,
				present: checkedHeld.present,
				presentDelta: checkedHeld.presentDelta,
				mode: checkedHeld.mode,
				capabilities: checkedHeld.capabilities,
				method: capture.method ?? null,
				devicePath: capture.path ?? null,
				pullPath: pulled.path,
				log: relative(repo, logPath),
				drawMs: frameOk.ms,
				firstFrame: {
					width: firstFrame.width,
					height: firstFrame.height,
					tier: firstFrame.tier,
					line: firstFrame.line,
				},
				frameOk: frameOk.line,
			},
			reference,
			test: {
				preset: CI_PRESET,
				holdSeconds: CI_HOLD,
				width: CI_WIDTH,
				height: CI_HEIGHT,
				pixelRatio: 1,
				drawPath: 'indirect',
				governor: false,
				activity: CI_ACTIVITY,
				omit,
				nativeAddress: 'https://appassets.androidplatform.net/sketch.js',
				limits: {
					threshold: 0.1,
					whole: { share: 0.001, mean: 1 },
					tile: { size: 32, share: 0.01, mean: 1 },
					blankPictures: 'refused',
				},
			},
		};
		outcome = { kind: 'picture', record };
	} else {
		if (!control) throw new Error('no NULL3D_CI_CONTROL marker found for the invalid GPU call');
		const validationErrors = Number.isInteger(control.validationErrors)
			? control.validationErrors
			: 0;
		const detected = control.detected === true && validationErrors > 0;
		const pictureUnchanged =
			picture.pngSha256 === acceptedRun.native.pngSha256 &&
			picture.rgbaSha256 === acceptedRun.native.rgbaSha256;
		const right =
			control.control === 'invalid-gpu-call' &&
			validationErrors > 0 &&
			detected &&
			control.errorName === 'GPUValidationError' &&
			controlOk &&
			pictureUnchanged;
		const record = {
			generatedAt: new Date().toISOString(),
			kind: 'ci-app-invalid-call',
			commit: build.commit,
			coreSha256: build.coreSha256,
			apk: apkRecord,
			device: deviceRecord,
			sessionId,
			session: null,
			intentArguments,
			command: `node bench/native-h2/creek-frame/web/ci-live-app.mjs ${process.argv.slice(2).join(' ')}`,
			pullCommand: `Appium legacy pull_file ${PULL_PATHS[0]}`,
			picture: acceptedRun.native.picture,
			capturedPicture: relative(repo, outPath),
			pictureSha256AtRun: picture.pngSha256,
			passedPictureSha256: acceptedRun.native.pngSha256,
			pictureRgbaSha256AtRun: picture.rgbaSha256,
			passedPictureRgbaSha256: acceptedRun.native.rgbaSha256,
			pictureUnchanged,
			log: relative(repo, logPath),
			control,
			controlOk,
			validationErrors,
			detected,
			right,
			held: {
				hold: checkedHeld.hold,
				time: checkedHeld.time,
				frame: checkedHeld.frame,
				tier: checkedHeld.tier,
				directDraws: checkedHeld.directDraws,
				canvas: checkedHeld.canvas,
				presentDelta: checkedHeld.presentDelta,
			},
		};
		outcome = { kind: 'invalid', record };
	}
} catch (error) {
	captureError = error;
} finally {
	await endSession(sessionId);
}

let details;
if (sessionId) {
	details = await resolveDetails(sessionId);
	if (details?.browser_url && outcome) outcome.record.session = redact(details.browser_url);
	try {
		if (details) {
			const deviceLog = await fetchDeviceLog(credentials, details, { redact });
			if (deviceLog) liveText = `${liveText}\n${deviceLog}`;
		}
	} catch (error) {
		log(`the device log: ${redact(error.message)}`);
	}
}
if (liveText) writeText(logPath, redact(liveText));
if (details?.hashed_id && outcome) {
	await markSession(
		credentials,
		details.hashed_id,
		outcome.record.right !== false,
		outcome.kind === 'invalid' ? 'invalid GPU call control' : 'CI picture captured',
		{ redact },
	).catch((error) => log(`the session mark: ${redact(error.message)}`));
}
if (captureError) throw captureError;
if (!outcome) throw new Error('the run produced no outcome');
writeJson(runPath, outcome.record);
if (outcome.kind === 'picture') {
	log(
		`wrote ${outcome.record.native.picture} (PNG sha256 ${outcome.record.native.pngSha256}, RGBA sha256 ${outcome.record.native.rgbaSha256}) and ${runPath}`,
	);
} else {
	log(
		`invalid GPU call: validationErrors=${outcome.record.validationErrors}, detected=${outcome.record.detected}, controlOk=${outcome.record.controlOk}, pictureUnchanged=${outcome.record.pictureUnchanged}, right=${outcome.record.right}; wrote ${runPath}`,
	);
	if (!outcome.record.right) process.exitCode = 1;
}
