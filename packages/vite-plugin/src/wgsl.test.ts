import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { build, createServer, type Rollup, type ViteDevServer } from 'vite';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { fixture } from '../../../tools/lib/fixture';
import { PERMUTATION_RECEIVE_SHADOWS } from '../../engine/src/generated/gpu';
import { WGSL_UPDATE_EVENT } from './hot';
import null3d, { FILES_LIST, type Null3dPluginOptions } from './index';
import { SKIN } from './material-builds';
import { UNPACK } from './pack';
import type { ShaderProblem } from './shader-compiler';
import { builtWords, DEVICE_BITS, ShaderList } from './shader-list';
import type {
	CompiledEffect,
	CompiledMaterial,
	CompiledShader,
	CompiledSkyLayer,
	CompiledToneCurve,
	ShaderPiece,
	ShaderVariant,
} from './shader-types';
import {
	codeFrame,
	compileTaggedWgsl,
	compileWgsl,
	compileWgslFile,
	findTaggedWgsl,
	placeOf,
	type WgslCompile,
	wgslError,
} from './wgsl';
import type { WordAsk } from './word-builds';

// A custom surface function builds into every variant of the standard material, which takes seconds
// on a CI runner of four cores. The mask's builds in an instance batch grew the manifest by five
// thousand builds, and a compile on a loaded runner now passes thirty seconds.
setDefaultTimeout(scaledBudget(60_000));

/** The hint that the tests' compiles end their message about a missing entry point with. */
const HINT = 'HINT';

/**
 * `bun run test:shader-compiler` sets this. The shader compiler must be built first with
 * `bun run build`, so plain `bun run test` skips the tests that compile.
 */
const ENABLED = process.env.NULL3D_SHADER_COMPILER !== undefined;

/** A render shader that imports `null3d::math`, with code for WebGL2 behind the shader def. */
const SHADER = `#import null3d::math

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(f32(index), 0.0, 0.0, 1.0);
}

@fragment
fn fs_main() -> @location(0) vec4f {
#ifdef WEBGL2
    return vec4f(null3d::math::square(0.25));
#else
    return vec4f(null3d::math::square(0.5));
#endif
}
`;

/** A substitution as the code of a template literal holds it, which tagged WGSL cannot hold. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the tests write a substitution into code.
const SUBSTITUTION = '${count}';

/** The 1-based line and column of the first `needle` in a text. */
function where(text: string, needle: string): string {
	const { line, column } = placeOf(text, text.indexOf(needle));
	return `${line}:${column}`;
}

/** A problem that the compiler reports in `src/sketch.ts`, the path that the tests compile. */
function problem(line: number | null, column: number | null, variants = ['webgpu', 'webgl2']) {
	return {
		file: 'src/sketch.ts',
		line,
		column,
		feature: null,
		message: 'expected `;`',
		variants,
	} satisfies ShaderProblem;
}

describe('findTaggedWgsl', () => {
	it('finds each template literal right after a wgsl block comment', () => {
		const code = [
			'const a: number = 1;',
			'const glow = /* wgsl */ `@fragment fn fs() {}`;',
			'const tight = /*wgsl*/`fn a() {}`;',
			'const spaced = /*  wgsl  */',
			'  `fn b() {}`;',
		].join('\n');
		const found = findTaggedWgsl(code, 'src/sketch.ts');
		expect(found.map((tagged) => tagged.source)).toEqual([
			'@fragment fn fs() {}',
			'fn a() {}',
			'fn b() {}',
		]);
		const [first] = found;
		expect(code.slice(first?.start, first?.end)).toBe('`@fragment fn fs() {}`');
		expect(found.every((tagged) => tagged.substitution === null)).toBe(true);
	});

	it('ignores the tag in strings and line comments, other comments, and other values', () => {
		const code = [
			"const text = '/* wgsl */ `fn a() {}`';",
			'// const commented = /* wgsl */ `fn b() {}`;',
			'const other = /* glsl */ `void main() {}`;',
			'const named = /* wgsl */ source;',
			'const plain = `fn c() {}`;',
		].join('\n');
		expect(findTaggedWgsl(code, 'src/sketch.ts')).toEqual([]);
	});

	it('gives the place of a substitution, and makes Windows line ends plain', () => {
		const code = `const count = 4;\nconst s = /* wgsl */ \`const N = ${SUBSTITUTION}u;\r\nfn f() {}\`;\n`;
		const [tagged] = findTaggedWgsl(code, 'src/sketch.ts');
		expect(tagged?.substitution).toBe(code.indexOf(SUBSTITUTION));
		expect(tagged?.source).toBe(`const N = ${SUBSTITUTION}u;\nfn f() {}`);
	});

	it('reads the TypeScript of .ts files, and gives nothing for code that does not parse', () => {
		const typed = 'const s: string = /* wgsl */ `fn f() {}` as string;\n';
		expect(findTaggedWgsl(typed, 'src/sketch.ts')).toHaveLength(1);
		expect(findTaggedWgsl('const s = /* wgsl */ `fn f() {}`;\nconst = ;\n', 'a.ts')).toEqual([]);
	});
});

describe('the places of problems', () => {
	it('counts lines from 1 and columns in UTF-16 code units from 1', () => {
		const text = 'ab\n😀x\n';
		expect(placeOf(text, 0)).toEqual({ line: 1, column: 1 });
		expect(placeOf(text, 3)).toEqual({ line: 2, column: 1 });
		expect(placeOf(text, text.indexOf('x'))).toEqual({ line: 2, column: 3 });
	});

	it('puts a caret under the column, past tabs, with the lines around it', () => {
		const text = 'one\ntwo\n\tthree\nfour\nfive\nsix';
		expect(codeFrame(text, 3, 3)).toBe(
			['1 | one', '2 | two', '3 | \tthree', '  | \t ^', '4 | four', '5 | five'].join('\n'),
		);
	});

	it('moves problems in tagged WGSL to their place in the module, and shows the first', () => {
		const code = 'const a = 1;\nconst s = /* wgsl */ `fn f() {\n  let y = 2.0 3.0;\n}`;\n';
		const [tagged] = findTaggedWgsl(code, 'src/sketch.ts');
		if (!tagged) throw new Error('no tagged WGSL');
		const origin = { path: 'src/sketch.ts', ...placeOf(code, tagged.start + 1) };
		const library = { ...problem(2, 5), file: 'null3d::math' };
		const failed: WgslCompile = {
			ok: false,
			problems: [library, problem(1, 4), problem(2, 15, ['webgl2'])],
			builds: ['webgpu', 'webgl2'],
		};
		const error = wgslError(failed, tagged.source, origin, '/project/src/sketch.ts', code);
		expect(error.message.split('\n')).toEqual([
			'null3D could not compile the WGSL:',
			'null3d::math:2:5: expected `;`',
			'src/sketch.ts:2:26: expected `;`',
			'src/sketch.ts:3:15: expected `;` (in the WebGL2 build)',
		]);
		expect(error.loc).toEqual({ file: '/project/src/sketch.ts', line: 2, column: 26 });
		expect(error.frame).toContain(
			'2 | const s = /* wgsl */ `fn f() {\n  |                          ^',
		);
	});

	it('refuses a substitution at its place, after a character of two code units', async () => {
		const code = `const a = 1;\nconst s = /* wgsl */ \`😀 ${SUBSTITUTION}\`;\n`;
		const result = await compileTaggedWgsl(code, '/project/src/sketch.ts', 'src/sketch.ts');
		if (!('error' in result)) throw new Error('the substitution passed');
		const at = placeOf(code, code.indexOf(SUBSTITUTION));
		expect(at).toEqual({ line: 2, column: 26 });
		expect(result.error.message).toContain('\nsrc/sketch.ts:2:26: a template literal that');
		expect(result.error.loc).toEqual({ file: '/project/src/sketch.ts', ...at });
	});

	it('counts the columns of problems in characters, as the compiler does', () => {
		const source = 'fn 😀() {}\nfn f() {}\n';
		const origin = { path: 'src/sketch.ts', line: 1, column: 1 };
		const failed: WgslCompile = { ok: false, problems: [problem(1, 4)], builds: ['webgpu'] };
		const error = wgslError(failed, source, origin, '/project/src/sketch.ts', source);
		expect(error.loc.column).toBe(4);
		const after = wgslError({ ...failed, problems: [problem(1, 5)] }, source, origin, 'x', source);
		expect(after.loc.column).toBe(6);
	});
});

/** The compiled WGSL of a compile that should pass, or the failure's message. */
function passed(result: WgslCompile) {
	if (!result.ok) throw new Error(result.problems.map((p) => p.message).join('\n'));
	return result.shader;
}

/** The compiled whole shader. */
function compiled(result: WgslCompile): CompiledShader {
	const shader = passed(result);
	if (shader.kind !== 'shader') throw new Error('the WGSL compiled as a custom material');
	return shader;
}

/** The compiled custom material. */
function material(result: WgslCompile): CompiledMaterial {
	const shader = passed(result);
	if (shader.kind !== 'material') throw new Error('the WGSL compiled as a whole shader');
	return shader;
}

/** A surface function that stripes the standard look by the first texture coordinates. */
const SURFACE = `#import null3d::math::{square}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.roughness = square(fract(input.uv.x * 4.0));
    return s;
}
`;

/** The message of a compile that should fail. */
function failure(result: WgslCompile): ShaderProblem {
	if (result.ok) throw new Error('the WGSL compiled, but it should fail');
	expect(result.problems).toHaveLength(1);
	return result.problems[0] as ShaderProblem;
}

