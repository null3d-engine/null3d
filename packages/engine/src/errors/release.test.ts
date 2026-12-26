// Release builds drop the development checks: the Vite plugin defines the development constant as
// false in production builds, and the bundler removes every check as dead code. This builds the
// scene API and the sketch runner, which runs the frame loop, both ways and compares. It also builds
// the asset loader as a shipped game does and loads a light map with it, for the warnings that every
// build keeps.
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import null3d from '@null3d/vite-plugin';
import { build, type Rollup } from 'vite';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import type { ModelMakers } from '../scene/assets';
import { ResidencyGroups } from '../scene/residency';
import type { Textures } from '../scene/textures';

/** The component names of the vector checks, which only the development checks contain. */
const CHECK_CODE = /["']x["'],\s*["']y["'],\s*["']z["'],\s*["']w["']/;
/** The message of the destroyed-object check. */
const LIVE_CHECK = 'which was destroyed in frame ${';
/**
 * Traces of the check for writes to static objects that skip a setter: its message, and the
 * scene's field that holds it, which the runner reads in each frame.
 */
const UNMARKED_TRACES = ['changed without a setter', 'unmarkedWrites'];

async function bundle(module: string, mode: 'production' | 'development'): Promise<string> {
	const output = (await build({
		configFile: false,
		logLevel: 'silent',
		mode,
		plugins: [null3d()],
		build: {
			write: false,
			minify: true,
			lib: {
				entry: join(import.meta.dirname, '..', `${module}.ts`),
				formats: ['es'],
				fileName: module.replace('/', '-'),
			},
		},
	})) as Rollup.RollupOutput[];
	return output
		.flatMap((o) => o.output)
		.map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
		.join('\n');
}

describe('release builds', () => {
	it(
		'drop the development checks and shrink',
		async () => {
			const [release, development] = await Promise.all([
				bundle('scene/scene', 'production'),
				bundle('scene/scene', 'development'),
			]);
			expect(development).toMatch(CHECK_CODE);
			expect(release).not.toMatch(CHECK_CODE);
			expect(development).toContain(LIVE_CHECK);
			expect(release).not.toContain(LIVE_CHECK);
			expect(release.length).toBeLessThan(development.length);
			console.log(
				`scene API, minified: ${development.length} bytes with checks, ${release.length} without`,
			);
		},
		scaledBudget(60_000),
	);

	it(
		'raise the light-map warnings that every build raises, and the payload ones only on request',
		async () => {
			const folder = mkdtempSync(join(tmpdir(), 'null3d-release-'));
			const realFetch = globalThis.fetch;
			const realWarn = console.warn;
			try {
				await build({
					configFile: false,
					logLevel: 'silent',
					mode: 'production',
					plugins: [null3d()],
					build: {
						outDir: folder,
						emptyOutDir: true,
						minify: true,
						lib: {
							entry: join(import.meta.dirname, '..', 'scene/assets.ts'),
							formats: ['es'],
							fileName: 'assets',
						},
					},
				});
				// A load that measures nothing never imports the checks' file, so it loads without it.
				const checksFile = readdirSync(folder).find((name) => name.startsWith('light-map-checks'));
				if (checksFile === undefined) throw new Error('the build wrote no file of checks');
				renameSync(join(folder, checksFile), join(folder, `${checksFile}.away`));
				const { Assets } = (await import(join(folder, 'assets.js'))) as {
					Assets: typeof import('../scene/assets').Assets;
				};
				// A 3 x 3 map whose metadata marks a proof, with a dark texel in its middle that lit
				// texels enclose, and a zero direction.
				const answers: Record<string, string | Uint8Array> = {
					'https://game.example/map.json': JSON.stringify({
						format: 'null3d.baked-light',
						version: 2,
						kind: 'light-map',
						width: 3,
						height: 3,
						encoding: 'rgb8',
						directionWidth: 1,
						directionHeight: 1,
						radianceFile: 'radiance.bin',
						directionFile: 'direction.bin',
						proofOnly: true,
					}),
					'https://game.example/radiance.bin': new Uint8Array(27).fill(9).fill(0, 12, 15),
					'https://game.example/direction.bin': new Uint8Array(3),
				};
				globalThis.fetch = (async (input: string | URL) => {
					const body = answers[String(input)];
					if (body === undefined) return new Response('', { status: 404 });
					return new Response(body as BodyInit, {
						headers: { 'content-length': String(body.length) },
					});
				}) as typeof fetch;
				const printed: string[] = [];
				console.warn = (message: unknown) => printed.push(String(message));
				const made = { width: 3, height: 3 };
				const textures = {
					residency: new ResidencyGroups(),
					memory: { budgetBytes: 0 },
					memoryFloorBytes: () => 0,
					fromDataLevels: () => made,
					reloadsFrom: () => {},
					fromData: () => made,
				} as unknown as Textures;
				// The engine memory has room for 10 bytes, and the map's two levels take 40.
				const makers = { core: { glue: { heapRoom: () => 10 } } } as unknown as ModelMakers;
				const shipped = await new Assets(textures, 'https://game.example/', makers).loadLightMap(
					'/map.json',
				);
				renameSync(join(folder, `${checksFile}.away`), join(folder, checksFile));
				// A release build drops the payload checks, but not the proof and the memory ones.
				expect(shipped.warnings.map((warning) => warning.code)).toEqual(['W1444', 'W1445']);
				expect(printed[0]).toStartWith(
					'null3D W1444: proof-only light map; do not judge the venue: https://game.example/map.json',
				);
				expect(printed[1]).toStartWith('null3D W1445: light map https://game.example/map.json');
				const reported = await new Assets(textures, 'https://game.example/', makers).loadLightMap(
					'/map.json',
					{ report: true, padding: 0 },
				);
				expect(reported.warnings.map((warning) => warning.code)).toEqual([
					'W1444',
					'W1445',
					'W1440',
					'W1441',
				]);
				expect(reported.report?.file.radiance.zero).toBe(1);
				const refused = new Assets(textures, 'https://game.example/', makers).loadLightMap(
					'/map.json',
					{
						directionCheck: 'error',
					},
				);
				await expect(refused).rejects.toThrow("directionCheck 'error' refused it for W1441");
			} finally {
				globalThis.fetch = realFetch;
				console.warn = realWarn;
				rmSync(folder, { recursive: true, force: true });
			}
		},
		scaledBudget(60_000),
	);

	it(
		'drop the check for writes that skip a setter from the frame loop',
		async () => {
			const [release, development] = await Promise.all([
				bundle('sketch/runner', 'production'),
				bundle('sketch/runner', 'development'),
			]);
			for (const trace of UNMARKED_TRACES) {
				expect(development).toContain(trace);
				expect(release).not.toContain(trace);
			}
			console.log(
				`sketch runner, minified: ${development.length} bytes with checks, ${release.length} without`,
			);
		},
		scaledBudget(60_000),
	);
});
