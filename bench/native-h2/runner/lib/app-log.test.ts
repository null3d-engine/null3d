// What counts as a failure in the Android app's log. The errors come from the engine's own table
// and functions, in the form in which the app logs them, so a new code or another wording that the
// rules miss turns these tests red.

import { describe, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ERRORS } from '../../../../packages/engine/src/errors/codes.ts';
import { EngineError } from '../../../../packages/engine/src/errors/engine-error.ts';
import type { ErrorCode } from '../../../../packages/engine/src/errors/fixes.ts';
import { WARNINGS } from '../../../../packages/engine/src/errors/warnings.ts';
import { errorText } from '../../../../packages/engine/src/host/error-text.ts';
import { failureIn } from './app-log.mjs';

const REPO = resolve(import.meta.dir, '../../../..');
/** A module of the engine that needs a browser's types, which this project lacks. */
const engineModule = (file: string) => import(join(REPO, 'packages/engine/src', file));
const { failureError, gpuFailure } = (await engineModule('page/engine.ts')) as {
	failureError(what: string, message: string): Error;
	gpuFailure(thread: string, kind: string, message: string): Error;
};
const { GpuReports } = (await engineModule('render/loss.ts')) as {
	GpuReports: new () => { hear(kind: string, message: string): void };
};
const KINDS = ['memory', 'rejected', 'pipeline'] as const;
const THREADS = ['the render worker', 'the page'];

/** A line in the form of the cloud's log, and in that of the phone's own log. */
const forms = (tag: string, text: string) => [
	`12-19 11:16:42.534 I/${tag}(14624): ${text}`,
	`12-19 11:16:42.534 I/${tag}  (14624): ${text}`,
	`12-19 11:16:42.534 14624 14650 I ${tag}  : ${text}`,
];
const clean = forms('null3d', '[info] NULL3D_CREEK_FRAME_OK 960x540')[0];
/** Expects every form of a line to fail a log whose other lines are good. */
function refused(text: string, tag = 'null3d') {
	for (const line of forms(tag, text)) {
		expect(failureIn(`${clean}\n${line}`)).toBe(line.slice(0, 300));
		expect(failureIn(`${line}\n${clean}`)).toBe(line.slice(0, 300));
	}
}
const accepted = (text: string, tag = 'null3d') => {
	for (const line of forms(tag, text)) expect(failureIn(`${clean}\n${line}`)).toBeUndefined();
};
/** The line that starts an error in the app's log: the other lines hold its stack. */
const logged = (error: Error) => errorText(error).split('\n')[0] as string;
const detailOf = (code: ErrorCode) => ERRORS[code].example.slice(code.length + 2);

describe('an error of the engine fails a run', () => {
	// No code has an exception. Each one says that a call of our own scenes was wrong, that a file or
	// a thread is missing, or that the GPU failed, and no good run of these scenes has any of them.
	const codes = Object.keys(ERRORS) as ErrorCode[];
	test('with every code of the engine, at each level and from each screen of the app', () => {
		expect(codes.length).toBeGreaterThan(80);
		for (const code of codes) {
			const error = new EngineError(code, detailOf(code));
			refused(`[error] ${logged(error)}`);
			refused(`[warn] ${logged(error)}`);
			refused(`[error] NULL3D_CREEK_CONSOLE ${code}: ${error.message}`);
			refused(`[info] NULL3D_CREEK_STEADY {"error":"${code}"}`);
			refused(logged(error), 'Null3DCreek');
		}
	});
	test('with every kind of GPU error, as the engine words it', () => {
		for (const thread of THREADS)
			for (const kind of KINDS) {
				const line = logged(gpuFailure(thread, kind, 'too large'));
				expect(line).toContain(`${thread}'s GPU`);
				refused(`[error] ${line}`);
				refused(`[info] ${line}`);
			}
		refused(`[error] ${logged(failureError('the drawing on the page', 'out of memory'))}`);
	});
	test('with a GPU error that has no code, and with one whose stack alone is in the log', () => {
		const log = spyOn(console, 'error').mockImplementation(() => {});
		try {
			for (const kind of KINDS) new GpuReports().hear(kind, 'too large');
			expect(log.mock.calls).toHaveLength(KINDS.length);
			for (const [text] of log.mock.calls) refused(`[error] ${text}`);
		} finally {
			log.mockRestore();
		}
		refused('[error] gpuFailure@sketch.js:69448:43');
	});
});