describe.skipIf(!ENABLED)('compileWgsl', () => {
	it('builds WGSL for WebGPU and GLSL for WebGL2 with the WEBGL2 shader def', async () => {
		const shader = compiled(await compileWgsl('src/glow.wgsl', SHADER, HINT));
		expect(shader.webgpu.glsl).toBeNull();
		expect(shader.webgpu.wgsl?.source).toContain('fn square(x: f32) -> f32');
		expect(shader.webgpu.wgsl?.source).toContain('square(0.5f)');
		expect(shader.webgpu.wgsl?.pipelines).toEqual({
			fs_main: { vertex: 'vs_main', fragment: 'fs_main' },
		});
		const program = shader.webgl2?.glsl?.fs_main;
		expect(shader.webgl2?.wgsl).toBeNull();
		expect(program?.vertex.source.split('\n')[0]).toBe('#version 300 es');
		expect(program?.fragment.source).toContain('square(0.25)');
	});

	it('makes one pipeline for each fragment entry point, and none for compute alone', async () => {
		const two = `${SHADER}\n@fragment\nfn fs_red() -> @location(0) vec4f {\n    return vec4f(1.0, 0.0, 0.0, 1.0);\n}\n`;
		expect(
			Object.keys(compiled(await compileWgsl('a.wgsl', two, HINT)).webgl2?.glsl ?? {}),
		).toEqual(['fs_main', 'fs_red']);
		const compute =
			'@compute @workgroup_size(64)\nfn main(@builtin(global_invocation_id) id: vec3u) {\n}\n';
		const shader = compiled(await compileWgsl('a.wgsl', compute, HINT));
		expect(shader.webgl2).toBeNull();
		expect(shader.webgpu.wgsl?.source).toContain('@compute @workgroup_size(64, 1, 1)');
	});

	it('explains WGSL whose entry points make no render pipeline', async () => {
		const none = failure(
			await compileWgsl('a.wgsl', 'fn helper() -> f32 {\n    return 1.0;\n}\n', HINT),
		);
		expect([none.line, none.column]).toEqual([1, 1]);
		expect(none.message).toStartWith(
			'the WGSL has no entry point and no function of a custom material, effect or sky layer.',
		);
		expect(none.message).toEndWith(' HINT');
		const twice = SHADER.replace(
			'@fragment',
			'@vertex\nfn vs_other() -> @builtin(position) vec4f {\n    return vec4f(0.0);\n}\n\n@fragment',
		);
		const second = failure(await compileWgsl('a.wgsl', twice, HINT));
		expect([second.line, second.column]).toEqual([8, 1]);
		expect(second.message).toContain('more than one `@vertex` entry point');
		const alone = SHADER.slice(0, SHADER.indexOf('@fragment'));
		expect(failure(await compileWgsl('a.wgsl', alone, HINT)).message).toContain(
			'no `@fragment` one',
		);
	});

	it('builds an effect into the effect template, with its uniforms and depth read', async () => {
		const effect = /* wgsl */ `struct Uniforms { amount: f32, tint: vec3f }

fn effect(input: EffectInput) -> vec4f {
    let fade = clamp(effectDistance(input.uv) * 0.01, 0.0, 1.0);
    return vec4f(mix(input.color.rgb, uniforms.tint, fade * uniforms.amount), input.color.a);
}
`;
		const result = await compileWgsl('src/fog.wgsl', effect, HINT);
		if (!result.ok) throw new Error(JSON.stringify(result.problems));
		const built = result.shader;
		if (built.kind !== 'effect') throw new Error(`a ${built.kind}`);
		expect(built.uniforms.map((u) => [u.name, u.type, u.offset])).toEqual([
			['amount', 'f32', 0],
			['tint', 'vec3f', 4],
		]);
		expect(built.depth).toBe(true);
		expect(Object.keys(built.variants).sort()).toEqual([
			'webgl2',
			'webgpu',
			'webgpu_depth_multisampled',
		]);
		expect(built.variants.webgl2?.glsl?.main?.fragment.source).toContain('#version 300 es');
	});

	it("stops a script at the line of a bad effect's problem in the script", async () => {
		const code = [
			"import { defineSketch } from '@null3d/engine';",
			'',
			'const fade = /* wgsl */ `',
			'fn effect(input: EffectInput) -> vec4f {',
			'    return input.color * strength;',
			'}',
			'`;',
			'',
		].join('\n');
		const result = await compileTaggedWgsl(code, '/project/src/sketch.ts', 'src/sketch.ts');
		if (!('error' in result)) throw new Error('the bad effect compiled');
		expect(result.error.loc).toEqual({ file: '/project/src/sketch.ts', line: 5, column: 26 });
		expect(result.error.message).toContain('src/sketch.ts:5:26:');
	});

	it('builds a tone curve into the final pass, and names a bad effect line', async () => {
		const curve = 'fn toneCurve(color: vec3f) -> vec3f {\n    return color / (1.0 + color);\n}\n';
		const result = await compileWgsl('src/curve.wgsl', curve, HINT);
		if (!result.ok) throw new Error(JSON.stringify(result.problems));
		expect(result.shader.kind).toBe('toneCurve');
		const bad = 'fn effect(input: EffectInput) -> vec4f {\n    return input.color * missing;\n}\n';
		const problem = failure(await compileWgsl('src/bad.wgsl', bad, HINT));
		expect([problem.file, problem.line]).toEqual(['src/bad.wgsl', 2]);
	});

	it('builds a sky layer into every variant of the sky-layer template', async () => {
		const wgsl =
			'fn skyLayer(input: SkyLayerInput) -> SkyLayer {\n    return SkyLayer(vec3f(input.clouds.x), 1.0);\n}\n';
		const result = await compileWgsl('src/aurora.wgsl', wgsl, HINT);
		if (!result.ok) throw new Error(JSON.stringify(result.problems));
		expect(result.shader.kind).toBe('skyLayer');
		if (result.shader.kind !== 'skyLayer') throw new Error('not a sky layer');
		expect(Object.keys(result.shader.variants).sort()).toEqual([
			'webgl2',
			'webgl2_tone_map',
			'webgpu',
			'webgpu_tone_map',
		]);
		expect(result.shader.variants.webgpu?.wgsl?.source).toContain('skyLayer');
		// The same WGSL builds into the shader that fills the sky map's cube faces, which makes the
		// reflections and the light that the scene takes from them.
		expect(Object.keys(result.shader.map).sort()).toEqual(['webgl2', 'webgpu']);
		expect(result.shader.map.webgpu?.wgsl?.source).toContain('fn skyLayer');
		// A layer with uniforms is refused: its values come from the template's own block.
		const bad =
			'struct Uniforms { tint: vec3f }\nfn skyLayer(input: SkyLayerInput) -> SkyLayer {\n    return SkyLayer(vec3f(0.0), 0.0);\n}\n';
		const problem = failure(await compileWgsl('src/bad.wgsl', bad, HINT));
		expect([problem.file, problem.line]).toEqual(['src/bad.wgsl', 1]);
		expect(problem.message).toContain('takes no `struct Uniforms`');
	});

	it('builds a surface function into every variant of the standard material', async () => {
		const built = material(await compileWgsl('src/stripes.wgsl', SURFACE, HINT));
		expect(built.functions).toEqual(['surface']);
		// Each build has a twin that skins, for skinned meshes, and each build has a twin that reads
		// the row values of instance batches. Each also has a twin that fades between levels and at
		// a distance band's edge, which a custom material's levels take (D-420), so no build does its
		// math at half precision: the material's sets of builds (material-builds.ts) are not split by
		// the half bit.
		const plain = [
			'webgl2',
			'webgl2_alpha_mask',
			'webgl2_alpha_mask_receive_shadows',
			'webgl2_draw_index',
			'webgl2_draw_index_alpha_mask',
			'webgl2_draw_index_alpha_mask_receive_shadows',
			'webgl2_draw_index_receive_shadows',
			'webgl2_draw_index_tone_map',
			'webgl2_draw_index_tone_map_alpha_mask',
			'webgl2_draw_index_tone_map_alpha_mask_receive_shadows',
			'webgl2_draw_index_tone_map_receive_shadows',
			'webgl2_draw_index_tone_map_vertex_color',
			'webgl2_draw_index_tone_map_vertex_color_alpha_mask',
			'webgl2_draw_index_tone_map_vertex_color_alpha_mask_receive_shadows',
			'webgl2_draw_index_tone_map_vertex_color_receive_shadows',
			'webgl2_draw_index_vertex_color',
			'webgl2_draw_index_vertex_color_alpha_mask',
			'webgl2_draw_index_vertex_color_alpha_mask_receive_shadows',
			'webgl2_draw_index_vertex_color_receive_shadows',
			'webgl2_receive_shadows',
			'webgl2_tone_map',
			'webgl2_tone_map_alpha_mask',
			'webgl2_tone_map_alpha_mask_receive_shadows',
			'webgl2_tone_map_receive_shadows',
			'webgl2_tone_map_vertex_color',
			'webgl2_tone_map_vertex_color_alpha_mask',
			'webgl2_tone_map_vertex_color_alpha_mask_receive_shadows',
			'webgl2_tone_map_vertex_color_receive_shadows',
			'webgl2_vertex_color',
			'webgl2_vertex_color_alpha_mask',
			'webgl2_vertex_color_alpha_mask_receive_shadows',
			'webgl2_vertex_color_receive_shadows',
			'webgpu',
			'webgpu_alpha_mask',
			'webgpu_alpha_mask_receive_shadows',
			'webgpu_receive_shadows',
			'webgpu_tone_map',
			'webgpu_tone_map_alpha_mask',
			'webgpu_tone_map_alpha_mask_receive_shadows',
			'webgpu_tone_map_receive_shadows',
			'webgpu_tone_map_vertex_color',
			'webgpu_tone_map_vertex_color_alpha_mask',
			'webgpu_tone_map_vertex_color_alpha_mask_receive_shadows',
			'webgpu_tone_map_vertex_color_receive_shadows',
			'webgpu_vertex_color',
			'webgpu_vertex_color_alpha_mask',
			'webgpu_vertex_color_alpha_mask_receive_shadows',
			'webgpu_vertex_color_receive_shadows',
		];
		const skinned = plain.map((name) => `${name}_skin`);
		const rowValued = plain.map((name) => `${name}_row_values`);
		const faded = plain.map((name) => `${name}_lod_fade`);
		const fadedRowValued = plain.map((name) => `${name}_lod_fade_row_values`);
		expect(Object.keys(built.variants).sort()).toEqual(
			[...plain, ...skinned, ...rowValued, ...faded, ...fadedRowValued].sort(),
		);
		const webgpu = built.variants.webgpu;
		expect(webgpu?.wgsl?.source).toMatch(/fn surface\(\w+: SurfaceInput\) -> Surface/);
		expect(webgpu?.wgsl?.pipelines).toEqual({
			main: { vertex: 'vs', fragment: 'fs' },
			// The depth prepass writes the bounce light's surface term with its own fragment.
			mask: { vertex: 'vs', fragment: 'fs_mask' },
		});
		expect(built.variants.webgl2?.glsl?.main?.fragment.source).toContain('#version 300 es');
	});

	it('gives the place of each uniform that struct Uniforms declares', async () => {
		const tinted = `struct Uniforms { strength: f32, tint: vec3f }\n\n${SURFACE.replace(
			'return s;',
			's.baseColor = material.tint * material.strength;\n    return s;',
		)}`;
		const built = material(await compileWgsl('src/tinted.wgsl', tinted, HINT));
		expect(built.uniforms).toEqual([
			{ name: 'strength', type: 'f32', offset: 0 },
			{ name: 'tint', type: 'vec3f', offset: 4 },
		]);
		expect(material(await compileWgsl('src/stripes.wgsl', SURFACE, HINT)).uniforms).toEqual([]);
	});

	// A source that the compiler has not built before builds every variant, which takes longer than
	// the default timeout on a busy machine.
	it(
		'lists a texture array, whose layer the shader picks',
		async () => {
			const facades = `var facades: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor *= textureSampleLevel(facades, facadesSampler, input.uv, 2, 0.0).rgb;
    return s;
}
`;
			const built = material(await compileWgsl('src/facades.wgsl', facades, HINT));
			expect(built.textures).toEqual([{ name: 'facades', offset: 31, array: true }]);
		},
		scaledBudget(60_000),
	);

	it('builds a vertex offset alone as a custom material', async () => {
		const wave =
			'fn vertexOffset(input: VertexInput) -> vec3f {\n    return input.normal * sin(input.uv.x);\n}\n';
		const built = material(await compileWgsl('src/wave.wgsl', wave, HINT));
		expect(built.functions).toEqual(['vertexOffset']);
		expect(built.variants.webgpu?.wgsl?.source).toContain('fn vertexOffset(');
	});

	it('builds a lobe alone as a custom material', async () => {
		const sparkle =
			'fn lobe(input: LobeInput) -> vec3f {\n    return input.specular * input.values.z;\n}\n';
		const built = material(await compileWgsl('src/sparkle.wgsl', sparkle, HINT));
		expect(built.functions).toEqual(['lobe']);
		expect(built.variants.webgpu?.wgsl?.source).toContain('fn lobe(');
	});

	it('builds a shadow coverage alone as a custom material', async () => {
		const card =
			'fn coverage(input: SurfaceInput) -> f32 {\n    return step(0.5, input.uv.x);\n}\n';
		const built = material(await compileWgsl('src/card.wgsl', card, HINT));
		expect(built.functions).toEqual(['coverage']);
		// The shadow caster's builds run the function; the shading builds never call it, so the
		// compiler leaves it out of them.
		expect(JSON.stringify(built.variants)).toContain('fn coverage(');
	});

	it('builds a mesh shader of its own as a full shader of a custom material', async () => {
		const full = `#import null3d::mesh::{InstanceIn, clip_position, find_instance, finish}

@vertex
fn vs(@location(0) position: vec3f, @location(2) uv: vec2f, i: InstanceIn) -> @builtin(position) vec4f {
    return clip_position(find_instance(i), position + vec3f(uv, 0.0));
}

@fragment
fn fs(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    return finish(vec3f(0.5), pixel.xy);
}
`;
		const built = material(await compileWgsl('src/full.wgsl', full, HINT));
		expect(built.functions).toEqual([]);
		expect(built.locations).toEqual([0, 2]);
		expect(built.baseColor).toBe(false);
		expect(Object.keys(built.variants).sort()).toEqual([
			'webgl2',
			'webgl2_draw_index',
			'webgl2_draw_index_receive_shadows',
			'webgl2_draw_index_tone_map',
			'webgl2_draw_index_tone_map_receive_shadows',
			'webgl2_receive_shadows',
			'webgl2_skinned_draw_index_receive_shadows_skin',
			'webgl2_skinned_draw_index_skin',
			'webgl2_skinned_draw_index_tone_map_receive_shadows_skin',
			'webgl2_skinned_draw_index_tone_map_skin',
			'webgl2_skinned_receive_shadows_skin',
			'webgl2_skinned_skin',
			'webgl2_skinned_tone_map_receive_shadows_skin',
			'webgl2_skinned_tone_map_skin',
			'webgl2_tone_map',
			'webgl2_tone_map_receive_shadows',
			'webgpu',
			'webgpu_receive_shadows',
			'webgpu_tone_map',
			'webgpu_tone_map_receive_shadows',
		]);
		expect(compiled(await compileWgsl('src/glow.wgsl', SHADER, HINT)).kind).toBe('shader');
	});

	it('builds a draw shader as a custom material that reads no vertex buffer', async () => {
		// A draw that makes its vertices from the two indices: the vertex entry point takes no mesh
		// attribute and no InstanceIn, so the material's pipelines declare no vertex buffer.
		const draw = `#import null3d::builtins::{camera, fill_builtins}

@vertex
fn vs(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
    fill_builtins(vec3f(0.0));
    return camera.viewProjection * vec4f(f32(vertex), f32(instance), 0.0, 1.0);
}

@fragment
fn fs() -> @location(0) vec4f {
    return vec4f(1.0);
}
`;
		const built = material(await compileWgsl('src/draw.wgsl', draw, HINT));
		expect(built.meshless).toBe(true);
		expect(built.locations).toEqual([]);
		// A pass's own shader reads the vertex index alone, so it stays a whole shader.
		expect(compiled(await compileWgsl('src/glow.wgsl', SHADER, HINT)).kind).toBe('shader');
	});

	it('places problems of a surface function in its own lines', async () => {
		const broken = SURFACE.replace('4.0));', '4.0)) 2.0;');
		const syntax = failure(await compileWgsl('src/stripes.wgsl', broken, HINT));
		expect(`${syntax.line}:${syntax.column}`).toBe(where(broken, '2.0;'));
		const wrong = SURFACE.replace('-> Surface', '-> vec4f');
		const signature = failure(await compileWgsl('src/stripes.wgsl', wrong, HINT));
		expect([signature.line, signature.column]).toEqual([3, 4]);
		expect(signature.message).toBe(
			'`surface` does not have the signature that the engine calls. Declare it as `fn surface(input: SurfaceInput) -> Surface`.',
		);
		const clash = `${SURFACE}\nfn shade(x: f32) -> f32 {\n    return x;\n}\n`;
		const twice = failure(await compileWgsl('src/stripes.wgsl', clash, HINT));
		expect(twice.line).toBe(9);
		expect(twice.message).toContain('redefinition of `shade`');
	});

	it('names the build that a problem is in', async () => {
		const broken = SHADER.replace('square(0.25)', 'square(0.25) 1.0');
		const result = await compileWgsl('src/glow.wgsl', broken, HINT);
		if (result.ok) throw new Error('the WGSL compiled, but it should fail');
		const error = wgslError(
			result,
			broken,
			{ path: 'src/glow.wgsl', line: 1, column: 1 },
			'x',
			broken,
		);
		expect(error.message).toContain(`src/glow.wgsl:${where(broken, '1.0);\n#else')}: `);
		expect(error.message).toEndWith('(in the WebGL2 build)');
	});

	it("builds a user's compare-exchange with a warning that Safari 27.0 cannot compile it", async () => {
		const claim = `var<workgroup> slots: array<atomic<u32>, 64>;

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) lane: u32) {
    let claim = atomicCompareExchangeWeak(&slots[lane], 0u, 1u);
}
`;
		const result = await compileWgslFile('src/claim.wgsl', 'x', claim);
		if (!('shader' in result)) throw new Error(result.error.message);
		expect(result.warnings).toHaveLength(1);
		const [warning] = result.warnings;
		expect(warning).toStartWith(
			`null3D: src/claim.wgsl:${where(claim, 'atomicCompareExchangeWeak')}: \`atomicCompareExchangeWeak\` does not compile on Safari 27.0`,
		);
		expect(warning).toContain('321006@main');
	});
});

