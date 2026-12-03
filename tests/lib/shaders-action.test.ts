import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ACTION = join(import.meta.dirname, '../../.github/actions/shaders/action.yml');

/// The script of the action's step with the given name.
function stepScript(name: string): string {
	const parsed = Bun.YAML.parse(readFileSync(ACTION, 'utf8')) as {
		runs: { steps: { name?: string; run?: string }[] };
	};
	const step = parsed.runs.steps.find((one) => one.name === name);
	if (!step?.run) throw new Error(`the shader cache action has no step named "${name}"`);
	return step.run;
}

/// Runs that step over the given build log, as the workflow's shell runs it, and returns the
/// exit status together with the summary it wrote.
function record(log: string, programKept = 'true'): { status: number | null; summary: string } {
	const dir = mkdtempSync(join(tmpdir(), 'shader-record-'));
	try {
		writeFileSync(join(dir, 'shader-build.log'), log);
		const summary = join(dir, 'summary.md');
		writeFileSync(summary, '');
		const run = spawnSync(
			'bash',
			['-e', '-o', 'pipefail', '-c', stepScript('Record the shader build')],
			{
				env: {
					...process.env,
					RUNNER_TEMP: dir,
					GITHUB_STEP_SUMMARY: summary,
					STARTED: String(Math.floor(Date.now() / 1000) - 60),
					OUTCOME: 'success',
					RESTORED: 'shaders-Linux-inputs',
					PROGRAM_KEPT: programKept,
					ENTRIES: join(dir, 'entries', 'stamp'),
					MODULES: join(dir, 'modules', 'inputs'),
				},
			},
		);
		return { status: run.status, summary: readFileSync(summary, 'utf8') };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe('the shader cache action', () => {
	// The step records a build that already decided the job's outcome, so it reports what the log
	// holds and never fails the job. A log that lacks the compiled-and-reused line is a build that
	// the shared cache answered in full, which compiles nothing and prints no such line.
	it('records a build the shared cache answered without failing the job', () => {
		const { status, summary } = record(
			'the shader modules came from the shared cache (/home/runner/.cache/null3d/shader-modules)\n',
		);
		expect(status).toBe(0);
		expect(summary).toContain('the shared cache held the whole module set');
	});

	it('records the counts of a build that compiled', () => {
		const { status, summary } = record('The shader build compiled 12 entries and reused 3.\n');
		expect(status).toBe(0);
		expect(summary).toContain('compiled 12 entries and reused 3');
	});

	it('records whether the cache kept the compiler program', () => {
		expect(record('The shader build compiled 1 entries and reused 0.\n').summary).toContain(
			'Compiler program: the cache kept it',
		);
		expect(
			record('The shader build compiled 1 entries and reused 0.\n', 'false').summary,
		).toContain('Compiler program: built again');
	});

	// The folder that the source stamp names keeps the compiler's program, which a build looks for
	// before it compiles one, even when the build's entries live in an earlier stamp's folder.
	it('keeps the compiler program of the source stamp beside the entries that the build used', () => {
		const dir = mkdtempSync(join(tmpdir(), 'shader-keep-'));
		try {
			const entries = join(dir, 'entries');
			const modules = join(dir, 'modules');
			const files = {
				'entries/old/a.json': '{}',
				'entries/old/compiler': 'fingerprint',
				'entries/stamp/program/shader-build': 'program',
				'entries/stamp/compiler': 'fingerprint',
				'entries/stamp/stray.json': '{}',
				'entries/other/b.json': '{}',
				'modules/set/shaders.ts': '',
				'modules/stale/shaders.ts': '',
			};
			for (const [path, text] of Object.entries(files)) {
				mkdirSync(join(dir, path, '..'), { recursive: true });
				writeFileSync(join(dir, path), text);
			}
			const run = spawnSync(
				'bash',
				[
					'-e',
					'-o',
					'pipefail',
					'-c',
					stepScript("Keep only this build's module set and entry folder"),
				],
				{
					env: {
						...process.env,
						MODULES: modules,
						ENTRIES: entries,
						SET: join(modules, 'set'),
						STAMP: 'stamp',
						FOLDER: join(entries, 'old'),
					},
				},
			);
			expect(run.status).toBe(0);
			expect(existsSync(join(entries, 'old/a.json'))).toBe(true);
			expect(existsSync(join(entries, 'stamp/program/shader-build'))).toBe(true);
			expect(existsSync(join(entries, 'stamp/compiler'))).toBe(true);
			expect(existsSync(join(entries, 'stamp/stray.json'))).toBe(false);
			expect(existsSync(join(entries, 'other'))).toBe(false);
			expect(existsSync(join(modules, 'set/shaders.ts'))).toBe(true);
			expect(existsSync(join(modules, 'stale'))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('reports a log with no summary line without failing the job', () => {
		const { status, summary } = record('building the shader compiler and the asset tool\n');
		expect(status).toBe(0);
		expect(summary).toContain('no summary line');
	});
});
