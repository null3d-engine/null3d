// A child step of the fresh-project test receives the checkout's built shader modules, so that its
// build compiles none, unless the caller names a folder or asks for the slow path that compiles the
// engine's shaders from source.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENGINE_SHADERS_ENV } from '../../packages/vite-plugin/src/engine-shaders.ts';
import { DEFAULT_PACK_DIR } from '../../tools/lib/pack.ts';
import {
	engineShaderEnvironment,
	PACKED,
	PARTS,
	packedIn,
	planOf,
	SHADERS_FROM_SOURCE_ENV,
	sitePageState,
} from '../fresh-project.ts';

const MADE: string[] = [];

afterEach(() => {
	for (const folder of MADE.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A temporary folder that holds built modules unless `built` is false. */
function shaderFolder(built = true): string {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-fresh-project-shaders-'));
	MADE.push(folder);
	if (built) writeFileSync(join(folder, 'shaders.ts'), '');
	return folder;
}

describe('the runs of the fresh-project test', () => {
	it('are the whole test, a pack alone, or one part on its packages', () => {
		expect(planOf([])).toEqual({ pack: false });
		expect(planOf(['--keep'])).toEqual({ pack: false });
		expect(planOf(['--pack'])).toEqual({ pack: true });
		for (const part of Object.keys(PARTS))
			expect(planOf(['--part', part])).toEqual({ pack: false, part });
	});

	it('refuse a part that does not exist, so that a job cannot pass without a check', () => {
		for (const args of [['--part'], ['--part', 'lost'], ['--part', 'toString']])
			expect(() => planOf(args)).toThrow('--part takes project, lists, site');
	});

	it('pack into a folder of their own, not the one that the release guide publishes from', () => {
		expect(PACKED.endsWith(DEFAULT_PACK_DIR)).toBe(false);
	});

	it('read the packed packages from the folder that they lie in, wherever they were packed', () => {
		const folder = shaderFolder(false);
		expect(() => packedIn(folder)).toThrow('Run bun run test:packages --pack first');
		const pkg = { folder: 'engine', name: '@null3d/engine', version: '1.2.3' };
		writeFileSync(
			join(folder, 'packed.json'),
			JSON.stringify([{ ...pkg, tarball: '/another/machine/null3d-engine-1.2.3.tgz' }]),
		);
		expect(packedIn(folder)).toEqual([
			{ ...pkg, tarball: join(folder, 'null3d-engine-1.2.3.tgz') },
		]);
	});
});

describe('sitePageState', () => {
	/** A page whose start ends with `state`, or never ends. It records the limits it is given. */
	function pageThat(state?: string) {
		const limits: unknown[] = [];
		const page = {
			goto: async (_url: string, options?: { timeout?: number }) => {
				limits.push(options?.timeout);
				return null;
			},
			waitForFunction: (_check: unknown, _arg: unknown, options?: { timeout?: number }) => {
				limits.push(options?.timeout);
				return state === undefined
					? new Promise(() => {})
					: Promise.resolve({ jsonValue: async () => state });
			},
		} as unknown as Parameters<typeof sitePageState>[0];
		return { page, limits };
	}

	it('tells how the page started', async () => {
		const { page } = pageThat('running');
		expect(await sitePageState(page, 'http://site/', 'demo=a', [])).toBe('running');
	});

	it('names the page that is late, and no shorter limit of Playwright ends the wait', async () => {
		const { page, limits } = pageThat();
		const late = sitePageState(page, 'http://site/', 'compare=factory', ['a lost device'], 20);
		await expect(late).rejects.toThrow(
			/page \?compare=factory neither started nor failed within 0\.02 s; .*a lost device/,
		);
		expect(limits).toEqual([0, 0]);
	});
});

describe('engineShaderEnvironment', () => {
	it('leaves a folder that the caller names to the caller', () => {
		const caller = '/a/callers/shader/modules';
		expect(engineShaderEnvironment({ [ENGINE_SHADERS_ENV]: caller }, shaderFolder())).toEqual({});
	});

	it('passes the checkout’s built modules when the folder holds their main module', () => {
		const folder = shaderFolder();
		expect(engineShaderEnvironment({}, folder)).toEqual({ [ENGINE_SHADERS_ENV]: folder });
	});

	it('passes nothing when the checkout holds no built modules', () => {
		expect(engineShaderEnvironment({}, shaderFolder(false))).toEqual({});
	});

	it('passes nothing when the opt-out asks for the modules to be built from source', () => {
		expect(engineShaderEnvironment({ [SHADERS_FROM_SOURCE_ENV]: '1' }, shaderFolder())).toEqual({});
	});
});
