// Runs the native Creek live app on one Android device or emulator and the live Creek page in
// Chrome on this computer in alternating pairs, then compares their frame times. Frame time is the
// measured window divided by the frames drawn, as section 8 of .dev/native-port.md defines. An
// emulator result is a development proxy; the section 8 phone verdict still needs the Pixel 9 and
// Galaxy S25 with Chrome on the same phone.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { failureIn } from '../../bench/native-h2/runner/lib/app-log.mjs';
import { androidAdb, readAndroidApp } from '../lib/android-device.ts';
import { appLogcat, lateLog } from '../lib/creek-log.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.CreekActivity`;
const WEB_STEADY = join(ROOT, 'bench/native-h2/creek-frame/web/steady.mjs');
const PRESETS = ['low', 'medium', 'high', 'ultra'] as const;
type CreekPreset = (typeof PRESETS)[number];
const DEFAULT_QUERY = (preset: CreekPreset) =>
	`demo=creek&ui=off&preset=${preset}&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off&render-scale=1&still-route`;

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const at = args.indexOf(name);
	if (at === -1) return undefined;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
};
const serial = option('--serial') ?? process.env.ANDROID_SERIAL;
if (args.includes('--serial') && !serial) throw new Error('--serial needs a device serial');
if (args.includes('--no-install') && args.includes('--apk'))
	throw new Error('--no-install cannot be combined with --apk');
const apk = resolve(option('--apk') ?? DEFAULT_APK);
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const presetOption = option('--preset') ?? 'low';
if (!PRESETS.includes(presetOption as CreekPreset))
	throw new Error('--preset must be low, medium, high or ultra');
const preset = presetOption as CreekPreset;
const seconds = Number(option('--seconds') ?? 10);
const pairs = Number(option('--pairs') ?? 7);
const timeoutMs = Number(option('--timeout-ms') ?? 600_000);
const webQuery = option('--web-query') ?? DEFAULT_QUERY(preset);
const webWidth = Number(option('--web-width') ?? 960);
const webHeight = Number(option('--web-height') ?? 540);
const webPixelRatio = Number(option('--web-pixel-ratio') ?? 1);
const inputProbe = args.includes('--input-probe');
const noInstall = args.includes('--no-install');
const outOption = option('--out');
const outDirOption = option('--out-dir');
if (!(seconds > 0) || !Number.isInteger(seconds))
	throw new Error('--seconds must be a positive whole number');
if (!(pairs > 0) || !Number.isInteger(pairs))
	throw new Error('--pairs must be a positive whole number');
if (!(timeoutMs > 0)) throw new Error('--timeout-ms must be positive');
if (!(webWidth > 0) || !(webHeight > 0) || !(webPixelRatio > 0))
	throw new Error('--web-width, --web-height and --web-pixel-ratio must be positive');
const out = outOption === undefined ? undefined : resolve(outOption);
const outDir = outDirOption === undefined ? undefined : resolve(outDirOption);
if (outDir !== undefined) mkdirSync(outDir, { recursive: true });

const app = readAndroidApp(apk);
const git = (...gitArgs: string[]) =>
	execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
const sourceCommit = git('rev-parse', 'HEAD');
const sourceDirty = git('status', '--porcelain', '--untracked-files=no').length > 0;
const device = androidAdb(serial);
const apiLevel = Number(device.shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(device.shell('getconf PAGESIZE').trim());
const model = device.shell('getprop ro.product.model').trim();
const wmSize = device.shell('wm size', true).trim();
const wmDensity = device.shell('wm density', true).trim();
console.log(`device: ${device.serial ?? serial ?? 'default'} ${model} API ${apiLevel}`);
if (!noInstall) console.log(device.adb(['install', '-r', apk]).trim());

interface NativeRun {
	steady: Record<string, unknown> & {
		seconds: number;
		frames: number;
		frameTimeMs?: number;
		presentedFps?: number;
	};
	memory: Record<string, unknown> | null;
	replayProfile: Record<string, unknown> | null;
	frameTimeMs: number;
	log: string;
}

interface WebRun {
	record: Record<string, unknown>;
	steady: Record<string, unknown> & {
		seconds: number;
		frames: number;
		frameTimeMs?: number;
		presentedFps?: number;
	};
	frameTimeMs: number;
}

function frameTimeOf(steady: { seconds: number; frames: number; frameTimeMs?: number }): number {
	if (typeof steady.frameTimeMs === 'number' && steady.frameTimeMs > 0) return steady.frameTimeMs;
	if (!(steady.frames > 0) || !(steady.seconds > 0))
		throw new Error(`a run drew ${steady.frames} frames in ${steady.seconds} seconds`);
	return (steady.seconds * 1000) / steady.frames;
}

function parseLogJson(log: string, marker: string): Record<string, unknown> | null {
	const lines = log.split('\n');
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index] as string;
		const at = line.indexOf(marker);
		if (at === -1) continue;
		const text = line.slice(at + marker.length).trim();
		try {
			const value = JSON.parse(text) as unknown;
			if (value !== null && typeof value === 'object' && !Array.isArray(value))
				return value as Record<string, unknown>;
		} catch {
			// A partial or broken line is not a result.
		}
	}
	return null;
}

