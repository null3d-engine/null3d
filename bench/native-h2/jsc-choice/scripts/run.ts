// biome-ignore-all lint/suspicious/noExplicitAny: the apps write free-form JSON
// Runs the test apps of every JavaScriptCore build on one emulator and writes one record per run.
//
//   bun scripts/run.ts <label> [--repeats 5] [--engines a,b] [--tests a,b] [--serial emulator-5586]
//
// Each round visits every engine once, and the next round starts at the next engine, so a slow
// spell of the host touches them all alike. Every run is a new process, because JavaScriptCore reads
// its options once. The records go to results/<label>.json and the apps' own files to results/raw/.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

interface Test {
	/** The application ID for one engine. */
	app: (engine: string) => string;
	/** The APK, below this folder. */
	apk: (engine: string) => string;
	activity: string;
	extras?: string;
	/** The file that the app writes when it ends. */
	file: string;
	/** Keeps what the comparison needs from that file. */
	pick: (result: any) => unknown;
}

/** A running app ends with one of these lines, unless its process dies first. */
const ENDED = /PROBE_DONE|PROBE_ERROR|ZC_ACTIVITY_DONE|H2PROBE:|H2SCENE:|H2ERROR:/;
/** An app reports a fault that it caught, or that stopped it before it could start, in one of these. */
const FAULT = /H2ERROR|PROBE_ERROR|java\.lang\.UnsatisfiedLinkError/;
const TIMEOUT_MS = 300_000;

const apkName = (module: string, engine: string) =>
	`${module}/build/outputs/apk/${engine}/debug/${module}-${engine}-debug.apk`;

function benchmark(syntax: 'canonical' | 'es2017', scene: boolean): Test {
	return {
		app: (engine) => `dev.null3d.h2bench.${syntax}.${engine}`,
		apk: (engine) =>
			`bench/build/outputs/apk/${syntax}${engine[0]?.toUpperCase()}${engine.slice(1)}/debug/bench-${syntax}-${engine}-debug.apk`,
		activity: 'dev.null3d.h2bench.MainActivity',
		extras: scene ? '--ez scene true' : '',
		file: scene ? 'h2-scene-result.json' : 'h2-result.json',
		pick: scene ? pickScene : pickReplay,
	};
}

function pickReplay(result: any) {
	const modes = ['js', 'nativeHook', 'nativeObjects', 'nativePacked'];
	return {
		medianMs: Object.fromEntries(modes.map((mode) => [mode, result[mode].medianMs])),
		p95Ms: Object.fromEntries(modes.map((mode) => [mode, result[mode].p95Ms])),
		checks: {
			drawCallsPerFrame: result.js.drawCallsPerFrame,
			objectSink: result.nativeObjects.nativeCallSink,
			packedSink: result.nativePacked.nativeCallSink,
			fieldMismatches: result.packedFieldMismatches,
			headerMismatches: result.packedHeaderMismatches,
		},
	};
}

function pickScene(result: any) {
	const modes = Object.entries<any>(result.modes);
	const each = (read: (mode: any) => unknown) =>
		Object.fromEntries(modes.map(([name, mode]) => [name, read(mode)]));
	return {
		medianMs: each((mode) => round(mode.busy.median)),
		p95Ms: each((mode) => round(mode.busy.p95)),
		checks: each((mode) => ({
			checksum: mode.checksums[0],
			deterministic: mode.deterministic,
			motionChanged: mode.motionChanged,
			viewsMatch: mode.viewsMatch,
		})),
	};
}

function pickBridge(result: any) {
	const detail = (name: string) =>
		result.tests.find((entry: any) => entry.name.startsWith(name))?.detail;
	const wraps = detail('a wrap of any size');
	const frame = detail('the engine memory makes its views');
	const grown = detail('growth by committing');
	return {
		passed: result.tests.filter((entry: any) => entry.ok).length,
		total: result.tests.length,
		failed: result.tests
			.filter((entry: any) => !entry.ok)
			.map((entry: any) => ({ name: entry.name, error: entry.error ?? entry.detail })),
		wrapMinNs: Array.isArray(wraps) ? wraps.map((entry: any) => entry.minNs) : undefined,
		frameNs: frame?.perFrameNs,
		growthKeepsPointer: grown?.pointerKept,
		growthWrapMedianNs: grown?.wrapMedianNs,
		shared: detail('a shared buffer allocated'),
	};
}

const TESTS: Record<string, Test> = {
	probe: {
		app: (engine) => `dev.null3d.jscprobe.${engine}`,
		apk: (engine) => apkName('probe', engine),
		activity: 'dev.null3d.jscprobe.MainActivity',
		file: 'probe-result.json',
		pick: (result) => result,
	},
	bridge: {
		app: (engine) => `dev.null3d.h2zerocopyspike.${engine}`,
		apk: (engine) => apkName('bridge', engine),
		activity: 'dev.null3d.h2zerocopyspike.MainActivity',
		file: 'zero-copy-result.json',
		pick: pickBridge,
	},
	replay: benchmark('es2017', false),
	scene: benchmark('es2017', true),
	'replay-canonical': benchmark('canonical', false),
	'scene-canonical': benchmark('canonical', true),
};

const round = (value: number) => Math.round(value * 1000) / 1000;

