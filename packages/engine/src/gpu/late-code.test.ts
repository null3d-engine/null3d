// The code that the built shaders take on first use: the soft edges of shadows and the parts that few
// scenes draw. Both fit the smallest module of each kind that shades a surface, which ships neither,
// and a shader that they do not fit is refused with a reason. The shader build checks every module
// that it writes (`tools/lib/late-code-check.ts`).

import { describe, expect, spyOn, test } from 'bun:test';
import {
	cpSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	joinersOf as allJoinersOf,
	builtModules,
	checkAll,
	checkJoins,
} from '../../../../tools/lib/late-code-check';
import {
	PERMUTATION_CASTER,
	PERMUTATION_PREPASS,
	PERMUTATION_RECEIVE_SHADOWS,
	STATE_CLOUD_SHADOWS_ONLY,
} from '../generated/gpu';
import type { GlslProgram, GlslStage, ShaderVariants, WgslShader } from '../generated/shaders';
import { SHADERS as DEBUG_GLSL } from '../generated/shaders-debug-view-glsl';
import { SHADERS as DEBUG_WGSL } from '../generated/shaders-debug-view-wgsl';
import { SHADERS as WGSL_PARTS } from '../generated/shaders-object-parts-wgsl';
import { SHADERS as WGSL_JOIN } from '../generated/shaders-sun-join-wgsl';
import { SHADER_PARTS, SUN_JOIN_PRELOAD } from '../shared/images';
import { cloudsOnly, drawsColor, LateCode, type LateCodeLoaders, readsSun } from './late-code';
import { type JoinedPart, PART_FUNCTIONS, partJoiner } from './part-joiner';
import { sunJoiner } from './sun-joiner';

const FOLDER = join(import.meta.dirname, '../generated');
const every = await allJoinersOf(FOLDER);
/** The joiners of the soft edges. */
const joiners = { wgsl: every.wgsl.soft, glsl: every.glsl.soft };
/** The joiners of the parts. */
const parts = { wgsl: every.wgsl.parts, glsl: every.glsl.parts };

/** Loads both joiners at once. */
const LOAD: LateCodeLoaders = {
	soft: () =>
		Promise.resolve([{ sunJoiner } as typeof import('./sun-joiner'), { SHADERS: WGSL_JOIN }]),
	parts: () =>
		Promise.resolve([{ partJoiner } as typeof import('./part-joiner'), { SHADERS: WGSL_PARTS }]),
};

/** True for the text of a surface's shader, which reads the shadows of the sun and of lamps. */
const shadesSurface = (text: string) =>
	[' sun_shadow_unmixed(', ' light_shadow(', ' light_surface('].every((name) =>
		text.includes(name),
	);

