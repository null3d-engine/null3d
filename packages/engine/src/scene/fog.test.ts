import { beforeEach, describe, expect, test } from 'bun:test';
import { type EngineError, setErrorFixes } from '../errors/engine-error';
import type { ErrorCode } from '../errors/fixes';
import { ERROR_FIXES } from '../errors/fixes';
import {
	FOG_CURVE_EXP2,
	FOG_CURVE_EXPONENTIAL,
	FOG_CURVE_LINEAR,
	FOG_CURVE_NONE,
	FOG_VOLUME_VALUE_COUNT,
} from '../generated/core';
import { fromHex } from '../math/color';
import type { CoreGlue } from '../shared/core';
import { BRIGHTEST } from './color';
import { withCallValues } from './fake-call-values';
import { type FogOptions, setSceneFog } from './fog';
import { CoreMemory } from './memory';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/**
 * A core that records each fog it gets: the curve, the linear color, the density, near, far, the
 * height, the height falloff, the sun glow and its exponent. It records each volumetric fog apart:
 * whether it is on, its intensity, anisotropy and distance, and the fog's density.
 */
function fakeCore() {
	const calls: number[][] = [];
	const volumes: (number | boolean)[][] = [];
	const local: number[][] = [];
	const blockAddress = 1024;
	const memory = new WebAssembly.Memory({ initial: 1 });
	const glue = withCallValues(
		{
			setFog: (...values: number[]) => calls.push(values),
			setFogVolume: (...values: (number | boolean)[]) => volumes.push(values),
			fogVolumeValues: () => blockAddress,
			setFogVolumes: (count: number) => {
				const block = new Float32Array(memory.buffer, blockAddress, FOG_VOLUME_VALUE_COUNT);
				local.push([count, ...block.slice(1, 1 + count * 16)]);
			},
		},
		memory,
	);
	return {
		calls,
		volumes,
		local,
		core: new CoreMemory(glue as unknown as CoreGlue, memory),
	};
}

/** The error that `call` throws. */
function thrown(call: () => void): EngineError {
	try {
		call();
	} catch (error) {
		return error as EngineError;
	}
	throw new Error('the call did not throw');
}

const GREY = [...fromHex([0, 0, 0], 0x808890)];