async function runNative(order: number): Promise<NativeRun> {
	device.shell(`am force-stop ${PACKAGE}`, true);
	device.shell('input keyevent KEYCODE_WAKEUP', true);
	device.shell('wm dismiss-keyguard', true);
	device.adb(['logcat', '-c']);
	const start = device.shell(
		`am start -W -n ${ACTIVITY} --ez steady_probe true --ei steady_seconds ${seconds}` +
			` --es preset ${preset}` +
			(inputProbe ? ' --ez input_probe true' : ''),
	);
	if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);
	const deadline = Date.now() + timeoutMs + seconds * 1000;
	const readLog = () => device.adb(appLogcat('Null3DCreek'));
	const refuseFailure = (log: string): void => {
		const failure = failureIn(log);
		if (failure === undefined) return;
		device.shell(`am force-stop ${PACKAGE}`, true);
		throw new Error(`the native steady run failed with ${failure}:\n${log}`);
	};
	let logs = '';
	for (;;) {
		await Bun.sleep(500);
		logs = readLog();
		refuseFailure(logs);
		if (logs.includes('NULL3D_CREEK_STEADY_PROBE_OK')) {
			logs = await lateLog(readLog);
			refuseFailure(logs);
			break;
		}
		if (Date.now() >= deadline) {
			device.shell(`am force-stop ${PACKAGE}`, true);
			throw new Error(`the native steady run timed out after ${timeoutMs} ms:\n${logs}`);
		}
	}
	device.shell(`am force-stop ${PACKAGE}`, true);
	const steady = parseLogJson(logs, 'NULL3D_CREEK_STEADY ');
	if (steady === null) throw new Error('the native steady run logged no steady result');
	if (outDir !== undefined) writeFileSync(join(outDir, `native-${order}.log`), `${logs}\n`);
	const runSeconds = Number(steady.seconds);
	const frames = Number(steady.frames);
	const frameTimeMs = frameTimeOf({
		seconds: runSeconds,
		frames,
		frameTimeMs: typeof steady.frameTimeMs === 'number' ? steady.frameTimeMs : undefined,
	});
	return {
		steady: { ...steady, seconds: runSeconds, frames } as NativeRun['steady'],
		memory: parseLogJson(logs, 'NULL3D_CREEK_PROBE_MEMORY '),
		replayProfile: parseLogJson(logs, 'NULL3D_CREEK_REPLAY_PROFILE '),
		frameTimeMs,
		log: logs,
	};
}

function runWeb(order: number): WebRun {
	const temp = outDir === undefined ? mkdtempSync(join(tmpdir(), 'creek-frame-time-')) : outDir;
	const file =
		outDir === undefined ? join(temp, `web-${order}.json`) : join(outDir, `web-${order}.json`);
	try {
		const result = Bun.spawnSync([
			'node',
			WEB_STEADY,
			'--out',
			file,
			'--seconds',
			String(seconds),
			'--query',
			webQuery,
			'--width',
			String(webWidth),
			'--height',
			String(webHeight),
			'--pixel-ratio',
			String(webPixelRatio),
		]);
		if (result.exitCode !== 0) {
			throw new Error(
				`the Chrome steady run failed:\n${result.stdout.toString()}${result.stderr.toString()}`,
			);
		}
		const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
		const steady = (record.result ?? {}) as Record<string, unknown>;
		const runSeconds = Number(steady.seconds);
		const frames = Number(steady.frames);
		const frameTimeMs = frameTimeOf({ seconds: runSeconds, frames });
		return {
			record,
			steady: { ...steady, seconds: runSeconds, frames } as WebRun['steady'],
			frameTimeMs,
		};
	} finally {
		if (outDir === undefined) rmSync(temp, { recursive: true, force: true });
	}
}

/** Fails when the native and Chrome runs drew canvases of different sizes, which breaks the comparison. */
function checkComparable(nativeRun: NativeRun, webRun: WebRun): void {
	const view = nativeRun.steady.view as
		| {
				canvasWidth?: unknown;
				canvasHeight?: unknown;
				cssWidth?: unknown;
				cssHeight?: unknown;
		  }
		| null
		| undefined;
	const webCanvas = webRun.record.canvas as
		| {
				width?: unknown;
				height?: unknown;
				cssWidth?: unknown;
				cssHeight?: unknown;
		  }
		| null
		| undefined;
	if (view === undefined || view === null || webCanvas === undefined || webCanvas === null) {
		throw new Error(
			'the size check needs the native view and web canvas fields; update the live app and web steady record',
		);
	}
	const pairs: Array<[string, unknown, unknown]> = [
		['canvas width', view.canvasWidth, webCanvas.width],
		['canvas height', view.canvasHeight, webCanvas.height],
		['CSS width', view.cssWidth, webCanvas.cssWidth],
		['CSS height', view.cssHeight, webCanvas.cssHeight],
	];
	const unreadable = pairs.filter(
		([, native, web]) =>
			typeof native !== 'number' ||
			!Number.isFinite(native) ||
			typeof web !== 'number' ||
			!Number.isFinite(web),
	);
	if (unreadable.length > 0) {
		const detail = unreadable
			.map(([name, native, web]) => `${name}: native ${String(native)} web ${String(web)}`)
			.join(', ');
		throw new Error(`the canvas size fields are missing or not numeric (${detail})`);
	}
	const mismatched = pairs.filter(([, native, web]) => native !== web);
	if (mismatched.length > 0) {
		const detail = mismatched
			.map(([name, native, web]) => `${name}: native ${String(native)} web ${String(web)}`)
			.join(', ');
		throw new Error(
			`native and Chrome canvases differ (${detail}); set the device orientation and density to match --web-width, --web-height and --web-pixel-ratio`,
		);
	}
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0
		? ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
		: (sorted[middle] as number);
}