/** The smallest built module of a kind that shades a surface with shadows, found from the files' text. */
function sampleOf(kind: 'wgsl' | 'glsl'): string {
	const sizeOf = (name: string) => statSync(join(FOLDER, name)).size;
	const sample = builtModules(FOLDER)
		.filter((name) => name.includes(kind))
		.sort((a, b) => sizeOf(a) - sizeOf(b))
		.find((name) => shadesSurface(readFileSync(join(FOLDER, name), 'utf8')));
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
/** A built WGSL that does. */
const LIT = (await buildsOf(SAMPLES[0])).find((build) => shadesSurface(build.wgsl?.source ?? ''))
	?.wgsl as WgslShader;
/** A built GLSL program that does. */
const LIT_GLSL = (await buildsOf(SAMPLES[1]))
	.flatMap((build) => Object.values(build.glsl ?? {}))
	.find((program) => shadesSurface(program.fragment.source)) as GlslProgram;

/** The smallest built build of `kind` that reads both the sun's shadow and a lamp's. */
async function lampHost(kind: 'wgsl' | 'glsl'): Promise<ShaderVariants[string]> {
	const textOf = (build: ShaderVariants[string]) =>
		kind === 'wgsl'
			? [build.wgsl?.source ?? '']
			: Object.values(build.glsl ?? {}).map((program) => program.fragment.source);
	const files = builtModules(FOLDER)
		.filter((name) => name.includes(kind))
		.sort((a, b) => statSync(join(FOLDER, a)).size - statSync(join(FOLDER, b)).size);
	for (const name of files) {
		const text = readFileSync(join(FOLDER, name), 'utf8');
		if (!text.includes('light_shadow(')) continue;
		for (const build of Object.values(await buildsOf(name)))
			if (
				textOf(build).some(
					(source) => / light_shadow\(/.test(source) && source.includes(' sun_shadow_unmixed('),
				)
			)
				return build;
	}
	throw new Error(`no built ${kind} module receives both sun and lamp shadows`);
}

/** The smallest built build of `kind` that reads a lamp's shadow and not the sun's. */
async function lampOnlyHost(kind: 'wgsl' | 'glsl'): Promise<ShaderVariants[string]> {
	const textOf = (build: ShaderVariants[string]) =>
		kind === 'wgsl'
			? [build.wgsl?.source ?? '']
			: Object.values(build.glsl ?? {}).map((program) => program.fragment.source);
	const files = builtModules(FOLDER)
		.filter((name) => name.includes(kind))
		.sort((a, b) => statSync(join(FOLDER, a)).size - statSync(join(FOLDER, b)).size);
	for (const name of files) {
		const text = readFileSync(join(FOLDER, name), 'utf8');
		if (!text.includes(' light_shadow(')) continue;
		for (const build of Object.values(await buildsOf(name)))
			for (const source of textOf(build))
				if (/ light_shadow\(/.test(source) && !source.includes(' sun_shadow_unmixed('))
					return build;
	}
	throw new Error(`no built ${kind} module receives a lamp's shadow alone`);
}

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
		for (const name of SAMPLES) expect(await checkJoins(FOLDER, name, every)).toBeGreaterThan(0);
	});

	test('replace the lookup once and keep the rest of the shader', () => {
		const joined = joiners.wgsl.join(LIT.source);
		// The join also adds the clouds' values to the end of the shadow settings.
		const settings = LIT.source.indexOf('struct ShadowSettings {');
		const end = LIT.source.indexOf('\n}', settings);
		expect(joined.startsWith(LIT.source.slice(0, settings))).toBe(true);
		expect(joined).toContain(LIT.source.slice(settings, end));
		// The read of the atlas is the first function that a join replaces.
		const block = functionOf(LIT.source, 'tile_block');
		const past = LIT.source.indexOf(block) + block.length;
		expect(joined).toContain(LIT.source.slice(end, LIT.source.indexOf(block)));
		expect(joined).toContain(LIT.source.slice(past, LIT.source.indexOf('fn sun_shadow_unmixed(')));
		expect(joined.split('fn sun_shadow_unmixed(').length).toBe(2);
		expect(joined).toContain('fn sun_soft_fixed(');
		// The join also replaces the lamp lookup, which follows the sun's lookup in the shader.
		const local = functionOf(LIT.source, 'light_shadow');
		const after = LIT.source.slice(LIT.source.indexOf(local) + local.length);
		expect(joined.endsWith(after)).toBe(true);
		expect(functionOf(joined, 'light_shadow')).toContain('lamp_soft_shadow(');
	});

	test('shade a tinted shadow by the clouds and the far hills, as the light that passes beside it', () => {
		const tinted = parts.wgsl.join('shadow_tint', LIT.source).source;
		const stage = parts.glsl.joinStage('shadow_tint', LIT_GLSL.fragment);
		for (const [plain, joined] of [
			[tinted, joiners.wgsl.join(tinted)],
			[stage.source, joiners.glsl.joinStage(stage).source],
		] as const) {
			// The part of the colored shadows has neither, so its own function changes nothing.
			expect(functionOf(plain, 'sun_tint_sky')).toMatch(
				/return vec2\w*(?:<f32>)?\(1[.\w]*, 0[.\w]*\);/,
			);
			expect(functionOf(joined, 'sun_tint_sky')).toMatch(
				/\{\n {4}return sun_soft_sky\(relative\w*, to_light\w*\);\n\}$/,
			);
			expect(functionOf(joined, 'sun_shadow')).toContain('sun_soft_sky(');
			expect(functionOf(joined, 'sun_soft_sky')).toContain('sun_soft_clouds(');
			// The tint fills the light that the objects hide, before the clouds shade it.
			expect(functionOf(joined, 'sun_shadow_factor')).toContain('sun_shadow_unmixed(');
			expect(functionOf(joined, 'sun_shadow_factor')).toContain('sun_tint_sky(');
		}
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
		expect(refusal(`struct SunLand {\n    other: vec4<f32>,\n}\n\n${LIT.source}`)).toThrow(
			'it already declares another SunLand',
		);
	});

	test("keep the height map's struct that the fog's light already holds", () => {
		const struct = /^struct SunLand \{[^}]*\}/m.exec(joiners.wgsl.join(LIT.source))?.[0] ?? '';
		expect(struct).not.toBe('');
		const joined = joiners.wgsl.join(`${struct}\n\n${LIT.source}`);
		expect(joined.split(struct)).toHaveLength(2);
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
			await expect(checkJoins(folder, 'shaders-clash-wgsl.mjs', every)).rejects.toThrow(
				'it declares other_table at group 0, binding 3',
			);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});

	test('the shader check reads every module in runs beside each other, and one bad module stops it', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'late-code-runs-'));
		const write = (name: string, sources: readonly string[]) => {
			const builds = sources.map((source) => ({ wgsl: { source }, glsl: null }));
			writeFileSync(
				join(folder, `shaders-${name}-wgsl.js`),
				`export const SHADERS = { debug_view: ${JSON.stringify(builds)} };`,
			);
		};
		try {
			for (const name of ['sun-join', 'object-parts'])
				for (const target of ['wgsl', 'glsl'])
					cpSync(
						join(FOLDER, `shaders-${name}-${target}.ts`),
						join(folder, `shaders-${name}-${target}.ts`),
					);
			// Builds that share a text all count, and one that takes no code does not.
			write('a', [wgsl.source, wgsl.source]);
			write('b', ['fn fs() {\n}\n']);
			write('c', [`${wgsl.source}\n`]);
			expect(await checkAll(folder, 1)).toBe(3);
			expect(await checkAll(folder, 2)).toBe(3);
			const clash = '@group(0) @binding(3)\nvar other_table: texture_2d_array<f32>;\n';
			write('d', [wgsl.source, `${wgsl.source}\n${clash}`]);
			for (const count of [1, 2, 9])
				await expect(checkAll(folder, count)).rejects.toThrow(
					'it declares other_table at group 0, binding 3',
				);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	});
});