describe('setFog', () => {
	test('gives the core each curve with its linear color and values', () => {
		const { calls, core } = fakeCore();
		setSceneFog(core, { color: 0x808890, density: 0.02, height: 4, heightFalloff: 0.5 });
		setSceneFog(core, { curve: 'linear', color: 0x808890, near: 10, far: 80, sunGlow: 0.3 });
		setSceneFog(core, { curve: 'exp2', color: '#808890', density: 0.03, sunGlowExponent: 32 });
		setSceneFog(core, null);
		expect(calls.slice(0, 3)).toEqual([
			[FOG_CURVE_EXPONENTIAL, ...GREY, 0.02, 1, 1000, 4, 0.5, 0, 8, 0, 0],
			[FOG_CURVE_LINEAR, ...GREY, 0.01, 10, 80, 0, 0, 0.3, 8, 0, 0],
			[FOG_CURVE_EXP2, ...GREY, 0.03, 1, 1000, 0, 0, 0, 32, 0, 0],
		]);
		// No fog reads no numbers.
		expect(calls[3]?.[0]).toBe(FOG_CURVE_NONE);
	});

	test('takes exponential fog of the same thickness at every height, with no glow, by default', () => {
		const { calls, core } = fakeCore();
		setSceneFog(core, { color: 0x808890 });
		expect(calls).toEqual([[FOG_CURVE_EXPONENTIAL, ...GREY, 0.01, 1, 1000, 0, 0, 0, 8, 0, 0]]);
	});

	test("takes the sky's color when the sketch leaves the color out", () => {
		const { calls, core } = fakeCore();
		setSceneFog(core, { color: 0x808890 });
		setSceneFog(core, { density: 0.02 });
		setSceneFog(core, { color: undefined, density: 0.02 });
		// The color's place holds no color of an earlier call, and the last number marks the sky's.
		const sky = [FOG_CURVE_EXPONENTIAL, 0, 0, 0, 0.02, 1, 1000, 0, 0, 0, 8, 0, 1];
		expect(calls).toEqual([
			[FOG_CURVE_EXPONENTIAL, ...GREY, 0.01, 1, 1000, 0, 0, 0, 8, 0, 0],
			sky,
			sky,
		]);
	});

	test("gives the core the background's share of the fog", () => {
		const { calls, core } = fakeCore();
		setSceneFog(core, { color: 0x808890, background: 0.4 });
		expect(calls[0]?.at(-2)).toBe(0.4);
	});

	test('throws for values that give no fog, and changes nothing', () => {
		const { calls, core } = fakeCore();
		const cases: [FogOptions, ErrorCode, string][] = [
			[
				{ curve: 'linear', color: 0, near: 50, far: 50 },
				'E1108',
				'setFog() got the near distance 50 and the far distance 50.',
			],
			[{ curve: 'linear', color: 0, far: Number.NaN }, 'E1203', 'setFog() got NaN for far'],
			[{ color: 0, density: -0.1 }, 'E1108', 'setFog() got the density -0.1'],
			[{ curve: 'exp2', color: 0, density: Infinity }, 'E1203', 'setFog() got Infinity'],
			[{ color: 0, heightFalloff: -1 }, 'E1108', 'setFog() got the height falloff -1'],
			[{ color: 0, height: Number.NaN }, 'E1203', 'setFog() got NaN for height'],
			[{ color: 0, sunGlow: -0.5 }, 'E1108', 'setFog() got the sun glow -0.5'],
			[{ color: 0, sunGlowExponent: 0 }, 'E1108', 'setFog() got the sun glow exponent 0'],
			[
				{ color: 0, background: 2 },
				'E1108',
				'setFog() got the background share 2; it takes a number from 0 to 1.',
			],
			[
				{ curve: 'fog', color: 0 } as unknown as FogOptions,
				'E1108',
				'setFog() got the curve "fog".',
			],
			[
				{ type: 'linear', color: 0 } as unknown as FogOptions,
				'E1108',
				'setFog() got a type option.',
			],
			[{ color: 'grey' }, 'E1204', 'setFog() got the color "grey"'],
			[
				{ color: 0, volumetric: { intensity: -1 } },
				'E1108',
				'setFog() got the volumetric intensity -1',
			],
			[
				{ color: 0, volumetric: { anisotropy: 1 } },
				'E1108',
				'setFog() got the volumetric anisotropy 1; it takes a number from -0.95 to 0.95.',
			],
			[
				{ color: 0, volumetric: { distance: 0 } },
				'E1108',
				'setFog() got the volumetric distance 0',
			],
			[
				{ color: 0, volumetric: { distance: Number.NaN } },
				'E1203',
				'setFog() got NaN for volumetric.distance',
			],
			[
				{ color: 0, volumetric: { density: 0.1 } } as unknown as FogOptions,
				'E1108',
				'setFog() got a density in volumetric.',
			],
		];
		for (const [fog, code, message] of cases) {
			const error = thrown(() => setSceneFog(core, fog));
			expect(error.code).toBe(code);
			expect(error.message).toStartWith(`${code}: ${message}`);
		}
		expect(calls).toHaveLength(0);
	});

	test('turns the volumetric fog on with the fog density and its defaults or options', () => {
		const { volumes, core } = fakeCore();
		expect(setSceneFog(core, { color: 0, density: 0.03, volumetric: true })).toBe(true);
		expect(
			setSceneFog(core, {
				curve: 'linear',
				color: 0,
				volumetric: { intensity: 2, anisotropy: -0.2, distance: 40 },
			}),
		).toBe(true);
		expect(setSceneFog(core, { color: 0, volumetric: false })).toBe(false);
		expect(setSceneFog(core, null)).toBe(false);
		expect(volumes).toEqual([
			[true, 1, 0.6, 100, 0.03],
			[true, 2, -0.2, 40, 0.01],
			[false, 1, 0.6, 100, 0.01],
			[false, 0, 0, 0, 0],
		]);
	});

	test('takes a color of light up to the largest half float, and refuses one outside it', () => {
		const { calls, core } = fakeCore();
		setSceneFog(core, { color: [0.5, 1, 1.6] });
		setSceneFog(core, { color: [0, 0, BRIGHTEST] });
		expect(calls.map((call) => call.slice(1, 4))).toEqual([
			[0.5, 1, 1.6],
			[0, 0, BRIGHTEST],
		]);
		for (const bad of [BRIGHTEST + 1, -0.1, Number.NaN])
			expect(thrown(() => setSceneFog(core, { color: [bad, 0, 0] })).message).toContain(
				`E1204: setFog() got the color ${JSON.stringify([bad, 0, 0])}. Its linear components run from 0 to ${BRIGHTEST}.`,
			);
		expect(calls).toHaveLength(2);
	});

	test('packs local fog volumes into the core block with defaults, in order', () => {
		const { local, core } = fakeCore();
		const grey = fromHex([0, 0, 0], 0x808080);
		setSceneFog(core, {
			color: 0,
			volumetric: true,
			volumes: [
				{
					center: [1, 2, 3],
					size: [10, 20, 30],
					density: 0.05,
					color: 0x808080,
					softness: 2,
					noise: 0.5,
					noiseScale: 0.2,
					drift: [1, 2, 3],
				},
				{ size: [4, 4, 4], density: 0.1 },
			],
		});
		// A call without volumes clears the volumes that an earlier call set.
		setSceneFog(core, { color: 0 });
		setSceneFog(core, null);
		expect(core.fogVolumeValues(), 'every call writes one block').toBe(core.fogVolumeValues());
		expect(local[0]?.slice(0, 2)).toEqual([2, 1]);
		const near = (actual: number[] | undefined, expected: readonly number[]) => {
			expect(actual).toHaveLength(expected.length);
			for (const [k, value] of expected.entries())
				expect(actual?.[k] as number).toBeCloseTo(value, 6);
		};
		const first = local[0]!.slice(1, 17);
		near(first.slice(0, 4), [1, 2, 3, 0.05]);
		near(first.slice(4, 8), [5, 10, 15, 2]);
		near(first.slice(8, 11), grey);
		near(first.slice(11, 16), [0.5, 0.2, 1, 2, 3]);
		const second = local[0]!.slice(17, 33);
		near(second.slice(0, 8), [0, 0, 0, 0.1, 2, 2, 2, 1]);
		near(second.slice(8, 11), [1, 1, 1]);
		near(second.slice(11, 16), [0, 0.05, 0, 0, 0]);
		expect(local.slice(1).map((call) => call[0])).toEqual([0, 0]);
	});

	test('refuses local fog volumes out of their range', () => {
		const { calls, local, core } = fakeCore();
		const many = Array.from({ length: 9 }, () => ({ size: [1, 1, 1] as const, density: 0.1 }));
		const list: [FogOptions, ErrorCode, string][] = [
			[{ color: 0, volumes: many }, 'E1108', 'setFog() got 9 fog volumes; it takes at most 8.'],
			[
				{ color: 0, volumes: [{ size: [0, 1, 1], density: 0.1 }] },
				'E1108',
				'setFog() got the size [0,1,1] for volume 0; each side must be above 0.',
			],
			[
				{ color: 0, volumes: [{ size: [2, 2, 2], density: -1 }] },
				'E1108',
				'setFog() got the volume 0 density -1; it takes 0 or more.',
			],
			[
				{ color: 0, volumes: [{ size: [2, 2, 2], density: 0.1, softness: 2 }] },
				'E1108',
				'setFog() got the softness 2 for volume 0; it takes 0 to half the shortest side, 1.',
			],
			[
				{ color: 0, volumes: [{ size: [2, 2, 2], density: 0.1, noise: 1.5 }] },
				'E1108',
				'setFog() got the noise 1.5 for volume 0; it takes 0 to 1.',
			],
			[
				{ color: 0, volumes: [{ size: [2, 2, 2], density: 0.1, noiseScale: 0 }] },
				'E1108',
				'setFog() got the noise scale 0 for volume 0; it takes a number above 0.',
			],
			[
				{
					color: 0,
					volumes: [
						{
							size: [2, 2, 2],
							density: 0.1,
							center: [1, 2] as unknown as [number, number, number],
						},
					],
				},
				'E1108',
				"setFog() got 1,2 for volume 0's center; it takes three finite numbers.",
			],
		];
		for (const [fog, code, message] of list) {
			const error = thrown(() => setSceneFog(core, fog));
			expect(error.code).toBe(code);
			expect(error.message).toStartWith(`${code}: ${message}`);
		}
		expect(calls).toHaveLength(0);
		expect(local).toHaveLength(0);
	});
});
