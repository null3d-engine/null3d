// Each tool that runs the app must refuse a run whose log holds an error of the sketch or of
// the GPU, or a crash of the app. The app draws on after such an error and logs the result that the
// tool waits for. So each test starts the real tool against a stand-in phone, whose log holds the
// good result with and without the fault. The clean log must take the tool past its check, or the
// refusal would prove nothing. Another app's crash is no fault of the run.

import { afterAll, describe, expect, test } from 'bun:test';
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipOf } from '../../bench/native-h2/phones/zip-of.ts';
import { EngineError } from '../../packages/engine/src/errors/engine-error.ts';
import { errorText } from '../../packages/engine/src/host/error-text.ts';
import { scaledBudget } from '../../tests/lib/run-budget.ts';

const ROOT = join(import.meta.dir, '../..');
const RESULTS = join(ROOT, 'bench/native-h2/creek-frame/results');
/** A tool starts, waits for its stand-in phone to settle and reads the log a few times. */
const TOOL_MS = scaledBudget(60_000);

const folder = mkdtempSync(join(tmpdir(), 'creek-log-tools-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const inFolder = (name: string, text: string): string => {
	const path = join(folder, name);
	writeFileSync(path, text);
	return path;
};

const line = (tag: string, message: string) => `12-19 11:16:42.534 I/${tag}(14624): ${message}`;
/** The line that the app logs when the sketch fails under the water. */
const SKETCH_ERROR = line(
	'null3d',
	"[warn] NULL3D_CREEK_SKETCH_ERROR null is not an object (evaluating 'build[target]')",
);
/** The engine's line after the GPU rejected a command, which leaves out what the command draws. */
const GPU_ERROR = line(
	'null3d',
	`[error] ${errorText(new EngineError('E1305', "the render worker's GPU rejected a command: too large."))}`,
);
/** The engine's line for the wrong GPU call that a measuring tool makes on purpose. */
const ANSWER = line(
	'null3d',
	`[error] ${errorText(new EngineError('E1305', "the render worker's GPU rejected a command: Buffer usages (BufferUsage::(MapRead|MapWrite)) is invalid.")).split('\n')[0]}`,
);
/** The same line from an older app, which logged the stack alone. */
const OLD_ANSWER = line('null3d', '[error] gpuFailure@sketch.js:69448:43');
/** The system's line when native code of the app's process crashes. */
const NATIVE_CRASH = '12-19 11:16:43.100 F/libc    (14624): Fatal signal 11 (SIGSEGV), code 1';
/** The system's line when another app crashes. */
const OTHER_CRASH = '12-19 11:16:43.100 E/AndroidRuntime( 2201): FATAL EXCEPTION: main';

/** Each fault that refuses a run, with the words of its line that the refusal must quote. */
const FAULTS = [
	['an error of the sketch', SKETCH_ERROR, 'NULL3D_CREEK_SKETCH_ERROR'],
	['an error of the GPU', GPU_ERROR, 'E1305'],
	['a native crash', NATIVE_CRASH, 'Fatal signal 11'],
] as const;

/** Runs a tool to its end and returns its exit code with all that it printed. */
async function run(command: string[], env: Record<string, string>) {
	const tool = Bun.spawn(command, {
		cwd: ROOT,
		env: { ...process.env, ...env },
		stdout: 'pipe',
		stderr: 'pipe',
	});
	const [out, err] = await Promise.all([
		new Response(tool.stdout).text(),
		new Response(tool.stderr).text(),
	]);
	return { code: await tool.exited, text: out + err };
}

/**
 * An adb whose phone answers each question of the tools and gives `log` as its log. `late` joins the
 * log after the tool's first look at it.
 */
function standInAdb(name: string, log: string, late = ''): string {
	const logPath = inFolder(`${name}.log`, log);
	const latePath = inFolder(`${name}-late.log`, late);
	const path = inFolder(
		`${name}-adb`,
		`#!/bin/sh
case "$*" in
	*ro.build.version.sdk*) echo 36 ;;
	*PAGESIZE*) echo 16384 ;;
	*'am start'*) echo 'Status: ok' ;;
	*'logcat -d'*) cat '${logPath}'; cat '${latePath}' >> '${logPath}' ;;
	*) echo stand-in ;;
esac
`,
	);
	chmodSync(path, 0o755);
	return path;
}

describe('a tool that reads the log with adb', () => {
	// The tools read the app as a zip archive: this one is empty, with only the archive's end record.
	const apk = inFolder('app.apk', `PK\u0005\u0006${'\0'.repeat(18)}`);
	const tools = [
		{
			tool: 'creek-android.ts',
			args: [],
			result: line('Null3DCreek', 'NULL3D_CREEK_FRAME_OK 960x540'),
			clean: { code: 0, text: 'NULL3D_CREEK_FRAME_OK' },
		},
		{
			tool: 'creek-interaction-android.ts',
			args: [],
			result: line('Null3DCreekProbe', 'NULL3D_CREEK_INTERACTION_OK {}'),
			clean: { code: 0, text: 'NULL3D_CREEK_INTERACTION_OK' },
		},
		{
			tool: 'sketch-android.ts',
			args: [],
			result: [
				line('Null3DCi', 'NULL3D_CI_FIRST_FRAME canvas=320x180 tier=webgpu'),
				line('Null3DCi', 'NULL3D_CI_FRAME_OK ms=900'),
			].join('\n'),
			clean: { code: 0, text: 'first frame drew in 900 ms' },
		},
		{
			tool: 'creek-frame-time.ts',
			args: ['--pairs', '1', '--seconds', '1'],
			result: line('Null3DCreek', 'NULL3D_CREEK_STEADY_PROBE_OK'),
			// The log holds no measurement, so a run that passes the check stops at the next step,
			// before the tool starts a browser.
			clean: { code: 1, text: 'logged no steady result' },
		},
	];
	for (const { tool, args, result, clean } of tools) {
		const start = (adb: string) =>
			run(['bun', join(ROOT, 'tools/native', tool), '--apk', apk, ...args], { ADB: adb });

		for (const [at, [fault, text, named]] of FAULTS.entries())
			for (const [when, log, late] of [
				['before', `${text}\n${result}\n`, ''],
				['after', `${result}\n`, `${text}\n`],
			] as const)
				test.concurrent(
					`${tool} refuses a run with ${fault} ${when} its result`,
					async () => {
						const broken = await start(standInAdb(`${tool}-${at}-${when}`, log, late));
						expect(broken.code).toBe(1);
						expect(broken.text).toMatch(new RegExp(`error: .*failed.*${named}`));
					},
					TOOL_MS,
				);

		test.concurrent(
			`${tool} takes the same run when only another app crashes`,
			async () => {
				const taken = await start(standInAdb(`${tool}-clean`, `${OTHER_CRASH}\n${result}\n`));
				expect(taken.text).toContain(clean.text);
				expect(taken.text).not.toContain('SKETCH_ERROR');
				expect(taken.code).toBe(clean.code);
			},
			TOOL_MS,
		);
	}
});

describe('the tools that measure the live app', () => {
	const DONE = 'NULL3D_CREEK_STEADY_PROBE_OK';
	const PLANNED = 'NULL3D_BLEND_PLANNED_ERROR';
	const result = line('Null3DCreek', DONE);
	const plannedLine = line('null3d', `[info] ${PLANNED}`);

	/** The shared part of the tools, which is plain JavaScript without types. */
	const liveApp = () => import('../../bench/native-h2/creek-frame/web/live-app.mjs' as string);

	/** Runs the app on a stand-in phone that gives the next of `reads` at each look, then the last one. */
	async function measure(reads: readonly (readonly string[])[], planned?: string): Promise<string> {
		const { runApp } = await liveApp();
		const text = reads.map((lines) => `${lines.join('\n')}\n`);
		const phone = {
			start: async () => {},
			read: async () => ({ whole: text.length > 1 ? text.shift() : text[0] }),
		};
		return runApp(phone, [], { done: DONE, limitMs: TOOL_MS, pollMs: 1, planned });
	}
	const measured = (name: string, check: () => Promise<void>) =>
		test.concurrent(name, check, TOOL_MS);

	measured('refuse a planned failure when no wrong call is planned', async () => {
		await expect(measure([[plannedLine, ANSWER, result]])).rejects.toThrow('E1305');
	});
	for (const [fault, text, named] of FAULTS) {
		measured(`refuse ${fault} that comes after the result`, async () => {
			await expect(measure([[result], [result, text]])).rejects.toThrow(named);
		});
	}
	measured('refuse the app at once when it fails for good after the planned call', async () => {
		const never = [plannedLine, ANSWER, SKETCH_ERROR];
		await expect(measure([never], PLANNED)).rejects.toThrow('NULL3D_CREEK_SKETCH_ERROR');
	});
	test('find each place of the boot script that they change once', async () => {
		const { BOOT_PLACES } = await liveApp();
		const boot = readFileSync(join(ROOT, 'platforms/android/live/src/main/assets/boot.js'), 'utf8');
		const places = Object.entries<string>(BOOT_PLACES);
		expect(places.length).toBeGreaterThan(0);
		for (const [name, text] of places)
			expect(`${name}: ${boot.split(text).length - 1}`).toBe(`${name}: 1`);
	});
	test('the boot script names a typed array in an error by its kind and length', () => {
		const boot = readFileSync(join(ROOT, 'platforms/android/live/src/main/assets/boot.js'), 'utf8');
		const body = boot.slice(
			boot.indexOf('const shortenView'),
			boot.indexOf('if (!globalThis.Null3dSketch ||'),
		);
		const lines: string[] = [];
		const page = { error: (..._args: unknown[]) => {} };
		new Function('console', 'log', body)(page, (_level: string, text: string) => lines.push(text));
		const bytes = new Uint8Array(4096);
		page.error('bad', bytes, { bytes }, [bytes, 1n], new Error('gone').message);
		expect(lines).toEqual([
			'NULL3D_CREEK_CONSOLE bad Uint8Array(4096) {"bytes":"Uint8Array(4096)"} Array(2) gone',
		]);
	});

	/**
	 * The log of the planned wrong call on a stand-in GPU. An error of the last frames arrives after
	 * `lateMs` and is the one that the engine reports, because it reports the first one alone.
	 */
	async function plannedLog(lateMs?: number): Promise<string[]> {
		const { plannedErrorSource } = await liveApp();
		const lines: string[] = [];
		const timers: { at: number; run: () => void }[] = [];
		let now = 0;
		const later = (run: () => void, ms: number) => timers.push({ at: now + ms, run });
		let reported = false;
		const report = (text: string) => {
			if (!reported) lines.push(text);
			reported = true;
		};
		if (lateMs !== undefined) later(() => report(GPU_ERROR), lateMs);
		const gpu = { createBuffer: () => later(() => report(ANSWER), 10) };
		const log = (level: string, text: string) => lines.push(line('null3d', `[${level}] ${text}`));
		const call = new Function(`return ${plannedErrorSource(PLANNED)}`)();
		let done = false;
		call(gpu, { setTimeout: later }, log).then(() => {
			done = true;
		});
		while (!done) {
			const next = timers.sort((a, b) => a.at - b.at).shift();
			if (next) {
				now = next.at;
				next.run();
			}
			await Promise.resolve();
		}
		return lines;
	}
	test('see an error of the last frames before the line of the planned call', async () => {
		expect(await plannedLog()).toEqual([plannedLine, ANSWER]);
		for (const lateMs of [5, 800, 2900])
			expect(await plannedLog(lateMs)).toEqual([GPU_ERROR, plannedLine]);
	});

	/** Each tool with its line before the planned call, and how it goes on after a log that counts. */
	const COSTS = ['blend-cost.mjs', PLANNED, ['--form', 'repair']] as const;
	const STARTS = ['start-check.mjs', 'NULL3D_START_PLANNED_ERROR', ['--starts', '1']] as const;
	const FAILED = 'the app reported a failure';
	const SILENT = 'the log lacks the GPU error that the app makes on purpose';
	/** What a log holds around the line of the planned call, and the words of the refusal. */
	const REFUSED = [
		['a real error before the planned call', [GPU_ERROR], [ANSWER], FAILED],
		['a real error after the planned one', [], [ANSWER, GPU_ERROR], FAILED],
		['a planned call without an error', [], [], SILENT],
		['a real GPU error in place of the planned one', [], [GPU_ERROR], FAILED],
		['an error of the sketch in place of the planned one', [], [SKETCH_ERROR], FAILED],
		['a native crash after the planned error', [], [ANSWER, NATIVE_CRASH], FAILED],
	] as const;

	for (const [tool, planned, args] of [COSTS, STARTS]) {
		const report = line('null3d', '[info] NULL3D_START_CHECK {"checks":[],"start":{"edits":{}}}');
		const logOf = (before: readonly string[], after: readonly string[]) =>
			`${[OTHER_CRASH, report, ...before, line('null3d', `[info] ${planned}`), ...after, result].join('\n')}\n`;
		/** Runs the tool on a stand-in phone, or on a kept log, and says whether it saved a result. */
		const start = async (name: string, log: string, kept = false) => {
			const out = join(folder, `${name}.json`);
			const bin = mkdtempSync(join(folder, 'bin-'));
			symlinkSync(standInAdb(name, log), join(bin, 'adb'));
			const from = kept
				? ['--read', inFolder(`${name}-kept.log`, log)]
				: ['--app', inFolder(`${name}.apk`, ''), '--serial', 'stand-in'];
			const command = ['node', join(ROOT, 'bench/native-h2/creek-frame/web', tool)];
			const ended = await run([...command, ...from, ...args, '--out', out], {
				PATH: `${bin}:${process.env.PATH}`,
			});
			return { ...ended, saved: existsSync(out) };
		};
		const reads = tool === 'blend-cost.mjs' ? [false, true] : [false];
		for (const kept of reads) {
			const of = kept ? 'a kept log' : 'a run';
			for (const [at, [fault, before, after, named]] of REFUSED.entries())
				measured(`${tool} refuses ${of} with ${fault}`, async () => {
					const broken = await start(`${tool}-${kept}-${at}`, logOf(before, after), kept);
					expect(broken.text).toContain(named);
					expect(broken.code).not.toBe(0);
					expect(broken.saved).toBe(false);
				});
			for (const [at, answer] of [ANSWER, OLD_ANSWER].entries())
				measured(`${tool} takes ${of} with the planned error alone, form ${at}`, async () => {
					const taken = await start(`${tool}-${kept}-good-${at}`, logOf([], [answer]), kept);
					expect(taken.text).not.toContain(FAILED);
					expect(taken.text).not.toContain(SILENT);
					// The log holds no measured windows, so the cost tool stops at its next step.
					if (tool === 'start-check.mjs') expect(taken).toMatchObject({ code: 0, saved: true });
					else expect(taken.text).toContain('its log holds no measurement');
				});
		}
	}
});

describe('the tool that takes a Creek picture on a cloud phone', () => {
	const account = mkdtempSync(join(folder, 'account-'));
	for (const name of ['.testmu-user', '.testmu'])
		writeFileSync(join(account, name), 'stand-in', { mode: 0o600 });
	const accepted = readFileSync(join(RESULTS, 'pixel9-live-app-log.txt'), 'utf8');
	const acceptedPicture = join(RESULTS, 'pixel9-live-app-low.png');

	/**
	 * Runs the tool with a stand-in for the cloud: `live` is the log during the session, and `whole`
	 * the phone's log after it. Any address that the stand-in does not know fails the request, so no
	 * test reaches the cloud.
	 */
	async function takePicture(name: string, live: string, whole: string) {
		const cloud = inFolder(
			`${name}-cloud.mjs`,
			`import { readFileSync } from 'node:fs';
const answers = [
	['GET', /\\/org\\/concurrency$/, { data: { max_concurrency: 1, running: 0, queued: 0 } }],
	['GET', /\\/sessions\\?status=running/, { data: null }],
	['GET', /\\/list\\?region=/, [{ deviceName: 'Pixel 9', platformVersion: '16' }]],
	['POST', /\\/app\\/upload\\//, { app_url: 'lt://stand-in' }],
	['POST', /\\/session$/, { value: { sessionId: 'stand-in' } }],
	['POST', /\\/session\\/stand-in\\/log$/, { value: [${JSON.stringify(live)}] }],
	['POST', /\\/session\\/stand-in\\/execute\\/sync$/, { value: readFileSync(${JSON.stringify(acceptedPicture)}).toString('base64') }],
	['DELETE', /\\/session\\/stand-in$/, { value: null }],
	['GET', /\\/sessions\\/stand-in\\/log\\/devicelogzip$/, Buffer.from('${zipOf(whole).toString('base64')}', 'base64')],
	['PATCH', /\\/sessions\\/stand-in$/, {}],
];
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
	const found = answers.find((each) => each[0] === method && each[1].test(String(url)));
	if (!found) throw new Error('the stand-in cloud does not know ' + method + ' ' + url);
	if (method === 'PATCH') console.log('session marked ' + JSON.parse(body).status_ind);
	return new Response(Buffer.isBuffer(found[2]) ? found[2] : JSON.stringify(found[2]));
};
`,
		);
		const record = join(folder, `${name}.json`);
		const result = await run(
			[
				'node',
				'--import',
				cloud,
				join(ROOT, 'bench/native-h2/creek-frame/web/pixel9-live-app.mjs'),
				...['--app', inFolder(`${name}.apk`, 'app'), '--wait', '30'],
				...['--limits', join(RESULTS, 'limits-galaxy-s24.json')],
				...['--emulator', acceptedPicture, '--pixel9', acceptedPicture],
				...['--out', join(folder, `${name}.png`), '--run', record],
				...['--log', join(folder, `${name}-log.txt`)],
			],
			{ HOME: account },
		);
		return { ...result, recorded: existsSync(record) };
	}

	test.concurrent(
		'takes the log and the picture of an accepted run, also when another app crashed',
		async () => {
			const taken = await takePicture('clean', accepted, `${accepted}\n${OTHER_CRASH}`);
			expect(taken.text).toContain('session marked passed');
			expect(taken).toMatchObject({ code: 0, recorded: true });
		},
		TOOL_MS,
	);

	test.concurrent(
		'refuses the run when the sketch failed while it watched',
		async () => {
			const broken = await takePicture('live', `${SKETCH_ERROR}\n${accepted}`, accepted);
			expect(broken.text).toMatch(/the app reported a failure: .*NULL3D_CREEK_SKETCH_ERROR/);
			expect(broken).toMatchObject({ code: 1, recorded: false });
		},
		TOOL_MS,
	);

	// The accepted log's own process wrote these lines, so the crash is one of the app.
	const pid = /null3d\s*\(\s*(\d+)\)/.exec(accepted)?.[1] as string;
	for (const [fault, text, named] of [
		['sketch failed', SKETCH_ERROR, 'NULL3D_CREEK_SKETCH_ERROR'],
		['GPU rejected a command', GPU_ERROR, 'E1305'],
		['app crashed', NATIVE_CRASH.replace('14624', pid), 'Fatal signal 11'],
	] as const)
		test.concurrent(
			`refuses the run when only the phone's whole log says that the ${fault}`,
			async () => {
				const broken = await takePicture(`whole-${fault}`, accepted, `${accepted}\n${text}`);
				expect(broken.text).toMatch(new RegExp(`the app reported a failure: .*${named}`));
				expect(broken.text).toContain('session marked failed');
				expect(broken).toMatchObject({ code: 1, recorded: false });
			},
			TOOL_MS,
		);
});