describe('the soft edge of a point or spot lamp', () => {
	test('joins the lamp shadow lookup and its own helpers', async () => {
		const wgsl = (await lampHost('wgsl')).wgsl as WgslShader;
		const joined = joiners.wgsl.join(wgsl.source);
		expect(joined.match(/fn lamp_soft_shadow\(/g)).toHaveLength(1);
		expect(functionOf(joined, 'light_shadow')).toContain('lamp_soft_shadow(');
		const glsl = Object.values((await lampHost('glsl')).glsl ?? {}).find(
			(program) =>
				/ light_shadow\(/.test(program.fragment.source) &&
				program.fragment.source.includes(' sun_shadow_unmixed('),
		) as GlslProgram;
		const glslJoined = joiners.glsl.joinStage(glsl.fragment);
		expect(glslJoined.source).toContain('lamp_soft_shadow(');
	});

	test('join a shader with a lamp lookup alone with the lamp part and its helpers', async () => {
		const wgsl = (await lampOnlyHost('wgsl')).wgsl as WgslShader;
		const joined = joiners.wgsl.join(wgsl.source);
		expect(joined).toContain('fn lamp_soft_shadow(');
		expect(joined).toContain('fn lamp_soft_plane(');
		expect(joined).not.toContain('fn sun_soft_fixed(');
		expect(functionOf(joined, 'light_shadow')).toContain('lamp_soft_shadow(');
		const glsl = Object.values((await lampOnlyHost('glsl')).glsl ?? {}).find((program) =>
			/ light_shadow\(/.test(program.fragment.source),
		) as GlslProgram;
		const stage = joiners.glsl.joinStage(glsl.fragment);
		expect(stage.source).toContain('lamp_soft_shadow(');
		// The shader reads no sun shadow that a join replaces, so its cascades keep their comparison
		// sampler. The soft edges fetch the texels of the atlas.
		expect(stage.source).toContain('uniform highp sampler2DArrayShadow _group_0_binding_4_fs;');
		expect(stage.source).toContain('uniform highp sampler2DArray _group_0_binding_9_fs;');
		const map = glsl.fragment.textures.find((texture) => texture.binding === 4);
		expect(stage.textures).toContainEqual(map as GlslStage['textures'][number]);
		expect(stage.textures).toContainEqual({
			name: '_group_0_binding_9_fs',
			group: 0,
			binding: 9,
			sampler: null,
		});
	});

	test('stays out of a shader that reads the sun alone', () => {
		const wgsl = Object.values(DEBUG_WGSL.debug_view)
			.map((build) => build.wgsl?.source ?? '')
			.find((source) => source.includes('fn sun_shadow_unmixed(')) as string;
		expect(wgsl).not.toContain('fn light_shadow(');
		expect(joiners.wgsl.join(wgsl)).not.toMatch(/lamp_soft_|LAMP_SOFT_|LampSoft/);
		const glsl = Object.values(DEBUG_GLSL.debug_view)
			.flatMap((build) => Object.values(build.glsl ?? {}))
			.find((program) => program.fragment.source.includes(' sun_shadow_unmixed(')) as GlslProgram;
		const joined = joiners.glsl.joinStage(glsl.fragment);
		expect(joined.source).not.toMatch(/lamp_soft_|LAMP_SOFT_|LampSoft/);
		expect(joined.source).not.toContain('sampler2DArrayShadow');
	});

	test('keeps the comparison sampler of WebGL2 in the shaders that ship', async () => {
		const glsl = Object.values((await lampHost('glsl')).glsl ?? {}).find((program) =>
			/ light_shadow\(/.test(program.fragment.source),
		) as GlslProgram;
		// One read of the sampler blends four texels, where the soft edges take four fetches.
		expect(glsl.fragment.source).toContain(
			'uniform highp sampler2DArrayShadow _group_0_binding_9_fs;',
		);
		expect(functionOf(glsl.fragment.source, 'tile_block')).not.toContain('texelFetch');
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
			// Its shadows take no color either.
			expect(functionOf(source, 'sun_shadow_factor')).toMatch(
				/\{\n {4}return vec3(?:<f32>)?\(sun_soft_clouds\(relative\w*\)\);\n\}$/,
			);
			expect(functionOf(source, 'light_shadow_factor')).toMatch(
				/\{\n {4}return vec3(?:<f32>)?\(1\.0\);\n\}$/,
			);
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
		const join = new LateCode('wgsl', new Set([SUN_JOIN_PRELOAD]), LOAD);
		expect(join.buildOf(PERMUTATION_RECEIVE_SHADOWS | 1, true)).toBe(1);
		expect(join.buildOf(PERMUTATION_RECEIVE_SHADOWS | 1, false)).toBe(
			PERMUTATION_RECEIVE_SHADOWS | 1,
		);
		join.waits(PERMUTATION_RECEIVE_SHADOWS);
		await Bun.sleep(1);
		expect(join.buildOf(PERMUTATION_RECEIVE_SHADOWS | 1, true)).toBe(
			PERMUTATION_RECEIVE_SHADOWS | 1,
		);
		const clouded = join.wgsl(LIT, { clouds: true });
		expect(clouded).not.toBe(join.wgsl(LIT));
		expect(join.wgsl(LIT, { clouds: true })).toBe(clouded);
	});
});

describe('a backend asks for the soft edges', () => {
	test('for the builds that shade a surface which receives shadows', () => {
		expect(readsSun(0)).toBe(false);
		expect(readsSun(PERMUTATION_RECEIVE_SHADOWS)).toBe(true);
		expect(readsSun(PERMUTATION_RECEIVE_SHADOWS | PERMUTATION_PREPASS)).toBe(false);
		expect(readsSun(PERMUTATION_RECEIVE_SHADOWS | PERMUTATION_CASTER)).toBe(false);
	});

	test('only once a light wants them, and then joins each shader once', async () => {
		const preloads = new Set<string>();
		let loads = 0;
		const soft = new LateCode('wgsl', preloads, {
			...LOAD,
			soft: () => {
				loads++;
				return LOAD.soft();
			},
		});
		expect(soft.waits(PERMUTATION_RECEIVE_SHADOWS)).toBe(false);
		expect(soft.arrived()).toBe(false);
		expect(soft.wgsl(LIT)).toBe(LIT);
		expect(loads).toBe(0);

		preloads.add(SUN_JOIN_PRELOAD);
		expect(soft.waits(PERMUTATION_RECEIVE_SHADOWS)).toBe(true);
		expect(soft.waits(PERMUTATION_RECEIVE_SHADOWS)).toBe(true);
		await Bun.sleep(1);
		expect(loads).toBe(1);
		expect(soft.waits(PERMUTATION_RECEIVE_SHADOWS)).toBe(false);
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
			const soft = new LateCode(
				'wgsl',
				new Set([SUN_JOIN_PRELOAD]),
				{ ...LOAD, soft: () => Promise.reject(new Error('offline')) },
				[1, undefined],
			);
			expect(soft.waits(PERMUTATION_RECEIVE_SHADOWS)).toBe(true);
			await Bun.sleep(20);
			expect(soft.waits(PERMUTATION_RECEIVE_SHADOWS)).toBe(false);
			expect(soft.arrived()).toBe(false);
			expect(soft.wgsl(LIT)).toBe(LIT);
			expect(warned).toHaveBeenCalledTimes(1);
			expect(String(warned.mock.calls[0]?.[0])).toContain('offline');
		} finally {
			warned.mockRestore();
		}
	});
});

/** The parts, and a built shader on each path that takes them all: one with maps and shadows. */
const PARTS = Object.keys(PART_FUNCTIONS) as JoinedPart[];
const mapped = async (kind: 'wgsl' | 'glsl') => {
	const textOf = (build: ShaderVariants[string]) =>
		(kind === 'wgsl' ? build.wgsl?.source : build.glsl?.main?.fragment.source) ?? '';
	const files = builtModules(FOLDER)
		.filter((name) => name.includes(`-${kind}`))
		.map((name) => ({ name, size: statSync(join(FOLDER, name)).size }))
		.sort((a, b) => a.size - b.size)
		.filter(({ name }) => /masked_look\(/.test(readFileSync(join(FOLDER, name), 'utf8')));
	for (const { name } of files) {
		const found = (await buildsOf(name)).find((build) =>
			PARTS.every((part) => parts[kind].fits(part, textOf(build))),
		);
		if (found) return found;
	}
	throw new Error(`no built ${kind} shader takes every part`);
};
const MAPPED = (await mapped('wgsl')).wgsl as WgslShader;
const MAPPED_GLSL = (await mapped('glsl')).glsl?.main as GlslProgram;

/** The names of the functions that `source` declares, with those of `only` alone, when it is given. */
function namesOf(source: string, only?: (body: string) => boolean): string[] {
	const functions = source.matchAll(/^fn (\w+)\([\s\S]*?(?:^\}|\}$)/gm);
	return [...functions].filter(([text]) => only?.(text) ?? true).map((match) => match[1] as string);
}

describe('the parts that few scenes draw', () => {
	test('replace every function that the shader library holds in a short form', () => {
		const folder = join(import.meta.dirname, '../../../../crates/null3d-shaders/wgsl');
		const short = new Set<string>();
		for (const name of readdirSync(join(folder, 'lib'))) {
			const source = readFileSync(join(folder, 'lib', name), 'utf8');
			// A function holds both forms, or each of two functions of one name holds one.
			for (const one of namesOf(source, (text) => text.includes('#ifdef OBJECT_PARTS')))
				short.add(one);
			for (const [, full = '', other = ''] of source.matchAll(
				/^#ifdef OBJECT_PARTS\n([\s\S]*?)^#else.*\n([\s\S]*?)^#endif/gm,
			)) {
				const plain = namesOf(other);
				for (const one of namesOf(full)) if (plain.includes(one)) short.add(one);
			}
		}
		// The file of the parts declares the reads of maps under the names of the surface shader's own.
		const own = namesOf(readFileSync(join(folder, 'lit.wgsl'), 'utf8'));
		for (const one of namesOf(readFileSync(join(folder, 'object_parts.wgsl'), 'utf8')))
			if (one !== 'vs' && one !== 'fs' && own.includes(one)) short.add(one);
		expect([...short].sort()).toEqual(Object.values(PART_FUNCTIONS).flat().sort());
	});

	/** A name that only the code of each part holds. */
	const SIGNS: Readonly<Record<JoinedPart, RegExp>> = {
		shadow_tint: /\b(?:sun|light)_tint\(/,
		wetness: /\bmaterial_wetness\(/,
		surface_masks: /\bsurface_mask_rules\(/,
		hex_tiling: /\bhex_taps\(/,
		sky_fog: /\bfog_color_sky\(/,
		probe_grid: /\bgrid_sample\(/,
		scatter: /\bscatter_direct_diffuse\(/,
	};

	test('fit a shader with maps on both paths, which ships none of them', () => {
		for (const name of PARTS) {
			expect(MAPPED.source).not.toMatch(SIGNS[name]);
			expect(MAPPED_GLSL.fragment.source).not.toMatch(SIGNS[name]);
			const wgsl = parts.wgsl.join(name, MAPPED.source).source;
			const glsl = parts.glsl.joinStage(name, MAPPED_GLSL.fragment).source;
			expect(wgsl).toMatch(SIGNS[name]);
			expect(glsl).toMatch(SIGNS[name]);
			// Each function stays the only one of its name.
			for (const place of PART_FUNCTIONS[name])
				if (MAPPED.source.includes(`fn ${place}(`))
					expect(wgsl.split(`fn ${place}(`)).toHaveLength(2);
		}
	});

	test('keep the way that a shader reads a texel under another name', () => {
		const own = functionOf(MAPPED.source, 'normal_texel');
		const joined = parts.wgsl.join('hex_tiling', MAPPED.source).source;
		expect(functionOf(joined, 'normal_texel')).toContain('hex_taps(');
		expect(functionOf(joined, 'normal_texel_once')).toBe(
			own.replace('normal_texel(', 'normal_texel_once('),
		);
	});

	test('keep the sampler of a texture that either of the two samples', () => {
		const { fragment } = MAPPED_GLSL;
		const joined = (name: JoinedPart, stage: GlslStage) =>
			parts.glsl.joinStage(name, stage).textures;
		// The colored shadows read single texels of a map that the shader samples.
		const { reads } = parts.glsl.join('shadow_tint', fragment.source);
		const [map] = reads.filter(({ texture }) => texture);
		expect(map?.sampler).toBeNull();
		const own = fragment.textures.find(({ name }) => name === map?.name);
		expect(own?.sampler).toBeTruthy();
		expect(joined('shadow_tint', fragment)).toContainEqual(own as (typeof fragment.textures)[0]);
		// The probe grid samples its texture, of which another shader may read single texels.
		const [grid] = joined('probe_grid', fragment).slice(fragment.textures.length);
		expect(grid?.sampler).toBeTruthy();
		const texels = {
			...fragment,
			source: fragment.source.replace(
				'void main()',
				`uniform highp sampler3D ${grid?.name};\nvoid main()`,
			),
			textures: [...fragment.textures, { ...grid, sampler: null } as (typeof fragment.textures)[0]],
		};
		expect(joined('probe_grid', texels)).toEqual(joined('probe_grid', fragment));
	});

	test('refuse a shader whose function takes other values, and one that holds another struct', () => {
		const refusal = (name: JoinedPart, source: string) => () => parts.wgsl.join(name, source);
		const head = /fn wet_look\(([^)]*)\)/.exec(MAPPED.source)?.[1] as string;
		expect(
			refusal('wetness', MAPPED.source.replace(`fn wet_look(${head})`, 'fn wet_look(id: u32)')),
		).toThrow('its wet_look takes other values');
		expect(
			refusal(
				'hex_tiling',
				MAPPED.source.replace('struct MapUv {\n', 'struct MapUv {\n    more: f32,\n'),
			),
		).toThrow('its struct MapUv is another one');
		expect(
			refusal(
				'hex_tiling',
				MAPPED.source.replaceAll('var<private> material_row', 'var<private> row_of'),
			),
		).toThrow('it has no variable material_row');
	});

	test("read a resource that the shader holds at the part's binding under another name", () => {
		// A custom material's build imports the built-in frame beside the mesh module's frame
		// uniform, so the build renames the uniform with its module path.
		const renamed = MAPPED.source.replace(/\bframe\b/g, 'frame_null3d_mesh');
		expect(renamed).toContain('var<uniform> frame_null3d_mesh: Frame;');
		for (const part of PARTS) {
			const { source, added } = parts.wgsl.join(part, renamed);
			expect(source).not.toMatch(/\bframe\./);
			expect(source.split('var<uniform> frame_null3d_mesh: Frame;')).toHaveLength(2);
			// The part reads the frame through the shader's name and adds no copy of it.
			expect(added.some((resource) => resource.group === 0 && resource.binding === 0)).toBe(false);
			if (part === 'wetness' || part === 'surface_masks') {
				expect(source).toContain('frame_null3d_mesh.camera_world');
				expect(added).toEqual([]);
			}
		}
		// Another type at the binding is another resource, which the join refuses.
		const otherType = renamed.replace(
			'var<uniform> frame_null3d_mesh: Frame;',
			'var<uniform> frame_null3d_mesh: Other;',
		);
		expect(() => parts.wgsl.join('wetness', otherType)).toThrow(
			'its frame_null3d_mesh is another one',
		);
	});

	test('go into the shaders of a scene that asks for them, and into no other', async () => {
		const preloads = new Set<string>();
		let loads = 0;
		const late = new LateCode('wgsl', preloads, {
			...LOAD,
			parts: () => {
				loads++;
				return LOAD.parts();
			},
		});
		expect(late.waits(0)).toBe(false);
		expect(late.asked).toBe(0);
		expect(late.wgsl(MAPPED)).toBe(MAPPED);
		expect(loads).toBe(0);

		preloads.add('wetness');
		expect(late.waits(0)).toBe(true);
		expect(late.waits(PERMUTATION_CASTER)).toBe(false);
		await Bun.sleep(1);
		expect(late.waits(0)).toBe(false);
		expect(late.arrived()).toBe(true);
		const wet = late.wgsl(MAPPED);
		expect(wet.source).toMatch(SIGNS.wetness);
		expect(wet.source).not.toMatch(SIGNS.hex_tiling);
		expect(late.wgsl(MAPPED)).toBe(wet);
		expect(late.arrived()).toBe(false);

		// A second part needs no load. The shaders that it changes are news again.
		preloads.add('hex_tiling');
		expect(late.arrived()).toBe(true);
		const both = late.wgsl(MAPPED);
		expect(both.source).toMatch(SIGNS.wetness);
		expect(both.source).toMatch(SIGNS.hex_tiling);
		expect(loads).toBe(1);
		const other = { ...MAPPED, source: 'fn fs() {\n}\n' };
		expect(late.wgsl(other)).toBe(other);
	});

	test('load for the light under the surface with the first shader that spreads it', async () => {
		const late = new LateCode('wgsl', new Set(), LOAD);
		expect(late.partsReady()).toBe(false);
		await Bun.sleep(1);
		expect(late.partsReady()).toBe(true);
		const plain = late.wgsl(MAPPED);
		expect(plain).toBe(MAPPED);
		const skin = late.wgsl(MAPPED, { scatters: true });
		expect(skin.source).toMatch(SIGNS.scatter);
		expect(late.wgsl(MAPPED, { scatters: true })).toBe(skin);
	});

	test('take soft edges after the colors of shadows', async () => {
		const late = new LateCode('wgsl', new Set([SUN_JOIN_PRELOAD, 'shadow_tint']), LOAD);
		late.waits(PERMUTATION_RECEIVE_SHADOWS);
		await Bun.sleep(1);
		const { source } = late.wgsl(LIT);
		expect(source).toMatch(SIGNS.shadow_tint);
		expect(source).toContain('fn sun_soft_disc(');
		expect(functionOf(source, 'sun_tint_sky')).toContain('sun_soft_sky(');
	});

	test('reads the preloads once until they grow, so a frame asks for no code with a new object', () => {
		const asked = new Set<string>();
		let reads = 0;
		const preloads = {
			get size() {
				return asked.size;
			},
			has(name: string) {
				reads++;
				return asked.has(name);
			},
		} as unknown as ReadonlySet<string>;
		const late = new LateCode('wgsl', preloads, LOAD);
		expect(late.asked).toBe(0);
		const first = reads;
		for (let k = 0; k < 100; k++) {
			expect(late.arrived()).toBe(false);
			expect(late.asked).toBe(0);
		}
		expect(reads).toBe(first);
		asked.add('shadow_tint');
		expect(late.asked).toBe(2);
		expect(reads).toBeGreaterThan(first);
	});

	test('name the code of a start in bits, which bring it back at the next start', async () => {
		const every = new LateCode('wgsl', new Set([SUN_JOIN_PRELOAD, ...SHADER_PARTS]), LOAD);
		expect(every.asked).toBe(2 ** (SHADER_PARTS.length + 1) - 1);
		// The mark of a stored list holds the bits in one byte.
		expect(every.asked).toBeLessThanOrEqual(0xff);
		const wet = new LateCode('wgsl', new Set(['wetness']), LOAD).asked;
		const next = new LateCode('wgsl', new Set(), LOAD);
		next.want(wet);
		expect(next.waits(0)).toBe(true);
		await Bun.sleep(1);
		expect(next.wgsl(MAPPED).source).toMatch(SIGNS.wetness);
		// The start itself has asked for none, so the list that it leaves names none.
		expect(next.asked).toBe(0);
	});

	test('join only the builds that draw colors', () => {
		expect(drawsColor(0)).toBe(true);
		expect(drawsColor(PERMUTATION_PREPASS)).toBe(false);
		expect(drawsColor(PERMUTATION_CASTER)).toBe(false);
	});
});
