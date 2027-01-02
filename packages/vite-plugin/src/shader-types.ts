// The records of a compiled shader. The engine's generated shader module declares the same
// records, so the engine takes the shader compiler's output as it is. This file imports nothing,
// so the types of `.wgsl` imports in `client.d.ts`, and in the declarations that the plugin writes
// beside those files, hold in projects for browsers too.

/** The WGSL bind group and binding of a resource. */
export interface ShaderBinding {
	readonly group: number;
	readonly binding: number;
}

/** A uniform block of one GLSL shader, and the WGSL uniform buffer it stands for. */
export interface GlslUniformBlock extends ShaderBinding {
	/** The block name, for `getUniformBlockIndex`. */
	readonly name: string;
}

/** A texture uniform of one GLSL shader, which joins a WGSL texture and its sampler. */
export interface GlslTexture extends ShaderBinding {
	/** The uniform name, for `getUniformLocation`. */
	readonly name: string;
	/** The sampler that the shader samples the texture with, or null when it only loads texels. */
	readonly sampler: ShaderBinding | null;
}

/** One GLSL ES 3.00 shader, and the names that its resources have in it. */
export interface GlslStage {
	readonly source: string;
	readonly uniformBlocks: readonly GlslUniformBlock[];
	readonly textures: readonly GlslTexture[];
}

/** The shaders of one render pipeline, to link into one WebGL2 program. */
export interface GlslProgram {
	readonly vertex: GlslStage;
	readonly fragment: GlslStage;
}

/** The WGSL entry points of one render pipeline. */
export interface WgslPipeline {
	readonly vertex: string;
	readonly fragment: string;
}

/** One WGSL module for WebGPU, and the entry points of its render pipelines. */
export interface WgslShader<Pipeline extends string = string> {
	readonly source: string;
	readonly pipelines: Readonly<Record<Pipeline, WgslPipeline>>;
}

/** One variant of a shader, with its output for each backend it targets. */
export interface ShaderVariant<Pipeline extends string = string> {
	/**
	 * The permutation bits that the variant was built with, as a render pipeline's permutation
	 * word holds them: 0 for a variant without permutation bits.
	 */
	readonly permutation: number;
	/** WGSL for WebGPU, or null when the variant does not target WebGPU. */
	readonly wgsl: WgslShader<Pipeline> | null;
	/** GLSL programs for WebGL2 by pipeline, or null when the variant does not target WebGL2. */
	readonly glsl: Readonly<Record<Pipeline, GlslProgram>> | null;
}

/**
 * WGSL from a project's modules, compiled by the null3D Vite plugin: a `.wgsl` file that a module
 * imports, or a template literal that a `wgsl` block comment tags. WGSL with entry points is a
 * whole shader. WGSL without entry points holds the functions of a custom material, the function
 * of a custom effect, a custom tone curve, or a sky layer.
 */
export type CompiledWgsl =
	| CompiledShader
	| CompiledMaterial
	| CompiledEffect
	| CompiledToneCurve
	| CompiledSkyLayer;

/**
 * A whole shader from a project's modules. It has one render pipeline for each `@fragment` entry
 * point, named after it, with the shader's `@vertex` entry point.
 */
export interface CompiledShader {
	/** Marks a whole shader. */
	readonly kind: 'shader';
	/** The shader for WebGPU, with every `#import null3d::...` resolved. */
	readonly webgpu: ShaderVariant;
	/**
	 * The shader for WebGL2, compiled with the shader def `WEBGL2`: one GLSL ES 3.00 program for
	 * each render pipeline. Null when the shader has only compute entry points.
	 */
	readonly webgl2: ShaderVariant | null;
	/** On the dev server, the key that the plugin sends this WGSL's hot updates under. */
	readonly hot?: string;
	/**
	 * The key of the compiled shader's content. Compiled WGSL with the same key holds the same
	 * shaders, so the engine gives every value of it the same templates and pipelines.
	 */
	readonly key?: string;
}

/** A type that a uniform of a custom material can have, as a field of its `struct Uniforms`. */
export type UniformType = 'f32' | 'i32' | 'u32' | 'vec2f' | 'vec3f' | 'vec4f';

/** A uniform of a custom material, and where the engine writes its value. */
export interface CompiledUniform<
	Name extends string = string,
	Type extends UniformType = UniformType,
> {
	/** The field's name, which `set()` and the `uniforms` option take. */
	readonly name: Name;
	/** The field's type. */
	readonly type: Type;
	/** The float of the material's row of custom values where the uniform starts. */
	readonly offset: number;
}

/** A texture of a custom material or effect, and where the engine writes its layer. */
export interface CompiledTexture<Name extends string = string> {
	/** The variable's name, which the `textures` option takes. */
	readonly name: Name;
	/** The float of the material's row of custom values, or of the effect's uniforms, that holds
	 * the texture's layer. */
	readonly offset: number;
	/** True for a declaration of a texture array, `var name: texture_2d_array<f32>;`, whose
	 * layers the WGSL picks. */
	readonly array?: boolean;
}

