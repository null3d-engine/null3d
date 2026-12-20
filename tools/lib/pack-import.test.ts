import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { scaledBudget } from '../../tests/lib/run-budget.ts';
import { buildPackageLibraries, LIB_DIR } from './packages.ts';

/** The repository root, two levels above this file. */
const ROOT = join(import.meta.dirname, '../..');

/** The packed add-on and its engine load in plain Node, without the Vite plugin or a browser. */
const IMPORT_MS = scaledBudget(120_000);

test(
	'loads the packed geometry package in plain Node',
	async () => {
		const work = mkdtempSync(join(tmpdir(), 'null3d-pack-import-'));
		const project = join(work, 'project');
		const nodeModules = join(project, 'node_modules/@null3d');
		mkdirSync(nodeModules, { recursive: true });
		writeFileSync(join(project, 'package.json'), '{"type":"module"}\n');
		try {
			await buildPackageLibraries(ROOT, ['geometry']);
			// The packed engine leaves the generated shader feature table out, as a project's Vite
			// plugin supplies it. The add-on's version entry therefore loads no page code.
			for (const name of ['engine', 'geometry'] as const) {
				const printed = execFileSync(
					'bun',
					['pm', 'pack', '--ignore-scripts', '--quiet', '--destination', work],
					{ cwd: join(ROOT, 'packages', name), encoding: 'utf8' },
				);
				const tarball = resolve(work, printed.trim().split('\n').at(-1) as string);
				const dest = join(nodeModules, name);
				mkdirSync(dest, { recursive: true });
				execFileSync('tar', ['-xzf', tarball, '-C', dest, '--strip-components=1']);
			}
			expect(existsSync(join(nodeModules, 'engine/lib/generated/shader-features.js'))).toBe(false);
			const result = spawnSync(
				'node',
				[
					'--input-type=module',
					'-e',
					"const g = await import('@null3d/geometry'); const knot = g.torusKnot({ radius: 1, tube: 0.4 }); if (!(knot.positions instanceof Float32Array) || knot.positions.length === 0) throw new Error('no positions'); console.log('loaded', knot.positions.length);",
				],
				{ cwd: project, encoding: 'utf8' },
			);
			expect(result.stderr).toBe('');
			expect(result.status).toBe(0);
			expect(result.stdout).toContain('loaded ');
		} finally {
			rmSync(work, { recursive: true, force: true });
			for (const name of ['engine', 'geometry'])
				rmSync(join(ROOT, 'packages', name, LIB_DIR), { recursive: true, force: true });
		}
	},
	IMPORT_MS,
);