/** A project with a page that starts a sketch, which imports WGSL in both ways. */
const PROJECT = {
	'index.html': '<!doctype html><script type="module" src="./src/page.ts"></script>',
	'src/page.ts': "export const sketch = new URL('./sketch.ts', import.meta.url);\n",
	'src/shaders/glow.wgsl': SHADER,
	'src/sketch.ts': `import glow from './shaders/glow.wgsl';
import text from './shaders/glow.wgsl?raw';

const defineSketch = (setup: () => unknown) => setup;
const note = '/* wgsl */ \`not WGSL\`';

export default defineSketch(() => ({
	glow,
	text,
	note,
	inline: /* wgsl */ \`
@vertex
fn vs_main() -> @builtin(position) vec4f {
    return vec4f(0.0);
}

@fragment
fn fs_main() -> @location(0) vec4f {
    return vec4f(1.0);
}
\`,
}));
`,
	'node_modules/other/index.js': 'export const kept = /* wgsl */ `not WGSL either`;\n',
};

/**
 * A folder that holds the project with some files changed, by its real path: Vite names the
 * files that it resolves by their real paths.
 */
function project(changes: Record<string, string> = {}): string {
	return realpathSync(fixture({ ...PROJECT, ...changes }));
}

/** Builds a project in memory with the plugin, and returns its chunks, or throws its error. */
async function buildProject(
	root: string,
	options: Null3dPluginOptions = {},
): Promise<Rollup.OutputChunk[]> {
	const result = await build({
		root,
		configFile: false,
		logLevel: 'silent',
		plugins: [null3d(options)],
		build: { write: false },
	});
	const outputs = Array.isArray(result) ? result : [result];
	return outputs.flatMap((output) =>
		'output' in output ? output.output.filter((file) => file.type === 'chunk') : [],
	);
}

