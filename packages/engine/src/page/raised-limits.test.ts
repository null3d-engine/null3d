import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { bundleOne, holds } from '../../../../tests/lib/release-build.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { EngineError } from '../errors/engine-error';
import { forgetRaisedLimits, raisedLimits } from './raised-limits';

const CALL = 'raiseLimits of createEngine()';

describe('raisedLimits', () => {
	beforeEach(forgetRaisedLimits);

	test('warns once for the page, and names each raised limit with its value', () => {
		const told: string[] = [];
		const warn = (message: string) => told.push(message);
		const wanted = { textureMemoryMiB: 1536, maxPixels: Number.POSITIVE_INFINITY };
		expect(raisedLimits(CALL, wanted, {}, warn)).toEqual(wanted);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain('textureMemoryMiB to 1,536, maxPixels to \u221e');
		expect(told[0]).toContain(CALL);
		expect(told[0]).not.toContain('geometryMemoryMiB');
		expect(told[0]).not.toContain('This device');
		// A second engine of the page, or a call during play, warns no more.
		raisedLimits('engine.raiseLimits()', { shadowMemoryMiB: 200 }, {}, warn);
		expect(told).toHaveLength(1);
	});

	test('says nothing of a page that raises no limit', () => {
		const told: string[] = [];
		const warn = (message: string) => told.push(message);
		expect(raisedLimits(CALL, undefined, {}, warn)).toBeUndefined();
		raisedLimits(CALL, {}, {}, warn);
		raisedLimits(CALL, { maxPixels: undefined }, {}, warn);
		expect(told).toEqual([]);
		raisedLimits(CALL, { maxPixels: 30_000_000 }, {}, warn);
		expect(told).toHaveLength(1);
	});

	test('says what a phone or a tablet still takes of textures', () => {
		const told: string[] = [];
		const warn = (message: string) => told.push(message);
		const phone = { textureCapMiB: 1008 };
		raisedLimits(CALL, { textureMemoryMiB: 1536 }, phone, warn);
		expect(told[0]).toContain('This device still takes at most 1008 MiB of textures.');
		forgetRaisedLimits();
		raisedLimits(CALL, { textureMemoryMiB: 1000, geometryMemoryMiB: 4000 }, phone, warn);
		expect(told[1]).not.toContain('This device');
	});

	test('keeps its own copy of what the page gave', () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const wanted = { geometryMemoryMiB: 900 };
			const raised = raisedLimits(CALL, wanted, {});
			wanted.geometryMemoryMiB = 5000;
			expect(raised).toEqual({ geometryMemoryMiB: 900 });
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	test('refuses another name, another value and what is no object', () => {
		const refused = (limits: unknown) => {
			try {
				raisedLimits(CALL, limits, {}, () => {});
			} catch (error) {
				expect(error).toBeInstanceOf(EngineError);
				expect((error as EngineError).code).toBe('E1213');
				return (error as Error).message;
			}
			throw new Error(`no error for ${JSON.stringify(limits)}`);
		};
		expect(refused({ maxPixelRatio: 3 })).toContain('"maxPixelRatio", which is not a limit');
		expect(refused({ textures: 1 })).toContain('textureMemoryMiB, geometryMemoryMiB');
		expect(refused({ textureMemoryMiB: '1536' })).toContain('textureMemoryMiB "1536"');
		expect(refused({ textureMemoryMiB: 1536.5 })).toContain('a whole number from 64 up');
		expect(refused({ maxPixels: Number.NaN })).toContain('maxPixels NaN');
		expect(refused(true)).toContain('which is not an object');
		expect(refused(null)).toContain('which is not an object');
	});

	test('a production build gives no warning, and refuses what a development build refuses', async () => {
		const built = async (dev: boolean): Promise<typeof import('./raised-limits')> => {
			const { outputs } = await Bun.build({
				entrypoints: [new URL('./raised-limits.ts', import.meta.url).pathname],
				define: { __NULL3D_DEV__: String(dev) },
			});
			const url = URL.createObjectURL(outputs[0] as Blob);
			try {
				return await import(url);
			} finally {
				URL.revokeObjectURL(url);
			}
		};
		const told: string[] = [];
		for (const dev of [true, false]) {
			const module = await built(dev);
			const wanted = { maxPixels: 30_000_000 };
			expect(module.raisedLimits(CALL, wanted, {}, (text) => told.push(text))).toEqual(wanted);
			expect(told).toHaveLength(1);
			expect(() => module.raisedLimits(CALL, { textures: 1 }, {})).toThrow();
		}
	});

	test(
		'a production build leaves the text of the warning out of the download',
		async () => {
			const warning = 'raises fixed limits of the quality presets';
			expect(holds(await bundleOne('page/raised-limits.ts', 'development'), warning)).toBe(true);
			const release = await bundleOne('page/raised-limits.ts', 'production');
			expect(holds(release, warning)).toBe(false);
			expect(holds(release, 'which is not a limit')).toBe(true);
		},
		scaledBudget(120_000),
	);
});
