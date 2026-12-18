// Runs the live Android app's small CI sketch capture on one connected emulator or device through
// adb, waits for the held picture, copies the PNG out and records the hashes and held-frame facts.
// With --invalid-call it runs the same capture and then the app's one invalid WebGPU call.
//
//   node bench/native-h2/creek-frame/web/ci-emulator.mjs --serial emulator-5586 \
//     --out bench/native-h2/creek-frame/results/emulator-host-gpu-ci.png \
//     --run bench/native-h2/creek-frame/results/emulator-host-gpu-ci-run.json \
//     --log bench/native-h2/creek-frame/results/emulator-host-gpu-ci-log.txt

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { sleep, writeJson, writeText } from '../../runner/lib/util.mjs';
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
import { engineBuild, option, repo } from './page.mjs';

const RESULTS = resolve(repo, 'bench/native-h2/creek-frame/results');
const DEFAULT_APK = resolve(repo, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PULL_PATHS = [
	`/sdcard/Android/data/${CI_PACKAGE}/files/${CI_CAPTURE_FILE}`,
	`/storage/emulated/0/Android/data/${CI_PACKAGE}/files/${CI_CAPTURE_FILE}`,
];

function findAdb() {
	if (process.env.ADB) return process.env.ADB;
	const sdk =
		process.env.ANDROID_HOME ??
		join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
	const candidate = join(sdk, 'platform-tools/adb');
	return existsSync(candidate) ? candidate : 'adb';
}

const serial = option('--serial') ?? process.env.ANDROID_SERIAL;
const apk = resolve(option('--apk', DEFAULT_APK));
const invalidCall = process.argv.includes('--invalid-call');
const omit = option('--omit');
const timeoutMs = Number(option('--timeout', '120000'));
const suffix = invalidCall ? 'invalid-call' : 'ci';
const outPath = resolve(option('--out', resolve(RESULTS, `emulator-${suffix}.png`)));
const runPath = resolve(option('--run', resolve(RESULTS, `emulator-${suffix}-run.json`)));
const logPath = resolve(option('--log', resolve(RESULTS, `emulator-${suffix}-log.txt`)));
const acceptedRunPath = resolve(
	option('--accepted-run', resolve(RESULTS, 'emulator-host-gpu-ci-run.json')),
);
if (!existsSync(apk)) throw new Error(`no app file at ${apk}`);
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');

const adbPath = findAdb();
const adb = (argv, allowFailure = false) => {
	try {
		return execFileSync(adbPath, [...(serial ? ['-s', serial] : []), ...argv], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		});
	} catch (error) {
		if (allowFailure) return `${error.stdout ?? ''}${error.stderr ?? ''}`;
		throw new Error(`adb ${argv.join(' ')} failed: ${error.stdout ?? ''}${error.stderr ?? ''}`);
	}
};
const shell = (command, allowFailure = false) => adb(['shell', command], allowFailure);
const bytesOf = (path) => readFileSync(path);
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

