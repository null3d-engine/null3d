// Each tool that runs the app must refuse a run whose log holds an error of the sketch or of
// the GPU, or a crash of the app. The app draws on after such an error and logs the result that the
// tool waits for. So each test starts the real tool against a stand-in phone, whose log holds the
// good result with and without the fault. The clean log must take the tool past its check, or the
// refusal would prove nothing. Another app's crash is no fault of the run.

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

	/** Runs the app on a stand-in phone that gives the next of `reads` at each look, then the last one. */
	async function measure(reads: readonly (readonly string[])[], planned?: string): Promise<string> {
		// The tool is plain JavaScript without types.
		const module = '../../bench/native-h2/creek-frame/web/live-app.mjs';
		const { runApp } = await import(module);
		const text = reads.map((lines) => `${lines.join('\n')}\n`);
		const phone = {
			start: async () => {},
			read: async () => ({ whole: text.length > 1 ? text.shift() : text[0] }),
		};
		return runApp(phone, [], { done: DONE, limitMs: TOOL_MS, pollMs: 1, planned });
	}
	const measured = (name: string, check: () => Promise<void>) =>
		test.concurrent(name, check, TOOL_MS);

	measured('take a run whose only failure is the answer to the planned wrong call', async () => {
		const log = [OTHER_CRASH, plannedLine, GPU_ERROR, result];
		expect(await measure([log], PLANNED)).toContain(DONE);
	});
	measured('refuse the same failure when no wrong call is planned', async () => {
		await expect(measure([[plannedLine, GPU_ERROR, result]])).rejects.toThrow('E1305');
	});
	measured('refuse a failure before the planned call', async () => {
		const log = [GPU_ERROR, plannedLine, GPU_ERROR, result];
		await expect(measure([log], PLANNED)).rejects.toThrow('E1305');
	});
	measured('refuse a second failure after the planned call', async () => {
		const log = [plannedLine, GPU_ERROR, GPU_ERROR, result];
		await expect(measure([log], PLANNED)).rejects.toThrow('E1305');
	});
	for (const [fault, text, named] of FAULTS) {
		measured(`refuse ${fault} that comes after the result`, async () => {
			await expect(measure([[result], [result, text]])).rejects.toThrow(named);
		});
	}
	const read = (name: string, log: readonly string[]) => {
		const tool = join(ROOT, 'bench/native-h2/creek-frame/web/blend-cost.mjs');
		const from = inFolder(name, `${log.join('\n')}\n`);
		const out = join(folder, `${name}.json`);
		const args = ['node', tool, '--read', from, '--form', 'repair', '--out', out];
		const { exitCode, stderr } = Bun.spawnSync(args, { stdout: 'ignore', stderr: 'pipe' });
		expect(exitCode).not.toBe(0);
		expect(existsSync(out)).toBe(false);
		return stderr.toString();
	};
	const REFUSED = 'the app reported a failure';
	measured('read a kept log by the same rule as a running app', async () => {
		// A log with the planned failure alone gets past the rule, and then lacks the app's result.
		expect(read('planned', [plannedLine, GPU_ERROR, result])).not.toContain(REFUSED);
		expect(read('second', [plannedLine, GPU_ERROR, GPU_ERROR, result])).toContain(REFUSED);
		for (const [fault, text] of FAULTS)
			expect(read(fault.replaceAll(/\W/g, '-'), [text, plannedLine, GPU_ERROR, result])).toContain(
				REFUSED,
			);
	});
	measured('refuse a native crash after the planned call', async () => {
		const log = [plannedLine, GPU_ERROR, NATIVE_CRASH, result];
		await expect(measure([log], PLANNED)).rejects.toThrow('Fatal signal 11');
	});
});

describe('the tool that takes a Creek picture on a cloud phone', () => {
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
	['GET', /\\/plan\\.json$/, { automate_plan: 'stand-in', parallel_sessions_max_allowed: 1, parallel_sessions_running: 0 }],
	['GET', /\\/devices\\.json$/, [{ os: 'android', os_version: '17.0', device: 'Google Pixel 9' }]],
	['POST', /\\/session$/, { value: { sessionId: 'stand-in' } }],
	['POST', /\\/session\\/stand-in\\/log$/, { value: [${JSON.stringify(live)}] }],
	['POST', /\\/session\\/stand-in\\/execute\\/sync$/, { value: readFileSync(${JSON.stringify(acceptedPicture)}).toString('base64') }],
	['DELETE', /\\/session\\/stand-in$/, { value: null }],
	['GET', /\\/sessions\\/stand-in\\.json$/, { hashed_id: 'stand-in', device_logs_url: 'https://stand-in.invalid/log' }],
	['GET', /stand-in\\.invalid\\/log$/, ${JSON.stringify(whole)}],
	['PUT', /\\/sessions\\/stand-in\\.json$/, {}],
];
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
	const found = answers.find((each) => each[0] === method && each[1].test(String(url)));
	if (!found) throw new Error('the stand-in cloud does not know ' + method + ' ' + url);
	if (method === 'PUT') console.log('session marked ' + JSON.parse(body).status);
	return new Response(typeof found[2] === 'string' ? found[2] : JSON.stringify(found[2]));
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
				...['--app', 'bs://stand-in', '--wait', '30'],
				...['--limits', join(RESULTS, 'limits-galaxy-s24.json')],
				...['--emulator', acceptedPicture, '--pixel9', acceptedPicture],
				...['--out', join(folder, `${name}.png`), '--run', record],
				...['--log', join(folder, `${name}-log.txt`)],
			],
			{ BROWSERSTACK_USERNAME: 'stand-in-user', BROWSERSTACK_ACCESS_KEY: 'stand-in-key' },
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