function standardDeviation(values: readonly number[]): number {
	if (values.length === 0) return 0;
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	return Math.sqrt(
		values.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / values.length,
	);
}

const pairsOut: Array<{
	pair: number;
	order: 'native-first' | 'web-first';
	native: { source: NativeRun };
	web: { source: WebRun };
	ratio: number;
}> = [];
for (let pair = 1; pair <= pairs; pair++) {
	const nativeFirst = pair % 2 === 1;
	const order: 'native-first' | 'web-first' = nativeFirst ? 'native-first' : 'web-first';
	let nativeRun: NativeRun;
	let webRun: WebRun;
	if (nativeFirst) {
		nativeRun = await runNative(pair * 2 - 1);
		webRun = runWeb(pair * 2);
	} else {
		webRun = runWeb(pair * 2 - 1);
		nativeRun = await runNative(pair * 2);
	}
	checkComparable(nativeRun, webRun);
	const ratio = nativeRun.frameTimeMs / webRun.frameTimeMs;
	pairsOut.push({ pair, order, native: { source: nativeRun }, web: { source: webRun }, ratio });
	console.log(
		`pair ${pair} ${order}: native ${nativeRun.frameTimeMs.toFixed(3)} ms ` +
			`(${nativeRun.steady.frames} frames), web ${webRun.frameTimeMs.toFixed(3)} ms ` +
			`(${webRun.steady.frames} frames), ratio ${ratio.toFixed(4)}`,
	);
	await Bun.sleep(1000);
}

const ratios = pairsOut.map(({ ratio }) => ratio);
const medianRatio = median(ratios);
const meanRatio = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
const record = {
	generatedAt: new Date().toISOString(),
	commit: sourceCommit,
	dirty: sourceDirty,
	apk: {
		path: relative(ROOT, apk),
		bytes: app.apkBytes,
		sha256: app.apkSha256,
		scene: app.scene,
	},
	device: { serial: device.serial ?? serial ?? null, model, apiLevel, pageSize, wmSize, wmDensity },
	conditions: {
		seconds,
		pairs,
		inputProbe,
		native: { preset, width: 'device', drawPath: 'indirect' },
		web: { query: webQuery, width: webWidth, height: webHeight, pixelRatio: webPixelRatio },
	},
	pairs: pairsOut.map(({ pair, order, native, web, ratio }) => ({
		pair,
		order,
		ratio,
		native: {
			seconds: native.source.steady.seconds,
			frames: native.source.steady.frames,
			frameTimeMs: native.source.frameTimeMs,
			presentedFps: native.source.steady.presentedFps ?? null,
			cpuMs: native.source.steady.cpuMs ?? null,
			gpuMs: native.source.steady.gpuMs ?? null,
			slowFrames: native.source.steady.slowFrames ?? null,
			view: native.source.steady.view ?? null,
			visibility: native.source.steady.visibility ?? null,
			inputProbeStats: native.source.steady.inputProbeStats ?? null,
			memory: native.source.memory,
			replayProfile: native.source.replayProfile,
		},
		web: {
			canvas: web.source.record.canvas ?? null,
			devicePixelRatio: web.source.record.devicePixelRatio ?? null,
			seconds: web.source.steady.seconds,
			frames: web.source.steady.frames,
			frameTimeMs: web.source.frameTimeMs,
			presentedFps: web.source.steady.presentedFps ?? null,
			cpuMs: web.source.steady.cpuMs ?? null,
			gpuMs: web.source.steady.gpuMs ?? null,
			slowFrames: web.source.steady.slowFrames ?? null,
		},
	})),
	medianRatio,
	meanRatio,
	standardDeviation: standardDeviation(ratios),
	passesRatioRule: medianRatio <= 1.05,
	note: 'Emulator or device pair result; a section 8 phone pass needs the Pixel 9 and Galaxy S25 with Chrome on the same phone.',
};
const text = `${JSON.stringify(record, null, '\t')}\n`;
if (out !== undefined) {
	mkdirSync(resolve(out, '..'), { recursive: true });
	writeFileSync(out, text);
}
console.log(
	JSON.stringify({
		pairs,
		seconds,
		medianRatio,
		meanRatio,
		standardDeviation: record.standardDeviation,
		passesRatioRule: record.passesRatioRule,
		out: out === undefined ? null : relative(ROOT, out),
	}),
);
