// The soft edges of the sun's shadow, joined into the built shaders: they fit the smallest module of
// each kind that reads the sun, which ships none of them, and a shader that they do not fit is refused
// with a reason. The shader build checks every module that it writes (`tools/lib/sun-join-check.ts`).

import { describe, expect, spyOn, test } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { builtModules, checkSunJoin, joinersOf } from '../../../../tools/lib/sun-join-check';
import {
	PERMUTATION_CASTER,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
} from '../generated/gpu';
import type { ShaderVariants, WgslShader } from '../generated/shaders';
import { SHADERS as WGSL_JOIN } from '../generated/shaders-sun-join-wgsl';
import { SUN_JOIN_PRELOAD } from '../shared/images';
import { readsSun, SunJoin, type SunJoinLoader } from './sun-join';
import { sunJoiner } from './sun-joiner';

const FOLDER = join(import.meta.dirname, '../generated');
const joiners = await joinersOf(FOLDER);

/** The smallest built module of a kind that reads the sun's shadow, found from the files' text. */
function sampleOf(kind: 'wgsl' | 'glsl'): string {
	const sizeOf = (name: string) => statSync(join(FOLDER, name)).size;
	const sample = builtModules(FOLDER)
		.filter((name) => name.includes(kind))
		.sort((a, b) => sizeOf(a) - sizeOf(b))
		.find((name) => readFileSync(join(FOLDER, name), 'utf8').includes(' sun_shadow_unmixed('));
	if (!sample) throw new Error(`no built ${kind} module receives shadows`);
	return sample;
}
const SAMPLES = [sampleOf('wgsl'), sampleOf('glsl')] as const;

/** A built WGSL that reads the sun's shadow. */
async function litShader(): Promise<WgslShader> {
	const { SHADERS } = (await import(join(FOLDER, SAMPLES[0]))) as {
		SHADERS: Record<string, ShaderVariants>;
	};
	const lit = Object.values(SHADERS)
		.flatMap((builds) => Object.values(builds))
		.find((build) => build.wgsl?.source.includes('fn sun_shadow_unmixed('));
	return lit?.wgsl as WgslShader;
}
const LIT = await litShader();

describe('the soft edges in the built shaders', () => {
	test('fit a module of each kind that reads the sun, and ship in neither', async () => {
		for (const name of SAMPLES)
			expect(await checkSunJoin(FOLDER, name, joiners)).toBeGreaterThan(0);
	});

	test('replace the lookup once and keep the rest of the shader', () => {
		const joined = joiners.wgsl.join(LIT.source);
		const before = LIT.source.slice(0, LIT.source.indexOf('fn sun_shadow_unmixed('));
		expect(joined.startsWith(before)).toBe(true);
		expect(joined.split('fn sun_shadow_unmixed(').length).toBe(2);
		expect(joined).toContain('fn sun_soft_fixed(');
		expect(joined.endsWith(LIT.source.slice(LIT.source.indexOf('fn sun_shadow(')))).toBe(true);
	});

	test('refuse a shader without the lookup, with another one, or with a name of theirs', () => {
		const refusal = (source: string) => () => joiners.wgsl.join(source);
		expect(refusal(LIT.source.replaceAll('sun_shadow_unmixed', 'sun_shadow_alone'))).toThrow(
			'it has no function sun_shadow_unmixed',
		);
		expect(refusal(LIT.source.replaceAll('sun_holds', 'sun_keeps'))).toThrow(
			'it has no function sun_holds',
		);
		const body = LIT.source.indexOf('{', LIT.source.indexOf('fn sun_holds(')) + 1;
		const changed = `${LIT.source.slice(0, body)}\n    let more = 1f;${LIT.source.slice(body)}`;
		expect(refusal(changed)).toThrow('its function sun_holds is another one');
		expect(refusal(`${LIT.source}\nfn sun_soft_disc() {\n}\n`)).toThrow(
			'it already declares sun_soft_disc',
		);
	});
});

describe('a backend asks for the soft edges', () => {
	const load: SunJoinLoader = () =>
		Promise.resolve([{ sunJoiner } as typeof import('./sun-joiner'), { SHADERS: WGSL_JOIN }]);

	test('for the builds that shade a surface which receives shadows', () => {
		expect(readsSun(0)).toBe(false);
		expect(readsSun(PERMUTATION_RECEIVE_SHADOWS)).toBe(true);
		expect(readsSun(PERMUTATION_RECEIVE_SHADOWS | PERMUTATION_PREPASS)).toBe(false);
		expect(readsSun(PERMUTATION_RECEIVE_SHADOWS | PERMUTATION_CASTER)).toBe(false);
	});

	test('only once a light wants them, and then joins each shader once', async () => {
		const preloads = new Set<string>();
		let loads = 0;
		const soft = new SunJoin('wgsl', preloads, () => {
			loads++;
			return load();
		});
		expect(soft.waits()).toBe(false);
		expect(soft.arrived()).toBe(false);
		expect(soft.wgsl(LIT)).toBe(LIT);
		expect(loads).toBe(0);

		preloads.add(SUN_JOIN_PRELOAD);
		expect(soft.waits()).toBe(true);
		expect(soft.waits()).toBe(true);
		await Bun.sleep(1);
		expect(loads).toBe(1);
		expect(soft.waits()).toBe(false);
		expect(soft.arrived()).toBe(true);
		expect(soft.arrived()).toBe(false);
		const joined = soft.wgsl(LIT);
		expect(joined.source).toContain('fn sun_soft_disc(');
		expect(soft.wgsl(LIT)).toBe(joined);
		const warned = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(soft.wgsl(joined)).toBe(joined);
			expect(warned).not.toHaveBeenCalled();
		} finally {
			warned.mockRestore();
		}
		const other = { ...LIT, source: 'fn fs() {\n}\n' };
		expect(soft.wgsl(other)).toBe(other);
	});

	test('and keeps hard edges with one warning when they do not load', async () => {
		const warned = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const soft = new SunJoin(
				'wgsl',
				new Set([SUN_JOIN_PRELOAD]),
				() => Promise.reject(new Error('offline')),
				[1, undefined],
			);
			expect(soft.waits()).toBe(true);
			await Bun.sleep(20);
			expect(soft.waits()).toBe(false);
			expect(soft.arrived()).toBe(false);
			expect(soft.wgsl(LIT)).toBe(LIT);
			expect(warned).toHaveBeenCalledTimes(1);
			expect(String(warned.mock.calls[0]?.[0])).toContain('offline');
		} finally {
			warned.mockRestore();
		}
	});
});