/**
 * A custom material from a project's modules, which `materials.shader` draws with: functions such
 * as `fn surface`, built into every variant of the engine's standard material, or a full shader,
 * whose `@vertex` entry point takes an `InstanceIn` from `null3d::mesh`. `Uniforms` gives each
 * uniform's type by name, and `Textures` the names of its textures, as the declaration that the
 * plugin writes beside a `.wgsl` file does, so that `materials.shader` checks the names and values
 * of its `uniforms` and `textures` options and of `set()`.
 */
export interface CompiledMaterial<
	Uniforms extends Readonly<Record<string, UniformType>> = Readonly<Record<string, UniformType>>,
	Textures extends string = string,
> {
	/** Marks the WGSL of a custom material. */
	readonly kind: 'material';
	/**
	 * True for a draw shader: its `@vertex` entry point takes the vertex and instance indices and
	 * no mesh attribute, and the material draws with a vertex count instead of a mesh.
	 */
	readonly meshless?: boolean;
	/** The functions that the WGSL declares for the engine to call, such as `surface`. */
	readonly functions: readonly string[];
	/** The fields of the WGSL's `struct Uniforms`, in order. */
	readonly uniforms: readonly {
		readonly [Name in keyof Uniforms & string]: CompiledUniform<Name, Uniforms[Name]>;
	}[keyof Uniforms & string][];
	/** The textures that the WGSL declares as `var name: texture_2d<f32>;` or
	 * `var name: texture_2d_array<f32>;`, in order. */
	readonly textures: readonly CompiledTexture<Textures>[];
	/**
	 * The standard material's variants with the WGSL's functions, or a full shader's, by name. A
	 * module's value holds none: its builds load on first use, through `builds`.
	 */
	readonly variants: Readonly<Record<string, ShaderVariant>>;
	/**
	 * Imports one set of the material's builds, which load on first use: those of a GPU path
	 * (`'wgsl'` or `'glsl'`) whose skinning bit and the bits that a device fixes are those of
	 * `set`. The engine imports its device's set when it first uses the material, and another set
	 * when a pipeline needs one. A page never downloads the sets of other devices.
	 */
	readonly builds?: (
		target: 'wgsl' | 'glsl',
		set: number,
	) => Promise<Readonly<Record<string, ShaderVariant>>>;
	/**
	 * Every permutation bit of the material's builds on both GPU paths, joined, also those of the
	 * builds that a shader list leaves out.
	 */
	readonly permutations?: number;
	/**
	 * On the dev server, where the engine asks for the material's builds, one at a time as the page
	 * first draws with each: an address whose fragment names the WGSL that the page loaded.
	 */
	readonly words?: string;
	/** The vertex shader locations that the vertex stage reads from a mesh's vertices. */
	readonly locations: readonly number[];
	/** The optional vertex attributes that those locations read, as the engine's format bits. */
	readonly attributes: number;
	/** True when the shader reads the material's base color and opacity, as the template does. */
	readonly baseColor: boolean;
	/** True when the WGSL reads an instance's index or an object's id. */
	readonly objectIds: boolean;
	/** True when the WGSL reads the copy of the scene's depth through `sceneDepth`. */
	readonly sceneDepth: boolean;
	/**
	 * True when the WGSL reads the frame's time. An overlay whose materials
	 * never read it rests while nothing else changes.
	 */
	readonly readsTime: boolean;
	/**
	 * True when the WGSL sets or reads the surface's alpha, so the material has the builds that cut
	 * its own shape: alpha to coverage, the alpha hash, and a masked shadow caster and motion.
	 */
	readonly alpha: boolean;
	/**
	 * True when the fragment stage can drop samples or write a depth of its own, so the engine keeps
	 * the material's surfaces out of the depth prepass.
	 */
	readonly shapesDepth: boolean;
	/**
	 * On the dev server, the key that the plugin sends this WGSL's hot updates under. The engine
	 * swaps the shader of each material made from it when an update comes.
	 */
	readonly hot?: string;
	/**
	 * The key of the compiled shader's content. Compiled WGSL with the same key holds the same
	 * shaders, so the engine gives every value of it the same templates and pipelines.
	 */
	readonly key?: string;
}

/** The top-level items that a custom effect's or tone curve's piece adds to a WGSL host. */
export interface WgslPiece {
	readonly items: readonly string[];
	/** The function that the engine's chain or hook calls. */
	readonly run: string;
}

/**
 * The top-level items that a piece adds to a GLSL fragment shader of a host, and the uniform
 * blocks and textures that it adds or reads differently.
 */
export interface GlslPiece extends WgslPiece {
	readonly uniformBlocks: readonly GlslUniformBlock[];
	readonly textures: readonly GlslTexture[];
}

/** One build of a piece, for each backend that the host's build targets. */
export interface ShaderPiece {
	/** The permutation bits of the host's build that the piece joins. */
	readonly permutation: number;
	readonly wgsl: WgslPiece | null;
	readonly glsl: GlslPiece | null;
}