/** The name of a file of custom shader builds that a build writes, with its kind, path and bits. */
const BUILD_SET = /^((?:material|effect|curve)-(?:wgsl|glsl)-\d+)-[0-9a-f]{16}\.js$/;

/**
 * Builds a project with the plugin into its `dist` folder. Returns the folder, the files of the
 * bundle, and the files of custom shader builds that the build wrote beside the bundle, by name.
 */
async function buildToDisk(
	root: string,
	options: Null3dPluginOptions = {},
): Promise<{ outDir: string; files: (Rollup.OutputChunk | Rollup.OutputAsset)[]; sets: string[] }> {
	const outDir = join(root, 'dist');
	const result = await build({
		root,
		configFile: false,
		logLevel: 'silent',
		plugins: [null3d(options)],
		build: { outDir },
	});
	const files = (Array.isArray(result) ? result : [result]).flatMap((output) =>
		'output' in output ? output.output : [],
	);
	const sets = readdirSync(join(outDir, 'assets')).filter((name) => BUILD_SET.test(name));
	return { outDir, files, sets };
}

/** The error that a build of a project throws, with the plugin's fields. */
async function buildError(
	root: string,
	options: Null3dPluginOptions = {},
): Promise<{ message: string; loc?: unknown; frame?: string }> {
	try {
		await buildProject(root, options);
	} catch (error) {
		const { errors } = error as {
			errors?: { message: string; loc?: unknown; frame?: string }[];
		};
		return errors?.[0] ?? (error as { message: string });
	}
	throw new Error('the build passed, but it should fail');
}

/** The sketch of the project, with its tagged WGSL broken at a known place. */
const BROKEN_SKETCH = PROJECT['src/sketch.ts'].replace('vec4f(1.0);', 'vec4f(1.0) 2.0;');

