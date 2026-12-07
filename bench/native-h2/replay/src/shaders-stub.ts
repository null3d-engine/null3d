// A minimal stand-in for packages/engine/src/generated/shaders.ts, used only when the benchmark is
// bundled. That generated module carries every WGSL source as a string and loads device modules
// with dynamic `import()`, which a classic script cannot parse. The benchmark supplies its own
// shader table to the backend and never compiles shader text, so only the shapes that the replay
// code touches are needed here:
//
// - the debug, light-map and motion-view shader variants, which define templates that the
//   benchmark never creates;
// - the feature-key helpers, which the pipeline set uses only when it loads shaders on first use.
//
// The module keeps no build step and never runs on a GPU.

const ENTRY = { vertex: 'vs', fragment: 'fs' };

function variant(permutation: number) {
	return {
		permutation,
		wgsl: { source: '', pipelines: { main: ENTRY } },
		glsl: null,
	};
}

/** The four device builds of a shader, all empty, so any permutation word resolves. */
function variants() {
	return {
		webgpu: variant(0),
		webgpu_tone_map: variant(2),
		webgl2: variant(0),
		webgl2_tone_map: variant(2),
	};
}

export const DEBUG_LINES_SHADER = variants();
export const DEBUG_VIEW_SHADER = variants();
export const LIGHT_MAP_VIEW_SHADER = variants();
export const LIGHT_MAP_VIEW_MAPS_SHADER = variants();
export const DEBUG_LIT_CHANNEL_SHADER = variants();
export const DEBUG_LIT_CHANNEL_MAPS_SHADER = variants();
export const MOTION_VIEW_SHADER = variants();
export const TIMER_MARK_SHADER = variant(0);

/** The separator of a first-use module's feature key. */
export const FEATURE_JOIN = '+';

/** The first-use module key of a build, which the benchmark never asks for. */
export function firstUseFile(): string | undefined {
	return undefined;
}

export const wgslFirstUseFiles = {};
export const glslFirstUseFiles = {};
export const SHADERS = {};
export const everyShader = '';

function unavailable(): Promise<never> {
	return Promise.reject(new Error('the replay benchmark does not load shader modules'));
}

export const loadWgslShaders = unavailable;
export const loadGlslShaders = unavailable;
export const loadWgslFeature = unavailable;
export const loadGlslFeature = unavailable;
