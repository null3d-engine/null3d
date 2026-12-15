// Installs the live app and measures the native label pipeline on one connected device or
// emulator. Run from the repository root after building the probe-feature live APK:
//   bun tools/native/label-bench-android.ts --serial emulator-5554 --evidence <path>
//
// The benchmark drives the production label presenter and Null3dSceneView bridge across binding
// counts 0, 1, 100, 256 and 1024, plus a 1024-label depth-order scenario. It logs measurement JSON
// lines and finishes with NULL3D_LABEL_BENCH_OK or NULL3D_LABEL_BENCH_FAIL.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type AndroidEvidence, androidAdb, writeAndroidEvidence } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.LabelBenchmarkActivity`;
const MARKER = 'NULL3D_LABEL_BENCH_JSON ';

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
const evidenceOption = option('--evidence');
const apk = option('--apk') ?? DEFAULT_APK;
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the probe sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const timeoutMs = Number(option('--timeout') ?? 240_000);
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');
const apkBytes = readFileSync(apk);
const apkSha256 = createHash('sha256').update(apkBytes).digest('hex');
const git = (...gitArgs: string[]) =>
	execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
const sourceCommit = git('rev-parse', 'HEAD');
const sourceDirty = git('status', '--porcelain', '--untracked-files=no').length > 0;

