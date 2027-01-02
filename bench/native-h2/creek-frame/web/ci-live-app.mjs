// Runs the live Android app's small CI sketch capture on a cloud phone, waits for the held
// picture, copies the PNG out of the phone and records the hashes and held-frame
// facts. With --invalid-call it runs the same capture and then the app's one invalid WebGPU call.
//
//   node bench/native-h2/creek-frame/web/ci-live-app.mjs \
//     --app platforms/android/live/build/outputs/apk/debug/live-debug.apk \
//     --device "Google Pixel 9" --os-version 16 \
//     --out bench/native-h2/creek-frame/results/pixel9-ci.png \
//     --run bench/native-h2/creek-frame/results/pixel9-ci-run.json \
//     --log bench/native-h2/creek-frame/results/pixel9-ci-log.txt
//   node bench/native-h2/creek-frame/web/ci-live-app.mjs --dry-run

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parseOptions } from '../../runner/lib/cli.mjs';
import { phoneService } from '../../runner/lib/phone-service.mjs';
import { phoneTag, regionOption } from '../../runner/lib/testmu.mjs';
import { buildStamp, formatBytes, sha256, writeJson } from '../../runner/lib/util.mjs';
import { captureInApp } from './app-capture.mjs';
import {
	CI_ACTIVITY,
	CI_CAPTURE_FILE,
	CI_HEIGHT,
	CI_HOLD,
	CI_PRESET,
	CI_PULL_PATHS,
	CI_WIDTH,
	checkNativeHeld,
	ciMarkersFromLog,
	missingStart,
	readApk,
	verifyCaptureFile,
} from './ci-shared.mjs';
import { engineBuild, repo } from './page.mjs';
import { checkPhone } from './phone-chrome.mjs';

