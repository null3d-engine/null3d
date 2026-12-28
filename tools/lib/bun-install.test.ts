// Runs CI's install script with a stand-in for bun, so that a script that lost its limit or its
// second try fails here and not in a job that a stalled download holds.
import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '../../.github/actions/bun-install/install.sh');
const folders: string[] = [];

afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** Runs the script with a bun whose nth call runs the nth line of bash, the last one for good. */
function install(tries: string[], limit?: number) {
	const folder = mkdtempSync(join(tmpdir(), 'bun-install-'));
	folders.push(folder);
	writeFileSync(
		join(folder, 'bun'),
		[
			'#!/usr/bin/env bash',
			'echo "$@" >> "$FOLDER/calls"',
			'case "$(wc -l < "$FOLDER/calls" | tr -d " ")" in',
			...tries.map((line, at) => `${at + 1 < tries.length ? at + 1 : '*'}) ${line} ;;`),
			'esac',
		].join('\n'),
		{ mode: 0o755 },
	);
	const started = performance.now();
	const { exitCode, stdout } = Bun.spawnSync(['bash', SCRIPT], {
		env: {
			PATH: `${folder}:${process.env.PATH}`,
			FOLDER: folder,
			...(limit !== undefined && { BUN_INSTALL_LIMIT: String(limit) }),
		},
		timeout: 15_000,
	});
	return {
		folder,
		exitCode,
		out: stdout.toString(),
		calls: readFileSync(join(folder, 'calls'), 'utf8').trim().split('\n'),
		ms: performance.now() - started,
	};
}

describe("CI's install script", () => {
	it('installs once from the lock file when the install passes', () => {
		const { exitCode, calls } = install(['exit 0']);
		expect(exitCode).toBe(0);
		expect(calls).toEqual(['install --frozen-lockfile']);
	});

	it('tries once more after a failure, and fails after two', () => {
		const second = install(['exit 3', 'exit 0']);
		expect(second.exitCode).toBe(0);
		expect(second.calls).toHaveLength(2);
		const never = install(['exit 3']);
		expect(never.exitCode).toBe(3);
		expect(never.calls).toHaveLength(2);
	});

	it('stops an install that stalls, with the scripts that it started, and tries once more', async () => {
		// The first install leaves a script that would write a file after the second try has passed.
		const stalled = install(['(sleep 3; touch "$FOLDER/late") & sleep 30', 'exit 0'], 1);
		expect(stalled.exitCode).toBe(0);
		expect(stalled.calls).toHaveLength(2);
		expect(stalled.out).toContain('longer than 1 s');
		expect(stalled.ms).toBeLessThan(10_000);
		await Bun.sleep(Math.max(0, 3500 - stalled.ms));
		expect(existsSync(join(stalled.folder, 'late'))).toBe(false);
	});

	it('gives one try 3 minutes', () => {
		expect(readFileSync(SCRIPT, 'utf8')).toMatch(/^limit="\$\{BUN_INSTALL_LIMIT:-180\}"$/m);
	});
});