const apkBytes = bytesOf(apk);
const apkRecord = {
	path: relative(repo, apk),
	fileName: basename(apk),
	sizeBytes: apkBytes.length,
	sha256: sha(apkBytes),
};
const build = engineBuild();
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no').length > 0;
const apiLevel = Number(shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(shell('getconf PAGESIZE').trim());
const model = shell('getprop ro.product.model').trim();
const deviceName = shell('getprop ro.product.device').trim();
const density = shell('wm density').trim().split('\n').pop()?.trim() ?? null;

const acceptedRun =
	invalidCall && existsSync(acceptedRunPath)
		? JSON.parse(readFileSync(acceptedRunPath, 'utf8'))
		: null;
if (invalidCall) {
	if (!acceptedRun)
		throw new Error(`--invalid-call needs the accepted picture run at ${acceptedRunPath}`);
	if (acceptedRun.apk?.sha256 && acceptedRun.apk.sha256 !== apkRecord.sha256)
		throw new Error('the invalid-call APK is not the accepted picture APK');
	if (acceptedRun.coreSha256 && acceptedRun.coreSha256 !== build.coreSha256)
		throw new Error('the accepted picture run used a different engine core');
}

console.log(
	`device: ${adb(['get-state']).trim()} (${model}, ${deviceName}, Android API ${apiLevel}, ${pageSize} byte pages)`,
);
console.log(`apk: ${apkRecord.path} (${apkRecord.sizeBytes} bytes, sha256 ${apkRecord.sha256})`);
console.log(`engine: commit ${build.commit}, core sha256 ${build.coreSha256}`);
console.log(
	`intent arguments: --ez capture true${invalidCall ? ' --ez invalid_call true' : ''}${omit ? ` --es omit ${omit}` : ''}`,
);

shell(`am force-stop ${CI_PACKAGE}`, true);
console.log(adb(['install', '-r', apk]).trim());
await sleep(1500);
adb(['logcat', '-c']);
const extras = `--ez capture true${invalidCall ? ' --ez invalid_call true' : ''}${omit ? ` --es omit ${omit}` : ''}`;
const start = shell(`am start -W -n ${CI_ACTIVITY} ${extras}`);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

let logs = '';
let markers;
for (const startedAt = Date.now(); ; ) {
	await sleep(500);
	logs = adb(['logcat', '-d', '-s', 'Null3DCi:V', 'null3d:V', 'AndroidRuntime:E']);
	const failure = firstFailure(logs);
	if (failure) {
		if (logPath) writeText(logPath, logs);
		throw new Error(`the app reported a failure: ${failure}`);
	}
	markers = ciMarkersFromLog(logs);
	if (
		markers.firstFrame &&
		markers.frameOk &&
		markers.capture &&
		(!invalidCall || (markers.control && markers.controlOk))
	) {
		break;
	}
	if (Date.now() - startedAt >= timeoutMs) {
		if (logPath) writeText(logPath, logs);
		throw new Error(`the capture did not finish within ${timeoutMs / 1000} s`);
	}
}

const { firstFrame, frameOk, held, capture, control, controlOk } = markers;
if (!firstFrame || firstFrame.width !== CI_WIDTH || firstFrame.height !== CI_HEIGHT)
	throw new Error(
		`the first frame line names no ${CI_WIDTH}x${CI_HEIGHT} canvas: ${firstFrame?.line ?? 'missing'}`,
	);
if (firstFrame.tier !== 'webgpu' && firstFrame.tier !== 'webgpu-compat')
	throw new Error(`the sketch drew on ${firstFrame.tier}, expected WebGPU`);
if (!frameOk || !Number.isFinite(frameOk.ms))
	throw new Error(`the frame line names no draw time: ${frameOk?.line ?? 'missing'}`);
const checkedHeld = checkNativeHeld(held);
console.log(firstFrame.line);
console.log(frameOk.line);
console.log(
	`held frame ${checkedHeld.frame} at ${checkedHeld.time} s on ${checkedHeld.width}x${checkedHeld.height} ${checkedHeld.tier} in ${frameOk.ms} ms`,
);

let pulledPath = null;
mkdirSync(dirname(outPath), { recursive: true });
const attempts = [];
const candidates = [capture.path, ...PULL_PATHS].filter(Boolean);
for (const path of candidates) {
	try {
		adb(['pull', path, outPath]);
		const bytes = readFileSync(outPath);
		if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG')
			throw new Error('the answer is not a PNG');
		pulledPath = path;
		break;
	} catch (error) {
		attempts.push(`${path}: ${error.message}`);
	}
}
if (!pulledPath) {
	writeText(logPath, logs);
	throw new Error(`could not copy ${CI_CAPTURE_FILE}:\n  ${attempts.join('\n  ')}`);
}
const picture = verifyCaptureFile(outPath, capture);
if (logPath) writeText(logPath, logs);

if (!invalidCall) {
	const record = {
		generatedAt: new Date().toISOString(),
		kind: 'ci-emulator-capture',
		commit,
		dirty,
		coreSha256: build.coreSha256,
		apk: apkRecord,
		device: {
			serial: serial ?? null,
			model,
			device: deviceName,
			apiLevel,
			pageSize,
			density,
			avd: process.env.NULL3D_AVD ?? null,
			emulatorArgs: process.env.NULL3D_EMULATOR_ARGS ?? null,
		},
		intentArguments: extras,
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
			pullPath: pulledPath,
			log: relative(repo, logPath),
			drawMs: frameOk.ms,
			firstFrame: { width: firstFrame.width, height: firstFrame.height, tier: firstFrame.tier },
		},
		test: {
			preset: CI_PRESET,
			holdSeconds: CI_HOLD,
			width: CI_WIDTH,
			height: CI_HEIGHT,
			pixelRatio: 1,
			drawPath: 'indirect',
			governor: false,
			activity: CI_ACTIVITY,
			omit: omit ?? null,
			nativeAddress: 'https://appassets.androidplatform.net/sketch.js',
			limits: {
				threshold: 0.1,
				whole: { share: 0.001, mean: 1 },
				tile: { size: 32, share: 0.01, mean: 1 },
				blankPictures: 'refused',
			},
		},
	};
	writeJson(runPath, record);
	console.log(
		`wrote ${relative(repo, outPath)} (PNG sha256 ${picture.pngSha256}, RGBA sha256 ${picture.rgbaSha256}) and ${relative(repo, runPath)}`,
	);
} else {
	const validationErrors = Number.isInteger(control?.validationErrors)
		? control.validationErrors
		: 0;
	const detected = control?.detected === true && validationErrors > 0;
	const pictureUnchanged =
		picture.pngSha256 === acceptedRun.native.pngSha256 &&
		picture.rgbaSha256 === acceptedRun.native.rgbaSha256;
	const right =
		control?.control === 'invalid-gpu-call' &&
		validationErrors > 0 &&
		detected &&
		control?.errorName === 'GPUValidationError' &&
		controlOk &&
		pictureUnchanged;
	const record = {
		generatedAt: new Date().toISOString(),
		kind: 'ci-emulator-invalid-call',
		commit,
		dirty,
		coreSha256: build.coreSha256,
		apk: apkRecord,
		device: { serial: serial ?? null, model, device: deviceName, apiLevel, pageSize, density },
		intentArguments: extras,
		command: `node bench/native-h2/creek-frame/web/ci-emulator.mjs ${process.argv.slice(2).join(' ')}`,
		pullCommand: `adb pull ${pulledPath} ${relative(repo, outPath)}`,
		picture: acceptedRun.native.picture,
		capturedPicture: relative(repo, outPath),
		pictureSha256AtRun: picture.pngSha256,
		passedPictureSha256: acceptedRun.native.pngSha256,
		pictureRgbaSha256AtRun: picture.rgbaSha256,
		passedPictureRgbaSha256: acceptedRun.native.rgbaSha256,
		pictureUnchanged,
		log: relative(repo, logPath),
		control: control ?? null,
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
	writeJson(runPath, record);
	console.log(
		`invalid GPU call: validationErrors=${validationErrors}, detected=${detected}, controlOk=${controlOk}, pictureUnchanged=${pictureUnchanged}, right=${right}; wrote ${relative(repo, runPath)}`,
	);
	if (!right) process.exitCode = 1;
}