const root = join(import.meta.dir, '..');
const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		repeats: { type: 'string', default: '5' },
		engines: { type: 'string', default: 'r294992,jsc2026004,bunwebkit,webkit2545' },
		tests: { type: 'string', default: Object.keys(TESTS).join(',') },
		serial: { type: 'string', default: 'emulator-5586' },
	},
});
const label = positionals[0];
if (!label) throw new Error('Give a label for the result file.');
if (!options.serial.startsWith('emulator-')) throw new Error('This script drives emulators only.');
const sdk = process.env.ANDROID_HOME ?? `${process.env.HOME}/Library/Android/sdk`;

function adb(...args: string[]): string {
	const { exitCode, stdout, stderr } = Bun.spawnSync([
		`${sdk}/platform-tools/adb`,
		'-s',
		options.serial,
		...args,
	]);
	if (exitCode !== 0) throw new Error(`adb ${args.join(' ')}: ${stderr}${stdout}`);
	return stdout.toString().trim();
}

/** Runs a shell command on the device whose failure is an answer, not a fault. */
const ask = (command: string) => adb('shell', `${command} || true`);

async function run(name: string, engine: string, jit: boolean, raw: string) {
	const test = TESTS[name] as Test;
	const app = test.app(engine);
	const file = `/sdcard/Android/data/${app}/files/${test.file}`;
	ask(`am force-stop ${app}; rm -f ${file}`);
	adb('logcat', '-b', 'all', '-c');
	const load = round(loadavg()[0] as number);
	adb('shell', `am start -W -n ${app}/${test.activity} --ez jit ${jit} ${test.extras ?? ''}`);

	const deadline = performance.now() + TIMEOUT_MS;
	let outcome = 'timeout';
	while (performance.now() < deadline) {
		const log = adb('logcat', '-d', '-s', 'JSCPROBE:I', 'ZCSPIKE:I', 'H2RESULT:I', 'H2JS:I');
		if (ENDED.test(log)) {
			outcome = 'ended';
			break;
		}
		if (!ask(`pidof ${app}`)) {
			outcome = 'crash';
			break;
		}
		await Bun.sleep(500);
	}
	// An app can write its result and then die while it frees the engine, so this waits for that.
	await Bun.sleep(1000);
	const record = { test: name, engine, jit, load };
	const text = ask(`cat ${file} 2>/dev/null`);
	const crash = adb('logcat', '-d', '-b', 'crash')
		.split('\n')
		.filter((line) => /DEBUG\s*:\s*(Abort message|signal \d|#0[0-5] pc)/.test(line))
		.map((line) => line.replace(/^.*DEBUG\s*:\s*/, '').replace(/\/data\/app\/\S*\//, ''));
	const error = adb('logcat', '-d')
		.split('\n')
		.filter((line) => FAULT.test(line))
		.map((line) => line.slice(line.search(FAULT)).replace(/\/data\/app\/\S*\//g, ''))
		.slice(0, 2);
	ask(`am force-stop ${app}`);
	if (text) writeFileSync(raw, text);
	return {
		...record,
		outcome: outcome === 'ended' && !text ? 'error' : outcome,
		...(crash.length > 0 ? { crash: crash.slice(0, 7) } : {}),
		...(error.length > 0 ? { error } : {}),
		...(text ? { result: test.pick(JSON.parse(text)) } : {}),
	};
}

const engines = options.engines.split(',');
const tests = options.tests.split(',');
const output = join(root, 'results', `${label}.json`);
mkdirSync(join(root, 'results/raw', label), { recursive: true });

/** Each installed app's compatibility mode for 16 KB pages, as Android records it: 0 is none. */
const compatibility: Record<string, string> = {};
for (const name of tests) {
	const test = TESTS[name] as Test;
	for (const engine of engines) {
		adb('install', '-r', join(root, test.apk(engine)));
		const mode = ask(`dumpsys package ${test.app(engine)} | grep pageSizeCompat`);
		compatibility[test.app(engine)] = mode.replace(/^.*=/, '');
	}
}

const device = {
	fingerprint: ask('getprop ro.build.fingerprint'),
	api: ask('getprop ro.build.version.sdk'),
	abi: ask('getprop ro.product.cpu.abi'),
	pageSize: Number(ask('getconf PAGE_SIZE')),
};
const libraries = Object.fromEntries(
	engines.map((engine) => [
		engine,
		new Bun.CryptoHasher('sha256')
			.update(readFileSync(join(root, 'engines', engine, 'jniLibs/arm64-v8a/libjsc.so')))
			.digest('hex'),
	]),
);
const runs: unknown[] = [];
for (let repeat = 0; repeat < Number(options.repeats); repeat++) {
	for (const name of tests) {
		for (let turn = 0; turn < engines.length; turn++) {
			const engine = engines[(turn + repeat) % engines.length] as string;
			for (const jit of [true, false]) {
				const raw = join(root, 'results/raw', label, `${name}-${engine}-${jit}-${repeat}.json`);
				const record = await run(name, engine, jit, raw);
				runs.push({ repeat, ...record });
				console.log(`${repeat} ${name} ${engine} jit=${jit}: ${record.outcome}`);
				writeFileSync(
					output,
					`${JSON.stringify({ label, device, compatibility, libraries, runs }, null, '\t')}\n`,
				);
			}
		}
	}
}