describe('a warning', () => {
	test('fails a run when the picture lacks something or the GPU was lost', () => {
		const engine = ['page/engine.ts', 'render/recovery.ts']
			.map((file) => readFileSync(join(REPO, 'packages/engine/src', file), 'utf8'))
			.join('\n');
		for (const text of [
			'took the GPU away',
			'asks for the permutation word',
			'needs a shader file that did not load',
			'did not load its script',
		]) {
			expect(engine).toContain(text);
			refused(`[warn] null3D: something ${text} here`);
		}
	});
	test('passes when it names only light maps, shadows or a slow load', () => {
		// The engine draws on after these, and the comparison of the pictures judges what they change.
		for (const code of Object.keys(WARNINGS)) accepted(`[warn] null3D ${code}: a light map`);
		accepted('[warn] The texture load reported nothing for 5 seconds.');
	});
});

describe('a mark of the app', () => {
	test('fails a run when it names a failure', () => {
		for (const mark of [
			'NULL3D_CREEK_FAIL',
			'NULL3D_CREEK_BOOT_FAIL',
			'NULL3D_CREEK_STEADY_FAIL',
			'NULL3D_CREEK_INTERACTION_FAIL',
			'NULL3D_CREEK_CONTROL_FAIL',
			'NULL3D_CREEK_SKETCH_ERROR',
			'NULL3D_CI_FAIL',
			'NULL3D_CI_BOOT_FAIL',
			'NULL3D_CI_CONTROL_FAIL',
			'NULL3D_CI_SKETCH_ERROR',
			'NULL3D_CI_WARN_FAIL',
			'NULL3D_CI_WORKER_RETRY',
			'NULL3D_SOUND_FAIL',
		])
			refused(`[warn] ${mark} the reason`);
	});
});

describe('the native part of the app', () => {
	const native = ['native/host', 'platforms/android/lib/src/main/cpp']
		.flatMap((folder) =>
			readdirSync(join(REPO, folder), { recursive: true, encoding: 'utf8' })
				.filter((file) => file.endsWith('.cpp'))
				.map((file) => readFileSync(join(REPO, folder, file), 'utf8')),
		)
		.join('\n');
	test('fails a run with each fault that it writes', () => {
		// The call that gives the line its level must hold the text, or take it from the line before.
		for (const text of [
			'the window surface was not destroyed',
			'a graphics call still used the window when the window changed',
			'ANativeWindow_fromSurface returned null',
			'null3D host could not start its job workers',
			'null3D host job worker call failed',
			'null3D sound: the audio output did not start again',
			'worker message:',
			'broadcast channel message:',
		]) {
			expect(native).toMatch(new RegExp(`(?:LogFault|ReportFault)\\(\\s*"${text}`));
			refused(`[error] ${text}`);
		}
		for (const [text, call] of [
			[
				'the platform surface could not present the canvas texture',
				/PresentSurface\(&error\)[^;]*LogFault\(error\)/,
			],
			[
				'the canvas present could not wait for submitted work',
				/could not wait for submitted work[^}]*LogFault\(text\)/,
			],
			['configureSurface:', /"configureSurface: "[^}]*LogFault\(text\)/],
		] as const) {
			expect(native).toContain(text);
			expect(native).toMatch(call);
			refused(`[error] ${text}`);
		}
	});
	test('passes while the window is away, as at a turn or a pause', () => {
		for (const text of [
			'the Android surface cannot be configured while paused',
			'no Android native window is attached',
			'the canvas draws off screen until the window is ready',
		]) {
			expect(native).toContain(text);
			accepted(text);
		}
	});
});

describe('a good run', () => {
	test('passes beside the errors of other apps and beside texts that look like a code', () => {
		accepted('[error] E1305: the GPU of another app', 'OtherApp');
		accepted('[info] a phone named SM-E146B, with the build AE1305F and 0xE1305');
	});
	test('passes with the wrong GPU call that the app makes on purpose and catches itself', () => {
		const results = join(REPO, 'bench/native-h2/creek-frame/results');
		const controls = readdirSync(results).filter((file) => /invalid-call-log\.txt$/.test(file));
		expect(controls.length).toBeGreaterThan(5);
		for (const file of controls) {
			const log = readFileSync(join(results, file), 'utf8');
			expect(log).toMatch(/NULL3D_(CI|CREEK)_CONTROL_OK/);
			expect([file, failureIn(log)]).toEqual([file, undefined]);
		}
	});
	test('passes with every log that the repository keeps of an accepted run', () => {
		const logs = ['creek-frame', 'sound', 'android'].flatMap((part) => {
			const folder = join(REPO, 'bench/native-h2', part, 'results');
			return readdirSync(folder)
				.filter((file) => /log.*\.txt$/.test(file))
				.map((file) => join(folder, file));
		});
		expect(logs.length).toBeGreaterThan(50);
		for (const file of logs)
			expect([file, failureIn(readFileSync(file, 'utf8'))]).toEqual([file, undefined]);
	});
});