/**
 * The pieces that the engine joins into its hosts at run time, by the name of the host's build:
 * for the host of joined effects, and for the final pass that effects and a tone curve fold into.
 */
export interface EffectPieces {
	readonly group: Readonly<Record<string, ShaderPiece>>;
	readonly fold: Readonly<Record<string, ShaderPiece>>;
}

/**
 * A custom effect from a project's modules, which `post.addEffect` and a full-screen pass of
 * `render.addPass` draw with: WGSL that declares `fn effect(input: EffectInput) -> vec4f`, built
 * into every variant of the engine's effect template. `Uniforms` gives each uniform's type by
 * name, and `Textures` the names of its textures, as the declaration that the plugin writes beside
 * a `.wgsl` file does, so that the calls check the names and values of the uniforms and textures.
 */
export interface CompiledEffect<
	Uniforms extends Readonly<Record<string, UniformType>> = Readonly<Record<string, UniformType>>,
	Textures extends string = string,
> {
	/** Marks the WGSL of a custom effect. */
	readonly kind: 'effect';
	/** The fields of the WGSL's `struct Uniforms`, in order. */
	readonly uniforms: readonly {
		readonly [Name in keyof Uniforms & string]: CompiledUniform<Name, Uniforms[Name]>;
	}[keyof Uniforms & string][];
	/** True when the effect reads the scene's depth. */
	readonly depth: boolean;
	/** True when the effect reads a level of bloom's chain, which `bloomLevel` names. */
	readonly bloom: boolean;
	/** True when the effect reads its input image at its own pixel alone and declares no
	 * textures, so it joins the effect before it. */
	readonly joins: boolean;
	/** The textures that the WGSL declares as `var name: texture_2d<f32>;` or
	 * `var name: texture_2d_array<f32>;`, in order. */
	readonly textures: readonly CompiledTexture<Textures>[];
	/**
	 * The effect template's variants with the WGSL, by name. A module's value holds none: they load
	 * on first use, through `builds`.
	 */
	readonly variants: Readonly<Record<string, ShaderVariant>>;
	/**
	 * Imports an effect's builds for one GPU path, which load on first use. The engine imports them
	 * when it first uses the effect. The set is 0, as an effect's build takes no permutation bit
	 * that picks a set.
	 */
	readonly builds?: (
		target: 'wgsl' | 'glsl',
		set: number,
	) => Promise<Readonly<Record<string, ShaderVariant>>>;
	/** The pieces that the engine joins into its hosts: none for an effect with textures. */
	readonly pieces: EffectPieces;
	/**
	 * The key of the compiled shader's content. Compiled WGSL with the same key holds the same
	 * shaders, so the engine gives every value of it the same templates and pipelines.
	 */
	readonly key?: string;
}

/**
 * A custom tone curve from a project's modules, which `post.set({ toneMapping })` takes: WGSL that
 * declares `fn toneCurve(color: vec3f) -> vec3f`, built into every variant of the engine's final
 * pass.
 */
export interface CompiledToneCurve {
	/** Marks the WGSL of a custom tone curve. */
	readonly kind: 'toneCurve';
	/**
	 * The final pass's variants with the WGSL, by name. A module's value holds none: they load on
	 * first use, through `builds`.
	 */
	readonly variants: Readonly<Record<string, ShaderVariant>>;
	/**
	 * Imports a tone curve's builds for one GPU path, which load on first use. The engine imports
	 * them when it first uses the curve. The set is 0, as a curve's build takes no permutation bit
	 * that picks a set.
	 */
	readonly builds?: (
		target: 'wgsl' | 'glsl',
		set: number,
	) => Promise<Readonly<Record<string, ShaderVariant>>>;
	/** The pieces that the engine folds into the final pass. */
	readonly pieces: EffectPieces;
	/**
	 * The key of the compiled shader's content. Compiled WGSL with the same key holds the same
	 * shaders, so the engine gives every value of it the same templates and pipelines.
	 */
	readonly key?: string;
}

/**
 * A sky layer from a project's modules, which `scene.setSkyLayer` draws over the background: WGSL
 * that declares `fn skyLayer(input: SkyLayerInput) -> SkyLayer`, built into every variant of the
 * engine's sky-layer template and of the shader that fills a sky map's cube faces.
 */
export interface CompiledSkyLayer {
	/** Marks the WGSL of a sky layer. */
	readonly kind: 'skyLayer';
	/** The sky-layer template's variants with the WGSL, by name. */
	readonly variants: Readonly<Record<string, ShaderVariant>>;
	/**
	 * The sky-map shader's variants with the WGSL, by name: the draws that fill the cube faces of
	 * the sky's environment map, which make its reflections and its diffuse light.
	 */
	readonly map: Readonly<Record<string, ShaderVariant>>;
	/**
	 * The key of the compiled shader's content. Compiled WGSL with the same key holds the same
	 * shaders, so the engine gives every value of it the same templates and pipelines.
	 */
	readonly key?: string;
}