const RESULTS = resolve(repo, 'bench/native-h2/creek-frame/results');
const DEFAULT_APK = resolve(repo, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
/** How long the app may take to log its first line before the session ends. */
const START_SECONDS = 120;

const USAGE = `usage: node bench/native-h2/creek-frame/web/ci-live-app.mjs [options]

Options:
  --app <file>           the live APK, with its build record beside it
  --device <name>        the phone; default "Google Pixel 9"
  --os-version <v>       the phone's Android version; default 16
  --region <name>        the data center that must give the phone
  --out <file.png>       where the pulled picture goes
  --run <file.json>      where the run record goes
  --log <file.txt>       where the redacted device log goes
  --reference <file.png> the same-GPU Chrome reference for a normal picture run
  --omit <draw>          sketch start data that leaves one draw out
  --invalid-call         run the invalid-GPU-call control with the capture
  --accepted-run <file>  the accepted normal run for --invalid-call
  --wait <seconds>       how long to wait for the capture and control; default 900
  --build <name>         the build name on the dashboard; default creek-ci-live
  --dry-run              check the account, device, APK and engine, and start no session
  --help                 print this text`;

const parsed = parseOptions(process.argv.slice(2), {
	values: [
		'--app',
		'--device',
		'--os-version',
		'--region',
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
const osVersion = options.osVersion ?? '16';
const region = regionOption(options.region);
const omit = options.omit ?? null;
const waitSeconds = Number(options.wait ?? 900);
const buildName = options.build ?? 'creek-ci-live';
if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) throw new Error('--wait takes seconds');
const deviceTag = phoneTag(deviceName);
const suffix = invalidCall ? 'invalid-call' : 'ci';
const outPath = resolve(options.out ?? resolve(RESULTS, `${deviceTag}-${suffix}.png`));
const runPath = resolve(options.run ?? resolve(RESULTS, `${deviceTag}-${suffix}-run.json`));
const logPath = resolve(options.log ?? resolve(RESULTS, `${deviceTag}-${suffix}-log.txt`));
const appSource = options.app ?? DEFAULT_APK;
const acceptedRunPath = resolve(
	options.acceptedRun ?? resolve(RESULTS, `${deviceTag}-ci-run.json`),
);

const build = engineBuild();
const apk = readApk(resolve(appSource));
const apkRecord = apk.record;

if (invalidCall && !existsSync(acceptedRunPath))
	throw new Error(`--invalid-call needs the accepted picture run at ${acceptedRunPath}`);
const acceptedRun = invalidCall ? JSON.parse(readFileSync(acceptedRunPath, 'utf8')) : null;
if (invalidCall) {
	if (!acceptedRun?.native?.pngSha256 || !acceptedRun?.native?.rgbaSha256)
		throw new Error(`the accepted run at ${acceptedRunPath} names no picture hashes`);
	if (apkRecord.sha256 !== acceptedRun.apk?.sha256)
		throw new Error('the invalid-call APK is not the accepted picture APK');
	if (acceptedRun.coreSha256 !== build.coreSha256)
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

const service = phoneService();
const { log } = service;
const phone = { device: deviceName, osVersion, region };
await checkPhone(service, phone);
log(`app: ${apkRecord.fileName} (${formatBytes(apkRecord.sizeBytes)}, sha256 ${apkRecord.sha256})`);
log(`app source: commit ${apkRecord.commit}, core sha256 ${apkRecord.coreSha256}`);
if (reference) log(`reference: ${reference.picture} (sha256 ${reference.pngSha256})`);
if (invalidCall) log(`accepted picture: ${acceptedRun.native.picture}`);
const extras = [
	['z', 'capture', 'true'],
	...(invalidCall ? [['z', 'invalid_call', 'true']] : []),
	...(omit ? [['s', 'omit', omit]] : []),
];
const intentArguments = extras.map(([type, ...rest]) => `--e${type} ${rest.join(' ')}`).join(' ');
log(`intent arguments: ${intentArguments} (capture file ${CI_CAPTURE_FILE})`);
if (dryRun) {
	log('dry run: no app was uploaded and no session was started');
	process.exit(0);
}

const finished = (text) => {
	const markers = ciMarkersFromLog(text);
	return Boolean(
		markers.firstFrame &&
			markers.frameOk &&
			markers.capture &&
			(!invalidCall || (markers.control && markers.controlOk)),
	);
};
const stalled = (text, seconds) => {
	const unstarted = seconds > START_SECONDS && missingStart(text);
	return unstarted ? `no start of the sketch within ${START_SECONDS} s: ${unstarted}` : undefined;
};

/** Checks the picture against what the app logged, and makes the record of the run. */
function recordOf({ text, bytes, sessionId, appUrl }) {
	const markers = ciMarkersFromLog(text);
	const { firstFrame, frameOk, held, capture, control, controlOk } = markers;
	if (firstFrame.width !== CI_WIDTH || firstFrame.height !== CI_HEIGHT)
		throw new Error(
			`the first frame line names no ${CI_WIDTH}x${CI_HEIGHT} canvas: ${firstFrame.line}`,
		);
	if (firstFrame.tier !== 'webgpu' && firstFrame.tier !== 'webgpu-compat')
		throw new Error(`the sketch drew on ${firstFrame.tier}, expected WebGPU`);
	if (!Number.isFinite(frameOk.ms))
		throw new Error(`the frame line names no draw time: ${frameOk.line}`);
	mkdirSync(dirname(outPath), { recursive: true });
	writeFileSync(outPath, bytes);
	const picture = verifyCaptureFile(outPath, capture);
	const checkedHeld = checkNativeHeld(held);
	if (String(markers.device?.release).split('.')[0] !== osVersion.split('.')[0])
		throw new Error(
			`the phone reports Android ${markers.device?.release}, and the test names ${osVersion}`,
		);
	if (!markers.gpu) throw new Error('the app named no GPU');
	const deviceRecord = {
		key: deviceTag,
		device: deviceName,
		os: `Android ${osVersion}`,
		reported: markers.device,
		gpu: markers.gpu,
	};
	const ran = {
		service: service.name,
		commit: apkRecord.commit,
		coreSha256: apkRecord.coreSha256,
		tool: { commit: build.commit },
		apk: { ...apkRecord, appUrl },
		device: deviceRecord,
		sessionId,
		intentArguments,
	};
	if (!invalidCall)
		return {
			generatedAt: new Date().toISOString(),
			kind: 'ci-app-capture',
			build: buildName,
			...ran,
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
	return {
		generatedAt: new Date().toISOString(),
		kind: 'ci-app-invalid-call',
		...ran,
		command: `node bench/native-h2/creek-frame/web/ci-live-app.mjs ${process.argv.slice(2).join(' ')}`,
		pullCommand: `Appium legacy pull_file ${CI_PULL_PATHS[0]}`,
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
}

const record = await captureInApp({
	service,
	app: apk,
	phone,
	names: {
		build: buildName,
		session: `${invalidCall ? 'creek ci invalid call' : 'creek ci picture'} ${deviceTag} ${buildStamp()}`,
	},
	component: CI_ACTIVITY,
	extras,
	pullPaths: CI_PULL_PATHS,
	waitSeconds,
	finished,
	stalled,
	use: recordOf,
	accepts: (answer) => answer.right !== false,
	logPath,
});
writeJson(runPath, record);
if (invalidCall) {
	log(
		`invalid GPU call: validationErrors=${record.validationErrors}, detected=${record.detected}, controlOk=${record.controlOk}, pictureUnchanged=${record.pictureUnchanged}, right=${record.right}; wrote ${relative(repo, runPath)}`,
	);
	if (!record.right) process.exitCode = 1;
} else {
	log(
		`wrote ${record.native.picture} (PNG sha256 ${record.native.pngSha256}, RGBA sha256 ${record.native.rgbaSha256}) and ${relative(repo, runPath)}`,
	);
}