describe.skipIf(!ENABLED)('the plugin with WGSL in a project', () => {
	it('compiles the WGSL of a sketch in a production build', async () => {
		const chunks = await buildProject(project());
		const sketch = chunks.find((chunk) => chunk.facadeModuleId?.endsWith('src/sketch.ts'));
		expect(sketch?.code).toContain('#version 300 es');
		expect(sketch?.code).toContain('fn square(x: f32) -> f32');
		expect(sketch?.code).toContain('#import null3d::math');
		expect(sketch?.code).toContain('/* wgsl */ `not WGSL`');
		expect(sketch?.code).not.toContain(
			'fn vs_main() -> @builtin(position) vec4f {\\n    return vec4f(0.0);\\n}\\n\\n@fragment',
		);
	});

	it('writes the types of each WGSL file that a module imports beside it', async () => {
		const root = project();
		await buildProject(root);
		const declaration = readFileSync(join(root, 'src/shaders/glow.wgsl.d.ts'), 'utf8');
		expect(declaration).toContain('declare const shader: CompiledShader;');
		const off = project();
		await buildProject(off, { wgslDeclarations: false });
		expect(existsSync(join(off, 'src/shaders/glow.wgsl.d.ts'))).toBe(false);
	});

	it('stops a production build at the line and column of tagged WGSL', async () => {
		const root = project({ 'src/sketch.ts': BROKEN_SKETCH });
		const error = await buildError(root);
		const at = where(BROKEN_SKETCH, '2.0;');
		expect(error.message).toContain(`null3D could not compile the WGSL:\nsrc/sketch.ts:${at}: `);
		expect(error.loc).toEqual({ file: join(root, 'src/sketch.ts'), line: 19, column: 23 });
		expect(at).toBe('19:23');
	});

	it('stops a production build at the line and column of a WGSL file', async () => {
		const broken = SHADER.replace('square(0.5)', 'square(0.5u)');
		const root = project({ 'src/shaders/glow.wgsl': broken });
		const error = await buildError(root);
		expect(error.message).toContain(`src/shaders/glow.wgsl:${where(broken, 'u));')}: `);
		expect(error.loc).toEqual({ file: join(root, 'src/shaders/glow.wgsl'), line: 13, column: 42 });
	});

	it('refuses a substitution in tagged WGSL', async () => {
		const sketch = PROJECT['src/sketch.ts'].replace('vec4f(1.0);', `vec4f(${SUBSTITUTION});`);
		const error = await buildError(project({ 'src/sketch.ts': sketch }));
		const at = where(sketch, SUBSTITUTION);
		expect(error.message).toContain(`src/sketch.ts:${at}: a template literal`);
	});

	/** The answers of a dev server to a page that asks for the builds `asks`, each as text. */
	async function askWords(server: ViteDevServer, asks: readonly WordAsk[]): Promise<string[]> {
		const http = createHttpServer(server.middlewares).listen(0);
		try {
			const { port } = http.address() as AddressInfo;
			const answer = await fetch(`http://localhost:${port}/@null3d/words`, {
				method: 'POST',
				body: JSON.stringify(asks),
			});
			return ((await answer.json()) as unknown[]).map((build) => JSON.stringify(build));
		} finally {
			http.close();
		}
	}

	/** The id in `code` by which a page asks the dev server for a shader's builds. */
	const wordsId = (code: string) => code.match(/\bwords\W+([\w-]{22})/)?.[1];

	/** What the dev server sends the pages. */
	type HotPayload = { type: string; event?: string; data?: unknown; err?: { message: string } };

	/**
	 * The cache folder that the projects of `hotServer` share, so WGSL that several tests load
	 * compiles once. An entry is keyed by all that decides its shader, so no test reads another's.
	 */
	const hotCache = ENABLED ? fixture({}) : '';

	/**
	 * A dev server of a project with `files`, and `change`, which changes a file and returns what the
	 * dev server sent the pages about it. `sent` holds the last of it. The project lists the shared
	 * modules of `modules`, and the server runs in Vite's mode `mode`.
	 */
	async function hotServer(
		files: Record<string, string>,
		modules: readonly string[] = [],
		mode = 'development',
	) {
		const root = project(files);
		symlinkSync(hotCache, join(root, 'node_modules/.cache'));
		const server = await createServer({
			root,
			mode,
			configFile: false,
			logLevel: 'silent',
			plugins: [null3d({ wgslDeclarations: false, shaders: { modules } })],
			server: { middlewareMode: true, watch: null },
		});
		const sent: HotPayload[] = [];
		server.environments.client.hot.send = (payload: unknown) => sent.push(payload as HotPayload);
		const change = async (path: string, text: string) => {
			writeFileSync(join(root, path), text);
			sent.length = 0;
			server.watcher.emit('change', join(root, path));
			for (let k = 0; k < 800 && sent.length === 0; k++) await Bun.sleep(25);
			return sent.slice();
		};
		return { root, server, change, sent };
	}

	/** A custom material's surface function. */
	const surface =
		'fn surface(input: SurfaceInput) -> Surface {\n    return defaultSurface(input);\n}\n';
	/** `wgsl` with one statement more. */
	const brighter = (wgsl: string) =>
		wgsl.replace('return', 'var t = defaultSurface(input);\n    return');
	/** A script whose tagged literal holds `wgsl`. */
	const script = (wgsl: string) => `const tint = /* wgsl */ \`${wgsl}\`;\nexport default tint;\n`;

	it(
		'sends changed WGSL to the pages of the dev server without a reload',
		async () => {
			// The literal's WGSL compiles to another shader than the file's, so each has a template of
			// its own.
			const other = surface.replace(
				'return defaultSurface(input);',
				'var s = defaultSurface(input);\n    s.emissive = vec3f(1.0, 0.5, 0.0);\n    return s;',
			);
			const sketch = script(other);
			const { server, change } = await hotServer({
				'src/tint.wgsl': surface,
				'src/tint.ts': sketch,
			});
			try {
				const file = await server.transformRequest('/src/tint.wgsl');
				// The key of the hot updates follows the shader's packed records, which hold no build. The
				// page asks the server for each one that it draws with.
				expect(file?.code).toMatch(/, ?"src\/tint\.wgsl"\)/);
				const literal = await server.transformRequest('/src/tint.ts');
				expect(literal?.code).toMatch(/, ?"src\/tint\.ts#0"\)/);
				for (const code of [file?.code, literal?.code]) {
					expect(code).toContain('/@null3d/words#');
					expect(code).not.toContain('virtual:null3d/builds/material');
					expect(code).not.toContain('@fragment');
				}

				const [update] = await change('src/tint.wgsl', brighter(surface));
				expect(update?.type).toBe('custom');
				expect(update?.event).toBe(WGSL_UPDATE_EVENT);
				const updates = (data: unknown) =>
					(data as { updates: { key: string; shader: CompiledMaterial }[] }).updates.map(
						({ key, shader }) => [key, shader.kind],
					);
				expect(updates(update?.data)).toEqual([['src/tint.wgsl', 'material']]);
				const [literalUpdate] = await change('src/tint.ts', script(brighter(other)));
				expect(updates(literalUpdate?.data)).toEqual([['src/tint.ts#0', 'material']]);

				const [error] = await change(
					'src/tint.wgsl',
					brighter(surface).replace('input);', 'input) 2.0;'),
				);
				expect(error?.type).toBe('error');
				expect(error?.err?.message).toContain(
					'null3D could not compile the WGSL:\nsrc/tint.wgsl:2:',
				);
				// Code that changes outside the WGSL runs again, so Vite updates or reloads the page.
				const moved = await change('src/tint.ts', `${sketch}export const more = 1;\n`);
				expect(moved.some(({ type }) => type === 'custom')).toBe(false);
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	it(
		'sends an edit of a WGSL file that two modules import to the pages without a reload',
		async () => {
			// The file is one place, whatever imports it, so every material made from it takes the
			// edit.
			const importer = "import tint from './tint.wgsl';\nexport default tint;\n";
			const { server, change } = await hotServer({
				'src/tint.wgsl': surface,
				'src/a.ts': importer,
				'src/b.ts': importer,
			});
			try {
				await server.transformRequest('/src/a.ts');
				await server.transformRequest('/src/b.ts');
				await server.transformRequest('/src/tint.wgsl');
				const [update] = await change('src/tint.wgsl', brighter(surface));
				expect(update?.type).toBe('custom');
				const sent = update?.data as { updates: { key: string }[] } | undefined;
				expect(sent?.updates.map(({ key }) => key)).toEqual(['src/tint.wgsl']);
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	it(
		'reloads the page for an edit of WGSL that another place holds too',
		async () => {
			// Equal WGSL shares one template, so a swap of the file's WGSL would change the materials of
			// the literal too.
			const { server, change } = await hotServer({
				'src/tint.wgsl': surface,
				'src/tint.ts': script(surface),
			});
			try {
				await server.transformRequest('/src/tint.wgsl');
				await server.transformRequest('/src/tint.ts');
				const sent = await change('src/tint.wgsl', brighter(surface));
				expect(sent[0]?.type).toBe('full-reload');
				expect(sent.some(({ type }) => type === 'custom')).toBe(false);
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	/** The two places that hold WGSL that the dev server updates: a file, and a script's literal. */
	const quickSaveSources = [
		{ name: 'a WGSL file', path: 'src/tint.wgsl', text: (wgsl: string) => wgsl },
		{
			name: "a script's tagged WGSL",
			path: 'src/tint.ts',
			text: (wgsl: string) => `const tint = /* wgsl */ \`${wgsl}\`;\nexport default tint;\n`,
		},
	];

	for (const source of quickSaveSources)
		it(
			`sends the last of two quick saves of ${source.name} to the pages`,
			async () => {
				const surface = (green: string) =>
					source.text(
						`fn surface(input: SurfaceInput) -> Surface {\n    var s = defaultSurface(input);\n    s.emissive = vec3f(1.0, ${green}, 0.0);\n    return s;\n}\n`,
					);
				const root = project({ [source.path]: surface('0.100001') });
				const file = join(root, source.path);
				let finished = 0;
				/** A save that the next hot update makes just after the null3D plugin reads the file. */
				let saveAfterRead: string | undefined;
				const server = await createServer({
					root,
					configFile: false,
					logLevel: 'silent',
					plugins: [
						{
							name: 'save-after-read',
							enforce: 'pre',
							hotUpdate(options) {
								const text = saveAfterRead;
								if (this.environment.name !== 'client' || text === undefined) return;
								saveAfterRead = undefined;
								const { read } = options;
								options.read = async () => {
									const first = await read();
									writeFileSync(file, text);
									return first;
								};
							},
						},
						null3d({ wgslDeclarations: false }),
						// Runs after the null3D plugin's step of each hot update, so it counts the finished
						// ones.
						{
							name: 'finished-updates',
							hotUpdate() {
								if (this.environment.name === 'client') finished++;
							},
						},
					],
					// The test reports each save that the watcher reports, so the timing of this machine's
					// file events cannot hide a dropped one.
					server: { middlewareMode: true, watch: null },
				});
				const sent: string[] = [];
				server.environments.client.hot.send = (payload: unknown) => {
					sent.push(JSON.stringify(payload));
				};
				let changes = 0;
				server.watcher.on('change', () => changes++);
				/**
				 * The green value of the WGSL that the pages run: the last that the dev server sent, or
				 * the one that they loaded. A page gets the text of a build when it asks for it.
				 */
				const shown = async () => {
					const update = sent.findLast((payload) => payload.includes(WGSL_UPDATE_EVENT));
					const id = wordsId(update ?? '');
					if (id === undefined) return '0.100001';
					const [answer] = await askWords(server, [{ id, target: 'wgsl', word: 0 }]);
					return answer?.match(/vec3<f32>\(1f, (0\.\d{6})f/)?.[1];
				};
				/** Saves the file, and reports the save as the watcher does. */
				const save = (green: string) => {
					writeFileSync(file, surface(green));
					server.watcher.emit('change', file);
				};
				/** Waits until every hot update has finished and no change has come for a while. */
				const settled = async () => {
					let quiet = 0;
					for (let k = 0; k < 2400 && quiet < 20; k++) {
						const before = changes;
						await Bun.sleep(25);
						quiet = changes === before && finished === changes ? quiet + 1 : 0;
					}
					return shown();
				};
				try {
					await server.transformRequest(`/${source.path}`);
					// A new WGSL compiles slowly and a WGSL compiled before returns from the cache, so the
					// update of a later save can finish first. The earlier one must not follow it. Here the
					// later save puts back the WGSL that the pages loaded.
					save('0.400001');
					await Bun.sleep(100);
					save('0.100001');
					expect(await settled()).toBe('0.100001');
					// Vite's watcher drops a change of a file within a short window after the last one it
					// reported, so a second save soon after the first gives no event of its own. An editor
					// that formats on save makes such a save, and so does a fix saved as soon as the
					// overlay shows. Here the second save comes once the plugin has read the first, with no
					// event.
					saveAfterRead = surface('0.300001');
					save('0.200001');
					expect(await settled()).toBe('0.300001');
				} finally {
					await server.close();
				}
			},
			scaledBudget(120_000),
		);

	it(
		"puts a custom material's builds in files by device, which the offline list starts with",
		async () => {
			const surface =
				'fn surface(input: SurfaceInput) -> Surface {\n    return defaultSurface(input);\n}\n';
			const sketch = `${PROJECT['src/sketch.ts']}export const tint = /* wgsl */ \`${surface}\`;\n`;
			const { outDir, files, sets } = await buildToDisk(project({ 'src/sketch.ts': sketch }), {
				wgslDeclarations: false,
			});
			// 4 sets for WebGPU and 8 for WebGL2: each value of the bits a device fixes, with skinning or not.
			expect(sets.map((name) => name.match(/material-(\w+-\d+)-/)?.[1]).sort()).toEqual(
				[
					'glsl-0',
					'glsl-1',
					'glsl-2',
					'glsl-3',
					'glsl-64',
					'glsl-65',
					'glsl-66',
					'glsl-67',
					'wgsl-0',
					'wgsl-2',
					'wgsl-64',
					'wgsl-66',
				].sort(),
			);
			// The bundler never takes a set in: the build writes each one beside the bundle.
			expect(files.some((file) => /material-(?:wgsl|glsl)-\d+-/.test(file.fileName))).toBe(false);
			const sketchChunk = files.find(
				(file): file is Rollup.OutputChunk =>
					file.type === 'chunk' && (file.facadeModuleId?.endsWith('src/sketch.ts') ?? false),
			);
			// The sketch keeps the whole shader's builds, and none of the material's.
			expect(sketchChunk?.code).not.toContain('fn surface(input: SurfaceInput)');
			// It imports each set from the set's place in the output, as seen from its own.
			const from = dirname(join(outDir, sketchChunk?.fileName ?? ''));
			const addresses = [
				...(sketchChunk?.code ?? '').matchAll(/["'`](\.{1,2}\/[^"'`]*material-[^"'`]+\.js)["'`]/g),
			].map((match) => join(from, match[1] ?? ''));
			expect(addresses.sort()).toEqual(sets.map((name) => join(outDir, 'assets', name)).sort());
			// A set is a module of its own, whose records give each build's text back.
			const webgpu = sets.find((name) => name.startsWith('material-wgsl-0-')) ?? '';
			const records = (await import(join(outDir, 'assets', webgpu))).default as Record<
				string,
				ShaderVariant
			>[];
			const builds = Object.values(records[0] ?? {});
			expect(builds.length).toBeGreaterThan(0);
			for (const variant of builds) expect(variant.wgsl?.source).toContain('fn surface(');
			const { start } = JSON.parse(readFileSync(join(outDir, FILES_LIST), 'utf8'));
			for (const name of sets) expect(start).toContain(`assets/${name}`);
		},
		scaledBudget(60_000),
	);

	it(
		'compiles and ships the builds of custom shaders for the listed words alone, with a list',
		async () => {
			const shaders = [
				'fn surface(input: SurfaceInput) -> Surface {\n    return defaultSurface(input);\n}\n',
				'fn effect(input: EffectInput) -> vec4f {\n    return input.color;\n}\n',
				'fn toneCurve(color: vec3f) -> vec3f {\n    return color / (vec3f(1.0) + color);\n}\n',
			];
			const sketch = `${PROJECT['src/sketch.ts']}${shaders
				.map((wgsl, n) => `export const custom${n} = /* wgsl */ \`${wgsl}\`;\n`)
				.join('')}`;
			/** The words of each set file of the project's build with the list `list`, by set. */
			const setsOf = async (list?: string) => {
				const changes: Record<string, string> = { 'src/sketch.ts': sketch };
				if (list !== undefined) changes['list.txt'] = list;
				const { outDir, sets } = await buildToDisk(project(changes), {
					wgslDeclarations: false,
					...(list !== undefined && { shaders: { list: 'list.txt' } }),
				});
				return new Map(
					sets.map((name) => [
						name.match(BUILD_SET)?.[1] ?? '',
						builtWords(readFileSync(join(outDir, 'assets', name), 'utf8')),
					]),
				);
			};
			const whole = await setsOf();
			const listed = new ShaderList('list.txt', [0, SKIN]);
			const narrowed = await setsOf('0x0\n0x40\n');
			const base = await setsOf('0x0\n');
			// Without a list, every set holds builds of words that the list leaves out.
			const wholeWords = [...whole.values()].flat();
			expect(wholeWords.some((word) => !listed.holds(word))).toBe(true);
			expect([...whole.keys()].filter((set) => set.startsWith('curve-'))).toHaveLength(2);
			// With a list, the sets keep the builds of the listed words alone, the skinned ones too.
			const narrowedWords = [...narrowed.values()].flat();
			expect(narrowedWords.every((word) => listed.holds(word))).toBe(true);
			expect(narrowedWords.some((word) => (word & SKIN) !== 0)).toBe(true);
			expect([...narrowed.keys()].sort()).toEqual([...whole.keys()].sort());
			for (const [set, words] of narrowed) {
				const kept = whole.get(set)?.filter((word) => listed.holds(word)) ?? [];
				expect(words.sort()).toEqual(kept.sort());
			}
			// A list without the skinning word leaves the skinned sets with no build, so they go.
			expect([...base.keys()].sort()).toEqual(
				[...whole.keys()].filter((set) => !/-(?:64|65|66|67)$/.test(set)).sort(),
			);
			expect([...base.values()].flat().every((word) => (word & ~DEVICE_BITS) === 0)).toBe(true);
		},
		scaledBudget(180_000),
	);

	it(
		"answers a listed word that only a custom material's builds hold, outside the bundle",
		async () => {
			const surface =
				'fn surface(input: SurfaceInput) -> Surface {\n    return defaultSurface(input);\n}\n';
			/** The project with a shader set whose one device file holds a build of word 0 alone. */
			const listed = (list: string) =>
				project({
					'src/page.ts': `${PROJECT['src/page.ts']}import { start } from '../engine/shaders.ts';\nconsole.log(start());\n`,
					'src/sketch.ts': `${PROJECT['src/sketch.ts']}export const tint = /* wgsl */ \`${surface}\`;\n`,
					'engine/shader-permutations.ts':
						"export const LISTED_PERMUTATIONS: readonly number[] | null = null;\nexport const SHIPPED_GPU_PATHS: readonly ('webgpu' | 'webgl2')[] | null = null;\n",
					'engine/shaders.ts':
						"export const start = () => new URL('./shaders-glsl.js', import.meta.url);\n",
					'engine/shaders-glsl.js':
						'export const SHADERS = { lit: { build_0: { permutation: 0, wgsl: null, glsl: null } } };\n',
					'list.txt': list,
				});
			const options = { wgslDeclarations: false, shaders: { list: 'list.txt' } };
			// Only the custom material holds the skinned builds, and the build counts them.
			const { sets } = await buildToDisk(listed('0x00000000\n0x00000040\n'), options);
			expect(sets.some((name) => name.startsWith('material-wgsl-64-'))).toBe(true);
			// A word that no build holds still fails the build, so the check ran.
			await expect(
				buildToDisk(listed('0x00000000\n0x00000040\n0x40000000\n'), options),
			).rejects.toThrow(/list\.txt names 0x40000000, which no shader build of this project holds/);
		},
		scaledBudget(120_000),
	);

	it(
		'ships the WebGPU builds of each effect, tone curve and sky layer of a build for WebGPU alone',
		async () => {
			// The water add-on's view under water, which reads depth, and a small shader of each kind.
			const under = readFileSync(join(import.meta.dir, '../../water/src/underwater.wgsl'), 'utf8');
			const shaders = {
				under,
				effect: 'fn effect(input: EffectInput) -> vec4f {\n    return input.color;\n}\n',
				curve:
					'fn toneCurve(color: vec3f) -> vec3f {\n    return color / (vec3f(1.0) + color);\n}\n',
				sky: 'fn skyLayer(input: SkyLayerInput) -> SkyLayer {\n    return SkyLayer(vec3f(1.0), 0.5);\n}\n',
			};
			const names = Object.keys(shaders);
			const { outDir, files } = await buildToDisk(
				project({
					...Object.fromEntries(
						Object.entries(shaders).map(([name, wgsl]) => [`src/${name}.wgsl`, wgsl]),
					),
					'src/sketch.ts': `${names.map((name) => `import ${name} from './${name}.wgsl';\n`).join('')}
export const imported = { ${names.join(', ')} };
export const tagged = {
${Object.entries(shaders)
	.map(([name, wgsl]) => `	${name}: /* wgsl */ \`${wgsl.replaceAll('`', '')}\`,\n`)
	.join('')}};
`,
				}),
				{ wgslDeclarations: false, shaders: { gpuPaths: ['webgpu'] } },
			);
			const chunk = files.find(
				(file) =>
					file.type === 'chunk' && (file.facadeModuleId?.endsWith('src/sketch.ts') ?? false),
			);
			const sketch = (await import(join(outDir, chunk?.fileName ?? ''))) as Record<
				'imported' | 'tagged',
				Record<string, CompiledEffect | CompiledToneCurve | CompiledSkyLayer>
			>;
			for (const compiled of [sketch.imported, sketch.tagged]) {
				expect(Object.keys(compiled)).toEqual(names);
				for (const shader of Object.values(compiled)) {
					// The engine takes the variants of a sky layer and the pieces of the others from here.
					const { kind } = shader;
					const groups =
						kind === 'skyLayer'
							? [shader.variants, shader.map]
							: [shader.pieces.group, shader.pieces.fold];
					const builds: (ShaderVariant | ShaderPiece | null)[] = groups.flatMap(Object.values);
					expect(builds.length).toBeGreaterThan(0);
					for (const build of builds) {
						expect(build?.wgsl).toBeTruthy();
						expect(build?.glsl).toBeNull();
					}
				}
			}
		},
		scaledBudget(60_000),
	);

	/** Two shared modules, of which the first imports the second and the engine's library. */
	const SHARED = {
		'shaders/bump.wgsl':
			'#define_import_path site::bump\n#import null3d::math::{square}\n#import site::noise::{grain}\nfn height(p: vec2f) -> f32 {\n    return square(grain(p)) * 0.625;\n}\n',
		'shaders/noise.wgsl':
			'#define_import_path site::noise\nfn grain(p: vec2f) -> f32 {\n    return fract(p.x * 91.375);\n}\n',
	};
	const MODULES = ['shaders/bump.wgsl', 'shaders/noise.wgsl'];
	/** Custom WGSL of each kind that calls the first shared module. */
	const SHARING = {
		material:
			'#import site::bump::{height}\nfn surface(input: SurfaceInput) -> Surface {\n    var s = defaultSurface(input);\n    s.roughness = height(input.uv);\n    return s;\n}\n',
		effect:
			'#import site::bump::{height}\nfn effect(input: EffectInput) -> vec4f {\n    return input.color * height(input.uv);\n}\n',
		curve:
			'#import site::bump::{height}\nfn toneCurve(color: vec3f) -> vec3f {\n    return color * height(color.xy);\n}\n',
		sky: '#import site::bump::{height}\nfn skyLayer(input: SkyLayerInput) -> SkyLayer {\n    return SkyLayer(vec3f(height(input.direction.xy)), 0.5);\n}\n',
		whole:
			'#import site::bump\n@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n    return vec4f(f32(i));\n}\n@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {\n    return vec4f(bump::height(at.xy));\n}\n',
	};

	it(
		'builds each kind of custom WGSL with a shared module for both GPU paths',
		async () => {
			const names = Object.keys(SHARING);
			const root = project({
				...SHARED,
				...Object.fromEntries(
					Object.entries(SHARING).map(([name, wgsl]) => [`src/${name}.wgsl`, wgsl]),
				),
				'src/sketch.ts': `${names.map((name) => `import ${name} from './${name}.wgsl';\n`).join('')}import text from '../shaders/noise.wgsl?raw';
export const tagged = /* wgsl */ \`${SHARING.whole}\`;
export const shaders = { ${names.join(', ')} };
export { text };
`,
			});
			const server = await createServer({
				root,
				configFile: false,
				logLevel: 'silent',
				plugins: [null3d({ shaders: { modules: MODULES } })],
				server: { middlewareMode: true, hmr: false, watch: null },
			});
			try {
				for (const name of [...names.map((name) => `${name}.wgsl`), 'sketch.ts']) {
					const { code = '' } = (await server.transformRequest(`/src/${name}`)) ?? {};
					const sets = [...code.matchAll(/virtual:null3d\/builds\/([\w-]+)/g)];
					const texts = [code];
					for (const [address] of sets)
						texts.push((await server.transformRequest(address))?.code ?? '');
					// A material's builds come when a page asks for them.
					const id = wordsId(code);
					if (id !== undefined) {
						const asks = (['wgsl', 'glsl'] as const).map((target) => ({ id, target, word: 0 }));
						texts.push(...(await askWords(server, asks)));
					}
					const all = texts.join('\n');
					// The WGSL writes the number with its type, and the GLSL without one.
					expect([name, /91\.375f/.test(all)]).toEqual([name, true]);
					expect([name, /91\.375(?!f)/.test(all)]).toEqual([name, true]);
				}
				const raw = await server.transformRequest('/shaders/noise.wgsl?raw');
				expect(raw?.code).toContain('#define_import_path site::noise');
			} finally {
				await server.close();
			}
			expect(existsSync(join(root, 'src/material.wgsl.d.ts'))).toBe(true);
			expect(existsSync(join(root, 'shaders/noise.wgsl.d.ts'))).toBe(false);
		},
		scaledBudget(120_000),
	);

	it(
		"stops a build at a shared module's own file, line and column",
		async () => {
			const noise = (text: string) => ({ 'shaders/noise.wgsl': text });
			const lines = SHARED['shaders/noise.wgsl'].split('\n');
			/** The second module with its line `line` in place of the one it has. */
			const line = (number: number, text: string) =>
				noise(lines.map((old, k) => (k === number - 1 ? text : old)).join('\n'));
			const cases: [string, Record<string, string>, string, string][] = [
				['no import path', line(1, ''), 'shaders/noise.wgsl:1:1', 'has no import path'],
				[
					'a reserved path',
					line(1, '#define_import_path null3d::noise'),
					'shaders/noise.wgsl:1:1',
					'is reserved',
				],
				[
					'a repeated path',
					line(1, '#define_import_path site::bump'),
					'shaders/noise.wgsl:1:1',
					'is also the import path of shaders/bump.wgsl',
				],
				[
					'a cycle',
					line(3, '    #import site::bump\n    return bump::height(p);'),
					'shaders/bump.wgsl:3:15',
					'site::bump -> site::noise -> site::bump',
				],
				[
					'an unknown import',
					line(3, '    #import site::gone\n    return gone::g(p);'),
					'shaders/noise.wgsl:3:19',
					'no module has the import path `site::gone`',
				],
				['a fault', line(3, '    return lost(p);'), 'shaders/noise.wgsl:3:12', 'lost'],
				[
					'a feature that is not portable',
					line(3, '    /* \u{1F30A} */ return f32(f16(p.x));'),
					'shaders/noise.wgsl:3:25',
					'f16',
				],
			];
			for (const [name, change, place, message] of cases) {
				const root = project({ ...SHARED, 'src/shaders/glow.wgsl': SHARING.whole, ...change });
				const error = await buildError(root, { shaders: { modules: MODULES } });
				expect([name, error.message]).toEqual([name, expect.stringContaining(`\n${place}: `)]);
				expect([name, error.message]).toEqual([name, expect.stringContaining(message)]);
				const [file = '', at, column] = place.split(':');
				expect(error.loc).toEqual({
					file: join(root, file),
					line: Number(at),
					column: Number(column),
				});
				const text = { ...SHARED, ...change }[file as keyof typeof SHARED];
				expect(error.frame).toContain(`${at} | ${text.split('\n')[Number(at) - 1]}`);
			}
			const missing = await buildError(project(), { shaders: { modules: ['shaders/lost.wgsl'] } });
			expect(missing.message).toContain('\nshaders/lost.wgsl: the plugin cannot read this file');
		},
		scaledBudget(120_000),
	);

	it('refuses a script that imports a shared module, listed or not', async () => {
		const root = project({
			...SHARED,
			'src/sketch.ts': "import noise from '../shaders/noise.wgsl';\nexport default noise;\n",
		});
		const listed = await buildError(root, { shaders: { modules: MODULES } });
		expect(listed.message).toContain('shaders/noise.wgsl is a shared module');
		const unlisted = await buildError(root);
		expect(unlisted.message).toContain(
			'shaders/noise.wgsl:1:1: the WGSL is a module for other WGSL to import',
		);
	});

	it(
		'sends an edit of a shared module to each material that reaches it, and reloads for an effect',
		async () => {
			const own =
				'fn surface(input: SurfaceInput) -> Surface {\n    return defaultSurface(input);\n}\n';
			const files = {
				...SHARED,
				'src/wall.wgsl': SHARING.material,
				// Its second literal reaches no shared module.
				'src/roof.ts': `${script(SHARING.material.replace('roughness', 'metalness'))}export const plain = /* wgsl */ \`${own}\`;\n`,
				'src/plain.wgsl': own
					.replace('input);', 'input) ;')
					.replace('return', 'var t = 1.0;\n    return'),
				'src/grade.wgsl': SHARING.effect,
			};
			const { server, change } = await hotServer(files, MODULES);
			const noise = (scale: string) => SHARED['shaders/noise.wgsl'].replace('91.375', scale);
			/** True when the build without features of the text `id` holds `text`. */
			const holds = async (id: string | undefined, text: string) => {
				const [build] = await askWords(server, [{ id: id ?? '', target: 'wgsl', word: 0 }]);
				return build?.includes(text);
			};
			/** The keys of a hot update, and whether each shader holds `text`. */
			const updates = async (sent: readonly HotPayload[], text: string) => {
				expect(sent.map(({ type, event }) => event ?? type)).toEqual([WGSL_UPDATE_EVENT]);
				const data = sent[0]?.data as
					| { updates: { key: string; shader: { words?: string } }[] }
					| undefined;
				return Promise.all(
					data?.updates.map(async ({ key, shader }) => [key, await holds(shader.words, text)]) ??
						[],
				);
			};
			const both = [
				['src/wall.wgsl', true],
				['src/roof.ts#0', true],
			];
			try {
				for (const name of ['wall.wgsl', 'roof.ts', 'plain.wgsl'])
					await server.transformRequest(`/src/${name}`);
				// Both materials reach this module through the other one.
				expect(
					await updates(await change('shaders/noise.wgsl', noise('37.125')), '37.125'),
				).toEqual(both);
				// A page that loads after the edit gets the new shader too.
				const wall = await server.transformRequest('/src/wall.wgsl');
				expect(await holds(wordsId(wall?.code ?? ''), '37.125')).toBe(true);

				const [error] = await change('shaders/noise.wgsl', noise('lost'));
				expect(error?.type).toBe('error');
				expect(error?.err?.message).toContain('\nshaders/noise.wgsl:3:24: ');
				// The pages still run the last shader that compiled, so its return only clears the error.
				expect(await updates(await change('shaders/noise.wgsl', noise('37.125')), '')).toEqual([]);
				// A cycle leaves no module usable, and the next good edit brings them back.
				const [cycle] = await change(
					'shaders/noise.wgsl',
					noise('bump::height(p)').replace('\n', '\n#import site::bump\n'),
				);
				expect(cycle?.err?.message).toContain('\nshaders/bump.wgsl:3:15: ');
				expect(await updates(await change('shaders/noise.wgsl', noise('53.5')), '53.5')).toEqual(
					both,
				);

				// A script that calls a function before the module has it waits for the module's edit.
				const early = files['src/roof.ts']
					.replace('height(input.uv)', 'height(input.uv) + lift()')
					.replace('{height}', '{height, lift}');
				const [waits] = await change('src/roof.ts', early);
				expect(waits?.type).toBe('error');
				const lifted = `${SHARED['shaders/bump.wgsl']}fn lift() -> f32 {\n    return 0.15625;\n}\n`;
				// The server does not know whether another build of the first material calls the new
				// function, so that material asks for its builds again too.
				expect(await updates(await change('shaders/bump.wgsl', lifted), '0.15625')).toEqual([
					['src/wall.wgsl', false],
					['src/roof.ts#0', true],
				]);
				// The page runs that code now, so an edit of the script that keeps it sends nothing.
				expect(await change('src/roof.ts', early)).toEqual([]);

				// The engine swaps no effect, so Vite takes the edit of a module that an effect reaches
				// and reloads the page, which imports no module that takes the effect's update.
				await server.transformRequest('/src/grade.wgsl');
				const sent = await change('shaders/bump.wgsl', lifted.replace('0.625', '0.875'));
				expect(sent.map(({ type }) => type)).toEqual(['custom', 'full-reload']);
			} finally {
				await server.close();
			}
		},
		scaledBudget(300_000),
	);

	it(
		'sends an edit of a shared module to the pages beside a file that stays broken for its own reason',
		async () => {
			const { server, change } = await hotServer(
				{
					...SHARED,
					'src/wall.wgsl': SHARING.material,
					'src/grain.wgsl': SHARING.material
						.replace('site::bump::{height}', 'site::noise::{grain}')
						.replace('height(', 'grain('),
					'src/wip.wgsl': surface.replace('input)', 'input) 2.0'),
					'src/page.ts': "import wip from './wip.wgsl';\nexport default wip;\n",
				},
				MODULES,
			);
			/** The keys of the hot update that the dev server sent first. */
			const keys = (sent: readonly HotPayload[]) => {
				expect(sent[0]?.event).toBe(WGSL_UPDATE_EVENT);
				const data = sent[0]?.data as { updates: { key: string }[] } | undefined;
				return data?.updates.map(({ key }) => key);
			};
			try {
				await server.transformRequest('/src/wall.wgsl');
				await server.transformRequest('/src/grain.wgsl');
				// Vite knows the broken file from the script that imports it.
				await server.transformRequest('/src/page.ts');
				await expect(server.transformRequest('/src/wip.wgsl')).rejects.toThrow('src/wip.wgsl:2');
				const noise = SHARED['shaders/noise.wgsl'];
				const edited = await change('shaders/noise.wgsl', noise.replace('91.375', '37.125'));
				expect(keys(edited)).toEqual(['src/wall.wgsl', 'src/grain.wgsl']);
				// The update closes the error that the pages show, and the broken file still gives it.
				expect(edited.map(({ type }) => type)).toEqual(['custom', 'error']);
				expect(edited[1]?.err?.message).toContain('\nsrc/wip.wgsl:2:');
				// An edit that breaks a module shows the error that it gives once, and no other.
				const bump = SHARED['shaders/bump.wgsl'];
				const broke = await change('shaders/bump.wgsl', bump.replace('square(', 'lost('));
				expect(broke.map(({ type }) => type)).toEqual(['error']);
				expect(broke[0]?.err?.message).toContain('\nshaders/bump.wgsl:5:12: ');
				const mended = await change('shaders/bump.wgsl', bump.replace('0.625', '0.875'));
				expect(mended.map(({ type }) => type)).toEqual(['custom']);
				expect(keys(mended)).toEqual(['src/wall.wgsl']);
			} finally {
				await server.close();
			}
		},
		scaledBudget(120_000),
	);

	it(
		'leaves an edit that a page cannot swap to Vite, whose update reaches a script that accepts it',
		async () => {
			const { server, change } = await hotServer({
				'src/tint.wgsl': surface,
				'src/main.ts':
					"import tint from './tint.wgsl';\nif (import.meta.hot) import.meta.hot.accept('./tint.wgsl', () => {});\nexport default tint;\n",
			});
			try {
				await server.transformRequest('/src/main.ts');
				await server.transformRequest('/src/tint.wgsl');
				// A new uniform changes what the page keeps of the material, so no swap takes it.
				const glow = `struct Uniforms { glow: f32 }\n${surface.replace(
					'return defaultSurface(input);',
					'var s = defaultSurface(input);\n    s.roughness = material.glow;\n    return s;',
				)}`;
				const sent = await change('src/tint.wgsl', glow);
				expect(sent.map(({ type }) => type)).toEqual(['update']);
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	it(
		'names every file that holds the WGSL of a build that failed, and no file that is gone',
		async () => {
			// The error lies in a branch that only a surface under shadows compiles, so the load finds
			// nothing. The two files hold the same text, and so share one id.
			const broken = surface.replace(
				'return',
				'#ifdef RECEIVE_SHADOWS\n    let bad = 1.0 2.0;\n#endif\n    return',
			);
			const { root, server, sent } = await hotServer({
				'src/a.wgsl': broken,
				'src/b.wgsl': broken,
			});
			try {
				const ids = await Promise.all(
					['a', 'b'].map(async (name) => {
						const { code = '' } = (await server.transformRequest(`/src/${name}.wgsl`)) ?? {};
						return wordsId(code);
					}),
				);
				expect(ids[0]).toBeDefined();
				expect(ids[1]).toBe(ids[0]);
				const ask = async () => {
					sent.length = 0;
					await askWords(server, [
						{ id: ids[0] ?? '', target: 'wgsl', word: PERMUTATION_RECEIVE_SHADOWS },
					]);
					return sent.map(({ err }) => err?.message?.match(/src\/\w+\.wgsl:\d+/)?.[0]).sort();
				};
				expect(await ask()).toEqual(['src/a.wgsl:3', 'src/b.wgsl:3']);
				renameSync(join(root, 'src/a.wgsl'), join(root, 'src/c.wgsl'));
				rmSync(join(root, 'src/b.wgsl'));
				await server.transformRequest('/src/c.wgsl');
				expect(await ask()).toEqual(['src/c.wgsl:3']);
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	it(
		'compiles every build at the load on a server in production mode, whose engine asks for none',
		async () => {
			const { server } = await hotServer({ 'src/tint.wgsl': surface }, [], 'production');
			try {
				const { code = '' } = (await server.transformRequest('/src/tint.wgsl')) ?? {};
				expect(wordsId(code)).toBeUndefined();
				expect(code).toContain('virtual:null3d/builds/material');
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	it(
		'reloads the page once an edit mends a WGSL file or a shared module that broke as it loaded',
		async () => {
			const broken = SHARED['shaders/noise.wgsl'].replace('fract', 'lost');
			const { server, change } = await hotServer(
				{
					...SHARED,
					'shaders/noise.wgsl': broken,
					'src/wall.wgsl': SHARING.material,
					'src/plain.wgsl': surface.replace('input)', 'input) 2.0'),
					'src/page.ts': "import plain from './plain.wgsl';\nexport default plain;\n",
				},
				MODULES,
			);
			try {
				await expect(server.transformRequest('/src/wall.wgsl')).rejects.toThrow(
					'shaders/noise.wgsl:3:12',
				);
				const sent = await change('shaders/noise.wgsl', SHARED['shaders/noise.wgsl']);
				expect(sent.map(({ type }) => type)).toEqual(['full-reload']);
				const wall = await server.transformRequest('/src/wall.wgsl');
				expect(wall?.code).toContain('/@null3d/words#');
				// Vite updates no module whose first load failed, so the plugin reloads the page itself.
				// Vite knows the file from the script that imports it, as the page loads that first.
				await server.transformRequest('/src/page.ts');
				await expect(server.transformRequest('/src/plain.wgsl')).rejects.toThrow(
					'src/plain.wgsl:2',
				);
				const mended = await change('src/plain.wgsl', surface);
				expect(mended.map(({ type }) => type)).toEqual(['full-reload']);
			} finally {
				await server.close();
			}
		},
		scaledBudget(60_000),
	);

	it(
		'swaps shaders again after the reload for a file that broke as it loaded, which no page loads again',
		async () => {
			const noise = SHARED['shaders/noise.wgsl'];
			const ridged = (scale: string) =>
				`${noise.replace('91.375', scale)}fn ridge(p: vec2f) -> f32 {\n    return abs(p.y - 0.5);\n}\n`;
			// The file breaks at its first load, or at a load after one that worked.
			for (const loadedBefore of [false, true]) {
				const { server, change } = await hotServer(
					{
						...SHARED,
						...(loadedBefore ? { 'shaders/noise.wgsl': ridged('91.375') } : {}),
						'src/wall.wgsl': SHARING.material,
						// It calls a function that the module does not have yet, or no longer has.
						'src/lazy.wgsl': SHARING.material
							.replace('site::bump::{height}', 'site::noise::{ridge}')
							.replace('height(', 'ridge('),
						'src/page.ts': "import lazy from './lazy.wgsl';\nexport default lazy;\n",
					},
					MODULES,
				);
				try {
					await server.transformRequest('/src/wall.wgsl');
					await server.transformRequest('/src/page.ts');
					if (loadedBefore) {
						await server.transformRequest('/src/lazy.wgsl');
						// The other material's text changed with the module, so its update comes with the error.
						const broke = await change('shaders/noise.wgsl', noise);
						expect(broke.map(({ type, event }) => event ?? type)).toEqual([
							WGSL_UPDATE_EVENT,
							'error',
						]);
					}
					// A second page loads the file, the load fails, and the page closes.
					await expect(server.transformRequest('/src/lazy.wgsl')).rejects.toThrow('src/lazy.wgsl');
					const mended = await change('shaders/noise.wgsl', ridged('91.375'));
					expect([loadedBefore, mended.map(({ type }) => type)]).toEqual([
						loadedBefore,
						['full-reload'],
					]);
					// The first page reloads and loads its own file. No page loads the mended file again.
					await server.transformRequest('/src/wall.wgsl');
					const edited = await change('shaders/noise.wgsl', ridged('37.125'));
					expect([loadedBefore, edited.map(({ type, event }) => event ?? type)]).toEqual([
						loadedBefore,
						[WGSL_UPDATE_EVENT],
					]);
					const data = edited[0]?.data as { updates: { key: string }[] } | undefined;
					expect(data?.updates.map(({ key }) => key)).toEqual(['src/wall.wgsl']);
				} finally {
					await server.close();
				}
			}
		},
		scaledBudget(120_000),
	);

	it('compiles WGSL in the dev server, and gives Vite the place of a problem', async () => {
		const root = project({ 'src/broken.ts': BROKEN_SKETCH });
		const server = await createServer({
			root,
			configFile: false,
			logLevel: 'silent',
			plugins: [null3d()],
			server: { middlewareMode: true, hmr: false, watch: null },
		});
		try {
			const sketch = await server.transformRequest('/src/sketch.ts');
			expect(sketch?.code).toContain('#version 300 es');
			expect(sketch?.code).not.toContain('-> @builtin(position) vec4f {');
			const file = await server.transformRequest('/src/shaders/glow.wgsl');
			expect(file?.code).toStartWith(
				`export default ${UNPACK}("{\\"kind\\":\\"shader\\",\\"webgpu\\":`,
			);
			const error = await server.transformRequest('/src/broken.ts').then(
				() => null,
				(e: { plugin?: string; loc?: unknown; frame?: string }) => e,
			);
			expect(error?.plugin).toBe('null3d');
			expect(error?.loc).toEqual({ file: join(root, 'src/broken.ts'), line: 19, column: 23 });
			expect(error?.frame).toContain(
				'19 |     return vec4f(1.0) 2.0;\n   |                       ^',
			);
		} finally {
			await server.close();
		}
	});
});

/** A project whose page names a task module, as an add-on declares one. */
const TASK_PROJECT = {
	'index.html': '<!doctype html><script type="module" src="./src/page.ts"></script>',
	'src/page.ts':
		"export const task = { name: 'probe', script: new URL('./task.ts', import.meta.url) };\n",
	'src/task.ts': `interface Input {
	view: Int32Array;
}

export function run(input: Input): { output: boolean } {
	void input;
	return { output: true };
}
`,
};

describe('a module that a task names', () => {
	it('is built as a module, not copied with its types, so a worker can import it', async () => {
		const chunks = await buildProject(fixture(TASK_PROJECT));
		const task = chunks.find((chunk) => chunk.facadeModuleId?.endsWith('src/task.ts'));
		expect(task).toBeDefined();
		// The worker imports this address, and a browser cannot parse raw TypeScript.
		expect(task?.code).not.toContain('interface Input');
		expect(task?.code).not.toContain(': Input');
		expect(task?.code).toContain('run');
	});
});

/** A project whose sketch module imports another module on demand, as a worker runs it. */
const PRELOAD_PROJECT = {
	'index.html': '<!doctype html><script type="module" src="./src/page.ts"></script>',
	'src/page.ts': "export const sketch = new URL('./sketch.ts', import.meta.url);\n",
	'src/sketch.ts': `const defineSketch = (setup: () => unknown) => setup;
export default defineSketch(() => ({ later: () => import('./later.ts') }));
`,
	'src/later.ts': 'export const later = true;\n',
};

describe('a chunk that a worker imports', () => {
	it('does not preload its dynamic imports through the page, which has no document there', async () => {
		const chunks = await buildProject(fixture(PRELOAD_PROJECT));
		const sketch = chunks.find((chunk) => chunk.facadeModuleId?.endsWith('src/sketch.ts'));
		expect(sketch?.dynamicImports.length).toBeGreaterThan(0);
		expect(sketch?.code).not.toContain('__vite__mapDeps(');
	});
});
