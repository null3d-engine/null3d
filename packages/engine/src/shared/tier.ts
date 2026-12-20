// The GPU paths, in a file of their own, so code without browser types can name them: the quality
// presets and the docs generator.

/**
 * The GPU path the engine draws with: core WebGPU, WebGPU in compatibility mode on devices that
 * cannot run core WebGPU, or WebGL2.
 *
 * @category api/engine
 */
export type Tier = 'webgpu' | 'webgpu-compat' | 'webgl2';

/**
 * A GPU path that a build can ship: WebGPU, whose shaders are WGSL, or WebGL2, whose shaders are
 * GLSL ES 3.00. WebGPU's compatibility mode draws with the WebGPU shaders.
 *
 * @category api/engine
 */
export type GpuPath = 'webgpu' | 'webgl2';

/** The path whose shaders a tier draws with. */
export function pathOfTier(tier: Tier): GpuPath {
	return tier === 'webgl2' ? 'webgl2' : 'webgpu';
}

/**
 * How the thread that draws names the refusal of one of the engine's own shaders, where the browser
 * quotes the text of the GPU's compiler. The page finds these words in the thread's failure, and
 * then gives up the GPU path that it chose. No other failure uses them: not a lost GPU, a full
 * memory or a shader of the sketch.
 */
export const SHADER_REFUSED = "the GPU refused the engine's shader";

/**
 * How that thread names a pipeline of the engine that the browser refused without the compiler's
 * text. Safari gives the same reason for a refused shader and for a compiler that stopped, so one
 * such failure proves nothing. The page gives the path up when the next start fails so too.
 */
export const PIPELINE_REFUSED = "the browser refused the engine's pipeline";
