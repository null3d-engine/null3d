// The soft edges of the sun's shadow, joined into the built shaders: they fit the smallest module of
// each kind that reads the sun, which ships none of them, and a shader that they do not fit is refused
// with a reason. The shader build checks every module that it writes (`tools/lib/sun-join-check.ts`).

import { describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtModules, checkSunJoin, joinersOf } from '../../../../tools/lib/sun-join-check';
import {
	PERMUTATION_CASTER,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
	STATE_CLOUD_SHADOWS_ONLY,
} from '../generated/gpu';
import type { GlslProgram, GlslStage, ShaderVariants, WgslShader } from '../generated/shaders';
import { SHADERS as DEBUG_GLSL } from '../generated/shaders-debug-view-glsl';
import { SHADERS as DEBUG_WGSL } from '../generated/shaders-debug-view-wgsl';
import { SHADERS as WGSL_JOIN } from '../generated/shaders-sun-join-wgsl';
import { SUN_JOIN_PRELOAD } from '../shared/images';
import { cloudsOnly, readsSun, SunJoin, type SunJoinLoader } from './sun-join';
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

/** The builds of the sample module of a kind. */
async function buildsOf(name: string): Promise<ShaderVariants[string][]> {
	const { SHADERS } = (await import(join(FOLDER, name))) as {
		SHADERS: Record<string, ShaderVariants>;
	};
	return Object.values(SHADERS).flatMap((builds) => Object.values(builds));
}
/** A built WGSL that reads the sun's shadow. */
const LIT = (await buildsOf(SAMPLES[0])).find((build) =>
	build.wgsl?.source.includes('fn sun_shadow_unmixed('),
)?.wgsl as WgslShader;
/** A built GLSL program that does. */
const LIT_GLSL = (await buildsOf(SAMPLES[1]))
	.flatMap((build) => Object.values(build.glsl ?? {}))
	.find((program) => program.fragment.source.includes(' sun_shadow_unmixed(')) as GlslProgram;

/** The text of the function `name` in a built shader. */
function functionOf(source: string, name: string): string {
	const text = new RegExp(
		`^(?:fn |(?:highp )?\\w+ )${name}\\([^\\n]*\\{\\n[\\s\\S]*?\\n\\}$`,
		'm',
	).exec(source);
	if (!text) throw new Error(`the shader has no ${name}`);
	return text[0];
}