const device = androidAdb(serial);
const { adb, shell } = device;
console.log(`device: ${adb(['get-state']).trim()}`);
const apiLevel = Number(shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(shell('getconf PAGESIZE').trim());
const model = shell('getprop ro.product.model').trim();
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
if (!(apiLevel >= 29)) throw new Error(`the device API level ${apiLevel} is older than 29`);

shell(`am force-stop ${PACKAGE}`, true);
console.log(adb(['install', '-r', apk]).trim());
await Bun.sleep(1500);
adb(['logcat', '-c']);
const start = shell(`am start -W -n ${ACTIVITY}`);
if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

interface Measurement {
	kind: 'js' | 'java';
	scenario: string;
	count: number;
	phase: string;
	[key: string]: unknown;
}

function collect(logs: string): Measurement[] {
	const lines = logs.split('\n');
	const found: Measurement[] = [];
	for (const line of lines) {
		const at = line.indexOf(MARKER);
		if (at === -1) continue;
		try {
			const parsed = JSON.parse(line.slice(at + MARKER.length)) as Record<string, unknown>;
			if (typeof parsed.kind !== 'string' || typeof parsed.phase !== 'string') continue;
			found.push(parsed as unknown as Measurement);
		} catch {
			// Ignore a partial or unrelated line.
		}
	}
	return found;
}

function structure(measurements: Measurement[]) {
	let setup: Record<string, unknown> | null = null;
	let calibration: Record<string, unknown> | null = null;
	const scenarios: Record<string, Record<string, unknown>> = {};
	for (const measurement of measurements) {
		const { kind, scenario, count, phase, ...rest } = measurement;
		if (scenario === 'setup') {
			if (phase === 'setup') setup = rest;
			if (phase === 'calibration') calibration = rest;
			continue;
		}
		let entry = scenarios[scenario];
		if (entry === undefined) {
			entry = { count, js: {}, java: {} };
			scenarios[scenario] = entry;
		}
		const bucket = entry[kind] as Record<string, unknown>;
		bucket[phase] = rest;
	}
	return { setup, calibration, scenarios };
}

const deadline = Date.now() + timeoutMs;
let logs = '';
for (;;) {
	await Bun.sleep(500);
	logs = adb(['logcat', '-d', '-s', 'Null3DLabelBench:V', 'null3d:V', 'AndroidRuntime:E']);
	const failure = ['NULL3D_LABEL_BENCH_FAIL', 'FATAL EXCEPTION'].find((marker) =>
		logs.includes(marker),
	);
	if (failure !== undefined) {
		console.error(logs);
		throw new Error(`the Android label benchmark failed: ${failure}`);
	}
	const ok = logs.split('\n').find((line) => line.includes('NULL3D_LABEL_BENCH_OK'));
	if (ok !== undefined) {
		const result = ok.trim();
		const measurements = collect(logs);
		const summary = structure(measurements);
		console.log(result);
		console.log(`measurement lines: ${measurements.length}`);
		if (evidenceOption !== undefined) {
			const evidence = {
				commit: sourceCommit,
				dirty: sourceDirty,
				apk: relative(ROOT, apk),
				apkBytes: apkBytes.length,
				apkSha256,
				serial: device.serial ?? null,
				model,
				apiLevel,
				pageSize,
				result,
				view: summary.setup,
				calibration: summary.calibration,
				scenarios: summary.scenarios,
				methodology: {
					build:
						'Live debug APK built from the probe sketch variant (--label-probe); the benchmark script loads the built sketch bundle with label-probe-entry.js, which reports start without starting the engine or WebGPU.',
					scene:
						'900 x 800 px Null3dSceneView on the device density (CSS size and ratio in view); the synthetic control buffer has capacity for 1024 screen and 1024 3D labels.',
					presenter:
						'NativeLabelPresenter.update over changed synthetic frames with a no-op sink, using two prebuilt alternating label regions. The loop reuses the previous completion timestamp, so each sample makes one host.now() call. view.clockCallUs records the measured cost of one host.now() call. 0-binding snapshots are 32-byte headers crafted for the host/JNI/Android stages because the presenter sends no empty frame.',
					changed:
						'Presenter service path per frame: read/encode, validateLabelSnapshot, and __null3dHost.ui.sendLabelFrame; twenty changed frames are delivered one per turn with JNI timing. Each single-frame step brackets one update with two host.now() calls because it is a separate host turn.',
					validate: 'validateLabelSnapshot on the captured snapshot buffer.',
					hostSend:
						'__null3dHost.ui.sendLabelFrame on a view-token-0 copy of the captured buffer; covers JS-to-C++ copy, header validation and pending-frame coalescing. Each sample makes one host.now() call by reusing the previous timestamp.',
					jniCopy:
						'NewByteArray + SetByteArrayRegion in PostLabelFrameOnJava; jniCall is CallVoidMethod into Null3dSceneView.onLabelFrame.',
					androidParse:
						'LabelSnapshot.Reader.parse into reused arrays on presenter-generated template bytes. Timing runs with allocation counting stopped; allocation counts come from a separate pass bracketed by Debug.startAllocCounting/stopAllocCounting.',
					androidApply:
						'Null3dSceneView.applyParsedLabelSnapshot through the live app package bridge with a reused Reader and preallocated matrices and sort buffers; records are rotated among same-kind records before each apply. No reflection or method handles are called per frame. Timing runs with allocation counting stopped; allocation counts come from a separate pass bracketed by Debug.startAllocCounting/stopAllocCounting.',
					unchanged:
						'presenter.update() on the same presented frame; sentDelta, droppedDelta and JNI deliveries must stay 0. Timing runs with allocation counting stopped; a separate quiet pass with Debug.startAllocCounting/stopAllocCounting measures UI-thread allocations. pssBeforeKb/pssAfterKb come from Debug.getPss(); rssBeforeKb/rssAfterKb come from VmRSS in /proc/self/status; native heap and ART GC count are recorded.',
					coalesce:
						'32 changed frames sent in one JS turn through the presenter service path using the prebuilt alternating regions; each sample makes one host.now() call. The host pending queue drops 31 and delivers 1 through JNI. Java coalescing calls onLabelFrame 8 times on the UI thread before the Choreographer apply.',
					depthOrder:
						'1024 3D labels across changed depths; layoutChanges comes from a global layout listener, and allVisible, uniqueRanks and ranksChanged come from the views after the frames.',
					limits: [
						'The allocation counter is calibrated on the UI thread and reports Java heap allocations only; the ART runtime counters are process-wide. Allocation tracking is turned on only around the separate allocation passes, never during timing.',
						'Java UI-thread parse and apply report zero allocations per frame. The JNI frame copy in PostLabelFrameOnJava still creates one byte[] per changed frame; this is the on-change snapshot copy and is absent on unchanged frames. Reusing one buffer would need cross-thread ownership/acknowledgement or a direct-buffer bridge change, so this stays a documented section 7 limit.',
						'JSC does not expose a JS heap allocation counter through the host API. The unchanged path is checked through zero sends, zero JNI deliveries, zero Java UI-thread allocations, stable timing, PSS and native heap; JSC allocation itself is not counted.',
					],
				},
				log: logs.trimEnd(),
			} satisfies AndroidEvidence & Record<string, unknown>;
			writeAndroidEvidence(ROOT, evidenceOption, evidence);
		}
		process.exit(0);
	}
	if (Date.now() >= deadline) {
		console.error(logs);
		throw new Error(
			`the Android label benchmark wrote no result within ${timeoutMs / 1000} seconds`,
		);
	}
}