describe('the soft edges in the built shaders', () => {
	test('fit a module of each kind that reads the sun, and ship in neither', async () => {
		for (const name of SAMPLES)
			expect(await checkSunJoin(FOLDER, name, joiners)).toBeGreaterThan(0);
	});

	test('replace the lookup once and keep the rest of the shader', () => {
		const joined = joiners.wgsl.join(LIT.source);
		// The join also adds the clouds' values to the end of the shadow settings.
		const settings = LIT.source.indexOf('struct ShadowSettings {');
		const end = LIT.source.indexOf('\n}', settings);
		expect(joined.startsWith(LIT.source.slice(0, settings))).toBe(true);
		expect(joined).toContain(LIT.source.slice(settings, end));
		expect(joined).toContain(LIT.source.slice(end, LIT.source.indexOf('fn sun_shadow_unmixed(')));
		expect(joined.split('fn sun_shadow_unmixed(').length).toBe(2);
		expect(joined).toContain('fn sun_soft_fixed(');
		const own = functionOf(LIT.source, 'sun_shadow');
		const after = LIT.source.slice(LIT.source.indexOf(own) + own.length);
		expect(joined.endsWith(after)).toBe(true);
		expect(functionOf(joined, 'sun_shadow')).toContain('sun_soft_clouds(');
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

describe('the debug views that draw shadows', () => {
	/** The debug view build of WGSL that reads the sun's shadow. */
	const wgsl = Object.values(DEBUG_WGSL.debug_view)
		.map((build) => build.wgsl)
		.find((shader) => shader?.source.includes('fn sun_shadow_unmixed(')) as WgslShader;
	/** The debug view program of WebGL2 that reads the sun's shadow. */
	const glsl = Object.values(DEBUG_GLSL.debug_view)
		.flatMap((build) => Object.values(build.glsl ?? {}))
		.find((program) => program.fragment.source.includes(' sun_shadow_unmixed(')) as GlslProgram;

	test("take the tables of the clouds' shadows that their shader lacks", () => {
		expect(wgsl).toBeDefined();
		expect(glsl).toBeDefined();
		const wgslJoined = joiners.wgsl.join(wgsl.source);
		expect(wgslJoined).toContain('@group(0) @binding(3)\nvar light_tables: texture_2d_array<f32>;');
		expect(wgslJoined).toContain('@group(0) @binding(13)\nvar environment_sampler: sampler;');
		expect(wgslJoined.match(/var light_tables:/g)).toHaveLength(1);
		expect(joiners.wgsl.problems(wgslJoined)).toEqual([]);

		const glslJoined = joiners.glsl.joinStage(glsl.fragment);
		expect(glslJoined.source).toContain('uniform highp sampler2DArray _group_0_binding_3_fs;');
		expect(glslJoined.source.match(/_group_0_binding_3_fs;/g)).toHaveLength(1);
		expect(glslJoined.textures).toContainEqual({
			name: '_group_0_binding_3_fs',
			group: 0,
			binding: 3,
			sampler: { group: 0, binding: 13 },
		});
		expect(
			joiners.glsl.problems(glslJoined.source, glslJoined.textures, glslJoined.uniformBlocks),
		).toEqual([]);
	});

	test('add a uniform block that a joined function reads and the stage lacks', () => {
		const pattern =
			/^layout\(std140\) uniform (\w+) \{ ShadowSettings _group_0_binding_6_fs; \};\n/m;
		const found = pattern.exec(glsl.fragment.source);
		expect(found).not.toBeNull();
		const blockName = found?.[1] as string;
		const stage: GlslStage = {
			...glsl.fragment,
			source: glsl.fragment.source.replace(pattern, ''),
			uniformBlocks: glsl.fragment.uniformBlocks.filter((block) => block.name !== blockName),
		};
		const joined = joiners.glsl.joinStage(stage);
		const added =
			/^layout\(std140\) uniform (\w+) \{ ShadowSettings _group_0_binding_6_fs; \};$/m.exec(
				joined.source,
			);
		expect(added).not.toBeNull();
		const addedName = added?.[1] as string;
		expect(joined.uniformBlocks).toContainEqual({ name: addedName, group: 0, binding: 6 });
		expect(joiners.glsl.problems(joined.source, joined.textures, joined.uniformBlocks)).toEqual([]);
		const withoutBlock = joined.uniformBlocks.filter(
			(block) => block.group !== 0 || block.binding !== 6,
		);
		expect(joiners.glsl.problems(joined.source, joined.textures, withoutBlock)).toContain(
			`its stage binds no uniform block for ${addedName}`,
		);
		const moved = joined.uniformBlocks.map((block) =>
			block.name === addedName ? { ...block, binding: 7 } : block,
		);
		expect(joiners.glsl.problems(joined.source, joined.textures, moved)).toContain(
			`its stage binds ${addedName} at another group or binding`,
		);
	});

	test('refuse a joined shader that reads a resource it does not declare', () => {
		const wgslJoined = joiners.wgsl.join(wgsl.source);
		const withoutTable = wgslJoined.replace(
			'@group(0) @binding(3)\nvar light_tables: texture_2d_array<f32>;\n',
			'',
		);
		expect(withoutTable).not.toBe(wgslJoined);
		expect(joiners.wgsl.problems(withoutTable)).toContain(
			'it reads light_tables at group 0, binding 3, and does not declare it',
		);

		const glslJoined = joiners.glsl.joinStage(glsl.fragment);
		const withoutUniform = glslJoined.source.replace(
			'uniform highp sampler2DArray _group_0_binding_3_fs;\n',
			'',
		);
		expect(withoutUniform).not.toBe(glslJoined.source);
		expect(
			joiners.glsl.problems(withoutUniform, glslJoined.textures, glslJoined.uniformBlocks),
		).toContain('it reads _group_0_binding_3_fs at group 0, binding 3, and does not declare it');
		const withoutTexture = glslJoined.textures.filter(
			(texture) => texture.group !== 0 || texture.binding !== 3,
		);
		expect(
			joiners.glsl.problems(glslJoined.source, withoutTexture, glslJoined.uniformBlocks),
		).toContain('its stage names no texture for _group_0_binding_3_fs');
	});

	test("the shader check refuses a host that binds another variable at the table's place", async () => {
		const folder = mkdtempSync(join(tmpdir(), 'sun-join-'));
		try {
			const source = `${wgsl.source}\n@group(0) @binding(3)\nvar other_table: texture_2d_array<f32>;\n`;
			writeFileSync(
				join(folder, 'shaders-clash-wgsl.mjs'),
				`export const SHADERS = { debug_view: { clash: { wgsl: { source: ${JSON.stringify(source)} }, glsl: null } } };`,
			);
			await expect(checkSunJoin(folder, 'shaders-clash-wgsl.mjs', joiners)).rejects.toThrow(
				'it declares other_table at group 0, binding 3',
			);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});
});

describe('a surface that takes the shadows of the clouds alone', () => {
	const shaders = [
		joiners.wgsl.cloudsOnly(joiners.wgsl.join(LIT.source)),
		joiners.glsl.cloudsOnly(joiners.glsl.joinStage(LIT_GLSL.fragment).source),
	];

	test('reads neither the shadows of objects nor the contact shadows', () => {
		for (const source of shaders) {
			const sun = functionOf(source, 'sun_shadow');
			expect(sun).toMatch(/return sun_soft_clouds\(relative\w*\);/);
			expect(sun).not.toContain('sun_shadow_unmixed');
			expect(functionOf(source, 'light_shadow')).toContain('return 1.0;');
			const surface = functionOf(source, 'light_surface');
			expect(surface.slice(surface.indexOf('{'))).not.toMatch(/\bcontact/);
			expect(surface).toMatch(/sun_color = \(\w+ \* \(\w+ \* (1\.0|\(\w+ \? 1\.0 : 1\.0\))\)\);/);
		}
	});

	test('is a pipeline with the flag that also shades with shadows', () => {
		expect(cloudsOnly(PERMUTATION_RECEIVE_SHADOWS, STATE_CLOUD_SHADOWS_ONLY)).toBe(true);
		expect(cloudsOnly(PERMUTATION_RECEIVE_SHADOWS, 0)).toBe(false);
		expect(cloudsOnly(0, STATE_CLOUD_SHADOWS_ONLY)).toBe(false);
	});

	test('draws the build without shadows until the code has arrived', async () => {
		const join = new SunJoin('wgsl', new Set([SUN_JOIN_PRELOAD]), () =>
			Promise.resolve([{ sunJoiner } as typeof import('./sun-joiner'), { SHADERS: WGSL_JOIN }]),
		);
		expect(join.buildOf(PERMUTATION_RECEIVE_SHADOWS | 1, true)).toBe(1);
		expect(join.buildOf(PERMUTATION_RECEIVE_SHADOWS | 1, false)).toBe(
			PERMUTATION_RECEIVE_SHADOWS | 1,
		);
		join.waits();
		await Bun.sleep(1);
		expect(join.buildOf(PERMUTATION_RECEIVE_SHADOWS | 1, true)).toBe(
			PERMUTATION_RECEIVE_SHADOWS | 1,
		);
		const clouded = join.wgsl(LIT, true);
		expect(clouded).not.toBe(join.wgsl(LIT));
		expect(join.wgsl(LIT, true)).toBe(clouded);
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
